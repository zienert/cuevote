// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Signing in with Google, end to end: the real server in a child process
// (helpers/server.js) and a made-up Google (helpers/google-probe.js).

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { makeWorkDir, startServer, connect, request, signInWithGoogle } = require('./helpers/server');

describe('signing in with Google', () => {
  let dir;
  let server;
  let raw;
  const sockets = [];

  const open = async (caps = 'rules') => {
    const ws = await connect(server.port, { ip: '192.0.2.10', caps });
    sockets.push(ws);
    return ws;
  };
  const profile = (sub, extra = {}) => ({ sub, email: `${sub}@example.test`, email_verified: true, name: `Person ${sub}`, picture: '', ...extra });
  const signIn = async (who, ws) => {
    const socket = ws || await open();
    const reply = await signInWithGoogle(socket, who);
    assert.equal(reply.type, 'LOGIN_SUCCESS', reply.message);
    return { ws: socket, user: reply.payload.user, sessionToken: reply.payload.sessionToken };
  };

  before(async () => {
    dir = makeWorkDir();
    server = await startServer({ cwd: dir, env: { GOOGLE_CLIENT_ID: 'test-client-id' }, preload: [path.join(__dirname, 'helpers', 'google-probe.js')] });
    raw = new Database(path.join(dir, 'cuevote.db'));
  });

  after(async () => {
    for (const ws of sockets) ws.terminate();
    if (raw) raw.close();
    if (server) await server.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  describe('an address Google does not call verified', () => {
    const storedEmail = (sub) => raw.prepare('SELECT email FROM users WHERE id = ?').pluck().get(sub);
    const inDatabase = (text) => ['cuevote.db', 'cuevote.db-wal'].some((file) => fs.readFileSync(path.join(dir, file)).includes(text));

    it('is not stored, and the account goes on without one', async () => {
      const claimed = { email: 'victim@example.test', email_verified: false };
      const { ws, user, sessionToken } = await signIn(profile('claims', claimed));
      assert.equal(user.email, null);
      assert.equal(inDatabase('victim@example.test'), false);
      assert.match(storedEmail('claims'), /^google-[0-9a-f]{32}@no-email\.cuevote\.invalid$/);

      // Whoever really has the address can still sign up with it.
      const { user: owner } = await signIn(profile('victim'));
      assert.equal(owner.email, 'victim@example.test');
      await signIn(profile('claims', claimed));
      assert.equal(storedEmail('victim'), 'victim@example.test');

      // The placeholder is never shown, whichever message carries the account.
      const again = await open();
      const resumed = await request(again, { type: 'RESUME_SESSION', payload: { token: sessionToken } }, (m) => m.type === 'LOGIN_SUCCESS');
      assert.equal(resumed.payload.user.email, null);
      const accepted = await request(ws, { type: 'ACCEPT_TERMS', payload: { version: 1 } }, (m) => m.type === 'TERMS_ACCEPTED');
      assert.deepEqual([accepted.payload.user.id, accepted.payload.user.email], ['claims', null]);

      // Room for a second account without one, and a deletion of just one.
      await signIn(profile('silent', { email: undefined, email_verified: undefined }));
      const gone = await request(ws, { type: 'DELETE_ACCOUNT' }, (m) => m.type === 'DELETE_ACCOUNT_SUCCESS' || m.type === 'error');
      assert.equal(gone.type, 'DELETE_ACCOUNT_SUCCESS');
      assert.deepEqual(['claims', 'silent', 'victim'].map((sub) => !!storedEmail(sub)), [false, true, true]);
    });

    it('leaves an account that holds it from before, a confirmed one stays', async () => {
      await signIn(profile('older'));
      assert.equal(storedEmail('older'), 'older@example.test');
      await signIn(profile('older', { email: 'other@example.test', email_verified: false }));
      assert.equal(storedEmail('older'), 'older@example.test');
      const { user } = await signIn(profile('older', { email_verified: 'false' }));
      assert.equal(user.email, null);
      assert.match(storedEmail('older'), /@no-email\.cuevote\.invalid$/);
    });
  });
});
