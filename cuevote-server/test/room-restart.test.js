// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// What a room keeps (room_state) when it is unloaded or the server restarts,
// and what may not stay in there: whoever deleted their account, and a
// suggestion that waited for 28 days. For the titles see title-age.test.js.

require('./helpers/no-network');
const { describe, it, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Database = require('better-sqlite3');
const logger = require('../logger');
const schemas = require('../schemas');
const { cleanRoomStates } = require('../cleanup-helpers');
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
  fetched_at: Math.floor(NOW / 1000), // when YouTube gave the title
});

// The same while it waits for approval, made `days` ago.
const waiting = (n, by, days = 0) => ({ ...suggestion(n, by), suggestedAt: NOW - days * DAY_MS });

// A banned video as Room.handleBanSuggestion notes it.
const ban = (n, bannedAt = Date.now()) => ({
  videoId: videoId(n), title: `Song ${n}`, artist: `Artist ${n}`, thumbnail: `https://i.ytimg.com/${n}.jpg`,
  fetched_at: Math.floor(bannedAt / 1000), bannedAt,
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
  let dbAsync;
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
    dbAsync = require('../db-async');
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

  it('is saved every 30 s, with music or without, but only what has changed', (t) => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const room = load();
    for (const change of [
      { queue: [suggestion(1)] }, { currentTrack: suggestion(1) }, { queue: [], currentTrack: null },
      { bannedVideos: [ban(1)] }, { pendingSuggestions: [waiting(1)] }, { votesEnabled: false },
    ]) {
      Object.assign(room.state, change);
      t.mock.timers.tick(30_000);
      const saved = JSON.parse(savedJson(room.id));
      for (const key of Object.keys(change)) assert.deepEqual(saved[key], change[key], key);
    }
    putState(room.id, JSON.parse(savedJson(room.id)), 3);
    const { saved_at: before } = raw.prepare('SELECT saved_at FROM room_state WHERE room_id = ?').get(room.id);
    t.mock.timers.tick(30_000);
    assert.equal(raw.prepare('SELECT saved_at FROM room_state WHERE room_id = ?').get(room.id).saved_at, before);
  });

  it('is in use while anything changes or songs are queued, also paused', (t) => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const room = load();
    room.saveState();
    const isInUse = () => {
      raw.prepare('UPDATE rooms SET last_active_at = 1 WHERE id = ?').run(room.id);
      t.mock.timers.tick(30_000);
      return db.getRoom(room.id).last_active_at > 1;
    };
    assert.equal(isInUse(), false);
    room.state.votesEnabled = false;
    assert.deepEqual([isInUse(), isInUse()], [true, false], 'once per change');
    room.state.queue = [suggestion(1)];
    assert.deepEqual([isInUse(), isInUse()], [true, true]);
  });

  describe('leaves the table as soon as it leaves the room', () => {
    // Whoever suggested the song that goes. The name stands nowhere else.
    const LEAVING = { id: 'leaving-sub', name: 'Leaving Suggester' };
    const [theirs, other] = [suggestion(1, LEAVING), suggestion(2)];
    const playing = { currentTrack: { ...theirs, startedAt: 1 }, isPlaying: true };
    for (const [how, state, act] of [
      ['a suggestion that was declined', { pendingSuggestions: [waiting(1, LEAVING)] }, (room) => room.handleRejectSuggestion({ trackId: 's-1' })],
      ['a song taken out of the queue', { queue: [other, theirs] }, (room) => room.handleDeleteSong({ trackId: 's-1' })],
      ['the last song, once it has played', { queue: [theirs], ...playing }, (room) => room.tick()],
      ['the last song, skipped', { queue: [theirs], ...playing }, (room) => room.handleNextTrack()],
      ['a song that made way for another in a full queue', { queue: [other, theirs] },
        (room) => room.queueSuggestion(socket(OTHER), suggestion(3), { trackToReplaceId: 's-1' })],
    ]) {
      it(how, (t) => {
        t.mock.method(dbAsync, 'addToRoomHistory', () => {}); // a worker of its own (db-worker.js)
        const room = load();
        Object.assign(room.state, { autoRefill: false }, state);
        room.saveState();
        const traces = () => [LEAVING.id, LEAVING.name].filter((text) => savedJson(room.id).includes(text));
        assert.equal(traces().length, 2);
        act(room);
        assert.deepEqual(traces(), []);
      });
    }

    it('a suggestion that was approved, which waits no more after a crash', () => {
      const room = load();
      room.state.pendingSuggestions = [waiting(1), waiting(2)];
      room.handleApproveSuggestion({ trackId: 's-1' });
      const { state, knownVideos } = load(room.id);
      assert.deepEqual([state.pendingSuggestions, state.queue.map((s) => s.id), [...knownVideos]], [[waiting(2)], ['s-1'], [videoId(1)]]);
    });

    it('an approval that was taken back', () => {
      const room = load();
      for (const n of [1, 2]) room.knownVideos.add(videoId(n));
      room.saveState();
      room.handleRemoveFromLibrary({ videoId: videoId(1) });
      assert.deepEqual([...load(room.id).knownVideos], [videoId(2)]);
    });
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
        'maxDuration', 'maxQueueSize', 'musicOnly', 'nextTrackWaits', 'ownerBypass', 'ownerPopups', 'ownerQueueBypass',
        'playlistViewMode', 'progress', 'smartQueue', 'suggestionMode', 'suggestionsEnabled', 'votesEnabled',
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

  it('does not stop the server when the database refuses it, and the log says why', (t) => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const room = load();
    room.state.queue = [suggestion(1)];
    t.mock.method(db, 'saveRoomStateAndActivity', () => { throw new Error('database is locked'); });
    const log = t.mock.method(logger, 'error', () => {});
    t.mock.timers.tick(30_000); // throws what the save throws
    // The whole text in one argument: pino drops an error that comes as a second.
    assert.deepEqual(log.mock.calls.map((call) => call.arguments), [[`[Room ${room.id}] Failed to save the state: database is locked`]]);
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
      const { ownerId, isRefilling, instance, ...rest } = load(id).state;
      putState(id, { ownerId: OTHER.id, isRefilling: true, roomId: 'another', instance });
      const { instance: next, ...state } = load(id).state;
      assert.deepEqual(state, { ownerId, ...rest });
      assert.notEqual(next, instance, 'each copy of the room has its own');
      assert.equal(isRefilling, undefined);
    });
  });

  describe('of its banned videos', () => {
    it('each from the moment it is banned, and it stays refused', async () => {
      const room = load();
      room.state.pendingSuggestions = [waiting(1), waiting(2)];
      room.handleBanSuggestion({ trackId: 's-1' });
      const [entry] = room.state.bannedVideos;
      assert.deepEqual(entry, { ...ban(1, entry.bannedAt), fetched_at: suggestion(1).fetched_at });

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

    // The operator can delete the id of a guest too. A song of theirs that has
    // played names them by the tag alone.
    it('nothing of a guest is left either, nor their tag, awake or asleep', () => {
      const visitor = require('../guest').userFromId('deleted-by-the-operator');
      const byGuest = (n, id = visitor.id) => ({ ...suggestion(n, visitor), suggestedBy: id, suggestedByIsGuest: true, suggestedByGuestTag: visitor.guestTag });
      const played = byGuest(3);
      delete played.suggestedBy;
      // Another guest with the same tag keeps their place in the queue.
      const twin = byGuest(5, 'guest:somebody-else');
      const state = () => structuredClone({
        currentTrack: byGuest(1), queue: [byGuest(1), { ...suggestion(2), voters: { [visitor.id]: 'up' } }, twin],
        history: [played], pendingSuggestions: [{ ...byGuest(4), suggestedAt: NOW }, { ...suggestion(6), wasGuestTag: visitor.guestTag }],
      });
      const room = load();
      Object.assign(room.state, state());
      room.scrubDeletedUser(visitor.id);
      const asleep = newRoomId();
      putState(asleep, state());
      db.deleteUser(visitor.id);
      for (const { currentTrack, queue, history, pendingSuggestions } of [room.state, JSON.parse(savedJson(asleep))]) {
        const gone = [currentTrack, queue[0], history[0], pendingSuggestions[0]];
        assert.deepEqual(gone.map((t) => [t.suggestedBy, t.suggestedByUsername]), Array(4).fill([null, '[deleted]']));
        for (const text of [visitor.id, visitor.guestTag, 'IsGuest":true']) assert.equal(JSON.stringify(gone).includes(text), false, text);
        assert.deepEqual([queue[1].voters, queue[2]], [{}, twin]);
        assert.deepEqual(pendingSuggestions[1], suggestion(6), 'what they suggested before they signed in is the account\'s');
      }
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
      assert.deepEqual({ ...kept, id: 0, created_at: 0, expires_at: 0, video_title_at: 0 }, {
        id: 0, kind: 'person', reason: 'spam', note: 'Again and again', created_at: 0, expires_at: 0,
        target_key: `person:${member.id}`, target_user: member.id, target_name: member.name,
        room_id: room.id, room_name: room.name, video_id: videoId(3), video_title: 'Song 3', video_title_at: 0,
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
      const state = { queue: [suggestion(4)], bannedVideos: [ban(5)] };
      putState(mixed, { ...state, pendingSuggestions: [over, soon, undated] });
      putState(fresh, { ...state, pendingSuggestions: [soon] });
      putState(none, state);
      const others = [fresh, none].map(savedJson);
      db.runDailyCleanup();
      assert.deepEqual(JSON.parse(savedJson(mixed)), { ...state, pendingSuggestions: [soon] });
      assert.deepEqual([fresh, none].map(savedJson), others);
      assert.equal(db.cleanupRoomStates(), 0, 'a state without any is not written again');
    });

    it('the clean-up goes room by room: the others can save meanwhile, and what they save stays', () => {
      const ids = Array.from({ length: 4 }, newRoomId);
      for (const id of ids) putState(id, { queue: [{ ...suggestion(1), fetched_at: 1234 }] });
      // The first state is not readable. The second room saves while its state
      // is in work, and another one is deleted.
      const read = [];
      const watched = {
        prepare(sql) {
          const statement = raw.prepare(sql);
          return !sql.startsWith('SELECT state_json') ? statement : { get(id) {
            const row = statement.get(id);
            const turn = ids.includes(id) && read.push(id);
            if (turn === 1) return { ...row, state_json: '{' };
            if (turn === 2) {
              db.saveRoomState(id, { queue: [suggestion(2)] });
              db.deleteRoom(ids.find((other) => !read.includes(other)));
            }
            return row;
          } };
        },
      };
      cleanRoomStates(watched);
      assert.throws(() => raw.transaction(() => cleanRoomStates(raw))(), /one by one/, 'else all would wait for the last room');
      const titles = read.map(savedJson).map((json) => json && JSON.parse(json).queue[0].title);
      assert.deepEqual(titles.sort(), ['Song 1', 'Song 2', null, undefined]);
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
    const fresh = (n) => ({
      title: `Song ${n}, now`, artist: `Artist ${n}`, thumbnail: `https://i.ytimg.com/${n}-now.jpg`, duration: 201,
      fetched_at: Math.floor(NOW / 1000),
    });
    // What a client is sent of it.
    const shown = ({ fetched_at, voters, suggestedBy, ...rest }) => rest;

    it('the next join fills the titles in again, and the owner sees it', async () => {
      const { room, asked } = wake({ bannedVideos: [nameless(ban(3, 1234)), ban(4, 5678)] }, { [videoId(3)]: fresh(3) });
      const [owner, guest] = [socket(OWNER), socket(null)];
      for (const ws of [owner, guest]) room.clients.add(ws);
      await room.rehydrateVisibleMetadata();

      const bannedVideos = [{ ...fresh(3), videoId: videoId(3), bannedAt: 1234 }, ban(4, 5678)];
      assert.deepEqual(room.state.bannedVideos, bannedVideos);
      assert.deepEqual(owner.sent, [{ type: 'state_delta', payload: { bannedVideos: bannedVideos.map(shown) } }]);
      assert.deepEqual(guest.sent, []);

      await room.rehydrateVisibleMetadata();
      assert.deepEqual(asked, [[videoId(3)]], 'asked once');
    });

    it('YouTube is not asked for a title that the videos table has and that is no older', async () => {
      const store = raw.prepare('INSERT INTO videos (id, title, artist, thumbnail, duration, category_id, fetched_at, checked) VALUES (?, ?, ?, ?, ?, ?, ?, 1)');
      const daysAgo = (days) => Math.floor(NOW / 1000 - days * 24 * 60 * 60);
      const [known, old, nothing] = [21, 22, 23].map(videoId);
      store.run(known, 'Known', 'Artist', 'https://i.ytimg.com/known.jpg', 180, '10', daysAgo(12.9));
      store.run(old, 'Old', 'Artist', '', 180, '10', daysAgo(13.1));
      store.run(nothing, null, null, null, null, null, daysAgo(1));

      const { room, asked } = wake({ bannedVideos: [21, 22, 23, 24].map((n) => nameless(ban(n, 1234))) }, {
        [old]: fresh(22), [nothing]: fresh(23), [videoId(24)]: fresh(24),
      });
      await room.rehydrateVisibleMetadata();
      assert.deepEqual(asked, [[old, nothing, videoId(24)]]);
      const inTable = { title: 'Known', artist: 'Artist', thumbnail: 'https://i.ytimg.com/known.jpg', duration: 180, fetched_at: daysAgo(12.9) };
      const metadata = [inTable, fresh(22), fresh(23), fresh(24)];
      assert.deepEqual(room.state.bannedVideos, metadata.map((data, i) => ({ ...ban(21 + i, 1234), ...data })));
    });

    it('so it does for a suggestion that waits; one of a video that is gone ends', async () => {
      const pendingSuggestions = [1, 2, 3].map((n) => nameless(waiting(n)));
      const { room } = wake({ pendingSuggestions }, { [videoId(1)]: fresh(1), [videoId(3)]: null });
      const [owner, guest] = [socket(OWNER), socket(null)];
      for (const ws of [owner, guest]) room.clients.add(ws);
      await room.rehydrateVisibleMetadata();
      const left = [{ ...waiting(1), ...fresh(1) }, pendingSuggestions[2]]; // the last one could not be checked
      assert.deepEqual(room.state.pendingSuggestions, left);
      const toOwner = left.map((track) => ({ ...shown(track), byPerson: true })); // OTHER's
      assert.deepEqual(owner.sent, [{ type: 'state_delta', payload: { pendingSuggestions: toOwner } }]);
      assert.deepEqual(guest.sent, []);
    });

    it('one that is gone ends as well when it is the last, and nothing else changes', async () => {
      const { videoId: id, title, artist, thumbnail, duration } = waiting(31);
      db.upsertVideo({ id, title, artist, thumbnail, duration, category_id: '10', language: null });
      const { room } = wake({ pendingSuggestions: [waiting(31), nameless(waiting(2))] }, {});
      await room.rehydrateVisibleMetadata();
      assert.deepEqual(room.state.pendingSuggestions, [waiting(31)]);
    });

    it('and for the songs the library shows; one that is gone leaves it for good', async () => {
      const played = (n, days) => nameless({ videoId: videoId(n), playedAt: NOW - days * DAY_MS });
      const [unseen, last, gone, moved] = [played(1, 28.1), played(2, 27.9), played(3, 5), played(4, 1)];
      const { room, asked } = wake({}, { [last.videoId]: fresh(2), [moved.videoId]: { ...fresh(4), videoId: 'am:song:4' } });
      const guest = socket(null);
      room.clients.add(guest);
      room.state.history = [unseen, last, gone, moved];
      for (const track of room.state.history) db.addToRoomHistory(room.id, track);
      await room.rehydrateVisibleMetadata();

      assert.deepEqual(asked, [[last, gone, moved].map((track) => track.videoId)], 'the library no longer shows the first one');
      // The id stays the one room_history has, where Apple now knows another.
      const history = [unseen, { ...last, ...fresh(2) }, { ...moved, ...fresh(4) }];
      assert.deepEqual(room.state.history, history);
      assert.deepEqual(guest.sent, [{ type: 'state_delta', payload: { history: history.map(shown) } }]);
      assert.deepEqual(db.getRoomHistory(room.id).map((track) => track.videoId), [1, 2, 4].map(videoId));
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

    it('what could not be checked stays, and a join a minute later asks again', async (t) => {
      t.mock.timers.enable({ apis: ['Date'], now: NOW });
      const { room, asked } = wake({ bannedVideos: [nameless(ban(2, 1234))] }, { [videoId(2)]: null });
      await room.rehydrateVisibleMetadata();
      await room.rehydrateVisibleMetadata();
      assert.equal(asked.length, 1);
      t.mock.timers.tick(60 * 1000);
      await room.rehydrateVisibleMetadata();
      assert.deepEqual(room.state.bannedVideos, [nameless(ban(2, 1234))]);
      assert.equal(asked.length, 2);
    });

    it('an answer without any of several videos deletes nothing', async (t) => {
      const songs = Array.from({ length: 4 }, (_, n) => nameless({ videoId: videoId(n + 1), playedAt: NOW - DAY_MS }));
      const left = async (count, answer) => {
        const room = load(newRoomId());
        room.apiKey = 'test-key';
        room.state.history = songs.slice(0, count);
        for (const song of room.state.history) db.addToRoomHistory(room.id, song);
        t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => answer }));
        await room.rehydrateVisibleMetadata();
        assert.equal(db.getRoomHistory(room.id).length, room.state.history.length);
        return room.state.history.length;
      };
      db.upsertVideo({ ...fresh(9), id: videoId(9), category_id: '10', language: null });
      assert.equal(await left(3, { items: [] }), 3, 'not even the one it confirmed last is there (youtube-witnesses.js)');
      raw.prepare('UPDATE videos SET checked = 0').run();
      assert.equal(await left(4, { items: [] }), 4);
      assert.equal(await left(3, { items: [] }), 0, 'so few may all be gone, with none to compare');
      assert.equal(await left(1, {}), 1, 'an answer without a list says nothing');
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
