// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Some videos play in no channel (video-rules.js): their owner allows no
// player on other sites, they have an age limit, they are made for kids, or
// they are a stream that runs or is still to come.
// Whatever way a video takes into a room, YouTube was asked about it first,
// or is asked when the next person joins.

require('./helpers/no-network');
const { describe, it, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Database = require('better-sqlite3');
const { blocked, isGone, refusalByYouTube, refusalOf } = require('../video-rules');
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

  it('is for the operator to say as well, whatever YouTube says', () => {
    const item = { ...PLAYS, id: videoId(1) };
    blocked.add(item.id);
    try {
      assert.deepEqual([refusalOf(item), refusalByYouTube(item)], ['blocked', null]);
    } finally {
      blocked.delete(item.id);
    }
    assert.deepEqual([refusalOf(item), refusalByYouTube({ ...item, ...REFUSED.made_for_kids })], [null, 'made_for_kids']);
  });
});

describe('a video that is gone', () => {
  it('is so in the answer of YouTube too: private, or an upload that came to nothing', () => {
    const gone = [{ privacyStatus: 'private' }, { uploadStatus: 'deleted' }, { uploadStatus: 'failed' }, { uploadStatus: 'rejected' }];
    const there = [{ privacyStatus: 'public' }, { privacyStatus: 'unlisted' }, { uploadStatus: 'processed' }, { uploadStatus: 'uploaded' }, {}, undefined];
    assert.deepEqual(gone.map((status) => isGone({ status })), gone.map(() => true));
    assert.deepEqual(there.map((status) => isGone({ status })), there.map(() => false));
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
  // What "more from this artist" shows for song n.
  async function offered(room, n) {
    const ws = socket({ ...OWNER });
    await room.handleFetchSuggestions(ws, { videoId: videoId(n) });
    assert.deepEqual(ws.sent.map((m) => m.type), ['SUGGESTION_RESULT']);
    return ids(ws.sent[0].payload.suggestions);
  }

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

  it('costs one search, however often somebody searches for the same words', async () => {
    youtube = { [videoId(1)]: REFUSED.made_for_kids };
    const room = load({ autoRefill: false });
    for (let i = 0; i < 3; i++) {
      const ws = socket(GUEST);
      await room.handleSuggestSong(ws, { query: 'a song for kids' });
      assert.equal(ws.sent[0].code, 'MADE_FOR_KIDS');
    }
    assert.deepEqual([searches, asked.length], [1, 3]);

    // Its row in the videos table has no title to search similar ones by.
    const ws = socket({ ...OWNER });
    await room.handleFetchSuggestions(ws, { videoId: videoId(1) });
    assert.deepEqual(ws.sent.map((m) => m.message), ['Unknown video.']);
    assert.equal(searches, 1);
  });

  it('does not stand in the way of another one that the same words find later', async () => {
    const room = load({ autoRefill: false });
    const search = async () => {
      const ws = socket(GUEST);
      await room.handleSuggestSong(ws, { query: 'some words' });
      return ws.sent[0].message;
    };
    youtube = { [videoId(1)]: { gone: true } };
    assert.match(await search(), /could not verify/);
    youtube = { [videoId(2)]: PLAYS };
    // Found, but YouTube does not say what it is: that costs no other search.
    const answering = globalThis.fetch;
    globalThis.fetch = async (url) => (url.includes('/search?') ? answering(url)
      : { ok: false, status: 403, json: async () => ({ error: { message: 'quota' } }) });
    assert.match(await search(), /could not verify/);
    globalThis.fetch = answering;
    assert.equal(await search(), 'Added');
    assert.deepEqual(ids(room.state.queue), [videoId(2)]);
    assert.equal(searches, 2);
  });

  it('is told apart from one that is gone, and YouTube not answering from both', async () => {
    const room = load();
    youtube = Object.fromEntries([PLAYS, ...REASONS.map((reason) => REFUSED[reason])].map((item, n) => [videoId(n), item]));
    const all = [0, 1, 2, 3, 4, 5].map(videoId);
    const refused = new Set();
    const found = await room.checkVideoAvailability(all, refused);
    assert.deepEqual([...found.keys()], [videoId(0)]);
    assert.deepEqual([...refused], [1, 2, 3, 4].map(videoId));
    assert.deepEqual([0, 1, 2, 3, 4, 5].map(checked), [1, undefined, undefined, undefined, undefined, undefined]);

    youtube = { down: true };
    const unknown = new Set();
    assert.deepEqual([...await room.checkVideoAvailability(all, unknown)], all.map((id) => [id, null]));
    assert.equal(unknown.size, 0);
  });

  it('is not offered as similar to another one, where the page plays it as a preview', async () => {
    lookedAt(9);
    const room = load({ autoRefill: false });
    youtube = { [videoId(1)]: PLAYS, [videoId(2)]: REFUSED.age_restricted, [videoId(3)]: REFUSED.live, [videoId(4)]: PLAYS, [videoId(9)]: PLAYS };
    assert.deepEqual(await offered(room, 9), [1, 4].map(videoId));
    assert.deepEqual(await offered(room, 9), [1, 4].map(videoId), 'nor from the cache');
    assert.deepEqual([searches, asked], [1, [[1, 2, 3, 4, 9].map(videoId)]], 'each is asked about once, with one that it knows (youtube-witnesses.js)');

    // Having met it there vouches for nothing.
    for (const n of [2, 3]) await room.handleSuggestSong(socket(GUEST), { query: `https://youtu.be/${videoId(n)}` });
    assert.deepEqual(room.state.queue, []);
  });

  it('stays in the stored list of similar ones while YouTube gives no answer, and is not offered', async () => {
    for (const n of [1, 9]) lookedAt(n);
    db.saveRelatedVideos(videoId(9), [1, 2, 3].map((n) => ({ videoId: videoId(n), title: `Song ${n}`, artist: 'Artist', thumbnail: '' })));
    raw.exec('UPDATE related_videos_cache SET fetched_at = fetched_at - 1000');
    const stored = () => db.getRelatedVideos(videoId(9));
    const { fetched_at } = stored();
    const room = load();
    youtube = { down: true };
    assert.deepEqual(await offered(room, 9), [videoId(1)], 'only what was looked at');
    assert.equal(stored().data.length, 3);
    youtube = { [videoId(2)]: PLAYS, [videoId(3)]: REFUSED.made_for_kids };
    assert.deepEqual(await offered(room, 9), [1, 2].map(videoId));
    assert.deepEqual([ids(stored().data), stored().fetched_at], [[1, 2].map(videoId), fetched_at], 'the list is as old as before');
  });

  it('no longer counts as looked at once YouTube says so, whichever room asked', async () => {
    for (const n of [1, 2]) lookedAt(n);
    const room = load({ library: [1, 2] });
    room.clients.add(socket(GUEST));
    youtube = { [videoId(1)]: REFUSED.age_restricted, [videoId(2)]: PLAYS };
    await room.populateQueueFromHistory();
    assert.deepEqual(ids(room.state.queue), [videoId(2)]);
    assert.deepEqual([1, 2].map(checked), [0, 1]);

    const other = load({ autoRefill: false });
    const ws = socket(GUEST);
    await other.handleSuggestSong(ws, { query: `https://youtu.be/${videoId(1)}` });
    assert.match(ws.sent[0].message, /Age-restricted/);
    assert.deepEqual(other.state.queue, []);
  });

  it('gives way at once when it fails in the player, and does not come to the library, like one that is gone', async (t) => {
    const played = t.mock.method(dbAsync, 'addToRoomHistory', () => {});
    for (const reason of ['age_restricted', 'made_for_kids', 'not_embeddable', 'gone']) {
      for (const n of [1, 2]) lookedAt(n);
      youtube = { [videoId(1)]: PLAYS, ...(reason !== 'gone' && { [videoId(2)]: REFUSED[reason] }) };
      const room = load({ saved: { currentTrack: track(2), queue: [track(2), track(1)], isPlaying: true } });
      const host = socket({ ...OWNER });
      room.clients.add(host);
      await room.handlePlaybackError(host, { videoId: videoId(2), errorCode: 150 });
      assert.deepEqual([ids(room.state.queue), room.state.history, room.state.isPlaying], [[videoId(1)], [], true]);
      const status = reason === 'not_embeddable' ? reason : 'unavailable'; // the page has no words for the first two
      assert.deepEqual(host.sent.filter((m) => m.type === 'VIDEO_STATUS').map((m) => m.payload.status), [status]);
      assert.equal(checked(2), 0, 'and whoever suggests it next asks YouTube');
    }
    assert.equal(played.mock.callCount(), 0);
  });

  describe('and was saved before anybody looked', () => {
    // Song 1 plays, 2 may not play here, 3 is gone.
    beforeEach(() => { youtube = { [videoId(1)]: PLAYS, [videoId(2)]: REFUSED.made_for_kids }; });

    it('leaves the queue, the review list and the library with the next join', async () => {
      lookedAt(20);
      // In each list one that plays, one that may not play here and one that is gone.
      const lists = { queue: [1, 2, 3], review: [4, 5, 6], library: [7, 8, 9], banned: [10, 11, 12] };
      youtube = Object.fromEntries(Object.values(lists).flatMap(([plays, refused], i) => [[videoId(plays), PLAYS], [videoId(refused), REFUSED[REASONS[i]]]]));
      youtube[videoId(20)] = PLAYS; // it shows that the answer is a sound one (youtube-witnesses.js)
      const room = load({
        library: lists.library,
        saved: {
          currentTrack: track(20), queue: [20, ...lists.queue].map(track), isPlaying: true,
          pendingSuggestions: lists.review.map(track), bannedVideos: lists.banned.map(track),
        },
      });
      room.state.history = [{ ...track(21), playedAt: Date.now() - 29 * 24 * 60 * 60 * 1000 }, ...room.state.history];
      room.unchecked.add(videoId(21));
      room.clients.add(socket(GUEST));
      await room.rehydrateVisibleMetadata();
      assert.deepEqual(asked, [[...lists.queue, ...lists.review, ...lists.library, 20].map(videoId)], 'not about what the library no longer shows');
      assert.deepEqual(ids(room.state.queue), [20, 1].map(videoId));
      assert.deepEqual(ids(room.state.pendingSuggestions), [videoId(4)]);
      assert.deepEqual(ids(room.state.history), [21, 7].map(videoId));
      assert.deepEqual(ids(db.getRoomHistory(room.id)), [videoId(7)]);
      assert.deepEqual(ids(room.state.bannedVideos), lists.banned.map(videoId), 'a ban stays');
      assert.equal(room.state.currentTrack.videoId, videoId(20));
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
        await room.handleSuggestSong(socket(GUEST), { query: `https://youtu.be/${videoId(1)}` });
        assert.deepEqual([ids(room.state.queue), room.state.isPlaying], [[videoId(1)], isPlaying], 'the next song waits for a host who paused');
      }
    });

    it('stays while YouTube does not answer, and a join a minute later asks again', async (t) => {
      t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
      const room = load({ saved: { currentTrack: track(1), queue: [track(1), track(2)], isPlaying: true } });
      youtube.down = true;
      await room.rehydrateVisibleMetadata();
      assert.deepEqual(ids(room.state.queue), [1, 2].map(videoId));
      delete youtube.down;
      t.mock.timers.tick(59 * 1000);
      await room.rehydrateVisibleMetadata();
      assert.equal(asked.length, 1, 'every reconnect is a join');
      t.mock.timers.tick(1000);
      await room.rehydrateVisibleMetadata();
      assert.deepEqual(ids(room.state.queue), [videoId(1)]);
      assert.equal(asked.length, 2);
    });

    it('is asked about once a day where it stays: among the bans', async (t) => {
      t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
      const room = load({ saved: { bannedVideos: [{ ...track(3), title: null }] } });
      const joins = async () => {
        for (let i = 0; i < 3; i++) await room.rehydrateVisibleMetadata();
        return asked.length;
      };
      assert.equal(await joins(), 1);
      t.mock.timers.tick(24 * 60 * 60 * 1000 - 1);
      assert.equal(await joins(), 1);
      t.mock.timers.tick(1);
      assert.equal(await joins(), 2);
      assert.deepEqual(ids(room.state.bannedVideos), [videoId(3)]);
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

    it('that goes with the title after 13 days, whichever clean-up takes it', async () => {
      const title = raw.prepare('SELECT title FROM videos').pluck();
      for (const store of [db, dbAsync]) {
        lookedAt(1);
        raw.prepare('UPDATE videos SET fetched_at = unixepoch() - ?').run(13.1 * 24 * 60 * 60);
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
