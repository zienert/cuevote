// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// The rules in moderation.js, against a real database and real rooms.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let db;
let Room;
let moderation;
let guest;
const rooms = new Map();
const clients = new Set();
let cwd;
let dir;
let netCounter = 0;

function socket(user, { roomId = null, netKey } = {}) {
  const ws = {
    id: `ws-${Math.random().toString(36).slice(2)}`,
    readyState: 1,
    user,
    roomId,
    netKey: netKey || `198.51.100.${++netCounter}`,
    _messages: [],
    send(data) { this._messages.push(JSON.parse(data)); },
    close() { this.readyState = 3; },
  };
  clients.add(ws);
  return ws;
}

const account = (id) => ({ id, name: `Person ${id}` });
const track = (id, suggestedBy, extra = {}) => ({
  id, videoId: `vid-${id}`, title: `Song ${id}`, artist: 'Artist', score: 0, voters: {},
  suggestedBy, suggestedByUsername: suggestedBy ? `Person ${suggestedBy}` : null, ...extra,
});

function openRoom(id, ownerId, queue = []) {
  db.createRoom({ id, name: `Room ${id}`, description: '', owner_id: ownerId, color: 'x', is_public: 1, password: null });
  const room = new Room(id, `Room ${id}`, null, db.getRoom(id));
  room.state.queue = queue;
  room.state.currentTrack = queue[0] || null;
  rooms.set(id, room);
  return room;
}

function reportRow(id) {
  return db.getReport(id);
}

function lastReport() {
  return db.listReports({ status: 'all', limit: 1 })[0];
}

describe('moderation', () => {
  before(() => {
    process.env.NODE_ENV = 'test';
    cwd = process.cwd();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cuevote-moderation-'));
    process.chdir(dir);
    db = require('../db');
    Room = require('../Room');
    moderation = require('../moderation');
    guest = require('../guest');
    for (const id of ['owner', 'alice', 'bob', 'carol', 'dave', 'erin', 'frank', 'grace']) {
      db.upsertUser({ id, email: `${id}@example.test`, name: `Person ${id}`, picture: '' });
    }
    moderation.init({ rooms, clients });
  });

  after(() => {
    for (const room of rooms.values()) room.destroy();
    try { require('../db-async').shutdown(); } catch { /* never started */ }
    process.chdir(cwd);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  describe('reports', () => {
    it('files a report about a channel and counts a repeat once', () => {
      openRoom('lobby-one', 'owner');
      const ws = socket(account('alice'));
      assert.deepEqual(moderation.fileReport(ws, { kind: 'room', roomId: 'lobby-one', reason: 'spam' }), { ok: true, duplicate: false });
      assert.deepEqual(moderation.fileReport(ws, { kind: 'room', roomId: 'lobby-one', reason: 'hateful' }), { ok: true, duplicate: true });
      assert.deepEqual(db.openReportCount('room:lobby-one'), { reports: 1, reporters: 1 });
      const row = lastReport();
      assert.equal(row.room_name, 'Room lobby-one');
      assert.equal(row.target_user, 'owner');
      assert.equal(row.reason, 'spam');
    });

    it('keeps the reporter only as a hash', () => {
      const conn = require('better-sqlite3')(path.join(dir, 'cuevote.db'));
      const rows = JSON.stringify(conn.prepare('SELECT * FROM reports').all());
      conn.close();
      assert.ok(!rows.includes('alice'));
    });

    it('refuses a report about your own channel, and about one that is gone', () => {
      const ws = socket(account('owner'));
      assert.equal(moderation.fileReport(ws, { kind: 'room', roomId: 'lobby-one', reason: 'spam' }).code, 'CANNOT_TARGET_SELF');
      assert.equal(moderation.fileReport(ws, { kind: 'room', roomId: 'no-such-room', reason: 'spam' }).code, 'TARGET_GONE');
    });

    it('needs an identity', () => {
      const ws = socket(null);
      assert.equal(moderation.fileReport(ws, { kind: 'room', roomId: 'lobby-one', reason: 'spam' }).code, 'NO_IDENTITY');
    });

    it('reports an entry together with who suggested it', () => {
      openRoom('entries', 'owner', [track('t0', 'owner'), track('t1', 'bob'), track('t2', 'System', { suggestedByUsername: 'Channel Mix' })]);
      const ws = socket(account('alice'), { roomId: 'entries' });
      assert.equal(moderation.fileReport(ws, { kind: 'track', trackId: 't1', reason: 'sexual', note: 'see title' }).ok, true);
      const row = lastReport();
      assert.equal(row.kind, 'track');
      assert.equal(row.target_key, 'track:entries:vid-t1');
      assert.equal(row.video_title, 'Song t1');
      assert.equal(row.target_user, 'bob');
      assert.equal(row.target_name, 'Person bob');
      assert.equal(row.note, 'see title');
    });

    it('reports the person behind an entry, once across channels', () => {
      openRoom('entries-2', 'owner', [track('u0', 'owner'), track('u1', 'bob')]);
      const here = socket(account('carol'), { roomId: 'entries' });
      const there = socket(account('carol'), { roomId: 'entries-2' });
      assert.equal(moderation.fileReport(here, { kind: 'person', trackId: 't1', reason: 'harassment' }).duplicate, false);
      assert.equal(moderation.fileReport(there, { kind: 'person', trackId: 'u1', reason: 'harassment' }).duplicate, true);
      assert.equal(lastReport().target_key, 'person:bob');
    });

    it('does not let anyone report themselves', () => {
      const ws = socket(account('bob'), { roomId: 'entries' });
      assert.equal(moderation.fileReport(ws, { kind: 'person', trackId: 't1', reason: 'spam' }).code, 'CANNOT_TARGET_SELF');
      assert.equal(moderation.fileReport(ws, { kind: 'track', trackId: 't1', reason: 'spam' }).code, 'CANNOT_TARGET_SELF');
    });

    it('has a song but nobody to report behind the Auto-DJ', () => {
      const ws = socket(account('dave'), { roomId: 'entries' });
      assert.equal(moderation.fileReport(ws, { kind: 'person', trackId: 't2', reason: 'spam' }).code, 'TARGET_GONE');
      assert.equal(moderation.fileReport(ws, { kind: 'track', trackId: 't2', reason: 'spam' }).ok, true);
      assert.equal(lastReport().target_user, null);
    });

    it('refuses an entry that is not in the reporter\'s channel', () => {
      const ws = socket(account('dave'), { roomId: 'entries-2' });
      assert.equal(moderation.fileReport(ws, { kind: 'track', trackId: 't1', reason: 'spam' }).code, 'TARGET_GONE');
    });

    it('cuts the note to 300 characters and drops control characters', () => {
      const ws = socket(account('erin'), { roomId: 'entries' });
      const bell = String.fromCharCode(7);
      moderation.fileReport(ws, { kind: 'track', trackId: 't0', reason: 'other', note: `  line one${bell}\nline two ${'x'.repeat(400)}` });
      const { note } = lastReport();
      assert.ok(note.startsWith('line one\nline two '));
      assert.equal([...note].length, 300);
    });

    it('limits reports per reporter, and a repeat costs nothing', () => {
      const queue = [track('r0', 'owner')];
      for (let i = 1; i <= 7; i++) queue.push(track(`r${i}`, 'owner'));
      openRoom('budget', 'grace', queue);
      const ws = socket(account('frank'), { roomId: 'budget' });
      for (let i = 1; i <= 5; i++) {
        assert.equal(moderation.fileReport(ws, { kind: 'track', trackId: `r${i}`, reason: 'spam' }).ok, true, `report ${i}`);
      }
      assert.equal(moderation.fileReport(ws, { kind: 'track', trackId: 'r6', reason: 'spam' }).code, 'REPORT_LIMIT');
      const fresh = socket(account('grace'), { roomId: 'budget', netKey: ws.netKey });
      assert.equal(moderation.fileReport(fresh, { kind: 'track', trackId: 'r1', reason: 'spam' }).ok, true);
      assert.equal(moderation.fileReport(fresh, { kind: 'track', trackId: 'r1', reason: 'spam' }).duplicate, true);
    });

    it('limits reports per network', () => {
      const queue = [track('n0', 'owner')];
      for (let i = 1; i <= 21; i++) queue.push(track(`n${i}`, 'owner'));
      openRoom('network', 'grace', queue);
      const netKey = '203.0.113.7';
      let entry = 1;
      for (let person = 0; person < 4; person++) {
        const ws = socket(guest.userFromId(`net-${person}`), { roomId: 'network', netKey });
        for (let i = 0; i < 5; i++, entry++) {
          assert.equal(moderation.fileReport(ws, { kind: 'track', trackId: `n${entry}`, reason: 'spam' }).ok, true);
        }
      }
      const fifth = socket(guest.userFromId('net-4'), { roomId: 'network', netKey });
      assert.equal(moderation.fileReport(fifth, { kind: 'track', trackId: 'n21', reason: 'spam' }).code, 'REPORT_LIMIT');
    });
  });

  describe('bans', () => {
    it('stops a banned person from voting and suggesting', async () => {
      const room = openRoom('ban-vote', 'owner', [track('b0', 'owner'), track('b1', 'owner')]);
      const ws = socket(account('dave'), { roomId: 'ban-vote' });
      room.addClient(ws);
      moderation.banUser('dave', { reason: 'spam' });
      assert.equal(room.canParticipate(ws).code, 'BANNED');
      room.handleVote(ws, { trackId: 'b1', voteType: 'up' });
      assert.equal(ws._messages.at(-1).code, 'BANNED');
      assert.equal(room.state.queue[1].score, 0);
      await room.handleSuggestSong(ws, { query: 'anything' });
      assert.equal(ws._messages.at(-1).code, 'BANNED');
      moderation.unbanUser('dave');
      assert.equal(room.canParticipate(ws).ok, true);
    });

    it('takes their upcoming entries, pending suggestions and votes out, and lets the current one play', () => {
      const room = openRoom('ban-purge', 'owner', [
        track('p0', 'erin'),
        track('p1', 'erin'),
        track('p2', 'alice', { voters: { erin: 'up', alice: 'up' }, score: 2 }),
        track('p3', 'alice', { voters: { erin: 'down' }, score: -1 }),
      ]);
      room.state.pendingSuggestions = [track('q1', 'erin'), track('q2', 'alice')];
      const result = moderation.banUser('erin');
      assert.equal(result.removedEntries, 2);
      assert.deepEqual(room.state.queue.map((t) => t.id), ['p0', 'p2', 'p3']);
      const p2 = room.state.queue.find((t) => t.id === 'p2');
      assert.deepEqual(p2.voters, { alice: 'up' });
      assert.equal(p2.score, 1);
      assert.equal(room.state.queue.find((t) => t.id === 'p3').score, 0);
      assert.deepEqual(room.state.pendingSuggestions.map((t) => t.id), ['q2']);
      moderation.unbanUser('erin');
    });

    it('takes a banned owner\'s channels out of the lobby until the ban is lifted', () => {
      openRoom('ban-owner-room', 'grace');
      moderation.banUser('grace');
      assert.equal(moderation.isHiddenFromLobby('ban-owner-room'), true);
      assert.deepEqual(moderation.unbanUser('grace'), { ok: true, lifted: true });
      assert.equal(moderation.isHiddenFromLobby('ban-owner-room'), false);
      assert.deepEqual(moderation.unbanUser('grace'), { ok: true, lifted: false });
    });

    it('bans a guest id too', () => {
      const id = guest.userFromId('ban-guest').id;
      moderation.banUser(id);
      assert.equal(moderation.isBanned(id), true);
      moderation.unbanUser(id);
    });
  });

  describe('lobby', () => {
    it('hides a channel at three voices, where all guests together are one', () => {
      openRoom('hide-me', 'owner');
      const report = (user) => moderation.fileReport(socket(user), { kind: 'room', roomId: 'hide-me', reason: 'hateful' });
      report(guest.userFromId('lobby-g1'));
      report(guest.userFromId('lobby-g2'));
      report(guest.userFromId('lobby-g3'));
      assert.equal(moderation.isHiddenFromLobby('hide-me'), false, 'guests alone');
      report(account('alice'));
      assert.equal(moderation.isHiddenFromLobby('hide-me'), false, 'one account and guests');
      report(account('bob'));
      assert.equal(moderation.isHiddenFromLobby('hide-me'), true, 'two accounts and guests');
    });

    it('shows the channel again once the operator decides', () => {
      const [open] = db.listReports({ status: 'open', limit: 200 }).filter((r) => r.target_key === 'room:hide-me');
      assert.equal(moderation.resolveReport(open.id, { status: 'dismissed' }), 5);
      assert.equal(moderation.isHiddenFromLobby('hide-me'), false);
      assert.equal(reportRow(open.id).status, 'dismissed');
    });
  });
});
