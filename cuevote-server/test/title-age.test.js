// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// A title from YouTube or Apple is kept for 28 days from when they gave it:
// `fetched_at`, in unix seconds, as in the videos table. A track carries that
// date through the review list, the queue, the library and a ban, and nothing
// that stores the track makes its title younger than it is.

const { describe, it, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Database = require('better-sqlite3');
const { makeWorkDir, startServer, connect, request, waitFor } = require('./helpers/server');

const OWNER = { id: 'owner-sub', email: 'owner@example.test', name: 'Room Owner', picture: '' };
const GUEST = { id: 'guest:0a1b2c3d', name: 'Guest AB12', guestTag: 'AB12', isGuest: true };

const DAY_S = 24 * 60 * 60;
const NOW_S = Math.floor(Date.now() / 1000);
const daysAgo = (days) => NOW_S - Math.round(days * DAY_S);
const isNow = (seconds) => Math.abs(Date.now() / 1000 - seconds) < 60;

const videoId = (n) => `vid${String(n).padStart(8, '0')}`;
const byLink = (n) => ({ query: `https://youtu.be/${videoId(n)}` });

// What YouTube told of a video, and what is left of it after 28 days.
const told = (n) => ({ title: `Song ${n}`, artist: `Artist ${n}`, thumbnail: `https://i.ytimg.com/${n}.jpg`, duration: 200, language: 'nl' });
const NOTHING = { title: null, artist: null, thumbnail: null, duration: null, language: null };

// A track with a title from `days` ago, wherever it is: on the review list, in
// the queue or in the library.
const song = (n, days) => ({
  id: `s-${n}`, videoId: videoId(n), ...told(n), score: 0, voters: {}, suggestedBy: GUEST.id, suggestedByUsername: GUEST.name,
  fetched_at: daysAgo(days), suggestedAt: Date.now(), playedAt: Date.now(),
});
// The same as it was saved before tracks carried the date.
const undated = ({ fetched_at, ...track }) => track;

const LISTS = ['queue', 'history', 'pendingSuggestions', 'bannedVideos'];
// A state with these tracks in every place.
const everywhere = (tracks) => ({ currentTrack: tracks[0], ...Object.fromEntries(LISTS.map((list) => [list, tracks])) });

// A socket, and what it has been sent.
function socket(user) {
  const sent = [];
  return { readyState: 1, user, bufferedAmount: 0, send(data) { sent.push(JSON.parse(data)); }, sent };
}

describe('a title', () => {
  const cwd = process.cwd();
  let dir;
  let db;
  let dbAsync;
  let raw; // a second connection: db.js exposes no SQL
  let Room;
  let rooms = [];
  let count = 0;

  before(() => {
    dir = makeWorkDir();
    process.chdir(dir); // db.js and the worker open ./cuevote.db
    db = require('../db');
    dbAsync = require('../db-async');
    raw = new Database('cuevote.db');
    Room = require('../Room');
    db.upsertUser(OWNER);
  });

  afterEach(() => {
    for (const room of rooms) room.destroy();
    rooms = [];
  });

  after(() => {
    dbAsync.shutdown();
    raw.close();
    process.chdir(cwd);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function newRoomId(metadata = {}) {
    const id = `title-${++count}`;
    db.createRoom({ id, name: id, description: 'test', owner_id: OWNER.id, color: 'from-gray-700 to-black', is_public: 1, password: null, ...metadata });
    return id;
  }

  // Loads a room as index.js does when somebody joins it.
  function load(id, { apiKey = null, ...state } = {}) {
    const row = db.getRoom(id);
    const room = new Room(row.id, row.name, apiKey, row);
    Object.assign(room.state, state);
    rooms.push(room);
    return room;
  }

  const putVideo = (n, days, fields = {}) => raw.prepare(`
    INSERT OR REPLACE INTO videos (id, title, artist, thumbnail, duration, language, category_id, fetched_at, checked)
    VALUES (@id, @title, @artist, @thumbnail, @duration, @language, @category_id, @fetched_at, 1)
  `).run({ id: videoId(n), ...told(n), category_id: '24', fetched_at: daysAgo(days), ...fields });
  const video = (n) => raw.prepare('SELECT title, category_id, fetched_at FROM videos WHERE id = ?').get(videoId(n));

  // The state of a sleeping room, saved `days` ago.
  const putState = (id, state, days) => raw.prepare(`
    INSERT INTO room_state (room_id, state_json, saved_at) VALUES (?, ?, ?)
  `).run(id, JSON.stringify(state), daysAgo(days));
  const savedState = (id) => JSON.parse(raw.prepare('SELECT state_json FROM room_state WHERE room_id = ?').pluck().get(id));

  describe('has a date that the track carries', () => {
    it('from the videos table, through the review list, the queue and the library or to a ban', async (t) => {
      const played = t.mock.method(dbAsync, 'addToRoomHistory', () => {});
      const room = load(newRoomId(), { suggestionMode: 'manual', autoRefill: false });
      for (const n of [1, 2]) {
        putVideo(n, 27);
        await room.handleSuggestSong(socket(GUEST), byLink(n));
      }
      const [first, second] = room.state.pendingSuggestions;
      room.handleApproveSuggestion({ trackId: first.id });
      room.handleBanSuggestion({ trackId: second.id });
      const { queue, currentTrack, bannedVideos } = room.state;
      room.handleNextTrack();
      const stations = [first, second, queue[0], currentTrack, bannedVideos[0], room.state.history[0], played.mock.calls[0].arguments[1]];
      assert.deepEqual(stations.map((track) => track.fetched_at), stations.map(() => daysAgo(27)));
    });

    it('from the library of a room that loads, also when the Auto-DJ picks it', async () => {
      const id = newRoomId();
      putVideo(1, 27);
      raw.prepare('INSERT INTO room_history (room_id, video_id, played_at) VALUES (?, ?, unixepoch())').run(id, videoId(1));
      const room = load(id);
      await room.populateQueueFromHistory(); // with nobody there it asks nobody
      assert.deepEqual([...room.state.history, ...room.state.queue].map((track) => track.fetched_at), [daysAgo(27), daysAgo(27)]);
    });

    it('from now, where YouTube was asked', async (t) => {
      t.mock.method(globalThis, 'fetch', async (url) => {
        const items = new URL(url).searchParams.get('id').split(',').map((id) => ({
          id, status: { embeddable: true }, contentDetails: { duration: 'PT3M' },
          snippet: { title: `Video ${id}`, channelTitle: 'Artist', categoryId: '10', liveBroadcastContent: 'none', thumbnails: {} },
        }));
        return { ok: true, status: 200, json: async () => ({ items }) };
      });
      const suggested = load(newRoomId(), { apiKey: 'test-key', duplicateCooldown: 0 });
      putVideo(5, 28.1);
      putVideo(6, 1, NOTHING);
      for (const n of [3, 5, 6]) await suggested.handleSuggestSong(socket(GUEST), byLink(n));
      assert.deepEqual(
        suggested.state.queue.map((track) => [track.title, isNow(track.fetched_at)]),
        [3, 5, 6].map((n) => [`Video ${videoId(n)}`, true]),
        'suggestions of a video the table does not know, or no longer',
      );

      const nameless = [{ ...song(4, 40), ...NOTHING }];
      const refilled = load(newRoomId(), { apiKey: 'test-key', ...everywhere(nameless) });
      await refilled.rehydrateVisibleMetadata();
      for (const place of ['currentTrack', ...LISTS]) {
        const [track] = [refilled.state[place]].flat();
        assert.deepEqual([track.title, isNow(track.fetched_at)], [`Video ${videoId(4)}`, true], place);
      }
    });

    it('from now, where Apple was', async (t) => {
      const video = (n) => ({ videoId: `am:video:${n}`, title: `Song ${n}`, artist: 'Artist', thumbnail: '', duration: 200 });
      Room.setAppleCatalog({
        lookup: async (storefront, keys) => new Map(keys.map((key) => [key, { ...video(1), videoId: key }])),
        songForVideo: async () => ({ ...video(1), videoId: 'am:song:1' }),
      });
      t.after(() => Room.setAppleCatalog(null));
      const id = newRoomId({ provider: 'apple' });
      db.updateRoomAppleStorefront(id, 'nl');

      const room = load(id);
      await room.handleSuggestSong(socket(GUEST), { query: 'https://music.apple.com/nl/music-video/song-1/1' });
      assert.ok(isNow(room.state.currentTrack.fetched_at), 'a suggestion');
      const checked = await room.checkVideoAvailability(['am:video:2']);
      assert.ok(isNow(checked.get('am:video:2').fetched_at), 'a check');

      const current = { ...song(1, 27), videoId: 'am:video:1' };
      Object.assign(room.state, { currentTrack: current, queue: [current] });
      await room.playAppleVideoAsSong({ videoId: current.videoId });
      for (const track of [room.state.currentTrack, room.state.queue[0]]) {
        assert.deepEqual([track.videoId, isNow(track.fetched_at)], ['am:song:1', true]);
      }
    });

    it('and that stays on the server', () => {
      const state = everywhere([song(1, 5)]);
      const room = load(newRoomId(), state);
      for (const user of [OWNER, GUEST, null]) {
        const ws = socket(user);
        room.addClient(ws);
        room.updateState({ ...state });
        room.flushBroadcast();
        assert.deepEqual(ws.sent.map((m) => m.type), ['state', 'state_delta']);
        assert.equal(JSON.stringify(ws.sent).includes('fetched_at'), false);
      }
    });
  });

  describe('goes after 28 days from a saved state', () => {
    const [old, recent] = [song(1, 28.1), song(2, 27.9)];
    const cleaned = everywhere([{ ...old, ...NOTHING }, recent]);

    it('of a sleeping room, wherever the track is and however recently it was saved', () => {
      const id = newRoomId();
      putState(id, everywhere([old, recent]), 0);
      db.runDailyCleanup();
      assert.deepEqual(savedState(id), cleaned);
    });

    it('counted from the save, or from the ban, for a track from before it carried the date', () => {
      const ban = (n, days) => ({ ...undated(song(n, 0)), bannedAt: daysAgo(days) * 1000 });
      const [longAgo, lately] = [newRoomId(), newRoomId()];
      putState(longAgo, { queue: [undated(old)], bannedVideos: [ban(3, 28.2)] }, 28.1);
      putState(lately, { queue: [undated(old)], bannedVideos: [ban(3, 28.2), ban(4, 27.9)] }, 27.9);
      db.runDailyCleanup();
      const titles = (id) => ['queue', 'bannedVideos'].map((list) => savedState(id)[list].map((track) => track.title));
      assert.deepEqual(titles(longAgo), [[null], [null]]);
      assert.deepEqual(titles(lately), [['Song 1'], [null, 'Song 4']]);
    });

    it('of a room in use, which keeps showing it; the save and the clean-up do not undo each other', () => {
      const before = everywhere([old, recent]);
      const room = load(newRoomId(), structuredClone(before));
      room.saveState();
      const { currentTrack, queue, pendingSuggestions, bannedVideos } = savedState(room.id);
      const { history, ...saved } = cleaned; // the library is a table of its own
      assert.deepEqual({ currentTrack, queue, pendingSuggestions, bannedVideos }, saved);
      for (const place of Object.keys(saved)) assert.deepEqual(room.state[place], before[place], place);
      assert.equal(history.length, 2);

      const inTable = savedState(room.id);
      db.runDailyCleanup();
      assert.deepEqual(savedState(room.id), inTable);
      assert.equal(db.saveRoomState(room.id, room.state), false, 'nothing to write');
    });

    it('not later because the room was loaded and saved again', () => {
      const id = newRoomId();
      const track = undated(song(1, 0));
      const ban = { ...track, bannedAt: daysAgo(10) * 1000 };
      putState(id, { currentTrack: track, queue: [track], pendingSuggestions: [track, song(2, 5)], bannedVideos: [ban] }, 20);
      const room = load(id);
      room.state.progress = 7; // something to save
      room.saveState();
      const { currentTrack, queue, pendingSuggestions, bannedVideos } = savedState(id);
      assert.deepEqual(
        [currentTrack, ...queue, ...pendingSuggestions, ...bannedVideos].map((entry) => entry.fetched_at),
        [20, 20, 20, 5, 10].map(daysAgo),
      );
    });
  });

  // db.js and the worker behind db-async.js each store a played song.
  for (const [where, play] of [
    ['db.js', (id, track) => db.addToRoomHistory(id, track)],
    ['the worker', async (id, track) => {
      const stored = raw.prepare('SELECT COUNT(*) FROM room_history WHERE room_id = ? AND video_id = ?').pluck();
      dbAsync.addToRoomHistory(id, track);
      await waitFor(() => stored.get(id, track.videoId) === 1, { what: 'the worker' });
    }],
  ]) {
    describe(`gets no younger by being played, stored by ${where}`, () => {
      it('and the category the table knows stays', async () => {
        putVideo(1, 27);
        await play(newRoomId(), song(1, 27));
        assert.deepEqual(video(1), { title: 'Song 1', category_id: '24', fetched_at: daysAgo(27) });
      });

      it('nor does it come back after the clean-up', async () => {
        putVideo(1, 28.1, { ...NOTHING, category_id: null });
        await play(newRoomId(), song(1, 28.1)); // still in the memory of a room in use
        assert.deepEqual(video(1), { title: null, category_id: null, fetched_at: daysAgo(28.1) });
      });

      it('or takes the place of a newer one, but the newer one replaces it', async () => {
        const newer = { ...song(1, 3), title: 'Song 1 (Remastered)' };
        putVideo(1, 20);
        await play(newRoomId(), newer);
        assert.deepEqual([video(1).title, video(1).fetched_at], [newer.title, daysAgo(3)]);
        await play(newRoomId(), song(1, 20));
        assert.deepEqual([video(1).title, video(1).fetched_at], [newer.title, daysAgo(3)]);
      });

      it('where the table has none yet, either', async () => {
        const [dated, without] = where === 'db.js' ? [11, 12] : [13, 14];
        await play(newRoomId(), song(dated, 27));
        await play(newRoomId(), undated(song(without, 0)));
        assert.deepEqual([video(dated), video(without)], [
          { title: `Song ${dated}`, category_id: '10', fetched_at: daysAgo(27) },
          { title: `Song ${without}`, category_id: '10', fetched_at: 0 }, // gone with the next clean-up
        ]);
        db.runDailyCleanup();
        assert.deepEqual([video(dated).title, video(without).title], [`Song ${dated}`, null]);
      });
    });
  }

  describe('goes after 28 days from the lobby', () => {
    const { language, duration, ...shown } = told(1);
    const preview = (id) => JSON.parse(db.getRoom(id).lobby_preview);
    // A room with a title from `days` ago in the lobby (null: from before the
    // preview had a date), last in use `idle` days ago.
    function inLobby(days, idle = 0) {
      const id = newRoomId();
      db.updateLobbyPreview(id, days === null ? shown : { ...shown, fetched_at: daysAgo(days) });
      raw.prepare('UPDATE rooms SET last_active_at = ? WHERE id = ?').run(daysAgo(idle), id);
      return id;
    }

    it('which knows the date, also of the same title given anew', () => {
      const room = load(newRoomId());
      for (const days of [27, 3]) {
        room.updateState({ currentTrack: song(1, days) });
        assert.deepEqual(preview(room.id), { ...shown, fetched_at: daysAgo(days) });
      }
    });

    it('by the clean-up in db.js', () => {
      const [recent, before, old, idle] = [inLobby(27.9, 40), inLobby(null, 27.9), inLobby(28.1), inLobby(null, 28.1)];
      db.runDailyCleanup();
      assert.deepEqual([recent, before, old, idle].map((id) => preview(id)?.title), ['Song 1', 'Song 1', undefined, undefined]);
    });

    it('by that of the server, which does not show it until then', { timeout: 90_000 }, async () => {
      const [recent, before, old, idle] = [inLobby(27.9, 40), inLobby(null, 27.9), inLobby(28.1), inLobby(null, 28.1)];
      const server = await startServer({ cwd: dir }); // runs the clean-up in the worker
      let ws;
      try {
        await waitFor(() => [old, idle].every((id) => preview(id) === null), { what: 'the clean-up' });
        assert.deepEqual([recent, before].map((id) => preview(id)?.title), ['Song 1', 'Song 1']);

        const [since, sinceIdle] = [inLobby(28.1), inLobby(null, 28.1)];
        ws = await connect(server.port, { ip: '198.51.100.1' });
        const { payload } = await request(ws, { type: 'LIST_ROOMS', payload: { limit: 100 } }, (m) => m.type === 'ROOM_LIST');
        const cards = [recent, before, since, sinceIdle].map((id) => payload.find((room) => room.id === id).currentTrack);
        assert.deepEqual(cards, [shown, shown, null, null]);
      } finally {
        ws?.terminate();
        await server.stop();
      }
    });
  });
});
