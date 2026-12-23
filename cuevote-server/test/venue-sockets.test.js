// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// The guests of one venue share its network and its public address. The real
// server in a child process (helpers/server.js) must keep a socket and give a
// guest identity to every one of them, however many come at once.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { once } = require('node:events');
const { makeWorkDir, startServer, connect, request, waitFor } = require('./helpers/server');

const VENUE_IP = '198.51.100.7';
const GUESTS = 80;

describe('many guests behind one address', () => {
  let dir;
  let server;
  const sockets = [];

  before(async () => {
    dir = makeWorkDir();
    const cwd = process.cwd();
    process.chdir(dir); // db.js opens ./cuevote.db
    const db = require('../db');
    process.chdir(cwd);
    db.upsertUser({ id: 'host', email: 'host@example.test', name: 'Host', picture: '' });
    for (let i = 0; i < 100; i++) {
      db.createRoom({ id: `room-${i}`, name: `Room ${i}`, description: 'x'.repeat(3000), owner_id: 'host', color: '', is_public: 1, password: null });
    }
    server = await startServer({ cwd: dir });
    for (let i = 0; i < GUESTS; i++) sockets.push(await connect(server.port, { ip: VENUE_IP }));
  });

  after(async () => {
    for (const ws of sockets) ws.terminate();
    if (server) await server.stop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('keeps every socket open and answering', async () => {
    // A refused socket would be closed by now.
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(sockets.filter((ws) => ws.readyState !== ws.OPEN).length, 0, 'no guest was turned away');

    const replies = await Promise.all(sockets.map((ws) => request(
      ws,
      { type: 'LIST_ROOMS', payload: { type: 'public' } },
      (m) => m.type === 'ROOM_LIST' || m.type === 'error',
    )));
    assert.deepEqual(replies.filter((r) => r.type === 'error'), [], 'every guest gets the lobby');
  });

  it('gives every new guest an identity of their own', async () => {
    const replies = await Promise.all(sockets.map((ws) => request(
      ws,
      { type: 'GUEST_SESSION' },
      (m) => m.type === 'GUEST_SESSION_OK' || m.type === 'error',
    )));
    assert.deepEqual(replies.filter((r) => r.type === 'error'), [], 'no guest is asked to sign in');
    const ids = new Set(replies.map((r) => r.payload.user.id));
    assert.equal(ids.size, GUESTS, 'each guest is somebody else');
  });

  it('keeps a guest on the same identity', async () => {
    const isOk = (m) => m.type === 'GUEST_SESSION_OK';
    const first = await request(sockets[0], { type: 'GUEST_SESSION' }, isOk);
    const again = await request(sockets[0], { type: 'GUEST_SESSION' }, isOk);
    assert.equal(again.payload.user.id, first.payload.user.id, 'asking again gives the same identity');

    const back = await connect(server.port, { ip: VENUE_IP });
    sockets.push(back);
    const returned = await request(back, { type: 'GUEST_SESSION', payload: { token: first.payload.guestToken } }, isOk);
    assert.equal(returned.payload.user.id, first.payload.user.id, 'a stored token brings the same guest back');
  });

  const cutOff = () => server.output().split('reads none of its answers').length - 1;

  it('cuts off a socket that asks on and on without reading, and only that one', async () => {
    const [reads, mute] = sockets;
    const lobby = { type: 'LIST_ROOMS', payload: { limit: 100 } };
    mute.pause();
    mute.on('error', () => { /* the server has cut it off */ });
    for (let i = 0; i < 50; i++) {
      mute.send(JSON.stringify(lobby));
      await request(reads, lobby, (m) => m.type === 'ROOM_LIST');
    }
    await waitFor(() => {
      mute.send(JSON.stringify({ type: 'PING' }));
      return cutOff() > 0;
    }, { what: 'the end of the socket that reads nothing' });
    await request(reads, { type: 'PING' }, (m) => m.type === 'PONG');
    assert.equal(cutOff(), 1);
  });

  it('answers pings of the protocol, and cuts off a socket that floods it with them', async () => {
    const [reads, , floods] = sockets;
    const ended = once(floods, 'close');
    floods.on('error', () => { /* the server has cut it off */ });
    let answered = 0;
    floods.on('pong', () => { answered++; });
    for (let i = 0; i < 60; i++) floods.ping();
    await waitFor(() => answered === 60, { what: 'the answers to 60 pings' });
    assert.equal(floods.readyState, floods.OPEN);
    floods.ping();
    await ended;
    const noted = () => server.output().split('floods the server with pings').length - 1;
    await waitFor(() => noted() > 0, { what: 'the line in the log' }); // can come after the end of the socket
    assert.equal(noted(), 1);
    await request(reads, { type: 'PING' }, (m) => m.type === 'PONG');
  });
});
