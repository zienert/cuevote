// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// JOIN_ROOM for password-protected rooms, end to end: the real server in a
// child process with a throwaway DB (helpers/server.js). Most rooms here are
// hashed at bcrypt's lowest cost, so the tests count bcrypt calls instead of
// waiting on them; the stored hash, not the server, sets the cost of a check.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const bcrypt = require('bcryptjs');
const { makeWorkDir, startServer, connect, request, joinRoom, waitFor } = require('./helpers/server');

const OWNER = { id: 'owner-sub', email: 'owner@example.test', name: 'Room Owner', picture: '' };
const OWNER_TOKEN = 'f'.repeat(64);
const LEAVER = { id: 'leaver-sub', email: 'leaver@example.test', name: 'Leaving Owner', picture: '' };
const LEAVER_TOKEN = 'e'.repeat(64);
const RIGHT = 'party-4711';
const wrong = (n) => `wrong-guess-${n}`;

const ROOM = 'pw-room-main';
const ROOM_V6 = 'pw-room-v6';
const ROOM_BURST = 'pw-room-burst';
const ROOM_SLOW = 'pw-room-slow';
const ROOM_CROWD = 'pw-room-crowd';
const ROOM_KNOWN = 'pw-room-known';
const ROOM_NEXT_DOOR = 'pw-room-next-door';
const ROOM_LEFT = 'pw-room-left';
const ROOM_MANY = 'pw-room-many';
const ROOM_GONE = 'pw-room-gone';
const OPEN_ROOM = 'open-room';

const track = (n) => ({
  id: `t-${n}`, videoId: `vid${String(n).padStart(8, '0')}`, title: `Song ${n}`, artist: 'Artist',
  thumbnail: '', duration: 4, score: 0, voters: {}, suggestedBy: OWNER.id, suggestedByUsername: OWNER.name,
});

const codes = (replies) => replies.reduce((count, r) => ({ ...count, [r.code || r.type]: (count[r.code || r.type] || 0) + 1 }), {});

describe('JOIN_ROOM with a room password', () => {
  let dir;
  let server;
  const sockets = [];

  const open = async (ip) => {
    const ws = await connect(server.port, { ip });
    sockets.push(ws);
    return ws;
  };

  // One socket per address, at most 50 connecting at a time: macOS queues at
  // most 128 connections a server has not accepted yet.
  const openAll = async (ips) => {
    const opened = [];
    for (let i = 0; i < ips.length; i += 50) opened.push(...await Promise.all(ips.slice(i, i + 50).map(open)));
    return opened;
  };

  // A room's lobby entry, which says whether the room is loaded and running.
  const lobbyEntry = async (roomId, type) => {
    const ws = await open('192.0.2.250');
    const list = await request(ws, { type: 'LIST_ROOMS', payload: { type } }, (m) => m.type === 'ROOM_LIST');
    ws.close();
    return list.payload.find((r) => r.id === roomId);
  };

  const woken = (roomId) => server.logLines().some(
    (line) => typeof line.msg === 'string' && line.msg.startsWith('Waking up idle room') && line.msg.includes(`(${roomId})`),
  );

  before(async () => {
    dir = makeWorkDir();
    const cwd = process.cwd();
    process.chdir(dir); // db.js opens ./cuevote.db
    const db = require('../db');
    process.chdir(cwd);

    db.upsertUser(OWNER);
    db.createSession(OWNER_TOKEN, OWNER.id, Math.floor(Date.now() / 1000) + 3600);
    const room = (id, password, isPublic = 0) => db.createRoom({
      id, name: id, description: 'test', owner_id: OWNER.id, color: 'from-gray-700 to-black', is_public: isPublic, password,
    });
    const cheap = bcrypt.hashSync(RIGHT, 4);
    room(ROOM, cheap);
    room(ROOM_V6, cheap);
    room(ROOM_BURST, cheap);
    room(ROOM_KNOWN, cheap);
    room(ROOM_NEXT_DOOR, cheap);
    // Full cost: the check takes long enough for the client to move on, and
    // for a crowd to arrive while it runs.
    room(ROOM_SLOW, bcrypt.hashSync(RIGHT, 10));
    room(ROOM_CROWD, bcrypt.hashSync(RIGHT, 10));
    room(ROOM_LEFT, bcrypt.hashSync(RIGHT, 10));
    room(ROOM_MANY, bcrypt.hashSync(RIGHT, 10));
    room(OPEN_ROOM, null, 1);
    // Above full cost: bcryptjs lets other messages in at least once per check.
    db.upsertUser(LEAVER);
    db.createSession(LEAVER_TOKEN, LEAVER.id, Math.floor(Date.now() / 1000) + 3600);
    db.createRoom({
      id: ROOM_GONE, name: ROOM_GONE, description: 'test', owner_id: LEAVER.id, color: 'from-gray-700 to-black', is_public: 0, password: bcrypt.hashSync(RIGHT, 13),
    });
    // As a room is left when everybody walked out mid-song: saved as playing,
    // so waking it would play the queue to nobody.
    db.saveRoomState(ROOM, { queue: [track(0), track(1)], currentTrack: track(0), progress: 1, isPlaying: true });

    server = await startServer({ cwd: dir });
  });

  after(async () => {
    for (const ws of sockets) ws.terminate();
    if (server) await server.stop();
    // The test's own connection to the DB stays open until the process ends,
    // which is fine for unlinking on macOS and Linux.
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('refuses the 21st wrong password from one network without running bcrypt', async () => {
    const attacker = await open('203.0.113.10');
    const checksBefore = server.passwordChecks();
    for (let i = 1; i <= 20; i++) {
      const reply = await joinRoom(attacker, ROOM, wrong(i));
      assert.equal(reply.code, 'PASSWORD_REQUIRED', `attempt ${i}`);
    }
    assert.equal(server.passwordChecks() - checksBefore, 20);

    const next = await joinRoom(attacker, ROOM, wrong(21));
    assert.equal(next.type, 'error');
    assert.equal(next.code, 'RATE_LIMITED');
    assert.ok(Number.isInteger(next.retryAfter) && next.retryAfter >= 1 && next.retryAfter <= 3, `retryAfter ${next.retryAfter}`);
    assert.equal(server.passwordChecks() - checksBefore, 20, 'the 21st attempt never reached bcrypt');

    const right = await joinRoom(attacker, ROOM, RIGHT);
    assert.equal(right.code, 'RATE_LIMITED', 'over budget, the answer says nothing about the password');
    assert.equal(server.passwordChecks() - checksBefore, 20);
  });

  it('does not wake the room for a wrong password, or for none', async () => {
    const stranger = await open('203.0.113.11');
    assert.equal((await joinRoom(stranger, ROOM)).code, 'PASSWORD_REQUIRED');
    assert.equal((await joinRoom(stranger, ROOM.toUpperCase(), wrong(22))).code, 'PASSWORD_REQUIRED');

    assert.equal((await lobbyEntry(ROOM, 'private')).isActive, false, 'the room is still asleep');
    assert.equal(woken(ROOM), false);
  });

  it('lets the right password in from another network', async () => {
    const guest = await open('198.51.100.20');
    const checksBefore = server.passwordChecks();
    const reply = await joinRoom(guest, ROOM, RIGHT);
    assert.equal(reply.type, 'state');
    assert.equal(reply.payload.roomId, ROOM);
    assert.equal(server.passwordChecks() - checksBefore, 1);

    const entry = await lobbyEntry(ROOM, 'private');
    assert.equal(entry.isActive, true, 'with someone let in, the room runs');
    assert.equal(entry.listeners, 1);
    assert.equal(woken(ROOM), true);
  });

  it('lets the owner in without a password, even from a network over its budget', async () => {
    const owner = await open('203.0.113.10');
    const login = await request(owner, { type: 'RESUME_SESSION', payload: { token: OWNER_TOKEN } }, (m) => m.type === 'LOGIN_SUCCESS' || m.type === 'SESSION_INVALID');
    assert.equal(login.type, 'LOGIN_SUCCESS');
    const checksBefore = server.passwordChecks();
    const reply = await joinRoom(owner, ROOM);
    assert.equal(reply.type, 'state');
    assert.equal(server.passwordChecks() - checksBefore, 0);
  });

  it('counts all addresses of one IPv6 /48 as one network, over its /64s', async () => {
    // Two /64s of one /48 take turns and share its 20 new passwords.
    for (let i = 1; i <= 20; i++) {
      const ws = await open(`2001:db8:5:${i % 2 ? 6 : 7}::${i}`);
      assert.equal((await joinRoom(ws, ROOM_V6, wrong(i))).code, 'PASSWORD_REQUIRED', `attempt ${i}`);
    }
    for (const address of ['2001:db8:5:6:ffff::99', '2001:db8:5:7::99', '2001:db8:5:ffff::1']) {
      const sameNetwork = await open(address);
      assert.equal((await joinRoom(sameNetwork, ROOM_V6, wrong(21))).code, 'RATE_LIMITED', address);
    }

    const nextNetwork = await open('2001:db8:6::1');
    assert.equal((await joinRoom(nextNetwork, ROOM_V6, RIGHT)).type, 'state', 'the next /48 has a budget of its own');
  });

  it('runs bcrypt 20 times for 30 new wrong passwords arriving at once from one network', async () => {
    const crowd = await Promise.all(Array.from({ length: 30 }, () => open('203.0.113.30')));
    const checksBefore = server.passwordChecks();
    const replies = await Promise.all(crowd.map((ws, i) => joinRoom(ws, ROOM_BURST, wrong(i))));
    assert.equal(server.passwordChecks() - checksBefore, 20, 'a token for each, before bcrypt');
    assert.deepEqual(codes(replies), { PASSWORD_REQUIRED: 20, RATE_LIMITED: 10 });
  });

  it('lets 200 guests behind one router in at once, typos and all', async () => {
    const VENUE = '198.51.100.70';
    const guests = await openAll(Array(200).fill(VENUE));
    const typos = await openAll(Array(10).fill(VENUE));
    const checksBefore = server.passwordChecks();
    const replies = await Promise.all([
      ...guests.map((ws) => joinRoom(ws, ROOM_CROWD, RIGHT)),
      ...typos.map((ws) => joinRoom(ws, ROOM_CROWD, `${RIGHT}x`)),
    ]);
    assert.deepEqual(codes(replies.slice(0, 200)), { state: 200 }, 'everybody who knows the password gets in');
    assert.deepEqual(codes(replies.slice(200)), { PASSWORD_REQUIRED: 10 });
    // The typo needs no check of its own when it comes after the right
    // password's check has ended: the right password answers it then.
    const checks = server.passwordChecks() - checksBefore;
    assert.ok(checks >= 1 && checks <= 2, `one check for the right password, at most one for the typo, saw ${checks}`);

    // They all come back at once, as after a Wi-Fi drop: nobody is turned
    // away, and nobody waits for bcrypt.
    for (const ws of guests) ws.terminate();
    const back = await openAll(Array(200).fill(VENUE));
    const checksAfter = server.passwordChecks();
    const again = await Promise.all(back.map((ws) => joinRoom(ws, ROOM_CROWD, RIGHT)));
    assert.deepEqual(codes(again), { state: 200 });
    assert.equal(server.passwordChecks(), checksAfter);

    // The ten identical typos cost the network one of its 20 new passwords.
    const guest = await open(VENUE);
    for (let i = 1; i <= 19; i++) assert.equal((await joinRoom(guest, ROOM_CROWD, wrong(500 + i))).code, 'PASSWORD_REQUIRED', `guess ${i}`);
    assert.equal((await joinRoom(guest, ROOM_CROWD, wrong(520))).code, 'RATE_LIMITED');
  });

  it('lets 200 guests on 200 networks in at once', async () => {
    // One IPv6 /48 each: the room password guard counts IPv6 by its /48.
    const guests = await openAll(Array.from({ length: 200 }, (_, i) => `2001:db8:${(0x200 + i).toString(16)}::1`));
    const checksBefore = server.passwordChecks();
    const replies = await Promise.all(guests.map((ws) => joinRoom(ws, ROOM_MANY, RIGHT)));
    assert.deepEqual(codes(replies), { state: 200 });
    assert.equal(server.passwordChecks() - checksBefore, 1, 'one check for all of them');
  });

  it('makes a stranger on the network of guests who got in pay for every password, the right one too', async () => {
    const VENUE = '198.51.100.80';
    const guests = await Promise.all(Array.from({ length: 3 }, () => open(VENUE)));
    const checksBefore = server.passwordChecks();
    for (const ws of guests) assert.equal((await joinRoom(ws, ROOM_KNOWN, RIGHT)).type, 'state');
    assert.equal(server.passwordChecks() - checksBefore, 1);

    // Someone else on the same network: 20 new passwords a minute, then the
    // same answer for every password.
    const stranger = await open(VENUE);
    for (let i = 1; i <= 20; i++) {
      assert.equal((await joinRoom(stranger, ROOM_KNOWN, wrong(100 + i))).code, 'PASSWORD_REQUIRED', `guess ${i}`);
    }
    const wrongOne = await joinRoom(stranger, ROOM_KNOWN, wrong(121));
    const rightOne = await joinRoom(stranger, ROOM_KNOWN, RIGHT);
    assert.equal(wrongOne.code, 'RATE_LIMITED');
    assert.equal(rightOne.code, 'RATE_LIMITED', 'the right password is refused like any other');
    assert.ok(Math.abs(rightOne.retryAfter - wrongOne.retryAfter) <= 1);
    assert.equal(server.passwordChecks() - checksBefore, 1, 'the known right password answered every guess');

    // While it lasts, a new guest on that network waits too. The guests
    // inside stay in.
    assert.equal((await joinRoom(await open(VENUE), ROOM_KNOWN, RIGHT)).code, 'RATE_LIMITED');
    assert.equal((await lobbyEntry(ROOM_KNOWN, 'private')).listeners, 3);

    // Guessing at this room leaves the network's budget for another alone.
    const neighbour = await open(VENUE);
    assert.equal((await joinRoom(neighbour, ROOM_NEXT_DOOR, wrong(130))).code, 'PASSWORD_REQUIRED');
    assert.equal((await joinRoom(neighbour, ROOM_NEXT_DOOR, RIGHT)).type, 'state');
  });

  it('lets the same typo from one network cost one new password', async () => {
    const guest = await open('198.51.100.82');
    const checksBefore = server.passwordChecks();
    for (let i = 0; i < 25; i++) assert.equal((await joinRoom(guest, ROOM_KNOWN, `${RIGHT}x`)).code, 'PASSWORD_REQUIRED');
    assert.equal(server.passwordChecks() - checksBefore, 0, 'the known right password answered it');
    for (let i = 1; i <= 19; i++) assert.equal((await joinRoom(guest, ROOM_KNOWN, wrong(200 + i))).code, 'PASSWORD_REQUIRED');
    assert.equal((await joinRoom(guest, ROOM_KNOWN, wrong(220))).code, 'RATE_LIMITED', '19 left after the typo');
  });

  it('drops a join the client moved on from while its password was being checked', async () => {
    const ws = await open('198.51.100.40');
    const received = [];
    ws.on('message', (data) => received.push(JSON.parse(data)));
    const { compare: compares, 'compare:done': done } = server.bcryptCalls();

    // Both in one write, so the server reads them together: the first is
    // still being checked when the second arrives.
    ws._socket.cork();
    ws.send(JSON.stringify({ type: 'JOIN_ROOM', payload: { roomId: ROOM_SLOW, password: RIGHT } }));
    const joined = joinRoom(ws, OPEN_ROOM);
    ws._socket.uncork();
    const reply = await joined;
    assert.equal(reply.type, 'state');
    assert.equal(reply.payload.roomId, OPEN_ROOM);

    // The first check never runs when the second join comes in before its
    // turn; otherwise it finishes, and its answer is dropped.
    await waitFor(() => server.bcryptCalls()['compare:done'] - done === server.bcryptCalls().compare - compares, { what: 'no check under way' });
    // Whatever that check caused has reached this socket before its PONG.
    await request(ws, { type: 'PING' }, (m) => m.type === 'PONG');

    assert.ok(!received.some((m) => m.type === 'state' && m.payload.roomId === ROOM_SLOW), 'no state from the room it left');
    assert.ok(!received.some((m) => m.type === 'error'), 'no answer to the dropped join');
    assert.equal((await lobbyEntry(ROOM_SLOW, 'private')).isActive, false, 'the room it left was not woken');
    assert.equal((await lobbyEntry(OPEN_ROOM, 'public')).listeners, 1);
  });

  it('says the room is gone when it is deleted while a password for it is being checked', async () => {
    const owner = await open('198.51.100.45');
    await request(owner, { type: 'RESUME_SESSION', payload: { token: LEAVER_TOKEN } }, (m) => m.type === 'LOGIN_SUCCESS');
    const guest = await open('198.51.100.46');
    const { compare: compares, 'compare:done': done } = server.bcryptCalls();
    const joined = joinRoom(guest, ROOM_GONE, RIGHT);
    await waitFor(() => server.bcryptCalls().compare > compares, { what: 'the check to start' });
    assert.equal(server.bcryptCalls()['compare:done'], done, 'the check is still running');
    owner.send(JSON.stringify({ type: 'DELETE_ACCOUNT', payload: {} }));

    const reply = await joined;
    assert.equal(reply.code, 'ROOM_NOT_FOUND', 'the right password for a room that no longer exists');
    assert.equal(server.bcryptCalls()['compare:done'], done + 1);
    assert.equal(await lobbyEntry(ROOM_GONE, 'private'), undefined);
    // The server goes on.
    assert.equal((await joinRoom(guest, OPEN_ROOM)).type, 'state');
  });

  it('charges a network for a check it walked away from', async () => {
    const NET = '203.0.113.90';
    const ws = await open(NET);
    // A new password, and at once another room, in one write: the check is
    // dropped before bcrypt, or its answer is.
    ws._socket.cork();
    ws.send(JSON.stringify({ type: 'JOIN_ROOM', payload: { roomId: ROOM_LEFT, password: wrong(300) } }));
    const joined = joinRoom(ws, OPEN_ROOM);
    ws._socket.uncork();
    assert.equal((await joined).type, 'state');
    await waitFor(() => server.bcryptCalls()['compare:done'] === server.bcryptCalls().compare, { what: 'no check under way' });
    ws.terminate();

    // The network paid for it: 19 new passwords are left this minute.
    const next = await open(NET);
    for (let i = 1; i <= 19; i++) assert.equal((await joinRoom(next, ROOM_LEFT, wrong(300 + i))).code, 'PASSWORD_REQUIRED', `guess ${i}`);
    assert.equal((await joinRoom(next, ROOM_LEFT, wrong(320))).code, 'RATE_LIMITED');
  });

  it('creates a room whose password then works', async () => {
    const owner = await open('198.51.100.50');
    await request(owner, { type: 'RESUME_SESSION', payload: { token: OWNER_TOKEN } }, (m) => m.type === 'LOGIN_SUCCESS');
    const hashesBefore = server.bcryptCalls().hash;
    const created = await request(
      owner,
      { type: 'CREATE_ROOM', payload: { name: 'Fresh Party', isPrivate: true, password: 'fresh-pw-123' } },
      (m) => m.type === 'ROOM_CREATED' || m.type === 'error',
    );
    assert.equal(created.type, 'ROOM_CREATED');
    assert.ok(!('password' in created.payload), 'the hash stays on the server');
    assert.equal(server.bcryptCalls().hash - hashesBefore, 1, 'hashed once, asynchronously');
    assert.equal(server.bcryptCalls().hashSync, 0);

    const guest = await open('198.51.100.60');
    const checksBefore = server.passwordChecks();
    assert.equal((await joinRoom(guest, created.payload.id, 'not-it')).code, 'PASSWORD_REQUIRED');
    assert.equal((await joinRoom(guest, created.payload.id, 'fresh-pw-123')).type, 'state');
    assert.equal(server.passwordChecks() - checksBefore, 0, 'the password the owner set answers both without bcrypt');
  });

  it('logs wrong passwords and refusals with room and network, never a password', async () => {
    const lines = server.logLines();
    const wrongs = lines.filter((line) => line.event === 'room_password_wrong');
    assert.ok(wrongs.some((line) => line.roomId === ROOM && line.netKey === '203.0.113.10'));
    // The logs name the /64, also where the budget counts the /48.
    assert.ok(wrongs.some((line) => line.roomId === ROOM_V6 && line.netKey === '2001:db8:5:6::/64'));
    assert.ok(wrongs.some((line) => line.roomId === ROOM_V6 && line.netKey === '2001:db8:5:7::/64'));
    assert.ok(wrongs.every((line) => line.level === 'warn'));

    const refusals = lines.filter((line) => line.event === 'room_password_limited');
    const mainRefusals = refusals.filter((line) => line.roomId === ROOM && line.netKey === '203.0.113.10');
    assert.equal(mainRefusals.length, 1, 'a run of refusals is logged once');
    assert.ok(mainRefusals[0].retryAfter >= 1);

    const output = server.output();
    for (const secret of [RIGHT, 'fresh-pw-123', 'not-it', wrong(1), wrong(6)]) {
      assert.ok(!output.includes(secret), `"${secret}" is not in the log`);
    }
    assert.equal(server.bcryptCalls().compareSync, 0, 'no synchronous bcrypt left');
  });

  // Last, as it restarts the server: the restarted one knows no password and
  // no budget yet.
  it('lets 200 guests behind one router back in at once after a restart', async () => {
    await server.stop();
    server = await startServer({ cwd: dir });
    const guests = await openAll(Array(200).fill('198.51.100.70'));
    const replies = await Promise.all(guests.map((ws) => joinRoom(ws, ROOM_CROWD, RIGHT)));
    assert.deepEqual(codes(replies), { state: 200 });
    assert.equal(server.passwordChecks(), 1, 'one check, which the others wait for');
  });
});
