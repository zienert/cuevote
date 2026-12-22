// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
// Shared, pure cleanup helpers used by both the main DB module (db.js) and the
// write-worker (db-worker.js), so the daily-cleanup logic can't diverge.
const { stillWaits } = require('./review-list');

// YouTube-derived fields subject to the API's metadata retention limit. App data
// (id, videoId, score, voters, suggestedBy, timestamps, …) is intentionally kept.
const YT_METADATA_FIELDS = ['title', 'artist', 'thumbnail', 'duration', 'category_id', 'language'];

// Every track in a parsed state, whichever list it is in: the metadata limit
// and an account deletion go for all of them.
function tracksOf(state) {
  return [state.currentTrack, state.queue, state.history, state.pendingSuggestions, state.bannedVideos]
    .flat().filter((track) => track && typeof track === 'object');
}

/**
 * Takes out of a saved room state (room_state) what may not stay in it any
 * longer: the cached YouTube metadata (title, artist, thumbnail, …) once the
 * state has not been saved for 28 days, and the suggestions nobody decided on
 * in time. Video IDs and all application data stay, so that the Auto-DJ and
 * the on-join rehydrate can refill the real metadata.
 *
 * @returns {string} the JSON, the same one if nothing had to go.
 */
function cleanStateJson(stateJson, savedAt) {
  let state;
  try {
    state = JSON.parse(stateJson);
  } catch {
    return stateJson;
  }

  if (Date.now() / 1000 - savedAt > 28 * 24 * 60 * 60) {
    for (const track of tracksOf(state)) {
      for (const field of YT_METADATA_FIELDS) if (track[field] != null) track[field] = null;
    }
  }
  if (Array.isArray(state.pendingSuggestions)) state.pendingSuggestions = state.pendingSuggestions.filter(stillWaits);
  return JSON.stringify(state);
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
  const read = db.prepare('SELECT state_json, saved_at FROM room_state WHERE room_id = ?');
  const write = db.prepare('UPDATE room_state SET state_json = ? WHERE room_id = ? AND state_json = ?');
  let cleaned = 0;
  for (const roomId of db.prepare('SELECT room_id FROM room_state').pluck().all()) {
    const row = read.get(roomId);
    if (!row) continue; // deleted meanwhile
    const json = cleanStateJson(row.state_json, row.saved_at);
    if (json !== row.state_json) cleaned += write.run(json, roomId, row.state_json).changes;
  }
  return cleaned;
}

/**
 * A ban as it is saved. It has no end, but the title that came from YouTube
 * with it does: after 28 days only the id and the date are left, and the next
 * join asks for the title again. cleanStateJson goes by the last save, which
 * never gets that old in a room that is in use.
 */
function banToSave(ban) {
  const days = (Date.now() - ban.bannedAt) / (24 * 60 * 60 * 1000);
  return days > 28 ? { videoId: ban.videoId, bannedAt: ban.bannedAt } : ban;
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

module.exports = { cleanRoomStates, banToSave, scrubUserFromState, DELETE_EMPTY_ROOMS_SQL, CLEAR_PAST_PROGRAMME_DATA_SQL };
