// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// The database holds names, e-mail addresses and session tokens: on the
// machine only the account the server runs as may read it. The real server in
// a child process.

const { it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeWorkDir, startServer } = require('./helpers/server');

const FILES = ['cuevote.db', 'cuevote.db-wal', 'cuevote.db-shm'];

it('keeps the database to its owner, also one from before', async () => {
  const dir = makeWorkDir();
  const modes = () => FILES.map((file) => (fs.statSync(path.join(dir, file)).mode & 0o777).toString(8));
  let server;
  try {
    server = await startServer({ cwd: dir });
    assert.deepEqual(modes(), ['600', '600', '600'], 'a new one');
    // As it was before: everybody on the machine could read it.
    for (const file of FILES) fs.chmodSync(path.join(dir, file), 0o644);
    await server.stop();
    server = await startServer({ cwd: dir });
    assert.deepEqual(modes(), ['600', '600', '600'], 'one from before');
  } finally {
    if (server) await server.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
