// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// The suggestions that wait for the owner's approval: each video once, and no
// more than MAX_WAITING. Only the owner sees them, so nothing may tell a guest
// that somebody else suggested the same video before, or that the owner blocks
// them.

const { describe, it, before, beforeEach, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { makeWorkDir } = require('./helpers/server');
const { MAX_WAITING } = require('../review-list');

const OWNER = { id: 'owner-sub', email: 'owner@example.test', name: 'Room Owner', picture: '' };
const FIRST = { id: 'guest-1', name: 'Guest', isGuest: true, guestTag: 'AAAA' };
const SECOND = { id: 'guest-2', name: 'Guest', isGuest: true, guestTag: 'BBBB' };

const SUBMITTED = { type: 'info', message: 'Submitted' };
const ADDED = { type: 'success', message: 'Added' };
const full = (max) => ({ type: 'error', message: `Queue is full. Max size is ${max}.` });
const FULL = full(MAX_WAITING);

const videoId = (n) => `vid${String(n).padStart(8, '0')}`;
const link = (n) => `https://youtu.be/${videoId(n)}`;
const track = (id, by = FIRST) => ({
  id: `s-${id}`, videoId: id, title: `Song ${id}`, artist: 'Artist', thumbnail: '', duration: 200, score: 0, voters: {},
  suggestedBy: by.id, suggestedByUsername: by.name, suggestedAt: Date.now(),
});
const fullList = () => Array.from({ length: MAX_WAITING }, (_, n) => track(`w${n}`));

// YouTube: finds the video a search names, and knows every video.
const thumbnails = { high: { url: 'https://i.ytimg.com/t.jpg' } };
function youtube(url) {
  const { pathname, searchParams } = new URL(url);
  const id = searchParams.get('id') || videoId(searchParams.get('q'));
  const snippet = { title: `Song ${id}`, channelTitle: 'Artist', liveBroadcastContent: 'none', categoryId: '10', thumbnails };
  return pathname.endsWith('/search')
    ? { items: [{ id: { videoId: id }, snippet }] }
    : { items: [{ id, snippet, status: { embeddable: true }, contentDetails: { duration: 'PT3M20S' } }] };
}

describe('The suggestions that wait for approval', () => {
  let dir;
  let db;
  let Room;
  let originalFetch;
  let asked; // the questions to YouTube
  let rooms = [];
  let count = 0;

  before(() => {
    dir = makeWorkDir();
    const cwd = process.cwd();
    process.chdir(dir); // db.js opens ./cuevote.db
    db = require('../db');
    process.chdir(cwd);
    Room = require('../Room');
    db.upsertUser(OWNER);
    originalFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      asked.push(new URL(url).pathname.split('/').pop());
      return { ok: true, status: 200, json: async () => youtube(url) };
    };
  });

  beforeEach(() => { asked = []; });

  afterEach(() => {
    for (const room of rooms) room.destroy();
    rooms = [];
  });

  after(() => {
    globalThis.fetch = originalFetch;
    Room.setAppleCatalog(null);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function newRoom(state = {}, metadata = {}) {
    const id = `room-${++count}`;
    db.createRoom({ id, name: id, description: 'test', owner_id: OWNER.id, color: 'from-gray-700 to-black', is_public: 1, password: null });
    const room = new Room(id, id, 'test-key', { ...db.getRoom(id), ...metadata });
    Object.assign(room.state, { suggestionMode: 'manual', duplicateCooldown: 0 }, state);
    rooms.push(room);
    return room;
  }

  // Joins the room as `user`. `news()` is what came since it was last asked.
  function join(room, user) {
    const sent = [];
    const ws = { readyState: 1, user, bufferedAmount: 0, send(data) { sent.push([Date.now(), JSON.parse(data)]); }, news: () => sent.splice(0) };
    room.addClient(ws);
    sent.length = 0;
    return ws;
  }

  // The answer to a suggestion of `query`, by somebody who just joined.
  async function suggest(room, query, user = SECOND) {
    const ws = join(room, { ...user });
    await room.handleMessage(ws, { type: 'SUGGEST_SONG', payload: { query } });
    room.removeClient(ws);
    return ws.news().map(([, message]) => message).filter((m) => !m.type.startsWith('state'));
  }

  const waiting = (room) => room.state.pendingSuggestions.map((t) => [t.videoId, t.suggestedBy]);

  describe('hold a video once', () => {
    it('for whoever suggested it first', async () => {
      const room = newRoom();
      assert.deepEqual(await suggest(room, link(1), FIRST), [SUBMITTED]);
      const [first] = room.state.pendingSuggestions;
      for (const query of [link(1), `https://www.youtube.com/watch?v=${videoId(1)}`, '1']) {
        assert.deepEqual(await suggest(room, query), [SUBMITTED], query);
      }
      assert.deepEqual(room.state.pendingSuggestions, [first]);
      assert.deepEqual(await suggest(room, link(2)), [SUBMITTED]);
      assert.deepEqual(waiting(room), [[videoId(1), FIRST.id], [videoId(2), SECOND.id]]);
    });

    it('and once more after the owner has declined it', async () => {
      const room = newRoom({ pendingSuggestions: [track(videoId(1))] });
      room.handleRejectSuggestion({ trackId: `s-${videoId(1)}` });
      assert.deepEqual(await suggest(room, link(1)), [SUBMITTED]);
      assert.deepEqual(waiting(room), [[videoId(1), SECOND.id]]);
    });

    it('which nobody learns from what they are sent, nor from when', async (t) => {
      t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
      const start = Date.now();
      const pass = (ms) => { for (let i = 0; i < ms; i += 100) t.mock.timers.tick(100); };
      // What a guest gets who suggests two videos on one device and votes on another.
      async function told(waitsAlready) {
        t.mock.timers.setTime(start);
        const queue = ['now', 'next'].map((n) => ({ ...track(n), id: n }));
        const room = newRoom({ queue, currentTrack: queue[0], pendingSuggestions: waitsAlready ? [3, 4].map((n) => track(videoId(n))) : [] });
        const [phone, tablet] = [join(room, { ...SECOND }), join(room, { ...SECOND })];
        const send = (ws, type, payload) => room.handleMessage(ws, { type, payload });
        await send(tablet, 'VOTE', { trackId: 'next', voteType: 'up' });
        await send(tablet, 'VOTE', { trackId: 'next', voteType: 'down' }); // waits for the end of the window
        await send(phone, 'SUGGEST_SONG', { query: link(3) });
        pass(6000);
        await send(phone, 'SUGGEST_SONG', { query: link(4) }); // opens a window of its own
        await send(tablet, 'VOTE', { trackId: 'next', voteType: 'up' });
        pass(6000);
        assert.deepEqual(room.state.pendingSuggestions.map((s) => s.videoId), [videoId(3), videoId(4)]);
        return { phone: phone.news(), tablet: tablet.news() };
      }
      const news = await told(true);
      assert.deepEqual(news, await told(false));
      assert.deepEqual(news.phone.map(([at, m]) => [at - start, m.message ?? m.payload.queue[1].score]), [
        [0, 1], [0, 'Submitted'], [0, -1], [500, -1],
        [6000, 'Submitted'], [6500, 1],
      ]);
    });
  });

  describe(`are at most ${MAX_WAITING}`, () => {
    it('and the next one gets the answer of a full queue, before YouTube is asked', async () => {
      for (const smartQueue of [true, false]) {
        const queue = ['now', 'next'].map((n) => track(n));
        const room = newRoom({ maxQueueSize: 2, queue, currentTrack: queue[0], smartQueue });
        assert.deepEqual(await suggest(room, link(10)), [full(2)], 'a full queue');
      }
      const room = newRoom({ pendingSuggestions: fullList() });
      const before = room.state.pendingSuggestions;
      for (const query of [link(10), 'a song nobody searched for']) assert.deepEqual(await suggest(room, query), [FULL], query);
      assert.deepEqual(asked, []);
      assert.equal(room.state.pendingSuggestions, before);
      before.pop();
      assert.deepEqual(await suggest(room, link(10)), [SUBMITTED], 'one place is free again');
    });

    it('also when several come in while YouTube is asked', async () => {
      const room = newRoom({ pendingSuggestions: fullList().slice(1) });
      const answers = await Promise.all([suggest(room, link(11), FIRST), suggest(room, link(12), SECOND)]);
      assert.deepEqual(answers, [[SUBMITTED], [FULL]]);
      assert.equal(room.state.pendingSuggestions.length, MAX_WAITING);
    });

    it('and a full list does not tell which ones', async () => {
      const room = newRoom({ pendingSuggestions: [...fullList().slice(1), track(videoId(13))] });
      assert.deepEqual(await suggest(room, link(13)), [FULL]);
    });

    it('which holds up nothing that needs no approval', async () => {
      const room = newRoom({ pendingSuggestions: fullList() });
      for (const n of [14, 15]) room.knownVideos.add(videoId(n));
      assert.deepEqual(await suggest(newRoom(), '15'), [SUBMITTED], 'a search made before');
      for (const query of [link(14), '15']) assert.deepEqual(await suggest(room, query), [ADDED], query);

      room.state.autoApproveKnown = false;
      assert.deepEqual(await suggest(room, link(14)), [FULL], 'approved before, but each one is asked for again');
      assert.deepEqual(await suggest(room, link(16), OWNER), [ADDED], 'the owner, who needs none');
      room.state.ownerBypass = false;
      assert.deepEqual(await suggest(room, link(17), OWNER), [FULL], 'the owner, who does');
      room.state.suggestionMode = 'auto';
      assert.deepEqual(await suggest(room, link(18)), [ADDED], 'nobody needs any');
      assert.deepEqual(room.state.queue.map((s) => s.videoId), [14, 15, 16, 18].map(videoId));
    });

    describe('without those of somebody the owner blocks, which nobody could decide on', () => {
      before(() => db.addBlock(OWNER.id, FIRST.id));
      after(() => db.removeBlock(OWNER.id, FIRST.id));

      // What the owner is shown: whose suggestion of which video.
      const shown = (room) => {
        const ws = { readyState: 1, user: OWNER, bufferedAmount: 0, blocks: new Set([FIRST.id]), blockSig: 'x', send(data) { this.got = JSON.parse(data).payload; } };
        room.addClient(ws);
        room.removeClient(ws);
        return ws.got.pendingSuggestions.map((t) => [t.videoId, t.suggestedByGuestTag]);
      };

      it('they do not fill the list, and make way in a full one', async () => {
        const room = newRoom({ pendingSuggestions: [...fullList().slice(1), track(videoId(1), OWNER)] });
        for (const query of [link(20), '21']) assert.deepEqual(await suggest(room, query), [SUBMITTED], query);
        assert.deepEqual(waiting(room), [[videoId(1), OWNER.id], [videoId(20), SECOND.id], [videoId(21), SECOND.id]]);
      });

      it('they do not keep out the same video from somebody else', async () => {
        const room = newRoom({ pendingSuggestions: [track(videoId(1))] });
        for (let time = 0; time < 2; time++) assert.deepEqual(await suggest(room, link(1)), [SUBMITTED]);
        assert.deepEqual(waiting(room), [[videoId(1), FIRST.id], [videoId(1), SECOND.id]], 'what waited stays, in case the owner unblocks them');
        assert.deepEqual(shown(room), [[videoId(1), SECOND.guestTag]]);
      });

      it('a new one of theirs gets the answer of any other, and is not kept', async () => {
        const room = newRoom({ pendingSuggestions: [track(videoId(1), SECOND)] });
        for (const n of [1, 2]) assert.deepEqual(await suggest(room, link(n), FIRST), [SUBMITTED]);
        assert.deepEqual(waiting(room), [[videoId(1), SECOND.id]]);
        const others = Array.from({ length: MAX_WAITING }, (_, n) => track(`w${n}`, SECOND));
        assert.deepEqual(await suggest(newRoom({ pendingSuggestions: others }), link(3), FIRST), [FULL]);
      });
    });

    it('in an Apple room as well, where only the search tells which title is meant', async () => {
      const found = (term) => ({ videoId: `am:song:${term}`, provider: 'apple', kind: 'song', title: term, artist: 'Artist', thumbnail: '', duration: 200 });
      Room.setAppleCatalog({ search: async (_storefront, term) => ({ videos: [], songs: [found(term)] }) });
      const room = newRoom({ pendingSuggestions: fullList() }, { provider: 'apple', apple_storefront: 'nl' });
      room.knownVideos.add('am:song:approved');
      assert.deepEqual(await suggest(room, 'approved'), [ADDED]);
      assert.deepEqual(await suggest(room, 'unknown'), [FULL]);
      assert.equal(room.state.pendingSuggestions.length, MAX_WAITING);
    });
  });
});
