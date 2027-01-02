// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Why a channel is not in the lobby, as its owner reads it, and what the
// operator decides about one channel: out of the lobby, or closed.

require('./helpers/no-network');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { makeWorkDir, waitFor } = require('./helpers/server');

const DAY = 24 * 60 * 60;
const MIGRATIONS = path.join(__dirname, '..', 'migrations');
const now = () => Math.floor(Date.now() / 1000);

const cwd = process.cwd();
const rooms = new Map();
let dir;
let raw;
let db;
let Room;
let moderation;

before(() => {
  dir = makeWorkDir();
  process.chdir(dir); // db.js opens ./cuevote.db
  db = require('../db');
  moderation = require('../moderation');
  Room = require('../Room');
  raw = new Database(path.join(dir, 'cuevote.db'));
  for (const id of ['owner', 'banned']) db.upsertUser({ id, email: `${id}@example.test`, name: `Person ${id}`, picture: '' });
  moderation.init({ rooms, clients: new Set() });
});

after(() => {
  for (const room of rooms.values()) room.destroy();
  raw.close();
  process.chdir(cwd);
  fs.rmSync(dir, { recursive: true, force: true });
});

const create = (id, over = {}) => db.createRoom({ id, name: `Room ${id}`, description: '', owner_id: 'owner', color: 'x', is_public: 1, password: null, ...over });
const load = (id) => {
  const row = db.getRoom(id);
  rooms.set(id, new Room(id, row.name, null, row));
  return rooms.get(id);
};
const notice = (id) => moderation.lobbyNotice(db.getRoom(id));
// Channel reports that count, one per reporter, the oldest first.
const report = (roomId, reasons, { counts = 1, ago = 100, from = 'r' } = {}) => {
  const insert = raw.prepare(`INSERT INTO reports (kind, reason, target_key, room_id, reporter, reporter_established, created_at)
    VALUES ('room', ?, ?, ?, ?, ?, ?)`);
  reasons.forEach((reason, i) => insert.run(reason, `room:${roomId}`, roomId, `${from}${i}`, counts, now() - ago + i));
  moderation.refresh();
};
const socket = (id) => {
  const ws = { user: id && { id, name: `Person ${id}`, isGuest: false }, readyState: 1, bufferedAmount: 0, sent: [], send: (text) => ws.sent.push(JSON.parse(text)), close() {} };
  return ws;
};

describe('why a channel is not in the lobby', () => {
  it('names the reasons of the reports that took it out, each once, and tells of no others', () => {
    create('reported');
    report('reported', ['spam', 'other']);
    assert.equal(notice('reported'), null, 'two are not enough');
    // Neither a guest nor a new account takes a channel out: theirs are not named.
    report('reported', ['sexual', 'violent', 'harassment'], { counts: 0, ago: 200, from: 'new' });
    assert.equal(notice('reported'), null);
    report('reported', ['illegal'], { from: 'third' });
    const three = { kind: 'reports', reasons: ['illegal', 'spam', 'other'] };
    assert.deepEqual(notice('reported'), three, 'in the order of the list, not of the reports');
    // Seven reasons would say that at least seven people reported.
    report('reported', ['hateful', 'sexual', 'violent', 'harassment'], { ago: 10, from: 'late' });
    assert.deepEqual(notice('reported'), three);
    create('same');
    report('same', ['spam', 'spam', 'spam']);
    assert.deepEqual(notice('same'), { kind: 'reports', reasons: ['spam'] });
    assert.equal(notice('reported').reasons.length, 3, 'one channel says nothing about another');
  });

  it('is a word in the name before it is the reports', () => {
    create('rude', { name: 'Fuck Mondays' });
    assert.deepEqual(notice('rude'), { kind: 'name' });
    report('rude', ['spam', 'spam', 'spam']);
    assert.deepEqual(notice('rude'), { kind: 'name' });
    create('rude-locked', { name: 'Fuck Mondays', is_public: 0, password: 'hash' });
    assert.deepEqual(notice('rude-locked'), { kind: 'name' });
  });

  it('is nothing for a channel the lobby never lists, and for what a person decided', () => {
    create('link-only', { name: 'Fuck Mondays', is_public: 0 });
    report('link-only', ['spam', 'spam', 'spam']);
    assert.equal(notice('link-only'), null);

    for (const decide of [db.setRoomUnlisted, db.setRoomClosed]) {
      decide('reported', 'spam');
      moderation.refresh();
      assert.equal(notice('reported'), null);
      decide('reported');
      moderation.refresh();
      assert.equal(notice('reported').kind, 'reports');
    }
    create('banned-1', { owner_id: 'banned', name: 'Fuck Mondays' });
    assert.deepEqual(notice('banned-1'), { kind: 'name' });
    moderation.banUser('banned');
    assert.equal(notice('banned-1'), null);
    moderation.unbanUser('banned');
    assert.deepEqual(notice('banned-1'), { kind: 'name' });
  });

  it('reaches the owner in the channel, and nobody else there', () => {
    create('live');
    const room = load('live');
    const [owner, other, visitor] = [socket('owner'), socket('guest-1'), socket(null)];
    for (const ws of [owner, other, visitor]) room.addClient(ws);
    const told = (ws) => ws.sent.splice(0).map((m) => m.payload).filter((payload) => 'lobbyNotice' in payload).map((payload) => payload.lobbyNotice);
    assert.deepEqual([owner, other, visitor].map(told), [[null], [], []]);
    const step = (change) => {
      change();
      room.flushBroadcast();
      return [owner, other, visitor].map((ws) => told(ws));
    };
    assert.deepEqual(step(() => report('live', ['spam', 'hateful', 'spam'])), [[{ kind: 'reports', reasons: ['hateful', 'spam'] }], [], []]);
    assert.deepEqual(step(() => moderation.refresh()), [[], [], []], 'nothing new, nothing said');
    assert.deepEqual(step(() => {
      raw.prepare("UPDATE reports SET status = 'resolved' WHERE target_key = 'room:live'").run();
      moderation.refresh();
    }), [[null], [], []]);
    // Whoever joins later gets it with the state. (Reports take a channel out
    // once in 30 days, and only those after that count: these come later.)
    raw.prepare("UPDATE rooms SET reports_hid_at = reports_hid_at - 31 * 86400 WHERE id = 'live'").run();
    report('live', ['spam', 'spam', 'spam'], { from: 'again' });
    room.flushBroadcast();
    const second = socket('owner');
    room.addClient(second);
    assert.deepEqual(told(second), [{ kind: 'reports', reasons: ['spam'] }]);
  });

  it('goes by itself when the 72 hours are over', async () => {
    create('timed');
    const room = load('timed');
    // The third of them is two seconds short of 72 hours old.
    report('timed', ['spam', 'spam', 'spam'], { ago: 72 * 60 * 60 });
    assert.deepEqual(room.state.lobbyNotice, { kind: 'reports', reasons: ['spam'] });
    await waitFor(() => room.state.lobbyNotice === null, { timeoutMs: 8000, what: 'the notice to go' });
    assert.equal(moderation.isHiddenFromLobby('timed'), false);
  });
});

describe("the operator's decision about a channel", () => {
  it('has a reason and the date since when it holds, and goes without a trace', () => {
    create('decided');
    for (const [set, column] of [[db.setRoomUnlisted, 'unlisted'], [db.setRoomClosed, 'closed']]) {
      const first = set('decided', 'spam');
      assert.equal(first.reason, 'spam');
      assert.ok(Math.abs(first.at - now()) < 5);
      raw.prepare(`UPDATE rooms SET ${column}_at = ${column}_at - 1000 WHERE id = 'decided'`).run();
      assert.deepEqual(set('decided', 'illegal'), { reason: 'illegal', at: first.at - 1000 }, 'another reason, the same date');
      assert.deepEqual(db.roomsTakenOut(), ['decided']);
      assert.equal(db.isRoomClosed('decided'), column === 'closed');
      assert.deepEqual(set('decided'), { reason: null, at: null });
      assert.deepEqual(db.roomsTakenOut(), []);
      assert.equal(set('no-such-room', 'spam'), null);
    }
  });

  it('keeps an unused channel that is closed for at least six months', () => {
    const idle = now() - 400 * DAY;
    const there = (id) => !!db.getRoom(id);
    for (const [id, column, since] of [['closed-new', 'closed_at', 1], ['closed-183', 'closed_at', 183], ['closed-185', 'closed_at', 185], ['unlisted-new', 'unlisted_at', 1], ['plain', null, 0]]) {
      create(id);
      raw.prepare('UPDATE rooms SET created_at = ?, last_active_at = ? WHERE id = ?').run(idle, idle, id);
      if (column) raw.prepare(`UPDATE rooms SET ${column} = ? WHERE id = ?`).run(now() - since * DAY, id);
    }
    db.cleanupEmptyRooms();
    assert.deepEqual(['closed-new', 'closed-183', 'closed-185', 'unlisted-new', 'plain'].map(there), [true, true, false, false, false]);
    // Opened again, it is a channel like any other.
    db.setRoomClosed('closed-183');
    db.cleanupEmptyRooms();
    assert.deepEqual(['closed-new', 'closed-183'].map(there), [true, false]);
  });
});

describe('the migrations', () => {
  it('reach a database that already has 012, 015 and 016 from other branches', () => {
    const live = new Database(':memory:');
    // The first tables come from db.js, the columns after them from migrations.
    const [, schema] = fs.readFileSync(path.join(MIGRATIONS, '..', 'db.js'), 'utf8').match(/\/\/ Initialize Schema\s+db\.exec\(`([^`]+)`\)/);
    live.exec(schema);
    live.exec('CREATE TABLE schema_version (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT)');
    const done = live.prepare('INSERT INTO schema_version (version, name) VALUES (?, ?)');
    for (const file of fs.readdirSync(MIGRATIONS).filter((name) => /^0(0\d|1[01])_.*\.sql$/.test(name)).sort()) {
      live.exec(fs.readFileSync(path.join(MIGRATIONS, file), 'utf8'));
      done.run(parseInt(file, 10), file);
    }
    live.exec(`
      CREATE TABLE room_programmes (id INTEGER PRIMARY KEY, room_id TEXT REFERENCES rooms(id) ON DELETE CASCADE);
      ALTER TABLE videos ADD COLUMN checked INTEGER NOT NULL DEFAULT 0;
      INSERT INTO users (id, email, name) VALUES ('u', 'u@example.test', 'U');
      INSERT INTO rooms (id, name, owner_id) VALUES ('r', 'R', 'u');
      INSERT INTO room_programmes (room_id) VALUES ('r');
    `);
    for (const [version, name] of [[12, '012_x.sql'], [15, '015_x.sql'], [16, '016_x.sql']]) done.run(version, name);
    const versions = () => live.prepare('SELECT version FROM schema_version ORDER BY version').pluck().all();
    const { runMigrations } = require('../migrator');
    const files = fs.readdirSync(MIGRATIONS).filter((name) => name.endsWith('.sql')).map((name) => parseInt(name, 10));
    const all = [...new Set([...files, 12, 15, 16])].sort((a, b) => a - b);
    assert.ok([13, 17, 18].every((version) => all.includes(version)));
    for (let i = 0; i < 2; i++) { // a restart changes nothing
      runMigrations(live);
      assert.deepEqual(versions(), all);
    }
    const row = live.prepare('SELECT unlisted_reason, unlisted_at, closed_reason, closed_at FROM rooms').get();
    assert.deepEqual(row, { unlisted_reason: null, unlisted_at: null, closed_reason: null, closed_at: null });
    live.prepare("INSERT INTO reports (kind, reason, target_key, reporter, video_title_at) VALUES ('room', 'illegal', 'room:r', 'x', 1)").run();
    assert.equal(live.prepare('SELECT COUNT(*) FROM room_programmes').pluck().get(), 1);
    live.close();
  });
});
