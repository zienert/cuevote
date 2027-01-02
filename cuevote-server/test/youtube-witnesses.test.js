// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// What YouTube leaves out of an answer is deleted for good, so each question
// about stored videos also names three that it confirmed last: an answer that
// has none of them is a faulty one (youtube-witnesses.js). Here in a channel;
// the daily renewal does the same (youtube-renewal.test.js).

require('./helpers/no-network');
const { describe, it, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Database = require('better-sqlite3');
const { isSound } = require('../youtube-witnesses');
const { makeWorkDir } = require('./helpers/server');

const OWNER = { id: 'owner-sub', email: 'owner@example.test', name: 'Room Owner', picture: '' };
const DAY_S = 24 * 60 * 60;
const unixNow = () => Math.floor(Date.now() / 1000);

const videoId = (n) => `vid${String(n).padStart(8, '0')}`;
const videoIds = (...ns) => ns.map(videoId);
const numbers = (list) => list.map((each) => Number((each.videoId ?? each.video_id ?? each).slice(3)));
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const track = (n, more) => ({
  id: `s-${n}`, videoId: videoId(n), title: `Song ${n}`, artist: 'Artist', thumbnail: '', duration: 200, score: 0, voters: {},
  suggestedBy: OWNER.id, fetched_at: unixNow(), playedAt: Date.now(), suggestedAt: Date.now(), ...more,
});

describe('a question about stored videos', () => {
  const cwd = process.cwd();
  let dir;
  let db;
  let dbAsync;
  let raw; // a second connection: db.js exposes no SQL
  let Room;
  let rooms = [];
  let count = 0;

  let youtube; // the numbers of the videos YouTube has. Any other is gone.
  let leftOut; // those its answer does not have all the same
  let asked; // the numbers in every question to it

  before(() => {
    dir = makeWorkDir();
    process.chdir(dir); // db.js opens ./cuevote.db
    db = require('../db');
    dbAsync = require('../db-async');
    Room = require('../Room');
    raw = new Database('cuevote.db');
    db.upsertUser(OWNER);
  });

  beforeEach((t) => {
    [youtube, leftOut, asked] = [[], [], []];
    raw.exec('DELETE FROM rooms; DELETE FROM videos');
    t.mock.method(globalThis, 'fetch', async (url) => {
      const ids = new URL(url).searchParams.get('id').split(',');
      asked.push(numbers(ids));
      const items = numbers(ids).filter((n) => youtube.includes(n) && !leftOut.includes(n)).map((n) => ({
        id: videoId(n), status: { embeddable: true }, contentDetails: { duration: 'PT3M' },
        snippet: { title: `New ${n}`, channelTitle: 'Artist', categoryId: '10', liveBroadcastContent: 'none', thumbnails: { medium: { url: 'https://i.ytimg.com/vi/x/mqdefault.jpg' } } },
      }));
      return { ok: true, status: 200, json: async () => ({ items }) };
    });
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

  // A row of the videos table: YouTube confirmed it `days` ago, or never.
  const store = (n, { days = 0, checked = 1 } = {}) => raw.prepare(`
    INSERT OR REPLACE INTO videos (id, title, artist, thumbnail, duration, category_id, fetched_at, checked) VALUES (?, 'Old', 'Artist', '', 200, '10', ?, ?)
  `).run(typeof n === 'number' ? videoId(n) : n, unixNow() - days * DAY_S, checked);

  // A channel that somebody joins, with songs nobody asked YouTube about yet:
  // these in its queue, the first as the current one, and these in its library.
  function load({ queue = [], library = [], ...more } = {}) {
    const id = `witnesses-${++count}`;
    db.createRoom({ id, name: id, description: 'test', owner_id: OWNER.id, color: 'red', is_public: 1, password: null });
    for (const n of library) {
      store(n, { checked: 0 });
      raw.prepare('INSERT INTO room_history (room_id, video_id, played_at) VALUES (?, ?, unixepoch())').run(id, videoId(n));
    }
    const songs = queue.map((n) => track(n, more));
    db.saveRoomState(id, { queue: songs, currentTrack: songs[0] || null, pendingSuggestions: [], progress: 0, isPlaying: true });
    const room = new Room(id, id, 'test-key', db.getRoom(id));
    room.state.autoRefill = false;
    room.clients.add({ readyState: 1, user: { ...OWNER }, bufferedAmount: 0, send() {} });
    rooms.push(room);
    return room;
  }
  const library = (room) => numbers(raw.prepare('SELECT video_id FROM room_history WHERE room_id = ? ORDER BY video_id').all(room.id));
  // A minute later it asks again about what it got no answer for.
  const later = (room) => { for (const [id, at] of room.askAgainAt) room.askAgainAt.set(id, at - 60_000); };

  it('names the three that YouTube confirmed last', async () => {
    for (const [n, days] of [[91, 4], [92, 2], [93, 3], [94, 1], [95, 5]]) store(n, { days });
    store(1, { days: 0.5 }); // is asked about itself
    store(96, { checked: 0 });
    store('am:song:1440899467');
    const room = load({ queue: [1] });
    await room.checkVideoAvailability(videoIds(1, 2));
    assert.deepEqual(asked, [[1, 2, 94, 92, 93]]);
  });

  it('is about 50 videos at most with them', async () => {
    store(91);
    store(92);
    store(93);
    youtube = range(1, 99);
    const room = load({ queue: range(1, 60) });
    await room.checkVideoAvailability(videoIds(...range(1, 60)));
    assert.deepEqual(asked.map((ids) => ids.length), [50, 13 + 3]);
    assert.deepEqual(asked.flatMap((ids) => ids.filter((n) => n <= 60)).slice(0, 47), range(1, 47));
  });

  it('is answered when one of them comes back: what is missing is gone, however much it is', async () => {
    for (const n of [91, 92, 93]) store(n);
    youtube = [93];
    const room = load({ queue: range(1, 6), library: range(7, 11) });
    await room.rehydrateVisibleMetadata();
    assert.deepEqual([asked.length, room.state.currentTrack, room.state.queue, room.state.history, library(room)], [1, null, [], [], []]);
  });

  it('is not answered when none of them does: what the answer has counts, and the rest stays', async () => {
    for (const n of [91, 92, 93]) store(n);
    youtube = [1, 2, 7, 91, 92, 93];
    leftOut = [2, 91, 92, 93];
    const room = load({ queue: [1, 2, 3], library: [7, 8], title: null });
    await room.rehydrateVisibleMetadata();
    assert.deepEqual(room.state.queue.map((song) => song.title), ['New 1', null, null]);
    assert.deepEqual(library(room), [7, 8]);
    assert.deepEqual(numbers(db.uncheckedVideos(videoIds(1, 2, 3, 7, 8))), [2, 3, 8]);

    // A minute later YouTube gives a sound answer about them.
    leftOut = [];
    later(room);
    await room.rehydrateVisibleMetadata();
    assert.deepEqual(asked[1].slice(0, 3), [2, 3, 8]);
    assert.deepEqual([room.state.queue.map((song) => song.title), library(room)], [['New 1', 'New 2'], [7]]);
  });

  it('takes nothing from a library or a short queue when the answer is empty', async () => {
    for (const n of [91, 92, 93]) store(n);
    const room = load({ queue: [1, 2, 3], library: [4, 5, 6] });
    await room.rehydrateVisibleMetadata();
    later(room);
    await room.populateQueueFromHistory();
    assert.equal(asked.length, 2);
    assert.deepEqual([numbers(room.state.queue).slice(0, 3), library(room)], [[1, 2, 3], [4, 5, 6]]);
    youtube = [91, 92, 93];
    await room.populateQueueFromHistory();
    assert.deepEqual([numbers(room.state.history), library(room)], [[], []]);
  });

  it('has none as long as YouTube has confirmed no video: nothing at all about more than three counts as no answer', async () => {
    const many = videoIds(...range(1, 48));
    const answer = await load().checkVideoAvailability(many);
    assert.deepEqual(asked.map((ids) => ids.length), [47, 1]);
    assert.deepEqual([...answer], many.map((id) => [id, null]), 'not even the last one is gone, which is asked about alone');

    const room = load({ queue: [1, 2, 3] });
    await room.rehydrateVisibleMetadata();
    assert.deepEqual(room.state.queue, []);
  });

  it('says nothing about a video that comes back without what was asked about it', async (t) => {
    store(91);
    t.mock.method(globalThis, 'fetch', async () => ({ ok: true, status: 200, json: async () => ({ items: [91, 1].map((n) => ({ id: videoId(n) })) }) }));
    const room = load({ queue: [1, 2] });
    const answer = await room.checkVideoAvailability(videoIds(1, 2));
    assert.deepEqual([...answer], [[videoId(1), null]], 'the other one is gone');
  });
});

describe('isSound', () => {
  const answer = (...ids) => new Map(ids.map((id) => [id, { id }]));

  it('goes by the witnesses alone, if there are any', () => {
    assert.equal(isSound(answer('a'), ['x', 'y', 'z'], 2), false);
    assert.equal(isSound(answer(), ['x'], 1), false);
    assert.equal(isSound(answer('y'), ['x', 'y', 'z'], 47), true);
  });

  it('otherwise by whether there is nothing at all about more than three videos', () => {
    assert.deepEqual([[answer(), 3], [answer(), 4], [answer('a'), 100]].map(([items, asked]) => isSound(items, [], asked)), [true, false, true]);
  });
});
