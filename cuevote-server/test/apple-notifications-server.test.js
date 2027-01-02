// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Apple's Sign in with Apple server-to-server notifications end to end: the
// real server in a child process with a throwaway database, Apple's endpoints
// answered by helpers/apple-probe.js with keys made here, and notifications
// signed with those keys posted to /api/apple/server-notifications. Nothing
// here talks to Apple.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { makeWorkDir, freePort, startServer, connect, request, joinRoom, waitFor } = require('./helpers/server');
const { sha256Hex } = require('../apple-sign-in');

const BUNDLE_ID = 'com.cuevote.app';
const MCP_SECRET = 'mcp-secret-mcp-secret-mcp-secret';
const PATH = '/api/apple/server-notifications';
let jose;
let appleKey;
let otherKey;
let jwks;

before(async () => {
  jose = await import('jose');
  const pair = await jose.generateKeyPair('RS256');
  appleKey = pair.privateKey;
  otherKey = (await jose.generateKeyPair('RS256')).privateKey;
  jwks = JSON.stringify({ keys: [{ ...(await jose.exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }] });
});

async function identityToken(sub, email, nonce) {
  const now = Math.floor(Date.now() / 1000);
  const relay = typeof email === 'string' && email.endsWith('@privaterelay.appleid.com');
  return new jose.SignJWT({ iss: 'https://appleid.apple.com', aud: BUNDLE_ID, sub, email, email_verified: 'true', is_private_email: relay ? 'true' : 'false', nonce: sha256Hex(nonce), iat: now, exp: now + 600 })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .sign(appleKey);
}

/** A notification as Apple signs it; `at` is the event time in seconds. */
async function notification(type, sub, { at = Math.floor(Date.now() / 1000), key = appleKey, email } = {}) {
  const events = { type, sub, event_time: at * 1000, ...(email ? { email, is_private_email: 'true' } : {}) };
  return new jose.SignJWT({ iss: 'https://appleid.apple.com', aud: BUNDLE_ID, iat: Math.floor(Date.now() / 1000), jti: crypto.randomBytes(8).toString('hex'), events: JSON.stringify(events) })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .sign(key);
}

describe('Apple server notifications', () => {
  let dir;
  let log;
  let server;
  let adminPort;
  const sockets = [];

  const post = (body, headers = {}) => fetch(`http://127.0.0.1:${server.port}${PATH}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  const notify = async (...args) => (await post({ payload: await notification(...args) })).status;
  const calls = () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);
  const read = (sql, ...params) => {
    const raw = new Database(path.join(dir, 'cuevote.db'), { readonly: true });
    try {
      return raw.prepare(sql).all(...params);
    } finally {
      raw.close();
    }
  };
  const messages = new WeakMap();
  async function open() {
    const ws = await connect(server.port);
    sockets.push(ws);
    messages.set(ws, []);
    ws.on('message', (data) => messages.get(ws).push(JSON.parse(data)));
    return ws;
  }
  const received = (ws, type) => messages.get(ws).some((m) => m.type === type);
  async function signIn(sub, { email = null, code = null } = {}) {
    const ws = await open();
    const nonce = crypto.randomBytes(24).toString('base64url');
    const apple = { identityToken: await identityToken(sub, email, nonce), nonce, ...(code ? { authorizationCode: code } : {}) };
    const reply = await request(ws, { type: 'LOGIN', payload: { apple } }, (m) => m.type === 'LOGIN_SUCCESS' || m.type === 'error');
    assert.equal(reply.type, 'LOGIN_SUCCESS');
    return { ws, sessionToken: reply.payload.sessionToken, userId: reply.payload.user.id };
  }
  const resume = async (sessionToken) => {
    const ws = await open();
    return (await request(ws, { type: 'RESUME_SESSION', payload: { token: sessionToken } }, (m) => m.type === 'LOGIN_SUCCESS' || m.type === 'SESSION_INVALID')).type;
  };
  const logged = (text) => server.logLines().some((line) => String(line.msg).includes(text));
  // Log lines come through the server's output, which can arrive after a reply:
  // wait for them instead of reading them at once.
  const waitForLog = (text) => waitFor(() => logged(text), { what: `the log line "${text}"` });

  before(async () => {
    dir = makeWorkDir();
    const siwa = await jose.generateKeyPair('ES256', { extractable: true });
    fs.writeFileSync(path.join(dir, 'AuthKey.p8'), await jose.exportPKCS8(siwa.privateKey));
    log = path.join(dir, 'apple-calls.log');
    fs.writeFileSync(log, '');
    adminPort = await freePort();
    server = await startServer({
      cwd: dir,
      preload: ['apple-probe.js', 'fast-sweep.js'].map((file) => path.join(__dirname, 'helpers', file)),
      env: {
        APPLE_TEAM_ID: 'TEAM123456',
        APPLE_SIWA_KEY_ID: 'KEY1234567',
        APPLE_SIWA_PRIVATE_KEY_PATH: path.join(dir, 'AuthKey.p8'),
        APPLE_BUNDLE_ID: BUNDLE_ID,
        ADMIN_TOKEN: 'admin-token-admin-token-admin-token',
        ADMIN_PORT: String(adminPort),
        ADMIN_HOST: '127.0.0.1',
        MCP_SESSION_SECRET: MCP_SECRET,
        CUEVOTE_TEST_APPLE_JWKS: jwks,
        CUEVOTE_TEST_APPLE_LOG: log,
      },
    });
  });

  after(async () => {
    for (const ws of sockets) ws.terminate();
    await server?.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('takes only a POST of a small body Apple signed', async () => {
    const get = await fetch(`http://127.0.0.1:${server.port}${PATH}`);
    assert.equal(get.status, 405);
    assert.equal(get.headers.get('allow'), 'POST');
    assert.equal((await post('x'.repeat(70 * 1024))).status, 413);
    assert.equal((await post('not json')).status, 400);
    assert.equal((await post({})).status, 400);
    assert.equal((await post({ payload: 42 })).status, 400);
    assert.equal(await notify('account-delete', '200.apple', { key: otherKey }), 400);
    await waitForLog('A server notification was refused (400)');
  });

  it('answers 200 for an Apple ID no account here signs in with, and for types it does not handle', async () => {
    assert.equal(await notify('account-delete', '201.apple'), 200);
    assert.equal(await notify('something-new', '201.apple'), 200);
    await waitForLog('Server notification account-delete: no account here signs in with that Apple ID.');
    await waitForLog('Server notification of another type: not handled here.');
  });

  it('erases the account of an Apple ID deleted at Apple, as DELETE_ACCOUNT does, and revokes nothing', async () => {
    const first = await signIn('202.apple', { code: 'code-202' });
    const second = await signIn('202.apple');
    await waitFor(() => read("SELECT 1 FROM user_identities WHERE subject = '202.apple' AND refresh_token IS NOT NULL").length === 1, { what: 'the stored token' });
    const created = await request(first.ws, { type: 'CREATE_ROOM', payload: { name: 'Gone Soon' } }, (m) => m.type === 'ROOM_CREATED' || m.type === 'error');
    assert.equal(created.type, 'ROOM_CREATED');

    assert.equal(await notify('account-delete', '202.apple'), 200);
    assert.equal(read("SELECT 1 FROM users WHERE id = 'apple:202.apple'").length, 0);
    assert.equal(read("SELECT 1 FROM user_identities WHERE subject = '202.apple'").length, 0);
    assert.equal(read("SELECT 1 FROM sessions WHERE user_id = 'apple:202.apple'").length, 0);
    assert.equal(read('SELECT 1 FROM rooms WHERE id = ?', created.payload.id).length, 0);
    // Apple ended the token itself: nothing waits, nothing goes to Apple.
    assert.equal(read('SELECT 1 FROM apple_revocations').length, 0);
    await waitFor(() => received(first.ws, 'SESSION_INVALID') && received(second.ws, 'SESSION_INVALID'), { what: 'both sockets signed out' });
    assert.ok(!calls().some((line) => line.startsWith('revoke:')));
    assert.equal(await resume(first.sessionToken), 'SESSION_INVALID');
    await waitForLog('Server notification account-delete: account erased (channels destroyed: 1, sockets signed out: 2).');
    assert.ok(!logged('had no stored refresh token'));
  });

  it('ignores a deletion at Apple from before the account that Apple ID has now', async () => {
    const first = await signIn('210.apple');
    const deleted = await request(first.ws, { type: 'DELETE_ACCOUNT', payload: {} }, (m) => m.type === 'DELETE_ACCOUNT_SUCCESS' || m.type === 'error');
    assert.equal(deleted.type, 'DELETE_ACCOUNT_SUCCESS');
    const { ws, sessionToken, userId } = await signIn('210.apple');
    const beforeIt = Math.floor(Date.now() / 1000) - 60;
    assert.equal(await notify('account-delete', '210.apple', { at: beforeIt }), 200);
    await waitForLog('Server notification account-delete: older than the account, ignored.');
    assert.equal(read('SELECT 1 FROM users WHERE id = ?', userId).length, 1);
    assert.equal(await resume(sessionToken), 'LOGIN_SUCCESS');
    assert.ok(!received(ws, 'SESSION_INVALID'));

    assert.equal(await notify('account-delete', '210.apple'), 200);
    assert.equal(read('SELECT 1 FROM users WHERE id = ?', userId).length, 0, 'one from now counts');
  });

  // The server closes a connection, as it does when its channel is deleted, and
  // hears nothing back. It has taken it off index.js's list of clients by then,
  // and still handles for up to 30 s what the phone sends.
  it('signs the account out of a connection the server is still closing too', async () => {
    const host = await signIn('208.apple');
    const created = await request(host.ws, { type: 'CREATE_ROOM', payload: { name: 'Closing Soon' } }, (m) => m.type === 'ROOM_CREATED' || m.type === 'error');
    assert.equal(created.type, 'ROOM_CREATED');
    const { ws: phone } = await signIn('209.apple');
    assert.equal((await joinRoom(host.ws, created.payload.id)).type, 'state');
    assert.equal((await joinRoom(phone, created.payload.id)).type, 'state');
    phone.pause();
    host.ws.send(JSON.stringify({ type: 'DELETE_ROOM' }));
    await waitForLog('[Sweep] Cleaned ');

    assert.equal(await notify('account-delete', '209.apple'), 200);
    await waitForLog('Server notification account-delete: account erased (channels destroyed: 0, sockets signed out: 1).');
    phone.resume();
  });

  it('ends every session of an Apple ID that stopped using Sign in with Apple, and keeps the account', async () => {
    const before = Math.floor(Date.now() / 1000) - 60;
    const { ws, sessionToken, userId } = await signIn('203.apple', { code: 'code-203' });
    await waitFor(() => read("SELECT 1 FROM user_identities WHERE subject = '203.apple' AND refresh_token IS NOT NULL").length === 1, { what: 'the stored token' });

    // A revocation from before this sign-in is ignored.
    assert.equal(await notify('consent-revoked', '203.apple', { at: before }), 200);
    assert.equal(await resume(sessionToken), 'LOGIN_SUCCESS');
    await waitForLog('Server notification consent-revoked: older than the last sign-in, ignored.');

    assert.equal(await notify('consent-revoked', '203.apple'), 200);
    await waitFor(() => received(ws, 'SESSION_INVALID'), { what: 'the socket signed out' });
    assert.equal(await resume(sessionToken), 'SESSION_INVALID');
    assert.equal(read('SELECT 1 FROM sessions WHERE user_id = ?', userId).length, 0);
    assert.equal(read('SELECT 1 FROM users WHERE id = ?', userId).length, 1);
    assert.deepEqual(read("SELECT refresh_token FROM user_identities WHERE subject = '203.apple'"), [{ refresh_token: null }]);
    assert.equal(read('SELECT 1 FROM apple_revocations').length, 0);
    assert.ok(!calls().includes(`revoke:${BUNDLE_ID}:refresh-code-203`));

    // Signing in again opens the same account.
    assert.equal((await signIn('203.apple')).userId, userId);
  });

  it('gives an AI assistant connected before no session any more, until they approve it anew', async () => {
    const seconds = () => Math.floor(Date.now() / 1000);
    const { userId } = await signIn('211.apple');
    const mint = async (approvedAt) => {
      const res = await fetch(`http://127.0.0.1:${adminPort}/internal/mint-session`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${MCP_SECRET}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, approvedAt }),
      });
      return [res.status, (await res.json()).error];
    };
    const approvedAt = seconds();
    assert.deepEqual(await mint(approvedAt), [200, undefined]);
    assert.equal(await notify('consent-revoked', '211.apple'), 200);
    const over = [404, 'user_not_found']; // the MCP server drops the approval at that
    assert.deepEqual(await mint(approvedAt), over);
    assert.deepEqual(await mint(undefined), over, 'an MCP server that sends no time');

    await signIn('211.apple');
    assert.deepEqual(await mint(approvedAt), over, 'the sign-in does not bring it back');
    const [{ endedAt }] = read("SELECT consent_ended_at AS endedAt FROM user_identities WHERE subject = '211.apple'");
    await waitFor(() => seconds() > endedAt, { what: 'the next second' });
    assert.deepEqual(await mint(seconds()), [200, undefined], 'a new approval');
  });

  it('leaves somebody who stopped using Sign in with Apple in the channel they are in, as nobody', async () => {
    const host = await signIn('206.apple');
    const created = await request(host.ws, { type: 'CREATE_ROOM', payload: { name: 'Still Open' } }, (m) => m.type === 'ROOM_CREATED' || m.type === 'error');
    assert.equal(created.type, 'ROOM_CREATED');
    const { ws } = await signIn('207.apple');
    assert.equal((await joinRoom(ws, created.payload.id)).type, 'state');
    const seen = messages.get(ws).length;

    assert.equal(await notify('consent-revoked', '207.apple'), 200);
    // The state it holds was made for the account, so it gets another one.
    const told = () => messages.get(ws).slice(seen).map((m) => m.type).filter((type) => type === 'SESSION_INVALID' || type === 'state');
    await waitFor(() => told().length === 2, { what: 'the sign-out and a new state' });
    assert.deepEqual(told(), ['SESSION_INVALID', 'state']);
    const refused = await request(ws, { type: 'SUGGEST_SONG', payload: { query: 'https://youtu.be/dQw4w9WgXcQ' } }, (m) => m.type === 'error');
    assert.equal(refused.code, 'NO_IDENTITY');
    assert.ok(!received(host.ws, 'SESSION_INVALID'), 'the host stays signed in');
  });

  it('keeps whether Apple forwards mail to a private relay address', async () => {
    await signIn('204.apple', { email: 'k7x2@privaterelay.appleid.com' });
    const state = () => read("SELECT relay_email FROM user_identities WHERE subject = '204.apple'")[0].relay_email;
    assert.equal(state(), 'enabled');
    assert.equal(await notify('email-disabled', '204.apple', { email: 'k7x2@privaterelay.appleid.com' }), 200);
    assert.equal(state(), 'disabled');
    // A later sign-in does not switch it back.
    await signIn('204.apple', { email: 'k7x2@privaterelay.appleid.com' });
    assert.equal(state(), 'disabled');
    assert.equal(await notify('email-enabled', '204.apple', { email: 'k7x2@privaterelay.appleid.com' }), 200);
    assert.equal(state(), 'enabled');
  });

  it('acts on a notification once when Apple sends it twice', async () => {
    const { sessionToken } = await signIn('205.apple');
    const signed = await notification('consent-revoked', '205.apple');
    assert.equal((await post({ payload: signed })).status, 200);
    const again = await signIn('205.apple');
    assert.equal((await post({ payload: signed })).status, 200);
    assert.equal(await resume(sessionToken), 'SESSION_INVALID');
    assert.equal(await resume(again.sessionToken), 'LOGIN_SUCCESS');
    await waitForLog('Server notification consent-revoked: received before, nothing more to do.');
  });

  it('writes no Apple ID and no address to the log', () => {
    const output = server.output();
    for (const sub of ['200.apple', '201.apple', '202.apple', '203.apple', '204.apple', '205.apple', '206.apple', '207.apple', '208.apple', '209.apple', '210.apple', '211.apple']) {
      assert.ok(!output.includes(sub), `${sub} is in the log`);
    }
    assert.ok(!output.includes('privaterelay'));
  });
});

describe('Apple server notifications while Sign in with Apple is off', () => {
  it('answers 404', async () => {
    const dir = makeWorkDir();
    const server = await startServer({ cwd: dir });
    try {
      const res = await fetch(`http://127.0.0.1:${server.port}${PATH}`, { method: 'POST', body: '{"payload":"x"}' });
      assert.equal(res.status, 404);
    } finally {
      await server.stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
