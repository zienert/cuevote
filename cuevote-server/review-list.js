// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// The suggestions that wait for the owner's approval (pendingSuggestions).

// The most that wait in a room. Without a limit, guests could fill the server
// with them. One more, and the oldest drop out until KEPT_WAITING are left: if
// one went with each that comes, the list would keep moving under the owner's
// finger, and they would approve the wrong song.
const MAX_WAITING = 250;
const KEPT_WAITING = 200;

const withOneMore = (list, track) => [...list, track].slice(list.length < MAX_WAITING ? 0 : -KEPT_WAITING);

// The most of one person, so that nobody fills the list and pushes out what
// others suggested.
const MAX_PER_PERSON = 10;

// Each holds who made it, so none waits longer than 28 days: the privacy
// notice says so. The clean-up runs once a day, and what would be older by the
// next one ends now. So does one without a date.
const MAX_WAIT_MS = 27 * 24 * 60 * 60 * 1000;

const stillWaits = (track) => Date.now() - track?.suggestedAt < MAX_WAIT_MS;

module.exports = { MAX_WAITING, KEPT_WAITING, withOneMore, MAX_PER_PERSON, stillWaits };
