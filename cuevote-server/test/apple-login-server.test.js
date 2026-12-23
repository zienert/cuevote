// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Sign in with Apple over the wire: the real server with Apple's endpoints
// answered by helpers/apple-probe.js and keys made here.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const Database = require('better-sqlite3');
const WebSocket = require('ws');
const { ORIGIN, makeWorkDir, startServer, request, waitFor } = require('./helpers/server');
const { sha256Hex } = require('../apple-sign-in');

const BUNDLE_ID = 'com.cuevote.app';
const ADMIN_TOKEN = 'a'.repeat(32);
const MCP_SECRET = 'm'.repeat(32);

// Log lines come through the server's output, which can arrive after a reply
// or a database change: wait for them instead of reading them at once.
function waitForLog(srv, text) {
  return waitFor(() => srv.logLines().some((line) => String(line.msg).includes(text)), { what: `the log line "${text}"` });
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}
let jose;
let appleKey;
let jwks;

async function identityToken(sub, email, nonce, claims = {}) {
  const now = Math.floor(Date.now() / 1000);
  return new jose.SignJWT({ iss: 'https://appleid.apple.com', aud: BUNDLE_ID, sub, email, email_verified: 'true', is_private_email: 'false', nonce: sha256Hex(nonce), iat: now, exp: now + 600, ...claims })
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
  let db;
  let raw;
  let adminPort;
  const sockets = [];
  const admin = (method, route, body, secret = ADMIN_TOKEN) => fetch(`http://127.0.0.1:${adminPort}${route}`, {
    method,
    headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  before(async () => {
    dir = makeWorkDir();
    const siwa = await jose.generateKeyPair('ES256', { extractable: true });
    fs.writeFileSync(path.join(dir, 'AuthKey.p8'), await jose.exportPKCS8(siwa.privateKey));
    log = path.join(dir, 'apple-calls.log');
    fs.writeFileSync(log, '');
    const cwd = process.cwd();
    process.chdir(dir);
    db = require('../db');
    process.chdir(cwd);
    raw = new Database(path.join(dir, 'cuevote.db'));
    db.upsertUser({ id: 'google-1', email: 'shared@example.test', name: 'Google Person', picture: '' });
    adminPort = await freePort();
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
        ADMIN_TOKEN,
        ADMIN_PORT: String(adminPort),
        MCP_SESSION_SECRET: MCP_SECRET,
      },
    });
  });

  after(async () => {
    for (const ws of sockets) ws.close();
    raw?.close();
    await server?.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const calls = () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean);
  const signIn = async (sub, extra = {}) => {
    const ws = await open(server.port);
    sockets.push(ws);
    const nonce = crypto.randomBytes(24).toString('base64url');
    const apple = { identityToken: await identityToken(sub, null, nonce), nonce, ...extra };
    const reply = await request(ws, { type: 'LOGIN', payload: { apple } }, (m) => m.type === 'LOGIN_SUCCESS' || m.type === 'error');
    assert.equal(reply.type, 'LOGIN_SUCCESS', reply.message);
    return ws;
  };
  const deleteAccount = async (ws) => {
    const reply = await request(ws, { type: 'DELETE_ACCOUNT', payload: {} }, (m) => m.type === 'DELETE_ACCOUNT_SUCCESS' || m.type === 'error');
    assert.equal(reply.type, 'DELETE_ACCOUNT_SUCCESS');
  };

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

  it('signs in without an address that Apple does not call verified', async () => {
    const ws = await open(server.port);
    sockets.push(ws);
    for (const [sub, value] of [['007.apple', 'false'], ['008.apple', false], ['009.apple', undefined]]) {
      const nonce = sub.padEnd(43, 'v');
      const token = await identityToken(sub, 'unproven@example.test', nonce, { email_verified: value });
      const reply = await request(ws, { type: 'LOGIN', payload: { apple: { identityToken: token, nonce } } }, (m) => m.type === 'LOGIN_SUCCESS' || m.type === 'error');
      assert.equal(reply.type, 'LOGIN_SUCCESS');
      assert.deepEqual([reply.payload.user.id, reply.payload.user.email], [`apple:${sub}`, null]);
    }
    const found = await admin('POST', '/admin/accounts/find-by-email', { email: 'unproven@example.test' });
    assert.deepEqual((await found.json()).accounts, []);
    assert.ok(!['cuevote.db', 'cuevote.db-wal'].some((file) => fs.readFileSync(path.join(dir, file)).includes('unproven@')), 'it is nowhere in the database');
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

  it('lets an Apple account without a name open a channel that shows no host line and no "null"', async () => {
    const ws = await open(server.port);
    sockets.push(ws);
    const nonce = 'h'.repeat(43);
    const reply = await request(ws, { type: 'LOGIN', payload: { apple: { identityToken: await identityToken('006.apple', undefined, nonce), nonce } } }, (m) => m.type === 'LOGIN_SUCCESS' || m.type === 'error');
    assert.equal(reply.type, 'LOGIN_SUCCESS');
    assert.equal(reply.payload.user.name, null);
    const created = await request(ws, { type: 'CREATE_ROOM', payload: { name: 'Nameless Night' } }, (m) => m.type === 'ROOM_CREATED' || m.type === 'error');
    assert.equal(created.type, 'ROOM_CREATED');
    assert.equal(created.payload.description, null);
    const shown = (value) => JSON.stringify(value);
    assert.ok(!/"null"|Hosted by|undefined/.test(shown(created.payload)), shown(created.payload));

    const lobby = await request(ws, { type: 'LIST_ROOMS', payload: { type: 'public' } }, (m) => m.type === 'ROOM_LIST');
    const listed = lobby.payload.find((room) => room.id === created.payload.id);
    assert.ok(listed, 'the channel is in the lobby');
    assert.ok(!/"null"|Hosted by|undefined/.test(shown(listed)), shown(listed));
    const state = await request(ws, { type: 'JOIN_ROOM', payload: { roomId: created.payload.id } }, (m) => m.type === 'state' || m.type === 'error');
    assert.equal(state.type, 'state');
    assert.ok(!/"null"|Hosted by|undefined/.test(shown(state.payload)), 'the channel state shows no "null"');
  });

  it('ends the access at Apple when the operator deletes the account', async () => {
    await signIn('020.apple', { authorizationCode: 'code-20' });
    const stored = raw.prepare("SELECT refresh_token FROM user_identities WHERE subject = '020.apple'").pluck();
    await waitFor(() => stored.get(), { what: 'the stored token' });
    const res = await admin('POST', '/admin/users/apple%3A020.apple/gdpr-delete');
    assert.equal(res.status, 200);
    assert.equal(db.getUser('apple:020.apple'), undefined);
    await waitFor(() => calls().includes(`revoke:${BUNDLE_ID}:refresh-code-20`), { what: 'the revocation' });
  });

  it('gives an AI approved by a deleted Apple account no session for the next one of that Apple ID', async () => {
    const seconds = () => Math.floor(Date.now() / 1000);
    const mint = async (approvedAt) => {
      const res = await admin('POST', '/internal/mint-session', { userId: 'apple:021.apple', approvedAt }, MCP_SECRET);
      return [res.status, (await res.json()).error];
    };
    const ws = await signIn('021.apple');
    const approvedAt = seconds();
    assert.deepEqual(await mint(approvedAt), [200, undefined]);
    await deleteAccount(ws);
    const nobody = [404, 'user_not_found'];
    assert.deepEqual(await mint(approvedAt), nobody);

    await waitFor(() => seconds() > approvedAt, { what: 'the next second' });
    await signIn('021.apple');
    assert.deepEqual(await mint(approvedAt), nobody, 'the person is back, on another account');
    assert.deepEqual(await mint(seconds()), [200, undefined], 'a new approval is for that one');
  });

  it('tells a blocker and a host neither that somebody uses Apple nor, once they are back, their name and when they came', async () => {
    const sub = '001234.0a1b2c3d4e5f60718293a4b5c6d7e8f9.0123';
    const id = `apple:${sub}`;
    const BLOCKED_AT = 1_700_000_000;
    const ws = await signIn(sub, { givenName: 'Old', familyName: 'Name' });
    db.upsertUser({ id: '109876543210987654321', email: 'g@example.test', name: 'Google Person', picture: '' });
    for (const [other, name] of [[id, 'Old Name'], ['109876543210987654321', 'Google Person'], [`guest:${'A'.repeat(22)}`, null]]) db.addBlock('google-1', other, name);
    db.createRoom({ id: 'party', name: 'Party', description: '', owner_id: 'google-1', color: 'x', is_public: 1, password: null });
    db.addRoomRemoval('party', id, 'Old Name');
    for (const table of ['user_blocks', 'room_removals']) raw.prepare(`UPDATE ${table} SET created_at = ?`).run(BLOCKED_AT);

    const host = await open(server.port);
    sockets.push(host);
    db.createSession('h'.repeat(64), 'google-1', Math.floor(Date.now() / 1000) + 3600);
    await request(host, { type: 'RESUME_SESSION', payload: { token: 'h'.repeat(64) } }, (m) => m.type === 'LOGIN_SUCCESS');
    await request(host, { type: 'JOIN_ROOM', payload: { roomId: 'party' } }, (m) => m.type === 'state');
    const list = async (type, answer) => (await request(host, { type }, (m) => m.type === answer)).payload.items;
    const blocked = () => list('LIST_BLOCKS', 'BLOCK_LIST');
    const lengths = (items) => [items.length, new Set(items.map((item) => item.token.length)).size];
    assert.deepEqual(lengths(await blocked()), [3, 1], 'three people, tokens of one length');

    await deleteAccount(ws);
    assert.equal((await blocked()).length, 2);
    const back = await signIn(sub, { givenName: 'New', familyName: 'Name' });
    assert.deepEqual(lengths(await blocked()), [3, 1]);
    const [again] = (await blocked()).filter((item) => item.nameNotKept);
    assert.deepEqual([again.name, again.at], [null, BLOCKED_AT]);
    const [removed] = await list('LIST_REMOVED', 'REMOVED_LIST');
    assert.deepEqual([removed.name, removed.nameNotKept, removed.at], [null, true, BLOCKED_AT]);
    assert.ok(!JSON.stringify(host.received).includes('New Name'));
    const refused = await request(back, { type: 'JOIN_ROOM', payload: { roomId: 'party' } }, (m) => m.type === 'state' || m.type === 'error');
    assert.equal(refused.code, 'REMOVED_FROM_ROOM');
  });

  it('finds every account of an address for the operator, with the address only in the request body', async () => {
    // The Apple account above holds a placeholder; its sign-in kept a keyed
    // hash of the address. The Google account holds the address itself.
    const res = await admin('POST', '/admin/accounts/find-by-email', { email: '  Shared@Example.TEST ' });
    assert.equal(res.status, 200);
    assert.deepEqual((await res.json()).accounts, [
      { userId: 'apple:002.apple', providers: ['apple'], via: ['identity'] },
      { userId: 'google-1', providers: ['google'], via: ['account'] },
    ]);
    const none = await admin('POST', '/admin/accounts/find-by-email', { email: 'nobody@example.test' });
    assert.deepEqual((await none.json()).accounts, []);
    for (const body of [{}, { email: '' }, { email: 'no-at-sign' }, { email: `${'x'.repeat(320)}@example.test` }, { email: 42 }]) {
      const bad = await admin('POST', '/admin/accounts/find-by-email', body);
      assert.equal(bad.status, 400);
      assert.deepEqual(await bad.json(), { error: 'invalid_email' });
    }
    assert.equal((await admin('GET', '/admin/accounts/find-by-email')).status, 404);
    const unauthorized = await fetch(`http://127.0.0.1:${adminPort}/admin/accounts/find-by-email`, { method: 'POST', body: JSON.stringify({ email: 'shared@example.test' }) });
    assert.equal(unauthorized.status, 401);
    await waitForLog(server, 'Address search: 2 account(s) found.');
    assert.ok(!/shared@example\.test/i.test(server.output()), 'the address is in no log line');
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
    await waitForLog(server, 'Revoked 1 Sign in with Apple token(s) of deleted accounts');
  });

  it('warns, without any id, when a deleted Apple account had no token to revoke', async () => {
    const ws = await signIn('011.apple', 'u'.repeat(43), null);
    await deleteAccount(ws);
    await waitForLog(server, 'had no stored refresh token');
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
    await waitForLog(server, 'Encrypted 1 stored Sign in with Apple token(s) again under the current key');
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
    await waitForLog(server, 'Removed 1 sign-in identity of deleted accounts; Apple tokens queued for revocation: 1.');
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
