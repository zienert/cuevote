// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Sharing a video from another app into the channel (share-endpoint.js), end to
// end: the real server in a child process (helpers/server.js) with a made-up
// YouTube (helpers/server-probe.js).

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const Database = require('better-sqlite3');
const path = require('node:path');
const { makeWorkDir, startServer, connect, request, joinRoom } = require('./helpers/server');

const IP = '192.0.2.20';
const OWNER = { id: 'owner-sub', email: 'owner@example.test', name: 'Room Owner', picture: '' };
const FRIEND = { id: 'friend-sub', email: 'friend@example.test', name: 'A Friend', picture: '' };
const session = (id) => `${id}-session-token`;
const ROOMS = ['open', 'reviewed', 'members', 'short', 'gone', 'left', 'shut'];
const TIKTOK = 'https://www.tiktok.com/@somebody/video/7725553944243522846';

describe('sharing a video from another app', () => {
  let dir;
  let server;
  let db;
  let owner;
  let ids = 0;
  const sockets = [];
  const newVideo = () => `shared${String(++ids).padStart(5, '0')}`;
  const linkTo = (id) => `https://youtu.be/${id}?si=AbCdEfGhIjKlMnOp`;

  function post(body, { method = 'POST', raw = JSON.stringify(body) } = {}) {
    return new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1', port: server.port, path: '/api/share', method,
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(raw) },
      }, (res) => {
        let text = '';
        res.setEncoding('utf8').on('data', (chunk) => { text += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, ...(text ? JSON.parse(text) : {}) }));
      });
      req.on('error', reject);
      req.end(raw);
    });
  }

  const open = async (caps) => {
    const ws = await connect(server.port, { ip: IP, caps });
    sockets.push(ws);
    return ws;
  };
  const signIn = async (who) => {
    const ws = await open();
    await request(ws, { type: 'RESUME_SESSION', payload: { token: session(who.id) } }, (m) => m.type === 'LOGIN_SUCCESS');
    return ws;
  };
  const guestOn = async (caps) => {
    const ws = await open(caps);
    await request(ws, { type: 'GUEST_SESSION', payload: {} }, (m) => m.type === 'GUEST_SESSION_OK');
    return ws;
  };
  const ticketOn = async (ws) => (await request(ws, { type: 'GET_SHARE_TICKET' }, (m) => m.type === 'SHARE_TICKET')).payload;
  // A new guest in the room, with the ticket their app would hold.
  const guestIn = async (roomId, caps) => {
    const ws = await guestOn(caps);
    assert.equal((await joinRoom(ws, roomId)).type, 'state');
    return { ws, ...await ticketOn(ws) };
  };
  // The state after everything the owner sent before: a socket's messages are
  // handled in their order.
  const queueOf = async (roomId) => (await joinRoom(owner, roomId)).payload.queue;
  const asOwner = async (roomId, type, payload) => {
    await queueOf(roomId);
    owner.send(JSON.stringify({ type, payload }));
    return queueOf(roomId);
  };

  before(async () => {
    dir = makeWorkDir();
    const cwd = process.cwd();
    process.chdir(dir); // db.js opens ./cuevote.db
    const setup = require('../db');
    process.chdir(cwd);
    for (const who of [OWNER, FRIEND]) {
      setup.upsertUser(who);
      setup.createSession(session(who.id), who.id, Math.floor(Date.now() / 1000) + 3600);
    }
    for (const id of ROOMS) {
      setup.createRoom({ id, name: `Room ${id}`, description: 'test', owner_id: OWNER.id, color: 'from-gray-700 to-black', is_public: 1, password: null });
    }
    server = await startServer({ cwd: dir, env: { YOUTUBE_API_KEY: 'test-key' } });
    db = new Database(path.join(dir, 'cuevote.db'));
    owner = await signIn(OWNER);
    await asOwner('reviewed', 'UPDATE_SETTINGS', { suggestionMode: 'manual' });
    await asOwner('members', 'UPDATE_SETTINGS', { requireLogin: true });
    await asOwner('short', 'UPDATE_SETTINGS', { maxDuration: 120 });
  });

  after(async () => {
    for (const ws of sockets) ws.terminate();
    db?.close();
    if (server) await server.stop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('puts the video into the channel as the person, also once the page is gone', async () => {
    const { ws, ticket, roomId, expiresAt } = await guestIn('open');
    assert.equal(roomId, 'open');
    assert.ok(expiresAt > Date.now());
    const closed = new Promise((resolve) => ws.once('close', resolve));
    ws.close();
    await closed;

    const videoId = newVideo();
    const answer = await post({ ticket, text: `Watch this: ${linkTo(videoId)}` });
    assert.deepEqual(answer, { status: 200, ok: true, code: 'queued', title: `Video ${videoId}`, channel: 'Room open' });
    const entry = (await queueOf('open')).find((track) => track.videoId === videoId);
    assert.ok(entry);
    assert.equal(entry.suggestedByIsGuest, true);

    // The pause between two suggestions holds here as well.
    const again = await post({ ticket, text: linkTo(newVideo()) });
    assert.equal(again.status, 429);
    assert.equal(again.code, 'tooSoon');
    assert.ok(again.retryAfter >= 1 && again.retryAfter <= 5, `retryAfter ${again.retryAfter}`);
  });

  it('takes one of two that come at the same moment', async () => {
    const { ticket } = await guestIn('open');
    const answers = await Promise.all([1, 2].map(() => post({ ticket, text: linkTo(newVideo()) })));
    assert.deepEqual(answers.map(({ code }) => code).sort(), ['queued', 'tooSoon']);
  });

  it('says that the video waits where the host decides', async () => {
    const { ticket } = await guestIn('reviewed');
    const videoId = newVideo();
    assert.deepEqual(await post({ ticket, text: linkTo(videoId) }), { status: 200, ok: true, code: 'waiting', title: `Video ${videoId}`, channel: 'Room reviewed' });
    assert.equal((await queueOf('reviewed')).length, 0);
  });

  it('names the reason when the channel does not take the video', async () => {
    const { ticket } = await guestIn('short');
    assert.deepEqual(await post({ ticket, text: linkTo(newVideo()) }), { status: 422, ok: false, code: 'refused', reason: 'VIDEO_TOO_LONG', minutes: 2 });
  });

  it('spends no search on a link to another site, shared or typed', async () => {
    const { ws, ticket } = await guestIn('open');
    for (const text of [TIKTOK, `Look at this ${TIKTOK}`, 'no link at all', 'https://www.youtube.com/@somebody']) {
      assert.deepEqual(await post({ ticket, text }), { status: 422, ok: false, code: 'noLink' }, text);
    }
    for (const query of [TIKTOK, `Look at this ${TIKTOK}`, 'www.example.com/video']) {
      const reply = await request(ws, { type: 'SUGGEST_SONG', payload: { query } }, (m) => m.type === 'error' || m.type === 'success');
      assert.equal(reply.code, 'LINK_NOT_SUPPORTED', query);
    }
    assert.equal(server.youtubeCalls().search, 0);
    // None of them starts the pause: the right link may follow at once.
    assert.equal((await post({ ticket, text: linkTo(newVideo()) })).code, 'queued');
  });

  it('leaves it to the page where the person has something to do first', async () => {
    const stranger = await guestIn('members');
    assert.deepEqual(await post({ ticket: stranger.ticket, text: linkTo(newVideo()) }), { status: 401, ok: false, code: 'void' });

    // The rules: accepted on the page, they count from the next ticket on.
    const { ws, ticket } = await guestIn('open', 'rules');
    assert.equal((await post({ ticket, text: linkTo(newVideo()) })).code, 'void');
    const { TERMS_VERSION } = await import('../../cuevote-client/src/constants/safety.js');
    await request(ws, { type: 'ACCEPT_TERMS', payload: { version: TERMS_VERSION } }, (m) => m.type === 'TERMS_ACCEPTED');
    const renewed = await ticketOn(ws);
    assert.equal((await post({ ticket: renewed.ticket, text: linkTo(newVideo()) })).code, 'queued');
  });

  it('takes nothing more from whoever the host removed, nor in a closed or deleted channel', async () => {
    const { ticket } = await guestIn('left');
    const videoId = newVideo();
    assert.equal((await post({ ticket, text: linkTo(videoId) })).code, 'queued');
    const entry = (await queueOf('left')).find((track) => track.videoId === videoId);
    await asOwner('left', 'REMOVE_PARTICIPANT', { trackId: entry.id });
    assert.equal((await post({ ticket, text: linkTo(newVideo()) })).code, 'void');

    const shut = await guestIn('shut');
    db.prepare('UPDATE rooms SET closed_at = unixepoch() WHERE id = ?').run('shut');
    assert.equal((await post({ ticket: shut.ticket, text: linkTo(newVideo()) })).code, 'void');

    const gone = await guestIn('gone');
    // On a socket of its own: the server closes the ones in a deleted channel.
    const deleting = await signIn(OWNER);
    await joinRoom(deleting, 'gone');
    await request(deleting, { type: 'DELETE_ROOM' }, (m) => m.type === 'ROOM_DELETED');
    assert.equal((await post({ ticket: gone.ticket, text: linkTo(newVideo()) })).code, 'void');
  });

  it('suggests under the name an account has now, and not at all once it is deleted', async () => {
    const friend = await signIn(FRIEND);
    assert.equal((await joinRoom(friend, 'open')).type, 'state');
    const { ticket } = await ticketOn(friend);
    db.prepare('UPDATE users SET name = ? WHERE id = ?').run('Renamed Friend', FRIEND.id);
    const videoId = newVideo();
    assert.equal((await post({ ticket, text: linkTo(videoId) })).code, 'queued');
    assert.equal((await queueOf('open')).find((track) => track.videoId === videoId).suggestedByUsername, 'Renamed Friend');

    await request(friend, { type: 'DELETE_ACCOUNT' }, (m) => m.type === 'DELETE_ACCOUNT_SUCCESS' || m.type === 'error');
    assert.deepEqual(await post({ ticket, text: linkTo(newVideo()) }), { status: 401, ok: false, code: 'void' });
  });

  it('gives no ticket without a channel', async () => {
    const ws = await guestOn();
    ws.send(JSON.stringify({ type: 'GET_SHARE_TICKET' }));
    // Its next answer is the one to the next question.
    const next = await request(ws, { type: 'GET_LOGIN_NONCE' }, () => true);
    assert.equal(next.type, 'LOGIN_NONCE');
  });

  it('refuses what no app sends', async () => {
    const text = linkTo(newVideo());
    assert.deepEqual(await post({ ticket: 'A'.repeat(43), text }), { status: 401, ok: false, code: 'void' });
    for (const body of [{}, { text }, { ticket: 7, text }, { ticket: 'A'.repeat(43), text: '' }, { ticket: 'A'.repeat(43), text: 'x'.repeat(1001) }, [], null]) {
      assert.equal((await post(body)).status, 400, JSON.stringify(body)?.slice(0, 60));
    }
    assert.equal((await post(null, { raw: '{' })).status, 400);
    assert.equal((await post(null, { raw: 'x'.repeat(8 * 1024 + 1) })).status, 413);
    assert.equal((await post(null, { method: 'PUT', raw: '{}' })).status, 405);
  });
});

// In this process: the one above has no catalog to ask.
describe('sharing a song from Apple Music', () => {
  const GUEST = { id: 'guest-apple', name: 'Guest', isGuest: true, guestTag: 'AAAA' };
  let dir;
  let room;
  let listener;
  let Room;

  before(async () => {
    dir = makeWorkDir();
    const cwd = process.cwd();
    process.chdir(dir); // db.js opens ./cuevote.db
    const db = require('../db');
    process.chdir(cwd);
    Room = require('../Room');
    db.upsertUser(OWNER);
    db.createRoom({ id: 'apple', name: 'Apple Room', description: 'test', owner_id: OWNER.id, color: 'from-gray-700 to-black', is_public: 1, password: null });
    room = new Room('apple', 'Apple Room', 'test-key', { ...db.getRoom('apple'), provider: 'apple', apple_storefront: 'nl' });
    Room.setAppleCatalog({
      lookup: async (storefront, keys) => new Map(keys.map((key) => [key, { videoId: key, provider: 'apple', kind: 'song', title: 'A song', artist: 'Artist', thumbnail: '', duration: 200 }])),
    });
    const handle = require('../share-endpoint').setup({ db, rooms: new Map([['apple', room]]), wakeRoom: () => null, logger: console });
    listener = http.createServer(handle);
    await new Promise((resolve) => listener.listen(0, '127.0.0.1', resolve));
  });

  after(() => {
    Room.setAppleCatalog(null);
    listener.close();
    room.destroy();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const share = async (text) => {
    const { ticket } = require('../share-tickets').issue({ user: GUEST, roomId: 'apple' });
    const res = await fetch(`http://127.0.0.1:${listener.address().port}/api/share`, { method: 'POST', body: JSON.stringify({ ticket, text }) });
    return { status: res.status, ...await res.json() };
  };

  it('puts it into an Apple Music channel, where a YouTube video does not go', async () => {
    const answer = await share('https://music.apple.com/nl/album/an-album/1440000001?i=1440000002');
    assert.deepEqual(answer, { status: 200, ok: true, code: 'queued', title: 'A song', channel: 'Apple Room' });
    assert.deepEqual(room.state.queue.map((track) => track.videoId), ['am:song:1440000002']);
    room.state.queue = [];
    require('../share-tickets').forgetUser(GUEST.id);
    assert.deepEqual(await share(`https://youtu.be/${'a'.repeat(11)}`), { status: 422, ok: false, code: 'refused', reason: 'APPLE_MUSIC_ROOM' });
  });
});
