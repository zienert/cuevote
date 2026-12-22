// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// What a room keeps (room_state) when it is unloaded or the server restarts,
// and what may not stay in there: whoever deleted their account, and what
// came from YouTube more than 28 days ago.

const { describe, it, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Database = require('better-sqlite3');
const schemas = require('../schemas');
const { makeWorkDir } = require('./helpers/server');

const OWNER = { id: 'owner-sub', email: 'owner@example.test', name: 'Room Owner', picture: '' };
const OTHER = { id: 'other-sub', email: 'other@example.test', name: 'Other Member', picture: '' };

const videoId = (n) => `vid${String(n).padStart(8, '0')}`;

// A suggestion as Room.handleSuggestSong makes it.
const suggestion = (n, by = OTHER) => ({
  id: `s-${n}`, videoId: videoId(n), title: `Song ${n}`, artist: `Artist ${n}`, thumbnail: `https://i.ytimg.com/${n}.jpg`,
  duration: 200, score: 0, voters: {}, suggestedBy: by.id, suggestedByUsername: by.name, suggestedByIsGuest: false,
});

// A banned video as Room.handleBanSuggestion notes it.
const ban = (n, bannedAt = Date.now()) => ({
  videoId: videoId(n), title: `Song ${n}`, artist: `Artist ${n}`, thumbnail: `https://i.ytimg.com/${n}.jpg`, bannedAt,
});

// Every setting an owner can change, away from its default.
const CHANGED = {
  suggestionsEnabled: false, musicOnly: true, maxDuration: 300, allowPrelisten: false, ownerBypass: false,
  ownerQueueBypass: true, votesEnabled: false, smartQueue: false, ownerPopups: false, playlistViewMode: true,
  maxQueueSize: 20, suggestionMode: 'manual', duplicateCooldown: 3, autoApproveKnown: false,
  autoRefill: false, captionsEnabled: true, requireLogin: true,
};
const settingsOf = (state) => Object.fromEntries(Object.keys(CHANGED).map((name) => [name, state[name]]));

describe('what a room keeps', () => {
  let dir;
  let db;
  let raw; // a second connection: db.js exposes no SQL
  let Room;
  let rooms = [];
  let count = 0;

  before(() => {
    dir = makeWorkDir();
    const cwd = process.cwd();
    process.chdir(dir); // db.js opens ./cuevote.db
    db = require('../db');
    raw = new Database('cuevote.db');
    process.chdir(cwd);
    Room = require('../Room');
    db.upsertUser(OWNER);
    db.upsertUser(OTHER);
  });

  afterEach(() => {
    for (const room of rooms) room.destroy();
    rooms = [];
  });

  after(() => {
    raw.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function newRoomId() {
    const id = `room-${++count}`;
    db.createRoom({ id, name: id, description: 'test', owner_id: OWNER.id, color: 'from-gray-700 to-black', is_public: 1, password: null });
    return id;
  }

  // Loads a room as index.js does when somebody joins it.
  function load(id = newRoomId()) {
    const row = db.getRoom(id);
    const room = new Room(row.id, row.name, null, row);
    rooms.push(room);
    return room;
  }

  // As index.js does once nobody is left, and again when somebody joins.
  function reload(room) {
    room.destroy();
    return load(room.id);
  }

  // A member of their own, to delete.
  function newMember() {
    const n = ++count;
    const member = { id: `member-${n}-sub`, email: `member-${n}@example.test`, name: `Deleted Member ${n}`, picture: '' };
    db.upsertUser(member);
    return member;
  }

  // The state of a sleeping room as it stands in the table, `days` old.
  function putState(id, state, days = 0) {
    raw.prepare(`
      INSERT INTO room_state (room_id, state_json, saved_at) VALUES (?, ?, unixepoch() - ?)
      ON CONFLICT(room_id) DO UPDATE SET state_json = excluded.state_json, saved_at = excluded.saved_at
    `).run(id, JSON.stringify(state), days * 24 * 60 * 60);
  }

  const savedJson = (id) => raw.prepare('SELECT state_json FROM room_state WHERE room_id = ?').get(id)?.state_json;

  it('is in the table as soon as the room saves it, every 30 s', (t) => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const room = load();
    room.state.queue = [suggestion(1)];
    t.mock.timers.tick(30_000);
    assert.deepEqual(JSON.parse(savedJson(room.id)).queue, [suggestion(1)]);
  });

  it('is saved no more once the room was unloaded or deleted', (t) => {
    const save = t.mock.method(db, 'saveRoomStateAndActivity');
    const unloaded = load();
    unloaded.destroy();
    unloaded.saveState();
    const deleted = load();
    deleted.handleDeleteRoom({ send() {} });
    deleted.saveState();
    assert.equal(save.mock.callCount(), 0);
  });

  it('does not stop the server when the database refuses it', (t) => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const room = load();
    room.state.queue = [suggestion(1)];
    t.mock.method(db, 'saveRoomStateAndActivity', () => { throw new Error('database is locked'); });
    t.mock.timers.tick(30_000); // throws what the save throws
  });

  describe('of its settings', () => {
    it('all that the owner can change', () => {
      assert.deepEqual(Object.keys(CHANGED).sort(), Object.keys(schemas.UpdateSettingsPayload.shape).sort());
      const room = load();
      for (const name of Object.keys(CHANGED)) assert.notEqual(room.state[name], CHANGED[name], `${name} is not at its default`);
      room.handleUpdateSettings(CHANGED);
      assert.deepEqual(settingsOf(reload(room).state), CHANGED);
    });

    it('each from the moment it changes: a server that crashes loses nothing', () => {
      for (const [name, value] of Object.entries(CHANGED)) {
        const room = load();
        const before = settingsOf(room.state);
        room.handleUpdateSettings({ [name]: value });
        assert.deepEqual(settingsOf(load(room.id).state), { ...before, [name]: value }, name);
      }
    });

    it('none of the wrong type, neither from the owner nor from the table', () => {
      const wrong = Object.fromEntries(Object.entries(CHANGED).map(([name, value]) => [name, typeof value === 'boolean' ? 'yes' : true]));
      const room = load();
      const defaults = settingsOf(room.state);
      room.handleUpdateSettings(wrong);
      assert.deepEqual(settingsOf(room.state), defaults);

      const id = newRoomId();
      putState(id, { ...wrong, suggestionMode: 'sometimes', votesEnabled: null, playlistViewMode: true });
      assert.deepEqual(settingsOf(load(id).state), { ...defaults, playlistViewMode: true }, 'the one that fits is taken');
    });

    it('nothing else that stands in the table', () => {
      const id = newRoomId();
      const { ownerId, isRefilling, ...rest } = load(id).state;
      putState(id, { ownerId: OTHER.id, isRefilling: true, roomId: 'another' });
      assert.deepEqual(load(id).state, { ownerId, ...rest });
      assert.equal(isRefilling, undefined);
    });
  });

  it('is written on no vote and no progress', (t) => {
    const room = load();
    room.state.queue = [suggestion(1), suggestion(2)];
    room.state.currentTrack = { ...suggestion(1), startedAt: Date.now() - 5000 };
    room.state.isPlaying = true;
    const saves = ['saveRoomState', 'saveRoomStateAndActivity'].map((name) => t.mock.method(db, name));
    room.handleVote({ user: OTHER, send() {} }, { trackId: 's-2', voteType: 'up' });
    room.tick();
    assert.deepEqual([room.state.queue[1].score, room.state.progress], [1, 5]);
    assert.deepEqual(saves.map((save) => save.mock.callCount()), [0, 0]);
  });

  it('starts from the defaults where the saved state is from before', () => {
    const defaults = settingsOf(load().state);
    const id = newRoomId();
    putState(id, { queue: [suggestion(1)], currentTrack: suggestion(1), progress: 12, isPlaying: false });
    const { state } = load(id);
    assert.deepEqual(settingsOf(state), defaults);
    assert.deepEqual([state.queue, state.currentTrack.id, state.progress], [[suggestion(1)], 's-1', 12]);
  });

  describe('after an account is deleted', () => {
    // The member in every place of a state. Banned videos name nobody today;
    // an entry that does must not keep them either.
    const stateWith = (member) => ({
      currentTrack: suggestion(1, member),
      queue: [suggestion(1, member), { ...suggestion(2), voters: { [member.id]: 'up', [OTHER.id]: 'up' } }],
      history: [suggestion(3, member)],
      pendingSuggestions: [suggestion(4, member), { ...suggestion(5), voters: { [member.id]: 'up', [OTHER.id]: 'up' } }],
      bannedVideos: [{ ...ban(6), suggestedBy: member.id, suggestedByUsername: member.name, voters: { [member.id]: 'up' } }],
    });

    function assertNothingOf(member, { currentTrack, queue, history, pendingSuggestions, bannedVideos }) {
      const text = JSON.stringify({ currentTrack, queue, history, pendingSuggestions, bannedVideos });
      assert.equal(text.includes(member.id), false, 'the id');
      assert.equal(text.includes(member.name), false, 'the name');
      for (const [list, [first, second]] of [[queue, [1, 2]], [pendingSuggestions, [4, 5]]]) {
        assert.deepEqual(list.map((t) => [t.videoId, t.suggestedByUsername]), [[videoId(first), '[deleted]'], [videoId(second), OTHER.name]]);
        assert.deepEqual(list[1].voters, { [OTHER.id]: 'up' }, 'the votes of others stay');
      }
      assert.deepEqual(bannedVideos.map((t) => t.videoId), [videoId(6)], 'the ban stays');
    }

    it('nothing of it is left in the saved state of a sleeping room', () => {
      const member = newMember();
      const id = newRoomId();
      putState(id, stateWith(member));
      db.deleteUser(member.id);
      assertNothingOf(member, JSON.parse(savedJson(id)));
    });

    it('nothing of it is left in a loaded room', () => {
      const member = newMember();
      const room = load();
      Object.assign(room.state, stateWith(member));
      room.scrubDeletedUser(member.id);
      assertNothingOf(member, room.state);
    });

    it('a save from just before does not bring it back', (t) => {
      t.mock.timers.enable({ apis: ['setInterval'] });
      const member = newMember();
      const room = load();
      Object.assign(room.state, stateWith(member));
      const savedWith = (text) => savedJson(room.id).includes(text);

      t.mock.timers.tick(30_000);
      assert.equal(savedWith(member.id), true, 'saved while the account was there');
      db.deleteUser(member.id);
      assert.equal(savedWith(member.id) || savedWith(member.name), false, 'after the deletion');
      room.scrubDeletedUser(member.id);
      t.mock.timers.tick(30_000);
      assert.equal(savedWith(member.id) || savedWith(member.name), false, 'after the next save');
    });
  });

  describe('after 28 days', () => {
    it('what came from YouTube goes from the waiting suggestions and banned videos of a sleeping room', () => {
      const [old, recent] = [newRoomId(), newRoomId()];
      const state = { queue: [], currentTrack: null, pendingSuggestions: [suggestion(1)], bannedVideos: [ban(2, 1234)] };
      putState(old, state, 29);
      putState(recent, state, 27);
      db.cleanupStaleRoomStateMetadata();

      const nothing = { title: null, artist: null, thumbnail: null };
      assert.deepEqual(JSON.parse(savedJson(old)), {
        ...state,
        pendingSuggestions: [{ ...suggestion(1), ...nothing, duration: null }],
        bannedVideos: [{ videoId: videoId(2), ...nothing, bannedAt: 1234 }],
      });
      assert.deepEqual(JSON.parse(savedJson(recent)), state);
    });
  });
});
