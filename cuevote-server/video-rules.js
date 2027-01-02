// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// The videos that play in no channel, whatever its host allows. The operator
// blocked some of them everywhere (migrations/018), songs of Apple Music too.
// YouTube tells which others in its answer to videos.list, parts status,
// contentDetails and snippet:
//
// - The owner allows no player on other sites.
// - It has an age limit. The player on another site shows some of these to
//   anyone, without asking for an age, so CueVote has to look for itself.
// - It is made for kids. YouTube wants every site to look that up before it
//   shows a video, and to treat such a video with special care (Developer
//   Policies, III.E.4.j). CueVote is for people aged 16 and over.
// - It is a stream that runs now, or a stream or premiere still to come: it
//   has no end the room could wait for. Part snippet tells that.
//
// The videos table notes which videos were looked at (migrations/015).

// The track keys (track-keys.js) the operator blocked. db.js fills it at the
// start and keeps it.
const blocked = new Set();

/** Whether the operator blocked this video or song everywhere. */
const isBlocked = (key) => blocked.has(key);

const isForKids = (item) => !!item.status && item.status.madeForKids === true;
const isLive = (item) => ['live', 'upcoming'].includes(item.snippet && item.snippet.liveBroadcastContent);

// Upload states of a video that is gone for good.
const GONE_UPLOADS = new Set(['deleted', 'failed', 'rejected']);

/** Whether a video is gone though YouTube's answer still has it: it is private, or nothing came of its upload. */
function isGone(item) {
    const status = item.status || {};
    return status.privacyStatus === 'private' || GONE_UPLOADS.has(status.uploadStatus);
}

/** Why a video of YouTube's answer never plays here, or null if it may. */
function refusalOf(item) {
    return isBlocked(item.id) ? 'blocked' : refusalByYouTube(item);
}

/** The same by YouTube's answer alone: what the operator blocked, they may allow again. */
function refusalByYouTube(item) {
    const status = item.status || {};
    const rating = (item.contentDetails && item.contentDetails.contentRating) || {};
    if (status.embeddable === false) return 'not_embeddable';
    if (rating.ytRating === 'ytAgeRestricted') return 'age_restricted';
    if (isForKids(item)) return 'made_for_kids';
    if (isLive(item)) return 'live';
    return null;
}

/** Seconds in a YouTube duration (P1DT2H3M4S). 0 for anything else. */
function parseDuration(iso) {
    const match = typeof iso === 'string'
        && iso.match(/^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/);
    if (!match) return 0;
    const part = (i) => parseInt(match[i] || '0', 10);
    return part(1) * 86400 + part(2) * 3600 + part(3) * 60 + part(4);
}

/**
 * The address of a video's picture, from the snippet of YouTube's answer. The
 * medium one has the shape of the video (320 x 180). The one called high is 4:3
 * with black bars: the page would have to cut them off, and YouTube allows
 * nobody to alter a picture. It is only for a video without the other.
 */
function thumbnailOf(snippet) {
    const { medium, high, default: small } = (snippet && snippet.thumbnails) || {};
    return medium?.url || high?.url || small?.url;
}

module.exports = { blocked, isBlocked, isForKids, isGone, isLive, parseDuration, refusalByYouTube, refusalOf, thumbnailOf };
