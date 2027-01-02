// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// A suggestion whose answer from YouTube or Apple comes after the socket has
// stopped speaking for whoever made it: their account was deleted, or the
// socket signed in as someone else. The answer was queued all the same, under
// the deleted account or with the name of whoever the socket was by then, and
// the name went to everyone in the room. On a socket that had signed out, it
// ended in an error.
//
// Room by room, with the questions held until the test answers them. The
// deletion is the admin's (admin.js, in this process); account-deletion.test.js
// covers the one from another device on the real server. Apple rooms can only
// be tested here: the real server has no Apple catalog without MusicKit keys.

require('./helpers/no-network');
const { describe, it, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { createYouTubeQuota } = require('../youtube-quota');

const OWNER = { id: 'owner-1', name: 'Room Owner' };
const OTHER = { id: 'other-1', name: 'Someone Else' };
const ADMIN_TOKEN = 'admin-token-for-the-late-suggestion-tests';

let Room;
let db;
let dbAsync;
let admin;
let guest;

function mockWs(user) {
  const messages = [];
  return {
    id: 'mock-' + Math.random().toString(36).slice(2),
    readyState: 1,
    user: user && { ...user },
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

// Answers `pending` and returns what `room` did after that: the messages
// `sockets` got, the calls into the database, the questions asked, and
// whether its state changed.
async function answerAndWatch(room, sockets, pending, answer) {
  const marks = sockets.map((ws) => ws._messages.length);
  const asked = questions.length;
  const state = JSON.stringify(room.state);
  const spy = spyOnDatabase();
  try {
    pending.resolve(answer);
    await settle();
  } finally {
    spy.restore();
  }
  const sent = sockets.map((ws, i) => ws._messages.slice(marks[i]));
  return {
    sent: sent.map((messages) => messages.map((m) => m.type)),
    text: JSON.stringify(sent),
    dbCalls: spy.calls,
    asked: questions.slice(asked).map((q) => q.kind),
    stateChanged: JSON.stringify(room.state) !== state,
  };
}

// What a late answer does once the socket no longer speaks for the person:
// nothing but what `sent` lists. `dbCalls` is a read of the account where
// the socket still carries it (see the closed socket below).
const nothingBut = (sent, dbCalls = []) => ({ sent, dbCalls, asked: [], stateChanged: false });

// An open socket hears why the suggestion stopped, so that its form stops
// waiting, and then the ACK.
const REFUSED = ['error', 'ACK'];
const refusals = (did) => JSON.parse(did.text)[0].filter((m) => m.type === 'error').map((m) => m.code);

const reply = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
const thumbnails = { high: { url: 'https://example.com/t.jpg' } };
const ytVideo = (videoId) => ({
  id: videoId,
  snippet: { title: `Title ${videoId}`, channelTitle: 'Channel', liveBroadcastContent: 'none', categoryId: '10', thumbnails },
  status: { privacyStatus: 'public', uploadStatus: 'processed', embeddable: true },
  contentDetails: { duration: 'PT3M20S' },
});
const ytHit = (videoId) => ({ id: { videoId }, snippet: { title: `Title ${videoId}`, channelTitle: 'Channel', liveBroadcastContent: 'none', thumbnails } });
const appleKey = (n) => `am:video:${n}`;
const appleVideo = (n, title) => ({
  videoId: appleKey(n), provider: 'apple', kind: 'musicVideo', title, artist: 'Dua Lipa', thumbnail: '', duration: 221, explicit: false,
});
const appleLink = (n) => `https://music.apple.com/nl/music-video/a-title/${n}`;

const track = (n) => ({
  id: `t${n}`, videoId: `vid${String(n).padStart(8, '0')}`, title: `Song ${n}`, artist: 'Artist', thumbnail: '',
  duration: 200, score: 0, voters: {}, suggestedBy: OWNER.id, suggestedByUsername: OWNER.name,
});

// Rooms are destroyed after each test, also after one that failed: a room
// left running keeps the process alive.
let made = [];
let roomCount = 0;
let memberCount = 0;

// A member with an account, in a room of the owner's with a listener in it.
// `rooms` and `clients` are what index.js hands admin.js.
function scene(provider = 'youtube') {
  const id = `late-${++roomCount}`;
  db.createRoom({ id, name: id, description: '', owner_id: OWNER.id, color: 'x', is_public: 1, password: null, provider });
  const room = new Room(id, id, provider === 'youtube' ? 'test-key' : null, {
    owner_id: OWNER.id, provider, apple_storefront: provider === 'apple' ? 'nl' : null, auto_refill: 0,
  });
  made.push(room);
  room.state.queue = [track(1), track(2)];
  room.state.currentTrack = { ...room.state.queue[0], startedAt: Date.now() };
  room.state.queue[0] = room.state.currentTrack;

  const n = ++memberCount;
  const member = { id: `member-${n}`, name: `Deleted Member ${n}` };
  db.upsertUser({ id: member.id, email: `member-${n}@example.test`, name: member.name, picture: '' });
  const phone = mockWs(member);
  const listener = mockWs(OTHER);
  room.addClient(phone);
  room.addClient(listener);
  return { room, member, phone, listener, rooms: new Map([[room.id, room]]), clients: new Set([phone, listener]) };
}

// Suggests `query` from `ws`, with a msgId as the clients send it. Returns
// the question the suggestion waits on, and `done`, which resolves with the
// error the suggestion ended on, or null.
async function suggest(room, ws, query, kind) {
  const done = room.handleMessage(ws, { type: 'SUGGEST_SONG', payload: { query }, msgId: 'suggestion-1' })
    .then(() => null, (err) => err);
  return { done, pending: await question(kind) };
}

// POST /admin/users/:id/gdpr-delete, as the ops tooling sends it.
async function deleteByAdmin({ rooms, clients, member }) {
  const saved = { ADMIN_TOKEN: process.env.ADMIN_TOKEN, ADMIN_PORT: process.env.ADMIN_PORT };
  process.env.ADMIN_TOKEN = ADMIN_TOKEN;
  process.env.ADMIN_PORT = '0';
  let server;
  try {
    server = admin.start({ rooms, clients });
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
  try {
    await once(server, 'listening');
    const status = await new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1', port: server.address().port, method: 'POST', path: `/admin/users/${member.id}/gdpr-delete`,
        headers: { Authorization: `Bearer ${ADMIN_TOKEN}` }, agent: false,
      }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      });
      req.on('error', reject);
      req.end();
    });
    assert.equal(status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

// The member signs up again with the same Google account: the same id, a new
// account. At least a second later, as created_at counts seconds.
async function makeAnew({ member }) {
  await new Promise((resolve) => setTimeout(resolve, 1001 - (Date.now() % 1000)));
  db.upsertUser({ id: member.id, email: `${member.id}@example.test`, name: member.name, picture: '' });
}

// The socket has closed: index.js takes it out of the room and out of its
// sockets, so a deletion cannot sign it out.
function close({ room, clients, phone }) {
  phone.close();
  room.removeClient(phone);
  clients.delete(phone);
}

// Each test fails after this instead of waiting for ever: a room still
// running, or admin.js still listening, would keep the run from ending.
const TIME_LIMIT = { timeout: 10_000 };

describe('a suggestion answered after its socket stopped speaking for the member', () => {
  let workDir;
  let originalCwd;
  let originalFetch;

  before(() => {
    // Otherwise logger.js writes through a thread, which now and then kept
    // sign-out.test.js from ending.
    process.env.NODE_ENV = 'production';
    originalCwd = process.cwd();
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cuevote-late-'));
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
    admin = require('../admin');
    guest = require('../guest');
    db.upsertUser({ id: OWNER.id, email: 'owner@example.test', name: OWNER.name, picture: '' });
    db.upsertUser({ id: OTHER.id, email: 'other@example.test', name: OTHER.name, picture: '' });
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
  });

  after(() => {
    globalThis.fetch = originalFetch;
    Room.setAppleCatalog(null);
    process.chdir(originalCwd);
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  // Each test asks about a video or name of its own: what one test cached
  // would let the next one skip its question.

  it('Apple, the account deleted during the lookup of a link: queues nothing and names nobody', TIME_LIMIT, async () => {
    const s = scene('apple');
    const { done, pending } = await suggest(s.room, s.phone, appleLink(101), 'lookup');
    await deleteByAdmin(s);
    const did = await answerAndWatch(s.room, [s.phone, s.listener], pending, new Map([[appleKey(101), appleVideo(101, 'One')]]));
    assert.equal(did.text.includes(s.member.name), false, 'the member\'s name');
    assert.deepEqual(did, { ...nothingBut([REFUSED, []]), text: did.text });
    assert.deepEqual(refusals(did), ['IDENTITY_CHANGED']);
    assert.equal(await done, null, 'the suggestion ends without throwing');
  });

  it('Apple, the account deleted during the search: queues nothing and names nobody', TIME_LIMIT, async () => {
    const s = scene('apple');
    const { done, pending } = await suggest(s.room, s.phone, 'new rules', 'search');
    await deleteByAdmin(s);
    const did = await answerAndWatch(s.room, [s.phone, s.listener], pending, { videos: [appleVideo(102, 'New Rules')], songs: [] });
    assert.equal(did.text.includes(s.member.name), false, 'the member\'s name');
    assert.deepEqual(did, { ...nothingBut([REFUSED, []]), text: did.text });
    assert.deepEqual(refusals(did), ['IDENTITY_CHANGED']);
    assert.equal(await done, null, 'the suggestion ends without throwing');
  });

  it('Apple, the account deleted while an equivalent is looked for: queues nothing and names nobody', TIME_LIMIT, async () => {
    const s = scene('apple');
    const { done, pending: lookup } = await suggest(s.room, s.phone, appleLink(103), 'lookup');
    // Not in the host's storefront under this id: Apple is asked again.
    lookup.resolve(new Map());
    const pending = await question('equivalents');
    await deleteByAdmin(s);
    const did = await answerAndWatch(s.room, [s.phone, s.listener], pending, new Map([[appleKey(103), appleVideo(104, 'Three')]]));
    assert.equal(did.text.includes(s.member.name), false, 'the member\'s name');
    assert.deepEqual(did, { ...nothingBut([REFUSED, []]), text: did.text });
    assert.deepEqual(refusals(did), ['IDENTITY_CHANGED']);
    assert.equal(await done, null, 'the suggestion ends without throwing');
  });

  it('Apple, the socket closed and the account deleted during the lookup: queues nothing and names nobody', TIME_LIMIT, async () => {
    const s = scene('apple');
    const { done, pending } = await suggest(s.room, s.phone, appleLink(105), 'lookup');
    close(s);
    await deleteByAdmin(s);
    assert.ok(s.phone.user, 'a closed socket keeps its user');
    const did = await answerAndWatch(s.room, [s.phone, s.listener], pending, new Map([[appleKey(105), appleVideo(105, 'Five')]]));
    assert.equal(did.text.includes(s.member.name), false, 'the member\'s name');
    // The account is asked: nobody signed this socket out.
    assert.deepEqual(did, { ...nothingBut([[], []], ['getUser']), text: did.text });
    assert.equal(await done, null, 'the suggestion ends without throwing');
  });

  it('Apple, the socket closed, the account deleted and made anew during the lookup: queues nothing and names nobody', TIME_LIMIT, async () => {
    const s = scene('apple');
    const { done, pending } = await suggest(s.room, s.phone, appleLink(110), 'lookup');
    close(s);
    await deleteByAdmin(s);
    await makeAnew(s);
    const did = await answerAndWatch(s.room, [s.phone, s.listener], pending, new Map([[appleKey(110), appleVideo(110, 'Ten')]]));
    assert.equal(did.text.includes(s.member.name), false, 'the member\'s name');
    assert.deepEqual(did, { ...nothingBut([[], []], ['getUser']), text: did.text });
    assert.equal(await done, null, 'the suggestion ends without throwing');
  });

  it('YouTube, the account deleted and the phone signed in again to one made anew during the lookup: queues nothing', TIME_LIMIT, async () => {
    const s = scene();
    const { done, pending } = await suggest(s.room, s.phone, 'https://youtu.be/latevideo04', 'fetch');
    await deleteByAdmin(s);
    await makeAnew(s);
    s.phone.user = { ...s.member }; // LOGIN on the same socket (index.js)
    const did = await answerAndWatch(s.room, [s.phone, s.listener], pending, reply({ items: [ytVideo('latevideo04')] }));
    assert.equal(did.text.includes(s.member.name), false, 'the member\'s name');
    assert.deepEqual(did, { ...nothingBut([REFUSED, []], ['getUser']), text: did.text });
    assert.deepEqual(refusals(did), ['IDENTITY_CHANGED']);
    assert.equal(await done, null, 'the suggestion ends without throwing');
  });

  // YouTube's answer comes in two parts, and the account can go in between.
  for (const [what, query, body] of [
    ['search', 'a song whose answer comes in two parts', { items: [ytHit('latevideo05')] }],
    ['lookup of a link', 'https://youtu.be/latevideo06', { items: [ytVideo('latevideo06')] }],
  ]) {
    it(`YouTube, the account deleted while the answer to the ${what} is still coming in: queues nothing and names nobody`, TIME_LIMIT, async () => {
      const s = scene();
      const { done, pending: head } = await suggest(s.room, s.phone, query, 'fetch');
      head.resolve({ ok: true, status: 200, json: () => ask('body') });
      const pending = await question('body');
      await deleteByAdmin(s);
      const did = await answerAndWatch(s.room, [s.phone, s.listener], pending, body);
      assert.equal(did.text.includes(s.member.name), false, 'the member\'s name');
      assert.deepEqual(did, { ...nothingBut([REFUSED, []]), text: did.text });
      assert.deepEqual(refusals(did), ['IDENTITY_CHANGED']);
      assert.equal(await done, null, 'the suggestion ends without throwing');
    });
  }

  it('Apple, the socket signed out during the lookup: queues nothing and refuses', TIME_LIMIT, async () => {
    const s = scene('apple');
    const { done, pending } = await suggest(s.room, s.phone, appleLink(106), 'lookup');
    s.phone.user = null; // LOGOUT (index.js)
    const did = await answerAndWatch(s.room, [s.phone, s.listener], pending, new Map([[appleKey(106), appleVideo(106, 'Six')]]));
    assert.deepEqual(did, { ...nothingBut([REFUSED, []]), text: did.text });
    assert.deepEqual(refusals(did), ['IDENTITY_CHANGED']);
    assert.equal(await done, null, 'the suggestion ends without throwing');
  });

  it('Apple, the socket signed in as someone else during the search: queues nothing in either name', TIME_LIMIT, async () => {
    const s = scene('apple');
    const { done, pending } = await suggest(s.room, s.phone, 'levitating', 'search');
    s.phone.user = { ...OTHER }; // LOGIN with another account (index.js)
    const did = await answerAndWatch(s.room, [s.phone, s.listener], pending, { videos: [appleVideo(107, 'Levitating')], songs: [] });
    assert.equal(did.text.includes(OTHER.name), false, 'the other account\'s name');
    assert.deepEqual(did, { ...nothingBut([REFUSED, []]), text: did.text });
    assert.deepEqual(refusals(did), ['IDENTITY_CHANGED']);
    assert.equal(await done, null, 'the suggestion ends without throwing');
  });

  it('Apple, the socket signed in as someone else during the lookup: they may suggest it again at once', TIME_LIMIT, async () => {
    const s = scene('apple');
    const first = await suggest(s.room, s.phone, appleLink(111), 'lookup');
    s.phone.user = { ...OTHER };
    first.pending.resolve(new Map([[appleKey(111), appleVideo(111, 'Eleven')]]));
    assert.equal(await first.done, null, 'the suggestion ends without throwing');
    // The refusal asked for it: no five seconds to wait first.
    const again = await suggest(s.room, s.phone, appleLink(111), 'lookup');
    again.pending.resolve(new Map([[appleKey(111), appleVideo(111, 'Eleven')]]));
    assert.equal(await again.done, null, 'the suggestion ends without throwing');
    const queued = s.room.state.queue.filter((t) => t.videoId === appleKey(111));
    assert.deepEqual(queued.map((t) => t.suggestedBy), [OTHER.id], 'queued once, for them');
  });

  it('YouTube, the socket signed in as someone else during the lookup of a link: queues nothing in either name', TIME_LIMIT, async () => {
    const s = scene();
    const { done, pending } = await suggest(s.room, s.phone, 'https://youtu.be/latevideo01', 'fetch');
    s.phone.user = { ...OTHER };
    const did = await answerAndWatch(s.room, [s.phone, s.listener], pending, reply({ items: [ytVideo('latevideo01')] }));
    assert.equal(did.text.includes(OTHER.name), false, 'the other account\'s name');
    assert.deepEqual(did, { ...nothingBut([REFUSED, []]), text: did.text });
    assert.deepEqual(refusals(did), ['IDENTITY_CHANGED']);
    assert.equal(await done, null, 'the suggestion ends without throwing');
  });

  it('YouTube, the socket signed out during the search: asks nothing more, caches nothing, queues nothing', TIME_LIMIT, async () => {
    const s = scene();
    const { done, pending } = await suggest(s.room, s.phone, 'a song looked up by its name', 'fetch');
    s.phone.user = null;
    const did = await answerAndWatch(s.room, [s.phone, s.listener], pending, reply({ items: [ytHit('latevideo02')] }));
    assert.deepEqual(did, { ...nothingBut([REFUSED, []]), text: did.text });
    assert.deepEqual(refusals(did), ['IDENTITY_CHANGED']);
    assert.equal(await done, null, 'the suggestion ends without throwing');
  });

  it('YouTube, the quota ran out and the socket signed out during the search: the next search does not go out', TIME_LIMIT, async () => {
    const quota = createYouTubeQuota();
    Room.setYouTubeQuota(quota);
    try {
      const s = scene();
      const { done, pending } = await suggest(s.room, s.phone, 'a song when nothing is left', 'fetch');
      s.phone.user = null;
      const did = await answerAndWatch(s.room, [s.phone, s.listener], pending, reply({ error: { errors: [{ reason: 'quotaExceeded' }] } }));
      assert.deepEqual(refusals(did), ['IDENTITY_CHANGED']);
      assert.equal(await done, null, 'the suggestion ends without throwing');
      assert.deepEqual(quota.startSearch(OTHER.id), { ok: false, reason: 'paused' });
    } finally {
      Room.setYouTubeQuota(null);
    }
  });

  it('YouTube, the socket signed in as someone else during the lookup: they may suggest it again at once', TIME_LIMIT, async () => {
    const s = scene();
    const first = await suggest(s.room, s.phone, 'https://youtu.be/latevideo09', 'fetch');
    s.phone.user = { ...OTHER };
    first.pending.resolve(reply({ items: [ytVideo('latevideo09')] }));
    assert.equal(await first.done, null, 'the suggestion ends without throwing');
    const again = await suggest(s.room, s.phone, 'https://youtu.be/latevideo09', 'fetch');
    again.pending.resolve(reply({ items: [ytVideo('latevideo09')] }));
    assert.equal(await again.done, null, 'the suggestion ends without throwing');
    assert.ok(s.room.state.queue.some((t) => t.videoId === 'latevideo09' && t.suggestedBy === OTHER.id), 'queued for them');
  });

  // Controls: the same late answers for someone the socket still speaks for
  // are queued as before. Without them, a check that refused every late
  // answer would go unnoticed.
  it('control: Apple, the member keeps the account: queued with their name', TIME_LIMIT, async () => {
    const s = scene('apple');
    const { done, pending } = await suggest(s.room, s.phone, appleLink(108), 'lookup');
    const did = await answerAndWatch(s.room, [s.phone, s.listener], pending, new Map([[appleKey(108), appleVideo(108, 'Eight')]]));
    assert.equal(did.stateChanged, true);
    const queued = s.room.state.queue.find((t) => t.videoId === appleKey(108));
    assert.equal(queued && queued.suggestedByUsername, s.member.name);
    assert.equal(did.text.includes(s.member.name), true, 'the room hears who suggested it');
    assert.equal(await done, null);
  });

  for (const [provider, query, kind, answer, videoId] of [
    ['youtube', 'https://youtu.be/latevideo03', 'fetch', reply({ items: [ytVideo('latevideo03')] }), 'latevideo03'],
    ['apple', appleLink(109), 'lookup', new Map([[appleKey(109), appleVideo(109, 'Nine')]]), appleKey(109)],
  ]) {
    it(`control: ${provider}, a guest, who has no account to look up: queued under the guest`, TIME_LIMIT, async () => {
      const s = scene(provider);
      const visitor = mockWs(guest.userFromId(`late-guest-${provider}`));
      s.room.addClient(visitor);
      const { done, pending } = await suggest(s.room, visitor, query, kind);
      const did = await answerAndWatch(s.room, [visitor, s.listener], pending, answer);
      assert.equal(did.stateChanged, true);
      const queued = s.room.state.queue.find((t) => t.videoId === videoId);
      assert.equal(queued && queued.suggestedBy, visitor.user.id);
      assert.equal(await done, null);
    });
  }

  // Only a refusal with IDENTITY_CHANGED lifts the five seconds between two
  // suggestions.
  for (const [provider, query, kind, answer] of [
    ['youtube', 'https://youtu.be/latevideo07', 'fetch', reply({ items: [ytVideo('latevideo07')] })],
    ['apple', appleLink(112), 'lookup', new Map([[appleKey(112), appleVideo(112, 'Twelve')]])],
  ]) {
    it(`control: ${provider}, a second suggestion within five seconds of one that was queued: turned away`, TIME_LIMIT, async () => {
      const s = scene(provider);
      const { done, pending } = await suggest(s.room, s.phone, query, kind);
      const did = await answerAndWatch(s.room, [s.phone, s.listener], pending, answer);
      assert.equal(did.stateChanged, true, 'the first is queued');
      assert.equal(await done, null);

      const asked = questions.length;
      const before = s.phone._messages.length;
      s.room.handleMessage(s.phone, { type: 'SUGGEST_SONG', payload: { query }, msgId: 'suggestion-2' });
      await settle();
      const heard = s.phone._messages.slice(before);
      assert.deepEqual(heard.map((m) => m.message || m.type), ['Please wait before suggesting another video.', 'ACK']);
      assert.equal(questions.length, asked, 'nobody is asked');
    });
  }
});
