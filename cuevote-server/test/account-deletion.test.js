// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// An account deleted while the person is still connected elsewhere: another
// tab or device, or the remote DJ. The real server in a child process with a
// throwaway DB (helpers/server.js), one server per test. Each test stops its
// server before it reads room_state: a room saves its state as it is unloaded.
//
// A deletion signed out only the socket that asked for it, and the admin's
// deletion none. The person's other sockets went on voting and suggesting
// under the deleted account, and its id and name went back into the rooms and
// into room_state.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const { makeWorkDir, freePort, startServer, connect, request, joinRoom, waitFor } = require('./helpers/server');

const ADMIN_TOKEN = 'admin-token-for-the-account-deletion-tests';
const OWNER = { id: 'owner-sub', email: 'owner@example.test', name: 'Room Owner', picture: '' };
const OTHER = { id: 'other-sub', email: 'other@example.test', name: 'Other Member', picture: '' };
// A video the server already knows: a suggestion of it is taken at once.
const KNOWN_VIDEO = { id: 'knownVideo1', title: 'Known Song', artist: 'Artist', thumbnail: '', duration: 200, category_id: '10', language: null };

// Each test fails after this instead of waiting for ever. Generous: a server
// that starts slowly may take up to 30 s (helpers/server.js).
const TIME_LIMIT = { timeout: 60_000 };

const track = (n) => ({
  id: `t-${n}`, videoId: `vid${String(n).padStart(8, '0')}`, title: `Song ${n}`, artist: 'Artist',
  thumbnail: '', duration: 300, score: 0, voters: {}, suggestedBy: OWNER.id, suggestedByUsername: OWNER.name,
});

// Every message `ws` gets from now on, parsed.
function heard(ws) {
  const messages = [];
  ws.on('message', (data) => {
    try {
      messages.push(JSON.parse(data));
    } catch {
      // not JSON
    }
  });
  return messages;
}

// Sends `message` with a msgId. Resolves with the error it gets, or else
// with the ACK, which the server sends once it is through with the message.
function answerTo(ws, message) {
  const msgId = crypto.randomUUID();
  return request(ws, { ...message, msgId }, (m) => m.type === 'error' || (m.type === 'ACK' && m.msgId === msgId));
}

async function signIn(ws, token) {
  const reply = await request(ws, { type: 'RESUME_SESSION', payload: { token } }, (m) => m.type === 'LOGIN_SUCCESS' || m.type === 'SESSION_INVALID');
  assert.equal(reply.type, 'LOGIN_SUCCESS');
}

async function asGuest(ws) {
  const reply = await request(ws, { type: 'GUEST_SESSION', payload: {} }, (m) => m.type === 'GUEST_SESSION_OK' || m.type === 'error');
  assert.equal(reply.type, 'GUEST_SESSION_OK');
  return reply.payload.user;
}

// The admin API of the server under test (admin.js).
function admin(server, method, path) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: server.adminPort, method, path, agent: false,
      headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
    }, async (res) => {
      let body = '';
      for await (const chunk of res) body += chunk;
      resolve({ status: res.statusCode, body: JSON.parse(body) });
    });
    req.on('error', reject);
    req.end();
  });
}

describe('an account deleted while the person is connected elsewhere', () => {
  let dir;
  let db;
  let count = 0;

  before(() => {
    dir = makeWorkDir();
    const cwd = process.cwd();
    process.chdir(dir); // db.js opens ./cuevote.db
    db = require('../db');
    process.chdir(cwd);
    db.upsertUser(OWNER);
    db.upsertUser(OTHER);
    db.upsertVideo(KNOWN_VIDEO);
  });

  after(() => {
    // The test's own connection to the DB stays open until the process ends,
    // which is fine for unlinking on macOS and Linux.
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  const session = (userId) => {
    const token = crypto.randomBytes(32).toString('hex');
    db.createSession(token, userId, Math.floor(Date.now() / 1000) + 3600);
    return token;
  };

  // A member with two devices, a room of somebody else's with two tracks
  // (paused, so nothing moves on), and a server on all of it.
  // `run(scene)` gets everything; the server stops after it, also when it
  // fails.
  async function withScene(run) {
    const n = ++count;
    const member = { id: `member-${n}-sub`, email: `member-${n}@example.test`, name: `Deleted Member ${n}`, picture: '' };
    db.upsertUser(member);
    const tokens = { phone: session(member.id), laptop: session(member.id), other: session(OTHER.id) };
    const roomId = `room-${n}`;
    db.createRoom({ id: roomId, name: roomId, description: 'test', owner_id: OWNER.id, color: 'from-gray-700 to-black', is_public: 1, password: null });
    db.updateRoomSettings(roomId, { auto_refill: false });
    db.saveRoomState(roomId, { queue: [track(1), track(2)], currentTrack: track(1), progress: 0, isPlaying: false });

    const adminPort = await freePort();
    const server = await startServer({ cwd: dir, env: { ADMIN_TOKEN, ADMIN_PORT: String(adminPort) } });
    server.adminPort = adminPort;
    const sockets = [];
    const open = async () => {
      const ws = await connect(server.port, { ip: `198.51.100.${sockets.length + 1}` });
      sockets.push(ws);
      return ws;
    };
    try {
      await waitFor(async () => (await admin(server, 'GET', '/admin/health').catch(() => ({}))).status === 200, { what: 'the admin API' });
      await run({ member, tokens, roomId, server, open, stop: () => server.stop() });
    } finally {
      for (const ws of sockets) ws.terminate();
      await server.stop();
    }
  }

  // The room, with the member on their phone and two other people in it.
  async function gather({ tokens, roomId, open }) {
    const phone = await open();
    await signIn(phone, tokens.phone);
    assert.equal((await joinRoom(phone, roomId)).type, 'state');
    const other = await open();
    await signIn(other, tokens.other);
    assert.equal((await joinRoom(other, roomId)).type, 'state');
    const guest = await open();
    const guestUser = await asGuest(guest);
    assert.equal((await joinRoom(guest, roomId)).type, 'state');
    return { phone, other, guest, guestUser, heard: { phone: heard(phone), other: heard(other), guest: heard(guest) } };
  }

  // After the deletion: the phone can neither vote nor suggest as the member,
  // the other two still can, and the phone has been told.
  async function assertSignedOut({ member, roomId, server }, { phone, other, guest, guestUser, heard: got }) {
    const vote = await answerTo(phone, { type: 'VOTE', payload: { trackId: 't-2', voteType: 'up' } });
    assert.equal(vote.code, 'NO_IDENTITY', 'the phone cannot vote as the member');
    const suggestion = await answerTo(phone, { type: 'SUGGEST_SONG', payload: { query: `https://youtu.be/${KNOWN_VIDEO.id}` } });
    assert.equal(suggestion.code, 'NO_IDENTITY', 'the phone cannot suggest as the member');

    // Controls: the other account and the guest vote as before.
    assert.equal((await answerTo(other, { type: 'VOTE', payload: { trackId: 't-2', voteType: 'up' } })).type, 'ACK');
    assert.equal((await answerTo(guest, { type: 'VOTE', payload: { trackId: 't-2', voteType: 'up' } })).type, 'ACK');

    const live = await admin(server, 'GET', `/admin/rooms/${roomId}`);
    assert.deepEqual(live.body.state.queue.map((t) => [t.id, t.score]), [['t-1', 0], ['t-2', 2]]);
    for (const [who, messages] of Object.entries(got)) {
      const text = JSON.stringify(messages);
      assert.equal(text.includes(member.name), false, `the member's name, sent to the ${who}`);
      assert.equal(text.includes(member.id), false, `the member's id, sent to the ${who}`);
    }
    assert.equal(got.phone.some((m) => m.type === 'SESSION_INVALID'), true, 'the phone is told');
    assert.equal(got.other.some((m) => m.type === 'SESSION_INVALID'), false, 'another account stays signed in');
    assert.equal(got.guest.some((m) => m.type === 'SESSION_INVALID'), false, 'a guest stays signed in');

    await server.stop();
    const saved = db.loadRoomState(roomId);
    assert.deepEqual(saved.queue.map((t) => t.id), ['t-1', 't-2'], 'nothing suggested');
    assert.deepEqual(saved.queue[1].voters, { [OTHER.id]: 'up', [guestUser.id]: 'up' });
    assert.equal(JSON.stringify(saved).includes(member.id), false, 'the member\'s id, saved');
    assert.equal(JSON.stringify(saved).includes(member.name), false, 'the member\'s name, saved');
    assert.equal(db.getUser(member.id), undefined, 'the account is gone');
  }

  it('on another device: signs the member out of the phone, which can no longer vote or suggest as them', TIME_LIMIT, async () => {
    await withScene(async (scene) => {
      const room = await gather(scene);
      const laptop = await scene.open();
      await signIn(laptop, scene.tokens.laptop);
      const laptopHeard = heard(laptop);

      const done = await request(laptop, { type: 'DELETE_ACCOUNT' }, (m) => m.type === 'DELETE_ACCOUNT_SUCCESS' || m.type === 'error');
      assert.equal(done.type, 'DELETE_ACCOUNT_SUCCESS');
      await assertSignedOut(scene, room);
      assert.equal(laptopHeard.some((m) => m.type === 'SESSION_INVALID'), false, 'the laptop hears DELETE_ACCOUNT_SUCCESS instead');
    });
  });

  it('by the admin: signs the member out of every device, which can no longer vote or suggest as them', TIME_LIMIT, async () => {
    await withScene(async (scene) => {
      const room = await gather(scene);
      const laptop = await scene.open();
      await signIn(laptop, scene.tokens.laptop);
      const laptopHeard = heard(laptop);

      const deleted = await admin(scene.server, 'POST', `/admin/users/${scene.member.id}/gdpr-delete`);
      assert.equal(deleted.status, 200);
      await assertSignedOut(scene, room);
      assert.equal(deleted.body.signedOut, 2, 'the phone and the laptop');
      // The laptop's own connection: told meanwhile, but not necessarily heard yet.
      await waitFor(() => laptopHeard.some((m) => m.type === 'SESSION_INVALID'), { timeoutMs: 5_000, what: 'SESSION_INVALID on the laptop' });
    });
  });
});
