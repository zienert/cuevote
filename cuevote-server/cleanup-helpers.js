// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
// Shared cleanup helpers used by both the main DB module (db.js) and the
// write-worker (db-worker.js), so the daily-cleanup logic can't diverge. All
// are pure except those that take the database handle.

const crypto = require('crypto');
const { withoutParticipants } = require('./queue-order');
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

function stripTrackMetadata(track) {
  let changed = false;
  for (const field of YT_METADATA_FIELDS) {
    if (track[field] != null) {
      track[field] = null;
      changed = true;
    }
  }
  return changed;
}

/**
 * Strip cached YouTube metadata (title/artist/thumbnail/…) from a persisted
 * room_state JSON blob, keeping the video IDs and all application data. Mirrors
 * cleanupStaleVideoMetadata for the videos table, but for the state snapshot —
 * which the videos-table cleanup never touches. Video IDs survive so the
 * Auto-DJ and the on-join rehydrate can refill the real metadata.
 *
 * @returns {{ json: string, changed: boolean }} the (possibly) rewritten JSON
 *          and whether anything was actually cleared (skip the write if not).
 */
function stripStateMetadata(stateJson) {
  let state;
  try {
    state = JSON.parse(stateJson);
  } catch {
    return { json: stateJson, changed: false };
  }

  let changed = false;
  for (const track of tracksOf(state)) {
    if (stripTrackMetadata(track)) changed = true;
  }

  return changed ? { json: JSON.stringify(state), changed: true } : { json: stateJson, changed: false };
}

/**
 * Take the suggestions nobody decided on in time out of a persisted room_state
 * JSON blob. A loaded room does the same with its own list (Room.js).
 *
 * @returns {{ json: string, changed: boolean }} like stripStateMetadata.
 */
function dropOldSuggestions(stateJson) {
  let state;
  try {
    state = JSON.parse(stateJson);
  } catch {
    return { json: stateJson, changed: false };
  }

  const waiting = state.pendingSuggestions;
  if (!Array.isArray(waiting) || waiting.every(stillWaits)) return { json: stateJson, changed: false };
  return { json: JSON.stringify({ ...state, pendingSuggestions: waiting.filter(stillWaits) }), changed: true };
}

/**
 * A ban as it is saved. It has no end, but the title that came from YouTube
 * with it does: after 28 days only the id and the date are left, and the next
 * join asks for the title again. stripStateMetadata goes by the last save,
 * which never gets that old in a room that is in use.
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
 * @returns {{ json: string, changed: boolean }} like stripStateMetadata.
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
  stripStateMetadata,
  dropOldSuggestions,
  banToSave,
  scrubUserFromState,
  purgeParticipantsFromState,
  forgetRoomInModeration,
  deleteRooms,
  deleteEmptyRooms,
  purgeModerationData,
  MODERATION_RETENTION_DAYS,
};
