// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Preloaded after server-probe.js (startServer's `preload`). In the server
// under test, the first report and the first block cannot be stored, as when
// another process holds the database for too long.

const db = require('../../db');

for (const name of ['insertReport', 'addBlock']) {
  const store = db[name];
  let failed = false;
  db[name] = (...args) => {
    if (failed) return store(...args);
    failed = true;
    throw Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' });
  };
}
