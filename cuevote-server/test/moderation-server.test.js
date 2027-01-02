// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// User-content safety end to end: the real server in a child process with a
// throwaway database (helpers/server.js), spoken to over WebSockets.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const { makeWorkDir, startServer, connect, request, joinRoom, waitFor } = require('./helpers/server');

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

const PEOPLE = ['owner', 'alice', 'bob', 'carol', 'mallory', 'newbie', 'legacy', 'switcher', 'outdated', 'leaver', 'twice', 'thrice', 'wanderer'];
const MINT_SECRET = 'm'.repeat(32);
const ADMIN_TOKEN = 'a'.repeat(32);
const token = (id) => id.padEnd(64, '0').slice(0, 64);
const ROOM = 'e2e-room';
const LOCKED = 'e2e-locked';
const WANDER = 'e2e-wander';
const PASSWORD = 'party-4711';

describe('user-content safety over the wire', () => {
  let dir;
  let server;
  let adminPort;
  const sockets = [];

  // caps 'rules': a client that shows the community rules (the web client).
  const open = async (ip = '192.0.2.10', caps) => {
    const ws = await connect(server.port, { ip, caps });
    sockets.push(ws);
    return ws;
  };

  const signIn = async (id, ip, caps) => {
    const ws = await open(ip, caps);
    const reply = await request(ws, { type: 'RESUME_SESSION', payload: { token: token(id) } }, (m) => m.type === 'LOGIN_SUCCESS' || m.type === 'SESSION_INVALID');
    assert.equal(reply.type, 'LOGIN_SUCCESS', `sign-in of ${id}`);
    return ws;
  };

  // What the MCP server asks for on behalf of a connected AI assistant.
  const mint = async (body) => {
    const res = await fetch(`http://127.0.0.1:${adminPort}/internal/mint-session`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${MINT_SECRET}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: await res.json() };
  };

  const lobby = async (type = 'public', ws = null) => {
    const socket = ws || await open('192.0.2.250');
    const list = await request(socket, { type: 'LIST_ROOMS', payload: { type } }, (m) => m.type === 'ROOM_LIST');
    return list.payload.map((r) => r.id);
  };

  const reportRoom = (ws, roomId) => request(
    ws,
    { type: 'REPORT', payload: { kind: 'room', roomId, reason: 'hateful' } },
    (m) => m.type === 'REPORT_RECEIVED' || m.type === 'error',
  );

  before(async () => {
    dir = makeWorkDir();
    const cwd = process.cwd();
    process.chdir(dir); // db.js opens ./cuevote.db
    const db = require('../db');
    process.chdir(cwd);
    const expires = Math.floor(Date.now() / 1000) + 3600;
    for (const id of PEOPLE) {
      db.upsertUser({ id, email: `${id}@example.test`, name: `Person ${id}`, picture: '' });
      db.createSession(token(id), id, expires);
    }
    // Accounts whose name the lobby cannot show: one on the word list, one
    // without a name (Apple can sign in without one).
    for (const [id, name] of [['rude', 'Cunt Face'], ['nameless', null]]) {
      db.upsertUser({ id, email: `${id}@example.test`, name, picture: '' });
      db.createSession(token(id), id, expires);
    }
    // Accounts older than a week, whose channel reports count toward the lobby.
    {
      const Database = require('better-sqlite3');
      const raw = new Database(path.join(dir, 'cuevote.db'));
      raw.prepare('UPDATE users SET created_at = unixepoch() - 8 * 86400').run();
      // Everyone but the newcomers accepted the current community rules.
      raw.prepare("UPDATE users SET terms_version = 1 WHERE id NOT IN ('newbie', 'legacy')").run();
      // Accepted once, before the rules changed.
      raw.prepare("UPDATE users SET terms_version = 0 WHERE id = 'outdated'").run();
      raw.close();
    }
    db.createRoom({ id: ROOM, name: 'Late Night', description: 'Hosted by Person owner', owner_id: 'owner', color: 'x', is_public: 1, password: null });
    // Above full cost: bcryptjs lets other messages in at least once per check.
    db.createRoom({ id: LOCKED, name: 'Locked', description: '', owner_id: 'owner', color: 'x', is_public: 0, password: bcrypt.hashSync(PASSWORD, 13) });
    db.addRoomRemoval(LOCKED, 'bob', 'Person bob');
    db.createRoom({ id: 'mallory-room', name: 'Mallory Mix', description: '', owner_id: 'mallory', color: 'x', is_public: 1, password: null });
    db.addBan('mallory', { reason: 'test' });
    for (let n = 0; n < 300; n++) db.addBlock('thrice', `guest:somebody-${n}`);
    db.createRoom({ id: 'old-name', name: 'Fuck Mondays', description: '', owner_id: 'alice', color: 'x', is_public: 1, password: null });
    db.createRoom({ id: 'old-host', name: 'Old Host', description: 'Hosted by Cunt Face', owner_id: 'alice', color: 'x', is_public: 1, password: null });
    const entry = (id, by) => ({ id, videoId: `vid${id.padStart(8, '0')}`, title: `Song ${id}`, artist: 'Artist', thumbnail: '', duration: 200, score: 0, voters: {}, suggestedBy: by, suggestedByUsername: `Person ${by}` });
    db.saveRoomState(ROOM, { queue: [entry('1', 'owner'), entry('2', 'bob'), entry('3', 'alice'), entry('4', 'leaver')], currentTrack: entry('1', 'owner'), progress: 0, isPlaying: false });
    db.createRoom({ id: WANDER, name: 'Wander', description: '', owner_id: 'owner', color: 'x', is_public: 1, password: null });
    db.saveRoomState(WANDER, { queue: [entry('w1', 'owner'), entry('w2', 'wanderer'), entry('w3', 'owner')], currentTrack: entry('w1', 'owner'), progress: 0, isPlaying: false });
    adminPort = await freePort();
    server = await startServer({ cwd: dir, env: { MCP_SESSION_SECRET: MINT_SECRET, ADMIN_TOKEN, ADMIN_PORT: String(adminPort) } });
  });

  after(async () => {
    for (const ws of sockets) ws.terminate();
    if (server) await server.stop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  describe('community rules', () => {
    it('refuses a new channel before the rules are accepted, and takes it after', async () => {
      const ws = await signIn('newbie', '192.0.2.77', 'rules');
      const create = () => request(ws, { type: 'CREATE_ROOM', payload: { name: 'Newbie Night' } }, (m) => m.type === 'error' || m.type === 'ROOM_CREATED');
      assert.equal((await create()).code, 'TERMS_REQUIRED');
      await request(ws, { type: 'ACCEPT_TERMS', payload: { version: 1 } }, (m) => m.type === 'TERMS_ACCEPTED');
      assert.equal((await create()).type, 'ROOM_CREATED');
    });

    it('lets a client that cannot show the rules go on as before, and asks a new one', async () => {
      const create = (ws, name) => request(ws, { type: 'CREATE_ROOM', payload: { name } }, (m) => m.type === 'error' || m.type === 'ROOM_CREATED');
      const older = await signIn('legacy', '192.0.2.78');
      assert.equal((await create(older, 'Legacy Night')).type, 'ROOM_CREATED');
      const newer = await signIn('legacy', '192.0.2.78', 'radio, rules');
      assert.equal((await create(newer, 'Legacy Two')).code, 'TERMS_REQUIRED');
    });

    it('does not let a guest\'s acceptance on a socket count for the account that signs in there', async () => {
      const ws = await open('192.0.2.79', 'rules');
      await request(ws, { type: 'GUEST_SESSION', payload: {} }, (m) => m.type === 'GUEST_SESSION_OK');
      await request(ws, { type: 'ACCEPT_TERMS', payload: { version: 1 } }, (m) => m.type === 'TERMS_ACCEPTED');
      const login = await request(ws, { type: 'RESUME_SESSION', payload: { token: token('legacy') } }, (m) => m.type === 'LOGIN_SUCCESS');
      assert.equal(login.payload.user.terms_version, null);
      const reply = await request(ws, { type: 'CREATE_ROOM', payload: { name: 'Borrowed Rules' } }, (m) => m.type === 'error' || m.type === 'ROOM_CREATED');
      assert.equal(reply.code, 'TERMS_REQUIRED');
    });

    it('forgets the acceptance at sign-out, until the guest\'s device sends its own', async () => {
      // Signs out for good: its session is gone after this.
      const ws = await signIn('switcher', '192.0.2.80', 'rules');
      await request(ws, { type: 'JOIN_ROOM', payload: { roomId: ROOM } }, (m) => m.type === 'state');
      await request(ws, { type: 'LOGOUT', payload: { token: token('switcher') } }, (m) => m.type === 'state');
      await request(ws, { type: 'GUEST_SESSION', payload: {} }, (m) => m.type === 'GUEST_SESSION_OK');
      const suggest = () => request(ws, { type: 'SUGGEST_SONG', payload: { query: 'some song' } }, (m) => m.type === 'error');
      assert.equal((await suggest()).code, 'TERMS_REQUIRED');
      await request(ws, { type: 'ACCEPT_TERMS', payload: { version: 1 } }, (m) => m.type === 'TERMS_ACCEPTED');
      assert.notEqual((await suggest()).code, 'TERMS_REQUIRED');
    });

    it('connects an AI assistant only for an account that accepted the rules', async () => {
      const connectAi = (ws) => request(
        ws,
        { type: 'MCP_AUTHORIZE', payload: { handle: 'h'.repeat(43), shownClient: 'Assistant', shownHost: 'assistant.example' } },
        (m) => m.type === 'error' || m.type === 'MCP_AUTHORIZE_RESULT',
      );
      assert.equal((await connectAi(await signIn('legacy', '192.0.2.81', 'rules'))).code, 'TERMS_REQUIRED');
      assert.equal((await connectAi(await signIn('outdated', '192.0.2.81', 'rules'))).code, 'TERMS_REQUIRED');
      // A page from before the rules shows an error of its own; the text says what helps.
      const older = await connectAi(await signIn('legacy', '192.0.2.81'));
      assert.equal(older.code, 'TERMS_REQUIRED');
      assert.match(older.message, /reload this page and accept the community rules/);
      // Accepted: it goes on to the MCP server, which this test does not run.
      assert.equal((await connectAi(await signIn('alice', '192.0.2.82', 'rules'))).message, 'AI connection is not available.');
      assert.equal((await connectAi(await signIn('alice', '192.0.2.82'))).message, 'AI connection is not available.');
    });

    it('stops a connected assistant from suggesting when the rules change, until its account accepts them', async () => {
      // The assistant signs in as the account and says it knows the rules.
      const assistant = await signIn('outdated', '192.0.2.83', 'rules');
      await request(assistant, { type: 'JOIN_ROOM', payload: { roomId: ROOM } }, (m) => m.type === 'state');
      const suggest = () => request(assistant, { type: 'SUGGEST_SONG', payload: { query: 'some song' } }, (m) => m.type === 'error');
      assert.equal((await suggest()).code, 'TERMS_REQUIRED');
      const voted = await request(assistant, { type: 'VOTE', payload: { trackId: '3', voteType: 'up' } }, (m) => m.type === 'state_delta' || m.type === 'error');
      assert.equal(voted.type, 'state_delta', 'looking and voting go on');
      // The person accepts in the browser; the assistant's socket hears of it.
      const person = await signIn('outdated', '192.0.2.84', 'rules');
      await request(person, { type: 'ACCEPT_TERMS', payload: { version: 1 } }, (m) => m.type === 'TERMS_ACCEPTED');
      assert.notEqual((await suggest()).code, 'TERMS_REQUIRED');
    });
  });

  describe('bans', () => {
    it('refuses a new channel from a banned account', async () => {
      const ws = await signIn('mallory');
      const reply = await request(ws, { type: 'CREATE_ROOM', payload: { name: 'Another one' } }, (m) => m.type === 'error' || m.type === 'ROOM_CREATED');
      assert.equal(reply.code, 'BANNED');
    });

    it('keeps a banned owner\'s channel out of the lobby', async () => {
      assert.ok(!(await lobby()).includes('mallory-room'));
    });

    it('mints no session for a banned person\'s AI', async () => {
      assert.deepEqual(await mint({ userId: 'mallory' }), { status: 403, json: { error: 'user_banned' } });
    });
  });

  // cuevote-mcp/test/assistant-keys-server.test.mjs runs the whole chain.
  describe('the session of a connected AI assistant', () => {
    it('is refused for an approval from before the account, as for an account that does not exist', async () => {
      const Database = require('better-sqlite3');
      const raw = new Database(path.join(dir, 'cuevote.db'), { readonly: true });
      const { created_at: created } = raw.prepare("SELECT created_at FROM users WHERE id = 'alice'").get();
      raw.close();
      const nobody = await mint({ userId: 'no-such-account', approvedAt: created });
      assert.deepEqual(nobody, { status: 404, json: { error: 'user_not_found' } });
      // The last three are no times: refused, not taken for a request without one.
      for (const approvedAt of [created - 1, 0, null, 'soon', {}]) {
        assert.deepEqual(await mint({ userId: 'alice', approvedAt }), nobody, `approved at ${JSON.stringify(approvedAt)}`);
      }
      // In the same second, later, and from an MCP process that does not say.
      for (const body of [{ approvedAt: created }, { approvedAt: created + 86400 }, {}]) {
        const { status, json } = await mint({ userId: 'alice', ...body });
        assert.equal(status, 200, JSON.stringify(body));
        assert.match(json.token, /^[0-9a-f]{64}$/);
      }
    });
  });

  describe('blocks', () => {
    it('blocks the person behind an entry and lists them by name', async () => {
      const carol = await signIn('carol');
      const state = await request(carol, { type: 'JOIN_ROOM', payload: { roomId: ROOM } }, (m) => m.type === 'state');
      assert.equal(state.payload.queue.find((t) => t.id === '2').byPerson, true);

      const blocked = await request(carol, { type: 'BLOCK_USER', payload: { trackId: '2' } }, (m) => m.type === 'BLOCKED' || m.type === 'error');
      assert.equal(blocked.type, 'BLOCKED');
      assert.equal(blocked.payload.name, 'Person bob');

      const list = await request(carol, { type: 'LIST_BLOCKS' }, (m) => m.type === 'BLOCK_LIST');
      assert.deepEqual(list.payload.items.map((i) => i.name), ['Person bob']);
      assert.equal(list.payload.local, false);

      const unblocked = await request(carol, { type: 'UNBLOCK_USER', payload: { token: list.payload.items[0].token } }, (m) => m.type === 'UNBLOCKED');
      assert.equal(unblocked.payload.token, list.payload.items[0].token);
    });

    it('moves what a guest blocks into the account at sign-in, and names what a full list does not take', async () => {
      const signsIn = async (id) => {
        const ws = await open();
        await request(ws, { type: 'GUEST_SESSION', payload: {} }, (m) => m.type === 'GUEST_SESSION_OK');
        await joinRoom(ws, ROOM);
        const { payload: { token: sealed, name } } = await request(ws, { type: 'BLOCK_USER', payload: { trackId: '2' } }, (m) => m.type === 'BLOCKED');
        await request(ws, { type: 'RESUME_SESSION', payload: { token: token(id) } }, (m) => m.type === 'LOGIN_SUCCESS');
        const { payload } = await request(ws, { type: 'BLOCKS_SYNC', payload: { items: [{ token: sealed, name }] } }, (m) => m.type === 'BLOCK_LIST');
        assert.deepEqual([payload.imported, payload.local], [true, false]);
        return { sealed, left: payload.left, names: payload.items.map((item) => item.name) };
      };
      const room = await signsIn('twice');
      assert.deepEqual([room.names, room.left], [['Person bob'], []]);
      const full = await signsIn('thrice');
      assert.deepEqual([full.names.length, full.names.includes('Person bob'), full.left], [300, false, [full.sealed]]);
    });

    it('tells a guest that its list lives on its device', async () => {
      const ws = await open();
      await request(ws, { type: 'GUEST_SESSION', payload: {} }, (m) => m.type === 'GUEST_SESSION_OK');
      const list = await request(ws, { type: 'LIST_BLOCKS' }, (m) => m.type === 'BLOCK_LIST');
      assert.deepEqual(list.payload, { items: [], local: true });
    });
  });

  describe('removal from a channel', () => {
    it('keeps a removed account out, and a guest whose identity arrives after it joined', async () => {
      const owner = await signIn('owner');
      await request(owner, { type: 'JOIN_ROOM', payload: { roomId: ROOM } }, (m) => m.type === 'state');

      // A guest that has an identity, then is removed.
      const visitor = await open('192.0.2.77');
      const minted = await request(visitor, { type: 'GUEST_SESSION', payload: {} }, (m) => m.type === 'GUEST_SESSION_OK');
      const guestToken = minted.payload.guestToken;
      await request(visitor, { type: 'JOIN_ROOM', payload: { roomId: ROOM } }, (m) => m.type === 'state');
      const suggestedBy = minted.payload.user.id;
      assert.ok(suggestedBy.startsWith('guest:'));

      // As the owner's REMOVE_PARTICIPANT leaves it (covered in
      // moderation.test.js; a suggestion here would need YouTube).
      const cwd = process.cwd();
      process.chdir(dir);
      const db = require('../db');
      process.chdir(cwd);
      db.addRoomRemoval(ROOM, suggestedBy, null);

      // On its next visit it joins first and says who it is after.
      const late = await open('192.0.2.78');
      await request(late, { type: 'JOIN_ROOM', payload: { roomId: ROOM } }, (m) => m.type === 'state');
      const refused = await request(late, { type: 'GUEST_SESSION', payload: { token: guestToken } }, (m) => m.type === 'error' && m.code === 'REMOVED_FROM_ROOM');
      assert.equal(refused.code, 'REMOVED_FROM_ROOM');

      const again = await request(late, { type: 'JOIN_ROOM', payload: { roomId: ROOM } }, (m) => m.type === 'state' || m.type === 'error');
      assert.equal(again.code, 'REMOVED_FROM_ROOM');
    });

    it('takes no vote of somebody removed after they left for a channel that did not let them in', async () => {
      const [owner, wanderer] = [await signIn('owner'), await signIn('wanderer')];
      for (const ws of [owner, wanderer]) assert.equal((await joinRoom(ws, WANDER)).type, 'state');
      assert.equal((await joinRoom(wanderer, LOCKED)).code, 'PASSWORD_REQUIRED');
      await request(owner, { type: 'REMOVE_PARTICIPANT', payload: { trackId: 'w2' } }, (m) => m.type === 'PARTICIPANT_REMOVED');
      const vote = { type: 'VOTE', payload: { trackId: 'w3', voteType: 'up' } };
      assert.match((await request(wanderer, vote, (m) => m.type === 'error', 5000)).message, /^Not connected to a channel/);
      const { payload } = await joinRoom(owner, WANDER);
      assert.deepEqual(payload.queue.map((t) => [t.id, t.score]), [['w1', 0], ['w3', 0]]);
    });

    it('keeps out a removed account that signs in while its password is checked', async () => {
      // As a page that has just connected can send it: both in one write, so
      // the check is still running when the server learns who asks.
      const joinThenSignIn = async (id) => {
        const ws = await open();
        const heard = [];
        ws.on('message', (data) => heard.push(JSON.parse(data)));
        ws._socket.cork();
        const joined = joinRoom(ws, LOCKED, PASSWORD);
        ws.send(JSON.stringify({ type: 'RESUME_SESSION', payload: { token: token(id) } }));
        ws._socket.uncork();
        const reply = await joined;
        const order = heard.map((message) => message.type);
        assert.ok(order.includes('LOGIN_SUCCESS') && order.indexOf('LOGIN_SUCCESS') < order.indexOf(reply.type), `it signed in before the check ended: ${order}`);
        return reply;
      };
      assert.equal((await joinThenSignIn('bob')).code, 'REMOVED_FROM_ROOM');
      assert.equal((await joinThenSignIn('alice')).type, 'state', 'anybody else gets in');
    });
  });

  describe('terms', () => {
    it('records an account\'s acceptance and hands it back at the next sign-in', async () => {
      const bob = await signIn('bob');
      const reply = await request(bob, { type: 'ACCEPT_TERMS', payload: { version: 1 } }, (m) => m.type === 'TERMS_ACCEPTED' || m.type === 'error');
      assert.equal(reply.type, 'TERMS_ACCEPTED');
      assert.equal(reply.payload.user.terms_version, 1);
      const later = await open();
      const login = await request(later, { type: 'RESUME_SESSION', payload: { token: token('bob') } }, (m) => m.type === 'LOGIN_SUCCESS');
      assert.equal(login.payload.user.terms_version, 1);
    });
  });

  describe('word filter', () => {
    const create = (ws, payload) => request(ws, { type: 'CREATE_ROOM', payload }, (m) => m.type === 'error' || m.type === 'ROOM_CREATED');

    it('refuses a channel name with a word on the list', async () => {
      const reply = await create(await signIn('alice'), { name: 'F.U.C.K Mondays' });
      assert.equal(reply.code, 'TEXT_NOT_ALLOWED');
    });

    it('writes the host line from the account\'s name, never from the client', async () => {
      const reply = await create(await signIn('alice', '192.0.2.81'), { name: 'Sunday Brunch', description: 'Hosted by Cunt Face', showHost: true });
      assert.equal(reply.type, 'ROOM_CREATED');
      assert.equal(reply.payload.description, 'Hosted by Person alice');
      const row = (await request(await open('192.0.2.81'), { type: 'LIST_ROOMS', payload: { type: 'public' } }, (m) => m.type === 'ROOM_LIST'))
        .payload.find((r) => r.id === reply.payload.id);
      assert.equal(row.description, 'Hosted by Person alice');
    });

    it('opens the channel without a host line when the account shows no name', async () => {
      for (const id of ['rude', 'nameless']) {
        const reply = await create(await signIn(id, '192.0.2.82'), { name: `Night of ${id}`, description: 'Hosted by null', showHost: true });
        assert.equal(reply.type, 'ROOM_CREATED', id);
        assert.equal(reply.payload.description, null, id);
        const card = (await request(await open('192.0.2.82'), { type: 'LIST_ROOMS', payload: { type: 'public' } }, (m) => m.type === 'ROOM_LIST'))
          .payload.find((r) => r.id === reply.payload.id);
        assert.ok(!card.description, `${id}: no host line in the lobby`);
      }
    });

    it('keeps channels named before the filter out of the lobby, and their bad descriptions too', async () => {
      const alice = await signIn('alice');
      for (const how of ['asleep', 'in use']) {
        const list = await request(await open(), { type: 'LIST_ROOMS', payload: { type: 'public' } }, (m) => m.type === 'ROOM_LIST');
        assert.ok(!list.payload.some((r) => r.id === 'old-name'), how);
        assert.equal(list.payload.find((r) => r.id === 'old-host').description, null, how);
        assert.ok((await lobby('my_channels', alice)).includes('old-name'), `${how}: the owner still sees it`);
        for (const id of ['old-host', 'old-name']) assert.equal((await joinRoom(alice, id)).type, 'state');
      }
    });
  });

  describe('lobby', () => {
    it('tells only the owner that a card is theirs, for idle and loaded channels', async () => {
      const cards = async (ws) => (await request(ws, { type: 'LIST_ROOMS', payload: { type: 'public' } }, (m) => m.type === 'ROOM_LIST')).payload;
      const mine = (list, id) => list.find((r) => r.id === id).isMine;
      const owner = await cards(await signIn('owner'));
      const alice = await cards(await signIn('alice'));
      const anonymous = await cards(await open());
      assert.equal(mine(alice, 'old-host'), true);
      assert.equal(mine(owner, ROOM), true);
      assert.equal(mine(alice, ROOM), false);
      assert.equal(mine(owner, 'old-host'), false);
      assert.equal(mine(anonymous, ROOM), false);
      assert.ok(anonymous.every((r) => !('owner_id' in r)), 'no owner ids on cards');
    });
  });

  describe('reports', () => {
    it('answers a report, and a repeat of it the same', async () => {
      const alice = await signIn('alice');
      for (let i = 0; i < 2; i++) assert.deepEqual((await reportRoom(alice, ROOM)).payload, { reviewed: false });
    });

    // Whoever hears that their report is in can rely on it, and nobody can
    // watch how a flood of reports against a channel is going.
    it('stores every report it confirms, and answers the same however many there are', async () => {
      const Database = require('better-sqlite3');
      const raw = new Database(path.join(dir, 'cuevote.db'));
      const insert = raw.prepare("INSERT INTO reports (kind, reason, target_key, reporter, reporter_is_guest) VALUES ('room', 'hateful', 'room:old-host', ?, 1)");
      const onTarget = () => raw.prepare("SELECT COUNT(*) FROM reports WHERE target_key = 'room:old-host'").pluck().get();
      const answers = async () => {
        const ws = await open();
        await request(ws, { type: 'GUEST_SESSION', payload: {} }, (m) => m.type === 'GUEST_SESSION_OK');
        const heard = [];
        for (let i = 0; i < 7; i++) {
          const { type, code, payload } = await reportRoom(ws, 'old-host');
          heard.push([type, code, payload]);
        }
        return heard;
      };
      try {
        const first = await answers();
        assert.deepEqual(first[0], ['REPORT_RECEIVED', undefined, { reviewed: false }]);
        assert.equal(onTarget(), 1);
        for (let i = 1; i < 200; i++) insert.run(`crowd-${i}`);
        assert.deepEqual(await answers(), first);
        assert.equal(onTarget(), 201);
      } finally {
        raw.prepare("DELETE FROM reports WHERE target_key = 'room:old-host'").run();
        raw.close();
      }
    });

    it('turns away a malformed report, and a reason that is not in use yet', async () => {
      const ws = await signIn('carol');
      for (const reason of ['boring', 'mature']) {
        const reply = await request(ws, { type: 'REPORT', payload: { kind: 'room', roomId: ROOM, reason } }, (m) => m.type === 'error');
        assert.equal(reply.message, 'Invalid report.', reason);
      }
    });

    it('takes a channel out of the public lobby at three voices, but not out of its owner\'s list', async () => {
      assert.ok((await lobby()).includes(ROOM));
      await reportRoom(await signIn('bob'), ROOM);
      assert.ok((await lobby()).includes(ROOM), 'two accounts are not enough');
      await reportRoom(await signIn('carol'), ROOM);
      assert.ok(!(await lobby()).includes(ROOM), 'three accounts are');
      const owner = await signIn('owner');
      assert.ok((await lobby('my_channels', owner)).includes(ROOM));
    });
  });

  describe('operator API', () => {
    const admin = async (method, path, body) => {
      const res = await fetch(`http://127.0.0.1:${adminPort}${path}`, {
        method,
        headers: { Authorization: `Bearer ${ADMIN_TOKEN}`, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: res.status, json: await res.json() };
    };

    it('lists open reports without who sent them', async () => {
      const { status, json } = await admin('GET', '/admin/reports');
      assert.equal(status, 200);
      const ours = json.reports.filter((r) => r.room_id === ROOM);
      assert.equal(ours.length, 3);
      for (const r of ours) {
        assert.equal(r.reporter, undefined);
        assert.equal(r.target_user, 'owner');
        assert.match(r.reporter_tag, /^R-[0-9a-f]{8}$/);
        assert.match(r.target_tag, /^P-[0-9a-f]{8}$/);
      }
      assert.equal(new Set(ours.map((r) => r.reporter_tag)).size, 3, 'three people, three pseudonyms');
      assert.equal(new Set(ours.map((r) => r.target_tag)).size, 1);
    });

    it('shows one report with the count on its target and the lobby state', async () => {
      const { json: list } = await admin('GET', '/admin/reports');
      const first = list.reports.find((r) => r.room_id === ROOM);
      const { status, json } = await admin('GET', `/admin/reports/${first.id}`);
      assert.equal(status, 200);
      assert.deepEqual(json.openOnTarget, { reports: 3, reporters: 3 });
      assert.deepEqual([...json.openReporters].sort(), list.reports.filter((r) => r.room_id === ROOM).map((r) => r.reporter_tag).sort());
      assert.equal(json.hiddenFromLobby, true);
      assert.equal(json.targetBanned, false);
      assert.equal((await admin('GET', '/admin/reports/999999')).status, 404);
      assert.equal((await admin('GET', '/admin/reports?status=maybe')).status, 400);
    });

    it('dismisses every open report on a target at once, and the channel comes back', async () => {
      const { json: list } = await admin('GET', '/admin/reports');
      const first = list.reports.find((r) => r.room_id === ROOM);
      const bad = await admin('POST', `/admin/reports/${first.id}/resolve`, { status: 'ignored' });
      assert.equal(bad.status, 400);
      const { json } = await admin('POST', `/admin/reports/${first.id}/resolve`, { status: 'dismissed', resolution: 'harmless name' });
      assert.deepEqual(json, { ok: true, changed: 3, scope: 'target' });
      assert.ok((await lobby()).includes(ROOM));
      const { json: decided } = await admin('GET', '/admin/reports?status=dismissed');
      assert.equal(decided.reports.filter((r) => r.room_id === ROOM).length, 3);
      // A reporter who raises it again for the same reason hears that it was
      // looked at.
      assert.deepEqual((await reportRoom(await signIn('alice'), ROOM)).payload, { reviewed: true });
    });

    it('bans the person a report is about and closes the reports on them', async () => {
      const alice = await signIn('alice');
      await request(alice, { type: 'JOIN_ROOM', payload: { roomId: ROOM } }, (m) => m.type === 'state');
      const filed = await request(alice, { type: 'REPORT', payload: { kind: 'person', trackId: '2', reason: 'harassment' } }, (m) => m.type === 'REPORT_RECEIVED' || m.type === 'error');
      assert.equal(filed.type, 'REPORT_RECEIVED');
      const { json: list } = await admin('GET', '/admin/reports');
      const report = list.reports.find((r) => r.kind === 'person');
      assert.equal(report.target_user, 'bob');

      const { status, json } = await admin('POST', `/admin/reports/${report.id}/ban`, {});
      assert.equal(status, 200);
      assert.equal(json.userId, 'bob');
      assert.equal(json.person, report.target_tag);
      assert.equal(json.resolved, 1);
      const { json: bans } = await admin('GET', '/admin/bans');
      const ban = bans.bans.find((b) => b.user_id === 'bob');
      assert.equal(ban.report_id, report.id);
      assert.equal(ban.user_tag, report.target_tag, 'the same pseudonym in bans and reports');
      assert.equal((await admin('GET', `/admin/reports/${report.id}`)).json.targetBanned, true);

      const bob = await signIn('bob');
      const vote = await request(bob, { type: 'JOIN_ROOM', payload: { roomId: ROOM } }, (m) => m.type === 'state');
      assert.ok(vote);
      const refused = await request(bob, { type: 'VOTE', payload: { trackId: '3', voteType: 'up' } }, (m) => m.type === 'error');
      assert.equal(refused.code, 'BANNED');

      assert.deepEqual((await admin('POST', '/admin/users/bob/unban')).json, { ok: true, lifted: true, userId: 'bob' });
    });

    // The tools and the operator's command show a person as P-…, never by id.
    it('bans, unbans and deletes a person by pseudonym, and only one who carries it', async () => {
      const Database = require('better-sqlite3');
      const raw = new Database(path.join(dir, 'cuevote.db'));
      const secret = raw.prepare("SELECT value FROM server_config WHERE key = 'report_key_secret'").pluck().get();
      raw.prepare("INSERT INTO users (id, email, name) VALUES ('by-tag', 'by-tag@example.test', 'Person by-tag')").run();
      try {
        const tag = (id) => require('../pseudonyms').pseudonym(secret, 'P', id);
        const banned = () => raw.prepare("SELECT user_id FROM user_bans WHERE user_id IN ('by-tag', 'guest:by-tag') ORDER BY 1").pluck().all();
        const ban = await admin('POST', `/admin/users/${tag('by-tag')}/ban`, { reason: 'test' });
        assert.deepEqual([ban.status, ban.json.person, ban.json.userId, banned()], [200, tag('by-tag'), 'by-tag', ['by-tag']]);
        assert.deepEqual([(await admin('POST', `/admin/users/${tag('by-tag')}/unban`)).json.lifted, banned()], [true, []]);
        // A guest has no account: known while a report or a ban is about them.
        assert.equal((await admin('POST', `/admin/users/${tag('guest:by-tag')}/ban`)).status, 404);
        await admin('POST', '/admin/users/guest%3Aby-tag/ban');
        assert.deepEqual([(await admin('POST', `/admin/users/${tag('guest:by-tag')}/unban`)).json.lifted, banned()], [true, []]);

        assert.equal((await admin('POST', `/admin/users/${tag('by-tag')}/gdpr-delete`)).status, 200);
        assert.equal(raw.prepare("SELECT COUNT(*) FROM users WHERE id = 'by-tag'").pluck().get(), 0);
        for (const action of ['ban', 'unban', 'gdpr-delete']) {
          const { status, json } = await admin('POST', `/admin/users/${tag('by-tag')}/${action}`);
          assert.deepEqual([status, json.error], [404, 'unknown_person'], action);
        }

        // A pseudonym is short: among a few hundred thousand ids two share one.
        const seen = new Map();
        let pair = null;
        for (let i = 0; !pair; i++) {
          const id = `many-${i}`;
          if (seen.has(tag(id))) pair = [seen.get(tag(id)), id];
          seen.set(tag(id), id);
        }
        const insert = raw.prepare('INSERT INTO users (id, email, name) VALUES (?, ?, ?)');
        for (const id of pair) insert.run(id, `${id}@example.test`, id);
        for (const action of ['ban', 'unban', 'gdpr-delete']) {
          const { status, json } = await admin('POST', `/admin/users/${tag(pair[0])}/${action}`);
          assert.deepEqual([status, json.error], [409, 'ambiguous_person'], action);
        }
        const left = (table, column) => raw.prepare(`SELECT COUNT(*) FROM ${table} WHERE ${column} IN (?, ?)`).pluck().get(...pair);
        assert.deepEqual([left('users', 'id'), left('user_bans', 'user_id')], [2, 0]);
      } finally {
        raw.close();
      }
    });

    it('bans the person behind a kept report after their account is gone, and stores no id', async () => {
      const carol = await signIn('carol', '192.0.2.85');
      await request(carol, { type: 'JOIN_ROOM', payload: { roomId: ROOM } }, (m) => m.type === 'state');
      await request(carol, { type: 'REPORT', payload: { kind: 'person', trackId: '4', reason: 'hateful' } }, (m) => m.type === 'REPORT_RECEIVED');
      const { json: list } = await admin('GET', '/admin/reports');
      assert.equal(list.total, list.reports.length);
      const report = list.reports.find((r) => r.target_user === 'leaver');

      const gone = await admin('POST', '/admin/users/leaver/gdpr-delete');
      assert.equal(gone.status, 200);
      assert.equal(gone.json.dbDeleted, true);
      assert.equal(gone.json.reportsKept, 1);
      const again = await admin('POST', '/admin/users/leaver/gdpr-delete');
      assert.equal(again.status, 200, 'the report still names them');
      assert.deepEqual([again.json.dbDeleted, again.json.reportsKept], [false, 1]);
      assert.equal(again.json.reportsKeptUntil, gone.json.reportsKeptUntil);

      const open = await admin('GET', `/admin/reports/${report.id}`);
      assert.equal(open.json.targetBanned, false);
      const { status, json } = await admin('POST', `/admin/reports/${report.id}/ban`, { resolve: false });
      assert.equal(status, 200);
      assert.ok(json.keptUntil > Date.now() / 1000);
      assert.equal((await admin('GET', `/admin/reports/${report.id}`)).json.targetBanned, true);
      assert.ok(!(await admin('GET', '/admin/bans')).json.bans.some((b) => b.user_id === 'leaver'));
      const { json: markers } = await admin('GET', '/admin/ban-markers');
      assert.equal(markers.markers.length, 1);
      assert.ok(!JSON.stringify(markers).includes('leaver'));

      assert.equal((await admin('POST', `/admin/reports/${report.id}/resolve`, { status: 'resolved' })).json.changed, 1);
      assert.equal((await admin('GET', `/admin/reports/${report.id}`)).status, 404, 'decided, so nothing waits any more');
      assert.equal((await admin('POST', '/admin/users/leaver/gdpr-delete')).status, 404);
    });

    it('signs a deleted account out of its other connections, so that a ban on it holds', async () => {
      // Two devices each. One account is deleted by its owner, on the first
      // device, the other by the operator.
      const deletions = {
        twice: async (first) => request(first, { type: 'DELETE_ACCOUNT', payload: {} }, (m) => m.type === 'DELETE_ACCOUNT_SUCCESS'),
        thrice: async () => admin('POST', '/admin/users/thrice/gdpr-delete'),
      };
      for (const [id, erase] of Object.entries(deletions)) {
        const ip = id === 'twice' ? '192.0.2.86' : '192.0.2.87';
        const [first, second] = [await signIn(id, ip), await signIn(id, ip)];
        const heard = { first: [], second: [] };
        first.on('message', (data) => heard.first.push(JSON.parse(data).type));
        second.on('message', (data) => heard.second.push(JSON.parse(data).type));
        await request(second, { type: 'JOIN_ROOM', payload: { roomId: ROOM } }, (m) => m.type === 'state');
        await erase(first);
        await waitFor(() => heard.second.includes('SESSION_INVALID'), { what: `the other device of ${id} to hear it` });
        const vote = await request(second, { type: 'VOTE', payload: { trackId: '3', voteType: 'up' } }, (m) => m.type === 'error');
        assert.equal(vote.code, 'NO_IDENTITY', 'it no longer acts as the account');
        assert.equal(heard.first.includes('SESSION_INVALID'), id === 'thrice', 'the device that asked has its own answer');
      }
      assert.equal((await admin('POST', '/admin/users/twice/ban', { reason: 'late' })).status, 404, 'nobody has the id, and no report waits');
      assert.ok(!(await admin('GET', '/admin/bans')).json.bans.some((b) => b.user_id === 'twice'));
    });

    it('bans and unbans a guest id through the path, encoded as the MCP sends it', async () => {
      const id = 'guest:abc123';
      assert.equal((await admin('POST', `/admin/users/${encodeURIComponent(id)}/ban`, { reason: 'spam' })).status, 200);
      const { json } = await admin('GET', '/admin/bans');
      assert.ok(json.bans.some((b) => b.user_id === id && b.reason === 'spam'));
      assert.deepEqual((await admin('POST', `/admin/users/${encodeURIComponent(id)}/unban`)).json, { ok: true, lifted: true, userId: id });
    });

    it('refuses everything without the token', async () => {
      const res = await fetch(`http://127.0.0.1:${adminPort}/admin/reports`);
      assert.equal(res.status, 401);
    });
  });
});
