// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// What a socket has not read yet waits in the server's memory.

// A socket with more than this unread gets no further changes of its room until
// it has read it all. On a slow line they piled up, and the ping behind them,
// so that its answer came too late.
const HOLD_BACK_BYTES = 64 * 1024;

// A socket that leaves this much unread and asks for more is cut off: its
// answers would fill the memory. Nobody who reads gets there, because its room
// holds back before. The state of a very large room does not count: it alone
// can be longer.
const CUT_OFF_BYTES = 512 * 1024;

const readsNothing = (ws) => ws.bufferedAmount > CUT_OFF_BYTES + (ws.largestNews || 0);

module.exports = { HOLD_BACK_BYTES, CUT_OFF_BYTES, readsNothing };
