// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Some videos play in no channel (video-rules.js): their owner allows no
// player on other sites, they have an age limit, they are made for kids, or
// they are a stream that runs or is still to come.
// Whatever way a video takes into a room, YouTube was asked about it first,
// or is asked when the next person joins.

const { describe, it, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Database = require('better-sqlite3');
const { refusalOf } = require('../video-rules');
const { makeWorkDir, waitFor } = require('./helpers/server');

const OWNER = { id: 'owner-sub', email: 'owner@example.test', name: 'Room Owner', picture: '' };
const GUEST = { id: 'guest:0a1b2c3d', name: 'Guest AB12', guestTag: 'AB12', isGuest: true };

const PLAYS = { status: { embeddable: true, madeForKids: false }, contentDetails: { duration: 'PT3M', contentRating: {} } };
const REFUSED = {
  not_embeddable: { ...PLAYS, status: { embeddable: false } },
  age_restricted: { ...PLAYS, contentDetails: { duration: 'PT3M', contentRating: { ytRating: 'ytAgeRestricted' } } },
  made_for_kids: { ...PLAYS, status: { embeddable: true, madeForKids: true } },
  live: { ...PLAYS, snippet: { liveBroadcastContent: 'live' } },
};
const REASONS = Object.keys(REFUSED);

const videoId = (n) => `vid${String(n).padStart(8, '0')}`;
const track = (n) => ({
  id: `s-${n}`, videoId: videoId(n), title: `Song ${n}`, artist: 'Artist', thumbnail: '', duration: 200, score: 0, voters: {},
  suggestedBy: GUEST.id, suggestedByUsername: GUEST.name, fetched_at: Math.floor(Date.now() / 1000),
  playedAt: Date.now(), suggestedAt: Date.now(),
});

describe('why a video never plays here', () => {
  it('is one of four things in the answer of YouTube', () => {
    assert.deepEqual(REASONS.map((reason) => refusalOf(REFUSED[reason])), REASONS);
    assert.equal(refusalOf({ ...PLAYS, snippet: { liveBroadcastContent: 'upcoming' } }), 'live');
  });

  it('is nothing else, nor something the answer does not have', () => {
    const ratings = { ...PLAYS, contentDetails: { contentRating: { bbfcRating: 'bbfc18', fskRating: 'fsk16' } } };
    const recorded = { ...PLAYS, snippet: { liveBroadcastContent: 'none' } };
    for (const item of [PLAYS, ratings, recorded, {}, { status: {}, contentDetails: {}, snippet: {} }]) assert.equal(refusalOf(item), null);
  });
});

describe('a video that may not play here', () => {
  const cwd = process.cwd();
  let dir;
  let db;
  let dbAsync;
  let raw; // a second connection: db.js exposes no SQL
  let Room;
  let rooms = [];
  let count = 0;

  // What YouTube says: videoId → item, or none for a video that is gone, or
  // { gone: true } for one that only the search still knows.
  let youtube;
  let asked; // the ids of every question to it
  let searches; // how many searches there were
  const realFetch = globalThis.fetch;

  before(() => {
    dir = makeWorkDir();
    process.chdir(dir); // db.js and the worker open ./cuevote.db
    db = require('../db');
    dbAsync = require('../db-async');
    raw = new Database('cuevote.db');
    Room = require('../Room');
    db.upsertUser(OWNER);
  });

  beforeEach(() => {
    youtube = {};
    asked = [];
    searches = 0;
    raw.exec('DELETE FROM room_history; DELETE FROM search_cache; DELETE FROM videos; DELETE FROM related_videos_cache');
    globalThis.fetch = async (url) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname.endsWith('/search')) {
        searches += 1;
        const items = Object.keys(youtube).map((id) => ({ id: { videoId: id }, snippet: { title: `Found ${id}`, channelTitle: 'Artist', liveBroadcastContent: 'none', thumbnails: {} } }));
        return { ok: true, status: 200, json: async () => ({ items }) };
      }
      const ids = searchParams.get('id').split(',');
      asked.push(ids);
      if (youtube.down) return { ok: false, status: 500, text: async () => 'down' };
      const items = ids.filter((id) => youtube[id] && !youtube[id].gone).map((id) => ({
        id, ...youtube[id],
        snippet: { title: `Title ${id}`, channelTitle: 'Artist', categoryId: '10', liveBroadcastContent: 'none', thumbnails: {}, ...youtube[id].snippet },
      }));
      return { ok: true, status: 200, json: async () => ({ items }) };
    };
  });

  afterEach(() => {
    for (const room of rooms) room.destroy();
    rooms = [];
  });

  after(() => {
    globalThis.fetch = realFetch;
    dbAsync.shutdown();
    raw.close();
    process.chdir(cwd);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // A room as index.js loads it when somebody joins, with what was saved of it.
  function load({ saved = null, library = [], ...state } = {}) {
    const id = `rules-${++count}`;
    db.createRoom({ id, name: id, description: 'test', owner_id: OWNER.id, color: 'from-gray-700 to-black', is_public: 1, password: null });
    for (const n of library) db.addToRoomHistory(id, track(n));
    if (saved) db.saveRoomState(id, { queue: [], currentTrack: null, history: [], pendingSuggestions: [], bannedVideos: [], progress: 0, isPlaying: false, ...saved });
    const row = db.getRoom(id);
    const room = new Room(row.id, row.name, 'test-key', row);
    Object.assign(room.state, state);
    rooms.push(room);
    return room;
  }

  function socket(user) {
    const sent = [];
    return { readyState: 1, user, bufferedAmount: 0, send(data) { sent.push(JSON.parse(data)); }, sent };
  }

  const lookedAt = (n) => db.upsertVideo({ id: videoId(n), title: `Song ${n}`, artist: 'Artist', thumbnail: '', duration: 200, category_id: '10', language: null });
  const checked = (n) => raw.prepare('SELECT checked FROM videos WHERE id = ?').pluck().get(videoId(n));
  const ids = (list) => list.map((entry) => entry.videoId);

  it('is turned away when somebody suggests it, and is not stored', async () => {
    const room = load({ autoRefill: false });
    const texts = {};
    for (const [n, reason] of REASONS.entries()) {
      youtube[videoId(n)] = REFUSED[reason];
      const ws = socket(GUEST);
      await room.handleSuggestSong(ws, { query: `https://youtu.be/${videoId(n)}` });
      assert.deepEqual(ws.sent.map((m) => m.type), ['error']);
      texts[reason] = ws.sent[0];
      assert.equal(db.getVideo(videoId(n))?.title ?? null, null);
    }
    assert.deepEqual(room.state.queue, []);
    assert.match(texts.not_embeddable.message, /Not Embeddable/);
    assert.match(texts.age_restricted.message, /Age-restricted/);
    assert.equal(texts.made_for_kids.code, 'MADE_FOR_KIDS');
    assert.match(texts.live.message, /Livestreams/);
  });

  it('is turned away as well when the videos table has it from a time when nobody looked', async () => {
    const room = load({ autoRefill: false, duplicateCooldown: 0 });
    for (const n of [1, 2]) dbAsync.addToRoomHistory(room.id, track(n)); // as the worker stores a song that was played
    await waitFor(() => checked(2) !== undefined, { what: 'the worker' });
    assert.deepEqual([1, 2].map(checked), [0, 0]);
    youtube = { [videoId(1)]: REFUSED.age_restricted, [videoId(2)]: PLAYS };

    for (const n of [1, 2]) await room.handleSuggestSong(socket(GUEST), { query: `https://youtu.be/${videoId(n)}` });
    assert.deepEqual(asked, [[videoId(1)], [videoId(2)]]);
    assert.deepEqual(ids(room.state.queue), [videoId(2)]);
    assert.deepEqual([1, 2].map(checked), [0, 1]);

    const other = load({ autoRefill: false });
    await other.handleSuggestSong(socket(GUEST), { query: `https://youtu.be/${videoId(2)}` });
    assert.equal(asked.length, 2, 'once looked at, the table is enough');
    assert.deepEqual(ids(other.state.queue), [videoId(2)]);
  });

  it('is found by the name of an earlier search, too, without a new search', async () => {
    lookedAt(1);
    db.cacheSearchTerm('a song', videoId(1));
    raw.exec('UPDATE videos SET checked = 0');
    youtube = { [videoId(1)]: REFUSED.made_for_kids };
    const ws = socket(GUEST);
    await load({ autoRefill: false }).handleSuggestSong(ws, { query: 'a song' });
    assert.deepEqual(asked, [[videoId(1)]]);
    assert.equal(ws.sent[0].code, 'MADE_FOR_KIDS');
  });

  it('is told apart from one that is gone, and YouTube not answering from both', async () => {
    const room = load();
    youtube = { [videoId(0)]: PLAYS, [videoId(1)]: REFUSED.not_embeddable, [videoId(2)]: REFUSED.age_restricted, [videoId(3)]: REFUSED.made_for_kids };
    const all = [0, 1, 2, 3, 4].map(videoId);
    const refused = new Set();
    const found = await room.checkVideoAvailability(all, refused);
    assert.deepEqual([...found.keys()], [videoId(0)]);
    assert.deepEqual([...refused], [1, 2, 3].map(videoId));
    assert.deepEqual([0, 1, 2, 3, 4].map(checked), [1, undefined, undefined, undefined, undefined]);

    youtube = { down: true };
    const unknown = new Set();
    assert.deepEqual([...await room.checkVideoAvailability(all, unknown)], all.map((id) => [id, null]));
    assert.equal(unknown.size, 0);
  });

  it('is not offered as similar to another one, where the page plays it as a preview', async () => {
    lookedAt(9);
    const room = load();
    youtube = { [videoId(1)]: PLAYS, [videoId(2)]: REFUSED.age_restricted, [videoId(3)]: REFUSED.made_for_kids, [videoId(4)]: PLAYS };
    const offered = async () => {
      const ws = socket({ ...OWNER });
      await room.handleFetchSuggestions(ws, { videoId: videoId(9) });
      assert.deepEqual(ws.sent.map((m) => m.type), ['SUGGESTION_RESULT']);
      return ids(ws.sent[0].payload.suggestions);
    };
    assert.deepEqual(await offered(), [1, 4].map(videoId));
    assert.deepEqual(await offered(), [1, 4].map(videoId), 'nor from the cache');
    assert.deepEqual(asked, [[1, 2, 3, 4], [2, 3]].map((list) => list.map(videoId)), 'what plays is asked about once');
    youtube = { down: true };
    assert.deepEqual(await offered(), [1, 4].map(videoId), 'only what was looked at');
  });

  describe('and was saved before anybody looked', () => {
    // Song 1 plays, 2 may not play here, 3 is gone.
    beforeEach(() => { youtube = { [videoId(1)]: PLAYS, [videoId(2)]: REFUSED.made_for_kids }; });

    it('leaves the queue, the review list and the library with the next join', async () => {
      lookedAt(7);
      const list = [1, 2, 3].map(track);
      const room = load({ library: [1, 2, 3], saved: { currentTrack: track(7), queue: [track(7), ...list], pendingSuggestions: list, bannedVideos: list, isPlaying: true } });
      const ws = socket(GUEST);
      room.clients.add(ws);
      await room.rehydrateVisibleMetadata();
      assert.deepEqual(asked, [[1, 2, 3].map(videoId)]);
      assert.deepEqual(ids(room.state.queue), [7, 1].map(videoId));
      assert.deepEqual(ids(room.state.pendingSuggestions), [videoId(1)]);
      assert.deepEqual(ids(room.state.history), [videoId(1)]);
      assert.deepEqual(ids(db.getRoomHistory(room.id)), [videoId(1)]);
      assert.deepEqual(ids(room.state.bannedVideos), [1, 2, 3].map(videoId), 'a ban stays');
      assert.equal(room.state.currentTrack.videoId, videoId(7));
      assert.equal(room.state.queue[1].title, 'Song 1', 'a title that is there stays');

      await room.rehydrateVisibleMetadata();
      assert.equal(asked.length, 1, 'asked once');
    });

    it('gives way to the next one where it plays, and does not come to the library', async (t) => {
      const played = t.mock.method(dbAsync, 'addToRoomHistory', () => {});
      const room = load({ saved: { currentTrack: track(2), queue: [track(2), track(1)], isPlaying: true, progress: 30 } });
      const ws = socket(GUEST);
      room.clients.add(ws);
      await room.rehydrateVisibleMetadata();
      room.flushBroadcast();
      assert.equal(room.state.currentTrack.videoId, videoId(1));
      assert.deepEqual(ids(room.state.queue), [videoId(1)]);
      assert.deepEqual([room.state.isPlaying, room.state.progress], [true, 0]);
      assert.equal(played.mock.callCount(), 0);
      const notices = ws.sent.filter((m) => m.type === 'VIDEO_STATUS').map((m) => m.payload);
      assert.deepEqual(notices, [{ videoId: videoId(2), status: 'unavailable', title: 'Song 2' }], 'nobody is told why');
    });

    it('gives way in a paused room as well, which stays paused', async () => {
      const room = load({ saved: { currentTrack: track(2), queue: [track(2), track(1)], isPlaying: false, progress: 30 } });
      await room.rehydrateVisibleMetadata();
      assert.equal(room.state.currentTrack.videoId, videoId(1));
      assert.deepEqual([ids(room.state.queue), room.state.isPlaying, room.state.progress], [[videoId(1)], false, 0]);
      room.updateState({ isPlaying: true });
      assert.equal(room.currentPosition(), 0, 'and starts at its beginning');
    });

    it('leaves nothing behind when it was the only one', async () => {
      for (const isPlaying of [true, false]) {
        const room = load({ saved: { currentTrack: track(2), queue: [track(2)], isPlaying, autoRefill: false } });
        room.state.autoRefill = false;
        await room.rehydrateVisibleMetadata();
        assert.deepEqual([room.state.currentTrack, room.state.queue, room.state.isPlaying], [null, [], false]);
      }
    });

    it('stays while YouTube does not answer, and the next join asks again', async () => {
      const room = load({ saved: { currentTrack: track(1), queue: [track(1), track(2)], isPlaying: true } });
      youtube.down = true;
      await room.rehydrateVisibleMetadata();
      assert.deepEqual(ids(room.state.queue), [1, 2].map(videoId));
      delete youtube.down;
      await room.rehydrateVisibleMetadata();
      assert.deepEqual(ids(room.state.queue), [videoId(1)]);
      assert.equal(asked.length, 2);
    });

    it('is asked about when the Auto-DJ took it while nobody was there', async () => {
      const room = load({ library: [2] });
      await room.populateQueueFromHistory();
      assert.deepEqual([asked, ids(room.state.queue)], [[], [videoId(2)]]);
      room.state.autoRefill = false;
      await room.rehydrateVisibleMetadata();
      assert.deepEqual([room.state.queue, room.state.history], [[], []]);
    });

    it('needs no question when another room asked meanwhile', async () => {
      const room = load({ saved: { currentTrack: track(1), queue: [track(1)], isPlaying: true } });
      lookedAt(1);
      await room.rehydrateVisibleMetadata();
      await room.rehydrateVisibleMetadata();
      assert.deepEqual(asked, []);
      assert.equal(room.unchecked.size, 0);
    });
  });

  describe('is known by a note in the videos table', () => {
    it('that a play does not make or take away', async () => {
      const room = load();
      lookedAt(1);
      for (const store of [db, dbAsync]) {
        for (const n of [1, 2]) store.addToRoomHistory(room.id, track(n));
        await waitFor(() => checked(2) !== undefined, { what: 'the song to be stored' });
        assert.deepEqual([1, 2].map(checked), [1, 0]);
        raw.exec('DELETE FROM room_history; DELETE FROM videos WHERE checked = 0');
      }
    });

    it('that goes with the title after 28 days, whichever clean-up takes it', async () => {
      const title = raw.prepare('SELECT title FROM videos').pluck();
      for (const store of [db, dbAsync]) {
        lookedAt(1);
        raw.prepare('UPDATE videos SET fetched_at = unixepoch() - ?').run(29 * 24 * 60 * 60);
        store.runDailyCleanup();
        await waitFor(() => title.get() === null, { what: 'the clean-up' });
        assert.equal(checked(1), 0);
      }
    });

    it('that no client gets', async () => {
      lookedAt(1);
      const room = load({ library: [1] });
      const ws = socket(GUEST);
      room.addClient(ws);
      room.flushBroadcast();
      assert.equal(room.state.history.length, 1);
      assert.equal(JSON.stringify(ws.sent).includes('"checked"'), false);
      assert.equal(JSON.stringify(room.state).includes('"checked"'), false);
    });
  });
});
