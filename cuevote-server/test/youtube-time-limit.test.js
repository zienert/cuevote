// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// A request to YouTube that never gets an answer. Node's fetch sets no time
// limit of its own: such a request waited about five minutes before it
// failed. A suggestion waited as long, and a video the player refused could
// not be checked anew meanwhile (12.12.2026). Each request to YouTube now
// gives up after ten seconds and ends as one that cannot reach YouTube.

const { describe, it, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const OWNER = { id: 'owner-1', name: 'Room Owner' };
const GUEST = { id: 'guest-1', name: 'Guest User' };

// The limit Room.js asks for each request to YouTube.
const LIMIT_MS = 10_000;
// Here a limit runs out after this instead, so that no test waits ten
// seconds. The limit the room asked for is still recorded.
const SHORT_MS = 20;

// Each test fails after this instead of waiting for ever: a room still
// running would keep the run from ending.
const TIME_LIMIT = { timeout: 10_000 };

let Room;
let db;
let realFetch;
let realTimeout;

// The requests the room sent to YouTube, and the limits it asked
// AbortSignal.timeout for.
let requests = [];
let limits = [];

function mockWs(user) {
  const messages = [];
  return {
    id: 'mock-' + Math.random().toString(36).slice(2),
    readyState: 1,
    user: { ...user },
    send(data) { messages.push(JSON.parse(data)); },
    close() { this.readyState = 3; },
    _messages: messages,
  };
}

async function settle() {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
}

// fetch, for a YouTube that cannot be reached: it fails at once, as Node's
// fetch does without a network.
function unreachable(url, init = {}) {
  requests.push({ url, signal: init.signal });
  return Promise.reject(new TypeError('fetch failed'));
}

// fetch, for a YouTube that never answers. As with Node's fetch, the request
// fails with its signal's reason once the signal aborts.
function silent(url, init = {}) {
  const { signal } = init;
  requests.push({ url, signal });
  return new Promise((resolve, reject) => {
    if (!signal) return;
    if (signal.aborted) reject(signal.reason);
    else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
}

// Checks that every request so far went out with a limit of ten seconds.
function assertLimited(count) {
  assert.equal(requests.length, count, `the room sends ${count} request(s) to YouTube`);
  for (const request of requests) assert.ok(request.signal, 'the request has a time limit');
  assert.deepEqual(limits, requests.map(() => LIMIT_MS), 'of ten seconds each');
}

// What `done` settles with. It has to settle soon after the limit ran out.
async function finished(done) {
  let timer;
  const late = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('the room still waits for YouTube')), 2_000);
  });
  try {
    return await Promise.race([done, late]);
  } finally {
    clearTimeout(timer);
  }
}

const track = (n) => ({
  id: `t${n}`, videoId: `vid${String(n).padStart(8, '0')}`, title: `Song ${n}`, artist: 'Artist', thumbnail: '',
  duration: 200, score: 0, voters: {}, suggestedBy: OWNER.id, suggestedByUsername: OWNER.name,
});

function play(room, tracks) {
  room.state.queue = tracks.map((t) => ({ ...t }));
  room.state.currentTrack = { ...room.state.queue[0], startedAt: Date.now() };
  room.state.queue[0] = room.state.currentTrack;
  room.state.isPlaying = true;
}

// Rooms are destroyed after each test, also after one that failed: a room
// left running keeps the process alive.
let made = [];
let roomCount = 0;
function makeRoom() {
  const id = `time-limit-${++roomCount}`;
  db.createRoom({ id, name: id, description: '', owner_id: OWNER.id, color: 'x', is_public: 1, password: null, provider: 'youtube' });
  const room = new Room(id, id, 'test-key', { owner_id: OWNER.id, provider: 'youtube', auto_refill: 0 });
  made.push(room);
  return room;
}

// The owner and a guest join the room, which plays two tracks. `since`
// returns what a socket got after the call.
function joinAndPlay(room) {
  const owner = mockWs(OWNER);
  const guest = mockWs(GUEST);
  room.addClient(owner);
  room.addClient(guest);
  play(room, [track(1), track(2)]);
  const marks = new Map([[owner, owner._messages.length], [guest, guest._messages.length]]);
  return { owner, guest, since: (ws) => ws._messages.slice(marks.get(ws)) };
}

// Errors and ACKs: what a socket learns about its own request.
const replies = (messages) => messages.filter((m) => m.type === 'error' || m.type === 'ACK');

// Each way the room asks YouTube. `start` asks in `room` and returns `done`,
// which settles once the room is through. `check` tests what the room did
// without an answer: the same whether YouTube cannot be reached or never
// answers.
const WAYS = [
  {
    name: 'the Auto-DJ and the title lookup (checkVideoAvailability)',
    outcome: 'counts the videos as unchecked',
    start(room) {
      return { done: room.checkVideoAvailability([track(1).videoId, track(2).videoId]) };
    },
    check({ result }) {
      // null: not checked. A video YouTube reports gone is missing instead.
      assert.deepEqual(result, new Map([[track(1).videoId, null], [track(2).videoId, null]]));
    },
  },
  {
    name: 'more from the artist (FETCH_SUGGESTIONS)',
    outcome: 'tells the asker it failed',
    start(room) {
      const joined = joinAndPlay(room);
      return { ...joined, done: room.handleFetchSuggestions(joined.owner, { videoId: track(1).videoId }) };
    },
    check({ owner, since }) {
      assert.deepEqual(replies(since(owner)), [{ type: 'error', message: 'Failed to fetch suggestions.' }]);
      assert.equal(db.getRelatedVideos(track(1).videoId), null, 'nothing is cached');
    },
  },
  {
    name: 'a suggestion by name (SUGGEST_SONG, search)',
    outcome: 'tells the suggester nothing was found',
    start(room) {
      const joined = joinAndPlay(room);
      const message = { type: 'SUGGEST_SONG', payload: { query: 'a song nobody answers for' }, msgId: 'name-1' };
      return { ...joined, done: room.handleMessage(joined.guest, message) };
    },
    check({ room, guest, since }) {
      assert.deepEqual(replies(since(guest)), [
        { type: 'error', message: 'Could not find video.' },
        { type: 'ACK', msgId: 'name-1' },
      ]);
      assert.equal(requests.length, 1, 'no lookup of details follows');
      assert.deepEqual(room.state.queue.map((t) => t.id), ['t1', 't2']);
    },
  },
  {
    name: 'a suggestion by link (SUGGEST_SONG, details)',
    outcome: 'tells the suggester the video could not be verified',
    start(room) {
      const joined = joinAndPlay(room);
      const message = { type: 'SUGGEST_SONG', payload: { query: 'https://www.youtube.com/watch?v=linkvideo01' }, msgId: 'link-1' };
      return { ...joined, done: room.handleMessage(joined.guest, message) };
    },
    check({ room, guest, since }) {
      assert.deepEqual(replies(since(guest)), [
        { type: 'error', message: 'Server could not verify video details.' },
        { type: 'ACK', msgId: 'link-1' },
      ]);
      assert.deepEqual(room.state.queue.map((t) => t.id), ['t1', 't2']);
    },
  },
  {
    name: 'a video the player refused (PLAYBACK_ERROR)',
    outcome: 'pauses the room as for a blocked network',
    start(room) {
      const joined = joinAndPlay(room);
      const message = { type: 'PLAYBACK_ERROR', payload: { videoId: track(1).videoId, errorCode: 150 } };
      return { ...joined, done: room.handleMessage(joined.owner, message) };
    },
    check({ room, guest, since }) {
      const got = since(guest);
      const status = got.find((m) => m.type === 'VIDEO_STATUS');
      assert.equal(status && status.payload.status, 'check_failed');
      assert.ok(got.some((m) => m.type === 'NETWORK_THROTTLE'), 'the room warns of the network');
      assert.equal(room.state.isPlaying, false, 'the room pauses');
      assert.equal(room.state.currentTrack.id, 't1', 'nothing is skipped');
      assert.equal(room.videoStatusCache.get(track(1).videoId).reason, 'check_failed');
      assert.equal(room.videoStatusChecksInFlight.size, 0, 'a later refusal may ask again');
    },
  },
];

describe('a request to YouTube without an answer', () => {
  let workDir;
  let originalCwd;

  before(() => {
    process.env.NODE_ENV = 'test';
    originalCwd = process.cwd();
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cuevote-time-limit-'));
    // db.js opens ./cuevote.db as it loads.
    process.chdir(workDir);
    db = require('../db');
    // db-async.js writes through a worker thread that opens ./cuevote.db once
    // it has started, which can be after after() has left the temp folder:
    // in the folder `npm test` runs in. Here those writes go nowhere.
    const dbAsync = require('../db-async');
    for (const name of Object.keys(dbAsync)) {
      if (name !== 'shutdown') dbAsync[name] = () => {};
    }
    Room = require('../Room');
    db.upsertUser({ id: OWNER.id, email: 'owner@example.test', name: OWNER.name, picture: '' });
    db.upsertUser({ id: GUEST.id, email: 'guest@example.test', name: GUEST.name, picture: '' });
    realFetch = globalThis.fetch;
    realTimeout = AbortSignal.timeout;
    AbortSignal.timeout = (ms) => {
      limits.push(ms);
      return realTimeout.call(AbortSignal, SHORT_MS);
    };
  });

  afterEach(() => {
    for (const room of made) room.destroy();
    made = [];
    requests = [];
    limits = [];
    globalThis.fetch = realFetch;
  });

  after(() => {
    globalThis.fetch = realFetch;
    AbortSignal.timeout = realTimeout;
    process.chdir(originalCwd);
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  for (const way of WAYS) {
    describe(way.name, () => {
      // A control: passes with and without the limit.
      it(`cannot reach YouTube: ${way.outcome}`, TIME_LIMIT, async () => {
        globalThis.fetch = unreachable;
        const room = makeRoom();
        const run = way.start(room);
        const result = await finished(run.done);
        way.check({ ...run, result, room });
      });

      it(`gets no answer: gives up after ten seconds and ${way.outcome}`, TIME_LIMIT, async () => {
        globalThis.fetch = silent;
        const room = makeRoom();
        const run = way.start(room);
        await settle();
        assertLimited(1);
        const result = await finished(run.done);
        assert.ok(requests[0].signal.aborted, 'the request was given up');
        way.check({ ...run, result, room });
      });
    });
  }

  it('a list longer than one request: gives each part a limit of its own', TIME_LIMIT, async () => {
    globalThis.fetch = silent;
    const room = makeRoom();
    // YouTube is asked for 50 videos at a time.
    const ids = Array.from({ length: 51 }, (_, i) => track(i + 1).videoId);
    const done = room.checkVideoAvailability(ids);
    await settle();
    assertLimited(1);
    const result = await finished(done);
    assertLimited(2);
    assert.deepEqual(result, new Map(ids.map((id) => [id, null])));
  });

  it('YouTube sends the headers but never the body: gives up all the same', TIME_LIMIT, async () => {
    // A server that answers 200 and then stops in the middle of the body.
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.write('{"items": [');
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const local = `http://127.0.0.1:${server.address().port}/`;
    // Node's own fetch, sent to that server in place of YouTube.
    globalThis.fetch = (url, init = {}) => {
      requests.push({ url, signal: init.signal });
      return realFetch(local, init);
    };
    try {
      const room = makeRoom();
      const done = room.checkVideoAvailability([track(1).videoId]);
      assertLimited(1);
      assert.deepEqual(await finished(done), new Map([[track(1).videoId, null]]));
      assert.ok(requests[0].signal.aborted, 'the request was given up');
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
