// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Every top-level field of a room's state that leaves the server, by who gets
// it, and below that every field of a track in it. room-audience.test.js turns
// red for a field that goes to anybody else, and for a new one until it stands
// here: first decide who may see it, and leave it out of what the others are
// sent (projectState and projectTrack in Room.js).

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
  owner: [...EVERYBODY, 'ownerId', 'pendingSuggestions', 'bannedVideos', 'lobbyNotice'],
  member: EVERYBODY, // has an account
  guest: EVERYBODY, // has none
  visitor: EVERYBODY, // never signed in
};

// Only there in an Apple Music room, for everybody.
const APPLE_FIELDS = ['seeks'];

// The fields of that state that hold tracks.
const TRACK_LISTS = ['currentTrack', 'queue', 'history', 'pendingSuggestions', 'bannedVideos'];

const EVERY_TRACK = [
  'id', 'videoId', 'title', 'artist', 'thumbnail', 'duration', 'language', 'score', 'startedAt', 'playedAt', 'isOwnerPriority', 'retried',
  // Who suggested it: the name, and that it was a person, whom one can report,
  // block or remove. `suggestedBy` and `voters` hold ids: nobody gets those.
  // Nor when the title was fetched (`fetched_at`), which is for the clean-up.
  'suggestedByUsername', 'suggestedByIsGuest', 'suggestedByGuestTag', 'byPerson',
  // From the library, as the database has it
  'category_id', 'played_at',
];
// About the viewer: how they voted, that it is their own suggestion, and that
// they block whoever made it.
const ABOUT_THE_VIEWER = ['myVote', 'mine', 'hiddenSuggester'];

const TRACK_FIELDS = {
  owner: [...EVERY_TRACK, ...ABOUT_THE_VIEWER, 'suggestedAt', 'bannedAt'],
  member: [...EVERY_TRACK, ...ABOUT_THE_VIEWER],
  guest: [...EVERY_TRACK, ...ABOUT_THE_VIEWER],
  visitor: EVERY_TRACK,
};

/** The fields of the tracks in a state or an update. */
function trackFields(payload) {
  const tracks = TRACK_LISTS.flatMap((list) => payload[list] ?? []);
  return [...new Set(tracks.flatMap((track) => Object.keys(track)))];
}

const known = new Set([...Object.values(FIELDS).flat(), ...APPLE_FIELDS]);
const knownInTracks = new Set(Object.values(TRACK_FIELDS).flat());

/** The fields of a message to a client that stand in none of the lists. */
function unknownFields({ type, payload }) {
  if (type !== 'state' && type !== 'state_delta') return [];
  return [
    ...Object.keys(payload).filter((field) => !known.has(field)),
    ...trackFields(payload).filter((field) => !knownInTracks.has(field)),
  ];
}

module.exports = { FIELDS, APPLE_FIELDS, TRACK_FIELDS, trackFields, unknownFields };
