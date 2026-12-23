// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Preloaded after server-probe.js (startServer's `preload`). In the server
// under test, each read of what a room needs to wake fails the first time, as
// with a disk error that passes.

const db = require('../../db');

for (const name of ['getRoom', 'getRoomHistory', 'loadRoomState', 'getRoomProgramme']) {
  const read = db[name];
  let failed = false;
  db[name] = (...args) => {
    if (failed) return read(...args);
    failed = true;
    throw new Error(`disk I/O error (${name})`);
  };
}
