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

// How long anything YouTube or Apple told us is kept, from when they said it,
// wherever it is: a title, a search, the lengths of a programme. YouTube allows
// 30 days at most (Developer Policies, III.E.4.d), and the backups count. The
// clean-up runs once a day, and what it deletes stays in them for up to 15 days
// more: 13 + 1 + 15 are 29 days. The privacy policy names this period; change
// both together.
const METADATA_DAYS = 13;
const MAX_METADATA_AGE_S = METADATA_DAYS * 24 * 60 * 60;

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

/** Whether YouTube or Apple said something (unix seconds) too long ago to be kept. */
const isTooOld = (seconds) => Date.now() / 1000 - seconds > MAX_METADATA_AGE_S;

/**
 * A track, or a row of the videos table, without what YouTube or Apple told
 * about it (title, artist, thumbnail, …): the same one if it has none of that.
 */
function withoutTitle(track) {
  const told = YT_METADATA_FIELDS.filter((field) => track[field] != null);
  return told.length === 0 ? track : { ...track, ...Object.fromEntries(told.map((field) => [field, null])) };
}

/**
 * The same once that is too old: the same track if it is not. Its video ID and
 * all application data stay, so that the Auto-DJ and the on-join rehydrate can
 * refill the metadata.
 */
const withoutOldTitle = (track, savedAt) => (isTooOld(fetchedAt(track, savedAt)) ? withoutTitle(track) : track);

/**
 * The same for why another version plays (`versionOf` in Room.js). It goes by
 * its own date: the title may be renewed without it.
 */
function withoutOldVersion(track) {
  if (!track.versionOf || !isTooOld(track.versionOf.fetched_at ?? 0)) return track;
  const { versionOf, ...rest } = track;
  return rest;
}

/**
 * A room state without what may not be saved any longer: what YouTube or Apple
 * told about its tracks too long ago, and the suggestions nobody decided on in
 * time.
 */
function cleanState(state, savedAt) {
  const clean = (track) => track && withoutOldVersion(withoutOldTitle(track, savedAt));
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
    delete track.wasGuestTag;
    changed = true;
  }
  if (guestTag && track.wasGuestTag === guestTag) {
    delete track.wasGuestTag;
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
 * now stays; a track a programme block interrupted is still to come.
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
  const duringBlock = !!(state.currentTrack && state.currentTrack.programmeId);
  const next = withoutParticipants(state.queue, state.pendingSuggestions, isGone, duringBlock);
  if (!next) return { json: stateJson, changed: false, removed: 0 };
  state.queue = next.queue;
  if (Array.isArray(state.pendingSuggestions)) state.pendingSuggestions = next.pendingSuggestions;
  return { json: JSON.stringify(state), changed: true, removed: next.removed };
}

/**
 * The videos of a saved room state that YouTube is asked about again in time
 * (youtube-renewal.js): what plays, what comes next, what waits for approval,
 * and what the owner has approved before. Not the bans, which the owner keeps
 * whatever becomes of the video, nor an entry of a programme, which has a check
 * of its own.
 */
function videosInState(stateJson) {
  let state;
  try {
    state = JSON.parse(stateJson);
  } catch {
    return [];
  }
  if (!state || typeof state !== 'object') return [];
  const tracks = [state.currentTrack, state.queue, state.pendingSuggestions].flat()
    .filter((track) => track && !track.programmeId);
  return [...tracks.map((track) => track.videoId), state.knownVideos].flat().filter((id) => typeof id === 'string');
}

/**
 * Takes videos that are gone, or may not play here any more, out of the saved
 * state of a room that is not loaded: everywhere videosInState finds them.
 * Nothing plays there now, so what was to go on playing leaves as well, and the
 * next one begins in its place (as in Room.dropCurrentTrack). The state keeps
 * its date: nothing in it is newer for that.
 *
 * @returns {{ json: string, changed: boolean, trackLeft: boolean }} `trackLeft`:
 *          one of them was the current track.
 */
function takeVideosOutOfState(stateJson, ids) {
  const untouched = { json: stateJson, changed: false, trackLeft: false };
  if (!videosInState(stateJson).some((id) => ids.has(id))) return untouched;
  const state = JSON.parse(stateJson);
  const stays = (track) => !track || !ids.has(track.videoId);
  for (const list of ['queue', 'pendingSuggestions']) if (Array.isArray(state[list])) state[list] = state[list].filter(stays);
  if (Array.isArray(state.knownVideos)) state.knownVideos = state.knownVideos.filter((id) => !ids.has(id));
  const { currentTrack } = state;
  const trackLeft = !stays(currentTrack) && !currentTrack.programmeId;
  if (trackLeft) {
    state.currentTrack = state.queue?.[0] || null;
    state.progress = 0;
    if (!state.currentTrack) {
      // Whoever had paused it has to start the next one as well.
      state.nextTrackWaits = !state.isPlaying;
      state.isPlaying = false;
    }
  }
  return { json: JSON.stringify(state), changed: true, trackLeft };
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

// A channel the operator closed is idle because nobody gets in. It stays at
// least six months, so that its owner can still object.
const CLOSED_ROOM_KEEP_S = 184 * 24 * 60 * 60;

// How long a programme that has begun keeps a channel that is empty otherwise.
// The privacy policy names this period. It is our own: what YouTube told about
// the programme goes earlier (CLEAR_PAST_PROGRAMME_DATA_SQL).
const PAST_PROGRAMME_KEEP_S = 28 * 24 * 60 * 60;

/**
 * Deletes empty channels: a week old, and idle for a week. Idle matters,
 * because history rows only appear when a track finishes or is skipped, so a
 * channel whose owner prepares a queue without playing it through (or who
 * cleared the library) has none. Going by the history alone would delete a
 * channel in use, with its saved state (CASCADE). A channel with a programme
 * is not empty either: its block may be weeks ahead. One that began more than
 * 28 days ago keeps nothing (PAST_PROGRAMME_KEEP_S). A closed channel waits
 * longer (CLOSED_ROOM_KEEP_S). A channel stays for good whose last videos are
 * gone or may not play here any more: its owner has emptied nothing. It notes
 * that (migrations/019) until it has a library again; if its owner clears that
 * one, it counts like any other. Call it in a transaction.
 */
function deleteEmptyRooms(db, nowSeconds) {
  const weekAgo = nowSeconds - 7 * 24 * 60 * 60;
  db.prepare('UPDATE rooms SET library_lost = 0 WHERE library_lost = 1 AND id IN (SELECT room_id FROM room_history)').run();
  const empty = db.prepare(`
    SELECT id FROM rooms
    WHERE created_at < ?
      AND COALESCE(last_active_at, 0) < ?
      AND (closed_at IS NULL OR closed_at < ?)
      AND library_lost = 0
      AND id NOT IN (SELECT DISTINCT room_id FROM room_history)
      AND id NOT IN (SELECT room_id FROM room_programmes WHERE starts_at >= ?)
  `).all(weekAgo, weekAgo, nowSeconds - CLOSED_ROOM_KEEP_S, (nowSeconds - PAST_PROGRAMME_KEEP_S) * 1000);
  return deleteRooms(db, empty.map((room) => room.id)).rooms;
}

// Cleared MAX_METADATA_AGE_S after the block began (the parameter is a time in
// ms): its lengths, which come partly from YouTube (an entry without an end
// runs as long as the video; YouTube API TOS), and its region, the country of
// the host's connection, which the check needs only until the block has run.
const CLEAR_PAST_PROGRAMME_DATA_SQL = `
  UPDATE room_programmes SET lengths_json = NULL, region = NULL
  WHERE (lengths_json IS NOT NULL OR region IS NOT NULL) AND starts_at < ?
`;

// How long moderation data is kept (migration 013). The privacy policy names
// these periods; change both together. Each is a day shorter here, because the
// cleanup runs once a day and a row can stay that much longer.
const MODERATION_RETENTION_DAYS = Object.freeze({
  // A report the operator has decided: long enough to see a pattern when the
  // same person or channel is reported again.
  decidedReport: 29,
  // A report nobody decided. Most are reviewed within 24 hours, so one this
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
 * Deletes moderation data past its retention, and takes the titles of videos
 * out of the reports that stay once they are too old to keep (YT_METADATA_FIELDS):
 * open or decided, with the video id left. Takes the database handle, because
 * the daily cleanup runs on two connections: db.js and the write worker
 * (db-worker.js). Returns how many rows went, per kind, and how many titles.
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
  // Counted from when YouTube or Apple gave the title, not from the report. A
  // title of unknown age goes with the next cleanup.
  const titles = db.prepare(
    'UPDATE reports SET video_title = NULL, video_title_at = NULL WHERE video_title IS NOT NULL AND COALESCE(video_title_at, 0) < ?',
  ).run(nowSeconds - MAX_METADATA_AGE_S).changes;
  return { decided, open, deletedTargets, guestBans, banMarkers, blockMarkers, removalMarkers, dismissals, titles };
}

// How long the proof of a consent is kept (migration 020), a day shorter than
// the three years the privacy policy names: the cleanup runs once a day.
const CONSENT_KEEP_DAYS = 3 * 365 - 1;

/** Deletes the proof of consents given too long ago. Returns how many. */
function purgeConsents(db, nowSeconds = Math.floor(Date.now() / 1000)) {
  return db.prepare('DELETE FROM consents WHERE given_at < ?').run(nowSeconds - CONSENT_KEEP_DAYS * 24 * 60 * 60).changes;
}

module.exports = {
  METADATA_DAYS,
  MAX_METADATA_AGE_S,
  tracksOf,
  fetchedAt,
  isTooOld,
  withoutTitle,
  withoutOldTitle,
  withoutOldVersion,
  cleanState,
  cleanRoomStates,
  storePlayedVideo,
  scrubPersonFromTrack,
  scrubUserFromState,
  purgeParticipantsFromState,
  videosInState,
  takeVideosOutOfState,
  forgetRoomInModeration,
  deleteRooms,
  deleteEmptyRooms,
  CLEAR_PAST_PROGRAMME_DATA_SQL,
  purgeModerationData,
  MODERATION_RETENTION_DAYS,
  purgeConsents,
  CONSENT_KEEP_DAYS,
};
