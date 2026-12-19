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
