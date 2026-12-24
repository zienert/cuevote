// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Which account a Google or Apple sign-in opens (db.signInWithIdentity,
// migration 014), on a throwaway database.

const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');

let db;
const signIn = (identity) => db.signInWithIdentity(identity, crypto.randomBytes(32).toString('hex'), Math.floor(Date.now() / 1000) + 3600);
const google = (sub, email, extra = {}) => ({ provider: 'google', subject: sub, email, emailVerified: true, name: `G ${sub}`, picture: 'https://example.test/p.png', newUserId: sub, ...extra });
const apple = (sub, email, extra = {}) => ({ provider: 'apple', subject: sub, email, emailVerified: true, name: null, picture: '', newUserId: `apple:${sub}`, ...extra });

before(() => {
  process.chdir(fs.mkdtempSync(path.join(os.tmpdir(), 'cuevote-accounts-')));
  db = require('../db');
});

describe('sign-in identities', () => {
  it('keeps Google accounts from before the migration under their Google id', () => {
    db.upsertUser({ id: 'g-legacy', email: 'legacy@example.test', name: 'Old', picture: '' });
    const { user, how } = signIn(google('g-legacy', 'legacy@example.test'));
    assert.equal(how, 'legacy');
    assert.equal(user.id, 'g-legacy');
    assert.equal(user.name, 'G g-legacy');
    assert.equal(signIn(google('g-legacy', 'legacy@example.test')).how, 'identity');
  });

  it('creates new Google accounts with the Google subject as id', () => {
    const { user, how } = signIn(google('g-new', 'new@example.test'));
    assert.equal(how, 'created');
    assert.equal(user.id, 'g-new');
    assert.equal(user.email, 'new@example.test');
  });

  it('gives a new Apple account its own id and Apple\'s name', () => {
    const { user, how } = signIn(apple('a-1', 'a1@example.test', { name: 'Ada Lovelace' }));
    assert.equal(how, 'created');
    assert.equal(user.id, 'apple:a-1');
    assert.equal(user.name, 'Ada Lovelace');
    // Apple sends the name once; later sign-ins without it keep it.
    assert.equal(signIn(apple('a-1', 'a1@example.test')).user.name, 'Ada Lovelace');
  });

  it('never joins Apple to an account with the same verified address', () => {
    // An address can change hands; it must not open someone else's account.
    const { user, how } = signIn(apple('a-2', 'new@example.test'));
    assert.equal(how, 'created');
    assert.equal(user.id, 'apple:a-2');
    assert.ok(db.isPlaceholderEmail(user.email));
    assert.equal(db.getUserByEmail('new@example.test').id, 'g-new');
    assert.equal(signIn(apple('a-2', 'new@example.test')).user.id, 'apple:a-2');
  });

  it('does not link without a verified address, and keeps the address unique', () => {
    const { user, how } = signIn(apple('a-3', 'legacy@example.test', { emailVerified: false }));
    assert.equal(how, 'created');
    assert.equal(user.id, 'apple:a-3');
    assert.ok(db.isPlaceholderEmail(user.email));
    assert.equal(db.getUserByEmail('legacy@example.test').id, 'g-legacy');
  });

  it('gives an Apple account without an address a placeholder', () => {
    const { user } = signIn(apple('a-4', null));
    assert.ok(db.isPlaceholderEmail(user.email));
    assert.ok(user.email.endsWith('.invalid'));
  });

  it('never joins Google to an Apple account with the same verified address', () => {
    signIn(apple('a-5', 'shared@example.test'));
    const verified = signIn(google('g-5', 'shared@example.test'));
    assert.equal(verified.how, 'created');
    assert.equal(verified.user.id, 'g-5');
    assert.ok(db.isPlaceholderEmail(verified.user.email));
    const unverified = signIn(google('g-6', 'shared@example.test', { emailVerified: false }));
    assert.equal(unverified.how, 'created');
    assert.equal(unverified.user.id, 'g-6');
    assert.ok(db.isPlaceholderEmail(unverified.user.email));
    // Each identity keeps opening its own account.
    assert.equal(signIn(google('g-5', 'shared@example.test')).user.id, 'g-5');
    assert.equal(signIn(apple('a-5', 'shared@example.test')).user.id, 'apple:a-5');
  });

  it('never links a second identity of the same provider by address', () => {
    // g-new has the address new@example.test and a Google identity already.
    const second = signIn(google('g-other', 'new@example.test'));
    assert.equal(second.how, 'created');
    assert.equal(second.user.id, 'g-other');
    assert.ok(db.isPlaceholderEmail(second.user.email));
    assert.equal(signIn(apple('a-8', 'new@example.test')).user.id, 'apple:a-8');
  });

  it('deletes the identities with the account, and queues the Apple token for revocation', () => {
    signIn(apple('a-7', 'a7@example.test'));
    db.setIdentityRefreshToken('apple', 'a-7', 'v1.encrypted');
    assert.deepEqual(db.appleIdentitiesOf('apple:a-7'), [{ subject: 'a-7', hasToken: true }]);
    const waiting = db.appleRevocationQueue().waiting;
    assert.equal(db.deleteUser('apple:a-7').appleTokens, 1);
    assert.equal(db.appleRevocationQueue().waiting, waiting + 1);
    // Gone: only what the id says is left.
    assert.deepEqual(db.appleIdentitiesOf('apple:a-7'), [{ subject: 'a-7', hasToken: false }]);
    assert.equal(db.getUser('apple:a-7'), undefined);
    // The same Apple ID signs in again: a fresh account.
    assert.equal(signIn(apple('a-7', 'a7@example.test')).how, 'created');
  });
});

describe('finding the accounts of an address', () => {
  const hashOf = (provider, subject) => {
    const raw = new Database(path.join(process.cwd(), 'cuevote.db'), { readonly: true });
    try {
      return raw.prepare('SELECT email_hash FROM user_identities WHERE provider = ? AND subject = ?').get(provider, subject)?.email_hash ?? null;
    } finally {
      raw.close();
    }
  };

  it('keeps a keyed hash of the address at every sign-in, also behind a placeholder', () => {
    signIn(google('e-1', 'twice@example.test'));
    const { user } = signIn(apple('e-2', 'twice@example.test'));
    assert.ok(db.isPlaceholderEmail(user.email));
    const hash = hashOf('apple', 'e-2');
    assert.equal(hash, db.emailHash('twice@example.test'));
    assert.equal(hashOf('google', 'e-1'), hash);
    assert.ok(!hash.includes('twice') && hash !== crypto.createHash('sha256').update('twice@example.test').digest('base64url'), 'keyed, not a plain hash');

    // Trimmed and in lower case, on both sides.
    signIn(apple('e-7', ' Twice@Example.TEST'));
    assert.equal(hashOf('apple', 'e-7'), hash);
    db.deleteUser('apple:e-7');
    assert.deepEqual(db.findAccountsByEmail(' TWICE@example.test '), [
      { userId: 'apple:e-2', providers: ['apple'], via: ['identity'] },
      { userId: 'e-1', providers: ['google'], via: ['account', 'identity'] },
    ]);
    assert.deepEqual(db.findAccountsByEmail('nobody@example.test'), []);
  });

  it('follows the address the provider reports now, and keeps it without one', () => {
    signIn(apple('e-3', 'first@example.test'));
    signIn(apple('e-3', 'second@example.test'));
    assert.equal(hashOf('apple', 'e-3'), db.emailHash('second@example.test'));
    signIn(apple('e-3', null));
    assert.equal(hashOf('apple', 'e-3'), db.emailHash('second@example.test'));
    // The account's own address stays the first one.
    assert.deepEqual(db.findAccountsByEmail('first@example.test').map((a) => a.via), [['account']]);
    assert.deepEqual(db.findAccountsByEmail('second@example.test').map((a) => a.via), [['identity']]);
  });

  it('fills missing hashes at start from the account\'s own address, never from a placeholder', () => {
    signIn(apple('e-4', null));
    signIn(google('e-5', 'filled@example.test'));
    const raw = new Database(path.join(process.cwd(), 'cuevote.db'));
    try {
      raw.prepare("UPDATE user_identities SET email_hash = NULL WHERE subject IN ('e-4', 'e-5')").run();
    } finally {
      raw.close();
    }
    assert.equal(db.fillIdentityEmailHashes(), 1);
    assert.equal(hashOf('google', 'e-5'), db.emailHash('filled@example.test'));
    assert.equal(hashOf('apple', 'e-4'), null);
    assert.equal(db.fillIdentityEmailHashes(), 0);
  });

  for (const identity of [google, apple]) {
    const { provider } = identity('any', null);

    it(`keeps nothing of an address ${provider} does not call verified`, () => {
      const { user } = signIn(identity('v-1', `claimed-${provider}@example.test`, { emailVerified: false }));
      assert.ok(db.isPlaceholderEmail(user.email));
      assert.equal(hashOf(provider, 'v-1'), null);
      assert.deepEqual(db.findAccountsByEmail(`claimed-${provider}@example.test`), []);
      // It is free for the person it belongs to.
      assert.equal(signIn(identity('v-2', `claimed-${provider}@example.test`)).user.email, `claimed-${provider}@example.test`);
    });

    it(`takes it from an account that holds it from before, and only that one (${provider})`, () => {
      const { user } = signIn(identity('v-3', `held-${provider}@example.test`));
      const held = () => [db.getUser(user.id).email, hashOf(provider, 'v-3')];
      const before = [`held-${provider}@example.test`, db.emailHash(`held-${provider}@example.test`)];
      assert.deepEqual(held(), before);
      signIn(identity('v-3', 'another@example.test', { emailVerified: false }));
      assert.deepEqual(held(), before, 'the confirmed one stays');

      signIn(identity('v-3', `held-${provider}@example.test`, { emailVerified: false }));
      assert.ok(db.isPlaceholderEmail(held()[0]));
      assert.equal(held()[1], null);
      assert.equal(db.fillIdentityEmailHashes(), 0, 'and does not come back at the next start');
    });
  }

  it('finds nothing of a deleted account', () => {
    signIn(apple('e-6', 'gone@example.test'));
    db.deleteUser('apple:e-6');
    assert.deepEqual(db.findAccountsByEmail('gone@example.test'), []);
  });
});

describe('identities of accounts that went without them', () => {
  // A users row deleted with foreign keys off, as by hand in the sqlite3
  // shell: its identities stay behind.
  function dropUserRowOnly(userId) {
    const raw = new Database(path.join(process.cwd(), 'cuevote.db'));
    try {
      raw.pragma('foreign_keys = OFF');
      raw.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
      raw.prepare('DELETE FROM users WHERE id = ?').run(userId);
    } finally {
      raw.close();
    }
  }

  it('are cleared at start, and their Apple tokens queued for revocation first', () => {
    signIn(apple('o-1', 'o1@example.test'));
    db.setIdentityRefreshToken('apple', 'o-1', 'v1.orphan');
    signIn(google('o-2', 'o2@example.test'));
    dropUserRowOnly('apple:o-1');
    dropUserRowOnly('o-2');
    const waiting = db.appleRevocationQueue().waiting;

    const counts = db.purgeOrphanedIdentities();
    assert.equal(counts.identities, 2);
    assert.equal(counts.appleTokens, 1);
    assert.equal(db.appleRevocationQueue().waiting, waiting + 1);
    assert.deepEqual(db.identitiesOf('o-2'), [{ provider: 'google', subject: 'o-2' }], 'only what the id says');
    assert.equal(db.purgeOrphanedIdentities().identities, 0);
  });

  it('let the same person sign in to a new account, and queue the old Apple token', () => {
    signIn(apple('o-3', 'o3@example.test'));
    db.setIdentityRefreshToken('apple', 'o-3', 'v1.stale');
    dropUserRowOnly('apple:o-3');
    const waiting = db.appleRevocationQueue().waiting;
    const { user, how } = signIn(apple('o-3', 'o3@example.test'));
    assert.equal(how, 'created');
    assert.equal(user.id, 'apple:o-3');
    assert.equal(db.appleRevocationQueue().waiting, waiting + 1);
    assert.deepEqual(db.appleIdentitiesOf('apple:o-3'), [{ subject: 'o-3', hasToken: false }]);
  });

  it('clears used Apple nonces that can no longer matter', () => {
    const now = Math.floor(Date.now() / 1000);
    db.takeAppleNonce('live-nonce', now + 600, now - 20);
    db.takeAppleNonce('old-nonce', now - 5, now - 10);
    assert.equal(db.purgeOrphanedIdentities().nonces, 1);
    assert.equal(db.takeAppleNonce('live-nonce', now + 600, now), false, 'still taken');
  });
});
