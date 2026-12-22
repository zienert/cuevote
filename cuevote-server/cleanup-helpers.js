// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
// Shared cleanup helpers used by both the main DB module (db.js) and the
// write-worker (db-worker.js), so the daily-cleanup logic can't diverge. All
// are pure except purgeModerationData, which takes the database handle.

const { withoutParticipants } = require('./queue-order');

// YouTube-derived fields subject to the API's metadata retention limit. App data
// (id, videoId, score, voters, suggestedBy, timestamps, …) is intentionally kept.
const YT_METADATA_FIELDS = ['title', 'artist', 'thumbnail', 'duration', 'category_id', 'language'];

function stripTrackMetadata(track) {
  if (!track || typeof track !== 'object') return false;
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
  if (stripTrackMetadata(state.currentTrack)) changed = true;
  if (Array.isArray(state.queue)) {
    for (const track of state.queue) {
      if (stripTrackMetadata(track)) changed = true;
    }
  }

  return changed ? { json: JSON.stringify(state), changed: true } : { json: stateJson, changed: false };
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
  const scrubTrack = (track) => {
    if (!track || typeof track !== 'object') return;
    if (track.voters && track.voters[id] !== undefined) {
      delete track.voters[id];
      changed = true;
    }
    if (track.suggestedBy === id) {
      track.suggestedBy = null;
      track.suggestedByUsername = '[deleted]';
      changed = true;
    }
  };

  scrubTrack(state.currentTrack);
  if (Array.isArray(state.queue)) state.queue.forEach(scrubTrack);
  // Current snapshots persist only queue + currentTrack, but older ones may
  // still carry these collections — scrub them too if present.
  if (Array.isArray(state.history)) state.history.forEach(scrubTrack);
  if (Array.isArray(state.pendingSuggestions)) state.pendingSuggestions.forEach(scrubTrack);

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
  // Current snapshots keep no pending suggestions; older ones may.
  if (Array.isArray(state.pendingSuggestions)) state.pendingSuggestions = next.pendingSuggestions;
  return { json: JSON.stringify(state), changed: true, removed: next.removed };
}

// How long moderation data is kept (migration 013). The privacy policy names
// these periods; change both together. The cleanup runs once a day, so a row
// can stay a day longer than its period: where the policy says "at most", the
// period here is a day shorter.
const MODERATION_RETENTION_DAYS = Object.freeze({
  // A report the operator has decided: long enough to see a pattern when the
  // same person or channel is reported again.
  decidedReport: 30,
  // A report nobody decided. Reports are reviewed within 24 hours, so one this
  // old was missed; it is not kept for ever because of that.
  openReport: 89,
  // An open report about an account that was deleted: long enough to finish
  // the review, so that deleting an account does not end it. An upper limit:
  // it goes as soon as it is decided, and the period above still applies.
  deletedTarget: 29,
  // A guest id is free to replace, so a ban on one is only worth so much.
  guestBan: 90,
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
  scrubUserFromState,
  purgeParticipantsFromState,
  purgeModerationData,
  MODERATION_RETENTION_DAYS,
};
