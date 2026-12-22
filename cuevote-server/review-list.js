// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// The suggestions that wait for the owner's approval (pendingSuggestions).

// The most that wait in a room: one more, and the oldest drops out. Without a
// limit, guests could fill the server with them.
const MAX_WAITING = 200;

// The most of one person, so that nobody fills the list and pushes out what
// others suggested.
const MAX_PER_PERSON = 10;

// Each holds who made it, so none waits longer than 28 days: the privacy
// notice says so. The clean-up runs once a day, and what would be older by the
// next one ends now. So does one without a date.
const MAX_WAIT_MS = 27 * 24 * 60 * 60 * 1000;

const stillWaits = (track) => Date.now() - track?.suggestedAt < MAX_WAIT_MS;

module.exports = { MAX_WAITING, MAX_PER_PERSON, stillWaits };
