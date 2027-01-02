// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// What YouTube leaves out of its answer about stored videos counts as gone, and
// leaves the libraries and the channels for good. An empty or a half answer
// must not do that. So each of these questions also names a few videos that
// YouTube confirmed lately (db.lastConfirmedVideos). If one of them comes back,
// the answer is a sound one, and what it lacks is gone, however much that is.
// If none does, it counts for what it contains, and as no answer for the rest.

const WITNESSES = 3;
// videos.list takes 50 ids in one question.
const ASKED_AT_ONCE = 50 - WITNESSES;
// As long as the videos table has no confirmed video to ask along: nothing at
// all about more videos than this is rather a faulty answer than the end of
// them all.
const MAY_ALL_BE_GONE = 3;

/**
 * Whether the videos missing from `items` (the answer, a map by id) are gone.
 * `asked` is how many YouTube is asked about, in all the questions together.
 */
function isSound(items, witnesses, asked) {
    if (witnesses.length === 0) return items.size > 0 || asked <= MAY_ALL_BE_GONE;
    return witnesses.some((id) => items.has(id));
}

module.exports = { WITNESSES, ASKED_AT_ONCE, isSound };
