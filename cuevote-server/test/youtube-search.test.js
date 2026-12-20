// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// YouTube searches against the day's quota (youtube-quota.js), on the real
// server with a made-up YouTube (helpers/server.js). A quota of 1,000 units
// lets searches run up to 900: eight or nine of them.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { makeWorkDir, startServer, connect, request, joinRoom } = require('./helpers/server');

const VENUE_IP = '198.51.100.7';
const ROOM = 'search-room';
const OTHER_ROOM = 'other-room';
const OWNER = { id: 'owner-sub', email: 'owner@example.test', name: 'Room Owner', picture: '' };
const OWNER_TOKEN = 'search-owner-session-token';
const ENV = { YOUTUBE_API_KEY: 'test-key', YOUTUBE_DAILY_QUOTA: '1000' };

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
    const { search, videos } = server.youtubeCalls();
    assert.ok(search >= 8, `${search} searches`);
    assert.ok(search * 100 + videos <= 900, `${search} searches and ${videos} lookups stay within 900 units`);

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
