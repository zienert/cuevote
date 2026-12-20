// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// The guests of one venue share its network and its public address. The real
// server in a child process (helpers/server.js) must keep a socket for every
// one of them, however many come.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { makeWorkDir, startServer, connect, request } = require('./helpers/server');

const VENUE_IP = '198.51.100.7';
const GUESTS = 40;

describe('many guests behind one address', () => {
  let dir;
  let server;
  const sockets = [];

  before(async () => {
    dir = makeWorkDir();
    server = await startServer({ cwd: dir });
  });

  after(async () => {
    for (const ws of sockets) ws.terminate();
    if (server) await server.stop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('keeps every socket open and answering', async () => {
    for (let i = 0; i < GUESTS; i++) sockets.push(await connect(server.port, { ip: VENUE_IP }));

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
});
