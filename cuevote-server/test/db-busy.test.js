// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// db-worker.js writes over a database connection of its own: what has played,
// and the daily clean-up. Whatever the server does in that moment waits for it
// instead of failing: somebody has to get in who signs in, an account has to
// go when its owner deletes it, a report has to arrive, and a room has to be
// saved.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Worker } = require('node:worker_threads');

const HOLD_MS = 100;

// Runs `act` while another connection holds the write lock. It has run `sql`
// by then, and commits it at the end.
async function duringAWrite(act, sql = '') {
  const gate = new Int32Array(new SharedArrayBuffer(4));
  const writer = new Worker(`
    const { workerData: { sqlite, gate, hold, sql } } = require('node:worker_threads');
    const db = new (require(sqlite))('cuevote.db');
    db.exec('BEGIN IMMEDIATE');
    db.exec(sql);
    Atomics.store(gate, 0, 1);
    Atomics.notify(gate, 0);
    Atomics.wait(gate, 0, 1, hold);
    db.exec('COMMIT');
    db.close();
  `, { eval: true, workerData: { sqlite: require.resolve('better-sqlite3'), gate, hold: HOLD_MS, sql } });
  const gone = once(writer, 'exit');
  assert.notEqual(Atomics.wait(gate, 0, 0, 10_000), 'timed-out', 'the other connection writes');
  try {
    return act();
  } finally {
    await gone;
  }
}

describe('while the write worker writes, the server still', () => {
  let db;
  let cwd;
  let dir;
  const user = (id) => db.upsertUser({ id, email: `${id}@example.test`, name: `Person ${id}`, picture: '' });
  const room = (id) => db.createRoom({ id, name: id, description: '', owner_id: 'host', color: 'x', is_public: 1, password: null });
  // What the server has no function for.
  const raw = (sql) => {
    const conn = new (require('better-sqlite3'))('cuevote.db');
    conn.exec(sql);
    conn.close();
  };

  before(() => {
    process.env.NODE_ENV = 'test';
    cwd = process.cwd();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cuevote-busy-'));
    process.chdir(dir);
    db = require('../db');
    for (const id of ['host', 'leaver', 'blocker', 'blocked']) user(id);
    room('party');
    db.reporterKey('anyone'); // makes the key, which is a write of its own
  });

  after(() => {
    process.chdir(cwd);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('signs somebody in', async () => {
    const identity = { provider: 'apple', subject: '001.new', email: null, name: 'New', picture: '', newUserId: 'apple:001.new' };
    const { how } = await duringAWrite(() => db.signInWithIdentity(identity, 'a session', Math.floor(Date.now() / 1000) + 3600));
    assert.equal(how, 'created');
    assert.equal(db.getSession('a session').user_id, 'apple:001.new');
  });

  it('deletes an account', async () => {
    assert.equal((await duringAWrite(() => db.deleteUser('leaver'))).user, true);
    assert.equal(db.getUser('leaver'), undefined);
  });

  it('saves a room', async () => {
    await duringAWrite(() => db.saveRoomStateAndActivity('party', { suggestionMode: 'manual' }, ['approved']));
    const { suggestionMode, knownVideos } = db.loadRoomState('party');
    assert.deepEqual([suggestionMode, knownVideos], ['manual', ['approved']]);
  });

  it('takes a report', async () => {
    const report = { kind: 'room', reason: 'spam', target_key: 'room:party', room_id: 'party', reporter: db.reporterKey('guest') };
    const { id } = await duringAWrite(() => db.insertReport(report));
    assert.equal(db.getReport(id).reason, 'spam');
  });

  it('puts the blocks of an earlier account back at sign-in', async () => {
    db.addBlock('blocker', 'blocked', 'Person blocked');
    db.deleteUser('blocked');
    user('blocked');
    const { blockers } = await duringAWrite(() => db.applyIdentityMarkers('google', 'blocked', 'blocked', 'Person blocked'));
    assert.deepEqual(blockers, ['blocker']);
    assert.deepEqual(db.listBlocks('blocker').map((b) => b.blocked_id), ['blocked']);
  });

  // The clean-up may have changed the same states: that stays.
  it('takes a banned person out of the channels that sleep', async () => {
    const track = (id, suggestedBy) => ({ id, suggestedBy, suggestedAt: Date.now() });
    room('asleep');
    db.saveRoomState('asleep', { queue: [track('now', 'host'), track('next', 'banned')], pendingSuggestions: [track('old', 'host')] });
    const cleanUp = "UPDATE room_state SET state_json = json_set(state_json, '$.pendingSuggestions', json('[]')) WHERE room_id = 'asleep'";
    assert.equal(await duringAWrite(() => db.purgeParticipantsFromRoomStates((id) => id === 'banned'), cleanUp), 1);
    const { queue, pendingSuggestions } = db.loadRoomState('asleep');
    assert.deepEqual([queue.map((t) => t.id), pendingSuggestions], [['now'], []]);
  });

  it('cleans up', async () => {
    room('waiting');
    const sixWeeksAgo = Date.now() - 6 * 7 * 24 * 60 * 60 * 1000;
    raw(`INSERT INTO room_state (room_id, state_json) VALUES ('waiting', '${JSON.stringify({ pendingSuggestions: [{ id: 'old', suggestedAt: sixWeeksAgo }] })}')`);
    await duringAWrite(() => db.runDailyCleanup());
    assert.deepEqual(db.loadRoomState('waiting').pendingSuggestions, []);
  });

  it('clears what a deleted account left behind', async () => {
    db.addBan('went-before', { reason: 'spam' });
    assert.equal((await duringAWrite(() => db.purgeOrphanedModeration())).bans, 1);
    assert.equal(db.getBan('went-before'), undefined);
  });

  it('removes the sign-in identity of an account that is gone', async () => {
    raw("PRAGMA foreign_keys = OFF; DELETE FROM users WHERE id = 'apple:001.new'");
    assert.equal((await duringAWrite(() => db.purgeOrphanedIdentities())).identities, 1);
    assert.equal(db.getIdentity('apple', '001.new'), undefined);
  });

  it('deletes a channel nobody used for a week', async () => {
    room('empty');
    raw("UPDATE rooms SET created_at = 0, last_active_at = 0 WHERE id = 'empty'");
    assert.equal(await duringAWrite(() => db.cleanupEmptyRooms()), 1);
    assert.equal(db.getRoom('empty'), undefined);
  });
});
