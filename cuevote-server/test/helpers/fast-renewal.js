// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Preloaded after server-probe.js (startServer's `preload`). Two minutes after
// the clean-up index.js asks YouTube again about the stored videos
// (youtube-renewal.js). Here it does so almost at once, so that a test need not
// wait for it.

const setTimeoutAsBefore = globalThis.setTimeout;

globalThis.setTimeout = (run, ms, ...args) => (
  setTimeoutAsBefore(run, String(run).includes('youtubeRenewal') ? 200 : ms, ...args)
);
