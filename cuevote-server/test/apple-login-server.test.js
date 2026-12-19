// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Sign in with Apple over the wire: the real server with Apple's endpoints
// answered by helpers/apple-probe.js and keys made here.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const WebSocket = require('ws');
const { ORIGIN, makeWorkDir, startServer, request, waitFor } = require('./helpers/server');
const { sha256Hex } = require('../apple-sign-in');

const BUNDLE_ID = 'com.cuevote.app';
let jose;
let appleKey;
let jwks;

async function identityToken(sub, email, nonce) {
  const now = Math.floor(Date.now() / 1000);
  return new jose.SignJWT({ iss: 'https://appleid.apple.com', aud: BUNDLE_ID, sub, email, email_verified: 'true', is_private_email: 'false', nonce: sha256Hex(nonce), iat: now, exp: now + 600 })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .sign(appleKey);
}

/** A socket that keeps every message from the first one on. */
function open(port) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/?clientId=${Math.random().toString(36).slice(2)}`, { origin: ORIGIN });
    ws.received = [];
    ws.on('message', (data) => ws.received.push(JSON.parse(data)));
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

before(async () => {
  jose = await import('jose');
  const pair = await jose.generateKeyPair('RS256');
  appleKey = pair.privateKey;
  jwks = JSON.stringify({ keys: [{ ...(await jose.exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }] });
});

describe('Sign in with Apple over the wire', () => {
  let dir;
  let server;
  let log;
  const sockets = [];

  before(async () => {
    dir = makeWorkDir();
    const siwa = await jose.generateKeyPair('ES256', { extractable: true });
    fs.writeFileSync(path.join(dir, 'AuthKey.p8'), await jose.exportPKCS8(siwa.privateKey));
    log = path.join(dir, 'apple-calls.log');
    fs.writeFileSync(log, '');
    const cwd = process.cwd();
    process.chdir(dir);
    const db = require('../db');
    process.chdir(cwd);
    db.upsertUser({ id: 'google-1', email: 'shared@example.test', name: 'Google Person', picture: '' });
    server = await startServer({
      cwd: dir,
      preload: [path.join(__dirname, 'helpers', 'apple-probe.js')],
      env: {
        APPLE_TEAM_ID: 'TEAM123456',
        APPLE_SIWA_KEY_ID: 'KEY1234567',
        APPLE_SIWA_PRIVATE_KEY_PATH: path.join(dir, 'AuthKey.p8'),
        APPLE_BUNDLE_ID: BUNDLE_ID,
        CUEVOTE_TEST_APPLE_JWKS: jwks,
        CUEVOTE_TEST_APPLE_LOG: log,
      },
    });
  });

  after(async () => {
    for (const ws of sockets) ws.close();
    await server?.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const calls = () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);

  it('tells the page that Apple sign-in is on', async () => {
    const ws = await open(server.port);
    sockets.push(ws);
    await waitFor(() => ws.received.some((m) => m.type === 'FEATURES'), { what: 'FEATURES' });
    assert.deepEqual(ws.received.find((m) => m.type === 'FEATURES').payload, { appleSignIn: true });
  });

  it('signs in, stores Apple\'s refresh token, refuses a replay, and revokes on deletion', async () => {
    const ws = await open(server.port);
    sockets.push(ws);
    const nonce = 'n'.repeat(43);
    const login = { type: 'LOGIN', payload: { apple: { identityToken: await identityToken('001.apple', 'new@example.test', nonce), authorizationCode: 'code-1', nonce, givenName: 'Ada', familyName: 'Lovelace' } } };
    const reply = await request(ws, login, (m) => m.type === 'LOGIN_SUCCESS' || m.type === 'error');
    assert.equal(reply.type, 'LOGIN_SUCCESS');
    assert.equal(reply.payload.user.id, 'apple:001.apple');
    assert.equal(reply.payload.user.name, 'Ada Lovelace');
    await waitFor(() => calls().includes(`token:${BUNDLE_ID}:code-1`), { what: 'the code exchange' });

    const replay = await request(ws, login, (m) => m.type === 'LOGIN_SUCCESS' || m.type === 'error');
    assert.equal(replay.type, 'error');

    const deleted = await request(ws, { type: 'DELETE_ACCOUNT', payload: {} }, (m) => m.type === 'DELETE_ACCOUNT_SUCCESS' || m.type === 'error');
    assert.equal(deleted.type, 'DELETE_ACCOUNT_SUCCESS');
    await waitFor(() => calls().includes(`revoke:${BUNDLE_ID}:refresh-code-1`), { what: 'the revocation' });
  });

  it('revokes the token of an account deleted before Apple answered the code', async () => {
    const ws = await open(server.port);
    sockets.push(ws);
    const nonce = 's'.repeat(43);
    const login = { type: 'LOGIN', payload: { apple: { identityToken: await identityToken('004.apple', null, nonce), authorizationCode: 'slow-code-4', nonce } } };
    const reply = await request(ws, login, (m) => m.type === 'LOGIN_SUCCESS' || m.type === 'error');
    assert.equal(reply.type, 'LOGIN_SUCCESS');
    // Deleted at once, while the code exchange still waits for Apple.
    const deleted = await request(ws, { type: 'DELETE_ACCOUNT', payload: {} }, (m) => m.type === 'DELETE_ACCOUNT_SUCCESS' || m.type === 'error');
    assert.equal(deleted.type, 'DELETE_ACCOUNT_SUCCESS');
    assert.ok(!calls().includes(`token:${BUNDLE_ID}:slow-code-4`), 'the deletion came first');
    await waitFor(() => calls().includes(`revoke:${BUNDLE_ID}:refresh-slow-code-4`), { what: 'the revocation of the late token' });
  });

  it('shows no placeholder address to the owner of an account without one', async () => {
    const ws = await open(server.port);
    sockets.push(ws);
    const nonce = 'p'.repeat(43);
    const token = await identityToken('003.apple', undefined, nonce);
    const reply = await request(ws, { type: 'LOGIN', payload: { apple: { identityToken: token, nonce } } }, (m) => m.type === 'LOGIN_SUCCESS' || m.type === 'error');
    assert.equal(reply.type, 'LOGIN_SUCCESS');
    assert.equal(reply.payload.user.id, 'apple:003.apple');
    assert.equal(reply.payload.user.email, null);
    // Accepting the rules sends the account back the same way.
    const accepted = await request(ws, { type: 'ACCEPT_TERMS', payload: { version: 1 } }, (m) => m.type === 'TERMS_ACCEPTED' || m.type === 'error');
    assert.equal(accepted.type, 'TERMS_ACCEPTED');
    assert.equal(accepted.payload.user.id, 'apple:003.apple');
    assert.equal(accepted.payload.user.email, null);
  });

  it('opens an account of its own, not the one with the same verified address', async () => {
    const ws = await open(server.port);
    sockets.push(ws);
    const nonce = 'm'.repeat(43);
    const reply = await request(ws, { type: 'LOGIN', payload: { apple: { identityToken: await identityToken('002.apple', 'shared@example.test', nonce), nonce } } }, (m) => m.type === 'LOGIN_SUCCESS' || m.type === 'error');
    assert.equal(reply.type, 'LOGIN_SUCCESS');
    assert.equal(reply.payload.user.id, 'apple:002.apple');
    // The address stays with the account that had it.
    assert.equal(reply.payload.user.email, null);
  });
});

describe('Revoking at Apple when Apple does not answer', () => {
  let dir;
  let log;
  let server;
  const sockets = [];

  const env = (extra = {}) => ({
    APPLE_TEAM_ID: 'TEAM123456',
    APPLE_SIWA_KEY_ID: 'KEY1234567',
    APPLE_SIWA_PRIVATE_KEY_PATH: path.join(dir, 'AuthKey.p8'),
    APPLE_BUNDLE_ID: BUNDLE_ID,
    CUEVOTE_TEST_APPLE_JWKS: jwks,
    CUEVOTE_TEST_APPLE_LOG: log,
    ...extra,
  });
  const start = (extra) => startServer({ cwd: dir, preload: [path.join(__dirname, 'helpers', 'apple-probe.js')], env: env(extra) });
  const calls = () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);
  const read = (sql) => {
    const raw = new Database(path.join(dir, 'cuevote.db'), { readonly: true });
    try {
      return raw.prepare(sql).all();
    } finally {
      raw.close();
    }
  };
  async function signIn(sub, nonce, code) {
    const ws = await open(server.port);
    sockets.push(ws);
    const apple = { identityToken: await identityToken(sub, null, nonce), nonce, ...(code ? { authorizationCode: code } : {}) };
    const reply = await request(ws, { type: 'LOGIN', payload: { apple } }, (m) => m.type === 'LOGIN_SUCCESS' || m.type === 'error');
    assert.equal(reply.type, 'LOGIN_SUCCESS');
    return ws;
  }
  const deleteAccount = async (ws) => {
    const reply = await request(ws, { type: 'DELETE_ACCOUNT', payload: {} }, (m) => m.type === 'DELETE_ACCOUNT_SUCCESS' || m.type === 'error');
    assert.equal(reply.type, 'DELETE_ACCOUNT_SUCCESS');
  };

  before(async () => {
    dir = makeWorkDir();
    const siwa = await jose.generateKeyPair('ES256', { extractable: true });
    fs.writeFileSync(path.join(dir, 'AuthKey.p8'), await jose.exportPKCS8(siwa.privateKey));
    // The key after a key change.
    const next = await jose.generateKeyPair('ES256', { extractable: true });
    fs.writeFileSync(path.join(dir, 'AuthKey2.p8'), await jose.exportPKCS8(next.privateKey));
    log = path.join(dir, 'apple-calls.log');
    fs.writeFileSync(log, '');
  });

  after(async () => {
    for (const ws of sockets) ws.close();
    await server?.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('keeps the token of a deleted account until Apple confirms, also across a restart', async () => {
    server = await start({ CUEVOTE_TEST_APPLE_REVOKE_STATUS: '503' });
    const ws = await signIn('010.apple', 'q'.repeat(43), 'code-10');
    await waitFor(() => read("SELECT 1 FROM user_identities WHERE subject = '010.apple' AND refresh_token IS NOT NULL").length === 1, { what: 'the stored token' });
    await deleteAccount(ws);
    // Tried at once; Apple fails, and the token waits, still encrypted.
    await waitFor(() => calls().includes(`revoke-refused:${BUNDLE_ID}:refresh-code-10`), { what: 'the first try' });
    await waitFor(() => read('SELECT attempts FROM apple_revocations').some((row) => row.attempts === 1), { what: 'the next try in the queue' });
    const [queued] = read('SELECT token FROM apple_revocations');
    assert.ok(!queued.token.includes('refresh-code-10'));
    await server.stop();

    // Apple works again; the restart tries what waits.
    server = await start();
    await waitFor(() => calls().includes(`revoke:${BUNDLE_ID}:refresh-code-10`), { what: 'the revocation after the restart' });
    await waitFor(() => read('SELECT id FROM apple_revocations').length === 0, { what: 'an empty queue' });
    const lines = server.logLines().map((line) => String(line.msg));
    assert.ok(lines.some((line) => line.includes('Revoked 1 Sign in with Apple token(s) of deleted accounts')));
  });

  it('warns, without any id, when a deleted Apple account had no token to revoke', async () => {
    const ws = await signIn('011.apple', 'u'.repeat(43), null);
    await deleteAccount(ws);
    await waitFor(() => server.logLines().some((line) => String(line.msg).includes('had no stored refresh token')), { what: 'the warning' });
    assert.ok(!server.output().includes('011.apple'), 'the Apple id is in no log line');
  });

  it('moves a waiting token to a new key at start, and revokes it with that key', async () => {
    await server.stop();
    server = await start({ CUEVOTE_TEST_APPLE_REVOKE_STATUS: '503' });
    const ws = await signIn('012.apple', 'k'.repeat(43), 'code-12');
    await waitFor(() => read("SELECT 1 FROM user_identities WHERE subject = '012.apple' AND refresh_token IS NOT NULL").length === 1, { what: 'the stored token' });
    await deleteAccount(ws);
    await waitFor(() => read('SELECT attempts FROM apple_revocations').some((row) => row.attempts === 1), { what: 'the next try in the queue' });
    const [before] = read('SELECT token FROM apple_revocations');
    await server.stop();

    server = await start({ APPLE_SIWA_PRIVATE_KEY_PATH: path.join(dir, 'AuthKey2.p8'), APPLE_SIWA_PREVIOUS_KEY_PATH: path.join(dir, 'AuthKey.p8') });
    await waitFor(() => calls().includes(`revoke:${BUNDLE_ID}:refresh-code-12`), { what: 'the revocation after the key change' });
    const lines = server.logLines().map((line) => String(line.msg));
    assert.ok(lines.some((line) => line.includes('Encrypted 1 stored Sign in with Apple token(s) again under the current key')));
    assert.ok(!server.output().includes(before.token), 'no token in the log');
  });

  it('revokes the tokens of accounts deleted while it was not running, and clears what they left', async () => {
    await server.stop();
    server = await start();
    await signIn('013.apple', 'm'.repeat(43), 'code-13');
    await signIn('014.apple', 'n'.repeat(43), 'code-14');
    await waitFor(() => read("SELECT 1 FROM user_identities WHERE subject IN ('013.apple', '014.apple') AND refresh_token IS NOT NULL").length === 2, { what: 'the stored tokens' });
    await server.stop();
    // One deleted as code from before migration 014 deletes (foreign keys on:
    // the identity goes with the account), one by hand with them off (the
    // identity stays behind).
    const raw = new Database(path.join(dir, 'cuevote.db'));
    try {
      raw.pragma('foreign_keys = ON');
      raw.prepare("DELETE FROM sessions WHERE user_id = 'apple:013.apple'").run();
      raw.prepare("DELETE FROM users WHERE id = 'apple:013.apple'").run();
      raw.pragma('foreign_keys = OFF');
      raw.prepare("DELETE FROM sessions WHERE user_id = 'apple:014.apple'").run();
      raw.prepare("DELETE FROM users WHERE id = 'apple:014.apple'").run();
    } finally {
      raw.close();
    }

    server = await start();
    await waitFor(() => calls().includes(`revoke:${BUNDLE_ID}:refresh-code-13`) && calls().includes(`revoke:${BUNDLE_ID}:refresh-code-14`), { what: 'both revocations' });
    assert.equal(read("SELECT 1 FROM user_identities WHERE subject IN ('013.apple', '014.apple')").length, 0);
    await waitFor(() => read('SELECT id FROM apple_revocations').length === 0, { what: 'an empty queue' });
    const lines = server.logLines().map((line) => String(line.msg));
    assert.ok(lines.some((line) => line.includes('Removed 1 sign-in identity of deleted accounts; Apple tokens queued for revocation: 1.')));
    assert.ok(!server.output().includes('013.apple') && !server.output().includes('014.apple'), 'no Apple id in the log');
  });
});

describe('Sign in with Apple switched off', () => {
  it('says so, and refuses Apple sign-ins', async () => {
    const dir = makeWorkDir();
    const server = await startServer({ cwd: dir });
    try {
      const ws = await open(server.port);
      await waitFor(() => ws.received.some((m) => m.type === 'FEATURES'), { what: 'FEATURES' });
      assert.deepEqual(ws.received.find((m) => m.type === 'FEATURES').payload, { appleSignIn: false });
      const reply = await request(ws, { type: 'LOGIN', payload: { apple: { identityToken: 'x.y.z', nonce: 'n'.repeat(43) } } }, (m) => m.type === 'LOGIN_SUCCESS' || m.type === 'error');
      assert.equal(reply.code, 'APPLE_SIGN_IN_OFF');
      ws.close();
    } finally {
      await server.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
