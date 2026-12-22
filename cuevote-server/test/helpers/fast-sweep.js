// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Preloaded after server-probe.js (startServer's `preload`). Once a minute
// index.js takes the sockets that are not open any more off its own list, and
// logs it ("[Sweep] …"). Here it does so ten times a second, so that a test
// need not wait for it.

const setIntervalAsBefore = globalThis.setInterval;

globalThis.setInterval = (run, ms, ...args) => (
  setIntervalAsBefore(run, String(run).includes('[Sweep]') ? 100 : ms, ...args)
);
