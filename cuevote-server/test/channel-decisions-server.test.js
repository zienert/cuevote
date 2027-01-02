// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// The owner's notice and the operator's decisions about one channel, end to
// end: the real server in a child process, its admin API, and a restart.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const Database = require('better-sqlite3');
const { makeWorkDir, freePort, startServer, connect, request, waitFor } = require('./helpers/server');

const ADMIN_TOKEN = 'a'.repeat(32);
const PASSWORD = 'party-4711';
const PEOPLE = ['owner', 'alice', 'bob', 'carol'];
const token = (id) => id.padEnd(64, '0').slice(0, 64);
const CLOSED = { type: 'error', code: 'ROOM_CLOSED', message: 'This channel is closed.' };
// The answer to a join names the channel that was asked for, as it was asked.
const closed = (roomId) => ({ ...CLOSED, roomId });

describe('one channel, its owner and the operator', () => {
  const sockets = [];
  let dir;
  let server;
  let adminPort;

  const start = async () => {
    server = await startServer({ cwd: dir, env: { ADMIN_TOKEN, ADMIN_PORT: String(adminPort) } });
  };
  const restart = async () => {
    for (const ws of sockets.splice(0)) ws.terminate();
    await server.stop();
    await start();
  };
  // A socket that keeps what it hears.
  const open = async (id) => {
    const ws = await connect(server.port, { ip: '192.0.2.10' });
    sockets.push(ws);
    ws.heard = [];
    ws.on('message', (data) => ws.heard.push(JSON.parse(data)));
    if (id === 'guest') await request(ws, { type: 'GUEST_SESSION', payload: {} }, (m) => m.type === 'GUEST_SESSION_OK');
    else if (id) await request(ws, { type: 'RESUME_SESSION', payload: { token: token(id) } }, (m) => m.type === 'LOGIN_SUCCESS');
    return ws;
  };
  const join = (ws, roomId, password) => request(ws, { type: 'JOIN_ROOM', payload: { roomId, ...(password && { password }) } }, (m) => m.type === 'state' || m.type === 'error');
  const list = async (ws, type) => (await request(ws, { type: 'LIST_ROOMS', payload: { type } }, (m) => m.type === 'ROOM_LIST')).payload;
  const card = async (ws, id, type = 'my_channels') => (await list(ws, type)).find((room) => room.id === id);
  const admin = async (method, route, body) => {
    const res = await fetch(`http://127.0.0.1:${adminPort}${route}`, {
      method,
      headers: { Authorization: `Bearer ${ADMIN_TOKEN}`, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    return { status: res.status, json: await res.json() };
  };
  const decide = (id, action, reason) => admin('POST', `/admin/rooms/${id}/${action}`, reason && { reason });
  const isLoaded = async (id) => (await admin('GET', `/admin/rooms/${id}`)).json.active;

  before(async () => {
    dir = makeWorkDir();
    adminPort = await freePort();
    const cwd = process.cwd();
    process.chdir(dir); // db.js opens ./cuevote.db
    const db = require('../db');
    process.chdir(cwd);
    const expires = Math.floor(Date.now() / 1000) + 3600;
    for (const id of [...PEOPLE, 'rude']) {
      db.upsertUser({ id, email: `${id}@example.test`, name: id === 'rude' ? 'Cunt Face' : `Person ${id}`, picture: '' });
      db.createSession(token(id), id, expires);
    }
    const raw = new Database(path.join(dir, 'cuevote.db'));
    raw.prepare('UPDATE users SET created_at = unixepoch() - 8 * 86400, terms_version = 1').run();
    raw.close();
    const create = (id, over = {}) => db.createRoom({ id, name: `Room ${id}`, description: '', owner_id: 'owner', color: 'x', is_public: 1, password: null, ...over });
    for (const id of ['reported', 'fine', 'asleep', 'busy']) create(id);
    create('rude-name', { name: 'Fuck Mondays' });
    create('link-only', { name: 'Fuck Tuesdays', is_public: 0 });
    create('quiz', { is_public: 0 });
    // Above full cost, so that the check takes long enough for a decision.
    create('locked', { is_public: 0, password: bcrypt.hashSync(PASSWORD, 13) });
    const entry = (id) => ({ id, videoId: id.padStart(11, '0'), title: `Song ${id}`, artist: 'Artist', thumbnail: '', duration: 200, score: 0, voters: {}, suggestedBy: 'owner', suggestedByUsername: 'Person owner', fetched_at: Math.floor(Date.now() / 1000) });
    db.saveRoomState('busy', { queue: [entry('1'), entry('2')], currentTrack: entry('1'), progress: 0, isPlaying: false });
    await start();
  });

  after(async () => {
    for (const ws of sockets) ws.terminate();
    if (server) await server.stop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('tells the owner why a channel is not in the lobby, and nobody else', async () => {
    const [owner, alice, guest] = [await open('owner'), await open('alice'), await open('guest')];
    assert.equal((await join(owner, 'reported')).payload.lobbyNotice, null);
    for (const ws of [alice, guest]) assert.equal('lobbyNotice' in (await join(ws, 'reported')).payload, false);
    for (const ws of [owner, alice, guest]) ws.heard.length = 0;

    for (const [id, reason] of [['alice', 'spam'], ['bob', 'illegal'], ['carol', 'spam']]) {
      const ws = await open(id);
      const reply = await request(ws, { type: 'REPORT', payload: { kind: 'room', roomId: 'reported', reason, note: 'their words' } }, (m) => ['REPORT_RECEIVED', 'error'].includes(m.type));
      assert.equal(reply.type, 'REPORT_RECEIVED');
    }
    const notice = { kind: 'reports', reasons: ['illegal', 'spam'] };
    await waitFor(() => owner.heard.some((m) => m.payload?.lobbyNotice), { what: 'the notice in the channel' });
    assert.deepEqual(owner.heard.find((m) => m.payload?.lobbyNotice).payload.lobbyNotice, notice);

    const mine = await list(owner, 'my_channels');
    assert.deepEqual(mine.filter((room) => 'lobbyNotice' in room).map((room) => [room.id, room.lobbyNotice]).sort(), [
      ['reported', notice],
      ['rude-name', { kind: 'name' }],
    ]);
    // Neither who reported nor what they wrote nor how many.
    for (const secret of ['alice', 'bob', 'carol', 'their words']) assert.ok(!JSON.stringify([mine, owner.heard]).includes(secret), secret);

    for (const ws of [alice, guest, await open()]) {
      for (const type of ['public', 'private', 'my_channels']) {
        assert.ok(!JSON.stringify(await list(ws, type)).includes('lobbyNotice'), type);
      }
      assert.ok(!JSON.stringify(ws.heard).includes('lobbyNotice'));
    }
    // The owner's own look at the lobby is everybody's.
    assert.ok(!JSON.stringify([await list(owner, 'public'), await list(owner, 'private')]).includes('lobbyNotice'));

    const { json: { reports } } = await admin('GET', '/admin/reports');
    owner.heard.length = 0;
    await admin('POST', `/admin/reports/${reports[0].id}/resolve`, { status: 'dismissed' });
    await waitFor(() => owner.heard.some((m) => m.payload?.lobbyNotice === null), { what: 'the end of the notice' });
    assert.equal('lobbyNotice' in await card(owner, 'reported'), false);
  });

  it('tells people that others do not see their name, and nobody else', async () => {
    const own = async (id) => (await open(id)).heard.find((m) => m.type === 'LOGIN_SUCCESS').payload.user;
    assert.equal((await own('rude')).name_hidden, true);
    assert.equal('name_hidden' in await own('alice'), false);
  });

  it('takes one channel out of the lobby and back, loaded or not, also after a restart', async () => {
    const guest = await open('guest');
    const inLobby = async (ws) => (await list(ws, 'public')).map((room) => room.id).includes('asleep');
    assert.equal(await inLobby(guest), true);
    assert.equal(await isLoaded('asleep'), false);
    const { status, json } = await decide('asleep', 'unlist', 'sexual');
    assert.equal(status, 200);
    assert.ok(Math.abs(json.at - Date.now() / 1000) < 60);
    assert.deepEqual({ ...json, at: 0 }, { ok: true, action: 'unlist', reason: 'sexual', at: 0, hiddenFromLobby: true });
    assert.equal(await inLobby(guest), false);

    await restart();
    const [owner, other] = [await open('owner'), await open('guest')];
    assert.equal(await inLobby(other), false);
    // The operator writes to the owner. The app says nothing of its own.
    assert.equal('lobbyNotice' in await card(owner, 'asleep'), false);
    // Whoever has the link still gets in, and it stays out while it is loaded.
    assert.equal((await join(other, 'asleep')).type, 'state');
    assert.equal(await isLoaded('asleep'), true);
    assert.equal(await inLobby(owner), false);

    assert.deepEqual((await decide('asleep', 'relist')).json, { ok: true, action: 'relist', reason: null, at: null, hiddenFromLobby: false });
    assert.equal(await inLobby(owner), true);
  });

  it('closes a channel for everybody: the owner, a guest and people with the link', async () => {
    const people = [await open('owner'), await open('alice'), await open('guest'), await open()];
    for (const ws of people) assert.equal((await join(ws, 'busy')).type, 'state');
    // Saved only now and then: closing keeps what was not saved yet.
    people[1].send(JSON.stringify({ type: 'VOTE', payload: { trackId: '2', voteType: 'up' } }));
    for (const ws of people) await waitFor(() => ws.heard.some((m) => JSON.stringify(m).includes('"score":1')), { what: 'the vote' });
    for (const ws of people) ws.heard.length = 0;
    const { json } = await decide('busy', 'close', 'illegal');
    assert.deepEqual({ ...json, at: 0 }, { ok: true, action: 'close', reason: 'illegal', at: 0, left: 4, hiddenFromLobby: true });
    for (const ws of people) {
      await waitFor(() => ws.heard.length > 0, { what: 'the word that it is closed' });
      assert.deepEqual(ws.heard, [CLOSED]);
      assert.deepEqual(await join(ws, 'busy'), closed('busy'));
      // In any case, as links are typed.
      assert.deepEqual(await join(ws, 'BUSY'), closed('BUSY'));
    }
    assert.equal(await isLoaded('busy'), false, 'nobody wakes it');

    await restart();
    const again = [await open('owner'), await open('alice'), await open('guest'), await open()];
    for (const ws of again) {
      assert.deepEqual(await join(ws, 'busy'), closed('busy'));
      for (const type of ['public', 'private']) assert.equal(await card(ws, 'busy', type), undefined);
    }
    const own = await card(again[0], 'busy');
    assert.equal(own.isMine, true, 'the owner still sees that it is there');
    assert.equal('lobbyNotice' in own, false);

    // Nothing was deleted.
    assert.deepEqual((await decide('busy', 'reopen')).json, { ok: true, action: 'reopen', reason: null, at: null, hiddenFromLobby: false });
    const { payload } = await join(again[2], 'busy');
    assert.deepEqual(payload.queue.map((track) => [track.title, track.score]), [['Song 1', 0], ['Song 2', 1]]);
  });

  it('closes a channel with a password too, even while somebody waits for the check', async () => {
    const [owner, guest, late] = [await open('owner'), await open('guest'), await open('alice')];
    const answer = join(late, 'locked', PASSWORD);
    assert.equal((await decide('locked', 'close', 'spam')).json.left, 0, 'the check is still running');
    assert.deepEqual(await answer, closed('locked'));
    assert.equal(await isLoaded('locked'), false);
    // Before the password: neither a wrong one nor none is worth asking for.
    for (const password of [PASSWORD, 'wrong', undefined]) assert.deepEqual(await join(guest, 'locked', password), closed('locked'));
    assert.deepEqual(await join(owner, 'locked'), closed('locked'));
    await decide('locked', 'reopen');
    for (const [ws, password] of [[owner], [guest, PASSWORD]]) assert.equal((await join(ws, 'locked', password)).type, 'state');
  });

  it('stops the programme of a channel, loaded or not, and shows the operator what is in it', async () => {
    const programme = { title: 'Quiz night', startsAt: Date.now() + 3600e3, items: [{ videoId: 'aaaaaaaaaaa', start: 30, end: 90 }] };
    const shown = async () => (await admin('GET', '/admin/rooms/quiz')).json;
    const stop = (id = 'quiz') => admin('POST', `/admin/rooms/${id}/stop-programme`);
    const nothing = { status: 200, json: { ok: true, action: 'stop-programme', stopped: false } };
    const done = { status: 200, json: { ok: true, action: 'stop-programme', stopped: true } };
    assert.equal((await shown()).programme, null);
    assert.deepEqual(await stop(), nothing);

    const [owner, guest] = [await open('owner'), await open('guest')];
    for (const ws of [owner, guest]) await join(ws, 'quiz');
    owner.send(JSON.stringify({ type: 'PROGRAMME_SAVE', msgId: 'p1', payload: programme }));
    await waitFor(() => guest.heard.some((m) => m.payload?.programme?.phase === 'upcoming'), { what: 'the programme' });
    assert.deepEqual((await shown()).state.programme.items.map((item) => [item.videoId, item.start, item.end]), [['aaaaaaaaaaa', 30, 90]]);

    await restart();
    const { active, programme: asleep } = await shown();
    assert.deepEqual([active, asleep], [false, { phase: 'upcoming', startsAt: programme.startsAt, items: programme.items }], 'without the name its host gave it');
    assert.deepEqual(await stop(), done);
    assert.deepEqual(await stop(), nothing);
    assert.equal((await shown()).programme.phase, 'ended');

    // The host may plan the next one, and it can be stopped while people are there.
    const again = [await open('owner'), await open('guest')];
    for (const ws of again) await join(ws, 'quiz');
    again[0].send(JSON.stringify({ type: 'PROGRAMME_SAVE', msgId: 'p2', payload: programme }));
    await waitFor(() => again[1].heard.some((m) => m.payload?.programme?.phase === 'upcoming'), { what: 'the next programme' });
    again[1].heard.length = 0;
    assert.deepEqual(await stop(), done);
    await waitFor(() => again[1].heard.some((m) => m.payload && 'programme' in m.payload), { what: 'the end of it' });
    assert.equal(again[1].heard.findLast((m) => m.payload && 'programme' in m.payload).payload.programme, null, 'guests see nothing of the list');
    assert.deepEqual(await stop('no-such-room'), { status: 404, json: { error: 'room_not_found' } });
  });

  it('needs a reason from the list and a channel that is there', async () => {
    for (const action of ['unlist', 'close']) {
      for (const reason of [undefined, 'boring', 'mature']) {
        const { status, json } = await decide('fine', action, reason);
        assert.deepEqual([status, json.error], [400, 'unknown_reason'], `${action} ${reason}`);
      }
      assert.deepEqual(await decide('no-such-room', action, 'spam'), { status: 404, json: { error: 'room_not_found' } });
    }
    for (const action of ['relist', 'reopen']) assert.equal((await decide('no-such-room', action)).status, 404);
    assert.equal((await join(await open(), 'fine')).type, 'state');
  });
});
