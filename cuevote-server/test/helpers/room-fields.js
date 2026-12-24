// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Every top-level field of a room's state that leaves the server, by who gets
// it. room-audience.test.js turns red for a field that goes to anybody else,
// and for a new one until it stands here: first decide who may see it, and
// leave it out of what the others are sent (projectState in Room.js).

const EVERYBODY = [
  // The room
  'roomId', 'activeChannel', 'provider', 'appleStorefront', 'isOwner', 'hasPassword',
  // What plays, and what comes next
  'currentTrack', 'isPlaying', 'progress', 'waitingForHost', 'queue', 'history', 'isRefilling',
  // The programme (guests see it as programmes.js cuts it), and which copy of the room this is
  'programme', 'programmeAvailable', 'instance',
  // How the owner has set it up
  'suggestionsEnabled', 'suggestionMode', 'autoApproveKnown', 'musicOnly', 'maxDuration', 'maxQueueSize', 'duplicateCooldown',
  'smartQueue', 'autoRefill', 'votesEnabled', 'requireLogin', 'allowPrelisten', 'playlistViewMode', 'captionsEnabled',
  'ownerBypass', 'ownerQueueBypass', 'ownerPopups',
];

const FIELDS = {
  owner: [...EVERYBODY, 'ownerId', 'pendingSuggestions', 'bannedVideos'],
  member: EVERYBODY, // has an account
  guest: EVERYBODY, // has none
  visitor: EVERYBODY, // never signed in
};

// Only there in an Apple Music room, for everybody.
const APPLE_FIELDS = ['seeks'];

const known = new Set([...Object.values(FIELDS).flat(), ...APPLE_FIELDS]);

/** The fields of a message to a client that stand in none of the lists. */
function unknownFields({ type, payload }) {
  return type === 'state' || type === 'state_delta' ? Object.keys(payload).filter((field) => !known.has(field)) : [];
}

module.exports = { FIELDS, APPLE_FIELDS, unknownFields };
