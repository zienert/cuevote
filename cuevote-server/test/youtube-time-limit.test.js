// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// A request to YouTube that never gets its whole answer. Node's fetch has no
// limit for the whole request, only five minutes for the headers and five for
// each pause in the body, so such a request could wait five minutes or longer
// before it failed. A suggestion waited as long, and a video the player
// refused could not be checked anew meanwhile (found 12.12.2026). Each
// request to YouTube now gives up after ten seconds and ends as one that
// cannot reach YouTube.
//
// Here a limit runs out when the test says so (runOut), not after ten
// seconds: AbortSignal.timeout records the limit the room asks for and
// returns a signal the test controls.

require('./helpers/no-network');
const { describe, it, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { createYouTubeQuota } = require('../youtube-quota');

// Each room has its own people, so a limit per person (such as #132 sets for
// searches) never carries over from one test to the next.
const ownerOf = (roomId) => ({ id: `owner-${roomId}`, name: 'Room Owner' });
const guestOf = (roomId) => ({ id: `guest-${roomId}`, name: 'Guest User' });

// The limit Room.js asks for each request to YouTube.
const LIMIT_MS = 10_000;

// Each test fails after this instead of waiting for ever: a room still
// running would keep the run from ending.
const TIME_LIMIT = { timeout: 10_000 };

let Room;
let db;
let realFetch;
let realTimeout;

// The requests the room sent to YouTube, and for each call of
// AbortSignal.timeout the limit asked for and the signal's controller.
let requests = [];
let limits = [];

// The limit of request `i` runs out, as one of AbortSignal.timeout does.
function runOut(i) {
  limits[i].controller.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
}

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

// Whether `promise` has settled by the time the room is idle.
async function settles(promise) {
  let settled = false;
  promise.then(() => { settled = true; }, () => { settled = true; });
  await settle();
  return settled;
}

// What `promise` settles with. It has to settle soon.
async function within(promise, what) {
  let timer;
  const late = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(what)), 2_000);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

// Fails with the signal's reason once the signal aborts, as Node's fetch
// does for a request or a body. Without a signal it never settles.
function untilAborted(signal) {
  return new Promise((resolve, reject) => {
    if (!signal) return;
    if (signal.aborted) reject(signal.reason);
    else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
}

// fetch, for a YouTube that cannot be reached: it fails at once, as Node's
// fetch does without a network.
function unreachable(url, init = {}) {
  requests.push({ url, signal: init.signal });
  return Promise.reject(new TypeError('fetch failed'));
}

// fetch, for a YouTube that never answers.
function silent(url, init = {}) {
  requests.push({ url, signal: init.signal });
  return untilAborted(init.signal);
}

// fetch, for a YouTube that sends the headers but never the body.
function stalled(url, init = {}) {
  requests.push({ url, signal: init.signal });
  const body = () => untilAborted(init.signal);
  return Promise.resolve({ ok: true, status: 200, json: body, text: body });
}

// Checks that the room has sent `count` requests and asked for a limit of ten
// seconds for each. That a limit ends its request shows once it runs out.
function assertLimited(count) {
  assert.equal(requests.length, count, `the room sends ${count} request(s) to YouTube`);
  for (const request of requests) assert.ok(request.signal, 'the request has a time limit');
  assert.deepEqual(limits.map(({ ms }) => ms), Array(count).fill(LIMIT_MS), 'of ten seconds, one for each');
}

const track = (n) => ({
  id: `t${n}`, videoId: `vid${String(n).padStart(8, '0')}`, title: `Song ${n}`, artist: 'Artist', thumbnail: '',
  duration: 200, score: 0, voters: {}, suggestedBy: 'someone', suggestedByUsername: 'Someone',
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
  for (const { id: userId, name } of [ownerOf(id), guestOf(id)]) {
    db.upsertUser({ id: userId, email: `${userId}@example.test`, name, picture: '' });
  }
  const ownerId = ownerOf(id).id;
  db.createRoom({ id, name: id, description: '', owner_id: ownerId, color: 'x', is_public: 1, password: null, provider: 'youtube' });
  const room = new Room(id, id, 'test-key', { owner_id: ownerId, provider: 'youtube', auto_refill: 0 });
  made.push(room);
  return room;
}

// The owner and a guest join the room, which plays two tracks. `since`
// returns what a socket got after the call.
function joinAndPlay(room) {
  const owner = mockWs(ownerOf(room.id));
  const guest = mockWs(guestOf(room.id));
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
// without an answer: the same whether YouTube cannot be reached, never
// answers, or never sends the body. What the room plays and says after it is
// compared with a room that could not reach YouTube (standing). `looksUp`: it
// asks with videos.list, which has a number of units a day.
const WAYS = [
  {
    name: 'the Auto-DJ and the title lookup (checkVideoAvailability)',
    outcome: 'counts the videos as unchecked',
    looksUp: true,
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
    looksUp: true,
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
    outcome: 'counts the check as failed',
    looksUp: true,
    start(room) {
      const joined = joinAndPlay(room);
      const message = { type: 'PLAYBACK_ERROR', payload: { videoId: track(1).videoId, errorCode: 150 } };
      return { ...joined, done: room.handleMessage(joined.owner, message) };
    },
    check({ room, owner, guest, since }) {
      const told = (ws) => since(ws).filter((m) => m.type === 'VIDEO_STATUS').map((m) => m.payload.status);
      assert.deepEqual(told(owner), ['check_failed']);
      assert.deepEqual(told(guest), ['unavailable'], 'why is for the host alone');
      assert.equal(room.videoStatusCache.get(track(1).videoId).reason, 'check_failed');
      assert.equal(room.videoStatusChecksInFlight.size, 0, 'a later refusal may ask again');
    },
  },
];

// What the room plays, what comes next, and which other messages its members
// got. How often it sends its state is left open.
const STATE_MESSAGES = ['state', 'state_delta', 'progress'];
function standing(room, { owner, guest, since }) {
  const told = (ws) => ws && since(ws).map((m) => m.type).filter((type) => !STATE_MESSAGES.includes(type));
  return {
    playing: room.state.isPlaying,
    current: room.state.currentTrack && room.state.currentTrack.id,
    queue: room.state.queue.map((t) => t.id),
    toOwner: told(owner),
    toGuest: told(guest),
  };
}

// The same after `way` in a room that cannot reach YouTube.
async function standingUnreachable(way) {
  globalThis.fetch = unreachable;
  const room = makeRoom();
  const run = way.start(room);
  await within(run.done, 'the room still waits');
  return standing(room, run);
}

// How YouTube fails to answer in time, and the fetch that plays it.
const HANGS = [
  ['gets no answer', silent],
  ['gets the headers but never the body', stalled],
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
    realFetch = globalThis.fetch;
    realTimeout = AbortSignal.timeout;
    AbortSignal.timeout = (ms) => {
      const controller = new AbortController();
      limits.push({ ms, controller });
      return controller.signal;
    };
  });

  afterEach(() => {
    for (const room of made) room.destroy();
    made = [];
    requests = [];
    limits = [];
    globalThis.fetch = realFetch;
    Room.setYouTubeQuota(null);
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
        const result = await within(run.done, 'the room still waits');
        way.check({ ...run, result, room });
      });

      // YouTube's terms allow no attempt to go beyond a quota.
      if (way.looksUp) it(`the lookups of the day are spent: asks nothing and ${way.outcome}`, TIME_LIMIT, async () => {
        const spent = createYouTubeQuota({ dailyUnits: 1 });
        spent.startLookup();
        Room.setYouTubeQuota(spent);
        globalThis.fetch = silent;
        const room = makeRoom();
        const run = way.start(room);
        const result = await within(run.done, 'the room waits for YouTube');
        assertLimited(0);
        way.check({ ...run, result, room });
        assert.equal(spent.usedToday().units, 1);
      });

      for (const [hang, fetch] of HANGS) {
        it(`${hang}: waits ten seconds, then ${way.outcome}`, TIME_LIMIT, async () => {
          globalThis.fetch = fetch;
          const room = makeRoom();
          const run = way.start(room);
          await settle();
          assertLimited(1);
          assert.equal(await settles(run.done), false, 'the room waits until the limit runs out');
          runOut(0);
          const result = await within(run.done, 'the room still waits after the limit ran out');
          way.check({ ...run, result, room });
          assert.deepEqual(standing(room, run), await standingUnreachable(way), 'the room goes on as if it could not reach YouTube');
        });
      }
    });
  }

  // YouTube may count otherwise than we do. Every lookup, by the shortest way:
  const LOOKUPS = [
    ...WAYS.filter((way) => way.looksUp),
    { name: 'the check of a programme', start: (room) => ({ done: room.fetchProgrammeChecks([track(1).videoId], 'nl') }) },
    { name: 'a look at the other hits of a search', start: (room) => ({ done: room.askAboutVideos([track(1).videoId]).catch(() => {}) }) },
  ];
  for (const way of LOOKUPS) {
    it(`${way.name}: YouTube says that the lookups of the day are spent, and no room asks again`, TIME_LIMIT, async () => {
      const quota = createYouTubeQuota();
      Room.setYouTubeQuota(quota);
      const body = { error: { code: 403, message: 'The request cannot be completed', errors: [{ domain: 'youtube.quota', reason: 'quotaExceeded' }] } };
      globalThis.fetch = async (url, { signal } = {}) => {
        requests.push({ url, signal });
        return { ok: false, status: 403, json: async () => body, text: async () => JSON.stringify(body) };
      };
      const room = makeRoom();
      const run = way.start(room);
      const result = await within(run.done, 'the room still waits');
      way.check?.({ ...run, result, room });
      assert.deepEqual([requests.length, quota.lookupsLeft()], [1, 0]);
      await makeRoom().checkVideoAvailability([track(3).videoId]);
      assert.equal(requests.length, 1);
    });
  }

  it('a list longer than one request: gives each part a limit of its own', TIME_LIMIT, async () => {
    globalThis.fetch = silent;
    const room = makeRoom();
    // YouTube is asked for 47 videos at a time.
    const ids = Array.from({ length: 51 }, (_, i) => track(i + 1).videoId);
    const done = room.checkVideoAvailability(ids);
    await settle();
    assertLimited(1);
    runOut(0);
    await settle();
    assertLimited(2);
    assert.equal(await settles(done), false, 'the second part waits for its own limit');
    runOut(1);
    assert.deepEqual(await within(done, 'the room still waits'), new Map(ids.map((id) => [id, null])));
  });

  it("Node's fetch: a limit that runs out during the body ends the body as well", TIME_LIMIT, async () => {
    // A server that answers 200 and then stops in the middle of the body.
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.write('{"items": [');
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const local = `http://127.0.0.1:${server.address().port}/`;
    // Node's own fetch, sent to that server in place of YouTube. `headers`
    // settles once the headers of its answer are in.
    let headersIn;
    const headers = new Promise((resolve) => { headersIn = resolve; });
    globalThis.fetch = async (url, init = {}) => {
      requests.push({ url, signal: init.signal });
      const response = await realFetch(local, init);
      headersIn();
      return response;
    };
    try {
      const room = makeRoom();
      const done = room.checkVideoAvailability([track(1).videoId]);
      await within(headers, 'no headers from the local server');
      assertLimited(1);
      assert.equal(await settles(done), false, 'the room waits for the rest of the body');
      runOut(0);
      assert.deepEqual(await within(done, 'the body still holds the room'), new Map([[track(1).videoId, null]]));
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
