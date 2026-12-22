// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// A party: many guests behind the venue's one public address, all in one room,
// all taking part at once. The real server in a child process
// (helpers/server.js), with a made-up YouTube. Nothing may turn a guest away
// for being one of many, and every guest has to end up with the room's state,
// however many changes a broadcast merged on the way.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { makeWorkDir, startServer, connect, request, joinRoom, waitFor } = require('./helpers/server');

const VENUE_IP = '198.51.100.7';
const GUESTS = 80;
const ROOM = 'venue-room';
const OWNER = { id: 'owner-sub', email: 'owner@example.test', name: 'Room Owner', picture: '' };
const OWNER_TOKEN = 'venue-owner-session-token';

const track = (n) => ({
  id: `t-${n}`, videoId: `vid${String(n).padStart(8, '0')}`, title: `Song ${n}`, artist: 'Artist',
  thumbnail: '', duration: 200, score: 0, voters: {}, suggestedBy: OWNER.id, suggestedByUsername: OWNER.name,
});

// What a client holds after the messages it got so far, as WebSocketProvider
// builds it: a state replaces, a delta is merged in.
function follow(ws) {
  const view = { state: null };
  ws.on('message', (data) => {
    const message = JSON.parse(data);
    if (message.type === 'state') view.state = message.payload;
    else if (message.type === 'state_delta') view.state = { ...view.state, ...message.payload };
  });
  return view;
}

// Sends `message` with a msgId and resolves with what came back for it, up to
// and with the ACK: errors and successes, no states.
function acked(ws, message, msgId) {
  return new Promise((resolve, reject) => {
    const replies = [];
    const onMessage = (data) => {
      const reply = JSON.parse(data);
      if (reply.type === 'state' || reply.type === 'state_delta') return;
      replies.push(reply);
      if (reply.type !== 'ACK' || reply.msgId !== msgId) return;
      clearTimeout(timer);
      ws.off('message', onMessage);
      resolve(replies);
    };
    const timer = setTimeout(() => {
      ws.off('message', onMessage);
      reject(new Error(`No ACK for ${msgId}`));
    }, 20_000);
    ws.on('message', onMessage);
    ws.send(JSON.stringify({ ...message, msgId }));
  });
}

describe('a venue: many guests behind one address in one room', () => {
  let dir;
  let server;
  const guests = [];

  before(async () => {
    dir = makeWorkDir();
    const cwd = process.cwd();
    process.chdir(dir); // db.js opens ./cuevote.db
    const db = require('../db');
    process.chdir(cwd);
    db.upsertUser(OWNER);
    db.createSession(OWNER_TOKEN, OWNER.id, Math.floor(Date.now() / 1000) + 3600);
    db.createRoom({
      id: ROOM, name: 'Venue', description: 'test', owner_id: OWNER.id, color: 'from-gray-700 to-black', is_public: 1, password: null,
    });
    const now = { ...track(0), startedAt: Date.now() };
    db.saveRoomState(ROOM, { queue: [now, track(1), track(2)], currentTrack: now, progress: 0, isPlaying: true });

    server = await startServer({ cwd: dir, env: { YOUTUBE_API_KEY: 'test-key' } });
    for (let i = 0; i < GUESTS; i++) {
      const ws = await connect(server.port, { ip: VENUE_IP });
      guests.push({ ws, view: follow(ws) });
    }
    const identities = await Promise.all(guests.map(({ ws }) => request(
      ws, { type: 'GUEST_SESSION', payload: {} }, (m) => m.type === 'GUEST_SESSION_OK' || m.type === 'error',
    )));
    identities.forEach((reply, i) => { guests[i].id = reply.payload.user.id; });
    const joined = await Promise.all(guests.map(({ ws }) => joinRoom(ws, ROOM)));
    assert.deepEqual(joined.filter((reply) => reply.type !== 'state'), [], 'every guest gets in');
  });

  after(async () => {
    for (const { ws } of guests) ws.terminate();
    if (server) await server.stop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('lets all guests vote at once, and each ends with the room as it is', async () => {
    const replies = await Promise.all(guests.map(({ ws }, i) => request(
      ws,
      { type: 'VOTE', payload: { trackId: i % 2 ? 't-1' : 't-2', voteType: 'up' }, msgId: `vote-${i}` },
      (m) => (m.type === 'ACK' && m.msgId === `vote-${i}`) || m.type === 'error',
    )));
    assert.deepEqual(replies.filter((reply) => reply.type === 'error'), [], 'no guest is refused');

    const score = (view, id) => view.state?.queue.find((t) => t.id === id)?.score;
    await waitFor(
      () => guests.every(({ view }) => score(view, 't-1') === GUESTS / 2 && score(view, 't-2') === GUESTS / 2),
      { what: 'every guest to see all votes' },
    );
    guests.forEach(({ view }, i) => {
      const mine = view.state.queue.find((t) => t.id === (i % 2 ? 't-1' : 't-2'));
      const other = view.state.queue.find((t) => t.id === (i % 2 ? 't-2' : 't-1'));
      assert.equal(mine.myVote, 'up', `guest ${i} sees their own vote`);
      assert.equal(other.myVote, undefined);
      assert.equal(mine.voters, undefined, 'nobody gets the list of voters');
    });
  });

  it('lets all guests search and suggest at once', async () => {
    // The owner lifts the queue limit (50 by default) for a crowd this size.
    const owner = await connect(server.port, { ip: '203.0.113.10' });
    try {
      await request(owner, { type: 'RESUME_SESSION', payload: { token: OWNER_TOKEN } }, (m) => m.type === 'LOGIN_SUCCESS');
      await joinRoom(owner, ROOM);
      owner.send(JSON.stringify({ type: 'UPDATE_SETTINGS', payload: { maxQueueSize: 0 } }));
      await waitFor(() => guests[0].view.state.maxQueueSize === 0, { what: 'the new queue limit' });
    } finally {
      owner.terminate();
    }

    const replies = await Promise.all(guests.map(({ ws }, i) => acked(
      ws, { type: 'SUGGEST_SONG', payload: { query: `venue song ${i}` } }, `suggest-${i}`,
    )));
    replies.forEach((reply, i) => {
      assert.deepEqual(reply.map((m) => m.type), ['success', 'ACK'], `guest ${i}: ${JSON.stringify(reply)}`);
    });
    assert.equal(server.youtubeCalls().search, GUESTS, 'one YouTube search per guest');

    await waitFor(
      () => guests.every(({ view }) => view.state.queue.length === 3 + GUESTS),
      { what: 'every guest to see every suggestion' },
    );
    const suggested = guests[0].view.state.queue.filter((t) => t.suggestedByIsGuest);
    assert.equal(new Set(suggested.map((t) => t.videoId)).size, GUESTS);
  });

  it('hears the reports of all guests at once', async () => {
    const replies = await Promise.all(guests.map(({ ws }, i) => request(
      ws,
      { type: 'REPORT', payload: { kind: 'track', trackId: i % 2 ? 't-1' : 't-2', reason: 'spam' } },
      (m) => m.type === 'REPORT_RECEIVED' || m.type === 'error',
    )));
    replies.forEach((reply, i) => {
      assert.deepEqual(reply, { type: 'REPORT_RECEIVED', payload: { duplicate: false, reviewed: false } }, `guest ${i}`);
    });
  });
});
