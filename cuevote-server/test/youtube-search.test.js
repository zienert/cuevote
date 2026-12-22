// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// YouTube searches against the day's quota (youtube-quota.js), on the real
// server with a made-up YouTube (helpers/server.js). The day's searches are
// set to 8 here; YouTube's own default is 100.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { makeWorkDir, startServer, connect, request, joinRoom } = require('./helpers/server');

const VENUE_IP = '198.51.100.7';
const ROOM = 'search-room';
const OTHER_ROOM = 'other-room';
const OWNER = { id: 'owner-sub', email: 'owner@example.test', name: 'Room Owner', picture: '' };
const OWNER_TOKEN = 'search-owner-session-token';
const ENV = { YOUTUBE_API_KEY: 'test-key', YOUTUBE_SEARCH_DAILY_CALLS: '8' };

let msgIds = 0;

// Sends SUGGEST_SONG and resolves with what came back for it, up to and with
// the ACK, states left out.
function suggest(ws, query) {
  const msgId = `suggest-${++msgIds}`;
  return new Promise((resolve, reject) => {
    const replies = [];
    const onMessage = (data) => {
      const reply = JSON.parse(data);
      if (reply.type === 'state' || reply.type === 'state_delta') return;
      replies.push(reply);
      if (reply.type !== 'ACK' || reply.msgId !== msgId) return;
      clearTimeout(timer);
      ws.off('message', onMessage);
      resolve(replies.filter((m) => m.type !== 'ACK'));
    };
    const timer = setTimeout(() => {
      ws.off('message', onMessage);
      reject(new Error(`No ACK for ${msgId}`));
    }, 20_000);
    ws.on('message', onMessage);
    ws.send(JSON.stringify({ type: 'SUGGEST_SONG', payload: { query }, msgId }));
  });
}

describe('YouTube searches and the day\'s quota', () => {
  let dir;
  let server;
  const sockets = [];

  // A guest in the room on a socket of its own; with `token`, the guest
  // that token belongs to.
  async function guestIn({ token } = {}) {
    const ws = await connect(server.port, { ip: VENUE_IP });
    sockets.push(ws);
    const session = await request(ws, { type: 'GUEST_SESSION', payload: token ? { token } : {} }, (m) => m.type === 'GUEST_SESSION_OK');
    assert.equal((await joinRoom(ws, ROOM)).type, 'state');
    return { ws, token: session.payload.guestToken };
  }

  before(async () => {
    dir = makeWorkDir();
    const cwd = process.cwd();
    process.chdir(dir); // db.js opens ./cuevote.db
    const db = require('../db');
    process.chdir(cwd);
    db.upsertUser(OWNER);
    db.createSession(OWNER_TOKEN, OWNER.id, Math.floor(Date.now() / 1000) + 3600);
    for (const id of [ROOM, OTHER_ROOM]) {
      db.createRoom({
        id, name: id, description: 'test', owner_id: OWNER.id, color: 'from-gray-700 to-black', is_public: 1, password: null,
      });
    }
    server = await startServer({ cwd: dir, env: ENV });
  });

  after(async () => {
    for (const ws of sockets) ws.terminate();
    if (server) await server.stop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('paces one guest on many sockets: 3 searches at once, then one every 4 seconds', async () => {
    const first = await guestIn();
    const same = [first, ...await Promise.all(Array.from({ length: 4 }, () => guestIn({ token: first.token })))];
    const replies = await Promise.all(same.map(({ ws }, i) => suggest(ws, `paced song ${i}`)));

    const added = replies.filter(([m]) => m.type === 'success');
    const paced = replies.filter(([m]) => m.code === 'SEARCH_RATE_LIMITED').map(([m]) => m);
    assert.equal(added.length, 3);
    assert.equal(paced.length, 2);
    for (const m of paced) {
      assert.ok(m.retryAfter >= 1 && m.retryAfter <= 4, `retryAfter ${m.retryAfter}`);
      assert.match(m.message, /YouTube link/);
    }
    assert.equal(server.youtubeCalls().search, 3);
  });

  it('stops searching for the day however many new guests ask, and keeps the room going', async () => {
    // New guests, each its own identity with a full budget, one after another.
    let paused = null;
    for (let i = 0; i < 20 && !paused; i++) {
      const { ws } = await guestIn();
      const [reply] = await suggest(ws, `new guest song ${i}`);
      if (reply.type !== 'success') paused = { ws, reply };
    }
    assert.ok(paused, 'searches stop');
    assert.equal(paused.reply.code, 'SEARCH_PAUSED');
    assert.match(paused.reply.message, /YouTube link/);
    const { search } = server.youtubeCalls();
    assert.equal(search, 8, 'the day\'s 8 searches, lookups take none of them');

    // A fresh identity does not bring them back.
    const another = await guestIn();
    assert.equal((await suggest(another.ws, 'one more song'))[0].code, 'SEARCH_PAUSED');
    // Neither does the owner.
    const owner = await connect(server.port, { ip: '203.0.113.10' });
    sockets.push(owner);
    await request(owner, { type: 'RESUME_SESSION', payload: { token: OWNER_TOKEN } }, (m) => m.type === 'LOGIN_SUCCESS');
    await joinRoom(owner, ROOM);
    assert.equal((await suggest(owner, 'the owner\'s song'))[0].code, 'SEARCH_PAUSED');
    assert.equal(server.youtubeCalls().search, search, 'no search reached YouTube');

    // A link still works, right away for the guest just turned away, and so
    // does a search somebody made before, from the cache (in another room,
    // where the song is not a repeat).
    const linked = await suggest(paused.ws, 'https://www.youtube.com/watch?v=linkedVid01');
    assert.equal(linked[0].type, 'success', JSON.stringify(linked));
    assert.equal((await joinRoom(another.ws, OTHER_ROOM)).type, 'state');
    const cached = await suggest(another.ws, 'new guest song 0');
    assert.equal(cached[0].type, 'success', JSON.stringify(cached));
    assert.equal(server.youtubeCalls().search, search);
    const vote = await request(
      another.ws,
      { type: 'VOTE', payload: { trackId: (await joinRoom(another.ws, ROOM)).payload.queue[1].id, voteType: 'up' }, msgId: 'vote-1' },
      (m) => (m.type === 'ACK' && m.msgId === 'vote-1') || m.type === 'error',
    );
    assert.equal(vote.type, 'ACK');
  });

  it('keeps the day\'s count over a restart', async () => {
    const before = server.youtubeCalls().search;
    for (const ws of sockets.splice(0)) ws.terminate();
    await server.stop();
    server = await startServer({ cwd: dir, env: ENV });

    const { ws } = await guestIn();
    assert.equal((await suggest(ws, 'after the restart'))[0].code, 'SEARCH_PAUSED');
    assert.equal(server.youtubeCalls().search, before);
  });
});

describe('YouTube says its search pot is spent', () => {
  // YouTube's pot runs out before the server's own count says so, e.g. when
  // another program uses the same API key.
  const env = { YOUTUBE_API_KEY: 'test-key', CUEVOTE_TEST_YOUTUBE_SEARCH_POT: '2' };
  let dir;
  let server;
  const sockets = [];

  const guestIn = async () => {
    const ws = await connect(server.port, { ip: VENUE_IP });
    sockets.push(ws);
    await request(ws, { type: 'GUEST_SESSION', payload: {} }, (m) => m.type === 'GUEST_SESSION_OK');
    assert.equal((await joinRoom(ws, ROOM)).type, 'state');
    return ws;
  };

  before(async () => {
    dir = makeWorkDir();
    const cwd = process.cwd();
    process.chdir(dir);
    // A second database in this test process: db.js is a module of its own.
    delete require.cache[require.resolve('../db')];
    const db = require('../db');
    process.chdir(cwd);
    db.upsertUser(OWNER);
    db.createRoom({
      id: ROOM, name: ROOM, description: 'test', owner_id: OWNER.id, color: 'from-gray-700 to-black', is_public: 1, password: null,
    });
    server = await startServer({ cwd: dir, env });
  });

  after(async () => {
    for (const ws of sockets) ws.terminate();
    if (server) await server.stop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('pauses searches until the reset, over a restart too', async () => {
    assert.equal((await suggest(await guestIn(), 'first song'))[0].type, 'success');
    assert.equal((await suggest(await guestIn(), 'second song'))[0].type, 'success');
    const refused = await suggest(await guestIn(), 'third song');
    assert.equal(refused[0].code, 'SEARCH_PAUSED', JSON.stringify(refused));
    assert.match(refused[0].message, /YouTube link/);
    assert.equal(server.youtubeCalls().search, 3);

    assert.equal((await suggest(await guestIn(), 'fourth song'))[0].code, 'SEARCH_PAUSED');
    assert.equal(server.youtubeCalls().search, 3, 'no more searches reach YouTube');

    for (const ws of sockets.splice(0)) ws.terminate();
    await server.stop();
    server = await startServer({ cwd: dir, env });
    assert.equal((await suggest(await guestIn(), 'after the restart'))[0].code, 'SEARCH_PAUSED');
    assert.equal(server.youtubeCalls().search, 3);
  });
});
