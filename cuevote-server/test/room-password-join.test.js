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

// Everybody here comes from one address, like the guests of a venue: nothing
// may count per address.
const VENUE = '198.51.100.70';
const GUESTS = 500;

const OWNER = { id: 'owner-sub', email: 'owner@example.test', name: 'Room Owner', picture: '' };
const OWNER_TOKEN = 'f'.repeat(64);
const LEAVER = { id: 'leaver-sub', email: 'leaver@example.test', name: 'Leaving Owner', picture: '' };
const LEAVER_TOKEN = 'e'.repeat(64);
// Guests with an account: one signs in at the party, the others sign out. And
// hosts who sign out in their own room.
const VISITORS = ['in', 'out', 'host', 'member', 'party-host', 'station'].map((name, i) => ({
  user: { id: `visitor-${name}`, email: `${name}@example.test`, name: `Signs ${name}`, picture: '' },
  token: String(i + 1).repeat(64),
}));
const RIGHT = 'party-4711';
const wrong = (n) => `wrong-guess-${n}`;

const ROOM = 'pw-room-main';
const ROOM_SLOW = 'pw-room-slow';
const ROOM_CROWD = 'pw-room-crowd';
const ROOM_GUESSED = 'pw-room-guessed';
const ROOM_NEXT_DOOR = 'pw-room-next-door';
const ROOM_GONE = 'pw-room-gone';
const ROOM_HOSTED = 'pw-room-hosted';
const ROOM_LEFT = 'pw-room-left';
const OPEN_ROOM_LEFT = 'open-room-left';
const SECOND_DEVICE = 'd'.repeat(64);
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

  const open = async () => {
    const ws = await connect(server.port, { ip: VENUE });
    sockets.push(ws);
    return ws;
  };

  // At most 50 connecting at a time: macOS queues at most 128 connections a
  // server has not accepted yet.
  const openMany = async (count) => {
    const opened = [];
    while (opened.length < count) opened.push(...await Promise.all(Array.from({ length: Math.min(50, count - opened.length) }, open)));
    return opened;
  };

  // The guest identity the app asks for on every connection; with a token,
  // the one it had before.
  const beGuest = async (ws, token) => {
    const reply = await request(ws, { type: 'GUEST_SESSION', payload: token ? { token } : {} }, (m) => m.type === 'GUEST_SESSION_OK');
    return reply.payload.guestToken;
  };

  const signIn = (ws, token) => request(ws, { type: 'RESUME_SESSION', payload: { token } }, (m) => m.type === 'LOGIN_SUCCESS');

  // A room's lobby entry, which says whether the room is loaded and running.
  const lobbyEntry = async (roomId, type) => {
    const ws = await open();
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
    for (const { user, token } of VISITORS) {
      db.upsertUser(user);
      db.createSession(token, user.id, Math.floor(Date.now() / 1000) + 3600);
    }
    const room = (id, password, { isPublic = 0, owner = OWNER } = {}) => db.createRoom({
      id, name: id, description: 'test', owner_id: owner.id, color: 'from-gray-700 to-black', is_public: isPublic, password,
    });
    const cheap = bcrypt.hashSync(RIGHT, 4);
    room(ROOM, cheap);
    room(ROOM_GUESSED, cheap);
    room(ROOM_NEXT_DOOR, cheap);
    room(ROOM_HOSTED, cheap, { owner: VISITORS[2].user });
    room(ROOM_LEFT, cheap, { owner: VISITORS[4].user });
    db.createSession(SECOND_DEVICE, VISITORS[4].user.id, Math.floor(Date.now() / 1000) + 3600);
    room(OPEN_ROOM_LEFT, null, { isPublic: 1, owner: VISITORS[5].user });
    // Full cost: the check takes long enough for the client to move on, and
    // for a crowd to arrive while it runs.
    room(ROOM_SLOW, bcrypt.hashSync(RIGHT, 10));
    room(ROOM_CROWD, bcrypt.hashSync(RIGHT, 10));
    room(OPEN_ROOM, null, { isPublic: 1 });
    // Above full cost: bcryptjs lets other messages in at least once per check.
    db.upsertUser(LEAVER);
    db.createSession(LEAVER_TOKEN, LEAVER.id, Math.floor(Date.now() / 1000) + 3600);
    room(ROOM_GONE, bcrypt.hashSync(RIGHT, 13), { owner: LEAVER });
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

  it('refuses a device its 11th wrong password in a minute without running bcrypt', async () => {
    const guesser = await open();
    const checksBefore = server.passwordChecks();
    for (let i = 1; i <= 10; i++) {
      const reply = await joinRoom(guesser, ROOM, wrong(i));
      assert.equal(reply.code, 'PASSWORD_REQUIRED', `attempt ${i}`);
    }
    assert.equal(server.passwordChecks() - checksBefore, 10);

    const next = await joinRoom(guesser, ROOM, wrong(11));
    assert.equal(next.type, 'error');
    assert.equal(next.code, 'RATE_LIMITED');
    assert.ok(Number.isInteger(next.retryAfter) && next.retryAfter >= 1 && next.retryAfter <= 6, `retryAfter ${next.retryAfter}`);
    const right = await joinRoom(guesser, ROOM, RIGHT);
    assert.equal(right.code, 'RATE_LIMITED', 'out of attempts, the answer says nothing about the password');
    assert.equal(server.passwordChecks() - checksBefore, 10, 'neither reached bcrypt');
  });

  it('does not wake the room for a wrong password, or for none', async () => {
    const stranger = await open();
    assert.equal((await joinRoom(stranger, ROOM)).code, 'PASSWORD_REQUIRED');
    assert.equal((await joinRoom(stranger, ROOM.toUpperCase(), wrong(12))).code, 'PASSWORD_REQUIRED');

    assert.equal((await lobbyEntry(ROOM, 'private')).isActive, false, 'the room is still asleep');
    assert.equal(woken(ROOM), false);
  });

  it('lets the next guest at the same address in', async () => {
    const guest = await open();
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

  it('lets the owner in without a password', async () => {
    const owner = await open();
    const login = await request(owner, { type: 'RESUME_SESSION', payload: { token: OWNER_TOKEN } }, (m) => m.type === 'LOGIN_SUCCESS' || m.type === 'SESSION_INVALID');
    assert.equal(login.type, 'LOGIN_SUCCESS');
    const checksBefore = server.passwordChecks();
    const reply = await joinRoom(owner, ROOM);
    assert.equal(reply.type, 'state');
    assert.equal(server.passwordChecks() - checksBefore, 0);
  });

  it(`lets ${GUESTS} guests behind one router in at once, typos and all`, async () => {
    const guests = await openMany(GUESTS);
    const tokens = await Promise.all(guests.map((ws) => beGuest(ws)));
    assert.equal(new Set(tokens).size, GUESTS);

    // Every fourth guest mistypes: 120 typos of their own, and five times the same.
    const typo = (i) => (i % 100 === 0 ? `${RIGHT}x` : `${RIGHT}${i}`);
    const first = await Promise.all(guests.map((ws, i) => joinRoom(ws, ROOM_CROWD, i % 4 === 0 ? typo(i) : RIGHT)));
    assert.deepEqual(codes(first), { state: GUESTS * 0.75, PASSWORD_REQUIRED: GUESTS * 0.25 }, 'nobody is turned away or told to wait');
    const second = await Promise.all(guests.filter((_, i) => i % 4 === 0).map((ws) => joinRoom(ws, ROOM_CROWD, RIGHT)));
    assert.deepEqual(codes(second), { state: GUESTS * 0.25 });
    assert.equal((await lobbyEntry(ROOM_CROWD, 'private')).listeners, GUESTS);

    // They all come back at once, as after a Wi-Fi drop.
    for (const ws of guests) ws.terminate();
    const back = await openMany(GUESTS);
    await Promise.all(back.map((ws, i) => beGuest(ws, tokens[i])));
    const checksBefore = server.passwordChecks();
    const again = await Promise.all(back.map((ws) => joinRoom(ws, ROOM_CROWD, RIGHT)));
    assert.deepEqual(codes(again), { state: GUESTS });
    assert.equal(server.passwordChecks(), checksBefore);
    for (const ws of back) ws.terminate();
  });

  it('keeps guessing at a room to its budget, and lets guests who were in back in meanwhile', async () => {
    const inside = await open();
    const token = await beGuest(inside);
    assert.equal((await joinRoom(inside, ROOM_GUESSED, RIGHT)).type, 'state');
    // Three more got in, and are somebody else to the server by now: one
    // signed in, one signed out, one had no identity yet when they joined.
    const [signsIn, signsOut] = VISITORS;
    const guestThenAccount = await open();
    await beGuest(guestThenAccount);
    const accountThenGuest = await open();
    await signIn(accountThenGuest, signsOut.token);
    const strangerThenGuest = await open();
    const changed = [guestThenAccount, accountThenGuest, strangerThenGuest];
    for (const ws of changed) assert.equal((await joinRoom(ws, ROOM_GUESSED, RIGHT)).type, 'state');
    await signIn(guestThenAccount, signsIn.token);
    accountThenGuest.send(JSON.stringify({ type: 'LOGOUT', payload: { token: signsOut.token } }));
    const guestTokens = [await beGuest(accountThenGuest), await beGuest(strangerThenGuest)];

    // 100 devices guess at once, four times each: 300 guesses get an answer,
    // and one more every 2 s.
    const guessers = await openMany(100);
    const checksBefore = server.passwordChecks();
    const replies = await Promise.all(guessers.flatMap((ws, i) => [0, 1, 2, 3].map((n) => joinRoom(ws, ROOM_GUESSED, wrong(1000 + 4 * i + n)))));
    const { PASSWORD_REQUIRED: judged, SERVER_BUSY: refused, ...others } = codes(replies);
    assert.deepEqual(others, {});
    assert.ok(judged >= 300 && judged <= 304, `${judged} guesses judged`);
    assert.equal(judged + refused, 400);
    assert.equal(server.passwordChecks(), checksBefore, 'the known right password answered them');

    // A guest who comes in now is told to wait a moment.
    const newcomer = await open();
    await beGuest(newcomer);
    const early = await joinRoom(newcomer, ROOM_GUESSED, RIGHT);
    assert.equal(early.code, 'SERVER_BUSY');
    assert.ok(early.retryAfter >= 1 && early.retryAfter <= 2, `retryAfter ${early.retryAfter}`);

    // The guest who was in drops off and is back at once.
    inside.terminate();
    const phone = await open();
    await beGuest(phone, token);
    assert.equal((await joinRoom(phone, ROOM_GUESSED, RIGHT)).type, 'state');
    // So are the others, each under the identity they had last.
    for (const ws of changed) ws.terminate();
    const back = await openMany(3);
    await signIn(back[0], signsIn.token);
    await Promise.all(guestTokens.map((guestToken, i) => beGuest(back[i + 1], guestToken)));
    for (const [i, ws] of back.entries()) assert.equal((await joinRoom(ws, ROOM_GUESSED, RIGHT)).type, 'state', `changed ${i}`);

    // Guessing at this room leaves the others alone.
    const neighbour = await open();
    assert.equal((await joinRoom(neighbour, ROOM_NEXT_DOOR, wrong(1))).code, 'PASSWORD_REQUIRED');
    assert.equal((await joinRoom(neighbour, ROOM_NEXT_DOOR, RIGHT)).type, 'state');

    // And the newcomer gets in when they send it again, as the app does.
    await new Promise((resolve) => setTimeout(resolve, early.retryAfter * 1000));
    assert.equal((await joinRoom(newcomer, ROOM_GUESSED, RIGHT)).type, 'state');
  });

  it('does not take the page of an owner who signed out there for a guest who knew the password', async () => {
    const guest = await open();
    await beGuest(guest);
    assert.equal((await joinRoom(guest, ROOM_HOSTED, RIGHT)).type, 'state');

    const { token } = VISITORS[2];
    const page = await open();
    await signIn(page, token);
    assert.equal((await joinRoom(page, ROOM_HOSTED)).type, 'state', 'the owner needs no password');
    page.send(JSON.stringify({ type: 'LOGOUT', payload: { token } }));
    const guestToken = await beGuest(page);
    page.terminate();

    const next = await open();
    await beGuest(next, guestToken);
    for (let i = 1; i <= 10; i++) assert.equal((await joinRoom(next, ROOM_HOSTED, wrong(i))).code, 'PASSWORD_REQUIRED', `attempt ${i}`);
    assert.equal((await joinRoom(next, ROOM_HOSTED, RIGHT)).code, 'RATE_LIMITED', 'out of attempts, also for the right password');
  });

  it('takes an owner who signs out there out of the room, and nobody who may stay', async () => {
    const [member, host, station] = VISITORS.slice(3);
    // Everything a socket hears from now on, up to the answer to its latest message.
    const listen = (ws) => {
      const heard = [];
      ws.on('message', (data) => heard.push(JSON.parse(data)));
      return async () => {
        await request(ws, { type: 'LIST_ROOMS', payload: { type: 'public' } }, (m) => m.type === 'ROOM_LIST');
        return heard.splice(0).filter((m) => m.type !== 'ROOM_LIST');
      };
    };
    const signOutIn = async ({ token }, roomId, password) => {
      const page = await open();
      await signIn(page, token);
      const reply = await joinRoom(page, roomId, password);
      assert.equal(reply.type, 'state');
      assert.equal(reply.payload.hasPassword, roomId === ROOM_LEFT);
      const heard = listen(page);
      page.send(JSON.stringify({ type: 'LOGOUT', payload: { token } }));
      return { page, heard };
    };

    const left = await signOutIn(host, ROOM_LEFT);
    assert.deepEqual(await left.heard(), [], 'nothing of the room any more');
    await beGuest(left.page);
    assert.deepEqual((await left.heard()).map((m) => m.type), ['GUEST_SESSION_OK']);

    // One who got in with the password stays, and so does the owner of a room without one.
    const knows = await signOutIn(member, ROOM_LEFT, RIGHT);
    assert.deepEqual((await knows.heard()).map((m) => m.type), ['state']);
    const open_ = await signOutIn(station, OPEN_ROOM_LEFT);
    assert.deepEqual((await open_.heard()).map((m) => m.type), ['state']);

    // The owner changes something on their other device.
    const phone = await open();
    await signIn(phone, SECOND_DEVICE);
    assert.equal((await joinRoom(phone, ROOM_LEFT)).type, 'state');
    await request(phone, { type: 'UPDATE_SETTINGS', payload: { votesEnabled: false } }, (m) => m.type === 'state_delta');
    assert.deepEqual((await knows.heard()).map((m) => m.payload.votesEnabled), [false]);
    assert.deepEqual(await left.heard(), [], 'the page they signed out on hears nothing of it');

    // Nor does that page reach the room, until it joins like anybody else.
    left.page.send(JSON.stringify({ type: 'VOTE', payload: { trackId: 't-1', type: 'up' } }));
    assert.deepEqual((await left.heard()).map((m) => m.message), ['Not connected to a channel. Please rejoin.']);
    assert.equal((await joinRoom(left.page, ROOM_LEFT)).code, 'PASSWORD_REQUIRED');
    assert.equal((await joinRoom(left.page, ROOM_LEFT, RIGHT)).type, 'state');
  });

  it('drops a join the client moved on from while its password was being checked', async () => {
    const ws = await open();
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
    const owner = await open();
    await request(owner, { type: 'RESUME_SESSION', payload: { token: LEAVER_TOKEN } }, (m) => m.type === 'LOGIN_SUCCESS');
    const guest = await open();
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

  it('creates a room whose password then works', async () => {
    const owner = await open();
    await request(owner, { type: 'RESUME_SESSION', payload: { token: OWNER_TOKEN } }, (m) => m.type === 'LOGIN_SUCCESS');
    await request(owner, { type: 'ACCEPT_TERMS', payload: { version: 1 } }, (m) => m.type === 'TERMS_ACCEPTED');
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

    const guest = await open();
    const checksBefore = server.passwordChecks();
    assert.equal((await joinRoom(guest, created.payload.id, 'not-it')).code, 'PASSWORD_REQUIRED');
    assert.equal((await joinRoom(guest, created.payload.id, 'fresh-pw-123')).type, 'state');
    assert.equal(server.passwordChecks() - checksBefore, 0, 'the password the owner set answers both without bcrypt');
  });

  it('logs wrong passwords and refusals, never a password or an address', async () => {
    const lines = server.logLines();
    const wrongs = lines.filter((line) => line.event === 'room_password_wrong');
    assert.ok(wrongs.every((line) => line.level === 'warn' && line.roomId && line.clientId));
    assert.equal(wrongs.filter((line) => line.roomId === ROOM).length, 11, 'one line for each');
    // The typo five guests made is logged once, or as often as it was sent
    // before its answer was known.
    assert.ok(wrongs.filter((line) => line.roomId === ROOM_CROWD).length <= GUESTS * 0.25);

    const refusals = lines.filter((line) => line.event === 'room_password_limited');
    const device = refusals.filter((line) => line.roomId === ROOM);
    assert.equal(device.length, 1, 'a run of refusals is logged once');
    assert.equal(device[0].scope, 'device');
    assert.ok(device[0].retryAfter >= 1);
    const room = refusals.filter((line) => line.roomId === ROOM_GUESSED);
    assert.equal(room.length, 1, 'here too');
    assert.equal(room[0].scope, 'room');

    const output = server.output();
    for (const secret of [RIGHT, 'fresh-pw-123', 'not-it', wrong(1), wrong(6), VENUE]) {
      assert.ok(!output.includes(secret), `"${secret}" is not in the log`);
    }
    assert.equal(server.bcryptCalls().compareSync, 0, 'no synchronous bcrypt left');
  });

  // Last, as it restarts the server: the restarted one knows no password and
  // nobody who got in.
  it(`lets ${GUESTS} guests behind one router back in at once after a restart`, async () => {
    await server.stop();
    server = await startServer({ cwd: dir });
    const guests = await openMany(GUESTS);
    const replies = await Promise.all(guests.map((ws) => joinRoom(ws, ROOM_CROWD, RIGHT)));
    assert.deepEqual(codes(replies), { state: GUESTS });
    assert.equal(server.passwordChecks(), 1, 'one check, which the others wait for');
  });
});
