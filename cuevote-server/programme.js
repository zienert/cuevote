// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// A programme: one list block at a fixed time in a private YouTube room.
//
// The host decides which video plays from which second to which second, in
// which order, and when the block begins. Where the block stands at any moment
// follows from that and the clock alone (programmeAt), so a restart, or someone
// who joins late, lands on the same spot. Every device plays the video in its
// own YouTube player, from `start` to `end`; nothing here touches a picture or
// a sound.
//
// What YouTube says about a video (title, length, whether it may play here)
// comes from videos.list (readCheck) and stays in memory. The one exception is
// the lengths, which are fixed when the block starts: see migrations/012.

const { MAX_METADATA_AGE_S } = require('./cleanup-helpers');
const { isBlocked, isGone, parseDuration, refusalOf, thumbnailOf } = require('./video-rules');
const { mayHaveOther } = require('./other-version');

const LIMITS = Object.freeze({
    title: 60,
    items: 100,
    // A start or an end point within a video.
    seconds: 12 * 60 * 60,
    // How far ahead a block may be planned.
    leadMs: 60 * 24 * 60 * 60 * 1000,
    // A start this far back still counts as "now": the time it took to click.
    pastSlackMs: 60 * 1000,
});

// The video may play in the block. Every other status says why not.
const PLAYABLE = 'ok';

// While a block runs, guests add titles to the queue again this long before it
// ends. What they add then plays right after the block, and a long evening
// does not leave a jam of old suggestions behind it.
const QUEUE_WINDOW_MS = 10 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

// The daily cleanup clears the fixed lengths and the host's country this long
// after the start (db.cleanupPastProgrammes): such a block is long over. A room
// must not fix them again later than that.
const KEEP_MS = MAX_METADATA_AGE_S * 1000;

/**
 * An entry's id as the room's current track: the same while the block runs
 * (it cannot be edited then), and different for every entry of every block.
 */
function entryTrackId(programmeId, index, videoId) {
    return `p:${programmeId}:${index}:${videoId}`;
}

function regionBlocked(restriction, region) {
    if (!restriction || !region) return false;
    const code = String(region).toUpperCase();
    if (Array.isArray(restriction.blocked) && restriction.blocked.includes(code)) return true;
    if (Array.isArray(restriction.allowed) && !restriction.allowed.includes(code)) return true;
    return false;
}

/**
 * What one item of a videos.list answer (parts snippet, status,
 * contentDetails) means for a block in `region`, a two-letter country or null.
 *
 * In this order: the video exists, may play in CueVote at all (video-rules.js),
 * has an end, which a live or upcoming stream has not, and may play in the
 * country.
 */
function readCheck(item, region) {
    const details = item.contentDetails || {};
    const snippet = item.snippet || {};
    const duration = parseDuration(details.duration);

    let reason = PLAYABLE;
    if (isGone(item)) reason = 'missing';
    else if (refusalOf(item)) reason = refusalOf(item);
    else if (duration === 0) reason = 'live';
    else if (regionBlocked(details.regionRestriction, region)) reason = 'region_blocked';

    return {
        status: reason,
        duration,
        title: snippet.title || null,
        artist: snippet.channelTitle || null,
        channelId: snippet.channelId || null,
        thumbnail: thumbnailOf(snippet) || null,
        language: snippet.defaultAudioLanguage || snippet.defaultLanguage || null,
        ...(mayHaveOther({ ...item, snippet }, reason) && { mayHaveOther: true }),
    };
}

/** The answer for a video videos.list did not return: deleted or private. */
function missingCheck() {
    return { status: 'missing', duration: 0, title: null, artist: null, thumbnail: null };
}

/** The answer for a video the operator blocked: nobody has to ask YouTube. */
function blockedCheck() {
    return { ...missingCheck(), status: 'blocked' };
}

/**
 * The lengths of a block that runs, without the videos the operator blocked
 * since it began. The one that plays ends now, and those after it are skipped.
 * What has played keeps its length, so that nothing after it moves. null: there
 * is nothing to take out.
 */
function lengthsWithoutBlocked(programme, checks, now) {
    if (!programme.lengths) return null;
    const { phase, index, offset } = programmeAt(programme, checks, now);
    if (phase !== 'running' || !programme.items.some((item, i) => i >= index && isBlocked(item.videoId))) return null;
    return programme.lengths.map((length, i) => {
        if (i < index || !isBlocked(programme.items[i].videoId)) return length;
        return i === index ? Math.max(0, Math.floor(offset)) : 0;
    });
}

/**
 * How many seconds an entry runs in the block: from its start to its end, or
 * to the end of the video. 0 when it cannot play, or when nothing is left
 * between its start and its end.
 */
function entryLength(item, check) {
    if (!check || check.status !== PLAYABLE) return 0;
    const videoEnd = check.duration > 0 ? check.duration : null;
    const end = item.end != null ? (videoEnd ? Math.min(item.end, videoEnd) : item.end) : videoEnd;
    if (!end || end <= item.start) return 0;
    return end - item.start;
}

/**
 * When each entry begins and how long it runs. Before the block starts the
 * lengths follow the check. From the start on they are the ones fixed then,
 * so an answer from YouTube that changes later cannot move a running block.
 */
function schedule(programme, checks) {
    const lengths = programme.lengths
        || programme.items.map(item => entryLength(item, checks.get(item.videoId)));
    let at = programme.startsAt;
    const entries = programme.items.map((item, index) => {
        const length = lengths[index] || 0;
        const entry = { index, startsAt: at, length };
        at += length * 1000;
        return entry;
    });
    const endsAt = programme.endedAt != null ? Math.min(at, programme.endedAt) : at;
    return { entries, endsAt, lengths };
}

/**
 * Where the block stands at `now` (ms): upcoming, running or ended. While it
 * runs, `index` is the entry that plays and `offset` the seconds into it.
 */
function programmeAt(programme, checks, now) {
    const plan = schedule(programme, checks);
    if (programme.endedAt != null) return { ...plan, phase: 'ended', index: -1, offset: 0 };
    if (now < programme.startsAt) return { ...plan, phase: 'upcoming', index: -1, offset: 0 };
    if (now >= plan.endsAt) return { ...plan, phase: 'ended', index: -1, offset: 0 };
    // The entries follow one another without gaps, so one of them covers now.
    const entry = plan.entries.find(e => e.length > 0 && now < e.startsAt + e.length * 1000);
    return { ...plan, phase: 'running', index: entry.index, offset: (now - entry.startsAt) / 1000 };
}

/**
 * When a running block lets guests add titles to the queue again (ms), or
 * null: no block runs, or it is too short to close the queue at all. On a
 * full minute, so the queue opens at the time the room names. The owner is
 * never held back (Room.handleSuggestSong).
 */
function queueOpensAt(at, startsAt) {
    if (at.phase !== 'running') return null;
    const opensAt = Math.floor((at.endsAt - QUEUE_WINDOW_MS) / MINUTE_MS) * MINUTE_MS;
    return opensAt > startsAt ? opensAt : null;
}

/**
 * The room's current track for a running entry. Its clock (`startedAt`)
 * counts from the video's own zero, so the room's position is the second of
 * the video, as for any other track. The entry ends at `end`, which is also
 * its `duration` for the room's clock.
 */
function entryTrack(programme, entry, check) {
    const item = programme.items[entry.index];
    const end = item.start + entry.length;
    return {
        id: entryTrackId(programme.id, entry.index, item.videoId),
        programmeId: programme.id,
        videoId: item.videoId,
        title: (check && check.title) || null,
        artist: (check && check.artist) || null,
        thumbnail: (check && check.thumbnail) || null,
        // Of the captions, in a room that starts with them.
        language: (check && check.language) || null,
        fetched_at: check && check.fetched_at,
        start: item.start,
        end,
        duration: end,
        startedAt: entry.startsAt - item.start * 1000,
        score: 0,
        voters: {},
    };
}

/**
 * Whether this is a list without a block: the one of a block that is over,
 * changed since and not planned again (Room.handleProgrammeSave). It counts as
 * over before its start, which is only what the editor proposed.
 */
function isUnplanned(programme) {
    return programme.endedAt != null && programme.endedAt < programme.startsAt;
}

/**
 * Where the block of a stored programme stands, for a channel that is not
 * loaded: upcoming, running or ended. A block that nobody was there for has no
 * lengths (they are fixed when it starts in a loaded channel), so it counts as
 * running: it goes on for the next one who joins, unless it is over by then.
 */
function storedPhase(programme, now) {
    if (programme.endedAt == null && !programme.lengths && now >= programme.startsAt) {
        return now - programme.startsAt < KEEP_MS ? 'running' : 'ended';
    }
    return programmeAt(programme, new Map(), now).phase;
}

/**
 * Why a plan cannot be saved at `now`, as an error code, or null. The shape
 * itself is checked by schemas.ProgrammeSavePayload. `over`: a list without a
 * block (isUnplanned), whose start may have passed on the way.
 */
function planProblem({ startsAt, items, over = false }, now) {
    if (!over && startsAt < now - LIMITS.pastSlackMs) return 'PROGRAMME_IN_PAST';
    if (startsAt > now + LIMITS.leadMs) return 'PROGRAMME_TOO_FAR';
    if (items.some(item => item.end != null && item.end <= item.start)) return 'PROGRAMME_BAD_CUT';
    return null;
}

/**
 * What every viewer sees of the programme at `now`. Titles come from the check.
 * `unsaved`: the database does not hold the programme as the room runs it
 * (Room.persistProgramme); the owner's editors say it is saving, and a change
 * that waits for its sign-in stays until then.
 */
function projectProgramme(programme, checks, now, { checking = false, unsaved = false } = {}) {
    const at = programmeAt(programme, checks, now);
    return {
        id: programme.id,
        title: programme.title,
        startsAt: programme.startsAt,
        endsAt: at.endsAt,
        phase: at.phase,
        current: at.index,
        queueOpensAt: queueOpensAt(at, programme.startsAt),
        checking,
        unsaved,
        items: programme.items.map((item, index) => {
            const check = checks.get(item.videoId) || null;
            const entry = at.entries[index];
            return {
                videoId: item.videoId,
                start: item.start,
                end: item.end,
                // null: YouTube has not answered yet.
                status: check ? check.status : null,
                ...(check && check.mayHaveOther && { mayHaveOther: true }),
                title: check ? check.title : null,
                artist: check ? check.artist : null,
                duration: check && check.duration > 0 ? check.duration : null,
                length: entry.length,
                startsAt: entry.startsAt,
            };
        }),
    };
}

/**
 * The programme as a guest gets it: only the entries that play, with
 * `current` counted among them, and without what the check said about them.
 * Why a video cannot play stays with the owner, who needs it to fix the
 * list: a region block says which country the host connects from
 * (Room.handleProgrammeSave). The status goes too, not only the entries that
 * do not play: from the start on the lengths are fixed, and a check after a
 * restart can still find a region block for an entry that plays.
 */
function guestProgramme(projected) {
    if (!projected || !Array.isArray(projected.items)) return projected;
    // Guests see nothing of a list its host has yet to plan (isUnplanned).
    if (projected.phase === 'ended' && projected.endsAt < projected.startsAt) return null;
    const items = [];
    let current = -1;
    projected.items.forEach((item, index) => {
        if (!(item.length > 0)) return;
        if (index === projected.current) current = items.length;
        const shown = { ...item };
        delete shown.status;
        delete shown.mayHaveOther;
        items.push(shown);
    });
    const shown = { ...projected, items, current };
    // Said only while the database does not hold the programme: the page of an
    // owner whose sign-in ran out is a guest here, and keeps its change until
    // the database has it (WebSocketProvider).
    if (!shown.unsaved) delete shown.unsaved;
    return shown;
}

function parseJson(text, fallback) {
    if (typeof text !== 'string' || !text) return fallback;
    try {
        return JSON.parse(text);
    } catch {
        return fallback;
    }
}

/** A room_programmes row as a programme, or null for a row that makes no sense. */
function programmeFromRow(row) {
    if (!row || !row.id || !Number.isFinite(row.starts_at)) return null;
    const items = parseJson(row.items_json, null);
    if (!Array.isArray(items)) return null;
    const lengths = parseJson(row.lengths_json, null);
    return {
        id: row.id,
        title: row.title || '',
        startsAt: row.starts_at,
        items: items.map(item => ({
            videoId: item.videoId,
            start: item.start || 0,
            end: item.end != null ? item.end : null,
        })),
        lengths: Array.isArray(lengths) && lengths.length === items.length ? lengths : null,
        endedAt: row.ended_at != null ? row.ended_at : null,
        region: row.region || null,
    };
}

function programmeToRow(roomId, programme) {
    return {
        room_id: roomId,
        id: programme.id,
        title: programme.title,
        starts_at: programme.startsAt,
        items_json: JSON.stringify(programme.items),
        lengths_json: programme.lengths ? JSON.stringify(programme.lengths) : null,
        ended_at: programme.endedAt,
        region: programme.region,
    };
}

module.exports = {
    LIMITS,
    PLAYABLE,
    KEEP_MS,
    entryTrackId,
    readCheck,
    missingCheck,
    blockedCheck,
    lengthsWithoutBlocked,
    entryLength,
    schedule,
    programmeAt,
    queueOpensAt,
    entryTrack,
    isUnplanned,
    storedPhase,
    planProblem,
    projectProgramme,
    guestProgramme,
    programmeFromRow,
    programmeToRow,
};
