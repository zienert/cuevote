// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// The lobby names the host of a channel only if they say so: everybody reads
// it, also without an account. The real server in a child process.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { makeWorkDir, startServer, connect, request } = require('./helpers/server');

const HOST = { id: 'host-sub', email: 'host@example.test', name: '  Anna Host ', picture: '' };
const NAMELESS = { id: 'nameless-sub', email: 'nameless@example.test', name: '', picture: '' };
const LONG_NAME = { id: 'long-sub', email: 'long@example.test', name: '🎺'.repeat(101), picture: '' };

describe('the host in the lobby', () => {
  let dir;
  let db;
  let server;
  let visitor;
  const sockets = [];

  before(async () => {
    process.env.NODE_ENV = 'production'; // see account-deletion.test.js
    dir = makeWorkDir();
    const cwd = process.cwd();
    process.chdir(dir); // db.js opens ./cuevote.db
    db = require('../db');
    process.chdir(cwd);
    for (const user of [HOST, NAMELESS, LONG_NAME]) db.upsertUser(user);
    server = await startServer({ cwd: dir });
    visitor = await open();
  });

  after(async () => {
    for (const ws of sockets) ws.terminate();
    if (server) await server.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function open() {
    const ws = await connect(server.port);
    sockets.push(ws);
    return ws;
  }

  async function signedIn(user) {
    const token = crypto.randomBytes(32).toString('hex');
    db.createSession(token, user.id, Math.floor(Date.now() / 1000) + 3600);
    const ws = await open();
    assert.equal((await request(ws, { type: 'RESUME_SESSION', payload: { token } }, (m) => m.type === 'LOGIN_SUCCESS' || m.type === 'SESSION_INVALID')).type, 'LOGIN_SUCCESS');
    return ws;
  }

  const create = async (ws, payload) => (await request(ws, { type: 'CREATE_ROOM', payload }, (m) => m.type === 'ROOM_CREATED')).payload.id;
  // The line the lobby has for each channel, as a visitor without an account gets it.
  async function lines(ws = visitor) {
    const all = {};
    for (const type of ['public', 'private']) {
      const { payload } = await request(ws, { type: 'LIST_ROOMS', payload: { type } }, (m) => m.type === 'ROOM_LIST');
      for (const room of payload) all[room.id] = room.description;
    }
    return all;
  }

  it('names a host only if they say so', async () => {
    const host = await signedIn(HOST);
    const locked = { isPrivate: true, password: 'correct horse' };
    const wanted = {
      [await create(host, { name: 'Public' })]: '',
      [await create(host, { name: 'Public with name', showHost: true })]: 'Hosted by Anna Host',
      [await create(host, { name: 'Public without', showHost: false })]: '',
      [await create(host, { name: 'Locked', ...locked })]: '',
      [await create(host, { name: 'Locked with name', ...locked, showHost: true })]: 'Hosted by Anna Host',
      [await create(host, { name: 'Locked without', ...locked, showHost: false })]: '',
      // A client from before, which put the name there itself.
      [await create(host, { name: 'Older client', description: 'Hosted by Anna Host' })]: '',
      [await create(await signedIn(NAMELESS), { name: 'No name', showHost: true })]: '',
      [await create(await signedIn(LONG_NAME), { name: 'Long name', showHost: true })]: `Hosted by ${'🎺'.repeat(100)}`,
    };
    assert.deepEqual(await lines(), wanted);

    // Asleep, a channel comes from the database.
    await server.stop();
    server = await startServer({ cwd: dir });
    visitor = await open();
    assert.deepEqual(await lines(), Object.fromEntries(Object.entries(wanted).map(([id, line]) => [id, line || null])));
  });

  it('takes the name off the channels from before, once', async () => {
    await server.stop();
    const room = (id, extra) => db.createRoom({ id, name: id, description: 'Hosted by Anna Host', owner_id: HOST.id, color: '', is_public: 0, password: 'a hash', ...extra });
    room('old-locked');
    room('old-locked-words', { description: 'Every Friday' });
    room('old-public', { is_public: 1, password: null });
    room('old-public-words', { is_public: 1, password: null, description: 'Community Station' });
    const raw = new Database(path.join(dir, 'cuevote.db')); // db.js exposes no SQL
    raw.exec('DELETE FROM schema_version WHERE version = 16');
    server = await startServer({ cwd: dir });
    visitor = await open();
    const old = Object.fromEntries(Object.entries(await lines()).filter(([id]) => id.startsWith('old-')));
    assert.deepEqual(old, { 'old-locked': null, 'old-locked-words': 'Every Friday', 'old-public': null, 'old-public-words': 'Community Station' });

    // Whoever says so later keeps it.
    await server.stop();
    raw.exec("UPDATE rooms SET description = 'Hosted by Anna Host' WHERE id = 'old-locked'");
    raw.close();
    server = await startServer({ cwd: dir });
    visitor = await open();
    assert.equal((await lines())['old-locked'], 'Hosted by Anna Host');
  });
});
