// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// An account deleted while the person is still connected elsewhere: another
// tab or device, or the remote DJ. The real server in a child process with a
// throwaway DB (helpers/server.js), one server per test. Each test stops its
// server before it reads room_state: a room saves its state as it is unloaded.
// The server's questions to YouTube and Google wait until the test answers
// them (helpers/held-fetch.js).
//
// A deletion signed out only the socket that asked for it, and the admin's
// deletion none. The person's other sockets went on voting and suggesting
// under the deleted account. A suggestion whose answer from YouTube came after
// the deletion was queued under the deleted account as well, also when it came
// from a socket that had closed. Either way, the account's id and name went
// back into the room and into room_state, and the name to everyone in it. And
// a sign-in that was waiting for Google created the account again.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const {
  makeWorkDir, freePort, startServer, connect, request, joinRoom, waitFor, fetchLog, heldQuestion, answerHeld,
} = require('./helpers/server');

const ADMIN_TOKEN = 'admin-token-for-the-account-deletion-tests';
const GOOGLE_CLIENT_ID = 'google-client-of-these-tests';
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

// A video nobody has suggested yet, so the server asks YouTube about it.
const newVideo = (n) => `lateVideo${String(n).padStart(2, '0')}`;
// YouTube's answers, as far as Room.js reads them.
const thumbnails = { high: { url: 'https://example.com/t.jpg' } };
const ytVideo = (videoId) => ({
  id: videoId,
  snippet: { title: `New Song ${videoId}`, channelTitle: 'Channel', liveBroadcastContent: 'none', categoryId: '10', thumbnails },
  status: { embeddable: true },
  contentDetails: { duration: 'PT3M20S' },
});
const ytHit = (videoId) => ({ id: { videoId }, snippet: { title: `New Song ${videoId}`, channelTitle: 'Channel', liveBroadcastContent: 'none', thumbnails } });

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

// Suggests `query` and resolves once the server is through with it.
function suggest(ws, query) {
  const msgId = crypto.randomUUID();
  return request(ws, { type: 'SUGGEST_SONG', payload: { query }, msgId }, (m) => m.type === 'ACK' && m.msgId === msgId);
}

// Resolves once `ws` has got everything the server sent it before this.
function caughtUp(ws) {
  return request(ws, { type: 'PING' }, (m) => m.type === 'PONG');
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
function admin(server, method, urlPath) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: server.adminPort, method, path: urlPath, agent: false,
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
    // Otherwise logger.js writes through a thread, which now and then kept
    // sign-out.test.js from ending.
    process.env.NODE_ENV = 'production';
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
  // fails. `preload` names more modules for the server to load first.
  async function withScene(run, { preload = [] } = {}) {
    const n = ++count;
    const member = { id: `member-${n}-sub`, email: `member-${n}@example.test`, name: `Deleted Member ${n}`, picture: '' };
    db.upsertUser(member);
    const tokens = { phone: session(member.id), laptop: session(member.id), other: session(OTHER.id) };
    const roomId = `room-${n}`;
    db.createRoom({ id: roomId, name: roomId, description: 'test', owner_id: OWNER.id, color: 'from-gray-700 to-black', is_public: 1, password: null });
    db.updateRoomSettings(roomId, { auto_refill: false });
    db.saveRoomState(roomId, { queue: [track(1), track(2)], currentTrack: track(1), progress: 0, isPlaying: false });

    const fetchDir = fs.mkdtempSync(path.join(dir, `fetch-${n}-`));
    const adminPort = await freePort();
    const server = await startServer({
      cwd: dir,
      preload: [path.join(__dirname, 'helpers', 'held-fetch.js'), ...preload],
      env: { ADMIN_TOKEN, ADMIN_PORT: String(adminPort), GOOGLE_CLIENT_ID, YOUTUBE_API_KEY: 'test-key', CUEVOTE_TEST_FETCH_DIR: fetchDir },
    });
    server.adminPort = adminPort;
    const sockets = [];
    const open = async () => {
      const ws = await connect(server.port, { ip: `198.51.100.${sockets.length + 1}` });
      sockets.push(ws);
      return ws;
    };
    try {
      await waitFor(async () => (await admin(server, 'GET', '/admin/health').catch(() => ({}))).status === 200, { what: 'the admin API' });
      await run({ n, member, tokens, roomId, server, fetchDir, open });
    } finally {
      for (const ws of sockets) ws.terminate();
      await server.stop();
    }
  }

  // The room, with the member on their phone and two other people in it,
  // and the member's laptop in the lobby.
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
    const laptop = await open();
    await signIn(laptop, tokens.laptop);
    return {
      phone, other, guest, guestUser, laptop,
      heard: { phone: heard(phone), other: heard(other), guest: heard(guest) },
      laptopHeard: heard(laptop),
    };
  }

  const deleteOnLaptop = async ({ laptop }) => {
    const done = await request(laptop, { type: 'DELETE_ACCOUNT' }, (m) => m.type === 'DELETE_ACCOUNT_SUCCESS' || m.type === 'error');
    assert.equal(done.type, 'DELETE_ACCOUNT_SUCCESS');
  };

  const deleteByAdmin = async ({ server, member }) => {
    const deleted = await admin(server, 'POST', `/admin/users/${member.id}/gdpr-delete`);
    assert.equal(deleted.status, 200);
    return deleted.body;
  };

  // Neither the room nor anybody in it has anything of the member: nothing
  // was queued, nothing with their name or id was sent, and once the server
  // has stopped, nothing of them is in room_state.
  async function assertNothingOfThem({ member, roomId, server }, room, { open = ['phone', 'other', 'guest'] } = {}) {
    for (const who of open) await caughtUp(room[who]);
    for (const [who, messages] of Object.entries(room.heard)) {
      const text = JSON.stringify(messages);
      assert.equal(text.includes(member.name), false, `the member's name, sent to the ${who}`);
      assert.equal(text.includes(member.id), false, `the member's id, sent to the ${who}`);
    }
    const live = await admin(server, 'GET', `/admin/rooms/${roomId}`);
    assert.deepEqual(live.body.state.queue.map((t) => t.id), ['t-1', 't-2'], 'nothing queued');
    assert.deepEqual(live.body.state.pendingSuggestions, []);

    await server.stop();
    const saved = db.loadRoomState(roomId);
    assert.deepEqual(saved.queue.map((t) => t.id), ['t-1', 't-2'], 'nothing saved as queued');
    assert.equal(JSON.stringify(saved).includes(member.id), false, 'the member\'s id, saved');
    assert.equal(JSON.stringify(saved).includes(member.name), false, 'the member\'s name, saved');
    assert.equal(db.getUser(member.id), undefined, 'the account is gone');
  }

  // After the deletion: the phone can neither vote nor suggest as the member,
  // the other two still can, and the phone has been told.
  async function assertSignedOut(scene, room) {
    const { phone, other, guest, guestUser, heard: got } = room;
    const vote = await answerTo(phone, { type: 'VOTE', payload: { trackId: 't-2', voteType: 'up' } });
    assert.equal(vote.code, 'NO_IDENTITY', 'the phone cannot vote as the member');
    const suggestion = await answerTo(phone, { type: 'SUGGEST_SONG', payload: { query: `https://youtu.be/${KNOWN_VIDEO.id}` } });
    assert.equal(suggestion.code, 'NO_IDENTITY', 'the phone cannot suggest as the member');

    // Controls: the other account and the guest vote as before.
    assert.equal((await answerTo(other, { type: 'VOTE', payload: { trackId: 't-2', voteType: 'up' } })).type, 'ACK');
    assert.equal((await answerTo(guest, { type: 'VOTE', payload: { trackId: 't-2', voteType: 'up' } })).type, 'ACK');

    const live = await admin(scene.server, 'GET', `/admin/rooms/${scene.roomId}`);
    assert.deepEqual(live.body.state.queue.map((t) => [t.id, t.score]), [['t-1', 0], ['t-2', 2]]);
    assert.equal(got.phone.some((m) => m.type === 'SESSION_INVALID'), true, 'the phone is told');
    assert.equal(got.other.some((m) => m.type === 'SESSION_INVALID'), false, 'another account stays signed in');
    assert.equal(got.guest.some((m) => m.type === 'SESSION_INVALID'), false, 'a guest stays signed in');

    await assertNothingOfThem(scene, room);
    assert.deepEqual(db.loadRoomState(scene.roomId).queue[1].voters, { [OTHER.id]: 'up', [guestUser.id]: 'up' });
  }

  it('on another device: signs the member out of the phone, which can no longer vote or suggest as them', TIME_LIMIT, async () => {
    await withScene(async (scene) => {
      const room = await gather(scene);
      await deleteOnLaptop(room);
      await assertSignedOut(scene, room);
      assert.equal(room.laptopHeard.some((m) => m.type === 'SESSION_INVALID'), false, 'the laptop hears DELETE_ACCOUNT_SUCCESS instead');
    });
  });

  it('by the admin: signs the member out of every device, which can no longer vote or suggest as them', TIME_LIMIT, async () => {
    await withScene(async (scene) => {
      const room = await gather(scene);
      const result = await deleteByAdmin(scene);
      await assertSignedOut(scene, room);
      assert.equal(result.signedOut, 2, 'the phone and the laptop');
      // The laptop's own connection: told meanwhile, but not necessarily heard yet.
      await waitFor(() => room.laptopHeard.some((m) => m.type === 'SESSION_INVALID'), { timeoutMs: 5_000, what: 'SESSION_INVALID on the laptop' });
    });
  });

  // The server closes the phone's connection, as it does when a room is
  // deleted, and hears nothing back: the phone's line is down in that
  // direction. For up to 30 s more it handles what the phone sends, although
  // it has already taken the connection off index.js's list of clients.
  for (const [how, remove] of [['on another device', deleteOnLaptop], ['by the admin', deleteByAdmin]]) {
    it(`${how} while the server is closing the phone's connection: the phone can no longer suggest as them`, TIME_LIMIT, async () => {
      await withScene(async (scene) => {
        const room = await gather(scene);
        const { phone } = room;
        const { server, roomId } = scene;
        const deletedRoom = `${roomId}-deleted`;
        db.createRoom({ id: deletedRoom, name: deletedRoom, description: 'test', owner_id: OWNER.id, color: 'from-gray-700 to-black', is_public: 1, password: null });
        assert.equal((await joinRoom(phone, deletedRoom)).type, 'state');
        phone.pause();
        assert.equal((await admin(server, 'DELETE', `/admin/rooms/${deletedRoom}`)).status, 200);
        await waitFor(() => server.logLines().some((line) => /^\[Sweep\] Cleaned 1 /.test(line.msg)), { what: 'the sweep' });

        await remove({ ...scene, ...room });
        phone.send(JSON.stringify({ type: 'JOIN_ROOM', payload: { roomId } }));
        await waitFor(async () => (await admin(server, 'GET', `/admin/rooms/${roomId}`)).body.listeners === 3, { what: 'the phone to be back in the room' });
        phone.send(JSON.stringify({ type: 'SUGGEST_SONG', payload: { query: `https://youtu.be/${KNOWN_VIDEO.id}` } }));
        // Now the phone hears that the server is closing, and answers: by the
        // time it has closed, the server has handled the suggestion.
        const closed = once(phone, 'close');
        phone.resume();
        await closed;
        await assertNothingOfThem(scene, room, { open: ['other', 'guest'] });
      }, { preload: [path.join(__dirname, 'helpers', 'fast-sweep.js')] });
    });
  }

  // The account is still there, so its sockets go on speaking for it.
  it('control, the deletion fails: nobody is signed out', TIME_LIMIT, async () => {
    await withScene(async (scene) => {
      const room = await gather(scene);
      const refused = await request(room.laptop, { type: 'DELETE_ACCOUNT' }, (m) => m.type === 'DELETE_ACCOUNT_SUCCESS' || m.type === 'error');
      assert.equal(refused.message, 'Failed to delete account data.');
      assert.equal((await admin(scene.server, 'POST', `/admin/users/${scene.member.id}/gdpr-delete`)).status, 500);

      assert.equal((await answerTo(room.phone, { type: 'VOTE', payload: { trackId: 't-2', voteType: 'up' } })).type, 'ACK');
      const live = await admin(scene.server, 'GET', `/admin/rooms/${scene.roomId}`);
      assert.deepEqual(live.body.state.queue.map((t) => [t.id, t.score]), [['t-1', 0], ['t-2', 1]], 'the phone votes as the member');
      await caughtUp(room.laptop);
      for (const messages of [room.heard.phone, room.laptopHeard]) {
        assert.equal(messages.some((m) => m.type === 'SESSION_INVALID'), false, 'nobody is told that their session has ended');
      }
      assert.equal(db.getUser(scene.member.id).name, scene.member.name, 'the account is still there');
    }, { preload: [path.join(__dirname, 'helpers', 'failing-deletion.js')] });
  });

  // A sign-in with Google up to the server's last question, who this is.
  async function googleSignIn(ws, { fetchDir }) {
    const answer = request(ws, { type: 'LOGIN', payload: { token: 'from-google' } }, (m) => m.type === 'LOGIN_SUCCESS' || m.type === 'error');
    answer.catch(() => {}); // Nobody waits for it on a socket that closes.
    const token = await heldQuestion(fetchDir, (url) => url.includes('/tokeninfo'), 'the question whether the token is ours');
    await answerHeld(fetchDir, token.n, { aud: GOOGLE_CLIENT_ID });
    const who = await heldQuestion(fetchDir, (url) => url.includes('/userinfo'), 'the question who signs in');
    return { answer, is: ({ id, email, name, picture }) => answerHeld(fetchDir, who.n, { sub: id, email, name, picture }) };
  }

  for (const [how, remove] of [['on another device', deleteOnLaptop], ['by the admin', deleteByAdmin]]) {
    it(`${how} while a sign-in to it waits for Google: the account does not come back`, TIME_LIMIT, async () => {
      await withScene(async (scene) => {
        const room = await gather(scene);
        // In the room as a guest so far, with a vote that a sign-in would take along.
        const tablet = await scene.open();
        await asGuest(tablet);
        assert.equal((await joinRoom(tablet, scene.roomId)).type, 'state');
        assert.equal((await answerTo(tablet, { type: 'VOTE', payload: { trackId: 't-2', voteType: 'up' } })).type, 'ACK');
        const google = await googleSignIn(tablet, scene);

        await remove({ ...scene, ...room });
        await google.is(scene.member);
        assert.equal((await google.answer).message, 'Login failed. Please try again.');
        assert.equal((await answerTo(tablet, { type: 'VOTE', payload: { trackId: 't-1', voteType: 'up' } })).type, 'ACK', 'still in the room as the guest');
        await assertNothingOfThem(scene, room);
      });
    });
  }

  it('a sign-in that is over notes no deletion any more', () => {
    const { watchSignIn, signOutSockets } = require('../gdpr');
    const [waiting, over] = [watchSignIn(), watchSignIn()];
    over.done();
    signOutSockets([], 'somebody');
    assert.deepEqual([waiting, over].map((signIn) => signIn.erased('somebody')), [true, false]);
    waiting.done();
  });

  it('control, somebody else\'s account is deleted while a sign-in waits for Google: it goes through', TIME_LIMIT, async () => {
    await withScene(async (scene) => {
      const room = await gather(scene);
      const newcomer = { id: `newcomer-${scene.n}-sub`, email: 'newcomer@example.test', name: 'New Member', picture: '' };
      const google = await googleSignIn(await scene.open(), scene);
      await deleteOnLaptop(room);
      await google.is(newcomer);
      assert.equal((await google.answer).type, 'LOGIN_SUCCESS');
      assert.equal(db.getUser(newcomer.id).name, newcomer.name);
    });
  });

  it('a sign-in whose page has gone before Google answers creates no account', TIME_LIMIT, async () => {
    await withScene(async (scene) => {
      const newcomer = { id: `newcomer-${scene.n}-sub`, email: 'gone@example.test', name: 'Gone Member', picture: '' };
      const page = await scene.open();
      assert.equal((await joinRoom(page, scene.roomId)).type, 'state');
      const google = await googleSignIn(page, scene);
      page.terminate();
      await waitFor(async () => (await admin(scene.server, 'GET', `/admin/rooms/${scene.roomId}`)).body.listeners === 0, { timeoutMs: 5_000, what: 'the server to notice' });
      await google.is(newcomer);
      await caughtUp(await scene.open());
      assert.equal(db.getUser(newcomer.id), undefined);
    });
  });

  // A suggestion by link to a video the server has not seen: it asks YouTube
  // for the details, and the account is deleted before the answer comes.
  for (const [how, remove] of [['on another device', deleteOnLaptop], ['by the admin', deleteByAdmin]]) {
    it(`${how} while YouTube is asked about a suggestion: the late answer queues nothing`, TIME_LIMIT, async () => {
      await withScene(async (scene) => {
        const room = await gather(scene);
        const video = newVideo(scene.n);
        const through = suggest(room.phone, `https://youtu.be/${video}`);
        const question = await heldQuestion(scene.fetchDir, (url) => url.includes(`id=${video}`));

        await remove({ ...scene, ...room });
        await answerHeld(scene.fetchDir, question.n, { items: [ytVideo(video)] });
        await through;
        assert.equal(room.heard.phone.some((m) => m.type === 'success'), false, 'no "Added" for the phone');
        // Signed out by the deletion, the phone hears that, and why the
        // suggestion ended; nothing else.
        assert.equal(room.heard.phone.some((m) => m.type === 'SESSION_INVALID'), true, 'the phone is told');
        assert.deepEqual(room.heard.phone.filter((m) => m.type === 'error').map((m) => m.code), ['IDENTITY_CHANGED']);
        await assertNothingOfThem(scene, room);
      });
    });
  }

  it('on another device while YouTube searches: the late search answer asks nothing more and queues nothing', TIME_LIMIT, async () => {
    await withScene(async (scene) => {
      const room = await gather(scene);
      const video = newVideo(scene.n);
      const through = suggest(room.phone, `a song nobody searched for ${scene.n}`);
      const search = await heldQuestion(scene.fetchDir, (url) => url.includes('/search?'));

      await deleteOnLaptop(room);
      await answerHeld(scene.fetchDir, search.n, { items: [ytHit(video)] });
      // Asked for the video's details all the same, the server gets its
      // answer: the test fails on what it does with it, not on a timeout.
      let details;
      await waitFor(() => room.heard.phone.some((m) => m.type === 'ACK')
        || (details = fetchLog(scene.fetchDir).find((entry) => entry.url && entry.url.includes(`id=${video}`))), { what: 'the server to go on' });
      if (details) await answerHeld(scene.fetchDir, details.n, { items: [ytVideo(video)] });
      await through;
      // Before the server stops, which tells every socket so.
      const refused = room.heard.phone.filter((m) => m.type === 'error').map((m) => m.code);
      await assertNothingOfThem(scene, room);
      assert.equal(details, undefined, 'nothing more is asked');
      assert.deepEqual(refused, ['IDENTITY_CHANGED'], 'the phone hears why the suggestion ended');
    });
  });

  it('on another device while YouTube is asked, the phone closed: the late answer queues nothing', TIME_LIMIT, async () => {
    await withScene(async (scene) => {
      const room = await gather(scene);
      const video = newVideo(scene.n);
      room.phone.send(JSON.stringify({ type: 'SUGGEST_SONG', payload: { query: `https://youtu.be/${video}` } }));
      const question = await heldQuestion(scene.fetchDir, (url) => url.includes(`id=${video}`));

      // Gone before the deletion, the phone is not among the sockets it
      // signs out: the account itself must be asked.
      room.phone.terminate();
      await waitFor(async () => (await admin(scene.server, 'GET', `/admin/rooms/${scene.roomId}`)).body.listeners === 2, { what: 'the server to see the phone gone' });
      await deleteOnLaptop(room);
      await answerHeld(scene.fetchDir, question.n, { items: [ytVideo(video)] });
      await assertNothingOfThem(scene, room, { open: ['other', 'guest'] });
    });
  });

  // Controls: for a member who keeps the account, the same late answers are
  // queued with their name, as before. Without them, a check that refused
  // every late answer would go unnoticed.
  for (const [how, closed] of [['the phone open', false], ['the phone closed', true]]) {
    it(`control, ${how}: the late answer for a member who keeps the account is queued with their name`, TIME_LIMIT, async () => {
      await withScene(async (scene) => {
        const room = await gather(scene);
        const video = newVideo(scene.n);
        const through = closed
          ? room.phone.send(JSON.stringify({ type: 'SUGGEST_SONG', payload: { query: `https://youtu.be/${video}` } }))
          : suggest(room.phone, `https://youtu.be/${video}`);
        const question = await heldQuestion(scene.fetchDir, (url) => url.includes(`id=${video}`));
        if (closed) {
          room.phone.terminate();
          await waitFor(async () => (await admin(scene.server, 'GET', `/admin/rooms/${scene.roomId}`)).body.listeners === 2, { what: 'the server to see the phone gone' });
        }

        await answerHeld(scene.fetchDir, question.n, { items: [ytVideo(video)] });
        await through;
        await caughtUp(room.other);
        assert.equal(JSON.stringify(room.heard.other).includes(scene.member.name), true, 'the room hears who suggested it');
        const live = await admin(scene.server, 'GET', `/admin/rooms/${scene.roomId}`);
        const queued = live.body.state.queue.find((t) => t.videoId === video);
        assert.equal(queued && queued.suggestedByUsername, scene.member.name);
      });
    });
  }
});
