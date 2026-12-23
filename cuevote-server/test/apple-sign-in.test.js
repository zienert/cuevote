// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Sign in with Apple (apple-sign-in.js) against keys made here: a local
// stand-in for Apple's JWKS endpoint, and stubbed token and revoke endpoints.
// Nothing here talks to Apple.

const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { setup, sha256Hex } = require('../apple-sign-in');

const BUNDLE_ID = 'com.cuevote.app';
const SERVICES_ID = 'com.cuevote.web';
const TEAM_ID = 'TEAM123456';
const KEY_ID = 'KEY1234567';
const KID = 'apple-test-key';

let jose;
let appleKey;
let otherKey;
let siwaPublicKey;
let keyPath;
let otherKeyPath;
let server;
let jwksUrl;
const calls = [];
// A throwaway database (db.js) and a second connection to it, for the stored
// tokens and the revocation queue.
let db;
let raw;
let dbDir;
// Where the throwaway Sign in with Apple keys are.
let keyDir;
// What the stand-in revoke endpoint answers.
let revokeStatus = 200;
// A code 'held-code' is answered once this is resolved.
let releaseHeld = null;

const silent = { info() {}, warn() {}, error() {} };
const DAY = 24 * 60 * 60;

/** A logger that keeps what it is told. */
function recorder() {
  const lines = { info: [], warn: [], error: [] };
  return {
    lines,
    all: () => [...lines.info, ...lines.warn, ...lines.error].join('\n'),
    info: (message) => lines.info.push(String(message)),
    warn: (message) => lines.warn.push(String(message)),
    error: (message) => lines.error.push(String(message)),
  };
}

/** An identity token as Apple issues it. */
async function token({ claims = {}, nonce = 'n'.repeat(43), key = appleKey } = {}) {
  const now = Math.floor(Date.now() / 1000);
  return new jose.SignJWT({
    iss: 'https://appleid.apple.com',
    aud: BUNDLE_ID,
    sub: '001234.abcdef0123456789.1234',
    email: 'person@example.test',
    email_verified: 'true',
    is_private_email: 'false',
    nonce: sha256Hex(nonce),
    nonce_supported: true,
    iat: now,
    exp: now + 600,
    ...claims,
  }).setProtectedHeader({ alg: 'RS256', kid: KID }).sign(key);
}

async function fakeApple(url, init) {
  const body = new URLSearchParams(init.body);
  calls.push({ url, body });
  if (url.endsWith('/token')) {
    if (body.get('code') === 'held-code') await new Promise((resolve) => { releaseHeld = resolve; });
    return Response.json({ refresh_token: `refresh-${body.get('code')}`, id_token: body.get('code') === 'foreign' ? unsignedToken({ sub: 'someone-else' }) : undefined });
  }
  return new Response('', { status: revokeStatus });
}

/** A server-to-server notification as Apple signs it. */
async function notification({ events = {}, claims = {}, key = appleKey, eventsAsObject = false } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const event = { type: 'consent-revoked', sub: '001234.abcdef0123456789.1234', event_time: now * 1000, ...events };
  return new jose.SignJWT({
    iss: 'https://appleid.apple.com',
    aud: BUNDLE_ID,
    iat: now,
    jti: crypto.randomBytes(8).toString('hex'),
    events: eventsAsObject ? event : JSON.stringify(event),
    ...claims,
  }).setProtectedHeader({ alg: 'RS256', kid: KID }).sign(key);
}

function unsignedToken(claims) {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'none' })}.${part(claims)}.`;
}

function apple(env = {}, options = {}) {
  return setup({
    env: { APPLE_TEAM_ID: TEAM_ID, APPLE_SIWA_KEY_ID: KEY_ID, APPLE_SIWA_PRIVATE_KEY_PATH: keyPath, APPLE_BUNDLE_ID: BUNDLE_ID, ...env },
    logger: silent,
    urls: { jwks: jwksUrl, token: 'https://apple.test/auth/token', revoke: 'https://apple.test/auth/revoke' },
    fetchImpl: fakeApple,
    // No timers: each test runs the queue itself.
    setTimer: () => null,
    clearTimer: () => {},
    ...options,
  });
}

/** An Apple account as a sign-in opens it. */
function signIn(subject) {
  return db.signInWithIdentity(
    { provider: 'apple', subject, email: null, emailVerified: false, name: null, picture: '', newUserId: `apple:${subject}` },
    crypto.randomBytes(16).toString('hex'),
    Math.floor(Date.now() / 1000) + 3600,
  ).user;
}

const queue = () => raw.prepare('SELECT * FROM apple_revocations ORDER BY id').all();
const revokedTokens = () => calls.filter((c) => c.url.endsWith('/revoke')).map((c) => c.body.get('token'));

before(async () => {
  jose = await import('jose');
  const pair = await jose.generateKeyPair('RS256');
  appleKey = pair.privateKey;
  otherKey = (await jose.generateKeyPair('RS256')).privateKey;
  const publicJwk = { ...(await jose.exportJWK(pair.publicKey)), kid: KID, alg: 'RS256', use: 'sig' };
  server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ keys: [publicJwk] }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  jwksUrl = `http://127.0.0.1:${server.address().port}/auth/keys`;

  keyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cuevote-apple-'));
  const siwa = await jose.generateKeyPair('ES256', { extractable: true });
  siwaPublicKey = siwa.publicKey;
  keyPath = path.join(keyDir, 'AuthKey.p8');
  fs.writeFileSync(keyPath, await jose.exportPKCS8(siwa.privateKey));
  otherKeyPath = path.join(keyDir, 'Other.p8');
  fs.writeFileSync(otherKeyPath, await jose.exportPKCS8((await jose.generateKeyPair('ES256', { extractable: true })).privateKey));

  const cwd = process.cwd();
  dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cuevote-apple-db-'));
  process.chdir(dbDir);
  try {
    db = require('../db');
  } finally {
    process.chdir(cwd);
  }
  raw = new Database(path.join(dbDir, 'cuevote.db'));
});

after(async () => {
  raw.close();
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dbDir, { recursive: true, force: true });
  fs.rmSync(keyDir, { recursive: true, force: true });
});

describe('Sign in with Apple: configuration', () => {
  it('stays off without the full configuration', () => {
    assert.equal(setup({ env: {}, logger: silent }).enabled, false);
    assert.equal(setup({ env: { APPLE_TEAM_ID: TEAM_ID, APPLE_BUNDLE_ID: BUNDLE_ID }, logger: silent }).enabled, false);
    assert.equal(apple({ APPLE_SIWA_PRIVATE_KEY_PATH: '/nonexistent/key.p8' }).enabled, false);
    assert.equal(apple().enabled, true);
  });
});

describe('Sign in with Apple: identity tokens', () => {
  it('accepts a valid token and reports the account', async () => {
    const nonce = 'a'.repeat(43);
    const account = await apple().verifyIdentityToken(await token({ nonce }), nonce);
    assert.deepEqual(account, {
      sub: '001234.abcdef0123456789.1234',
      email: 'person@example.test',
      emailVerified: true,
      isPrivateEmail: false,
      clientId: BUNDLE_ID,
    });
  });

  it('accepts the Services ID as audience when it is configured', async () => {
    const nonce = 'b'.repeat(43);
    const signed = await token({ nonce, claims: { aud: SERVICES_ID } });
    await assert.rejects(apple().verifyIdentityToken(signed, nonce));
    const account = await apple({ APPLE_SERVICES_ID: SERVICES_ID }).verifyIdentityToken(signed, nonce);
    assert.equal(account.clientId, SERVICES_ID);
  });

  it('takes a nonce once', async () => {
    const instance = apple();
    const nonce = 'c'.repeat(43);
    const signed = await token({ nonce });
    await instance.verifyIdentityToken(signed, nonce);
    await assert.rejects(instance.verifyIdentityToken(signed, nonce), /used before/);
  });

  it('takes a nonce once also across a restart, and until the token can no longer pass', async () => {
    const nonce = 'r'.repeat(43);
    const signed = await token({ nonce });
    await apple({}, { db }).verifyIdentityToken(signed, nonce);
    // A new instance on the same database, as after a restart.
    await assert.rejects(apple({}, { db }).verifyIdentityToken(signed, nonce), /used before/);

    // Kept past the token's expiry while the clock tolerance still lets it pass.
    const exp = Math.floor(Date.now() / 1000) + 600;
    assert.equal(db.takeAppleNonce('h1', exp + 30, exp - 10), true);
    assert.equal(db.takeAppleNonce('h1', exp + 30, exp + 20), false);
    // Gone once no token with it can pass any more.
    assert.equal(db.takeAppleNonce('h1', exp + 90, exp + 31), true);
  });

  it('refuses a wrong nonce, a foreign key, issuer, audience or an expired token', async () => {
    const instance = apple();
    const nonce = 'd'.repeat(43);
    const now = Math.floor(Date.now() / 1000);
    await assert.rejects(instance.verifyIdentityToken(await token({ nonce }), 'e'.repeat(43)), /Nonce/);
    await assert.rejects(instance.verifyIdentityToken(await token({ nonce }), 'short'));
    await assert.rejects(instance.verifyIdentityToken(await token({ nonce, key: otherKey }), nonce));
    await assert.rejects(instance.verifyIdentityToken(await token({ nonce, claims: { iss: 'https://evil.example' } }), nonce));
    await assert.rejects(instance.verifyIdentityToken(await token({ nonce, claims: { aud: 'com.example.other' } }), nonce));
    await assert.rejects(instance.verifyIdentityToken(await token({ nonce, claims: { iat: now - 7200, exp: now - 3600 } }), nonce));
    await assert.rejects(instance.verifyIdentityToken(await token({ nonce, claims: { nonce: undefined } }), nonce));
  });

  it('marks relay addresses as private, also without the claim', async () => {
    const nonce = 'f'.repeat(43);
    const account = await apple().verifyIdentityToken(await token({ nonce, claims: { email: 'x1y2z3@privaterelay.appleid.com', is_private_email: undefined } }), nonce);
    assert.equal(account.isPrivateEmail, true);
  });
});

describe('Sign in with Apple: server-to-server notifications', () => {
  it('reads a notification Apple signed: type, subject, event time in seconds, relay address', async () => {
    const now = Math.floor(Date.now() / 1000);
    const event = await apple().verifyNotification(await notification({
      events: { type: 'email-disabled', sub: 'n-1', email: 'x1y2@privaterelay.appleid.com', is_private_email: 'true', event_time: now * 1000 },
    }));
    const { remember, ...read } = event;
    assert.equal(typeof remember, 'function');
    assert.deepEqual(read, { type: 'email-disabled', sub: 'n-1', email: 'x1y2@privaterelay.appleid.com', isPrivateEmail: true, eventTime: now, duplicate: false });
    // The events claim as an object, and an event time in seconds.
    const second = await apple().verifyNotification(await notification({ events: { event_time: now - 5 }, eventsAsObject: true }));
    assert.equal(second.type, 'consent-revoked');
    assert.equal(second.eventTime, now - 5);
  });

  it('knows a handled notification again, also across a restart, but not one that was not handled', async () => {
    const signed = await notification({ events: { type: 'account-delete', sub: 'n-2' } });
    const first = await apple({}, { db }).verifyNotification(signed);
    assert.equal(first.duplicate, false);
    // Handling failed: Apple's next delivery is taken as new.
    assert.equal((await apple({}, { db }).verifyNotification(signed)).duplicate, false);
    first.remember();
    // A new instance on the same database, as after a restart.
    assert.equal((await apple({}, { db }).verifyNotification(signed)).duplicate, true);
    // Without a database, in memory.
    const memory = apple();
    (await memory.verifyNotification(signed)).remember();
    assert.equal((await memory.verifyNotification(signed)).duplicate, true);
  });

  it('refuses what is no notification from Apple for this app, with 400', async () => {
    const old = Math.floor(Date.now() / 1000) - 8 * DAY;
    const refused = [
      undefined,
      '',
      'not-a-jwt',
      await notification({ key: otherKey }),
      await notification({ claims: { iss: 'https://example.test' } }),
      await notification({ claims: { aud: 'com.example.other' } }),
      await notification({ claims: { iat: old } }),
      await notification({ claims: { events: undefined } }),
      await notification({ claims: { events: '{not json' } }),
      await notification({ events: { sub: '' } }),
      await notification({ events: { type: undefined } }),
      unsignedToken({ iss: 'https://appleid.apple.com', aud: BUNDLE_ID, iat: Math.floor(Date.now() / 1000), events: '{}' }),
    ];
    for (const signed of refused) {
      await assert.rejects(apple().verifyNotification(signed), (err) => err.status === 400, String(signed).slice(0, 40));
    }
  });

  it('answers 503 while Apple\'s keys cannot be fetched, so Apple sends it again', async () => {
    const closed = http.createServer();
    await new Promise((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const { port } = closed.address();
    await new Promise((resolve) => closed.close(resolve));
    const unreachable = apple({}, { urls: { jwks: `http://127.0.0.1:${port}/auth/keys`, token: 'https://apple.test/auth/token', revoke: 'https://apple.test/auth/revoke' } });
    await assert.rejects(unreachable.verifyNotification(await notification()), (err) => err.status === 503);
  });

  it('is off without the configuration', async () => {
    await assert.rejects(setup({ env: {}, logger: silent }).verifyNotification(await notification()), (err) => err.status === 404);
  });
});

describe('Sign in with Apple: refresh tokens', () => {
  it('exchanges the code with a client secret signed by the key, and stores the token encrypted', async () => {
    const instance = apple();
    calls.length = 0;
    const stored = await instance.exchangeCode('code-1', BUNDLE_ID, '001234.abcdef0123456789.1234');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://apple.test/auth/token');
    assert.equal(calls[0].body.get('grant_type'), 'authorization_code');
    assert.equal(calls[0].body.get('client_id'), BUNDLE_ID);
    const secret = await jose.jwtVerify(calls[0].body.get('client_secret'), siwaPublicKey, { issuer: TEAM_ID, audience: 'https://appleid.apple.com', subject: BUNDLE_ID });
    assert.equal(secret.protectedHeader.kid, KEY_ID);
    assert.ok(secret.payload.exp - secret.payload.iat <= 300);
    assert.ok(!stored.includes('refresh-code-1'), 'the stored form is not the token');
    assert.deepEqual(instance.decrypt(stored), { token: 'refresh-code-1', clientId: BUNDLE_ID });
  });

  it('refuses a code of another Apple account', async () => {
    await assert.rejects(apple().exchangeCode('foreign', BUNDLE_ID, 'me'), /another Apple account/);
  });

  it('cannot read tokens encrypted with another key', async () => {
    const stored = apple().encrypt({ token: 't', clientId: BUNDLE_ID });
    assert.throws(() => apple({ APPLE_SIWA_PRIVATE_KEY_PATH: otherKeyPath }).decrypt(stored));
  });

  it('reads its tokens from a copy of the key file with other line breaks', async () => {
    const stored = apple().encrypt({ token: 't', clientId: BUNDLE_ID });
    const copy = path.join(keyDir, 'Copy.p8');
    fs.writeFileSync(copy, `${fs.readFileSync(keyPath, 'utf8').trim().replace(/\n/g, '\r\n')}\r\n\r\n`);
    assert.deepEqual(apple({ APPLE_SIWA_PRIVATE_KEY_PATH: copy }).decrypt(stored), { token: 't', clientId: BUNDLE_ID });
  });

  it('keeps the token of a redeemed code, or queues and revokes it when the account is already gone', async () => {
    raw.exec('DELETE FROM apple_revocations');
    const instance = apple({}, { db });
    signIn('sub-2');
    calls.length = 0;
    assert.equal(await instance.redeemCode('code-2', BUNDLE_ID, 'sub-2'), 'stored');
    const stored = raw.prepare("SELECT refresh_token FROM user_identities WHERE provider = 'apple' AND subject = 'sub-2'").get().refresh_token;
    assert.deepEqual(instance.decrypt(stored), { token: 'refresh-code-2', clientId: BUNDLE_ID });
    assert.deepEqual(revokedTokens(), []);

    // No identity any more: the token is queued, and the queue is worked at once.
    calls.length = 0;
    assert.equal(await instance.redeemCode('code-3', BUNDLE_ID, 'sub-3'), 'queued');
    assert.deepEqual(revokedTokens(), ['refresh-code-3']);
    assert.equal(queue().length, 0);
  });
});

describe('Sign in with Apple: a key change', () => {
  // keyPath is the key the tokens were stored under; otherKeyPath the new one.
  const rotated = (extra = {}, options = {}) => apple({ APPLE_SIWA_PRIVATE_KEY_PATH: otherKeyPath, APPLE_SIWA_PREVIOUS_KEY_PATH: keyPath, ...extra }, { db, ...options });

  beforeEach(() => {
    raw.exec('DELETE FROM apple_revocations');
    // No tokens left by the tests before.
    raw.exec('UPDATE user_identities SET refresh_token = NULL');
    calls.length = 0;
    revokeStatus = 200;
  });

  it('reads tokens stored under the previous key, and encrypts new ones under the current key', () => {
    const before = apple().encrypt({ token: 'old', clientId: BUNDLE_ID });
    const instance = rotated();
    assert.deepEqual(instance.decrypt(before), { token: 'old', clientId: BUNDLE_ID });
    const after = instance.encrypt({ token: 'new', clientId: BUNDLE_ID });
    assert.deepEqual(apple({ APPLE_SIWA_PRIVATE_KEY_PATH: otherKeyPath }).decrypt(after), { token: 'new', clientId: BUNDLE_ID });
  });

  it('moves every stored token to the current key at start, and counts what neither key opens', async () => {
    const old = apple();
    signIn('k-1');
    db.setIdentityRefreshToken('apple', 'k-1', old.encrypt({ token: 'refresh-k-1', clientId: BUNDLE_ID }));
    db.queueAppleRevocation(old.encrypt({ token: 'refresh-k-2', clientId: BUNDLE_ID }));
    // Stored under the current key already, and under a third key.
    signIn('k-3');
    db.setIdentityRefreshToken('apple', 'k-3', apple({ APPLE_SIWA_PRIVATE_KEY_PATH: otherKeyPath }).encrypt({ token: 'refresh-k-3', clientId: BUNDLE_ID }));
    db.queueAppleRevocation('v1.AAAA.BBBB.CCCC');

    const log = recorder();
    assert.deepEqual(rotated({}, { logger: log }).reencryptStoredTokens(), { reencrypted: 2, unreadable: 1 });
    assert.match(log.lines.info.join('\n'), /Encrypted 2 stored Sign in with Apple token\(s\) again/);
    assert.match(log.lines.warn.join('\n'), /1 stored Sign in with Apple token\(s\) open with neither/);
    assert.ok(!/refresh-k|v1\./.test(log.all()), 'counts only in the log');

    // Without the previous key, the current key opens them all.
    const current = apple({ APPLE_SIWA_PRIVATE_KEY_PATH: otherKeyPath }, { db });
    const identityToken = (subject) => raw.prepare("SELECT refresh_token FROM user_identities WHERE provider = 'apple' AND subject = ?").get(subject).refresh_token;
    assert.equal(current.decrypt(identityToken('k-1')).token, 'refresh-k-1');
    assert.equal(current.decrypt(identityToken('k-3')).token, 'refresh-k-3');
    assert.equal(current.decrypt(queue()[0].token).token, 'refresh-k-2');
    // A second start has nothing left to move.
    assert.deepEqual(rotated().reencryptStoredTokens(), { reencrypted: 0, unreadable: 1 });
    // And the queue revokes what it can open.
    assert.equal((await current.processRevocations({ all: true })).revoked, 1);
    assert.deepEqual(revokedTokens(), ['refresh-k-2']);
    db.deleteUser('apple:k-1');
    db.deleteUser('apple:k-3');
  });

  it('stays on when the previous key file cannot be read, and says so', () => {
    const log = recorder();
    const instance = rotated({ APPLE_SIWA_PREVIOUS_KEY_PATH: path.join(keyDir, 'missing.p8') }, { logger: log });
    assert.equal(instance.enabled, true);
    assert.match(log.lines.error.join('\n'), /Cannot read the previous Sign in with Apple key/);
  });
});

describe('Sign in with Apple: revoking the tokens of deleted accounts', () => {
  beforeEach(() => {
    raw.exec('DELETE FROM apple_revocations');
    calls.length = 0;
    revokeStatus = 200;
  });

  it('queues the token of an Apple identity that goes, however it goes', () => {
    signIn('q-1');
    db.setIdentityRefreshToken('apple', 'q-1', 'v1.one');
    assert.deepEqual(db.appleIdentitiesOf('apple:q-1'), [{ subject: 'q-1', hasToken: true }]);
    assert.equal(db.deleteUser('apple:q-1').appleTokens, 1);
    // The users row alone, as code from before migration 014 deletes it: the
    // identity goes by its foreign key, and its token is queued all the same.
    signIn('q-2');
    db.setIdentityRefreshToken('apple', 'q-2', 'v1.two');
    raw.pragma('foreign_keys = ON');
    raw.prepare("DELETE FROM sessions WHERE user_id = 'apple:q-2'").run();
    raw.prepare("DELETE FROM users WHERE id = 'apple:q-2'").run();
    // Nothing to queue without a token, and a new token is not a deletion.
    signIn('q-3');
    assert.equal(db.deleteUser('apple:q-3').appleTokens, 0);
    signIn('q-4');
    db.setIdentityRefreshToken('apple', 'q-4', 'v1.first');
    db.setIdentityRefreshToken('apple', 'q-4', 'v1.second');
    assert.deepEqual(queue().map((row) => row.token), ['v1.one', 'v1.two']);
    db.deleteUser('apple:q-4');
  });

  it('revokes a queued token at once and forgets it', async () => {
    const instance = apple({}, { db });
    db.queueAppleRevocation(instance.encrypt({ token: 'refresh-q', clientId: BUNDLE_ID }));
    assert.deepEqual(await instance.processRevocations(), { revoked: 1, waiting: 0, givenUp: 0 });
    assert.deepEqual(revokedTokens(), ['refresh-q']);
    const revoke = calls.find((c) => c.url === 'https://apple.test/auth/revoke');
    assert.equal(revoke.body.get('token_type_hint'), 'refresh_token');
    assert.equal(revoke.body.get('client_id'), BUNDLE_ID);
    assert.equal(queue().length, 0);
  });

  it('keeps a token Apple did not confirm, and tries again when it is due and after a restart', async () => {
    const timers = [];
    const instance = apple({}, { db, setTimer: (callback, ms) => timers.push(ms) });
    db.queueAppleRevocation(instance.encrypt({ token: 'refresh-later', clientId: BUNDLE_ID }));
    revokeStatus = 503;
    assert.deepEqual(await instance.processRevocations(), { revoked: 0, waiting: 1, givenUp: 0 });
    const [entry] = queue();
    assert.equal(entry.attempts, 1);
    assert.ok(!entry.token.includes('refresh-later'), 'still encrypted');
    const pause = entry.next_attempt_at - Math.floor(Date.now() / 1000);
    assert.ok(pause >= 59 && pause <= 60, `the first pause is a minute, not ${pause} s`);
    assert.ok(timers.at(-1) > 55_000 && timers.at(-1) <= 60_000, 'the next run is set for then');

    // Not due yet: nothing is tried.
    revokeStatus = 200;
    calls.length = 0;
    assert.deepEqual(await instance.processRevocations(), { revoked: 0, waiting: 0, givenUp: 0 });
    assert.equal(calls.length, 0);
    // A new instance on the same database, as after a restart, tries them all.
    assert.deepEqual(await apple({}, { db }).processRevocations({ all: true }), { revoked: 1, waiting: 0, givenUp: 0 });
    assert.deepEqual(revokedTokens(), ['refresh-later']);
    assert.equal(queue().length, 0);
  });

  it('waits longer after each failed try, then a day', async () => {
    let clock = Math.floor(Date.now() / 1000);
    const instance = apple({}, { db, now: () => clock * 1000 });
    db.queueAppleRevocation(instance.encrypt({ token: 'refresh-down', clientId: BUNDLE_ID }));
    revokeStatus = 500;
    const pauses = [];
    for (let i = 0; i < 7; i++) {
      await instance.processRevocations();
      const [entry] = queue();
      pauses.push(entry.next_attempt_at - clock);
      clock = entry.next_attempt_at;
    }
    assert.deepEqual(pauses, [60, 300, 1800, 7200, 43200, DAY, DAY]);
    assert.equal(queue()[0].attempts, 7);
  });

  it('gives up 29 days after the deletion, with an error in the log and no token in it', async () => {
    const log = recorder();
    const instance = apple({}, { db, logger: log });
    db.queueAppleRevocation(instance.encrypt({ token: 'refresh-gone', clientId: BUNDLE_ID }));
    // One no key opens: tried like any other.
    db.queueAppleRevocation('v1.AAAA.BBBB.CCCC');
    revokeStatus = 503;
    assert.deepEqual(await instance.processRevocations(), { revoked: 0, waiting: 2, givenUp: 0 });
    assert.equal(calls.length, 1, 'only the readable one reaches Apple');
    assert.match(log.lines.warn.join('\n'), /cannot be decrypted/);
    raw.prepare('UPDATE apple_revocations SET created_at = created_at - ?').run(29 * DAY);
    assert.deepEqual(await instance.processRevocations({ all: true }), { revoked: 0, waiting: 0, givenUp: 2 });
    assert.equal(queue().length, 0);
    assert.equal(log.lines.error.filter((line) => line.includes('Gave up revoking')).length, 2);
    assert.ok(!log.all().includes('refresh-gone'));
  });

  it('keeps no token longer than 30 days after the deletion when Apple never confirms', async () => {
    let clock = Math.floor(Date.now() / 1000);
    const instance = apple({}, { db, now: () => clock * 1000 });
    db.queueAppleRevocation(instance.encrypt({ token: 'refresh-never', clientId: BUNDLE_ID }));
    const deletedAt = queue()[0].created_at;
    revokeStatus = 503;
    for (let tries = 1; queue().length; tries++) {
      assert.ok(tries < 50, 'it is given up');
      clock = Math.max(clock, queue()[0].next_attempt_at);
      await instance.processRevocations();
    }
    const days = (clock - deletedAt) / DAY;
    assert.ok(days >= 29 && days <= 30, `given up after ${days} days`);
  });

  it('only reports the queue while Sign in with Apple is off', async () => {
    const log = recorder();
    const off = setup({ env: {}, logger: log, db, setTimer: () => assert.fail('no timer while off') });
    db.queueAppleRevocation('v1.waiting');
    db.queueAppleRevocation('v1.old');
    raw.prepare("UPDATE apple_revocations SET created_at = created_at - ? WHERE token = 'v1.old'").run(29 * DAY + 1);
    assert.deepEqual(await off.processRevocations({ all: true }), { revoked: 0, waiting: 1, givenUp: 1 });
    assert.equal(calls.length, 0);
    assert.deepEqual(queue().map((row) => row.token), ['v1.waiting']);
    assert.match(log.lines.warn.join('\n'), /1 Sign in with Apple token\(s\) of deleted accounts wait/);
    assert.match(log.lines.error.join('\n'), /Gave up revoking 1/);
  });

  it('warns about a deleted Apple account without a token, unless its code is still being redeemed', async () => {
    const log = recorder();
    const instance = apple({}, { db, logger: log });
    assert.equal(instance.accountDeleted([{ subject: 'w-1', hasToken: false }]), null);
    assert.equal(log.lines.warn.length, 1);
    assert.ok(!log.all().includes('w-1'), 'no Apple id in the log');

    // The code is with Apple when the account goes: its token is queued and
    // revoked when Apple answers, and nothing is said about a missing token.
    const pending = instance.redeemCode('held-code', BUNDLE_ID, 'w-2');
    while (!releaseHeld) await new Promise((resolve) => setImmediate(resolve));
    instance.accountDeleted([{ subject: 'w-2', hasToken: false }]);
    assert.equal(log.lines.warn.length, 1);
    releaseHeld();
    releaseHeld = null;
    assert.equal(await pending, 'queued');
    assert.deepEqual(revokedTokens(), ['refresh-held-code']);

    // An account with a token: revoked at once.
    db.queueAppleRevocation(instance.encrypt({ token: 'refresh-w-3', clientId: BUNDLE_ID }));
    assert.deepEqual(await instance.accountDeleted([{ subject: 'w-3', hasToken: true }]), { revoked: 1, waiting: 0, givenUp: 0 });
    assert.equal(log.lines.warn.length, 1);
  });
});
