// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Once a day YouTube is asked again about the stored videos (youtube-renewal.js):
// nothing it told stays longer than it allows, and what is gone or may not
// play here any more leaves the libraries and the channels, on the second day
// that YouTube says so. An answer that does not come never deletes anything.

require('./helpers/no-network');
const { describe, it, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Database = require('better-sqlite3');
const { createYouTubeQuota } = require('../youtube-quota');
const { makeWorkDir, startServer, waitFor } = require('./helpers/server');

const DAY_S = 24 * 60 * 60;
const OWNER = { id: 'owner-sub', email: 'owner@example.test', name: 'Room Owner', picture: '' };
const MEDIUM = 'https://i.ytimg.com/vi/x/mqdefault.jpg';
const HIGH = 'https://i.ytimg.com/vi/x/hqdefault.jpg';
const SMALL = 'https://i.ytimg.com/vi/x/default.jpg';

const PLAYS = {
  status: { embeddable: true, madeForKids: false, privacyStatus: 'public', uploadStatus: 'processed' },
  contentDetails: { duration: 'PT3M', contentRating: {} },
};
const MAY_NOT_PLAY = {
  'not embeddable': { ...PLAYS, status: { ...PLAYS.status, embeddable: false } },
  'made for kids': { ...PLAYS, status: { ...PLAYS.status, madeForKids: true } },
  'with an age limit': { ...PLAYS, contentDetails: { duration: 'PT3M', contentRating: { ytRating: 'ytAgeRestricted' } } },
  live: { ...PLAYS, snippet: { liveBroadcastContent: 'live' } },
  private: { ...PLAYS, status: { ...PLAYS.status, privacyStatus: 'private' } },
  'with an upload that failed': { ...PLAYS, status: { ...PLAYS.status, uploadStatus: 'failed' } },
};

const videoId = (n) => `vid${String(n).padStart(8, '0')}`;
const videoIds = (...ns) => ns.map(videoId);
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const unixNow = () => Math.floor(Date.now() / 1000);
const idsOf = (tracks) => tracks.map((track) => track.videoId);

describe('the daily renewal of the stored videos', () => {
  const cwd = process.cwd();
  let dir;
  let db;
  let dbAsync;
  let raw; // a second connection: db.js exposes no SQL
  let Room;
  let createYouTubeRenewal;
  let rooms = [];
  let count = 0;

  let youtube; // what YouTube has: videoId → item. Any other video is gone.
  let asked; // the ids of every question to it
  let answerWith; // (ids, number of the question) → its answer, or undefined for the usual one
  const realFetch = globalThis.fetch;

  before(() => {
    dir = makeWorkDir();
    process.chdir(dir); // db.js and the worker open ./cuevote.db
    db = require('../db');
    dbAsync = require('../db-async');
    Room = require('../Room');
    ({ createYouTubeRenewal } = require('../youtube-renewal'));
    raw = new Database('cuevote.db');
    db.upsertUser(OWNER);
  });

  beforeEach(() => {
    youtube = {};
    asked = [];
    answerWith = () => undefined;
    raw.exec('DELETE FROM rooms; DELETE FROM search_cache; DELETE FROM videos; DELETE FROM reports');
    globalThis.fetch = async (url, { headers, signal }) => {
      const { origin, pathname, searchParams } = new URL(url);
      assert.equal(origin + pathname, 'https://www.googleapis.com/youtube/v3/videos');
      assert.deepEqual([searchParams.get('part'), searchParams.get('key')], ['snippet,status,contentDetails', 'test-key']);
      assert.ok(headers.Referer && signal);
      const ids = searchParams.get('id').split(',');
      asked.push(ids);
      return answerWith(ids, asked.length) ?? answer(ids);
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

  const response = (status, body) => ({ ok: status === 200, status, json: async () => body });
  const answer = (ids) => response(200, {
    items: ids.filter((id) => youtube[id]).map((id) => ({
      id, ...youtube[id],
      snippet: {
        title: `New ${id}`, channelTitle: 'New Artist', categoryId: '10', defaultAudioLanguage: 'nl', liveBroadcastContent: 'none',
        thumbnails: { medium: { url: MEDIUM }, high: { url: HIGH } }, ...youtube[id].snippet,
      },
    })),
  });
  const faulty = () => response(200, { items: [] });
  const down = () => response(503, { error: { message: 'down' } });
  const plays = (...ns) => { for (const n of ns) youtube[videoId(n)] = PLAYS; };

  // A row of the videos table, as it was `days` ago.
  const store = (n, { days = 12.5, checked = 1, thumbnail = MEDIUM } = {}) => raw.prepare(`
    INSERT OR REPLACE INTO videos (id, title, artist, thumbnail, duration, category_id, fetched_at, checked) VALUES (?, 'Old', 'Artist', ?, 200, '10', ?, ?)
  `).run(typeof n === 'number' ? videoId(n) : n, thumbnail, Math.round(unixNow() - days * DAY_S), checked);
  const row = (n) => db.getVideo(videoId(n));
  // YouTube did not have these a day ago either, or said that they may not play
  // here: what it says now is for good.
  const missedYesterday = (...ns) => { for (const n of ns) raw.prepare(`
    INSERT INTO videos (id, checked, unavailable_since) VALUES (@id, 0, @at) ON CONFLICT(id) DO UPDATE SET checked = 0, unavailable_since = @at
  `).run({ id: videoId(n), at: unixNow() - DAY_S }); };
  const stored = () => raw.prepare('SELECT id FROM videos ORDER BY id').pluck().all();

  const track = (n, more) => ({
    id: `s-${n}`, videoId: videoId(n), title: `Old ${n}`, artist: 'Artist', thumbnail: HIGH, duration: 200, score: 0, voters: {},
    fetched_at: Math.round(unixNow() - 12.5 * DAY_S), suggestedAt: Date.now(), playedAt: Date.now(), ...more,
  });
  // A channel that sleeps, with these songs in its library and this state.
  function sleeping({ library = [], id = `renewal-${++count}`, ...state } = {}) {
    db.createRoom({ id, name: id, description: 'test', owner_id: OWNER.id, color: 'from-gray-700 to-black', is_public: 1, password: null });
    for (const n of library) {
      if (!row(n)) store(n);
      raw.prepare('INSERT INTO room_history (room_id, video_id, played_at) VALUES (?, ?, unixepoch())').run(id, videoId(n));
    }
    if (Object.keys(state).length > 0) db.saveRoomState(id, state, state.knownVideos);
    return id;
  }
  const savedState = (id) => JSON.parse(raw.prepare('SELECT state_json FROM room_state WHERE room_id = ?').pluck().get(id));
  const library = (id) => raw.prepare('SELECT video_id FROM room_history WHERE room_id = ? ORDER BY video_id').pluck().all(id);
  // The same channel, in memory.
  function load(id, { watched = true } = {}) {
    const info = db.getRoom(id);
    const room = new Room(info.id, info.name, 'test-key', info);
    rooms.push(room);
    if (watched) room.clients.add(socket());
    return room;
  }
  function socket() {
    const sent = [];
    return { readyState: 1, user: { ...OWNER }, bufferedAmount: 0, send(data) { sent.push(JSON.parse(data)); }, sent };
  }

  const renewal = ({ apiKey = 'test-key', quota = createYouTubeQuota(), loaded = rooms } = {}) => (
    createYouTubeRenewal({ apiKey, quota, rooms: new Map(loaded.map((room) => [room.id, room])), pauseMs: 0 })
  );
  const run = (options) => renewal(options).run();

  describe('asks', () => {
    it('about what is older than 12 days, unknown, unchecked or has a 4:3 picture, the oldest first', async () => {
      store(1, { days: 12.1 });
      store(2, { days: 11.9 });
      store(3, { days: 0, checked: 0 });
      store(4, { days: 2, thumbnail: HIGH });
      store(5, { days: 3, thumbnail: SMALL });
      store(7, { days: 1 });
      for (const n of [2, 3]) db.cacheSearchTerm(`song ${n}`, videoId(n));
      sleeping({ library: [1] });
      sleeping({ currentTrack: track(4), queue: [track(4), track(5)], pendingSuggestions: [track(6)], knownVideos: videoIds(7) });
      plays(1, 2, 3, 4, 5, 6, 7);
      const result = await run();
      assert.deepEqual(asked, [videoIds(6, 1, 5, 4, 3, 7, 2)], 'and about the two it confirmed last, to check the answer');
      assert.deepEqual(result, { due: 5, questions: 1, renewed: 5, refused: 0, gone: 0, waiting: 0, unused: 0 });
      await run();
      assert.equal(asked.length, 1, 'all are young now');
    });

    it('about 47 videos at a time and three that YouTube confirmed last, one question after the other', async () => {
      const songs = range(1, 120);
      sleeping({ library: songs });
      plays(...songs);
      let open = 0;
      answerWith = async (ids) => {
        assert.equal(++open, 1);
        await new Promise((resolve) => setImmediate(resolve));
        open -= 1;
        return answer(ids);
      };
      const quota = createYouTubeQuota();
      await run({ quota });
      assert.deepEqual(asked.map((ids) => ids.length), [50, 50, 29]);
      assert.deepEqual(new Set(asked.flatMap((ids) => ids.slice(0, -3))).size, 120);
      assert.equal(quota.usedToday().units, 3);
    });

    it('never about songs of Apple Music, which stay', async () => {
      store('am:song:1440899467', { checked: 0 });
      store(1);
      sleeping({ queue: [{ ...track(1), videoId: 'am:video:1258705880' }], library: [1] });
      raw.prepare('INSERT INTO room_history (room_id, video_id) SELECT id, ? FROM rooms').run('am:song:1440899467');
      plays(1);
      await run();
      assert.deepEqual(asked, [videoIds(1)]);
      assert.deepEqual(stored(), ['am:song:1440899467', videoId(1)]);
    });

    it('nothing without a key, and deletes nothing then', async () => {
      store(1, { days: 30 });
      assert.equal(await run({ apiKey: '' }), null);
      assert.deepEqual([asked, stored()], [[], videoIds(1)]);
    });

    it('once at a time', async () => {
      sleeping({ library: [1] });
      plays(1);
      const job = renewal();
      const [first, second] = await Promise.all([job.run(), job.run()]);
      assert.deepEqual([first.renewed, second, asked.length], [1, null, 1]);
      store(1);
      assert.equal((await job.run()).renewed, 1, 'and again the next time');
    });

    it('with four fifths of the units of a day, and goes on where it stopped the day after', async () => {
      const songs = range(1, 150);
      sleeping();
      for (const n of songs) {
        store(n, { days: 200 - n }); // the first is the oldest
        db.cacheSearchTerm(`song ${n}`, videoId(n));
      }
      plays(...songs);
      let now = Date.parse('2026-11-20T12:00:00Z');
      const quota = createYouTubeQuota({ dailyUnits: 10, now: () => now });
      for (let i = 0; i < 6; i++) quota.startLookup(); // by people
      const first = await run({ quota });
      assert.deepEqual([first.due, first.renewed, quota.usedToday().units], [150, 94, 8]);
      assert.equal((await run({ quota })).questions, 0);
      now += DAY_S * 1000;
      const second = await run({ quota });
      assert.deepEqual([second.due, second.renewed], [56, 56]);
      assert.deepEqual(asked.slice(2).flatMap((ids) => ids.slice(0, -3)), videoIds(...range(95, 150)));
    });
  });

  describe('a video that may play', () => {
    it('gets its new title and a picture in the shape of the video, and is as young as on its first day', async () => {
      const id = sleeping({ library: [1] });
      missedYesterday(1);
      plays(1);
      await run();
      const { fetched_at, ...video } = row(1);
      assert.ok(unixNow() - fetched_at < 10);
      assert.deepEqual(video, {
        id: videoId(1), title: `New ${videoId(1)}`, artist: 'New Artist', thumbnail: MEDIUM, duration: 180, category_id: '10', language: 'nl', checked: 1,
        unavailable_since: null,
      });
      assert.deepEqual(library(id), videoIds(1));
    });

    it('stays when the operator has blocked it, without a title, for when it is allowed again', async () => {
      const id = sleeping({ library: [1], queue: [track(1)], currentTrack: track(1) });
      db.blockVideo(videoId(1), 'illegal');
      plays(1);
      try {
        const { renewed } = await run();
        assert.deepEqual([renewed, library(id), idsOf(savedState(id).queue)], [1, videoIds(1), videoIds(1)]);
        const { title, artist, thumbnail, fetched_at } = row(1);
        assert.deepEqual([title, artist, thumbnail, unixNow() - fetched_at < 10], [null, null, null, true]);
        await run();
        assert.equal(asked.length, 1, 'it is not asked about again the next day');
      } finally {
        db.unblockVideo(videoId(1));
      }
    });
  });

  describe('a video that may not play here any more', () => {
    for (const [why, item] of Object.entries(MAY_NOT_PLAY)) {
      it(`leaves the libraries and the saved channels: ${why}`, async () => {
        db.cacheSearchTerm('a song', videoId(1));
        const id = sleeping({ library: [1, 2], currentTrack: track(3), queue: [3, 1, 2].map((n) => track(n)), pendingSuggestions: [track(1)], knownVideos: videoIds(1, 2), bannedVideos: [track(1)] });
        store(1);
        missedYesterday(1);
        youtube[videoId(1)] = item;
        plays(2, 3);
        assert.equal((await run()).refused, 1);
        const state = savedState(id);
        assert.deepEqual([library(id), idsOf(state.queue), state.pendingSuggestions, state.knownVideos], [videoIds(2), videoIds(3, 2), [], videoIds(2)]);
        assert.deepEqual(idsOf(state.bannedVideos), videoIds(1), 'a ban stays');
        assert.equal(row(1).checked, 0, 'and whoever suggests it next asks YouTube');
        assert.equal(db.getSearchTermVideo('a song'), videoId(1), 'the same words cost no other search');
      });
    }
  });

  describe('a video that is missing from the answer', () => {
    it('is gone when it is missing from a second one as well, and leaves everything that plays', async () => {
      db.createRoom({ id: 'private', name: 'private', description: 'test', owner_id: OWNER.id, color: 'red', is_public: 0, password: null });
      const programme = { room_id: 'private', id: 'p1', title: 'Block', starts_at: Date.now() + DAY_S * 1000, items_json: JSON.stringify([{ videoId: videoId(1), start: 0, end: null }]), lengths_json: null, ended_at: null, region: 'nl' };
      db.saveRoomProgramme(programme);
      raw.prepare("INSERT INTO reports (kind, reason, target_key, video_id, video_title, reporter) VALUES ('track', 'sexual', 'x', ?, 'Song', 'somebody')").run(videoId(1));
      db.blockVideo(videoId(1), 'illegal');
      db.cacheSearchTerm('a song', videoId(1));
      const ids = [sleeping({ library: [1, 2] }), sleeping({ library: [1], currentTrack: track(2), queue: [2, 1].map((n) => track(n)), pendingSuggestions: [1, 2].map((n) => track(n)), knownVideos: videoIds(1, 2), bannedVideos: [track(1)] })];
      missedYesterday(1);
      plays(2);
      try {
        const result = await run();
        assert.deepEqual([result.questions, result.gone, result.renewed], [2, 1, 1]);
        assert.deepEqual(asked.slice(1), [videoIds(1, 2)], 'together with one that YouTube has just told about');
        assert.deepEqual(stored(), videoIds(2));
        assert.deepEqual(ids.map(library), [videoIds(2), []]);
        assert.equal(db.getSearchTermVideo('a song'), null);
        const state = savedState(ids[1]);
        assert.deepEqual([idsOf(state.queue), idsOf(state.pendingSuggestions), state.knownVideos], [videoIds(2), videoIds(2), videoIds(2)]);
        // What nobody can play here, or has a check of its own.
        assert.deepEqual(idsOf(state.bannedVideos), videoIds(1));
        assert.deepEqual(db.listBlockedVideos().map((video) => video.id), videoIds(1));
        assert.equal(raw.prepare('SELECT video_id FROM reports').pluck().get(), videoId(1));
        assert.equal(db.getRoomProgramme('private').items_json, programme.items_json);
      } finally {
        db.unblockVideo(videoId(1));
      }
    });

    it('stays when the second one has it', async () => {
      const id = sleeping({ library: [1, 2] });
      plays(2);
      answerWith = (ids, n) => { if (n === 2) plays(1); };
      const result = await run();
      assert.deepEqual([result.questions, result.gone, result.renewed], [2, 0, 2]);
      assert.deepEqual([library(id), row(1).title], [videoIds(1, 2), `New ${videoId(1)}`]);
    });

    it('stays when the second one does not come, until the next day', async () => {
      const id = sleeping({ library: [1, 2] });
      plays(2);
      missedYesterday(1);
      answerWith = (ids, n) => (n === 2 ? down() : undefined);
      assert.equal((await run()).gone, 0);
      assert.deepEqual(library(id), videoIds(1, 2));
      assert.equal((await run()).gone, 1);
      assert.deepEqual(library(id), videoIds(2));
    });

    it('is gone with many others, however many they are', async () => {
      const id = sleeping({ library: range(1, 120) });
      missedYesterday(...range(1, 119));
      store(121, { days: 1 });
      plays(120, 121);
      const result = await run();
      assert.deepEqual([result.questions, result.gone], [6, 119]);
      assert.ok(asked.every((ids) => ids.length <= 50 && ids.includes(videoId(121))));
      assert.deepEqual(library(id), videoIds(120));
    });

    it('stays when the second answer does not have the one YouTube has just told about either', async () => {
      const id = sleeping({ library: range(1, 10) });
      missedYesterday(...range(1, 9));
      plays(10);
      answerWith = (ids, n) => (n === 2 ? faulty() : undefined);
      const result = await run();
      assert.deepEqual([result.gone, result.waiting, library(id).length], [0, 0, 10]);
    });
  });

  describe('a video that is gone or may not play here leaves on the second day', () => {
    const hoursLater = (hours) => raw.prepare('UPDATE videos SET unavailable_since = unavailable_since - ?').run(hours * 60 * 60);
    const since = (...ns) => ns.map((n) => row(n)?.unavailable_since);
    // Channels ask for the same in other words (beforeEach).
    const answerChannels = () => {
      globalThis.fetch = async (url) => {
        asked.push(new URL(url).searchParams.get('id').split(','));
        return answer(asked.at(-1));
      };
    };

    it('and until then it stays everywhere, and is asked about with each run', async () => {
      const id = sleeping({ library: [1, 2, 3], currentTrack: track(3), queue: [3, 1, 2, 4].map((n) => track(n)), knownVideos: videoIds(1) });
      const loaded = load(sleeping({ library: [1, 2, 3], currentTrack: track(3), queue: [3, 1, 2].map((n) => track(n)), isPlaying: true }));
      const before = [id, loaded.id].map((channel) => [library(channel), idsOf(savedState(channel).queue)]);
      const now = () => [id, loaded.id].map((channel) => [library(channel), idsOf(savedState(channel).queue)]);
      plays(3);
      youtube[videoId(2)] = MAY_NOT_PLAY['made for kids'];
      // 4 is in a saved queue alone, without a row in the videos table.
      const first = await run();
      assert.deepEqual([first.gone, first.refused, first.waiting], [0, 0, 3]);
      const noted = since(1, 2, 4);
      assert.ok(noted.every((at) => unixNow() - at < 10));
      assert.deepEqual([db.uncheckedVideos(videoIds(1, 2, 3, 4)), row(2).title], [videoIds(1, 2, 4), 'Old'], 'nobody plays them without asking');
      loaded.saveState();
      assert.deepEqual([now(), idsOf(loaded.state.queue), idsOf(loaded.state.history).sort()], [before, videoIds(3, 1, 2), videoIds(1, 2, 3)]);

      // The server starts anew, and 19 hours go by.
      for (const hours of [0, 19]) {
        hoursLater(hours);
        const again = await run();
        assert.deepEqual([again.due, again.waiting, again.gone + again.refused], [3, 3, 0]);
      }
      assert.deepEqual([since(1, 2, 4), now()], [noted.map((at) => at - 19 * 60 * 60), before], 'since the first day');

      hoursLater(1);
      const last = await run();
      assert.deepEqual([last.gone, last.refused, last.waiting], [2, 1, 0]);
      loaded.saveState();
      assert.deepEqual(now(), [id, loaded.id].map(() => [videoIds(3), videoIds(3)]));
      assert.deepEqual([idsOf(loaded.state.queue), idsOf(loaded.state.history)], [videoIds(3), videoIds(3)]);
    });

    it('also when it was gone on the one and may not play here on the other', async () => {
      const id = sleeping({ library: [1, 2, 3] });
      plays(3);
      youtube[videoId(2)] = MAY_NOT_PLAY.private;
      await run();
      hoursLater(24);
      youtube[videoId(1)] = MAY_NOT_PLAY.private;
      delete youtube[videoId(2)];
      const result = await run();
      assert.deepEqual([result.gone, result.refused, library(id)], [1, 1, videoIds(3)]);
    });

    it('but not if YouTube had it in between, whoever asked', async () => {
      answerChannels();
      const id = sleeping({ library: [1, 2] });
      plays(2);
      assert.equal((await run()).waiting, 1);
      hoursLater(24);
      plays(1);
      const room = load(sleeping({ currentTrack: track(1), queue: [track(1)] }));
      await room.rehydrateVisibleMetadata();
      assert.deepEqual([row(1).checked, ...since(1)], [1, null]);
      delete youtube[videoId(1)];
      raw.prepare('UPDATE videos SET fetched_at = ? WHERE id = ?').run(unixNow() - 12.5 * DAY_S, videoId(1));
      const result = await run();
      assert.deepEqual([result.waiting, result.gone, library(id)], [1, 0, videoIds(1, 2)], 'it counts from today');
    });

    it('a channel asks once more before it goes on with one that nobody was watching', async () => {
      answerChannels();
      for (const [watched, isPlaying] of [[true, false], [false, true]]) {
        store(1);
        store(2);
        const room = load(sleeping({ currentTrack: track(1), queue: [1, 2].map((n) => track(n)), isPlaying, progress: 30 }), { watched });
        const [viewer] = room.clients;
        plays(2);
        assert.equal((await run({ loaded: [room] })).waiting, 1);
        assert.deepEqual([room.state.currentTrack.videoId, idsOf(room.state.queue)], [videoId(1), videoIds(1, 2)]);
        room.flushBroadcast();
        assert.deepEqual([room.waitsForCheck(), viewer?.sent.at(-1).payload.currentTrack], [true, watched ? null : undefined]);

        plays(1);
        asked = [];
        const ws = socket();
        room.addClient(ws);
        await waitFor(() => !room.waitsForCheck(), { what: 'the answer' });
        assert.deepEqual(asked.map(([first]) => first), videoIds(1));
        assert.deepEqual([room.state.currentTrack.videoId, room.state.isPlaying, room.currentPosition()], [videoId(1), isPlaying, 30]);
        delete youtube[videoId(1)];
      }
    });

    it('and one that somebody is watching plays on', async () => {
      store(1);
      const room = load(sleeping({ currentTrack: track(1), queue: [track(1)], isPlaying: true }));
      assert.equal((await run()).waiting, 1);
      assert.equal(room.waitsForCheck(), false);
    });
  });

  describe('without an answer nothing changes', () => {
    const answers = {
      'an error': down,
      'no list of videos': () => response(200, {}),
      'nothing that can be read': () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('not JSON'); } }),
      'a time limit': () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); },
      'an empty list about more than three videos': faulty,
    };
    for (const [what, reply] of Object.entries(answers)) {
      it(what, async () => {
        const id = sleeping({ library: range(1, 4), currentTrack: track(1), queue: [track(1)] });
        answerWith = reply;
        const before = [stored(), library(id), savedState(id), row(1)];
        const result = await run();
        assert.deepEqual([result.renewed, result.refused, result.gone, result.waiting], [0, 0, 0, 0]);
        assert.deepEqual([stored(), library(id), savedState(id), row(1)], before);
      });
    }

    // Three that are not due. YouTube has them.
    const confirmed = () => { for (const n of [91, 92, 93]) store(n, { days: n - 90 }); plays(91, 92, 93); };

    it('about what a list lacks that has none of the videos YouTube confirmed last. What it has counts', async () => {
      const id = sleeping({ library: [1, 2, 3] });
      confirmed();
      plays(1);
      answerWith = (ids) => answer(ids.slice(0, 3)); // the end is missing
      const result = await run();
      assert.deepEqual([result.questions, result.renewed, result.waiting], [1, 1, 0]);
      assert.deepEqual([asked, library(id)], [[videoIds(1, 2, 3, 91, 92, 93)], videoIds(1, 2, 3)]);
      // One of them is enough, and then the rest is gone.
      answerWith = (ids) => answer(ids.filter((video) => video !== videoId(1) && video !== videoId(91)));
      assert.equal((await run()).waiting, 2);
    });

    it('about the last of many, when there is none to compare with and the list is empty each time', async () => {
      for (const n of range(1, 48)) store(n, { checked: 0 });
      const id = sleeping({ library: range(1, 48) });
      answerWith = faulty;
      const result = await run();
      assert.deepEqual([asked.map((ids) => ids.length), result.waiting, library(id).length], [[47, 1], 0, 48]);
    });

    it('and after three questions in a row the day is over', async () => {
      sleeping({ library: range(1, 300) });
      plays(...range(1, 300));
      answerWith = (ids, n) => (n === 2 ? undefined : down());
      const result = await run();
      assert.deepEqual([result.questions, result.renewed], [5, 47]);
    });

    it('once YouTube says that its quota is used up, at once', async () => {
      const id = sleeping({ library: range(1, 300) });
      answerWith = () => response(403, { error: { errors: [{ reason: 'quotaExceeded' }] } });
      const quota = createYouTubeQuota();
      assert.equal((await run({ quota })).questions, 1);
      assert.equal(library(id).length, 300);
      assert.throws(() => quota.startLookup(), { quotaIsOut: true }, 'nor does a channel ask until the reset');
      assert.equal((await run({ quota })).questions, 0);
    });

    it('about what the answer says too little of', async () => {
      const id = sleeping({ library: [1, 2] });
      answerWith = (ids) => response(200, { items: ids.map((video) => ({ id: video })) });
      const result = await run();
      assert.deepEqual([result.questions, result.renewed, result.gone, library(id)], [1, 0, 0, videoIds(1, 2)]);
    });
  });

  it('deletes the old rows that nothing names any more, without asking', async () => {
    for (const n of [1, 2, 3, 4, 5]) store(n, { days: 13.1 });
    store(6, { days: 12.9 });
    db.cacheSearchTerm('a song', videoId(2));
    sleeping({ library: [3] });
    sleeping({ queue: [track(4)], currentTrack: track(4), bannedVideos: [track(5)] });
    plays(1, 2, 3, 4, 5, 6);
    const result = await run();
    assert.equal(result.unused, 2);
    assert.deepEqual(stored(), videoIds(2, 3, 4, 6));
    assert.deepEqual(asked.map((ids) => ids.sort()), [videoIds(2, 3, 4, 6)], 'the last one only to check the answer');
  });

  describe('a channel that sleeps', () => {
    it('goes on with the next song, from its beginning, when the current one leaves, and the lobby forgets that', async () => {
      const id = sleeping({ currentTrack: track(1), queue: [1, 2].map((n) => track(n)), progress: 90, isPlaying: true });
      db.updateLobbyPreview(id, { title: 'Old 1', artist: 'Artist', thumbnail: HIGH, fetched_at: unixNow() });
      const savedAt = () => raw.prepare('SELECT saved_at FROM room_state WHERE room_id = ?').pluck().get(id);
      raw.prepare('UPDATE room_state SET saved_at = saved_at - 1000').run();
      const before = savedAt();
      missedYesterday(1);
      plays(2);
      await run();
      const state = savedState(id);
      assert.deepEqual([state.currentTrack.videoId, idsOf(state.queue), state.progress, state.isPlaying], [videoId(2), videoIds(2), 0, true]);
      assert.equal(db.getRoom(id).lobby_preview, null);
      assert.equal(savedAt(), before, 'nothing in it is younger for that');
      const room = load(id);
      assert.deepEqual([room.state.currentTrack.videoId, room.currentPosition()], [videoId(2), 0]);
    });

    it('has nothing left when that was all, and stays paused if it was', async () => {
      for (const isPlaying of [true, false]) {
        const id = sleeping({ currentTrack: track(1), queue: [track(1)], progress: 90, isPlaying });
        missedYesterday(1);
        await run();
        const state = savedState(id);
        assert.deepEqual([state.currentTrack, state.queue, state.progress, state.isPlaying, state.nextTrackWaits], [null, [], 0, false, !isPlaying]);
        const room = load(id);
        store(2, { days: 0 });
        plays(2);
        await room.handleSuggestSong(socket(), { query: `https://youtu.be/${videoId(2)}` });
        assert.deepEqual([room.state.currentTrack.videoId, room.state.isPlaying], [videoId(2), isPlaying]);
      }
    });

    it('keeps an entry of its programme, and the lobby preview when something else leaves', async () => {
      const entry = track(1, { programmeId: 'p1', id: 'p1-0' });
      const id = sleeping({ currentTrack: entry, queue: [1, 2].map((n) => track(n)), isPlaying: true });
      db.updateLobbyPreview(id, { title: 'Something', fetched_at: unixNow() });
      missedYesterday(1);
      plays(2);
      await run();
      const state = savedState(id);
      assert.deepEqual([state.currentTrack.id, idsOf(state.queue)], ['p1-0', videoIds(2)]);
      assert.ok(db.getRoom(id).lobby_preview);
    });

    it('does not keep the others from theirs when its state cannot be read', async () => {
      const id = sleeping({ library: [1] });
      raw.prepare("INSERT INTO room_state (room_id, state_json) VALUES (?, '{')").run(id);
      const other = sleeping({ queue: [3, 1].map((n) => track(n)), currentTrack: track(3) });
      missedYesterday(1);
      plays(3);
      assert.equal((await run()).gone, 1);
      assert.deepEqual(idsOf(savedState(other).queue), videoIds(3));
    });
  });

  describe('a channel in memory', () => {
    it('hears it once: new titles everywhere, and what is gone or may not play leaves', async () => {
      store(1);
      const id = sleeping({
        library: [5, 6, 7], currentTrack: track(1), queue: [1, 2, 3, 4].map((n) => track(n)), isPlaying: true,
        pendingSuggestions: [8, 3].map((n) => track(n)), bannedVideos: [2, 4].map((n) => track(n)), knownVideos: videoIds(2, 3, 4),
      });
      const room = load(id);
      const [viewer] = room.clients;
      room.state.currentTrack = { ...room.state.currentTrack, duration: 213.4 }; // as its player says
      const { startedAt } = room.state.currentTrack;
      const { suggestedAt } = room.state.queue[1];
      missedYesterday(3, 4, 6, 7);
      plays(1, 2, 5, 8);
      youtube[videoId(4)] = youtube[videoId(7)] = MAY_NOT_PLAY['made for kids'];
      await run();

      const { currentTrack, queue, pendingSuggestions, history, bannedVideos } = room.state;
      assert.deepEqual([queue, pendingSuggestions, history, bannedVideos].map(idsOf), [videoIds(1, 2), videoIds(8), videoIds(5), videoIds(2, 4)]);
      assert.deepEqual([...room.knownVideos], videoIds(2));
      for (const song of [currentTrack, ...queue, ...pendingSuggestions, ...history, bannedVideos[0]]) {
        assert.deepEqual([song.title, song.artist, song.thumbnail], [`New ${song.videoId}`, 'New Artist', MEDIUM]);
        assert.ok(unixNow() - song.fetched_at < 10);
      }
      assert.equal(bannedVideos[1].title, 'Old 4');
      assert.deepEqual([currentTrack.startedAt, currentTrack.duration, queue[1].duration], [startedAt, 213.4, 180]);
      assert.deepEqual([queue[1].id, queue[1].score, queue[1].suggestedAt], ['s-2', 0, suggestedAt]);
      assert.deepEqual(library(id), videoIds(5));

      assert.deepEqual(viewer.sent.map((message) => [message.type, Object.keys(message.payload).sort()]),
        [['state_delta', ['bannedVideos', 'currentTrack', 'history', 'pendingSuggestions', 'queue']]]);
      room.saveState();
      assert.deepEqual(idsOf(savedState(id).queue), videoIds(1, 2), 'and saves itself as it is now');
      assert.deepEqual(JSON.parse(db.getRoom(id).lobby_preview).title, `New ${videoId(1)}`);
    });

    it('plays on what somebody is watching, and leaves the rest to the player', async () => {
      store(1);
      const room = load(sleeping({ currentTrack: track(1), queue: [1, 2, 1].map((n, i) => track(n, { id: `s-${i}` })), isPlaying: true }));
      const [viewer] = room.clients;
      missedYesterday(1);
      plays(2);
      await run();
      assert.deepEqual([room.state.currentTrack.videoId, idsOf(room.state.queue), room.state.isPlaying], [videoId(1), videoIds(1, 2), true]);
      await room.handlePlaybackError(viewer, { videoId: videoId(1), errorCode: 100 });
      assert.deepEqual([room.state.currentTrack.videoId, idsOf(room.state.queue), room.state.isPlaying], [videoId(2), videoIds(2), true]);
    });

    it('moves on from what nobody is watching: it is paused, it waits for YouTube, or nobody is there', async () => {
      for (const [watched, isPlaying, checked] of [[true, false, 1], [true, true, 0], [false, true, 1]]) {
        store(1, { checked });
        const room = load(sleeping({ currentTrack: track(1), queue: [1, 2].map((n) => track(n)), isPlaying, progress: 30 }), { watched });
        missedYesterday(1);
        plays(2);
        await run({ loaded: [room] });
        assert.deepEqual([room.state.currentTrack.videoId, idsOf(room.state.queue), room.state.isPlaying, room.state.progress], [videoId(2), videoIds(2), isPlaying, 0]);
      }
    });

    it('keeps the entry of a programme as it is, while the song that waits behind it leaves', async () => {
      for (const n of [1, 2]) { // one that is gone, and one with a new title
        store(1);
        store(2);
        sleeping({ library: [1, 2] });
        const room = load(sleeping());
        const entry = track(n, { programmeId: 'p1', id: 'p1-0' });
        room.state = { ...room.state, currentTrack: entry, queue: [1, 2].map((i) => track(i)), isPlaying: true };
        missedYesterday(1);
        plays(2);
        await run({ loaded: [room] });
        assert.equal(room.state.currentTrack, entry);
        assert.deepEqual([idsOf(room.state.queue), room.state.queue[0].title], [videoIds(2), `New ${videoId(2)}`]);
      }
    });

    it('is left alone once it is destroyed: what it has saved counts', async () => {
      const id = sleeping({ currentTrack: track(2), queue: [2, 1].map((n) => track(n)) });
      const room = load(id);
      room.destroy();
      missedYesterday(1);
      plays(2);
      await run();
      assert.deepEqual([idsOf(savedState(id).queue), idsOf(room.state.queue)], [videoIds(2), videoIds(2, 1)]);
    });

    it('does not keep the others from hearing it when it fails', async () => {
      const [broken, other] = [load(sleeping({ library: [1] })), load(sleeping({ library: [1] }))];
      broken.takeRenewal = () => { throw new Error('broken'); };
      missedYesterday(1);
      plays(2);
      await run();
      assert.deepEqual(other.state.history, []);
    });
  });

  it('runs a while after the server has started', { timeout: 60_000 }, async () => {
    const id = sleeping({ library: [1] });
    store(2, { days: 20 });
    const env = { YOUTUBE_API_KEY: 'test-key' };
    const server = await startServer({ cwd: dir, env, preload: [require.resolve('./helpers/fast-renewal')] });
    try {
      await waitFor(() => server.logLines().some((line) => line.event === 'youtube_renewal'), { what: 'the renewal' });
      assert.deepEqual(server.youtubeCalls(), { search: 0, videos: 1 });
      assert.deepEqual([row(1).title, row(2), library(id)], [`Video ${videoId(1)}`, undefined, videoIds(1)]);
    } finally {
      await server.stop();
    }
  });
});
