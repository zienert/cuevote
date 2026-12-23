// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Preloaded after server-probe.js (startServer's `preload`). In the server
// under test, the database fails the first time it is asked who somebody is
// and the first time it is to end a session. What the server tries again half
// a minute later it tries at once here.

const db = require('../../db');

for (const name of ['getSession', 'setConfigIfAbsent', 'deleteSession']) {
  const real = db[name];
  let failed = false;
  db[name] = (...args) => {
    if (failed) return real(...args);
    failed = true;
    throw new Error(`disk I/O error (${name})`);
  };
}

const { setTimeout: wait } = globalThis;
globalThis.setTimeout = (fn, ms, ...args) => wait(fn, ms === 30 * 1000 ? 50 : ms, ...args);
