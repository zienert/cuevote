// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// The first line of every test file that runs rooms in its own process. A room
// that a failed test leaves behind runs on, and a second later it asks YouTube:
// by then the next test, or the end of the file, has put back the fetch that
// was there before. That is this one. It fails for every address but this
// computer's own, as fetch does without a network.

const realFetch = globalThis.fetch;

globalThis.fetch = async (input, init) => {
  const url = String(input.url ?? input);
  if (new URL(url).hostname === '127.0.0.1') return realFetch(input, init);
  throw new TypeError(`No network in tests: ${url}`);
};
