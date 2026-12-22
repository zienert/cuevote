// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// What is deleted is gone from the database files as well (PRAGMA
// secure_delete), not only from the tables. Each of the two connections that
// write, db.js and the worker behind db-async.js, has to see to that.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Database = require('better-sqlite3');
const { makeWorkDir, waitFor } = require('./helpers/server');

const OWNER = { id: 'owner-sub', email: 'owner@example.test', name: 'Room Owner', picture: '' };
const member = (n) => ({ id: `member-${n}-sub`, email: `member-${n}@example.test`, name: `Member ${n} of the House`, picture: '' });

// A track as a room saves it, long enough for a state to need many pages.
const track = (n, by) => ({
  id: `s-${n}`, videoId: `vid${String(n).padStart(8, '0')}`, title: `Song ${n}`, artist: `Artist ${n}`, thumbnail: `https://i.ytimg.com/${n}.jpg`,
  duration: 200, score: 0, voters: {}, suggestedBy: by.id, suggestedByUsername: by.name, suggestedAt: Date.now(),
});

describe('what is deleted', () => {
  const cwd = process.cwd();
  let dir;
  let db;
  let dbAsync;
  let raw; // looks at the files' content: db.js exposes no SQL

  before(() => {
    dir = makeWorkDir();
    process.chdir(dir); // db.js and the worker open ./cuevote.db
    db = require('../db');
    dbAsync = require('../db-async');
    raw = new Database('cuevote.db');
    db.upsertUser(OWNER);
    for (const id of ['party', 'sleeping']) {
      db.createRoom({ id, name: id, description: 'test', owner_id: OWNER.id, color: 'from-gray-700 to-black', is_public: 1, password: null });
    }
  });

  after(() => {
    dbAsync.shutdown();
    raw.close();
    process.chdir(cwd);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // Those of the texts that can be read somewhere in the files.
  function readable(texts, files = fs.readdirSync(dir).filter((file) => file.startsWith('cuevote.db'))) {
    const content = Buffer.concat(files.map((file) => fs.readFileSync(file)));
    return texts.filter((text) => content.includes(text));
  }

  it('with an account is its id, email and name, in the database and in a backup of it', async () => {
    // A long party: whoever suggested a song that is over was in many saves.
    const members = Array.from({ length: 200 }, (_, n) => member(n));
    let queue = [];
    for (const [n, by] of members.entries()) {
      db.upsertUser(by);
      queue = [...queue, track(n, by)].slice(-30);
      db.saveRoomState('party', { queue });
    }
    const [gone, queued] = [members[20], members[190]];
    const texts = [gone, queued].flatMap(({ id, email, name }) => [id, email, name]);
    assert.deepEqual(readable(texts), texts);
    for (const { id } of [gone, queued]) db.deleteUser(id); // ends with a checkpoint
    assert.deepEqual(readable(texts), []);
    await db.backup('backup.db');
    assert.deepEqual(readable(texts, ['backup.db']), []);
    assert.deepEqual(readable([members[191].name], ['backup.db']), [members[191].name], 'what is left can be read');
  });

  it('by the daily clean-up in the worker, such as a suggestion that waited too long', async () => {
    const [late, other] = [member('late'), member('other')];
    const long = Date.now() - 28 * 24 * 60 * 60 * 1000;
    const pendingSuggestions = Array.from({ length: 60 }, (_, n) => (n % 2 ? track(n, other) : { ...track(n, late), suggestedAt: long }));
    raw.prepare('INSERT INTO room_state (room_id, state_json) VALUES (?, ?)').run('sleeping', JSON.stringify({ pendingSuggestions }));
    const texts = [late.id, late.name];
    assert.deepEqual(readable(texts), texts);
    const waiting = raw.prepare("SELECT json_array_length(state_json, '$.pendingSuggestions') FROM room_state WHERE room_id = 'sleeping'").pluck();
    dbAsync.runDailyCleanup();
    await waitFor(() => waiting.get() === 30, { what: 'the clean-up' });
    raw.pragma('wal_checkpoint(TRUNCATE)');
    assert.deepEqual(readable(texts), []);
  });
});
