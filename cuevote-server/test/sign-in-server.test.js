// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Signing in with Google, end to end: the real server in a child process
// (helpers/server.js) and a made-up Google (helpers/google-probe.js).

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { makeWorkDir, startServer, connect, request, joinRoom, signInWithGoogle } = require('./helpers/server');

const HOST = 'host';
const WAYS = ['LOGIN', 'RESUME_SESSION'];
const session = (id) => id.padEnd(64, '0').slice(0, 64);

describe('signing in with Google', () => {
  let dir;
  let server;
  let raw;
  let db;
  let guest;
  const sockets = [];

  const open = async (caps = 'rules') => {
    const ws = await connect(server.port, { ip: '192.0.2.10', caps });
    sockets.push(ws);
    return ws;
  };
  const profile = (sub, extra = {}) => ({ sub, email: `${sub}@example.test`, email_verified: true, name: `Person ${sub}`, picture: '', ...extra });
  const signIn = async (who, ws) => {
    const socket = ws || await open();
    const reply = await signInWithGoogle(socket, who);
    assert.equal(reply.type, 'LOGIN_SUCCESS', reply.message);
    return { ws: socket, user: reply.payload.user, sessionToken: reply.payload.sessionToken };
  };

  // The same person as before, on a session of theirs.
  const resume = async (id, ws) => {
    const socket = ws || await open();
    const reply = await request(socket, { type: 'RESUME_SESSION', payload: { token: session(id) } }, (m) => m.type === 'LOGIN_SUCCESS' || m.type === 'SESSION_INVALID');
    assert.equal(reply.type, 'LOGIN_SUCCESS', `session of ${id}`);
    return { ws: socket, user: reply.payload.user };
  };
  const account = (id, name = `Person ${id}`) => {
    db.upsertUser({ id, email: `${id}@example.test`, name, picture: '' });
    db.createSession(session(id), id, Math.floor(Date.now() / 1000) + 3600);
  };
  const entry = (id, by, extra = {}) => ({
    id, videoId: `vid${id}`.slice(0, 11).padEnd(11, '0'), title: `Song ${id}`, artist: 'Artist', thumbnail: '', duration: 200,
    score: 0, voters: {}, suggestedBy: by, suggestedByUsername: `Person ${by}`, ...extra,
  });
  const openRoom = (id, { queue, pendingSuggestions = [] }) => {
    db.createRoom({ id, name: `Room ${id}`, description: '', owner_id: HOST, color: 'x', is_public: 1, password: null });
    db.saveRoomState(id, { queue, currentTrack: queue[0], pendingSuggestions, progress: 0, isPlaying: false });
  };
  // Somebody without an account in a new channel, with a song in the queue, one
  // that waits for approval, and a vote.
  const enterAsGuest = async (roomId) => {
    const token = guest.issueToken();
    const visitor = guest.userFromId(guest.verifyToken(token));
    const byGuest = { suggestedByUsername: visitor.name, suggestedByIsGuest: true, suggestedByGuestTag: visitor.guestTag };
    openRoom(roomId, {
      queue: [entry('playing', HOST), entry('voted', HOST, { voters: { [visitor.id]: 'up' }, score: 1 }), entry('theirs', visitor.id, byGuest)],
      pendingSuggestions: [entry('waits', visitor.id, { ...byGuest, suggestedAt: Date.now() })],
    });
    const ws = await open();
    await request(ws, { type: 'GUEST_SESSION', payload: { token } }, (m) => m.type === 'GUEST_SESSION_OK');
    assert.equal((await joinRoom(ws, roomId)).type, 'state');
    return ws;
  };
  // What the host of a channel sees.
  const seenByHost = async (roomId) => {
    const { ws } = await resume(HOST);
    return (await joinRoom(ws, roomId)).payload;
  };
  const songs = (reply) => reply.payload.queue.map((t) => t.id);
  // Everything a page is sent from now on.
  const listen = (ws) => {
    const heard = [];
    ws.on('message', (data) => heard.push(String(data)));
    return heard;
  };

  before(async () => {
    dir = makeWorkDir();
    const cwd = process.cwd();
    process.chdir(dir); // db.js opens ./cuevote.db
    db = require('../db');
    guest = require('../guest');
    process.chdir(cwd);
    account(HOST);
    // The server reads the bans when it starts.
    for (const how of WAYS) {
      account(`banned-${how}`);
      db.addBan(`banned-${how}`, { reason: 'test' });
    }
    server = await startServer({ cwd: dir, env: { GOOGLE_CLIENT_ID: 'test-client-id' }, preload: [path.join(__dirname, 'helpers', 'google-probe.js')] });
    raw = new Database(path.join(dir, 'cuevote.db'));
    raw.pragma('busy_timeout = 5000');
  });

  after(async () => {
    for (const ws of sockets) ws.terminate();
    if (raw) raw.close();
    if (server) await server.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  describe('as somebody who was a guest in the channel until now', () => {
    const signsInAs = async (id, how, name = `Person ${id}`) => {
      const roomId = `guest-of-${id}`;
      const ws = await enterAsGuest(roomId);
      if (id.startsWith('removed')) db.addRoomRemoval(roomId, id, name);
      const { ws: page } = await resume(HOST);
      await joinRoom(page, roomId);
      const heard = listen(page);
      await (how === 'LOGIN' ? signIn(profile(id, { name }), ws) : resume(id, ws));
      const { queue, pendingSuggestions } = await seenByHost(roomId);
      await request(page, { type: 'LIST_BLOCKS' }, (m) => m.type === 'BLOCK_LIST'); // what was on its way has arrived
      return {
        ws,
        named: heard.join('').includes(name),
        queue: queue.map((t) => [t.id, t.score, t.suggestedByUsername]),
        waiting: pendingSuggestions.map((t) => [t.id, t.suggestedByUsername]),
      };
    };

    for (const how of WAYS) {
      it(`hands the guest's songs and votes to the account, under the name it shows (${how})`, async () => {
        for (const [id, name, shown] of [[`welcome-${how}`, 'Ada', 'Ada'], [`rude-${how}`, 'Cunt Face', null]]) {
          account(id, name);
          const { queue, waiting, named } = await signsInAs(id, how, name);
          assert.deepEqual(queue, [['playing', 0, `Person ${HOST}`], ['voted', 1, `Person ${HOST}`], ['theirs', 0, shown]]);
          assert.deepEqual(waiting, [['waits', shown]]);
          assert.equal(named, !!shown);
        }
      });

      for (const why of ['banned', 'removed']) {
        it(`takes them out when the account is ${why}, before the host reads its name (${how})`, async () => {
          const id = `${why}-${how}`;
          if (why === 'removed') account(id);
          const { ws, queue, waiting, named } = await signsInAs(id, how);
          assert.equal(named, false);
          assert.deepEqual(queue, [['playing', 0, `Person ${HOST}`], ['voted', 0, `Person ${HOST}`]]);
          assert.deepEqual(waiting, []);
          const vote = await request(ws, { type: 'VOTE', payload: { trackId: 'voted', voteType: 'up' } }, (m) => m.type === 'error', 5000);
          if (why === 'banned') assert.equal(vote.code, 'BANNED');
          else assert.match(vote.message, /^Not connected to a channel/, 'they are out as well');
        });
      }
    }
  });

  describe('and out again', () => {
    for (const how of WAYS) {
      it(`hides whom the account blocks until then (${how})`, async () => {
        const id = `blocks-${how}`;
        account(id);
        db.addBlock(id, 'noisy', 'Person noisy');
        openRoom(id, { queue: [entry('playing', HOST), entry('theirs', 'noisy')] });
        const { ws, sessionToken = session(id) } = await (how === 'LOGIN' ? signIn(profile(id)) : resume(id));
        assert.deepEqual(songs(await joinRoom(ws, id)), ['playing']);
        const after = await request(ws, { type: 'LOGOUT', payload: { token: sessionToken } }, (m) => m.type === 'state');
        assert.deepEqual(songs(after), ['playing', 'theirs']);
      });
    }
  });

  describe('as somebody who deleted an account before', () => {
    const createRoom = (ws) => request(ws, { type: 'CREATE_ROOM', payload: { name: 'Evening' } }, (m) => m.type === 'error' || m.type === 'ROOM_CREATED');

    // What the server could not write: every new row in `table` fails.
    const whileFailing = async (table, run) => {
      raw.exec(`CREATE TRIGGER test_fails BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'made to fail'); END`);
      try {
        await run();
      } finally {
        raw.exec('DROP TRIGGER test_fails');
      }
    };

    it('is not signed in when the ban or a removal of then could not be applied', async () => {
      db.addBanMarker('google', 'evader', 'test');
      account('leaver');
      openRoom('left-for-good', { queue: [entry('playing', HOST)] });
      db.addRoomRemoval('left-for-good', 'leaver', 'Person leaver');
      db.deleteUser('leaver');
      for (const [sub, table] of [['evader', 'user_bans'], ['leaver', 'room_removals']]) {
        const ws = await open();
        await whileFailing(table, async () => {
          assert.equal((await signInWithGoogle(ws, profile(sub))).message, 'Login failed. Please try again.');
        });
        assert.equal((await createRoom(ws)).code, 'ACCOUNT_REQUIRED', sub);
        await signIn(profile(sub), ws);
        assert.equal((await createRoom(ws)).code, sub === 'evader' ? 'BANNED' : 'TERMS_REQUIRED');
        assert.equal((await joinRoom(ws, 'left-for-good')).code, sub === 'leaver' ? 'REMOVED_FROM_ROOM' : undefined);
      }
    });

    it('is hidden at once from whoever blocked them then, who never reads the new name', async () => {
      for (const id of ['blocker', 'was-blocked']) account(id);
      db.addBlock('blocker', 'was-blocked', 'Person was-blocked');
      db.deleteUser('was-blocked');
      const ws = await enterAsGuest('blocked-again');
      const { ws: page } = await resume('blocker');
      assert.deepEqual(songs(await joinRoom(page, 'blocked-again')), ['playing', 'voted', 'theirs'], 'a guest like any other');
      const heard = listen(page);
      await signIn(profile('was-blocked', { name: 'New Name' }), ws);
      const { payload } = await request(page, { type: 'LIST_BLOCKS' }, (m) => m.type === 'BLOCK_LIST');
      assert.deepEqual(payload.items.map((item) => [item.name, item.nameNotKept]), [[null, true]]);
      assert.deepEqual(songs(await joinRoom(page, 'blocked-again')), ['playing', 'voted']);
      assert.ok(!heard.join('').includes('New Name'));
    });
  });

  describe('an address Google does not call verified', () => {
    const storedEmail = (sub) => raw.prepare('SELECT email FROM users WHERE id = ?').pluck().get(sub);
    const inDatabase = (text) => ['cuevote.db', 'cuevote.db-wal'].some((file) => fs.readFileSync(path.join(dir, file)).includes(text));

    it('is not stored, and the account goes on without one', async () => {
      const claimed = { email: 'victim@example.test', email_verified: false };
      const { ws, user, sessionToken } = await signIn(profile('claims', claimed));
      assert.equal(user.email, null);
      assert.equal(inDatabase('victim@example.test'), false);
      assert.match(storedEmail('claims'), /^google-[0-9a-f]{32}@no-email\.cuevote\.invalid$/);

      // Whoever really has the address can still sign up with it.
      const { user: owner } = await signIn(profile('victim'));
      assert.equal(owner.email, 'victim@example.test');
      await signIn(profile('claims', claimed));
      assert.equal(storedEmail('victim'), 'victim@example.test');

      // The placeholder is never shown, whichever message carries the account.
      const again = await open();
      const resumed = await request(again, { type: 'RESUME_SESSION', payload: { token: sessionToken } }, (m) => m.type === 'LOGIN_SUCCESS');
      assert.equal(resumed.payload.user.email, null);
      const accepted = await request(ws, { type: 'ACCEPT_TERMS', payload: { version: 1 } }, (m) => m.type === 'TERMS_ACCEPTED');
      assert.deepEqual([accepted.payload.user.id, accepted.payload.user.email], ['claims', null]);

      // Room for a second account without one, and a deletion of just one.
      await signIn(profile('silent', { email: undefined, email_verified: undefined }));
      const gone = await request(ws, { type: 'DELETE_ACCOUNT' }, (m) => m.type === 'DELETE_ACCOUNT_SUCCESS' || m.type === 'error');
      assert.equal(gone.type, 'DELETE_ACCOUNT_SUCCESS');
      assert.deepEqual(['claims', 'silent', 'victim'].map((sub) => !!storedEmail(sub)), [false, true, true]);
    });

    it('leaves an account that holds it from before, a confirmed one stays', async () => {
      await signIn(profile('older'));
      assert.equal(storedEmail('older'), 'older@example.test');
      await signIn(profile('older', { email: 'other@example.test', email_verified: false }));
      assert.equal(storedEmail('older'), 'older@example.test');
      const { user } = await signIn(profile('older', { email_verified: 'false' }));
      assert.equal(user.email, null);
      assert.match(storedEmail('older'), /@no-email\.cuevote\.invalid$/);
    });
  });
});
