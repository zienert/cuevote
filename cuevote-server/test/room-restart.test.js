// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// What a room keeps (room_state) when it is unloaded or the server restarts,
// and what may not stay in there: whoever deleted their account, what came
// from YouTube more than 28 days ago, and a suggestion that waited that long.

const { describe, it, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Database = require('better-sqlite3');
const schemas = require('../schemas');
const { MAX_WAITING } = require('../review-list');
const { makeWorkDir } = require('./helpers/server');

const OWNER = { id: 'owner-sub', email: 'owner@example.test', name: 'Room Owner', picture: '' };
const OTHER = { id: 'other-sub', email: 'other@example.test', name: 'Other Member', picture: '' };

const videoId = (n) => `vid${String(n).padStart(8, '0')}`;

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.now();

// A suggestion as Room.handleSuggestSong makes it.
const suggestion = (n, by = OTHER) => ({
  id: `s-${n}`, videoId: videoId(n), title: `Song ${n}`, artist: `Artist ${n}`, thumbnail: `https://i.ytimg.com/${n}.jpg`,
  duration: 200, score: 0, voters: {}, suggestedBy: by.id, suggestedByUsername: by.name, suggestedByIsGuest: false,
});

// The same while it waits for approval, made `days` ago.
const waiting = (n, by, days = 0) => ({ ...suggestion(n, by), suggestedAt: NOW - days * DAY_MS });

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

// A socket, and what it has been sent.
function socket(user) {
  const sent = [];
  return { readyState: 1, user, bufferedAmount: 0, send(data) { sent.push(JSON.parse(data)); }, sent };
}

const byLink = (n) => ({ query: `https://youtu.be/${videoId(n)}` });

describe('what a room keeps', () => {
  let dir;
  let db;
  let raw; // a second connection: db.js exposes no SQL
  let Room;
  let moderation;
  let gdpr;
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
    moderation = require('../moderation');
    gdpr = require('../gdpr');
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

  // Puts people into rooms that are in use, as moderation.js and gdpr.js find
  // them: `join(user, room)` gives the socket.
  function live(...inUse) {
    const ctx = { rooms: new Map(inUse.map((room) => [room.id, room])), clients: new Set() };
    moderation.init(ctx);
    const join = (user, room) => {
      const ws = Object.assign(socket(user), { roomId: room.id });
      ctx.clients.add(ws);
      room.addClient(ws);
      return ws;
    };
    return { ...ctx, join };
  }

  it('is in the table as soon as the room saves it, every 30 s while it holds a track', (t) => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    for (const held of [{ queue: [suggestion(1)] }, { currentTrack: suggestion(1) }, { pendingSuggestions: [waiting(1)] }]) {
      const room = load();
      Object.assign(room.state, held);
      t.mock.timers.tick(30_000);
      const saved = JSON.parse(savedJson(room.id));
      for (const key of Object.keys(held)) assert.deepEqual(saved[key], held[key], key);
    }
    const idle = load();
    t.mock.timers.tick(30_000);
    assert.equal(savedJson(idle.id), undefined);
  });

  // Removals, blocks, reports and accepted rules have tables of their own, and
  // each ends in a way of its own. In a room's saved state they would go on.
  it('is these fields and no others, also with somebody removed, blocked and reported in it', () => {
    const [viewer, removed] = [newMember(), newMember()];
    const room = load();
    const { join } = live(room);
    Object.assign(room.state, { queue: [suggestion(1), suggestion(2, removed)], pendingSuggestions: [waiting(3, removed), waiting(4)] });
    const [host, member] = [join(OWNER, room), join(viewer, room)];
    assert.equal(moderation.fileReport(member, { kind: 'person', trackId: 's-2', reason: 'spam' }).ok, true);
    assert.equal(moderation.block(member, 's-2').ok, true);
    assert.equal(moderation.acceptTerms(member, 1).ok, true);
    room.handleRemoveParticipant(host, { trackId: 's-2' });
    assert.equal(db.isRemovedFromRoom(room.id, removed.id), true);

    for (const save of ['saveState', 'destroy']) {
      db.deleteRoomState(room.id);
      room[save]();
      const { queue, pendingSuggestions, ...saved } = JSON.parse(savedJson(room.id));
      assert.deepEqual([queue, pendingSuggestions], [[suggestion(1)], [waiting(4)]], save);
      assert.deepEqual(Object.keys(saved).sort(), [
        'allowPrelisten', 'autoApproveKnown', 'bannedVideos', 'currentTrack', 'duplicateCooldown', 'isPlaying', 'knownVideos',
        'maxDuration', 'maxQueueSize', 'musicOnly', 'ownerBypass', 'ownerPopups', 'ownerQueueBypass', 'playlistViewMode',
        'progress', 'smartQueue', 'suggestionMode', 'suggestionsEnabled', 'votesEnabled',
      ], save);
    }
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

    it('nor a list that is none', () => {
      const id = newRoomId();
      putState(id, { pendingSuggestions: {}, bannedVideos: 'none', knownVideos: {}, playlistViewMode: true, progress: 12 });
      const { state, knownVideos } = load(id);
      assert.deepEqual([state.pendingSuggestions, state.bannedVideos, knownVideos.size], [[], [], 0]);
      assert.deepEqual([state.playlistViewMode, state.progress], [true, 12], 'the rest is taken');
    });

    it('nothing else that stands in the table', () => {
      const id = newRoomId();
      const { ownerId, isRefilling, ...rest } = load(id).state;
      putState(id, { ownerId: OTHER.id, isRefilling: true, roomId: 'another' });
      assert.deepEqual(load(id).state, { ownerId, ...rest });
      assert.equal(isRefilling, undefined);
    });
  });

  describe('of its banned videos', () => {
    it('each from the moment it is banned, and it stays refused', async () => {
      const room = load();
      room.state.pendingSuggestions = [waiting(1), waiting(2)];
      room.handleBanSuggestion({ trackId: 's-1' });
      const [entry] = room.state.bannedVideos;
      assert.deepEqual(entry, ban(1, entry.bannedAt));

      const after = load(room.id); // what is in the table now, as after a crash
      assert.deepEqual(after.state.bannedVideos, [entry]);
      assert.deepEqual(after.state.pendingSuggestions, [waiting(2)]);
      const guest = socket(OTHER);
      await after.handleSuggestSong(guest, byLink(1));
      assert.deepEqual(guest.sent.map((m) => m.message), ['This video has been banned from this channel.']);
    });

    it('none that was unbanned, from that moment on', () => {
      const room = load();
      room.state.bannedVideos = [ban(1), ban(2)];
      room.handleUnbanSong({ videoId: videoId(1) });
      assert.deepEqual(load(room.id).state.bannedVideos.map((b) => b.videoId), [videoId(2)]);
    });
  });

  describe('of its waiting suggestions', () => {
    it('all, just as they were', () => {
      const room = load();
      const list = [waiting(1), { ...waiting(2), voters: { [OWNER.id]: 'up' }, score: 1 }];
      room.state.pendingSuggestions = list;
      assert.deepEqual(reload(room).state.pendingSuggestions, list);
    });

    it('no more than it takes, the newest', () => {
      const room = load();
      const all = Array.from({ length: MAX_WAITING + 3 }, (_, n) => waiting(n));
      room.state.pendingSuggestions = all;
      assert.deepEqual(reload(room).state.pendingSuggestions, all.slice(3));
    });
  });

  describe('of the videos approved in it', () => {
    it('the ids, so that a known one needs no approval again', () => {
      const room = load();
      room.handleUpdateSettings({ suggestionMode: 'manual' });
      room.state.pendingSuggestions = [waiting(1)];
      room.handleApproveSuggestion({ trackId: 's-1' });
      const after = reload(room);
      assert.deepEqual(JSON.parse(savedJson(room.id)).knownVideos, [videoId(1)]);

      after.state.duplicateCooldown = 0; // it is in the queue already
      after.queueSuggestion(socket(OTHER), { ...suggestion(1), id: 'again' }, {});
      after.queueSuggestion(socket(OTHER), suggestion(2), {});
      assert.deepEqual(after.state.queue.map((t) => t.id), ['s-1', 'again']);
      assert.deepEqual(after.state.pendingSuggestions.map((t) => t.id), ['s-2']);
    });

    it('the newest 500, also with the save every 30 s; the room itself still knows them all', () => {
      const room = load();
      for (let n = 0; n < 503; n++) room.knownVideos.add(videoId(n));
      room.saveState();
      const kept = [...load(room.id).knownVideos];
      assert.deepEqual([kept.length, kept[0], kept.at(-1)], [500, videoId(3), videoId(502)]);
      assert.equal(room.knownVideos.size, 503);
    });
  });

  it('goes to the same people as before the restart', () => {
    const viewers = { owner: OWNER, member: OTHER, guest: { id: 'guest:1', name: 'Guest AB12', isGuest: true }, stranger: null };
    // What each of them is sent on joining.
    const sentTo = (room) => Object.fromEntries(Object.entries(viewers).map(([who, user]) => {
      const ws = socket(user);
      room.addClient(ws);
      room.removeClient(ws);
      const { pendingSuggestions, bannedVideos, ...state } = ws.sent[0].payload;
      return [who, { pendingSuggestions, bannedVideos, settings: settingsOf(state) }];
    }));
    const room = load();
    room.handleUpdateSettings(CHANGED);
    room.state.pendingSuggestions = [{ ...waiting(1), voters: { [OWNER.id]: 'up' } }];
    room.state.bannedVideos = [{ ...ban(2), suggestedBy: OTHER.id }];
    const before = sentTo(room);
    assert.equal(JSON.stringify(before).includes(OTHER.id), false, 'no account ids');
    for (const list of ['pendingSuggestions', 'bannedVideos']) {
      assert.deepEqual(Object.keys(before).filter((who) => before[who][list]), ['owner'], list);
    }
    assert.deepEqual(sentTo(reload(room)), before);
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
    const { state, knownVideos } = load(id);
    assert.deepEqual(settingsOf(state), defaults);
    assert.deepEqual([state.pendingSuggestions, state.bannedVideos, knownVideos.size], [[], [], 0]);
    assert.deepEqual([state.queue, state.currentTrack.id, state.progress], [[suggestion(1)], 's-1', 12]);
  });

  describe('after an account is deleted', () => {
    // The member in every place of a state. Banned videos name nobody today;
    // an entry that does must not keep them either.
    const stateWith = (member) => ({
      currentTrack: suggestion(1, member),
      queue: [suggestion(1, member), { ...suggestion(2), voters: { [member.id]: 'up', [OTHER.id]: 'up' } }],
      history: [suggestion(3, member)],
      pendingSuggestions: [waiting(4, member), { ...waiting(5), voters: { [member.id]: 'up', [OTHER.id]: 'up' } }],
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

    // The privacy notice, "Reports": what is kept until the report is decided.
    it('no table names it but an open report, which keeps what the privacy notice says', () => {
      const member = newMember();
      const [room, own] = [load(), load()];
      own.metadata.owner_id = member.id;
      raw.prepare("UPDATE rooms SET owner_id = ?, description = ? WHERE id = ?").run(member.id, `Hosted by ${member.name}`, own.id);
      const asleep = newRoomId();
      putState(asleep, stateWith(member));
      const { rooms, clients, join } = live(room, own);
      for (const { state } of [room, own]) Object.assign(state, stateWith(member));
      const [host, other] = [join(OWNER, room), join(OTHER, room)];
      const theirs = [room, own].map((where) => join({ ...member }, where));
      assert.equal(moderation.block(other, 's-3').ok, true);
      db.addRoomRemoval(asleep, member.id, member.name);
      assert.equal(moderation.fileReport(other, { kind: 'person', trackId: 's-3', reason: 'spam', note: 'Again and again' }).ok, true);
      for (const { sent } of [host, other, ...theirs]) sent.length = 0;

      const { signedOut, reportsKept } = gdpr.eraseAccount({ rooms, clients }, member.id);
      assert.deepEqual([signedOut, reportsKept, rooms.has(own.id)], [2, 1, false]);
      assertNothingOf(member, room.state);
      assertNothingOf(member, JSON.parse(savedJson(asleep)));
      room.handleUpdateSettings({ maxDuration: 300 }); // saves at once
      room.flushBroadcast();
      const told = JSON.stringify([host, other, ...theirs].map(({ sent }) => sent));
      const traces = (text) => [member.id, member.name, member.email].filter((trace) => text.includes(trace));
      assert.deepEqual(traces(told), [], 'nor is anybody told of it again');

      const tables = raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all();
      const rowsOf = (table) => raw.prepare(`SELECT * FROM "${table}"`).all();
      assert.deepEqual(tables.filter((table) => traces(JSON.stringify(rowsOf(table))).length > 0), ['reports']);
      const kept = rowsOf('reports').find((row) => row.target_user === member.id);
      assert.ok(kept.expires_at <= Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60, 'at most 30 more days');
      assert.deepEqual({ ...kept, id: 0, created_at: 0, expires_at: 0 }, {
        id: 0, kind: 'person', reason: 'spam', note: 'Again and again', created_at: 0, expires_at: 0,
        target_key: `person:${member.id}`, target_user: member.id, target_name: member.name,
        room_id: room.id, room_name: room.name, video_id: videoId(3), video_title: 'Song 3',
        reporter: db.reporterKey(OTHER.id), reporter_is_guest: 0, reporter_established: 0,
        status: 'open', resolution: null, resolved_at: null,
      });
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
    // The clean-up runs once a day: whatever would be older by the next one has
    // waited long enough. Nor does one without a date wait for ever.
    const [soon, over, undated] = [waiting(1, OTHER, 26.9), waiting(2, OTHER, 27.1), suggestion(3)];

    it('a waiting suggestion has ended in the saved state, however recently that was saved', () => {
      const [mixed, fresh, none] = [newRoomId(), newRoomId(), newRoomId()];
      const state = { queue: [suggestion(4)], bannedVideos: [ban(5, 1234)] };
      putState(mixed, { ...state, pendingSuggestions: [over, soon, undated] });
      putState(fresh, { ...state, pendingSuggestions: [soon] });
      putState(none, state);
      const others = [fresh, none].map(savedJson);
      db.runDailyCleanup();
      assert.deepEqual(JSON.parse(savedJson(mixed)), { ...state, pendingSuggestions: [soon] });
      assert.deepEqual([fresh, none].map(savedJson), others);
      assert.equal(db.cleanupOldSuggestions(), 0, 'a state without any is not written again');
    });

    it('it does not come back when the room is loaded before the clean-up', () => {
      const id = newRoomId();
      putState(id, { pendingSuggestions: [over, soon, undated] });
      assert.deepEqual(load(id).state.pendingSuggestions, [soon]);
    });

    it('it ends in a room that is in use, and its owner sees that', (t) => {
      t.mock.timers.enable({ apis: ['setInterval'] });
      const room = load();
      const [owner, guest] = [socket(OWNER), socket(null)];
      for (const ws of [owner, guest]) room.clients.add(ws);
      room.state.pendingSuggestions = [soon];
      t.mock.timers.tick(10 * 60_000);
      assert.deepEqual([room.state.pendingSuggestions, owner.sent], [[soon], []], 'one that still waits');

      room.state.pendingSuggestions = [over, soon];
      room.saveState();
      assert.deepEqual(JSON.parse(savedJson(room.id)).pendingSuggestions, [soon], 'nor is it saved until then');
      t.mock.timers.tick(10 * 60_000);
      assert.deepEqual(room.state.pendingSuggestions, [soon]);
      assert.deepEqual(owner.sent.map((m) => m.payload.pendingSuggestions.map((t) => t.id)), [[soon.id]]);
      assert.deepEqual(guest.sent, []);
    });

    it('that counts from when it was made, which nobody is told once it is approved', (t) => {
      t.mock.timers.enable({ apis: ['Date'], now: NOW });
      const room = load();
      room.handleUpdateSettings({ suggestionMode: 'manual' });
      room.queueSuggestion(socket(OTHER), suggestion(1), {});
      assert.deepEqual(room.state.pendingSuggestions, [waiting(1)]);
      for (const n of [1, 2]) {
        room.state.pendingSuggestions = [waiting(n)];
        room.handleApproveSuggestion({ trackId: `s-${n}` });
      }
      assert.deepEqual(room.state.queue, [{ ...suggestion(1), startedAt: NOW }, suggestion(2)]);
    });

    it('what came from YouTube goes from the banned videos of a sleeping room', () => {
      const [old, recent] = [newRoomId(), newRoomId()];
      const state = { queue: [], currentTrack: null, bannedVideos: [ban(2, 1234)] };
      putState(old, state, 29);
      putState(recent, state, 27);
      db.cleanupStaleRoomStateMetadata();
      const nothing = { title: null, artist: null, thumbnail: null };
      assert.deepEqual(JSON.parse(savedJson(old)), { ...state, bannedVideos: [{ videoId: videoId(2), ...nothing, bannedAt: 1234 }] });
      assert.deepEqual(JSON.parse(savedJson(recent)), state);
    });

    it('a ban is saved without what came from YouTube, also in a room that is in use', () => {
      const [old, recent] = [ban(1, NOW - 29 * DAY_MS), ban(2, NOW - 27 * DAY_MS)];
      const room = load();
      room.state.bannedVideos = [old, recent];
      room.saveState();
      assert.deepEqual(JSON.parse(savedJson(room.id)).bannedVideos, [{ videoId: videoId(1), bannedAt: old.bannedAt }, recent]);
      assert.deepEqual(room.state.bannedVideos, [old, recent], 'the room itself still has it');
    });

    // A room as it wakes after that, and what YouTube is asked: `answers` maps
    // an id to its data, to null (could not be checked), or has none (gone).
    const nameless = (track) => ({ ...track, title: null, artist: null, thumbnail: null });
    function wake(state, answers) {
      const id = newRoomId();
      putState(id, { queue: [], currentTrack: null, ...state });
      const room = load(id);
      const asked = [];
      room.checkVideoAvailability = async (ids) => {
        asked.push(ids);
        return new Map(ids.filter((key) => key in answers).map((key) => [key, answers[key]]));
      };
      return { room, asked };
    }
    const fresh = (n) => ({ title: `Song ${n}, now`, artist: `Artist ${n}`, thumbnail: `https://i.ytimg.com/${n}-now.jpg`, duration: 201 });

    it('the next join fills the titles in again, and the owner sees it', async () => {
      const { room, asked } = wake({ bannedVideos: [nameless(ban(3, 1234)), ban(4, 5678)] }, { [videoId(3)]: fresh(3) });
      const [owner, guest] = [socket(OWNER), socket(null)];
      for (const ws of [owner, guest]) room.clients.add(ws);
      await room.rehydrateVisibleMetadata();

      const { title, artist, thumbnail } = fresh(3);
      const bannedVideos = [{ videoId: videoId(3), title, artist, thumbnail, bannedAt: 1234 }, ban(4, 5678)];
      assert.deepEqual(room.state.bannedVideos, bannedVideos);
      assert.deepEqual(owner.sent, [{ type: 'state_delta', payload: { bannedVideos } }]);
      assert.deepEqual(guest.sent, []);

      await room.rehydrateVisibleMetadata();
      assert.deepEqual(asked, [[videoId(3)]], 'asked once');
    });

    it('a ban on a video that is gone stays, and is asked about once', async () => {
      const { room, asked } = wake({ bannedVideos: [nameless(ban(2, 1234))] }, {});
      const owner = socket(OWNER);
      room.clients.add(owner);
      await room.rehydrateVisibleMetadata();
      assert.deepEqual(room.state.bannedVideos, [nameless(ban(2, 1234))]);
      await room.rehydrateVisibleMetadata();
      assert.deepEqual(asked, [[videoId(2)]]);
      assert.deepEqual(owner.sent, []);
    });

    it('what could not be checked stays, and the next join asks again', async () => {
      const { room, asked } = wake({ bannedVideos: [nameless(ban(2, 1234))] }, { [videoId(2)]: null });
      await room.rehydrateVisibleMetadata();
      await room.rehydrateVisibleMetadata();
      assert.deepEqual(room.state.bannedVideos, [nameless(ban(2, 1234))]);
      assert.equal(asked.length, 2);
    });

    it('a ban keeps its id where Apple knows the title under another one', async () => {
      const { room } = wake({ bannedVideos: [nameless(ban(1, 1234))] }, { [videoId(1)]: { ...fresh(1), videoId: 'am:video:9' } });
      await room.rehydrateVisibleMetadata();
      assert.deepEqual(room.state.bannedVideos.map((b) => [b.videoId, b.title]), [[videoId(1), 'Song 1, now']]);
    });

    it('no ban that was lifted meanwhile comes back with the answer', async () => {
      const { room } = wake({ bannedVideos: [nameless(ban(2)), nameless(ban(3))] }, {});
      let answer;
      room.checkVideoAvailability = () => new Promise((resolve) => { answer = resolve; });
      const done = room.rehydrateVisibleMetadata();
      room.handleUnbanSong({ videoId: videoId(2) });
      answer(new Map([2, 3].map((n) => [videoId(n), fresh(n)])));
      await done;
      assert.deepEqual(room.state.bannedVideos.map((b) => b.title), ['Song 3, now']);
    });
  });
});
