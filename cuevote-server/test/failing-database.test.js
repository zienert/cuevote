// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// The database fails for a moment: the real server in a child process
// (helpers/server.js), with a database that refuses the first try. Waking a
// room is in room-restart-server.test.js.

const { describe, it, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeWorkDir, startServer, connect, request, joinRoom, waitFor } = require('./helpers/server');

const OWNER = { id: 'owner-sub', email: 'owner@example.test', name: 'Room Owner', picture: '' };
const ROOM = 'failing-room';
// Each test fails after this instead of waiting for ever (account-deletion.test.js).
const TIME_LIMIT = { timeout: 90_000 };

describe('a database that fails for a moment', () => {
  let dir;
  let db;
  let server;
  let token; // of the owner's session, a new one for each test
  let sockets = [];

  before(() => {
    dir = makeWorkDir();
    const cwd = process.cwd();
    process.chdir(dir); // db.js opens ./cuevote.db
    db = require('../db');
    process.chdir(cwd);
    db.upsertUser(OWNER);
    db.setConfig('guest_token_secret', 'the-key-of-the-guests-so-far');
    db.createRoom({
      id: ROOM, name: ROOM, description: 'test', owner_id: OWNER.id, color: 'from-gray-700 to-black', is_public: 0, password: null,
    });
    db.saveRoomState(ROOM, {
      suggestionMode: 'manual',
      pendingSuggestions: [{
        id: 's-waiting', videoId: 'waitingVide', title: 'Song', artist: 'Artist', thumbnail: '', duration: 200, score: 0, voters: {},
        suggestedBy: 'guest:abc', suggestedByUsername: 'Some Guest', suggestedAt: Date.now(),
      }],
    });
  });

  afterEach(async () => {
    for (const ws of sockets) ws.terminate();
    sockets = [];
    if (server) await server.stop();
  });

  after(() => fs.rmSync(dir, { recursive: true, force: true }));

  async function start(helper) {
    token = `owner-session-${helper}-${Date.now()}`;
    db.createSession(token, OWNER.id, Math.floor(Date.now() / 1000) + 3600);
    server = await startServer({ cwd: dir, preload: [path.join(__dirname, 'helpers', helper)] });
  }

  // A socket, what it has heard (without the greeting every socket gets: what
  // this server offers), and with which code the server closed it.
  async function open() {
    const ws = await connect(server.port);
    sockets.push(ws);
    const page = { ws, heard: [], closed: null };
    ws.on('message', (data) => {
      const message = JSON.parse(data);
      if (message.type !== 'FEATURES') page.heard.push(message);
    });
    ws.on('close', (code) => { page.closed = code; });
    return page;
  }

  it('turns a socket away whose session or guest key it cannot read, with all sent behind it', TIME_LIMIT, async () => {
    await start('failing-session.js');
    for (const [message, answer] of [
      [{ type: 'RESUME_SESSION', payload: { token } }, 'LOGIN_SUCCESS'],
      [{ type: 'GUEST_SESSION', payload: {} }, 'GUEST_SESSION_OK'],
    ]) {
      const first = await open();
      first.ws.send(JSON.stringify(message));
      first.ws.send(JSON.stringify({ type: 'JOIN_ROOM', payload: { roomId: ROOM } }));
      await waitFor(() => first.closed, { what: 'the close' });
      assert.deepEqual([first.closed, first.heard], [1013, []], message.type);

      const again = await open();
      await request(again.ws, message, (m) => m.type === answer);
      const { type, payload } = await joinRoom(again.ws, ROOM);
      assert.equal(type, 'state');
      assert.equal(payload.pendingSuggestions?.length, answer === 'LOGIN_SUCCESS' ? 1 : undefined, message.type);
    }
  });

  it('signs out who asks for it, and ends their session once the database can', TIME_LIMIT, async () => {
    await start('failing-session.js');
    const turnedAway = await open(); // the read that fails
    turnedAway.ws.send(JSON.stringify({ type: 'RESUME_SESSION', payload: { token } }));
    await waitFor(() => turnedAway.closed, { what: 'the close' });

    const { ws } = await open();
    await request(ws, { type: 'RESUME_SESSION', payload: { token } }, (m) => m.type === 'LOGIN_SUCCESS');
    const mine = await joinRoom(ws, ROOM);
    assert.equal(mine.payload.pendingSuggestions.length, 1);

    const after = await request(ws, { type: 'LOGOUT', payload: { token } }, (m) => m.type === 'state');
    assert.equal('pendingSuggestions' in after.payload, false, 'the waiting suggestions are for the owner');
    await waitFor(() => !db.getSession(token), { what: 'the end of the session' });
  });

  it('tells of a new room it could not start yet: the room wakes with a join', TIME_LIMIT, async () => {
    await start('failing-wake.js');
    const { ws, heard } = await open();
    await request(ws, { type: 'RESUME_SESSION', payload: { token } }, (m) => m.type === 'LOGIN_SUCCESS');
    const created = await request(
      ws, { type: 'CREATE_ROOM', payload: { name: 'New Room', isPrivate: true } }, (m) => m.type === 'ROOM_CREATED' || m.type === 'error',
    );
    assert.equal(created.type, 'ROOM_CREATED');
    let answer;
    await waitFor(async () => { answer = await joinRoom(ws, created.payload.id); return answer.type === 'state'; }, { what: 'the room' });
    assert.equal(answer.payload.roomId, created.payload.id);
    assert.deepEqual([...new Set(heard.filter((m) => m.type === 'error').map((m) => m.code))], ['SERVER_BUSY']);
  });

  it('says so when a report or a block could not be stored, and takes it the next time', TIME_LIMIT, async () => {
    await start('failing-safety.js');
    const { ws } = await open();
    await request(ws, { type: 'RESUME_SESSION', payload: { token } }, (m) => m.type === 'LOGIN_SUCCESS');
    await joinRoom(ws, ROOM);
    for (const [message, done] of [
      [{ type: 'REPORT', payload: { kind: 'person', trackId: 's-waiting', reason: 'spam' } }, 'REPORT_RECEIVED'],
      [{ type: 'BLOCK_USER', payload: { trackId: 's-waiting' } }, 'BLOCKED'],
    ]) {
      const answer = () => request(ws, message, (m) => m.type === 'error' || m.type === done);
      const refused = await answer();
      assert.deepEqual([refused.type, refused.message], ['error', 'Failed to do that. Please try again.'], message.type);
      assert.equal((await answer()).type, done);
    }
  });
});
