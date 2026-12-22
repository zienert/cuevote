// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
// Shared helpers used by both the main DB module (db.js) and the write-worker
// (db-worker.js), so the daily-cleanup logic can't diverge: how long the
// metadata of a video is kept, and what else has to leave a saved state.
const { stillWaits } = require('./review-list');

// YouTube-derived fields subject to the API's metadata retention limit. App data
// (id, videoId, score, voters, suggestedBy, timestamps, …) is intentionally kept.
const YT_METADATA_FIELDS = ['title', 'artist', 'thumbnail', 'duration', 'category_id', 'language'];
const MAX_METADATA_AGE_S = 28 * 24 * 60 * 60;

const TRACK_LISTS = ['queue', 'history', 'pendingSuggestions', 'bannedVideos'];

// Every track in a parsed state, whichever list it is in: the metadata limit
// and an account deletion go for all of them.
function tracksOf(state) {
  return [state.currentTrack, ...TRACK_LISTS.map((list) => state[list])]
    .flat().filter((track) => track && typeof track === 'object');
}

// When YouTube or Apple gave a track its title: `fetched_at`, in unix seconds
// as in the videos table. One saved before tracks carried it counts from its
// ban or, if it is none, from when the state was saved.
function fetchedAt(track, savedAt) {
  return track.fetched_at ?? (track.bannedAt ? Math.floor(track.bannedAt / 1000) : savedAt);
}

/**
 * A room state without what may not be saved any longer: what YouTube or Apple
 * told about a track (title, artist, thumbnail, …) more than 28 days ago, and
 * the suggestions nobody decided on in time. Video IDs and all application data
 * stay, so that the Auto-DJ and the on-join rehydrate can refill the metadata.
 */
function cleanState(state, savedAt) {
  const clean = (track) => {
    if (!track || Date.now() / 1000 - fetchedAt(track, savedAt) <= MAX_METADATA_AGE_S) return track;
    const kept = { ...track };
    for (const field of YT_METADATA_FIELDS) if (kept[field] != null) kept[field] = null;
    return kept;
  };
  const cleaned = { ...state, currentTrack: clean(state.currentTrack) };
  for (const list of TRACK_LISTS) if (Array.isArray(state[list])) cleaned[list] = state[list].map(clean);
  if (Array.isArray(cleaned.pendingSuggestions)) cleaned.pendingSuggestions = cleaned.pendingSuggestions.filter(stillWaits);
  return cleaned;
}

/**
 * Puts a played track into the videos table, which room_history refers to, for
 * db.js and db-worker.js. Its title is as old as the track says and never takes
 * the place of a newer one: playing a song does not make its title fresh.
 */
function storePlayedVideo(db, track) {
  db.prepare(`
    INSERT INTO videos (id, title, artist, thumbnail, duration, category_id, language, fetched_at)
    VALUES (@id, @title, @artist, @thumbnail, @duration, @category_id, @language, @fetched_at)
    ON CONFLICT(id) DO UPDATE SET
      title = excluded.title, artist = excluded.artist, thumbnail = excluded.thumbnail,
      duration = excluded.duration, category_id = excluded.category_id, language = excluded.language,
      fetched_at = excluded.fetched_at
    WHERE excluded.fetched_at > videos.fetched_at
  `).run({
    id: track.videoId,
    title: track.title || null,
    artist: track.artist || null,
    thumbnail: track.thumbnail || null,
    duration: track.duration || null,
    category_id: track.category_id || '10',
    language: track.language || null,
    fetched_at: track.fetched_at || 0, // Unknown: too old for the next clean-up
  });
}

/**
 * The daily clean-up of the saved room states, for db.js and db-worker.js.
 * Room by room, so that no more than one state is in memory, and each write is
 * a transaction of its own: a room that wants to save waits for one of them,
 * not for all. A state saved since it was read is left as it is now.
 *
 * @returns {number} how many states had something to go.
 */
function cleanRoomStates(db) {
  if (db.inTransaction) throw new Error('The room states are cleaned one by one, not in one transaction.');
  const read = db.prepare('SELECT state_json, saved_at FROM room_state WHERE room_id = ?');
  const write = db.prepare('UPDATE room_state SET state_json = ? WHERE room_id = ? AND state_json = ?');
  let cleaned = 0;
  for (const roomId of db.prepare('SELECT room_id FROM room_state').pluck().all()) {
    const row = read.get(roomId);
    let json;
    try {
      json = JSON.stringify(cleanState(JSON.parse(row.state_json), row.saved_at));
    } catch {
      continue; // Deleted meanwhile, or not readable: the room starts anew when it loads.
    }
    if (json !== row.state_json) cleaned += write.run(json, roomId, row.state_json).changes;
  }
  return cleaned;
}

/**
 * GDPR: remove a deleted user's PII (voters entry, suggestedBy id,
 * suggestedByUsername) from a persisted room_state JSON blob. DB-side twin of
 * Room.scrubDeletedUser, which only reaches rooms currently loaded in memory —
 * snapshots of unloaded rooms would otherwise re-broadcast the deleted user's
 * id and display name on the next load.
 *
 * @returns {{ json: string, changed: boolean }} the (possibly) rewritten JSON
 *          and whether anything was actually removed (skip the write if not).
 */
function scrubUserFromState(stateJson, userId) {
  let state;
  try {
    state = JSON.parse(stateJson);
  } catch {
    return { json: stateJson, changed: false };
  }

  const id = String(userId).trim();
  let changed = false;
  for (const track of tracksOf(state)) {
    if (track.voters && track.voters[id] !== undefined) {
      delete track.voters[id];
      changed = true;
    }
    if (track.suggestedBy === id) {
      track.suggestedBy = null;
      track.suggestedByUsername = '[deleted]';
      changed = true;
    }
  }

  return changed ? { json: JSON.stringify(state), changed: true } : { json: stateJson, changed: false };
}

// Shared by db.js and the worker (db-worker.js), so both clean up alike.
//
// An empty channel: older than 7 days, dormant for 7 days, never finished a
// track, and without a programme that began at most 28 days ago or lies
// ahead. Rooms in active use can have an empty room_history, and a programme
// may be planned weeks ahead; one long past keeps no channel. Parameters:
// two times in seconds (created_at, last_active_at), then one in ms
// (starts_at).
const DELETE_EMPTY_ROOMS_SQL = `
  DELETE FROM rooms
  WHERE created_at < ?
    AND COALESCE(last_active_at, 0) < ?
    AND id NOT IN (SELECT DISTINCT room_id FROM room_history)
    AND id NOT IN (SELECT room_id FROM room_programmes WHERE starts_at >= ?)
`;

// Cleared 28 days after the block began (the parameter is a time in ms):
// its lengths, which come partly from YouTube (an entry without an end runs
// as long as the video; YouTube API TOS), and its region, the country of the
// host's connection, which the check needs only until the block has run.
const CLEAR_PAST_PROGRAMME_DATA_SQL = `
  UPDATE room_programmes SET lengths_json = NULL, region = NULL
  WHERE (lengths_json IS NOT NULL OR region IS NOT NULL) AND starts_at < ?
`;

module.exports = {
  MAX_METADATA_AGE_S, tracksOf, fetchedAt, cleanState, cleanRoomStates, storePlayedVideo, scrubUserFromState,
  DELETE_EMPTY_ROOMS_SQL, CLEAR_PAST_PROGRAMME_DATA_SQL,
};
