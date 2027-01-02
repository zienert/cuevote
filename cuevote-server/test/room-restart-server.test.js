// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// A restart as in production: the real server in a child process
// (helpers/server.js) with a made-up YouTube, stopped with SIGTERM and started
// again on the same database. What a room keeps in detail is in
// room-restart.test.js.

const { describe, it, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const Database = require('better-sqlite3');
const { makeWorkDir, freePort, startServer, connect, request, joinRoom, waitFor } = require('./helpers/server');

const ADMIN_TOKEN = 'admin-token-for-the-restart-tests';
const OWNER = { id: 'owner-sub', email: 'owner@example.test', name: 'Room Owner', picture: '', token: 'restart-owner-session' };
const MEMBER = { id: 'member-sub', email: 'member@example.test', name: 'Room Member', picture: '', token: 'restart-member-session' };
const LEAVER = { id: 'leaver-sub', email: 'leaver@example.test', name: 'Leaving Member', picture: '', token: 'restart-leaver-session' };
const [BANNED, APPROVED, WAITING, NEW] = ['bannedVideo', 'approvedVid', 'waitingVide', 'newVideo001'];

const DAY_MS = 24 * 60 * 60 * 1000;

// A suggestion of `by` that waits for approval, as it is saved.
const waiting = (videoId, by, more = {}) => ({
  id: `s-${videoId}`, videoId, title: 'Song', artist: 'Artist', thumbnail: '', duration: 200, score: 0, voters: {},
  suggestedBy: by.id, suggestedByUsername: by.name, suggestedAt: Date.now(), ...more,
});

// A party's settings. They leave room for the suggestions below.
const SETTINGS = {
  suggestionsEnabled: true, musicOnly: true, maxDuration: 300, allowPrelisten: false, ownerBypass: false,
  ownerQueueBypass: true, votesEnabled: false, smartQueue: false, ownerPopups: false, playlistViewMode: true,
  maxQueueSize: 20, suggestionMode: 'manual', duplicateCooldown: 0, autoApproveKnown: true,
  autoRefill: false, captionsEnabled: true, requireLogin: false,
};

// Each test fails after this instead of waiting for ever (account-deletion.test.js).
const TIME_LIMIT = { timeout: 90_000 };

describe('a room over a restart of the server', () => {
  let dir;
  let db;
  let raw; // a second connection: db.js exposes no SQL
  let server;
  let adminPort;
  let sockets = [];

  before(() => {
    dir = makeWorkDir();
    const cwd = process.cwd();
    process.chdir(dir); // db.js opens ./cuevote.db
    db = require('../db');
    raw = new Database('cuevote.db');
    process.chdir(cwd);
    for (const person of [OWNER, MEMBER, LEAVER]) signUp(person);
  });

  function signUp({ token, ...user }) {
    db.upsertUser(user);
    db.createSession(token, user.id, Math.floor(Date.now() / 1000) + 3600);
  }

  afterEach(async () => {
    for (const ws of sockets) ws.terminate();
    sockets = [];
    if (server) await server.stop();
  });

  after(() => {
    raw.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const createRoom = (id) => db.createRoom({
    id, name: id, description: 'test', owner_id: OWNER.id, color: 'from-gray-700 to-black', is_public: 1, password: null,
  });

  async function start({ preload } = {}) {
    adminPort = await freePort();
    server = await startServer({
      cwd: dir, env: { YOUTUBE_API_KEY: 'test-key', ADMIN_TOKEN, ADMIN_PORT: String(adminPort) }, preload,
    });
  }

  // Somebody in the room, as an account or else as a new guest, and what
  // their client holds: a state replaces, a delta is merged in.
  async function enter(roomId, account) {
    const ws = await connect(server.port, { ip: `198.51.100.${sockets.length + 1}` });
    sockets.push(ws);
    const person = { ws, state: null };
    ws.on('message', (data) => {
      const { type, payload } = JSON.parse(data);
      if (type === 'state') person.state = payload;
      else if (type === 'state_delta') person.state = { ...person.state, ...payload };
    });
    if (account) await request(ws, { type: 'RESUME_SESSION', payload: { token: account.token } }, (m) => m.type === 'LOGIN_SUCCESS');
    else await request(ws, { type: 'GUEST_SESSION', payload: {} }, (m) => m.type === 'GUEST_SESSION_OK');
    assert.equal((await joinRoom(ws, roomId)).type, 'state');
    return person;
  }

  // Resolves with what the server answers: added, submitted for review, or why not.
  const suggest = async ({ ws }, videoId) => (await request(
    ws, { type: 'SUGGEST_SONG', payload: { query: `https://youtu.be/${videoId}` } }, (m) => ['success', 'info', 'error'].includes(m.type),
  )).message;

  const admin = (method, urlPath) => new Promise((resolve, reject) => {
    http.request({
      host: '127.0.0.1', port: adminPort, method, path: urlPath, agent: false, headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
    }, async (res) => {
      let body = '';
      for await (const chunk of res) body += chunk;
      resolve(JSON.parse(body));
    }).on('error', reject).end();
  });
  // What the admin API tells of a room.
  const adminView = (roomId) => admin('GET', `/admin/rooms/${roomId}`);

  it('is as its owner and a guest left it', TIME_LIMIT, async () => {
    const roomId = 'restarted-room';
    createRoom(roomId);
    await start();
    const owner = await enter(roomId, OWNER);
    const send = (type, payload) => owner.ws.send(JSON.stringify({ type, payload }));
    send('UPDATE_SETTINGS', SETTINGS);
    await waitFor(() => owner.state.suggestionMode === 'manual', { what: 'the settings' });

    const guest = await enter(roomId);
    assert.equal(await suggest(await enter(roomId, MEMBER), WAITING), 'Submitted');
    assert.equal(await suggest(guest, BANNED), 'Submitted');
    assert.equal(await suggest(await enter(roomId), APPROVED), 'Submitted');
    await waitFor(() => owner.state.pendingSuggestions.length === 3, { what: 'the suggestions' });
    const trackId = (videoId) => owner.state.pendingSuggestions.find((t) => t.videoId === videoId).id;
    send('BAN_SUGGESTION', { trackId: trackId(BANNED) });
    send('APPROVE_SUGGESTION', { trackId: trackId(APPROVED) });

    const kept = ({ state }) => ({
      settings: Object.fromEntries(Object.keys(SETTINGS).map((name) => [name, state[name]])),
      waiting: state.pendingSuggestions,
      banned: state.bannedVideos,
    });
    await waitFor(() => owner.state.pendingSuggestions.length === 1 && owner.state.bannedVideos.length === 1, { what: 'the ban and the approval' });
    const left = { owner: kept(owner), guest: kept(guest) };
    assert.deepEqual(left.owner.settings, SETTINGS);
    assert.deepEqual([left.owner.waiting[0].videoId, left.owner.banned[0].videoId], [WAITING, BANNED]);
    assert.deepEqual([left.guest.waiting, left.guest.banned], [undefined, undefined], 'the owner alone is sent what waits and what is banned');

    await server.stop();
    await start();

    // The room sleeps until somebody joins: the admin sees what was saved.
    await waitFor(() => adminView(roomId).then(() => true, () => false), { what: 'the admin API' });
    const { active, snapshot } = await adminView(roomId);
    assert.equal(active, false);
    assert.equal(snapshot.pendingSuggestions[0].suggestedByUsername, MEMBER.name);
    assert.equal(JSON.stringify(snapshot).includes(MEMBER.id), false, 'no account id leaves the server');

    const back = { owner: kept(await enter(roomId, OWNER)), guest: kept(await enter(roomId)) };
    assert.deepEqual(back, left);

    // One guest each: a guest waits 5 s between two suggestions.
    assert.equal(await suggest(await enter(roomId), BANNED), 'This video has been banned from this channel.');
    assert.equal(await suggest(await enter(roomId), APPROVED), 'Added', 'approved before');
    assert.equal(await suggest(await enter(roomId), NEW), 'Submitted');
  });

  it('stays asleep while the database cannot be read, and asks whoever joins to come again', TIME_LIMIT, async () => {
    const roomId = 'unread-room';
    db.createRoom({
      id: roomId, name: roomId, description: 'test', owner_id: OWNER.id, color: 'from-gray-700 to-black', is_public: 0, password: null,
    });
    db.saveRoomState(roomId, { suggestionMode: 'manual', pendingSuggestions: [waiting(WAITING, MEMBER)] });
    const items = [{ videoId: NEW, start: 0, end: null }];
    db.saveRoomProgramme({
      room_id: roomId, id: 'planned-block', title: 'Block', starts_at: Date.now() + DAY_MS, items_json: JSON.stringify(items),
      lengths_json: null, ended_at: null, region: null,
    });

    await start({ preload: [path.join(__dirname, 'helpers', 'failing-wake.js')] });
    const ws = await connect(server.port);
    sockets.push(ws);
    await request(ws, { type: 'RESUME_SESSION', payload: { token: OWNER.token } }, (m) => m.type === 'LOGIN_SUCCESS');
    for (const unread of ['room', 'history', 'state', 'programme']) {
      const { code, roomId: asked, retryAfter } = await joinRoom(ws, roomId);
      assert.deepEqual([code, asked, retryAfter], ['SERVER_BUSY', roomId, 1], unread);
    }
    const { payload } = await joinRoom(ws, roomId);
    assert.equal(payload.suggestionMode, 'manual');
    assert.deepEqual(payload.pendingSuggestions.map((t) => t.videoId), [WAITING]);
    assert.equal(payload.programme.id, 'planned-block');

    // A room that is gone is another answer, for good. Both name the room.
    const gone = await joinRoom(ws, 'no-such-room');
    assert.deepEqual([gone.code, gone.roomId], ['ROOM_NOT_FOUND', 'no-such-room']);
  });

  it('is where its block is by then for whoever wakes it, not where it was when it stopped', TIME_LIMIT, async () => {
    const block = { id: 'running-block', videoId: NEW };
    const song = { id: 'q-1', videoId: APPROVED, title: 'Song', artist: 'Artist', thumbnail: '', duration: 200, score: 0, voters: {} };
    const entry = { ...song, id: `p:${block.id}:0:${NEW}`, programmeId: block.id, videoId: NEW, start: 0, end: 600, duration: 600 };
    // A deploy saves the entry where it was, a crash may leave the song before it.
    const rooms = { 'deployed-room': [entry, 10], 'crashed-room': [song, 30] };
    for (const [id, [currentTrack, progress]] of Object.entries(rooms)) {
      db.createRoom({
        id, name: id, description: 'test', owner_id: OWNER.id, color: 'from-gray-700 to-black', is_public: 0, password: null,
      });
      db.saveRoomState(id, { currentTrack, progress, isPlaying: true });
      db.saveRoomProgramme({
        room_id: id, id: block.id, title: 'Block', starts_at: Date.now() - 60_000, items_json: JSON.stringify([{ videoId: NEW, start: 0, end: null }]),
        lengths_json: JSON.stringify([600]), ended_at: null, region: null,
      });
    }
    await start();
    for (const id of Object.keys(rooms)) {
      const ws = await connect(server.port);
      sockets.push(ws);
      const { payload } = await joinRoom(ws, id);
      assert.deepEqual([payload.currentTrack.id, payload.isPlaying], [entry.id, true], id);
      assert.ok(payload.progress >= 60 && payload.progress < 80, `${id}: ${payload.progress}`);
    }
  });

  it('gets the titles of its bans back on the first join after 28 days; what waited that long has ended', TIME_LIMIT, async () => {
    const [dormant, busy] = ['dormant-room', 'busy-room'];
    const old = { title: 'Old Title', artist: 'Old Artist', thumbnail: 'https://i.ytimg.com/old.jpg' };
    const long = waiting(WAITING, MEMBER, { suggestedAt: Date.now() - 28 * DAY_MS });
    // Straight into the table: saving a room would clean the state by itself.
    const put = (id, days, state) => {
      createRoom(id);
      raw.prepare('INSERT INTO room_state (room_id, state_json, saved_at) VALUES (?, ?, unixepoch() - ?)').run(id, JSON.stringify(state), days * 24 * 60 * 60);
    };
    put(dormant, 29, { pendingSuggestions: [long], bannedVideos: [{ videoId: BANNED, ...old, bannedAt: Date.now() - 29 * DAY_MS }] });
    put(busy, 0, { pendingSuggestions: [long, waiting(NEW, MEMBER)], bannedVideos: [] });

    await start(); // runs the daily clean-up, in the worker
    const lists = ({ pendingSuggestions, bannedVideos }) => [pendingSuggestions.map((t) => t.videoId), bannedVideos.map((b) => [b.videoId, b.title])];
    const saved = (id) => raw.prepare('SELECT state_json FROM room_state WHERE room_id = ?').pluck().get(id);
    await waitFor(() => !saved(dormant).includes('Old') && !saved(busy).includes(WAITING), { what: 'the clean-up' });
    assert.deepEqual(lists(JSON.parse(saved(dormant))), [[], [[BANNED, null]]]);
    assert.deepEqual(lists(JSON.parse(saved(busy))), [[NEW], []]);

    const owner = await enter(dormant, OWNER);
    await waitFor(() => owner.state.bannedVideos[0].title, { what: 'the title' });
    assert.deepEqual(lists(owner.state), [[], [[BANNED, `Video ${BANNED}`]]]);
  });

  // The server crashes before the room saves again: what it wrote last still
  // has everybody in it.
  it('keeps out whoever was removed or banned before it, and hides from each viewer whom they block', TIME_LIMIT, async () => {
    const [removed, barred, blocked] = ['removed', 'barred', 'blocked'].map((name) => (
      { id: `${name}-sub`, email: `${name}@example.test`, name: `Person ${name}`, picture: '', token: `restart-${name}-session` }
    ));
    for (const person of [removed, barred, blocked]) signUp(person);
    const roomId = 'guarded-room';
    createRoom(roomId);
    const people = [OWNER, removed, barred, blocked, MEMBER];
    const queue = people.map((person, n) => waiting(`queuedVide${n}`, person, { suggestedAt: undefined }));
    queue[4] = { ...queue[4], voters: { [removed.id]: 'up', [barred.id]: 'down', [blocked.id]: 'up' }, score: 1 };
    const lastSave = {
      suggestionMode: 'manual', queue, currentTrack: queue[0], isPlaying: false,
      pendingSuggestions: people.slice(1).map((person, n) => waiting(`waitingVid${n}`, person)),
    };
    db.saveRoomState(roomId, lastSave);
    const names = (list) => list.map((t) => t.suggestedByUsername);
    const allButThem = [OWNER.name, MEMBER.name, blocked.name];

    await start();
    const [owner, member, guest] = [await enter(roomId, OWNER), await enter(roomId, MEMBER), await enter(roomId)];
    assert.deepEqual(names(owner.state.pendingSuggestions), [removed, barred, blocked, MEMBER].map((p) => p.name));
    await request(owner.ws, { type: 'REMOVE_PARTICIPANT', payload: { trackId: 's-waitingVid0' } }, (m) => m.type === 'PARTICIPANT_REMOVED');
    assert.equal((await admin('POST', `/admin/users/${barred.id}/ban`)).ok, true);
    const block = ({ ws }) => request(ws, { type: 'BLOCK_USER', payload: { trackId: 's-queuedVide3' } }, (m) => m.type === 'BLOCKED');
    await block(member);
    const { payload: onItsDevice } = await block(guest);
    for (const viewer of [member, guest]) assert.deepEqual(names(viewer.state.queue), [OWNER.name, MEMBER.name]);

    await server.stop();
    db.saveRoomState(roomId, lastSave);
    await start();

    const host = await enter(roomId, OWNER);
    assert.deepEqual(names(host.state.queue), allButThem);
    assert.equal(host.state.queue[1].score, 1, 'the votes of the two are taken back, the third one counts');
    assert.deepEqual(names(host.state.pendingSuggestions), [blocked.name, MEMBER.name]);
    assert.deepEqual(names((await enter(roomId, MEMBER)).state.queue), [OWNER.name, MEMBER.name]);
    // A guest's list lives on its device, which sends it when it is back.
    const back = await enter(roomId);
    assert.deepEqual(names(back.state.queue), allButThem);
    back.ws.send(JSON.stringify({ type: 'BLOCKS_SYNC', payload: { items: [{ token: onItsDevice.token, name: onItsDevice.name }] } }));
    await waitFor(() => back.state.queue.length === 2, { what: 'the list without the person' });
    assert.equal(JSON.stringify(back.state).includes(blocked.name), false);

    // Nor do the two get in, or take part, once more.
    await assert.rejects(enter(roomId, removed), { actual: 'error', expected: 'state' });
    assert.match(await suggest(await enter(roomId, barred), NEW), /can no longer take part/);
    assert.deepEqual(names(host.state.pendingSuggestions), [blocked.name, MEMBER.name]);
  });

  it('is out of the lobby still while the reports about it wait', TIME_LIMIT, async () => {
    const [reported, other] = ['reported-room', 'other-room'];
    for (const id of [reported, other]) createRoom(id);
    const report = { kind: 'room', reason: 'hateful', target_key: `room:${reported}`, room_id: reported, reporter_established: 1 };
    for (const who of ['a', 'b', 'c']) db.insertReport({ ...report, reporter: db.reporterKey(who) });
    const lobby = async () => {
      const ws = await connect(server.port, { ip: '198.51.100.200' });
      sockets.push(ws);
      const { payload } = await request(ws, { type: 'LIST_ROOMS', payload: { type: 'public' } }, (m) => m.type === 'ROOM_LIST');
      return [reported, other].filter((id) => payload.some((room) => room.id === id));
    };
    for (let time = 0; time < 2; time++) {
      await start();
      assert.deepEqual(await lobby(), [other]);
      await server.stop();
    }
  });

  it('has nothing of a member who deleted the account before it, whether awake or asleep', TIME_LIMIT, async () => {
    const [awake, asleep] = ['awake-room', 'asleep-room'];
    for (const id of [awake, asleep]) createRoom(id);
    db.saveRoomState(awake, { suggestionMode: 'manual' });
    db.saveRoomState(asleep, { pendingSuggestions: [waiting(WAITING, LEAVER)] });
    const traces = (id) => [LEAVER.id, LEAVER.name].filter((text) => JSON.stringify(db.loadRoomState(id)).includes(text));

    await start();
    const owner = await enter(awake, OWNER);
    const leaver = await enter(awake, LEAVER);
    assert.equal(await suggest(leaver, WAITING), 'Submitted');
    await waitFor(() => owner.state.pendingSuggestions.length === 1, { what: 'the suggestion' });
    assert.equal(owner.state.pendingSuggestions[0].suggestedByUsername, LEAVER.name);
    assert.equal(traces(asleep).length, 2);
    await request(leaver.ws, { type: 'DELETE_ACCOUNT' }, (m) => m.type === 'DELETE_ACCOUNT_SUCCESS');
    await server.stop(); // saves the room that is awake
    for (const id of [awake, asleep]) assert.deepEqual(traces(id), [], id);

    await start();
    for (const id of [awake, asleep]) {
      const { state } = await enter(id, OWNER);
      assert.deepEqual(state.pendingSuggestions.map((t) => [t.videoId, t.suggestedByUsername]), [[WAITING, '[deleted]']], id);
    }
  });
});
