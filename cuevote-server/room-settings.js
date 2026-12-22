// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// The owner's settings a room keeps in room_state, each with a check of its
// type. The three with a column in `rooms` are not among them: autoRefill,
// captionsEnabled and requireLogin.

const isBoolean = (value) => typeof value === 'boolean';
const isNumber = (value) => typeof value === 'number';

const KEPT_SETTINGS = Object.freeze({
    suggestionsEnabled: isBoolean,
    musicOnly: isBoolean,
    maxDuration: isNumber,
    allowPrelisten: isBoolean,
    ownerBypass: isBoolean,
    ownerQueueBypass: isBoolean,
    votesEnabled: isBoolean,
    smartQueue: isBoolean,
    ownerPopups: isBoolean,
    playlistViewMode: isBoolean,
    maxQueueSize: isNumber,
    suggestionMode: (value) => value === 'auto' || value === 'manual',
    duplicateCooldown: isNumber,
    autoApproveKnown: isBoolean,
});

/** The kept settings among `values`; one of the wrong type is left out. */
function keptSettings(values) {
    const kept = {};
    for (const [name, fits] of Object.entries(KEPT_SETTINGS)) {
        if (fits(values[name])) kept[name] = values[name];
    }
    return kept;
}

module.exports = { keptSettings };
