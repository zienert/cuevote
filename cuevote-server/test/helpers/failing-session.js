// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Preloaded after server-probe.js (startServer's `preload`). In the server
// under test, the database fails the first time it is asked who somebody is
// and the first time it is to end a session. It takes no new guest key at all,
// as when it can only be read. What the server tries again half a minute later
// it tries at once here.

const db = require('../../db');

const failsOnce = (name, when = () => true) => {
  const real = db[name];
  let failed = false;
  db[name] = (...args) => {
    if (failed || !when(...args)) return real(...args);
    failed = true;
    throw new Error(`disk I/O error (${name})`);
  };
};
failsOnce('getSession');
failsOnce('getConfig', (key) => key === 'guest_token_secret');
failsOnce('deleteSession');
db.setConfigIfAbsent = () => { throw new Error('attempt to write a readonly database'); };

const { setTimeout: wait } = globalThis;
globalThis.setTimeout = (fn, ms, ...args) => wait(fn, ms === 30 * 1000 ? 50 : ms, ...args);
