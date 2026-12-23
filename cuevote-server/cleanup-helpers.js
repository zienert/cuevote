// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
// Shared helpers used by both the main DB module (db.js) and the write-worker
// (db-worker.js), so the daily-cleanup logic can't diverge: how long the
// metadata of a video is kept, what else has to leave a saved state, and what
// goes with a channel or at the end of its time.

const crypto = require('crypto');
const { withoutParticipants } = require('./queue-order');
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
 * GDPR: takes a deleted person out of a track, in place: their vote, their id
 * and how the track names them. `guestTag` is the tag of a deleted guest id
 * (guest.tagOf). A guest's song that has played names them by the tag alone
 * (libraryAfter in Room.js), so there the tag decides; another guest with the
 * same tag then loses it too. Returns whether anything went.
 */
function scrubPersonFromTrack(track, id, guestTag) {
  let changed = false;
  if (track.voters && track.voters[id] !== undefined) {
    delete track.voters[id];
    changed = true;
  }
  const byTagAlone = !!guestTag && !track.suggestedBy && track.suggestedByGuestTag === guestTag;
  if (track.suggestedBy === id || byTagAlone) {
    track.suggestedBy = null;
    track.suggestedByUsername = '[deleted]';
    delete track.suggestedByIsGuest;
    delete track.suggestedByGuestTag;
    changed = true;
  }
  return changed;
}

/**
 * GDPR: remove a deleted user's PII from a persisted room_state JSON blob.
 * DB-side twin of Room.scrubDeletedUser, which only reaches rooms currently
 * loaded in memory — snapshots of unloaded rooms would otherwise re-broadcast
 * the deleted user's id and display name on the next load.
 *
 * @returns {{ json: string, changed: boolean }} the (possibly) rewritten JSON
 *          and whether anything was actually removed (skip the write if not).
 */
function scrubUserFromState(stateJson, userId, guestTag) {
  let state;
  try {
    state = JSON.parse(stateJson);
  } catch {
    return { json: stateJson, changed: false };
  }

  const id = String(userId).trim();
  let changed = false;
  for (const track of tracksOf(state)) changed = scrubPersonFromTrack(track, id, guestTag) || changed;

  return changed ? { json: JSON.stringify(state), changed: true } : { json: stateJson, changed: false };
}

/**
 * A ban reaches a room that is not loaded: takes the people `isGone(id)` names
 * out of what is still to come in a persisted room_state JSON blob, by the
 * same rule as a loaded room (queue-order.withoutParticipants). What plays
 * now stays.
 *
 * @returns {{ json: string, changed: boolean, removed: number }}
 */
function purgeParticipantsFromState(stateJson, isGone) {
  let state;
  try {
    state = JSON.parse(stateJson);
  } catch {
    return { json: stateJson, changed: false, removed: 0 };
  }
  if (!state || typeof state !== 'object') return { json: stateJson, changed: false, removed: 0 };
  const next = withoutParticipants(state.queue, state.pendingSuggestions, isGone);
  if (!next) return { json: stateJson, changed: false, removed: 0 };
  state.queue = next.queue;
  if (Array.isArray(state.pendingSuggestions)) state.pendingSuggestions = next.pendingSuggestions;
  return { json: JSON.stringify(state), changed: true, removed: next.removed };
}

/**
 * A channel is gone: its id and its name, both text its owner wrote, leave the
 * reports filed in it, also what those point at, and so do the quiet times
 * after a dismissal that name it. A report about the channel itself stays as
 * it is, so that the operator can decide it. Returns how many quiet times went.
 */
function forgetRoomInModeration(db, roomId) {
  db.prepare(`
    UPDATE reports SET room_id = NULL, room_name = NULL,
      target_key = CASE kind WHEN 'track'
        THEN 'track:' || @gone || substr(target_key, length('track:' || @room) + 1)
        ELSE target_key END
    WHERE room_id = @room AND kind != 'room'
  `).run({ room: roomId, gone: `gone-${crypto.randomBytes(8).toString('hex')}` });
  return db.prepare(`
    DELETE FROM report_dismissals
    WHERE target_key = 'room:' || @room OR substr(target_key, 1, length('track:' || @room || ':')) = 'track:' || @room || ':'
  `).run({ room: roomId }).changes;
}

/**
 * Deletes channels, and what moderation holds of them (forgetRoomInModeration).
 * Every deletion goes through here: by the owner, by the operator, with the
 * owner's account, and by the cleanup. Call it in a transaction. Returns how
 * many channels and quiet times went.
 */
function deleteRooms(db, roomIds) {
  const remove = db.prepare('DELETE FROM rooms WHERE id = ?');
  const gone = { rooms: 0, dismissals: 0 };
  for (const id of roomIds) {
    gone.dismissals += forgetRoomInModeration(db, id);
    gone.rooms += remove.run(id).changes;
  }
  return gone;
}

/**
 * Deletes empty channels: a week old, and idle for a week. Idle matters,
 * because history rows only appear when a track finishes or is skipped, so a
 * channel whose owner prepares a queue without playing it through (or who
 * cleared the library) has none. Going by the history alone would delete a
 * channel in use, with its saved state (CASCADE). Call it in a transaction.
 */
function deleteEmptyRooms(db, nowSeconds) {
  const weekAgo = nowSeconds - 7 * 24 * 60 * 60;
  const empty = db.prepare(`
    SELECT id FROM rooms
    WHERE created_at < ?
      AND COALESCE(last_active_at, 0) < ?
      AND id NOT IN (SELECT DISTINCT room_id FROM room_history)
  `).all(weekAgo, weekAgo);
  return deleteRooms(db, empty.map((room) => room.id)).rooms;
}

// How long moderation data is kept (migration 013). The privacy policy names
// these periods; change both together. Each is a day shorter here, because the
// cleanup runs once a day and a row can stay that much longer.
const MODERATION_RETENTION_DAYS = Object.freeze({
  // A report the operator has decided: long enough to see a pattern when the
  // same person or channel is reported again.
  decidedReport: 29,
  // A report nobody decided. Reports are reviewed within 24 hours, so one this
  // old was missed; it is not kept for ever because of that.
  openReport: 89,
  // An open report about an account that was deleted: long enough to finish
  // the review, so that deleting an account does not end it. An upper limit:
  // it goes as soon as it is decided, and the period above still applies.
  deletedTarget: 29,
  // A guest id is free to replace, so a ban on one is only worth so much.
  guestBan: 89,
  // How long the reporters of a dismissed report cannot raise the same target
  // for the same reason again (report_dismissals).
  dismissal: 29,
});

/**
 * Deletes moderation data past its retention. Takes the database handle,
 * because the daily cleanup runs on two connections: db.js and the write
 * worker (db-worker.js). Returns how many rows went, per kind.
 */
function purgeModerationData(db, nowSeconds = Math.floor(Date.now() / 1000)) {
  const daysAgo = (days) => nowSeconds - days * 24 * 60 * 60;
  const decided = db.prepare(
    "DELETE FROM reports WHERE status != 'open' AND COALESCE(resolved_at, created_at) < ?",
  ).run(daysAgo(MODERATION_RETENTION_DAYS.decidedReport)).changes;
  const open = db.prepare(
    "DELETE FROM reports WHERE status = 'open' AND created_at < ?",
  ).run(daysAgo(MODERATION_RETENTION_DAYS.openReport)).changes;
  const deletedTargets = db.prepare(
    'DELETE FROM reports WHERE expires_at <= ?',
  ).run(nowSeconds).changes;
  const guestBans = db.prepare(
    "DELETE FROM user_bans WHERE user_id LIKE 'guest:%' AND created_at < ?",
  ).run(daysAgo(MODERATION_RETENTION_DAYS.guestBan)).changes;
  const banMarkers = db.prepare(
    'DELETE FROM ban_markers WHERE expires_at <= ?',
  ).run(nowSeconds).changes;
  const blockMarkers = db.prepare(
    'DELETE FROM block_markers WHERE expires_at <= ?',
  ).run(nowSeconds).changes;
  const removalMarkers = db.prepare(
    'DELETE FROM removal_markers WHERE expires_at <= ?',
  ).run(nowSeconds).changes;
  // The quiet time after a dismissal is over.
  const dismissals = db.prepare(
    'DELETE FROM report_dismissals WHERE until <= ?',
  ).run(nowSeconds).changes;
  return { decided, open, deletedTargets, guestBans, banMarkers, blockMarkers, removalMarkers, dismissals };
}

module.exports = {
  MAX_METADATA_AGE_S,
  tracksOf,
  fetchedAt,
  cleanState,
  cleanRoomStates,
  storePlayedVideo,
  scrubPersonFromTrack,
  scrubUserFromState,
  purgeParticipantsFromState,
  forgetRoomInModeration,
  deleteRooms,
  deleteEmptyRooms,
  purgeModerationData,
  MODERATION_RETENTION_DAYS,
};
