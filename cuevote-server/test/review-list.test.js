// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// The suggestions that wait for the owner's approval: each video once, the
// newest MAX_WAITING, and MAX_PER_PERSON of one person. Only the owner sees
// them, so nothing may tell a guest that somebody else suggested the same
// video before, or that the owner blocks them.

require('./helpers/no-network');
const { describe, it, before, beforeEach, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { makeWorkDir } = require('./helpers/server');
const { MAX_WAITING, KEPT_WAITING, withOneMore, MAX_PER_PERSON } = require('../review-list');

const OWNER = { id: 'owner-sub', email: 'owner@example.test', name: 'Room Owner', picture: '' };
const FIRST = { id: 'guest-1', name: 'Guest', isGuest: true, guestTag: 'AAAA' };
const SECOND = { id: 'guest-2', name: 'Guest', isGuest: true, guestTag: 'BBBB' };

const SUBMITTED = { type: 'info', message: 'Submitted' };
const ADDED = { type: 'success', message: 'Added' };
const ENOUGH = { type: 'error', message: 'You already have 10 suggestions waiting. Please wait until the host has looked at them.' };

const videoId = (n) => `vid${String(n).padStart(8, '0')}`;
const link = (n) => `https://youtu.be/${videoId(n)}`;
const track = (id, by = FIRST) => ({
  id: `s-${id}`, videoId: id, title: `Song ${id}`, artist: 'Artist', thumbnail: '', duration: 200, score: 0, voters: {},
  suggestedBy: by.id, suggestedByUsername: by.name, suggestedAt: Date.now(),
});
const fullList = () => Array.from({ length: MAX_WAITING }, (_, n) => track(`w${n}`, { id: `guest-w${n}`, name: 'Guest' }));
const listOf = (person, length = MAX_PER_PERSON) => Array.from({ length }, (_, n) => track(`${person.id}-${n}`, person));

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
    const videos = (list) => list.map((t) => t.videoId);

    it('the oldest make way for one more, and the owner sees that at once', async () => {
      const room = newRoom({ pendingSuggestions: fullList() });
      const owner = join(room, OWNER);
      for (const what of ['a new one', 'the same again']) {
        assert.deepEqual(await suggest(room, link(10)), [SUBMITTED], what);
        const left = [...videos(fullList()).slice(1 - KEPT_WAITING), videoId(10)];
        assert.deepEqual(videos(room.state.pendingSuggestions), left, what);
        assert.deepEqual(videos(db.loadRoomState(room.id).pendingSuggestions), left, 'in the table');
        if (what === 'a new one') assert.deepEqual(videos(owner.news()[0][1].payload.pendingSuggestions), left, 'on the screen');
      }
    });

    it('and they go many at once: the list rarely moves under the finger of the owner', () => {
      const free = MAX_WAITING - KEPT_WAITING;
      let list = fullList();
      const first = [];
      for (let n = 0; n < 2 * (free + 1); n++) {
        list = withOneMore(list, track(`n${n}`));
        assert.ok(list.length <= MAX_WAITING);
        first.push(list[0].videoId);
      }
      assert.deepEqual([...new Set(first)], [free + 1, 2 * (free + 1)].map((n) => `w${n}`));
    });

    it('and a full list turns nobody away, least of all with a video approved before', async () => {
      const room = newRoom({ pendingSuggestions: fullList() });
      const before = room.state.pendingSuggestions;
      room.knownVideos.add(videoId(15));
      assert.deepEqual(await suggest(room, '15'), [ADDED], 'which only YouTube can tell');
      assert.equal(room.state.pendingSuggestions, before);
      assert.deepEqual(await suggest(room, '16'), [SUBMITTED]);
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
        const theirs = Array.from({ length: MAX_WAITING - 1 }, (_, n) => track(`b${n}`));
        const room = newRoom({ pendingSuggestions: [...theirs, track(videoId(1), OWNER)] });
        for (const n of [20, 21]) assert.deepEqual(await suggest(room, link(n)), [SUBMITTED]);
        assert.deepEqual(waiting(room), [[videoId(1), OWNER.id], [videoId(20), SECOND.id], [videoId(21), SECOND.id]]);
      });

      it('they do not keep out the same video from somebody else', async () => {
        const room = newRoom({ pendingSuggestions: [track(videoId(1))] });
        for (let time = 0; time < 2; time++) assert.deepEqual(await suggest(room, link(1)), [SUBMITTED]);
        assert.deepEqual(waiting(room), [[videoId(1), FIRST.id], [videoId(1), SECOND.id]], 'what waited stays, in case the owner unblocks them');
        assert.deepEqual(shown(room), [[videoId(1), SECOND.guestTag]]);
      });

      it('nor does a guest they block who has signed in since, with what waits from before', async () => {
        const visitor = require('../guest').userFromId('blocked-and-signed-in');
        db.addBlock(OWNER.id, visitor.id);
        const room = newRoom({ pendingSuggestions: [track(videoId(1), visitor), track(videoId(2), SECOND)] });
        room.mergeIdentity(visitor.id, 'account-of-the-guest', 'Account');
        for (const n of [1, 2]) assert.deepEqual(await suggest(room, link(n)), [SUBMITTED]);
        assert.deepEqual(waiting(room), [[videoId(1), 'account-of-the-guest'], [videoId(2), SECOND.id], [videoId(1), SECOND.id]]);
        db.removeBlock(OWNER.id, visitor.id);
      });

      it('nor what that guest suggests next, while the open pages of the owner hide it', async () => {
        const moderation = require('../moderation');
        const guest = require('../guest');
        const visitor = guest.userFromId('blocked-then-signs-in');
        db.addBlock(OWNER.id, visitor.id);
        const room = newRoom({ pendingSuggestions: [] });
        const account = { id: 'account-of-that-guest', name: 'Account' };
        const page = join(room, { ...OWNER });
        const open = new Set([page]); // every page, also in the lobby
        moderation.init({ rooms: new Map([[room.id, room]]), clients: open });
        moderation.loadBlocks(page);
        moderation.guestSignedIn(visitor.id, account.id);
        const seen = (ws) => { ws.news(); room.sendStateTo(ws); return ws.news().at(-1)[1].payload.pendingSuggestions.map((t) => t.videoId); };
        try {
          for (let time = 0; time < 2; time++) assert.deepEqual(await suggest(room, link(1), account), [SUBMITTED]);
          assert.deepEqual([waiting(room), seen(page)], [[[videoId(1), account.id]], []]);
          assert.deepEqual(await suggest(room, link(1)), [SUBMITTED]);
          assert.deepEqual(waiting(room), [[videoId(1), account.id], [videoId(1), SECOND.id]]);
          assert.deepEqual(seen(page), [videoId(1)], 'the one of somebody else is there');

          // So it is while that page is in the lobby: it hides the account
          // when it comes back in.
          room.state.pendingSuggestions = [];
          room.removeClient(page);
          assert.deepEqual(await suggest(room, link(1), account), [SUBMITTED]);
          assert.deepEqual(await suggest(room, link(1)), [SUBMITTED]);
          room.addClient(page);
          assert.deepEqual([waiting(room), seen(page)], [[[videoId(1), account.id], [videoId(1), SECOND.id]], [videoId(1)]]);

          // A page that came later shows the account: then its suggestion counts.
          room.state.pendingSuggestions = [];
          assert.deepEqual(await suggest(room, link(2), account), [SUBMITTED]);
          const later = join(room, { ...OWNER });
          open.add(later);
          moderation.loadBlocks(later);
          assert.deepEqual([seen(page), seen(later)], [[], [videoId(2)]]);
          assert.deepEqual(await suggest(room, link(2)), [SUBMITTED]);
          assert.deepEqual(waiting(room), [[videoId(2), account.id]]);
        } finally {
          moderation.init({ rooms: new Map(), clients: new Set() });
          db.removeBlock(OWNER.id, visitor.id);
        }
      });

      it('a new one of theirs gets the answer of any other, and is not kept', async () => {
        const room = newRoom({ pendingSuggestions: [track(videoId(1), SECOND)] });
        for (const n of [1, 2]) assert.deepEqual(await suggest(room, link(n), FIRST), [SUBMITTED]);
        assert.deepEqual(waiting(room), [[videoId(1), SECOND.id]]);
        const full = newRoom({ pendingSuggestions: fullList() });
        const before = full.state.pendingSuggestions;
        assert.deepEqual(await suggest(full, link(3), FIRST), [SUBMITTED]);
        assert.equal(full.state.pendingSuggestions, before, 'it pushes nothing out of a full list');
      });

      it('and they hear that they have enough waiting when anybody would', async () => {
        const answersTo = async (person) => {
          const room = newRoom({ pendingSuggestions: [track(videoId(1), { id: 'guest-3', name: 'Guest' }), ...listOf(person, 3)] });
          const answers = [];
          for (const n of [1, 30, 30, 31, 32, 33, 34, 35, 36, 37, 30]) answers.push(...await suggest(room, link(n), person));
          return { room, answers };
        };
        const { room, answers } = await answersTo(FIRST);
        assert.deepEqual(answers, (await answersTo(SECOND)).answers);
        assert.deepEqual(answers, [...Array(9).fill(SUBMITTED), ENOUGH, ENOUGH]);
        const { room: another } = await answersTo(FIRST);
        another.scrubDeletedUser(FIRST.id);
        assert.equal(another.notKept.size, 0, 'nothing is left of a deleted account');
        db.removeBlock(OWNER.id, FIRST.id);
        assert.deepEqual(await suggest(room, link(37), FIRST), [SUBMITTED], 'what was not kept no longer counts');
        assert.deepEqual(waiting(room).slice(-1), [[videoId(37), FIRST.id]]);
        db.addBlock(OWNER.id, FIRST.id);
      });
    });
  });

  describe(`are at most ${MAX_PER_PERSON} of one person`, () => {
    it('whose next one is refused before YouTube is asked, whichever device it comes from', async () => {
      const others = [track(videoId(20), FIRST)];
      const room = newRoom({ pendingSuggestions: [...others, ...listOf(SECOND)] });
      const before = room.state.pendingSuggestions;
      for (const query of [link(21), 'a song nobody searched for', link(20), `https://youtu.be/${before.at(-1).videoId}`]) {
        assert.deepEqual(await suggest(room, query), [ENOUGH], query);
      }
      assert.deepEqual(asked, []);
      assert.equal(room.state.pendingSuggestions, before);
      assert.deepEqual(await suggest(room, link(21), FIRST), [SUBMITTED], 'somebody else');
      room.handleRejectSuggestion({ trackId: before.at(-1).id });
      assert.deepEqual(await suggest(room, link(22)), [SUBMITTED], 'the host has looked at one');
      assert.deepEqual(await suggest(room, link(23)), [ENOUGH]);
    });

    it('also when several come in while YouTube is asked', async () => {
      const room = newRoom({ pendingSuggestions: listOf(SECOND, MAX_PER_PERSON - 1) });
      const answers = await Promise.all([24, 25, 26].map((n) => suggest(room, link(n))));
      assert.deepEqual(answers, [[SUBMITTED], [ENOUGH], [ENOUGH]]);
      assert.equal(room.state.pendingSuggestions.length, MAX_PER_PERSON);
    });

    it('while what needs no approval goes into the queue', async () => {
      const room = newRoom({ pendingSuggestions: listOf(SECOND) });
      room.knownVideos.add(videoId(27));
      assert.deepEqual(await suggest(room, link(27)), [ADDED], 'approved before');
      room.state.autoApproveKnown = false;
      assert.deepEqual(await suggest(room, link(27)), [ENOUGH], 'approved before, but each time is asked for');
      room.state.suggestionMode = 'auto';
      assert.deepEqual(await suggest(room, link(28)), [ADDED], 'the host asks for no approval any more');
    });

    it('but any number of the owner', async () => {
      const room = newRoom({ pendingSuggestions: listOf(OWNER) });
      assert.deepEqual(await suggest(room, link(29), OWNER), [ADDED]);
      room.state.ownerBypass = false;
      assert.deepEqual(await suggest(room, link(30), OWNER), [SUBMITTED]);
    });

    it('who has signed in meanwhile', async () => {
      const room = newRoom({ pendingSuggestions: listOf(SECOND) });
      const account = { id: 'account-sub', email: 'account@example.test', name: 'Account', picture: '' };
      db.upsertUser(account);
      assert.deepEqual(await suggest(room, link(31), account), [SUBMITTED]);
      room.mergeIdentity(SECOND.id, account.id, account.name);
      assert.deepEqual(await suggest(room, link(32), account), [ENOUGH]);
    });

    it('in an Apple room as well', async () => {
      const found = (term) => ({ videoId: `am:song:${term}`, provider: 'apple', kind: 'song', title: term, artist: 'Artist', thumbnail: '', duration: 200 });
      Room.setAppleCatalog({ search: async (_storefront, term) => ({ videos: [], songs: [found(term)] }) });
      const room = newRoom({ pendingSuggestions: listOf(SECOND) }, { provider: 'apple', apple_storefront: 'nl' });
      room.knownVideos.add('am:song:approved');
      assert.deepEqual(await suggest(room, 'approved'), [ADDED]);
      assert.deepEqual(await suggest(room, 'unknown'), [ENOUGH]);
      assert.deepEqual(await suggest(room, 'unknown', FIRST), [SUBMITTED]);
    });
  });
});
