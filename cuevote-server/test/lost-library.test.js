// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// A channel without a library is deleted once nobody has used it for a week
// (deleteEmptyRooms). But not one that had songs which are gone at YouTube or
// may not play here any more: its owner has emptied nothing, and it may hold a
// queue, bans and settings.

require('./helpers/no-network');
const { describe, it, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Database = require('better-sqlite3');
const { deleteEmptyRooms } = require('../cleanup-helpers');
const { makeWorkDir } = require('./helpers/server');

const OWNER = { id: 'owner-sub', email: 'owner@example.test', name: 'Room Owner', picture: '' };
const DAY_S = 24 * 60 * 60;
const unixNow = () => Math.floor(Date.now() / 1000);

const videoId = (n) => `vid${String(n).padStart(8, '0')}`;
const track = (n, more) => ({
  id: `s-${n}`, videoId: videoId(n), title: `Song ${n}`, artist: 'Artist', thumbnail: '', duration: 200, score: 0, voters: {},
  suggestedBy: OWNER.id, fetched_at: unixNow(), playedAt: Date.now(), ...more,
});

describe('a channel without a library that nobody uses', () => {
  const cwd = process.cwd();
  let dir;
  let db;
  let dbAsync;
  let raw; // a second connection: db.js exposes no SQL
  let Room;
  let rooms = [];
  let count = 0;
  let there; // the videos YouTube has; any other is gone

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
    there = new Set();
    raw.exec('DELETE FROM rooms; DELETE FROM videos');
    t.mock.method(globalThis, 'fetch', async (url) => {
      const items = new URL(url).searchParams.get('id').split(',').filter((id) => there.has(id)).map((id) => ({
        id, status: { embeddable: true }, contentDetails: { duration: 'PT3M' },
        snippet: { title: `Song ${id}`, channelTitle: 'Artist', categoryId: '10', liveBroadcastContent: 'none', thumbnails: {} },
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

  function channel({ library = [], ...row } = {}) {
    const id = `lost-${++count}`;
    db.createRoom({ id, name: id, description: 'test', owner_id: OWNER.id, color: 'red', is_public: 1, password: null, ...row });
    for (const song of library) db.addToRoomHistory(id, typeof song === 'number' ? track(song) : song);
    return id;
  }
  function load(id, state = {}) {
    const row = db.getRoom(id);
    const room = new Room(id, id, 'test-key', row);
    Object.assign(room.state, { autoRefill: false, ...state });
    room.clients.add({ readyState: 1, user: { ...OWNER }, bufferedAmount: 0, send() {} });
    rooms.push(room);
    return room;
  }
  const library = (id) => raw.prepare('SELECT video_id FROM room_history WHERE room_id = ? ORDER BY video_id').pluck().all(id);

  // Whether it is still there after the clean-ups of both connections, which
  // find it unused for so many days.
  function outlives(id, days = 8) {
    for (const room of rooms) room.destroy();
    raw.prepare('UPDATE rooms SET created_at = @then, last_active_at = @then WHERE id = @id').run({ then: unixNow() - days * DAY_S, id });
    db.cleanupEmptyRooms(); // db.js
    deleteEmptyRooms(raw, unixNow()); // db-worker.js
    return !!db.getRoom(id);
  }

  it('goes if it never had one', async () => {
    assert.equal(outlives(channel()), false);
    // Not even when a song of its queue is gone.
    const id = channel();
    const room = load(id, { queue: [track(1, { title: null }), track(2, { title: null })] });
    there.add(videoId(1));
    await room.rehydrateVisibleMetadata();
    assert.equal(room.state.queue.length, 1);
    assert.equal(outlives(id), false);
  });

  // Every way a library loses songs that are gone or may not play here.
  const LOSSES = {
    'the daily renewal found them gone or refused': () => db.removeVideos({ gone: [videoId(1)], refused: [videoId(2)] }, new Set()),
    'the channel looked them up when somebody joined': (id) => load(id).rehydrateVisibleMetadata(),
    'the Auto-DJ looked them up': (id) => load(id).populateQueueFromHistory(),
  };
  for (const [what, lose] of Object.entries(LOSSES)) {
    it(`stays, however long, if ${what}`, async () => {
      const id = channel({ library: [1, 2] });
      await lose(id);
      assert.deepEqual(library(id), []);
      assert.ok(outlives(id));
      assert.ok(outlives(id, 1000));
    });
  }

  it('stays if the host could not play the last song of an Apple Music channel', async () => {
    const song = track(1, { videoId: 'am:song:1' });
    const id = channel({ library: [song], provider: 'apple' });
    const room = load(id, { currentTrack: song, queue: [song], isPlaying: true });
    await room.handlePlaybackError(null, { videoId: song.videoId, errorCode: 'NOT_FOUND' });
    assert.deepEqual(library(id), []);
    assert.ok(outlives(id));
  });

  it('goes if its owner has cleared it, also of what was left when others were gone', async () => {
    const [cleared, left] = [channel({ library: [3] }), channel({ library: [1, 3] })];
    db.removeVideos({ gone: [videoId(1)], refused: [] }, new Set());
    assert.deepEqual(library(left), [videoId(3)]);
    for (const id of [cleared, left]) load(id).handleRemoveFromLibrary({ videoId: videoId(3) });
    for (const id of [cleared, left]) assert.deepEqual([library(id), outlives(id)], [[], false]);
  });

  it('goes if its owner has cleared the one it got after that', () => {
    const id = channel({ library: [1] });
    db.removeVideos({ gone: [], refused: [videoId(1)] }, new Set());
    assert.ok(outlives(id));
    db.addToRoomHistory(id, track(2));
    assert.ok(outlives(id), 'it has songs again');
    db.removeFromRoomHistory(id, videoId(2));
    assert.equal(outlives(id), false);
  });
});
