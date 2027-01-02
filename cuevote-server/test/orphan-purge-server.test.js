// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// A rollback past migration 013 runs code that deletes accounts without
// knowing the moderation tables. The next start of this version clears what
// such a deletion left, before anything reads it, and logs counts only.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { makeWorkDir, startServer, waitFor } = require('./helpers/server');

describe('start after a rollback', () => {
  let dir;
  let server;

  before(async () => {
    dir = makeWorkDir();
    // A first start creates the database with migration 013.
    const first = await startServer({ cwd: dir });
    await first.stop();

    const raw = new Database(path.join(dir, 'cuevote.db'));
    raw.prepare("INSERT INTO users (id, email, name, picture) VALUES ('blocker-sub', 'b@example.test', 'Blocker', '')").run();
    raw.prepare("INSERT INTO user_bans (user_id, reason) VALUES ('deleted-sub', 'spam')").run();
    raw.prepare("INSERT INTO user_blocks (blocker_id, blocked_id, blocked_name) VALUES ('blocker-sub', 'deleted-sub', 'Deleted Person')").run();
    raw.prepare(`INSERT INTO reports (kind, reason, note, target_key, target_user, target_name, reporter, reporter_is_guest, reporter_established)
                 VALUES ('person', 'spam', 'note', 'person:deleted-sub', 'deleted-sub', 'Deleted Person', 'some-hash', 0, 1)`).run();
    raw.close();

    server = await startServer({ cwd: dir });
  });

  after(async () => {
    if (server) await server.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('clears the deleted account\'s rows, dates the report about it and keeps markers, logging counts only', async () => {
    const raw = new Database(path.join(dir, 'cuevote.db'), { readonly: true });
    try {
      const rows = JSON.stringify([
        raw.prepare('SELECT * FROM user_bans').all(),
        raw.prepare('SELECT * FROM user_blocks').all(),
      ]);
      assert.ok(!rows.includes('deleted-sub'));
      assert.ok(!rows.includes('Deleted Person'));
      const report = raw.prepare('SELECT target_user, expires_at - unixepoch() AS seconds FROM reports').get();
      assert.equal(report.target_user, 'deleted-sub');
      assert.ok(Math.abs(report.seconds - 29 * 86400) < 60, 'the daily cleanup takes the report about it within 30 days');
      assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM ban_markers').get().n, 1);
      assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM block_markers WHERE blocker_id = 'blocker-sub'").get().n, 1);
    } finally {
      raw.close();
    }
    // The log line comes through the server's output, which can arrive after the health check.
    const leftBehind = (l) => typeof l.msg === 'string' && l.msg.includes('deleted account(s) left behind');
    await waitFor(() => server.logLines().some(leftBehind), { what: 'the log line of the start cleanup' });
    const line = server.logLines().find(leftBehind);
    assert.ok(line, 'the start logged what it cleared');
    assert.ok(!line.msg.includes('deleted-sub'), 'counts only');
  });
});
