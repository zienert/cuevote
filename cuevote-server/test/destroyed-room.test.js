// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// A room destroyed while it waits for YouTube or Apple: the admin deleted it,
// its owner deleted the account, or nobody was left and it was unloaded.
// destroy() leaves the sockets in `clients`, as admin.js closes them through
// it after a deletion, and JOIN_ROOM leaves only rooms that are still loaded.
// By the time the answer comes, a socket of the old room may be in another
// one. A room deleted with its owner's account sent its state again, with the
// deleted owner's name, to its former members (12.12.2026). The answer now
// reaches no socket and no table, and the room asks nothing more.

require('./helpers/no-network');
const { describe, it, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const OWNER = { id: 'owner-1', name: 'Room Owner' };
const GUEST = { id: 'guest-1', name: 'Guest User' };
const ADMIN_TOKEN = 'admin-token-for-these-tests';

// What a destroyed room does once the late answer is in.
const NOTHING = { sent: [], dbCalls: [], asked: [], stateChanged: false };

let Room;
let db;
let dbAsync;
let gdpr;
let admin;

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

// Every question to YouTube (fetch) or to Apple's catalog waits until the
// test answers it.
let questions = [];
const ask = (kind) => new Promise((resolve, reject) => questions.push({ kind, resolve, reject }));

async function settle() {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
}

// The question the room has just asked.
async function question(kind) {
  await settle();
  const pending = questions.find((q) => q.kind === kind && !q.taken);
  assert.ok(pending, `the room asks (${kind})`);
  pending.taken = true;
  return pending;
}

// Records every call into the two database modules while it is on.
function spyOnDatabase() {
  const calls = [];
  const originals = [];
  for (const mod of [db, dbAsync]) {
    for (const [name, fn] of Object.entries(mod)) {
      if (typeof fn !== 'function') continue;
      originals.push([mod, name, fn]);
      mod[name] = function spy(...args) {
        calls.push(name);
        return fn.apply(this, args);
      };
    }
  }
  return { calls, restore: () => { for (const [mod, name, fn] of originals) mod[name] = fn; } };
}

// Runs `act` and returns what `room` did meanwhile: the messages its sockets
// got, its calls into the database, the questions it asked, and whether its
// state changed.
async function watch(room, act) {
  const sockets = [...room.clients];
  const marks = sockets.map((ws) => ws._messages.length);
  const asked = questions.length;
  const state = JSON.stringify(room.state);
  const spy = spyOnDatabase();
  try {
    await act();
    await settle();
    // The end of the broadcast window, in case a change waits for it.
    room.flushBroadcast();
  } finally {
    spy.restore();
  }
  return {
    sent: sockets.flatMap((ws, i) => ws._messages.slice(marks[i]).map((m) => m.type)),
    dbCalls: spy.calls,
    asked: questions.slice(asked).map((q) => q.kind),
    stateChanged: JSON.stringify(room.state) !== state,
  };
}

// Answers `pending` (an Error fails the question) and returns what `room`
// did after that. `until` is what the answer still takes, such as an HTTP
// response.
async function answerAndWatch(room, pending, answer, until) {
  return watch(room, async () => {
    if (answer instanceof Error) pending.reject(answer);
    else pending.resolve(answer);
    await until;
  });
}

// Destroys the room while `pending` waits, then answers it. With `rooms`, the
// room also leaves the map, as the callers of destroy() do it unless a
// deletion fails half-way.
async function answerAfterDestroy(room, pending, answer, { rooms, until } = {}) {
  room.destroy();
  if (rooms) rooms.delete(room.id);
  return answerAndWatch(room, pending, answer, until);
}

const failure = () => new Error('network down');
// fetch's answer, as far as Room.js reads it.
const reply = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
const thumbnails = { high: { url: 'https://example.com/t.jpg' } };
const ytVideo = (videoId) => ({
  id: videoId,
  snippet: { title: `Title ${videoId}`, channelTitle: 'Channel', liveBroadcastContent: 'none', categoryId: '10', thumbnails },
  status: { privacyStatus: 'public', uploadStatus: 'processed', embeddable: true },
  contentDetails: { duration: 'PT3M20S' },
});
const ytHit = (videoId) => ({ id: { videoId }, snippet: { title: `Title ${videoId}`, channelTitle: 'Channel', liveBroadcastContent: 'none', thumbnails } });

// A queue entry the owner suggested: their name travels with it.
const track = (n, extra = {}) => ({
  id: `t${n}`, videoId: `vid${String(n).padStart(8, '0')}`, title: `Song ${n}`, artist: 'Artist', thumbnail: '',
  duration: 200, score: 0, voters: {}, suggestedBy: OWNER.id, suggestedByUsername: OWNER.name, ...extra,
});
const appleKey = (n) => `am:video:${n}`;
const appleVideo = (n, title) => ({
  videoId: appleKey(n), provider: 'apple', kind: 'musicVideo', title, artist: 'Dua Lipa', thumbnail: '', duration: 221, explicit: false,
});
const appleSong = (n, title) => ({ ...appleVideo(n, title), videoId: `am:song:${n}`, kind: 'song', duration: 180 });
const appleTrack = (n, title) => ({ ...track(n), ...appleVideo(n, title) });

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
function makeRoom(provider = 'youtube') {
  const id = `destroyed-${++roomCount}`;
  db.createRoom({ id, name: id, description: '', owner_id: OWNER.id, color: 'x', is_public: 1, password: null, provider });
  const room = new Room(id, id, provider === 'youtube' ? 'test-key' : null, {
    owner_id: OWNER.id, provider, apple_storefront: provider === 'apple' ? 'nl' : null, auto_refill: 0,
  });
  made.push(room);
  return room;
}

// The admin API (admin.js) on a free port, for the rooms given.
function startAdmin(rooms) {
  const saved = { ADMIN_TOKEN: process.env.ADMIN_TOKEN, ADMIN_PORT: process.env.ADMIN_PORT };
  process.env.ADMIN_TOKEN = ADMIN_TOKEN;
  process.env.ADMIN_PORT = '0';
  try {
    return admin.start({ rooms });
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

// Runs `fn(server)` while admin.js listens for `rooms`, and stops it after.
async function withAdmin(rooms, fn) {
  const server = startAdmin(rooms);
  try {
    await once(server, 'listening');
    return await fn(server);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

// Each test fails after this instead of waiting for ever: a room still
// running, or admin.js still listening, would keep the run from ending.
const TIME_LIMIT = { timeout: 10_000 };

// Sends admin.js a live action whose body is still on its way once admin.js
// has the request, and has looked the room up if it does so before reading
// the body. `rest.resolve()` sends the rest of the body; `response` is the
// answer's status and body.
async function holdAction(server, roomId, action) {
  const arrived = once(server, 'request');
  const req = http.request({
    host: '127.0.0.1', port: server.address().port, method: 'POST', path: `/admin/rooms/${roomId}/${action}`,
    headers: { Authorization: `Bearer ${ADMIN_TOKEN}`, 'Content-Type': 'application/json' }, agent: false,
    // Gives up before the test does: the test then fails on its own and
    // closes its server.
    signal: AbortSignal.timeout(TIME_LIMIT.timeout - 2_000),
  });
  const response = once(req, 'response').then(async ([res]) => {
    let body = '';
    for await (const chunk of res) body += chunk;
    return { status: res.statusCode, body: JSON.parse(body) };
  });
  req.write('{');
  // A request that fails on its way ends this wait too.
  await Promise.race([arrived, response]);
  await new Promise((resolve) => setImmediate(resolve));
  return { rest: { resolve: () => req.end('}') }, response };
}

const NOT_ACTIVE = {
  status: 409,
  body: { error: 'room_not_active', message: 'Room is not loaded in memory; live actions require an active room.' },
};

// The room loaded anew under its id, as index.js wakes a room someone joins.
function loadAgain(room) {
  const fresh = new Room(room.id, room.name, 'test-key', { owner_id: OWNER.id, provider: 'youtube', auto_refill: 0 });
  made.push(fresh);
  return fresh;
}

// The owner and a guest join the room.
function join(room) {
  const owner = mockWs(OWNER);
  const guest = mockWs(GUEST);
  room.addClient(owner);
  room.addClient(guest);
  return { owner, guest };
}

// Each starts a question in a room of its own and returns
// { room, pending, done }; `done` settles once the room is through with it.
const start = {
  async refusalCheck(n = 1) {
    const room = makeRoom();
    const { owner } = join(room);
    play(room, [track(n), track(n + 1)]);
    const done = room.handleMessage(owner, { type: 'PLAYBACK_ERROR', payload: { videoId: track(n).videoId, errorCode: 150 } });
    return { room, done, pending: await question('fetch') };
  },
  async autoDj(n = 5) {
    const room = makeRoom();
    const { owner } = join(room);
    room.state.history = [track(n), track(n + 1)];
    room.state.autoRefill = true;
    play(room, [track(1)]);
    const done = room.handleMessage(owner, { type: 'NEXT_TRACK' });
    return { room, done, pending: await question('fetch') };
  },
  // The daily cleanup cleared titles; a join looks them up.
  async missingTitles(count = 1) {
    const room = makeRoom();
    play(room, Array.from({ length: count }, (_, i) => track(i + 1, { title: null })).concat(track(count + 1)));
    join(room);
    return { room, done: Promise.resolve(), pending: await question('fetch') };
  },
  async suggestion(query, provider = 'youtube', kind = provider === 'youtube' ? 'fetch' : 'search') {
    const room = makeRoom(provider);
    const { guest } = join(room);
    if (provider === 'youtube') play(room, [track(1), track(2)]);
    // With a msgId, as the web client and the remote DJ send it: the ACK
    // tells them the suggestion was taken.
    const done = room.handleMessage(guest, { type: 'SUGGEST_SONG', payload: { query }, msgId: 'suggestion-1' });
    return { room, done, pending: await question(kind) };
  },
  async moreFromArtist(n = 1) {
    const room = makeRoom();
    const { owner } = join(room);
    play(room, [track(n), track(n + 1)]);
    const done = room.handleMessage(owner, { type: 'FETCH_SUGGESTIONS', payload: { videoId: track(n).videoId } });
    return { room, done, pending: await question('fetch') };
  },
  // The host's player reports another country: the queue is checked again.
  async storefrontChange(n = 1) {
    const room = makeRoom('apple');
    const { owner } = join(room);
    play(room, [appleTrack(n, 'One'), appleTrack(n + 1, 'Two')]);
    const done = room.handleMessage(owner, { type: 'APPLE_STOREFRONT', payload: 'de' });
    return { room, done, pending: await question('lookup') };
  },
  // The host's player cannot play music videos and asks for the song.
  async videoAsSong(n = 1) {
    const room = makeRoom('apple');
    const { owner } = join(room);
    play(room, [appleTrack(n, 'One'), appleTrack(n + 1, 'Two')]);
    const done = room.handleMessage(owner, { type: 'APPLE_PLAY_AS_SONG', payload: { videoId: appleKey(n), trackId: `t${n}` } });
    return { room, done, pending: await question('songForVideo') };
  },
};

describe('a room destroyed while it waits for an answer', () => {
  let workDir;
  let originalCwd;
  let originalFetch;

  before(() => {
    process.env.NODE_ENV = 'test';
    originalCwd = process.cwd();
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cuevote-destroyed-'));
    // db.js opens ./cuevote.db as it loads.
    process.chdir(workDir);
    db = require('../db');
    dbAsync = require('../db-async');
    // db-async.js writes through a worker thread that opens ./cuevote.db once
    // it has started, which can be after after() has left the temp folder:
    // in the folder `npm test` runs in, on the server the live database.
    // Here those writes go nowhere; the spy still sees each call.
    for (const name of Object.keys(dbAsync)) {
      if (name !== 'shutdown') dbAsync[name] = () => {};
    }
    Room = require('../Room');
    gdpr = require('../gdpr');
    admin = require('../admin');
    db.upsertUser({ id: OWNER.id, email: 'owner@example.test', name: OWNER.name, picture: '' });
    db.upsertUser({ id: GUEST.id, email: 'guest@example.test', name: GUEST.name, picture: '' });
    originalFetch = globalThis.fetch;
    globalThis.fetch = () => ask('fetch');
    Room.setAppleCatalog({
      search: () => ask('search'),
      lookup: () => ask('lookup'),
      equivalents: () => ask('equivalents'),
      songForVideo: () => ask('songForVideo'),
    });
  });

  afterEach(() => {
    for (const room of made) room.destroy();
    made = [];
    questions = [];
    // The searches of one test do not count against the next one's.
    Room.setYouTubeQuota(null);
  });

  after(() => {
    globalThis.fetch = originalFetch;
    Room.setAppleCatalog(null);
    process.chdir(originalCwd);
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  it('keeps its sockets, for admin.js to close, and broadcasts nothing more', TIME_LIMIT, () => {
    const room = makeRoom();
    const { owner, guest } = join(room);
    play(room, [track(1), track(2)]);
    room.destroy();
    assert.deepEqual([...room.clients], [owner, guest]);
    const marks = [owner._messages.length, guest._messages.length];
    room.broadcast({ type: 'info', message: 'still there?' });
    room.broadcastState();
    room.updateState({ isPlaying: false });
    assert.deepEqual([owner._messages.length, guest._messages.length], marks);
  });

  it('a message that still reaches it: does nothing', TIME_LIMIT, async () => {
    const room = makeRoom();
    const { owner, guest } = join(room);
    play(room, [track(61), track(62)]);
    // A deletion that failed half-way leaves the room in the map, and
    // index.js still passes it room messages.
    room.destroy();
    const did = await watch(room, async () => {
      await room.handleMessage(owner, { type: 'NEXT_TRACK' });
      await room.handleMessage(owner, { type: 'FETCH_SUGGESTIONS', payload: { videoId: 'unknown0001' } });
      // Not awaited: on main, it waits for YouTube.
      room.handleMessage(guest, { type: 'SUGGEST_SONG', payload: { query: 'a song after the end' }, msgId: 'late-1' });
    });
    assert.deepEqual(did, NOTHING);
  });

  it('a refusal check: shows no notice and skips nothing', TIME_LIMIT, async () => {
    const { room, pending, done } = await start.refusalCheck();
    assert.deepEqual(await answerAfterDestroy(room, pending, reply({ items: [] })), NOTHING);
    await done;
  });

  it('a refusal check that fails: pauses nothing', TIME_LIMIT, async () => {
    const { room, pending, done } = await start.refusalCheck();
    assert.deepEqual(await answerAfterDestroy(room, pending, failure()), NOTHING);
    await done;
  });

  it('the Auto-DJ: queues nothing and forgets nothing', TIME_LIMIT, async () => {
    const { room, pending, done } = await start.autoDj();
    // track(1) is not in the answer: gone on YouTube.
    const answer = reply({ items: [ytVideo(track(5).videoId), ytVideo(track(6).videoId)] });
    assert.deepEqual(await answerAfterDestroy(room, pending, answer), NOTHING);
    await done;
  });

  it('missing titles looked up on a join: fills in nothing', TIME_LIMIT, async () => {
    const { room, pending } = await start.missingTitles();
    assert.deepEqual(await answerAfterDestroy(room, pending, reply({ items: [ytVideo(track(1).videoId)] })), NOTHING);
  });

  it('missing titles: fills in nothing, whatever the lookup returns', TIME_LIMIT, async () => {
    const room = makeRoom();
    // A lookup that returns titles even for a destroyed room.
    const found = { title: 'Found', artist: 'Artist', thumbnail: '', duration: 200 };
    room.checkVideoAvailability = (ids) => ask('lookup').then(() => new Map(ids.map((id) => [id, found])));
    play(room, [track(1, { title: null }), track(2)]);
    join(room);
    const pending = await question('lookup');
    assert.deepEqual(await answerAfterDestroy(room, pending, undefined), NOTHING);
  });

  it('missing titles of a long queue: asks for no further part', TIME_LIMIT, async () => {
    // 51 titles: YouTube is asked in parts of 47. The first part fails.
    const { room, pending } = await start.missingTitles(51);
    const refused = { ok: false, status: 403, json: async () => ({}), text: async () => 'quotaExceeded' };
    assert.deepEqual(await answerAfterDestroy(room, pending, refused), NOTHING);
  });

  it('a suggestion by link: queues nothing and answers nobody', TIME_LIMIT, async () => {
    const { room, pending, done } = await start.suggestion('https://youtu.be/newvideo001');
    assert.deepEqual(await answerAfterDestroy(room, pending, reply({ items: [ytVideo('newvideo001')] })), NOTHING);
    await done;
  });

  // Each test asks about a video or name of its own: on main, what one test
  // cached would let the next one skip its question.
  it('a suggestion by link whose lookup fails: answers nobody', TIME_LIMIT, async () => {
    const { room, pending, done } = await start.suggestion('https://youtu.be/newvideo002');
    assert.deepEqual(await answerAfterDestroy(room, pending, failure()), NOTHING);
    await done;
  });

  it('a suggestion by name: caches nothing and asks nothing more', TIME_LIMIT, async () => {
    const { room, pending, done } = await start.suggestion('a song by its name');
    assert.deepEqual(await answerAfterDestroy(room, pending, reply({ items: [ytHit('newvideo003')] })), NOTHING);
    await done;
  });

  it('a suggestion by name whose search fails: answers nobody', TIME_LIMIT, async () => {
    const { room, pending, done } = await start.suggestion('another song by its name');
    assert.deepEqual(await answerAfterDestroy(room, pending, failure()), NOTHING);
    await done;
  });

  it('"more from this artist": caches nothing and answers nobody', TIME_LIMIT, async () => {
    const { room, pending, done } = await start.moreFromArtist();
    assert.deepEqual(await answerAfterDestroy(room, pending, reply({ items: [ytHit('related0001')] })), NOTHING);
    await done;
  });

  it('"more from this artist" while it looks up what the search found: answers nobody', TIME_LIMIT, async () => {
    const { room, pending, done } = await start.moreFromArtist(5);
    await answerAndWatch(room, pending, reply({ items: [ytHit('related0003')] }));
    const lookup = await question('fetch');
    assert.deepEqual(await answerAfterDestroy(room, lookup, reply({ items: [ytVideo('related0003')] })), NOTHING);
    await done;
  });

  it('"more from this artist" while it looks up a list from the cache: answers nobody', TIME_LIMIT, async () => {
    db.saveRelatedVideos(track(7).videoId, [{ videoId: 'related0004', title: 'Related', artist: 'Artist', thumbnail: '' }]);
    const { room, pending, done } = await start.moreFromArtist(7);
    assert.deepEqual(await answerAfterDestroy(room, pending, reply({ items: [ytVideo('related0004')] })), NOTHING);
    await done;
  });

  it('"more from this artist" whose search fails: answers nobody', TIME_LIMIT, async () => {
    const { room, pending, done } = await start.moreFromArtist(3);
    assert.deepEqual(await answerAfterDestroy(room, pending, failure()), NOTHING);
    await done;
  });

  it('an Apple Music suggestion: queues nothing and answers nobody', TIME_LIMIT, async () => {
    const { room, pending, done } = await start.suggestion('new rules', 'apple');
    assert.deepEqual(await answerAfterDestroy(room, pending, { videos: [appleVideo(1, 'New Rules')], songs: [] }), NOTHING);
    await done;
  });

  it('an Apple Music suggestion Apple has nothing for: answers nobody', TIME_LIMIT, async () => {
    const { room, pending, done } = await start.suggestion('new rules', 'apple');
    assert.deepEqual(await answerAfterDestroy(room, pending, { videos: [], songs: [] }), NOTHING);
    await done;
  });

  it('an Apple Music suggestion whose search fails: answers nobody', TIME_LIMIT, async () => {
    const { room, pending, done } = await start.suggestion('new rules', 'apple');
    assert.deepEqual(await answerAfterDestroy(room, pending, failure()), NOTHING);
    await done;
  });

  it('an Apple Music link the lookup misses: asks for no equivalent and answers nobody', TIME_LIMIT, async () => {
    const link = 'https://music.apple.com/nl/music-video/new-rules/1234567890';
    const { room, pending, done } = await start.suggestion(link, 'apple', 'lookup');
    assert.deepEqual(await answerAfterDestroy(room, pending, new Map()), NOTHING);
    await done;
  });

  it('a queue checked again in a new storefront: changes nothing', TIME_LIMIT, async () => {
    const { room, pending, done } = await start.storefrontChange();
    const answer = new Map([[appleKey(2), appleVideo(2, 'Two (DE)')]]);
    assert.deepEqual(await answerAfterDestroy(room, pending, answer), NOTHING);
    await done;
  });

  it('a queue checked again in a new storefront that misses a title: asks for no equivalent', TIME_LIMIT, async () => {
    const { room, pending, done } = await start.storefrontChange();
    assert.deepEqual(await answerAfterDestroy(room, pending, new Map()), NOTHING);
    await done;
  });

  it('a queue checked again in a new storefront, destroyed while Apple looks for an equivalent: changes nothing', TIME_LIMIT, async () => {
    const { room, pending: lookup, done } = await start.storefrontChange();
    lookup.resolve(new Map());
    const pending = await question('equivalents');
    const answer = new Map([[appleKey(2), appleVideo(2, 'Two (DE)')]]);
    assert.deepEqual(await answerAfterDestroy(room, pending, answer), NOTHING);
    await done;
  });

  it('a queue checked again in a new storefront: changes nothing, whatever the lookup returns', TIME_LIMIT, async () => {
    const room = makeRoom('apple');
    const { owner } = join(room);
    play(room, [appleTrack(1, 'One'), appleTrack(2, 'Two')]);
    // A lookup that says, even for a destroyed room, that Two is not offered.
    room.checkAppleAvailability = () => ask('lookup').then(() => new Map());
    const done = room.handleMessage(owner, { type: 'APPLE_STOREFRONT', payload: 'de' });
    const pending = await question('lookup');
    assert.deepEqual(await answerAfterDestroy(room, pending, undefined), NOTHING);
    await done;
  });

  it('a music video played as its song: swaps nothing', TIME_LIMIT, async () => {
    const { room, pending, done } = await start.videoAsSong();
    assert.deepEqual(await answerAfterDestroy(room, pending, appleSong(11, 'One')), NOTHING);
    await done;
  });

  it('a music video without a song: skips nothing', TIME_LIMIT, async () => {
    const { room, pending, done } = await start.videoAsSong();
    assert.deepEqual(await answerAfterDestroy(room, pending, null), NOTHING);
    await done;
  });

  it('an admin action whose request comes in after the room went: does nothing and answers 409', TIME_LIMIT, async () => {
    const room = makeRoom();
    join(room);
    play(room, [track(1), track(2)]);
    const rooms = new Map([[room.id, room]]);
    await withAdmin(rooms, async (server) => {
      const { rest, response } = await holdAction(server, room.id, 'skip');
      // The room is unloaded while the rest of the body is on its way.
      assert.deepEqual(await answerAfterDestroy(room, rest, undefined, { rooms, until: response }), NOTHING);
      assert.deepEqual(await response, NOT_ACTIVE);
    });
  });

  it('an admin action whose request comes in after the room was loaded anew: acts on the room loaded now', TIME_LIMIT, async () => {
    const room = makeRoom();
    join(room);
    play(room, [track(1), track(2)]);
    const rooms = new Map([[room.id, room]]);
    await withAdmin(rooms, async (server) => {
      const { rest, response } = await holdAction(server, room.id, 'skip');
      // Unloaded, and woken again by a join, while the body is on its way.
      room.destroy();
      const fresh = loadAgain(room);
      rooms.set(room.id, fresh);
      play(fresh, [track(1), track(2)]);
      const old = await answerAndWatch(room, rest, undefined, response);
      assert.deepEqual([old.sent, old.stateChanged], [[], false], 'the old instance does nothing');
      assert.equal((await response).status, 200);
      assert.equal(fresh.state.currentTrack.id, 't2');
    });
  });

  it('an admin action whose request comes in after a deletion that failed half-way: does nothing and answers 409', TIME_LIMIT, async () => {
    const room = makeRoom();
    join(room);
    play(room, [track(1), track(2)]);
    const rooms = new Map([[room.id, room]]);
    await withAdmin(rooms, async (server) => {
      const { rest, response } = await holdAction(server, room.id, 'skip');
      // deleteRoom() in admin.js destroyed the room, then the database
      // failed: the room is still in the map.
      assert.deepEqual(await answerAfterDestroy(room, rest, undefined, { until: response }), NOTHING);
      assert.deepEqual(await response, NOT_ACTIVE);
    });
  });

  it('sends nobody the state of a room deleted with its owner\'s account', TIME_LIMIT, async () => {
    const leaver = { id: 'owner-2', name: 'Erika Mustermann' };
    db.upsertUser({ id: leaver.id, email: 'leaver@example.test', name: leaver.name, picture: '' });
    db.createRoom({ id: 'leaver-room', name: 'L', description: '', owner_id: leaver.id, color: 'x', is_public: 0, password: null, provider: 'youtube' });
    const room = new Room('leaver-room', 'L', 'test-key', { owner_id: leaver.id, is_public: 0, auto_refill: 0 });
    made.push(room);
    const other = makeRoom();
    const rooms = new Map([[room.id, room], [other.id, other]]);
    const owner = mockWs(leaver);
    const guest = mockWs(GUEST);
    room.addClient(owner);
    room.addClient(guest);
    const mine = (n) => track(n, { suggestedBy: leaver.id, suggestedByUsername: leaver.name });
    room.state.history = [mine(9)];
    play(room, [mine(1), mine(2)]);
    const reported = room.handleMessage(owner, { type: 'PLAYBACK_ERROR', payload: { videoId: mine(1).videoId, errorCode: 150 } });
    const pending = await question('fetch');

    // DELETE_ACCOUNT (index.js): the database first, then the rooms in memory.
    db.deleteUser(leaver.id);
    gdpr.purgeUserFromMemory(rooms, leaver.id);
    assert.equal(rooms.has(room.id), false);
    assert.equal(guest._messages.at(-1).code, 'ROOM_DELETED', 'the members are told first');
    // The guest goes on to another room. JOIN_ROOM leaves only the rooms
    // still loaded, so the socket stays among the old room's clients.
    other.addClient(guest);
    assert.ok(room.clients.has(guest));
    const mark = guest._messages.length;

    pending.resolve(reply({ items: [] }));
    await reported;
    await settle();
    const late = guest._messages.slice(mark);
    assert.equal(JSON.stringify(late).includes(leaver.name), false, 'the deleted owner\'s name');
    assert.deepEqual(late, []);
  });

  // Controls: in a room that is still there, the same answers act as before.
  // Without them, a guard that fired for every room would go unnoticed.
  it('control: a suggestion by link is taken and acknowledged', TIME_LIMIT, async () => {
    const { room, pending, done } = await start.suggestion('https://youtu.be/livevideo01');
    const did = await answerAndWatch(room, pending, reply({ items: [ytVideo('livevideo01')] }));
    await done;
    assert.ok(did.sent.includes('ACK'), did.sent.join());
    assert.ok(did.stateChanged);
  });

  it('control: a suggestion by link whose lookup fails tells the guest', TIME_LIMIT, async () => {
    const { room, pending, done } = await start.suggestion('https://youtu.be/livevideo02');
    const did = await answerAndWatch(room, pending, failure());
    await done;
    assert.ok(did.sent.includes('error'), did.sent.join());
  });

  it('control: a suggestion by name looks up the video it found', TIME_LIMIT, async () => {
    const { room, pending, done } = await start.suggestion('a live song by its name');
    const did = await answerAndWatch(room, pending, reply({ items: [ytHit('livevideo03')] }));
    assert.deepEqual(did.asked, ['fetch']);
    (await question('fetch')).resolve(reply({ items: [ytVideo('livevideo03')] }));
    await done;
  });

  it('control: a suggestion by name whose search fails tells the guest', TIME_LIMIT, async () => {
    const { room, pending, done } = await start.suggestion('another live song by its name');
    const did = await answerAndWatch(room, pending, failure());
    await done;
    assert.ok(did.sent.includes('error'), did.sent.join());
  });

  it('control: "more from this artist" sends the result', TIME_LIMIT, async () => {
    const { room, pending, done } = await start.moreFromArtist(11);
    const found = await answerAndWatch(room, pending, reply({ items: [ytHit('related0002')] }));
    assert.deepEqual(found.asked, ['fetch'], 'it looks up what the search found');
    const did = await answerAndWatch(room, await question('fetch'), reply({ items: [ytVideo('related0002')] }));
    await done;
    assert.ok(did.sent.includes('SUGGESTION_RESULT'), did.sent.join());
  });

  it('control: "more from this artist" whose search fails tells the owner', TIME_LIMIT, async () => {
    const { room, pending, done } = await start.moreFromArtist(13);
    const did = await answerAndWatch(room, pending, failure());
    await done;
    assert.ok(did.sent.includes('error'), did.sent.join());
  });

  it('control: missing titles looked up on a join are filled in', TIME_LIMIT, async () => {
    const room = makeRoom();
    play(room, [track(21, { title: null }), track(22)]);
    join(room);
    const pending = await question('fetch');
    const did = await answerAndWatch(room, pending, reply({ items: [ytVideo(track(21).videoId)] }));
    assert.equal(room.state.currentTrack.title, `Title ${track(21).videoId}`);
    assert.ok(did.sent.includes('state_delta'), did.sent.join());
  });

  it('control: a refusal check shows the notice and skips the title', TIME_LIMIT, async () => {
    const { room, pending, done } = await start.refusalCheck(31);
    const did = await answerAndWatch(room, pending, reply({ items: [] }));
    await done;
    assert.ok(did.sent.includes('VIDEO_STATUS'), did.sent.join());
    assert.equal(room.state.currentTrack.id, 't32');
  });

  it('control: the Auto-DJ queues what YouTube still has', TIME_LIMIT, async () => {
    const { room, pending, done } = await start.autoDj(35);
    // The Auto-DJ picks at random from the history: every pick is still there.
    const answer = reply({ items: [track(1), track(35), track(36)].map((t) => ytVideo(t.videoId)) });
    const did = await answerAndWatch(room, pending, answer);
    await done;
    assert.ok(room.state.queue.some((t) => t.suggestedByUsername === 'Channel Mix'), JSON.stringify(room.state.queue));
    assert.ok(did.sent.includes('state_delta'), did.sent.join());
  });

  it('control: an Apple Music suggestion is taken and acknowledged', TIME_LIMIT, async () => {
    const { room, pending, done } = await start.suggestion('live rules', 'apple');
    const did = await answerAndWatch(room, pending, { videos: [appleVideo(51, 'Live Rules')], songs: [] });
    await done;
    assert.ok(did.sent.includes('ACK'), did.sent.join());
    assert.ok(did.stateChanged);
  });

  it('control: an Apple Music suggestion whose search fails tells the guest', TIME_LIMIT, async () => {
    const { room, pending, done } = await start.suggestion('a live song on Apple Music', 'apple');
    const did = await answerAndWatch(room, pending, failure());
    await done;
    assert.ok(did.sent.includes('error'), did.sent.join());
  });

  it('control: an Apple Music link the lookup misses asks for an equivalent', TIME_LIMIT, async () => {
    const link = 'https://music.apple.com/nl/music-video/live-rules/1234567891';
    const { room, pending, done } = await start.suggestion(link, 'apple', 'lookup');
    const did = await answerAndWatch(room, pending, new Map());
    assert.deepEqual(did.asked, ['equivalents']);
    (await question('equivalents')).resolve(new Map());
    await done;
  });

  it('control: a queue checked again in a new storefront takes what Apple has there', TIME_LIMIT, async () => {
    const { room, pending, done } = await start.storefrontChange(41);
    const did = await answerAndWatch(room, pending, new Map([[appleKey(42), appleVideo(42, 'Two (DE)')]]));
    await done;
    assert.equal(room.state.queue[1].title, 'Two (DE)');
    assert.ok(did.sent.includes('state_delta'), did.sent.join());
  });

  it('control: a music video played as its song is swapped for the song', TIME_LIMIT, async () => {
    const { room, pending, done } = await start.videoAsSong(45);
    const did = await answerAndWatch(room, pending, appleSong(45, 'One'));
    await done;
    assert.equal(room.state.currentTrack.videoId, 'am:song:45');
    assert.ok(did.sent.includes('state_delta'), did.sent.join());
  });

  it('control: an admin action whose request comes in late acts on the room', TIME_LIMIT, async () => {
    const room = makeRoom();
    join(room);
    play(room, [track(1), track(2)]);
    const rooms = new Map([[room.id, room]]);
    await withAdmin(rooms, async (server) => {
      const { rest, response } = await holdAction(server, room.id, 'skip');
      const did = await answerAndWatch(room, rest, undefined, response);
      assert.equal((await response).status, 200);
      assert.equal(room.state.currentTrack.id, 't2');
      assert.ok(did.sent.includes('state_delta'), did.sent.join());
    });
  });
});
