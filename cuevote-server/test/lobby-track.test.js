// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// What the lobby tells of a room with a password, and of an Apple Music room:
// the room, never what it is playing. The list takes a loaded room from memory
// and any other from the preview stored with it, so the track stays out of both.

require('./helpers/no-network');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const bcrypt = require('bcryptjs');
const { makeWorkDir, startServer, connect, request, joinRoom, waitFor } = require('./helpers/server');

const OWNER = { id: 'owner-sub', email: 'owner@example.test', name: 'Room Owner', picture: '' };
const OWNER_TOKEN = 'a'.repeat(64);
const PASSWORD = 'party-4711';
const NOW_S = Math.floor(Date.now() / 1000);

const shown = { title: 'Family Video', artist: 'Aunt Mia', thumbnail: 'https://i.ytimg.com/vi/vid00000001/hqdefault.jpg' };
const track = {
  id: 't-1', videoId: 'vid00000001', ...shown, duration: 200, score: 0, voters: {},
  suggestedBy: OWNER.id, suggestedByUsername: OWNER.name, fetched_at: NOW_S,
};

describe('the lobby', () => {
  const cwd = process.cwd();
  let dir;
  let db;
  let Room;

  // As a version stored it that showed the track of every room.
  const storePreviews = () => {
    for (const id of ['locked', 'unlisted', 'open', 'apple']) db.updateLobbyPreview(id, { ...shown, fetched_at: NOW_S });
  };
  const preview = (id) => JSON.parse(db.getRoom(id).lobby_preview);

  before(() => {
    dir = makeWorkDir();
    process.chdir(dir); // db.js opens ./cuevote.db
    db = require('../db');
    Room = require('../Room');
    db.upsertUser(OWNER);
    db.createSession(OWNER_TOKEN, OWNER.id, NOW_S + 3600);
    const create = (id, is_public, password, provider = 'youtube') => {
      db.createRoom({ id, name: `The ${id} room`, description: 'test', owner_id: OWNER.id, color: 'from-gray-700 to-black', is_public, password, provider });
      db.saveRoomState(id, { queue: [track], currentTrack: track, progress: 1, isPlaying: false });
    };
    create('locked', 0, bcrypt.hashSync(PASSWORD, 4));
    create('unlisted', 0, null);
    create('open', 1, null);
    create('apple', 1, null, 'apple');
  });

  after(() => {
    process.chdir(cwd);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('gets no track of a room with a password to show or to store', () => {
    for (const [id, expected] of [['locked', null], ['unlisted', shown], ['open', shown], ['apple', null]]) {
      const row = db.getRoom(id);
      const room = new Room(row.id, row.name, null, row);
      try {
        room.updateState({ currentTrack: { ...track, title: 'Another one' } });
        room.updateState({ currentTrack: track });
        assert.deepEqual(room.getSummary().currentTrack, expected, id);
        assert.deepEqual(preview(id), expected && { ...expected, fetched_at: NOW_S }, id);
      } finally {
        room.destroy(); // its timers would keep the test alive
      }
    }
  });

  it('loses the preview from before with the daily clean-up', () => {
    storePreviews();
    db.runDailyCleanup();
    assert.deepEqual(['locked', 'unlisted', 'open'].map((id) => preview(id)?.title), [undefined, shown.title, shown.title]);
  });

  it('names the room to a stranger and tells nothing of the track, loaded or not', { timeout: 60_000 }, async () => {
    storePreviews();
    const server = await startServer({ cwd: dir }); // runs the clean-up in the worker
    const sockets = [];
    const open = async () => {
      sockets.push(await connect(server.port, { ip: '198.51.100.1' }));
      return sockets.at(-1);
    };
    const list = async (ws, type) => (await request(ws, { type: 'LIST_ROOMS', payload: { type } }, (m) => m.type === 'ROOM_LIST')).payload;
    try {
      await waitFor(() => preview('locked') === null, { what: 'the clean-up' });
      assert.deepEqual([preview('unlisted')?.title, preview('open')?.title], [shown.title, shown.title]);

      storePreviews(); // one that comes back all the same is not shown
      const stranger = await open();
      for (const isActive of [false, true]) {
        if (isActive) {
          const inside = await joinRoom(await open(), 'locked', PASSWORD);
          assert.equal(inside.payload.currentTrack.title, shown.title, 'those inside see it');
        }
        const rooms = await list(stranger, 'private');
        assert.deepEqual(
          rooms.map((room) => [room.name, room.is_protected, room.isActive, room.currentTrack]),
          [['The locked room', true, isActive, null]],
        );
        assert.doesNotMatch(JSON.stringify(rooms), /Family Video|Aunt Mia|vid00000001/);
      }
      const tracks = (rooms) => Object.fromEntries(rooms.map((room) => [room.id, room.currentTrack]));
      assert.deepEqual(tracks(await list(stranger, 'public')), { open: shown, apple: null });

      const owner = await open();
      await request(owner, { type: 'RESUME_SESSION', payload: { token: OWNER_TOKEN } }, (m) => m.type === 'LOGIN_SUCCESS');
      assert.deepEqual(tracks(await list(owner, 'my_channels')), { locked: null, unlisted: shown, open: shown, apple: null });
    } finally {
      for (const ws of sockets) ws.terminate();
      await server.stop();
    }
  });
});
