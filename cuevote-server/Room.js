// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
const crypto = require("crypto");
const { isDeepStrictEqual } = require("util");
const db = require("./db");
const dbAsync = require("./db-async");
const logger = require("./logger");
const schemas = require("./schemas");
const { sortUpcoming, sortDuringBlock, withoutParticipants, AUTO_DJ } = require("./queue-order");
const { MAX_METADATA_AGE_S, isTooOld, withoutTitle, withoutOldTitle, withoutOldVersion, scrubPersonFromTrack } = require("./cleanup-helpers");
const { keptSettings } = require("./room-settings");
const { MAX_WAITING, withOneMore, MAX_PER_PERSON, stillWaits } = require("./review-list");
const { HOLD_BACK_BYTES } = require("./unread");
const guest = require("./guest");
const { appleTrackKey, parseTrackKey } = require("./track-keys");
const { bestMatch, isAppleMusicPage, isStorefront, looksLikeLink, parseAppleMusicLink } = require("./apple-catalog");
const moderation = require("./moderation");
const { isObjectionable, publicName } = require("./content-filter");
const { createYouTubeQuota, isQuotaExceeded } = require("./youtube-quota");
const { isBlocked, isGone, parseDuration, refusalOf, thumbnailOf } = require("./video-rules");
const { WITNESSES, ASKED_AT_ONCE, isSound } = require("./youtube-witnesses");
const { MUSIC, mayHaveOther, otherVersion, songSearch } = require("./other-version");
const programmes = require("./programme");

// The programme's check (programme.js). An answer from YouTube is reused this
// long while the host edits the list.
const PROGRAMME_CHECK_REUSE_MS = 6 * 60 * 60 * 1000;
// Shortly before the start the room asks again ...
const PROGRAMME_PRECHECK_MS = 10 * 60 * 1000;
// ... for every answer older than this.
const PROGRAMME_PRECHECK_FRESH_MS = 30 * 60 * 1000;
// In those last minutes a video YouTube has not answered for is asked again
// this often: the lengths are fixed at the start.
const PROGRAMME_RETRY_MS = 60 * 1000;
// videos.list calls one room may make for its programme: this many at once,
// and one of them comes back every PROGRAMME_CHECK_CALL_MS. A check without a
// call left waits for its turn, and the room then asks about every video still
// open together (tickProgramme).
const PROGRAMME_CHECK_CALLS = 20;
const PROGRAMME_CHECK_CALL_MS = 30 * 1000;
// From the start on nothing can wait for its turn: the check of a block that
// starts may make up to this many calls more.
const PROGRAMME_START_CALLS = 10;
// How long the check waits for YouTube before it counts as no answer.
const PROGRAMME_CHECK_TIMEOUT_MS = 10 * 1000;
// How long a room waits before it writes its programme again after the
// database refused (persistProgramme). A write waits up to 5 s for a locked
// database (db.js), and the whole server waits with it: the room does not try
// on every change meanwhile.
const PROGRAMME_DB_RETRY_MS = 30 * 1000;
// How many ids of the saves it took a room keeps, to know a save that comes
// again (handleProgrammeSave). A tab sends again only its newest one, but the
// owner's other devices may save many times meanwhile: the editor saves a
// moment after every change.
const PROGRAMME_SAVES_KEPT = 1000;
// The ids of the saves each room took (handleProgrammeSave), by room id. They
// outlive the room's instance: an empty room is unloaded and woken again as a
// new one (index.js), and a device whose answer got lost sends its save again
// when it comes back, maybe only then. A restart forgets them: a room then
// knows the save of its block by the block's id. The rooms that took a save
// last stand last; past ROOMS_WITH_SAVES_KEPT the first ones go. A room id
// holds the room's name: the ids go with a deleted room, at once when its
// owner deletes it (handleDeleteRoom), else within minutes
// (forgetDeletedRooms).
const takenSaves = new Map();
const ROOMS_WITH_SAVES_KEPT = 100;

// Apple Music catalog for Apple rooms; index.js sets it when MusicKit is set up
// (Room.setAppleCatalog). Without it Apple rooms cannot resolve suggestions.
let appleCatalog = null;

// The day's YouTube quota, shared by all rooms (youtube-quota.js). index.js
// sets one that keeps its count in the database (Room.setYouTubeQuota).
let youtubeQuota = createYouTubeQuota();

// What the sender of a search hears when the quota turns it away: 'paused'
// (the day's searches are spent) or 'identity' (too fast, with retryAfter).
// Only the sender; the room goes on. The suggest field takes YouTube links,
// which need no search, unless the link is what somebody has (`hasLink`).
function searchRefusal({ reason, retryAfter }, { forSuggestion, hasLink = false }) {
    if (reason === 'paused') {
        return {
            type: "error",
            code: "SEARCH_PAUSED",
            message: forSuggestion
                ? `Search is paused until YouTube's daily limit resets.${hasLink ? '' : ' Paste a YouTube link instead, links still work.'}`
                : "Suggestions are paused until YouTube's daily limit resets. You can still add songs by YouTube link.",
        };
    }
    return {
        type: "error",
        code: "SEARCH_RATE_LIMITED",
        retryAfter,
        message: forSuggestion
            ? `You are searching too fast. Please try again in ${retryAfter} seconds${hasLink ? '' : ', or paste a YouTube link'}.`
            : `Please wait ${retryAfter} seconds before fetching more suggestions.`,
    };
}

// The answer to a suggestion that may not play here, by the reason that
// video-rules.js gives.
const REFUSALS = Object.freeze({
    live: { message: "Livestreams are not allowed." },
    not_embeddable: { code: "NOT_EMBEDDABLE", message: "This video playback is restricted by the owner (Not Embeddable)." },
    age_restricted: { code: "AGE_RESTRICTED", message: "Age-restricted videos are not allowed." },
    made_for_kids: { code: "MADE_FOR_KIDS", message: "This video is marked “made for kids” on YouTube. CueVote is for people aged 16 and over, so the video does not play here." },
    // The operator blocked it everywhere.
    blocked: { code: "VIDEO_BLOCKED", message: "This title is blocked on CueVote because it breaks the law or our rules. Questions: abuse@cuevote.com" },
});

// MusicKit errors that concern only the item being played. Every other error
// (sign-in, subscription, DRM, another device streaming, blocked autoplay, a
// geo block, which comes from where the host is) is a problem on the host's
// side that the next track would hit as well.
const APPLE_ITEM_ERRORS = new Set([
    'CONTENT_UNAVAILABLE',
    'CONTENT_RESTRICTED',
    'CONTENT_UNSUPPORTED',
    'NOT_FOUND',
]);
// A track that cannot play gives way to the next one, and the room never
// pauses for it: a block in one country, a slow start on a crowded Wi-Fi or a
// check that fails is no reason to stop a party. Only tracks that fail one
// after another make the room wait before the next try, longer each time,
// so a host who can play nothing goes through the queue step by step
// instead of racing through it.
const FAILED_TRACK_FIRST_WAIT_MS = 2 * 1000;
const FAILED_TRACK_MAX_WAIT_MS = 30 * 1000;
// A slow start or a stall is no proof that a track cannot play: the host's
// player keeps trying. The room gives it this long after the report, and
// stays with the track if it starts meanwhile.
const SLOW_TRACK_GRACE_MS = 15 * 1000;
const SLOW_TRACK_CODES = new Set(['stuck_on_load', 'stall']);
// From this many failures in a row on, the cause is most likely the host's
// player and not the songs. A wish people asked for then gets one more try,
// last in the queue, instead of getting lost; the Auto-DJ's picks get none.
// And the room stops asking YouTube about each song (handlePlaybackError).
const REQUEUE_FROM_STREAK = 3;

// How long the room waits before it moves on from the `streak`-th track in a
// row that could not play: not at all for the first, then 2 s, 4 s, 8 s and
// so on, never more than half a minute.
function failedTrackWaitMs(streak) {
    if (streak <= 1) return 0;
    return Math.min(FAILED_TRACK_MAX_WAIT_MS, FAILED_TRACK_FIRST_WAIT_MS * 2 ** (streak - 2));
}
// An Apple room plays on one owner device, its "player". The player reports
// its state about every 10 s (APPLE_PLAYER_STATUS); silent this long, it
// counts as gone.
const APPLE_PLAYER_STALE_MS = 25 * 1000;
// How long a playing Apple room keeps its clock going without a player that
// can play (a reload, buffering) before it waits for the host.
const APPLE_HOST_GRACE_MS = 15 * 1000;
// The room's clock is set to the position its player reports once the two
// are this far apart (followApplePosition). The player reports whole seconds.
const APPLE_POSITION_SLACK_S = 0.75;

// A seek this soon after the current track changed was aimed at the previous
// one, whose progress bar was still on screen. Clicking the end of the bar to
// skip, twice in a row, used to skip the next track as well (14.11.2026).
const SEEK_AFTER_CHANGE_MS = 2000;

// The library shows what was played within this time (ChannelLibrary.jsx).
const LIBRARY_SHOWS_MS = 28 * 24 * 60 * 60 * 1000;
// Every join asks YouTube about the tracks without a title, and a reconnect is
// a join. A video YouTube no longer has, or one that may not play here, is not
// asked about again for a day, and one it gave no answer about for a minute.
const GONE_ASK_AGAIN_MS = 24 * 60 * 60 * 1000;
const UNANSWERED_ASK_AGAIN_MS = 60 * 1000;

// A room sends its state to all its sockets at most once in this window. Every
// vote changed the state of every socket in the room, so a burst of votes cost
// sockets × votes sends: one guest on 300 sockets, 60 votes each, held the
// server for 17 s (20.12.2026). The first change after a quiet window goes out
// at once; the changes inside the window go out together at its end, with the
// state as it is then. Messages to one socket are never held back.
const BROADCAST_WINDOW_MS = 100;
// What only the lists show waits longer, and longer still in a full room. Fifty
// titles are 17 KB for every socket: at ten votes a second a guest on a slow
// line could not read them as fast as they came, and 500 such guests took more
// memory than the server has (22.12.2026).
const LIST_WINDOW_MS = 500;
const LIST_WINDOW_PER_SOCKET_MS = 2;
const LIST_WINDOW_MAX_MS = 2000;
const LISTS = new Set(['queue', 'history', 'pendingSuggestions', 'bannedVideos']);
// Whoever sends one of these changes a list and sees the change at once.
const LIST_MESSAGES = new Set(['VOTE', 'SUGGEST_SONG', 'APPROVE_SUGGESTION', 'REJECT_SUGGESTION',
    'BAN_SUGGESTION', 'UNBAN_SONG', 'DELETE_SONG', 'REMOVE_FROM_LIBRARY', 'REMOVE_PARTICIPANT']);
// Adds changes to those still to be told: the keys, or null for the whole state.
function addChanges(changes, keys) {
    const all = changes || { whole: false, keys: new Set() };
    if (keys === null) all.whole = true;
    else for (const key of keys) all.keys.add(key);
    return all;
}

// Whether YouTube itself has not said yet what a video of the programme is: no
// check at all, or one from the videos cache (cachedProgrammeCheck).
function unanswered(check) {
    return !check || check.status === 'unknown' || !!check.unverified;
}

// The saved lists. An entry of theirs names who suggested it, or is a decision
// of the owner.
const SAVED_LISTS = ['queue', 'pendingSuggestions', 'bannedVideos'];
// An owner's ban holds when the operator blocks the video everywhere, but its
// title and its picture are not for the owner any more either.
const withoutBlockedTitle = (ban) => (isBlocked(ban.videoId) ? withoutTitle(ban) : ban);
// Whether an entry of `before` is no longer in `after`.
function hasLostEntry(before, after) {
    const idOf = (entry) => entry.id ?? entry.videoId; // a ban has no id of its own
    const left = new Set(after.map(idOf));
    return before.some((entry) => !left.has(idOf(entry)));
}

// Unix seconds, as `fetched_at` in the videos table. A track carries it too:
// when YouTube or Apple gave its title. The clean-up counts from then
// (cleanup-helpers.js), wherever the track has gone since.
const unixNow = () => Math.floor(Date.now() / 1000);

// A video as the videos table has it, or null when its title is not there or
// too old to be used, or when nobody looked yet whether it may play here
// (video-rules.js): then YouTube has to be asked. null as well for one that the
// operator blocked.
function videoWithTitle(videoId) {
    if (isBlocked(videoId)) return null;
    const video = db.getVideo(videoId);
    return video && video.title && video.checked && unixNow() - video.fetched_at <= MAX_METADATA_AGE_S ? video : null;
}

// A track with what the videos table has of it now, or null without that
// (videoWithTitle). How long the current one is, its player has said
// (UPDATE_DURATION): that stays.
function withStoredTitle(track, isCurrent) {
    const video = videoWithTitle(track.videoId);
    if (!video) return null;
    const { title, artist, thumbnail, category_id, language, fetched_at } = video;
    const duration = (isCurrent && track.duration) || video.duration;
    return { ...track, title, artist, thumbnail, duration, category_id, language, fetched_at };
}

// One question to the YouTube Data API: the body of its answer.
async function askYouTube(apiKey, method, params, signal) {
    const response = await fetch(`https://www.googleapis.com/youtube/v3/${method}?${new URLSearchParams({ ...params, key: apiKey })}`, {
        headers: { 'Referer': process.env.URL || 'https://cuevote.com' },
        signal,
    });
    return response.json();
}

// The answer to a lookup that YouTube refused. If the units of the day are
// spent, no room asks again until the reset.
function noteRefusedLookup(body) {
    if (isQuotaExceeded(body)) youtubeQuota.lookupsRanOut();
}

const videoLink = (videoId) => `https://www.youtube.com/watch?v=${videoId}`;
// Where the search cache keeps the version that was found for these words in
// the place of the video they mean. Nobody can type it: with a link in it,
// what somebody types is no search.
const versionTerm = (videoId, words) => `${videoLink(videoId)} ${words}`;

// Helper to check ownership
function isOwner(room, ws) {
    if (!ws.user) return false;
    // Ownership is the room's owner_id and nothing else.
    // For now, strict owner check
    return room.metadata.owner_id === ws.user.id;
}

// How long a request to YouTube waits for its answer. After that it fails as
// one that cannot reach YouTube. Node's fetch has no limit for the whole
// request: it waits five minutes for the headers and five for each pause in
// the body, so a request that hangs can take five minutes or longer (found
// 12.12.2026).
const YOUTUBE_TIMEOUT_MS = 10 * 1000;
// All of a suggestion's questions to YouTube together. The page waits a little
// longer for the answer (SuggestSongForm.jsx).
const SUGGESTION_TIMEOUT_MS = 2 * YOUTUBE_TIMEOUT_MS;

// Track fields that name a person: `voters` is a map keyed by account id (a
// Google subject, or a `guest:` id for someone who never signed in), and
// `suggestedBy` holds one. Neither has any use on the client — the display name
// travels separately as `suggestedByUsername`, and a viewer only needs to know
// its OWN vote, which is folded in as `myVote`.
//
// Broadcasting the raw map handed every room member a list of the Google account
// ids of everyone who had voted, next to their display names. JOIN_ROOM does not
// require a login, so that included clients that had never signed in. admin.js
// already strips exactly these two fields before the state leaves the process
// over localhost; the same is now true of the socket. `fetched_at` stays here
// as well: only the clean-up needs it.
const TRACK_COLLECTIONS = ['queue', 'history', 'pendingSuggestions', 'bannedVideos'];

// Someone the viewer blocked: their upcoming entries and pending suggestions
// are left out of what the viewer gets (queue[0] plays for everyone and stays,
// but not while a programme block plays: then it waits like the others), and
// the entries that stay carry no name. Nobody else is affected, and the
// blocked person cannot tell.
//
// In place of the id, a viewer learns what it may do with an entry: `mine`
// (it suggested it), `byPerson` (somebody else did, not the Auto-DJ, so the
// person can be reported, blocked or removed: only by the id, which goes from
// a guest's track after it has played), or `hiddenSuggester` (it blocked
// whoever did).
//
// A guest who signs in hands their songs over to the account (mergeIdentity).
// Whoever blocked the guest goes on not seeing these: the tag from before stays
// with each of them, on the server only (`wasGuestTag`).
const LEFT_OUT = Symbol('left out');

// Whether `viewer` blocks whoever suggested a track: by their id, or a guest by
// the tag, which is all that is left once the track has played (withoutGuest)
// or the guest has signed in.
function isBlockedBy({ suggestedBy, suggestedByGuestTag, wasGuestTag }, { id, blocks, blockedTags }) {
    if (suggestedBy && suggestedBy === id) return false;
    return !!(suggestedBy ? blocks?.has(suggestedBy) : blockedTags?.has(suggestedByGuestTag)) || !!blockedTags?.has(wasGuestTag);
}

function projectTrack(track, viewer, canLeaveOut = false) {
    if (!track || typeof track !== 'object') return track;
    const { voters, suggestedBy, fetched_at, wasGuestTag, versionOf, ...out } = track;
    // The page links to it: not to a video that the operator blocked.
    if (versionOf && !isBlocked(versionOf.videoId)) out.versionOf = { videoId: versionOf.videoId, code: versionOf.code };
    const myVote = viewer.id && voters ? voters[viewer.id] : undefined;
    if (myVote) out.myVote = myVote;
    if (suggestedBy === AUTO_DJ) return out;
    // After it has played, a guest's track has no id any more (withoutGuest):
    // the tag that everybody is shown stands for it.
    const [who, self] = suggestedBy ? [suggestedBy, viewer.id] : [track.suggestedByGuestTag, viewer.tag];
    if (!who) return out;
    if (who === self) {
        out.mine = true;
    } else if (isBlockedBy(track, viewer)) {
        if (canLeaveOut) return LEFT_OUT;
        delete out.suggestedByUsername;
        delete out.suggestedByIsGuest;
        delete out.suggestedByGuestTag;
        out.hiddenSuggester = true;
    } else if (suggestedBy) {
        out.byPerson = true;
    }
    return out;
}

// A track as the library keeps it once it has played: without the votes. The
// id of an account stays, because deleting the account finds its name by it
// (scrubDeletedUser). The id of a guest goes one song later (libraryAfter).
// The privacy notice says all three.
function forLibrary(track) {
    const { voters, ...rest } = track;
    return { ...rest, playedAt: Date.now() };
}

function withoutGuest(track) {
    if (!track || !track.suggestedByIsGuest) return track;
    const { suggestedBy, ...rest } = track;
    return rest;
}

// A copy of a state — or of a delta — with those fields removed and the viewer's
// own vote added. Only keys that are actually present get touched, so deltas
// pass through unchanged apart from the track collections they carry.
//
// `ownerId` is the owner's account id as well. A viewer only needs to know
// whether it is the owner, which travels as `isOwner`; the id itself goes to
// the owner alone, so that clients from before `isOwner` keep working for them.
//
// `viewer` is who looks (viewerOf), `roomOwnerId` the room's owner
// (metadata.owner_id): a delta carries no `ownerId`. What waits for approval
// and what is banned goes to the owner alone, who decides on it, and so does
// why the channel is not in the lobby. Everyone else gets the programme as
// guests see it. `headPlays`: the head of the queue is what plays now.
function projectState(state, viewer, roomOwnerId, headPlays = true) {
    if (!state || typeof state !== 'object') return state;
    const out = { ...state };
    if (!viewer.id || viewer.id !== roomOwnerId) {
        delete out.pendingSuggestions;
        delete out.bannedVideos;
        delete out.lobbyNotice;
    }
    if ('currentTrack' in out) out.currentTrack = projectTrack(out.currentTrack, viewer);
    for (const key of TRACK_COLLECTIONS) {
        if (!Array.isArray(out[key])) continue;
        const canLeaveOut = key === 'queue' || key === 'pendingSuggestions';
        out[key] = out[key]
            .map((t, i) => projectTrack(t, viewer, canLeaveOut && !(headPlays && key === 'queue' && i === 0)))
            .filter((t) => t !== LEFT_OUT);
    }
    if ('ownerId' in out) {
        out.isOwner = !!viewer.id && viewer.id === out.ownerId;
        if (!out.isOwner) delete out.ownerId;
    }
    if (out.programme && !(viewer.id && viewer.id === roomOwnerId)) {
        out.programme = programmes.guestProgramme(out.programme);
    }
    return out;
}

// Who is looking, as far as projection cares: their id, a guest's tag, and whom
// they block (by id, and guests by their tag as well: moderation.setSocketBlocks).
function viewerOf(ws) {
    return {
        id: (ws && ws.user && ws.user.id) || '',
        tag: (ws && ws.user && ws.user.guestTag) || '',
        blocks: ws && ws.blocks && ws.blocks.size ? ws.blocks : null,
        blockedTags: ws && ws.blockedTags && ws.blockedTags.size ? ws.blockedTags : null,
        key: `${(ws && ws.user && ws.user.id) || ''}|${(ws && ws.blockSig) || ''}`,
    };
}

// Who makes a suggestion: the socket's user and, for an account, when the
// account was made. Taken before YouTube or Apple is asked (speaksFor).
function suggester(ws) {
    const account = guest.hasAccount(ws) ? db.getUser(ws.user.id) : null;
    return { id: ws.user.id, since: account ? account.created_at : null };
}

// Whether `ws` still speaks for `who`, who suggested before YouTube or Apple
// was asked. Not once the socket has signed out or in as someone else, and
// not once the account is deleted: gdpr.js signs a deleted account out of its
// open sockets, but a socket that closed meanwhile keeps its user. So the
// account must still be there, and be the same one, not one made anew under
// the same Google id since.
function speaksFor(ws, who) {
    if (!ws.user || ws.user.id !== who.id) return false;
    if (!guest.hasAccount(ws)) return true;
    const account = db.getUser(who.id);
    return !!account && account.created_at === who.since;
}

// A suggestion stops because its socket no longer speaks for whoever made it.
// The socket, if still open, hears why, so that its form stops waiting; the
// answer names no one. It asks for the suggestion again, so that may come at
// once.
function endSuggestion(ws) {
    if (ws.readyState !== 1) return; // 1: OPEN
    ws.lastSuggestionTime = null;
    ws.send(JSON.stringify({ type: "error", code: "IDENTITY_CHANGED", message: "Your sign-in changed while this was looked up. Please suggest it again." }));
}

// Fisher-Yates shuffle for unbiased randomization
function shuffleArray(array) {
    for (let i = array.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [array[i], array[j]] = [array[j], array[i]];
    }
    return array;
}

class Room {
    constructor(id, name, apiKey, metadata = {}) {
        this.id = id;
        this.name = name;
        this.apiKey = apiKey;
        this.metadata = {
            description: metadata.description || "",
            color: metadata.color || "from-gray-700 to-black",
            owner_id: metadata.owner_id,
            is_public: metadata.is_public !== undefined ? metadata.is_public : 1,
            password: metadata.password || null,
            captions_enabled: metadata.captions_enabled !== undefined ? metadata.captions_enabled : 0,
            language_flag: metadata.language_flag || 'international',
            require_login: metadata.require_login !== undefined ? metadata.require_login : 0,
            // Fixed at creation: an Apple Music room never takes YouTube tracks.
            provider: metadata.provider === 'apple' ? 'apple' : 'youtube',
            // Country of the host's Apple account, reported by their player.
            apple_storefront: isStorefront(metadata.apple_storefront) ? metadata.apple_storefront : null
        };
        // What the room saved, read before it starts a timer. If the database
        // cannot be read, this throws and there is no room yet (wakeRoom): one
        // without its queue, its settings or its block would save itself over
        // them.
        const played = db.getRoomHistory(id);
        const saved = db.loadRoomState(id);
        const programmeRow = this.programmeAvailable() ? db.getRoomProgramme(id) : null;
        const takenOut = new Set(db.listRoomRemovals(id).map((r) => r.user_id));
        this.clients = new Set();
        // State changes not yet broadcast (BROADCAST_WINDOW_MS): the keys that
        // changed, or the whole state. The timer sends them at the window's end.
        this.pendingBroadcast = null;
        this.pendingTold = new Set(); // The sockets that were told all of it ahead (sendPendingTo)
        this.heldChanges = null; // The keys that changed so far, for one message (asOneBroadcast)
        this.broadcastTimer = null;
        this.broadcastWaitsForLists = false; // The timer runs for the longer window of the lists
        this.lastBroadcastAt = 0;
        this.missed = new Map(); // socket -> the changes it was not told, with too much still unread
        this.knownVideos = new Set(); // Stores videoIds of approved videos
        this.notKept = new Map(); // Who the owner blocks -> the videos they suggested that are not kept
        this.ipBlockedVideos = new Map(); // videoId -> { failCount, lastFailedAt } for IP-blocked cooldown
        // Tracks in a row that could not play here, and the move on from the
        // current one while it waits its turn (moveOnFromFailedTrack).
        this.failedTrackStreak = 0;
        this.failedTrackMove = null; // { trackId, requeue, notice, onDrop, from, timer }
        // The songs the Auto-DJ was told to leave alone since music last
        // played, and whether the run of failures grew long enough to blame
        // the host (endFailedRun).
        this.failedRun = { marks: new Set(), long: false };
        // The owner devices the room can hear (not muted) that report the
        // current entry as playing (UPDATE_DURATION), how often the room heard
        // it play, and how often each device reported it playing.
        this.playingOn = { trackId: null, sockets: new Set(), reports: 0, by: new Map() };
        this.videoStatusCache = new Map(); // videoId -> { reason, checkedAt } to avoid redundant API calls
        // Counts the changes of the current track: a track a programme block
        // interrupted comes back with its id, but in a turn of its own.
        this.currentTrackTurn = 0;
        this.videoStatusChecksInFlight = new Set(); // turns mid-API-check; dedupes concurrent PLAYBACK_ERRORs
        // Set by destroy(): an answer that comes back later acts no more.
        this.destroyed = false;
        this.isRehydrating = false;        // Guards the on-join metadata re-fetch from concurrent duplicate runs
        this.askAgainAt = new Map();       // videoId -> when a join may ask YouTube about it again
        this.refilledFor = null;           // The one of these times for which the Auto-DJ has looked in the library (tickWaiting)
        this.unchecked = new Set();        // Saved videos nobody looked up under the rules yet (video-rules.js)
        // Apple rooms: the owner socket that plays the room { ws, state, lastSeen },
        // and since when no player has been able to play while the room plays.
        this.applePlayer = null;
        this.hostMissingSince = null;
        // The room's programme (programme.js), loaded below. What YouTube said
        // about its videos stays here, never on disk: videoId -> readCheck()
        // plus checkedAt. `programmeChecked` turns true once YouTube (or the
        // cache standing in for it) has answered for the programme as saved.
        this.programme = null;
        this.programmeChecks = new Map();
        this.programmeChecked = false;
        // The ids of the saves the room took, oldest first, also before it
        // was last unloaded (takenSaves).
        this.programmeSaves = takenSaves.get(id) || new Set();
        // When the room last asked YouTube about the programme, and when it
        // last began to renew old answers shortly before the start: a save
        // that asks YouTube nothing must not hold back that renewal.
        this.programmeAskedAt = 0;
        this.programmeRenewedAt = 0;
        this.programmeChecking = false;
        // When the host last gave the block its start: a question sent before
        // counts for no answer at that start (refreshProgrammeChecks).
        this.programmeStartSetAt = 0;
        // The calls left to the check, as counted at programmeCallsAt, and how
        // many a check needs that waits for its turn (0: none waits).
        this.programmeCalls = PROGRAMME_CHECK_CALLS;
        this.programmeCallsAt = 0;
        this.programmeHeld = 0;
        // Whether the database does not hold the programme as the room runs
        // it, and when the room last wrote (persistProgramme).
        this.programmeUnsaved = false;
        this.programmeWrittenAt = 0;
        // Set once the database dropped the room's rows: its owner deleted
        // it (handleDeleteRoom) or their account (gdpr.js). Not `deleted`,
        // which the admin's deletion sets before the row goes (admin.js).
        this.rowsGone = false;
        // The ids of the saves the room took while the database did not hold
        // its programme. They join programmeSaves once it does: a new
        // instance after an unload must take them again.
        this.pendingSaves = new Set();
        // The host paused the room during a block that left nothing waiting:
        // the track that comes next, from the Auto-DJ or a guest, waits for
        // Play as well.
        this.nextTrackWaits = false;

        this.state = {
            roomId: id, // Send ID to client for validation
            // This instance of the room. A tab that comes back after an unload
            // or a restart of the server meets another one, which took none of
            // the programme changes the last one did not write: it takes them
            // when they come again (useProgrammeSaves).
            instance: crypto.randomUUID(),
            queue: [],
            history: [],
            currentTrack: null,
            isPlaying: false,
            progress: 0,
            activeChannel: name,
            ownerId: metadata.owner_id,
            provider: this.metadata.provider,
            // Guests' previews look items up in the same country as the host.
            appleStorefront: this.metadata.provider === 'apple' ? this.metadata.apple_storefront : null,
            // Apple rooms: the room plays, but no host player can (followApplePlayer).
            waitingForHost: false,
            // Apple rooms: how often an owner has moved the position by hand
            // (SEEK_TO). The player jumps there when this goes up; any other
            // change of the position is the room following the player.
            ...(this.metadata.provider === 'apple' ? { seeks: 0 } : {}),
            suggestionsEnabled: true,
            musicOnly: false, // Default false
            maxDuration: 600, // Default 10 minutes
            allowPrelisten: true,
            ownerBypass: true, // Bypass suggestions disabled
            ownerQueueBypass: false, // Bypass queue voting (Priority)
            votesEnabled: true, // Allow voting
            smartQueue: true, // Auto-replace bad videos if full
            ownerPopups: true, // Show popups for new requests
            playlistViewMode: false, // Venue Mode: Only show playlist view for guests
            maxQueueSize: 50, // Default 50
            suggestionMode: 'auto', // 'auto' or 'manual'
            pendingSuggestions: [],
            duplicateCooldown: 10, // Default 10 songs
            autoApproveKnown: true, // Default true
            autoRefill: metadata.auto_refill !== undefined ? !!metadata.auto_refill : true,
            captionsEnabled: !!(metadata.captions_enabled), // Initialize from metadata
            // Off by default: a guest who scanned the QR code can vote and
            // suggest straight away. Owners who want every participant tied to
            // an account can turn it on per room.
            requireLogin: !!(metadata.require_login),
            // A page whose owner signs out in the channel has to join again
            // (index.js, LOGOUT).
            hasPassword: !!this.metadata.password,
            bannedVideos: [], // List of banned videos { videoId, title, artist, ... }
            lobbyNotice: this.lobbyNotice(),
            // Whether the owner may plan a programme here, and the programme as
            // viewers see it (projectProgramme), or null.
            programmeAvailable: this.programmeAvailable(),
            programme: null,
        };

        // Start the Room Timer
        this.interval = setInterval(() => this.tick(), 1000);

        this.stateSaveCounter = 0;
        this.stateSaveInterval = setInterval(() => this.saveState(), 30000);

        // Periodic cleanup of in-memory caches (every 10 minutes)
        this.cacheCleanupInterval = setInterval(() => {
            const now = Date.now();
            // Evict expired ipBlockedVideos entries (30 min cooldown)
            for (const [id, entry] of this.ipBlockedVideos) {
                if (now - entry.lastFailedAt > 1800000) this.ipBlockedVideos.delete(id);
            }
            // Evict expired videoStatusCache entries (5 min TTL)
            for (const [id, entry] of this.videoStatusCache) {
                if (now - entry.checkedAt > 300000) this.videoStatusCache.delete(id);
            }
            // Cap knownVideos to prevent unbounded growth
            if (this.knownVideos.size > 5000) {
                const excess = this.knownVideos.size - 5000;
                const iter = this.knownVideos.values();
                for (let i = 0; i < excess; i++) {
                    this.knownVideos.delete(iter.next().value);
                }
            }
            // End the suggestions nobody decided on in time (review-list.js)
            if (!this.state.pendingSuggestions.every(stillWaits)) {
                this.updateState({ pendingSuggestions: this.state.pendingSuggestions.filter(stillWaits) });
            }
            // An error in a timer ends the server (index.js).
            try {
                this.renewOldTitles();
                this.renewOldProgrammeData();
            } catch (err) {
                logger.error({ err }, `[Room ${this.id}] Renewing what is too old failed`);
            }
        }, 10 * 60 * 1000);

        const mayPlay = (track) => !isBlocked(track.videoId);
        this.state.history = played.filter(mayPlay).slice(-200);

        // Restore what the room saved (crash recovery / dormant resume)
        try {
            if (saved) {
                Object.assign(this.state, keptSettings(saved));
                if (Array.isArray(saved.pendingSuggestions)) this.state.pendingSuggestions = saved.pendingSuggestions.filter(stillWaits);
                if (Array.isArray(saved.bannedVideos)) this.state.bannedVideos = saved.bannedVideos.map(withoutBlockedTitle);
                if (Array.isArray(saved.knownVideos)) this.knownVideos = new Set(saved.knownVideos);
                if (saved.queue && saved.queue.length > 0) this.state.queue = saved.queue;
                if (saved.currentTrack) this.state.currentTrack = saved.currentTrack;
                if (saved.progress) this.state.progress = saved.progress;
                if (saved.isPlaying) this.state.isPlaying = saved.isPlaying;
                // Whoever was banned, or taken out of this channel by its
                // owner, leaves what is still to come, also when the state was
                // saved before that and the server stopped without another
                // save. (A ban cleans the states of sleeping rooms as well.)
                const cleaned = withoutParticipants(this.state.queue, this.state.pendingSuggestions, (id) => takenOut.has(id) || moderation.isBanned(id), this.isProgrammePlaying());
                if (cleaned) {
                    this.state.queue = cleaned.queue;
                    this.state.pendingSuggestions = cleaned.pendingSuggestions;
                    logger.info(`[Room ${this.id}] Left out ${cleaned.removed} saved entr${cleaned.removed === 1 ? 'y' : 'ies'} of banned or removed people.`);
                }
                // The same for what the operator has blocked since. An entry of
                // the programme gives way to the next one below.
                this.state.queue = this.state.queue.filter(mayPlay);
                this.state.pendingSuggestions = this.state.pendingSuggestions.filter(mayPlay);
                if (this.state.currentTrack && !mayPlay(this.state.currentTrack) && !this.isProgrammePlaying()) {
                    this.state.currentTrack = this.state.queue[0] || null;
                    this.state.progress = 0;
                    if (!this.state.currentTrack) this.state.isPlaying = false;
                }
                if (saved.nextTrackWaits) this.nextTrackWaits = true;
                // Recalculate startedAt from saved progress so tick() doesn't
                // see a stale timestamp and immediately advance past the track,
                // also at progress 0.
                if (this.state.currentTrack) {
                    this.state.currentTrack = {
                        ...this.state.currentTrack,
                        startedAt: Date.now() - (this.state.progress * 1000)
                    };
                }
                logger.info(`[Room ${this.id}] Restored saved state (queue: ${this.state.queue.length}, playing: ${this.state.isPlaying}, progress: ${this.state.progress})`);
            }
            // What was saved before CueVote looked at the rules for videos, or
            // never came with an answer from YouTube: the next join asks.
            if (this.metadata.provider !== 'apple') {
                const { currentTrack, queue, pendingSuggestions, history } = this.state;
                const ids = [currentTrack, ...queue, ...pendingSuggestions, ...history].filter((t) => t && t.videoId).map((t) => t.videoId);
                this.unchecked = new Set(db.uncheckedVideos([...new Set(ids)]));
            }
        } catch (error) {
            logger.error(`[Room ${this.id}] Failed to restore saved state:`, error);
        }

        // Clear stale lobby preview for long-dormant rooms (YouTube metadata
        // in the preview may be too old to keep). Playback state is preserved
        // so the room resumes exactly where it left off.
        if (metadata.last_active_at) {
            const dormantSeconds = Math.floor(Date.now() / 1000) - metadata.last_active_at;
            if (dormantSeconds > MAX_METADATA_AGE_S) {
                logger.info(`[Room ${this.id}] Dormant for ${Math.floor(dormantSeconds / 86400)} days. Clearing stale lobby preview.`);
                try { db.updateLobbyPreview(this.id, null); } catch (e) { /* ignore */ }
            }
        }

        this.loadProgramme(programmeRow);
        if (this.state.currentTrack && !mayPlay(this.state.currentTrack)) this.tickProgramme();
    }

    // What the database keeps of the playback. Viewers get no word of a pause
    // that waits for the next track (nextTrackWaits), so it is not in `state`.
    savedState() {
        return { ...this.state, nextTrackWaits: this.nextTrackWaits };
    }

    // A programme is for private YouTube rooms only. Apple Music forbids
    // playing a given song at a given time without the labels' consent, and a
    // public channel with a fixed programme may count as broadcasting.
    programmeAvailable() {
        return this.metadata.provider === 'youtube' && Number(this.metadata.is_public) === 0;
    }

    hasViewers() {
        return this.clients.size > 0;
    }

    /**
     * Whether this socket may vote or suggest, and why not when it may not.
     *
     * A socket always carries an identity by this point — a signed-in user or a
     * room-scoped guest — because a stable id is what keeps one participant from
     * voting the same track up repeatedly. `requireLogin` is the owner's choice
     * to narrow that to real accounts.
     */
    canParticipate(ws) {
        // Two different refusals, and they must not be conflated: one says the
        // owner requires accounts, the other says this socket has no identity
        // yet. Reporting the first for the second tells people to sign in to a
        // room that never asked them to.
        if (!ws.user) return { ok: false, code: "NO_IDENTITY", message: "Your session is not ready yet. Please reload the page." };
        if (this.state.requireLogin && ws.user.isGuest) {
            return { ok: false, code: "LOGIN_REQUIRED", message: "This channel requires a signed-in account." };
        }
        if (moderation.isBanned(ws.user.id)) return moderation.bannedRefusal();
        return { ok: true };
    }

    // Whether the lobby shows only the room, not what it is playing. Apple Music
    // artwork and titles may only appear next to playback. And a room with a
    // password shows what it plays to those it lets in, and to nobody else.
    static hidesTrackInLobby({ provider, password }) {
        return provider === 'apple' || !!password;
    }

    // The playing track, if the lobby may show it. A programme's videos are for
    // the people in its private channel, and may be unlisted ones.
    lobbyTrack() {
        const track = this.state.currentTrack;
        return track && !track.programmeId && !Room.hidesTrackInLobby(this.metadata) ? track : null;
    }

    getSummary() {
        const track = this.lobbyTrack();
        return {
            id: this.id,
            name: this.name,
            description: this.metadata.description,
            color: this.metadata.color,
            listeners: this.clients.size,
            currentTrack: track ? {
                thumbnail: track.thumbnail,
                title: track.title,
                artist: track.artist,
            } : null,
            isActive: true,
            language_flag: this.metadata.language_flag,
            provider: this.metadata.provider
        };
    }

    addClient(ws) {
        if (this.deleted) {
            ws.send(JSON.stringify({ type: "error", message: "This channel has been deleted." }));
            ws.close();
            return;
        }
        logger.info(`[SERVER TRACE] Room ${this.id}: Adding client. Total clients: ${this.clients.size + 1}`);
        this.clients.add(ws);

        // Safety: if a room has no owner_id, do not silently assign ownership
        if (!this.metadata.owner_id && ws.user) {
            logger.warn(`[Room ${this.id}] Missing owner_id in metadata; treating as ownerless for this session.`);
            this.state.ownerId = null;
        }

        // An Apple room needs a country before it can look anything up. Until
        // the host's player reports the one of their Apple account, take the
        // country the owner connects from (Cloudflare's CF-IPCountry): a room
        // made on a phone, where no player runs, refused every suggestion.
        if (this.metadata.provider === 'apple' && !this.metadata.apple_storefront
            && isOwner(this, ws) && isStorefront(ws.country)) {
            this.setAppleStorefront(ws.country, { guessed: true });
        }

        this.sendStateTo(ws);

        // TV station: refill queue with API-validated content when a viewer joins an idle station
        if (this.state.autoRefill && !this.state.isRefilling
            && this.state.queue.length === 0 && this.state.history.length > 0) {
            this.populateQueueFromHistory();
        }

        // Heal the tracks and bans whose cached title/artist were cleared by the
        // TOS cleanup, so this viewer sees real metadata instead of loading
        // skeletons. No-op (no API call) when nothing is missing.
        this.rehydrateVisibleMetadata().catch(err =>
            logger.error(`[Rehydrate] Room ${this.id} failed:`, err));
    }

    // Re-fetch metadata for the currently-playing track and for whatever is in
    // the queue, the review list, the library or among the bans and had its
    // cached title nulled by the daily cleanup. Keyed on "title is missing",
    // not age, so it reliably fills gaps and skips work otherwise. Also asks
    // about what nobody looked up under the rules for videos yet (unchecked).
    // Cheap: one batched YouTube call per 47 ids the videos table cannot tell,
    // and only the first viewer after a dormant gap pays for it — once healed,
    // later joins find nothing missing and return immediately. A current track
    // that waits for the answer (waitsForCheck) begins with it.
    async rehydrateVisibleMetadata() {
        // What else there is to ask waits with the current track, until
        // tickWaiting asks again.
        if (this.isRehydrating || this.waitsWithoutAnswer()) return;

        const ids = [];
        const seen = new Set();
        const collect = (track) => {
            // A programme entry gets its title from the programme's check, and
            // its duration is its end point, not the video's length. What the
            // operator blocked gets none.
            if (track && (track.programmeId || isBlocked(track.videoId))) return;
            if (track && track.videoId && (!track.title || this.unchecked.has(track.videoId)) && !seen.has(track.videoId)
                && Date.now() >= (this.askAgainAt.get(track.videoId) || 0)) {
                seen.add(track.videoId);
                ids.push(track.videoId);
            }
        };
        collect(this.state.currentTrack);
        for (const track of this.state.queue) collect(track);
        for (const track of this.state.pendingSuggestions) collect(track);
        for (const track of this.state.history) if (Date.now() - track.playedAt < LIBRARY_SHOWS_MS) collect(track);
        for (const ban of this.state.bannedVideos) collect(ban);
        if (ids.length === 0) return;
        // What waits to play is not to wait for all of them: the first question
        // is about it and what comes next, and the rest follows once that one
        // is answered (see the end).
        const later = this.waitsForCheck() ? ids.splice(ASKED_AT_ONCE) : [];
        for (const id of later) seen.delete(id);

        this.isRehydrating = true;
        try {
            // A title that the videos table has needs no question to YouTube.
            const fresh = new Map();
            for (const id of ids) {
                const video = videoWithTitle(id);
                if (!video) continue;
                const { title, artist, thumbnail, duration, fetched_at } = video;
                fresh.set(id, { title, artist, thumbnail, duration, fetched_at });
            }
            const unknown = ids.filter((id) => !fresh.has(id));
            const neverAsked = new Set(unknown.filter((id) => this.unchecked.has(id)));
            const refused = new Set();
            // checkVideoAvailability returns Map<id, {title,artist,thumbnail,duration,fetched_at}|null>
            // and re-caches each hit via db.upsertVideo (refreshing fetched_at), so the
            // DB heals too. A null value means "couldn't verify" (no API key / quota /
            // error) — leave the track as a skeleton rather than guess.
            logger.info(`[Rehydrate] Room ${this.id}: ${ids.length} visible track(s) missing metadata — fetching ${unknown.length} from YouTube.`);
            for (const [id, meta] of await this.checkVideoAvailability(unknown, refused)) fresh.set(id, meta);
            if (this.destroyed) return;
            for (const id of unknown) {
                if (!fresh.get(id)) this.askAgainAt.set(id, Date.now() + (fresh.has(id) ? UNANSWERED_ASK_AGAIN_MS : GONE_ASK_AGAIN_MS));
            }
            const resolved = ids.filter(id => fresh.get(id)).length;

            const apply = (track) => {
                if (!track || !track.videoId || track.title || track.programmeId || isBlocked(track.videoId)) return track;
                const meta = fresh.get(track.videoId);
                return meta ? { ...track, ...meta } : track;
            };
            // Apple may answer with another id. The library and the bans keep
            // theirs: room_history knows the song by it, and the ban is on it.
            const applyUnderItsId = (track) => {
                const filled = apply(track);
                return filled === track ? track : { ...filled, videoId: track.videoId };
            };

            // Drop upcoming-queue tracks the API CONFIRMED are gone — a successful
            // call omits deleted/private/non-embeddable ids entirely, so an id that's
            // still title-less AND absent from `fresh` is a dead skeleton that can
            // never fill. The same for a track nobody asked about before: absent, it
            // is gone or may not play here. We deliberately keep:
            //   • present-but-null ids — "couldn't verify" (no key / quota / fetch
            //     error); checkVideoAvailability returns those present, so they stay
            //     as skeletons for a later retry. With no API key EVERY id comes back
            //     present-with-null, so nothing is dropped (no accidental queue wipe).
            //   • index 0 — it mirrors the now-playing currentTrack, and tick()/skip
            //     logic assumes queue[0] is current; removing it would desync playback.
            //     The playing copy is left in place too (PLAYBACK_ERROR handles that),
            //     unless it may not play here or has waited for this answer: see the
            //     end. While a programme block plays, it is only the track the block
            //     interrupted, and it goes.
            const isConfirmedGone = (track) =>
                !!track && (!track.title || neverAsked.has(track.videoId)) && seen.has(track.videoId) && !fresh.has(track.videoId);

            const headPlays = !this.isProgrammePlaying();
            const newQueue = this.state.queue
                .filter((track, i) => (i === 0 && headPlays) || !isConfirmedGone(track))
                .map(apply);
            const newCurrent = apply(this.state.currentTrack);

            const removed = this.state.queue.length - newQueue.length;
            const changed = newCurrent !== this.state.currentTrack
                || removed > 0
                || newQueue.some((track, i) => track !== this.state.queue[i]);
            if (changed) {
                this.updateState({ currentTrack: newCurrent, queue: newQueue });
            }
            if (removed > 0) {
                logger.info(`[Rehydrate] Room ${this.id}: dropped ${removed} confirmed-unavailable track(s) from the queue.`);
            }

            // The review list and the library lose what is gone as well. A ban
            // stays, also on a video that is gone.
            this.forgetInHistoryDb(ids.filter((id) => !fresh.has(id)));
            const replace = (list, after) => {
                const before = this.state[list];
                if (after.length < before.length || after.some((track, i) => track !== before[i])) this.updateState({ [list]: after });
            };
            replace('pendingSuggestions', this.state.pendingSuggestions.filter((track) => !isConfirmedGone(track)).map(apply));
            replace('history', this.state.history.filter((track) => !isConfirmedGone(track)).map(applyUnderItsId));
            replace('bannedVideos', this.state.bannedVideos.map(applyUnderItsId));

            this.noteChecked(ids.filter((id) => fresh.get(id)));
            // A video that may not play here gives no error in the player.
            const playing = this.state.currentTrack;
            if (playing && !playing.programmeId
                && (refused.has(playing.videoId) || (this.waitsForCheck() && isConfirmedGone(playing)))) this.dropCurrentTrack();

            if (resolved < ids.length) {
                logger.warn(`[Rehydrate] Room ${this.id}: filled ${resolved}/${ids.length} — ${ids.length - resolved} unresolved (YOUTUBE_API_KEY missing/quota, or videos unavailable).`);
            } else {
                logger.info(`[Rehydrate] Room ${this.id}: filled ${resolved}/${ids.length} stale track(s).`);
            }
        } finally {
            this.isRehydrating = false;
        }
        if (later.length > 0) await this.rehydrateVisibleMetadata();
    }

    // ---- A current track that nobody has looked at yet (video-rules.js) ----

    // Whether the current track waits for YouTube to say that it may play here.
    // Until then it plays for nobody. In an Apple Music room there is none
    // (unchecked), an entry of the programme has its own check, and without a
    // key there is nobody to ask.
    waitsForCheck() {
        const { currentTrack } = this.state;
        return !!this.apiKey && !!currentTrack && !currentTrack.programmeId && this.unchecked.has(currentTrack.videoId);
    }

    // Whether it waits although YouTube was asked about it a moment ago: there
    // was no answer. In a minute it is asked again (UNANSWERED_ASK_AGAIN_MS).
    waitsWithoutAnswer() {
        return this.waitsForCheck() && Date.now() < (this.askAgainAt.get(this.state.currentTrack.videoId) || 0);
    }

    // The state as everybody is told of it: while the current track waits,
    // there is none. It is still the first one in the queue.
    shownState() {
        return this.waitsForCheck() ? { ...this.state, currentTrack: null, isPlaying: false, progress: 0 } : this.state;
    }

    // Another track comes up. Whether it has to wait, the videos table says,
    // however the track got here: while nobody is here the Auto-DJ takes songs
    // unasked, and another channel may have heard since that a video may not
    // play.
    noteWhetherChecked(track) {
        if (!track || track.programmeId || this.metadata.provider === 'apple') return;
        if (this.uncheckedAmong([track]).has(track.videoId)) this.unchecked.add(track.videoId);
        else this.unchecked.delete(track.videoId);
    }

    // The ids of these tracks that YouTube has to be asked about, as the videos
    // table says now. If that cannot be read: as far as the room knows.
    uncheckedAmong(tracks) {
        const ids = tracks.map((track) => track.videoId);
        try {
            return new Set(db.uncheckedVideos(ids));
        } catch (err) {
            logger.error({ err }, `[Room ${this.id}] Could not read which videos were checked`);
            return new Set(ids.filter((id) => this.unchecked.has(id)));
        }
    }

    // These videos may play here. A current track that has waited to hear that
    // begins where it stands, or stands there if the room is paused.
    noteChecked(videoIds) {
        const waited = this.waitsForCheck();
        for (const id of videoIds) this.unchecked.delete(id);
        if (!waited || this.waitsForCheck()) return;
        this.setTrackPosition(this.state.progress || 0);
        const { currentTrack, isPlaying, progress } = this.state;
        this.broadcastDelta({ currentTrack, isPlaying, progress });
    }

    // Once a second while the current track waits (tick). Its clock stands
    // still until the videos table knows it, whoever asked YouTube. When that
    // gave no answer, the next one the table knows goes first, and this one
    // after it. With none the Auto-DJ adds one from the library. Without that
    // the room waits, and asks again in a minute.
    tickWaiting() {
        this.setTrackPosition(this.state.progress || 0);
        const { startedAt, ...waiting } = this.state.currentTrack;
        const upcoming = this.state.queue.slice(1);
        const unchecked = this.uncheckedAmong([waiting, ...upcoming]);
        if (!unchecked.has(waiting.videoId)) {
            this.noteChecked([waiting.videoId]);
            return;
        }
        if (!this.hasViewers()) return;
        if (!this.waitsWithoutAnswer()) {
            this.rehydrateVisibleMetadata().catch((err) => logger.error({ err }, `[Room ${this.id}] Asking about the current track failed`));
            return;
        }
        const next = upcoming.find((track) => !unchecked.has(track.videoId));
        if (!next) {
            // It looks once. If the library has none either, it looks again
            // after the next question.
            const { autoRefill, history, isRefilling } = this.state;
            const question = this.askAgainAt.get(waiting.videoId);
            if (!autoRefill || history.length === 0 || isRefilling || this.refilledFor === question) return;
            this.refilledFor = question;
            this.populateQueueFromHistory({ checkedOnly: true });
            return;
        }
        this.refilledFor = null;
        logger.info(`[Room ${this.id}] No answer about ${waiting.videoId}. ${next.videoId} goes first.`);
        const currentTrack = { ...next, startedAt: Date.now() };
        this.updateState({ currentTrack, queue: [currentTrack, waiting, ...upcoming.filter((track) => track !== next)], progress: 0 });
    }

    // A socket leaves this channel, whatever comes next: a join that fails, a
    // new connection of the same page. Its messages no longer reach the room,
    // which could not take it out any more if its owner removes the person.
    removeClient(ws) {
        this.clients.delete(ws);
        if (ws.roomId === this.id) ws.roomId = null;
        this.missed.delete(ws);
        this.playingOn.sockets.delete(ws);
        this.playingOn.by.delete(ws);
        // Nobody left to tell; whoever joins gets the whole state (addClient).
        if (this.clients.size === 0) this.cancelBroadcast();
        // The player left: another owner device on standby takes over.
        if (this.applePlayer && this.applePlayer.ws === ws) {
            this.applePlayer = null;
            const standby = [...this.clients].reverse().find(client => client.applePlayerState && isOwner(this, client));
            if (standby) this.grantApplePlayer(standby);
            this.followApplePlayer();
        }
    }

    // ---- Apple Music: the one player of the room ---------------------------

    isApplePlayerReady() {
        const player = this.applePlayer;
        return !!player && this.clients.has(player.ws)
            && Date.now() - player.lastSeen < APPLE_PLAYER_STALE_MS
            && (player.state === 'playing' || player.state === 'ready');
    }

    // Errors, durations and the storefront count only from the room's player.
    // With no player known (a client from before players reported), from any
    // owner socket.
    isApplePlayerSocket(ws) {
        return !this.applePlayer || this.applePlayer.ws === ws;
    }

    sendApplePlayerLease(ws) {
        if (ws.readyState !== 1) return;
        const active = !!this.applePlayer && this.applePlayer.ws === ws;
        ws.send(JSON.stringify({ type: "APPLE_PLAYER_LEASE", payload: { active } }));
    }

    // This owner socket plays the room from now on; every other owner device
    // stops and offers to take over. Apple streams one account on one device
    // at a time: two players cut each other off (14.11.2026).
    grantApplePlayer(ws) {
        this.applePlayer = { ws, state: ws.applePlayerState || 'blocked', lastSeen: Date.now() };
        logger.info(`[Room ${this.id}] Apple player: ${ws.id}`);
        for (const client of this.clients) {
            if (client.applePlayerState) this.sendApplePlayerLease(client);
        }
    }

    handleApplePlayerStatus(ws, report) {
        const { state } = report;
        ws.applePlayerState = state;
        const player = this.applePlayer;
        const playerGone = !player || !this.clients.has(player.ws) || Date.now() - player.lastSeen >= APPLE_PLAYER_STALE_MS;
        if (playerGone && (!player || player.ws !== ws)) this.grantApplePlayer(ws);
        if (this.applePlayer.ws === ws) {
            this.applePlayer.state = state;
            this.applePlayer.lastSeen = Date.now();
        }
        // Every report gets the answer: a lost one is put right by the next.
        this.sendApplePlayerLease(ws);
        this.followApplePlayer();
        if (this.applePlayer.ws === ws && state === 'playing') this.followApplePosition(report);
        // The host is back to an empty room: the Auto-DJ, which waited for
        // them, may fill it now.
        if (this.isApplePlayerReady() && !this.state.currentTrack && this.state.queue.length === 0
            && this.state.autoRefill && this.state.history.length > 0 && !this.state.isRefilling) {
            this.populateQueueFromHistory();
        }
    }

    // A playing Apple room keeps its clock going only while its player can
    // play. The server cannot hear whether anything plays: with the host's
    // tab closed, the laptop asleep or only a phone (which never plays), the
    // room went on silently through every request and into the Auto-DJ
    // (13./14.11.2026). After a short grace it now holds its position until
    // the player is back.
    followApplePlayer() {
        if (this.metadata.provider !== 'apple') return;
        if (!this.state.currentTrack || !this.state.isPlaying) {
            this.hostMissingSince = null;
            if (this.state.waitingForHost) this.updateState({ waitingForHost: false });
            return;
        }
        if (this.isApplePlayerReady()) {
            this.hostMissingSince = null;
            if (this.state.waitingForHost) {
                this.setTrackPosition(this.state.progress || 0);
                // With the position, as on play (updateState): the clock starts again.
                this.updateState({ waitingForHost: false, progress: this.state.progress || 0 });
                logger.info(`[Room ${this.id}] The Apple player is back: playing on.`);
            }
            return;
        }
        if (!this.hostMissingSince) this.hostMissingSince = Date.now();
        if (!this.state.waitingForHost && Date.now() - this.hostMissingSince >= APPLE_HOST_GRACE_MS) {
            this.updateState({ waitingForHost: true, progress: this.currentPosition() });
            logger.info(`[Room ${this.id}] No Apple player can play: waiting for the host.`);
        }
        if (this.state.waitingForHost) this.setTrackPosition(this.state.progress || 0);
    }

    // The clock of an Apple room goes by its player. A track starts a moment
    // after the room says so (it loads first), a player buffers, and after a
    // pause it goes on from where it stopped, not from where the room thought
    // it had. Left to itself, the room's clock ran ahead of what was heard:
    // the bars on the owner's other devices showed another position than the
    // phone that played, the end of every track was cut by its loading time,
    // and the player was pulled along with seeks one could hear (18.11.2026).
    //
    // Only while the room plays this very entry, and only from a player that
    // has followed every seek of the room: a report from before a seek would
    // take the seek back.
    followApplePosition({ position, trackId, seeks }) {
        const track = this.state.currentTrack;
        if (!track || !this.state.isPlaying || this.state.waitingForHost) return;
        if (typeof position !== 'number' || !trackId || trackId !== track.id) return;
        if ((seeks || 0) !== (this.state.seeks || 0)) return;
        const duration = track.duration || 0;
        const at = duration > 0 ? Math.min(position, duration) : position;
        if (Math.abs(at - this.exactPosition()) < APPLE_POSITION_SLACK_S) return;
        this.setTrackPosition(at);
        this.state.progress = Math.floor(at);
        this._lastProgressBroadcast = Date.now();
        this.broadcastProgress(Math.round(at * 10) / 10);
    }

    // Send one socket the state as that viewer may see it. Used when it joins,
    // and when ws.user changes mid-session (login / resume) — the copy the
    // client already holds was projected for whoever it was at the time. Not
    // once it has left: on a slow line it would hear of this room in the next.
    sendStateTo(ws) {
        if (this.clients.has(ws)) this.sendChanges([ws], { whole: true });
    }

    // The message for changes, with the values the state holds now. None for a
    // viewer who may see nothing of them: an empty one would tell that
    // something waits for approval.
    changesMessage({ whole, keys }, viewer) {
        const state = this.shownState();
        const payload = {};
        if (!whole) for (const key of keys) payload[key] = state[key];
        // When a programme block starts or ends, the queue stays as it is, but
        // whoever blocks people may see another one (projectTrack).
        if ('currentTrack' in payload && (viewer.blocks || viewer.blockedTags)) payload.queue = this.state.queue;
        const headPlays = !this.isProgrammePlaying() && !this.waitsForCheck();
        const seen = projectState(whole ? state : payload, viewer, this.metadata.owner_id, headPlays);
        if (Object.keys(seen).length === 0) return null;
        return JSON.stringify({ type: whole ? "state" : "state_delta", payload: seen });
    }

    // Sends sockets what changed, with the values the state holds now. Those
    // with too much unread are told later: with the next change after they
    // have read everything, or on the next tick (catchUp).
    //
    // Serialize once per distinct viewer, not once per socket: sockets without
    // an identity share one projection, and so do a user's several tabs, as
    // long as they block the same people.
    sendChanges(clients, changes) {
        if (this.destroyed) return; // see destroy()
        const byViewer = new Map();
        for (const client of clients) {
            if (client.readyState !== 1) continue;
            const owed = this.missed.get(client);
            if (client.bufferedAmount > (owed ? 0 : HOLD_BACK_BYTES)) {
                this.missed.set(client, addChanges(owed, changes.whole ? null : changes.keys));
                continue;
            }
            if (owed) {
                client.unreadAnswers = 0; // It has read everything (unread.js).
                this.missed.delete(client);
                this.sendChanges([client], addChanges(owed, changes.whole ? null : changes.keys));
                continue;
            }
            const viewer = viewerOf(client);
            let news = byViewer.get(viewer.key);
            if (news === undefined) {
                const message = this.changesMessage(changes, viewer);
                news = message && { message, bytes: Buffer.byteLength(message) };
                byViewer.set(viewer.key, news);
            }
            if (!news) continue;
            client.largestNews = Math.max(client.largestNews || 0, news.bytes); // unread.js
            client.send(news.message);
        }
    }

    // Tells the sockets that have read everything by now what they missed, in
    // one message. What still waits for the others goes with it: a new list
    // without the track that plays would not fit together.
    catchUp() {
        if (this.deleted || this.missed.size === 0) return;
        this.sendChanges([...this.missed.keys()], this.pendingBroadcast || { whole: false, keys: [] });
    }

    // Where the track is now. A socket with much unread would read it late and
    // take it for now, and one that has not heard of the track yet would take
    // it for the one before. Both wait for the next one.
    broadcastProgress(seconds) {
        const message = JSON.stringify({ type: "progress", payload: seconds });
        for (const client of this.clients) {
            if (client.readyState !== 1 || this.missed.has(client) || client.bufferedAmount > HOLD_BACK_BYTES) continue;
            client.send(message);
        }
    }

    broadcastState() {
        this.queueBroadcast(null);
    }

    broadcast(message) {
        if (this.destroyed) return; // see destroy()
        const payload = typeof message === 'string' ? message : JSON.stringify(message);
        for (const client of this.clients) {
            if (client.readyState === 1) { // OPEN
                client.send(payload);
            }
        }
    }

    // Says that a video could not play. Why is for the host alone: a video that
    // is public, and still does not play for them, hints at where they are.
    tellVideoStatus({ videoId, status, title }) {
        for (const client of this.clients) {
            if (client.readyState !== 1) continue;
            const told = isOwner(this, client) ? status : 'unavailable';
            client.send(JSON.stringify({ type: "VIDEO_STATUS", payload: { videoId, status: told, title } }));
        }
    }

    // Seconds into the current track by its clock (startedAt).
    currentPosition() {
        const track = this.state.currentTrack;
        if (!track || !track.startedAt) return this.state.progress || 0;
        return Math.max(0, Math.floor((Date.now() - track.startedAt) / 1000));
    }

    // The same, not cut to whole seconds.
    exactPosition() {
        const track = this.state.currentTrack;
        if (!track || !track.startedAt) return this.state.progress || 0;
        return Math.max(0, (Date.now() - track.startedAt) / 1000);
    }

    // Moves the clock of the current track so that it stands at `seconds` now.
    setTrackPosition(seconds) {
        const track = this.state.currentTrack;
        if (!track) return;
        const startedAt = Date.now() - (seconds * 1000);
        const [head, ...upcoming] = this.state.queue;
        if (!head || head.id !== track.id) {
            this.state.currentTrack = { ...track, startedAt };
            return;
        }
        // The votes are in the queue: that is where people see it while it
        // waits for YouTube (shownState), and this runs every second then.
        this.state.currentTrack = { ...track, score: head.score, voters: head.voters, startedAt };
        this.state.queue = [this.state.currentTrack, ...upcoming];
    }

    updateState(newState) {
        const waited = this.waitsForCheck();
        // A pause stops the clock of the current track, play starts it again
        // where it stopped. The clock is startedAt: left alone, a pause counted
        // as played time, and a long one skipped the track on play (14.11.2026).
        if ('isPlaying' in newState && !('currentTrack' in newState) && this.state.currentTrack
            && !!newState.isPlaying !== !!this.state.isPlaying) {
            if (newState.isPlaying) {
                this.setTrackPosition(this.state.progress || 0);
                // The position goes out with the play: a player counts on from
                // the last position it was told and from when it was told.
                // Told nothing here, it added the pause and jumped ahead for
                // a few seconds (17.11.2026).
                newState = { ...newState, progress: this.state.progress || 0 };
            } else {
                newState = { ...newState, progress: this.currentPosition() };
            }
        }
        const trackChanged = 'currentTrack' in newState
            && newState.currentTrack !== this.state.currentTrack;
        // Another queue entry, not the same one with a new duration.
        if ('currentTrack' in newState && newState.currentTrack?.id !== this.state.currentTrack?.id) {
            this.currentTrackSince = Date.now();
            this.currentTrackTurn += 1;
            // Who plays it is told anew: a queue track that a block
            // interrupted comes back after the block with the same id.
            this.playingOn = { trackId: null, sockets: new Set(), reports: 0, by: new Map() };
            this.noteWhetherChecked(newState.currentTrack);
        }
        if (newState.isPlaying || newState.currentTrack) this.nextTrackWaits = false;
        const before = this.state;
        this.state = { ...before, ...newState };
        if (trackChanged) this.persistLobbyPreview();
        // One begins or ends to wait for YouTube: that changes all three for
        // those who are told (shownState).
        const { currentTrack, isPlaying, progress } = this.state;
        this.broadcastDelta(waited === this.waitsForCheck() ? newState : { ...newState, currentTrack, isPlaying, progress });
        // What leaves a list leaves the disk at once: after a crash it would be
        // back, and with it the name of whoever suggested it.
        if (SAVED_LISTS.some((list) => list in newState && hasLostEntry(before[list], newState[list]))) this.saveState();
    }

    broadcastDelta(delta) {
        const keys = Object.keys(delta);
        if (this.heldChanges) keys.forEach((key) => this.heldChanges.add(key));
        else this.queueBroadcast(keys);
    }

    // What `change` updates goes out in one message.
    asOneBroadcast(change) {
        const held = this.heldChanges = new Set();
        try {
            change();
        } finally {
            this.heldChanges = null;
            if (held.size > 0) this.queueBroadcast([...held]);
        }
    }

    // How long the lists wait: longer the more sockets are told.
    listWindowMs() {
        return Math.min(LIST_WINDOW_MAX_MS, Math.max(LIST_WINDOW_MS, this.clients.size * LIST_WINDOW_PER_SOCKET_MS));
    }

    // Broadcasts a state change: the keys that changed, or null for the whole
    // state (names and votes in the lists). At once after a quiet window, else
    // merged into the broadcast at the window's end (BROADCAST_WINDOW_MS, or
    // listWindowMs for the lists). A change that cannot wait that long takes
    // along what waits.
    queueBroadcast(keys) {
        if (this.destroyed || this.deleted || this.clients.size === 0) {
            this.cancelBroadcast();
            return;
        }
        this.pendingBroadcast = addChanges(this.pendingBroadcast, keys);
        this.pendingTold.clear();
        const listsOnly = keys === null || keys.every((key) => LISTS.has(key));
        if (this.broadcastTimer && (listsOnly || !this.broadcastWaitsForLists)) return;
        const window = listsOnly ? this.listWindowMs() : BROADCAST_WINDOW_MS;
        // At most one window: a clock that steps back must not hold it longer.
        const wait = Math.min(window, this.lastBroadcastAt + window - Date.now());
        if (wait <= 0) {
            this.flushBroadcast();
            return;
        }
        if (this.broadcastTimer) clearTimeout(this.broadcastTimer);
        this.broadcastWaitsForLists = listsOnly;
        this.broadcastTimer = setTimeout(() => this.flushBroadcast(), wait);
    }

    // Sends what is pending, with the values the state holds now: what the
    // clients end up with is the same as if every change had gone out.
    flushBroadcast() {
        if (this.broadcastTimer) clearTimeout(this.broadcastTimer);
        this.broadcastTimer = null;
        const pending = this.pendingBroadcast;
        const told = this.pendingTold;
        this.pendingBroadcast = null;
        this.pendingTold = new Set();
        if (!pending || this.destroyed || this.deleted) return;
        this.lastBroadcastAt = Date.now();
        this.sendChanges(told.size === 0 ? this.clients : [...this.clients].filter((client) => !told.has(client)), pending);
    }

    // The lists wait, but whoever changed one sees it at once: a vote that
    // shows nothing is pressed again, and the second press takes it back.
    showOwnChange(ws) {
        if (this.pendingBroadcast && this.clients.has(ws)) this.sendChanges([ws], this.pendingBroadcast);
    }

    // Sends one device what is pending ahead of the others, before the answer
    // to a change it made to the programme: its editor compares the room's
    // programme with its own as soon as the answer comes (useProgrammeDraft).
    // So it goes out with much unread too, and takes along what the device
    // missed. The broadcast at the window's end leaves the device out if
    // nothing more changed by then: a long plan sent twice for every change
    // piles up on a slow line. It does not go out early for this: every
    // answer would then cost a send to each socket of the room.
    sendPendingTo(ws) {
        const missed = this.missed.get(ws);
        const pending = this.pendingBroadcast;
        if ((!missed && !pending) || this.destroyed || this.deleted || ws.readyState !== 1) return;
        const changes = pending ? addChanges(missed, pending.whole ? null : pending.keys) : missed;
        this.missed.delete(ws);
        if (pending) this.pendingTold.add(ws);
        const message = this.changesMessage(changes, viewerOf(ws));
        if (!message) return;
        ws.largestNews = Math.max(ws.largestNews || 0, Buffer.byteLength(message)); // unread.js
        ws.send(message);
    }

    cancelBroadcast() {
        if (this.broadcastTimer) clearTimeout(this.broadcastTimer);
        this.broadcastTimer = null;
        this.pendingBroadcast = null;
        this.pendingTold.clear();
    }

    persistLobbyPreview() {
        const track = this.lobbyTrack();
        const newKey = track ? `${track.thumbnail}\0${track.title}\0${track.artist}\0${track.fetched_at}` : '';
        if (newKey === this._lastLobbyPreviewKey) return;
        this._lastLobbyPreviewKey = newKey;
        try {
            db.updateLobbyPreview(this.id, track ? {
                thumbnail: track.thumbnail,
                title: track.title,
                artist: track.artist,
                fetched_at: track.fetched_at,
            } : null);
        } catch (e) {
            logger.error(`[Room ${this.id}] Failed to persist lobby preview:`, e);
        }
    }

    tick() {
        this.catchUp();
        // A room that could not write its programme tries again now and then:
        // a wake must find the block as the room ran it.
        if (this.programmeUnsaved && Date.now() - this.programmeWrittenAt >= PROGRAMME_DB_RETRY_MS) {
            this.persistProgramme({ retry: true });
            // The owner's editors say saving until the database holds it.
            // Only that changes: the block stays as the room last showed it,
            // as a paused room holds its entry while the clock goes on
            // (tickProgramme).
            const shown = this.state.programme;
            if (!this.programmeUnsaved && shown && shown.unsaved) this.updateState({ programme: { ...shown, unsaved: false } });
        }
        // While a block of the programme runs, it says what plays, not the queue.
        if (this.tickProgramme()) return;
        if (this.waitsForCheck()) {
            this.tickWaiting();
            return;
        }
        // An Apple room holds still while no host player can play.
        this.followApplePlayer();
        if (this.state.waitingForHost) return;
        if (this.state.isPlaying && this.state.currentTrack) {
            // FIX: Timestamp Stability
            // If startedAt is missing (legacy track or server restart), back-fill it
            if (!this.state.currentTrack.startedAt) {
                // Assume current progress is correct relative to now
                this.state.currentTrack.startedAt = Date.now() - (this.state.progress * 1000);
            }

            // Calculate progress based on wall-clock time diff
            const elapsed = Math.floor((Date.now() - this.state.currentTrack.startedAt) / 1000);
            const newProgress = elapsed >= 0 ? elapsed : 0;
            const duration = this.state.currentTrack.duration || 200;

            if (newProgress >= duration && this.failedTrackMove
                && this.failedTrackMove.trackId === this.state.currentTrack.id) {
                // The track could not play and waits for its move on: the
                // clock moves on now, by the same rules (handleNextTrack).
                this.handleNextTrack({ auto: true });
            } else if (newProgress >= duration) {
                // Auto-Advance
                const newQueue = [...this.state.queue];

                const newHistory = this.libraryAfter(this.state.currentTrack);

                newQueue.shift();
                const newCurrentTrack = newQueue[0] || null;

                // Initialize timestamp for new track
                if (newCurrentTrack) {
                    newCurrentTrack.startedAt = Date.now();
                }

                const newState = {
                    queue: newQueue,
                    history: newHistory,
                    currentTrack: newCurrentTrack,
                    progress: 0,
                };
                if (!newCurrentTrack) {
                    newState.isPlaying = false;

                    this.updateState(newState);

                    // Auto-Refill Logic
                    if (!newCurrentTrack && this.state.autoRefill && this.state.history.length > 0) {
                        if (!this.state.isRefilling) {
                            this.populateQueueFromHistory();
                        }
                    }
                } else {
                    this.updateState(newState);
                }
            } else {
                if (newProgress !== this.state.progress) {
                    this.state.progress = newProgress;
                    if (!this._lastProgressBroadcast || (Date.now() - this._lastProgressBroadcast >= 5000)) {
                        this._lastProgressBroadcast = Date.now();
                        // Apple rooms to the tenth of a second: the owner's
                        // devices count on from it and show where the player is.
                        const told = this.metadata.provider === 'apple' ? Math.round(this.exactPosition() * 10) / 10 : newProgress;
                        this.broadcastProgress(told);
                    }
                }
            }

            // Suggestion Check Trigger is now REMOVED to save API Quota (Option 4).
            // Suggestions are now only fetched explicitly via the FETCH_SUGGESTIONS message triggered by the client.
        }
    }

    // checkedOnly: one song that may play without asking YouTube, for a room
    // that gets no answer from it (tickWaiting).
    async populateQueueFromHistory({ checkedOnly = false } = {}) {
        if (this.state.isRefilling) {
            logger.info(`[AutoRefill] Already refilling, skip.`);
            return;
        }
        logger.info(`[AutoRefill] Triggered for Room ${this.id}`);
        this.updateState({ isRefilling: true });

        try {
            const {
                history,
                maxQueueSize,
                maxDuration,
                duplicateCooldown,
                musicOnly
            } = this.state;

            // 1. Target Size: Half of maxQueueSize (def 50 -> 25), or total history if less
            if (history.length < 1) {
                logger.info(`[AutoRefill] No history. Abort.`);
                this.updateState({ isRefilling: false });
                return;
            }
            // Without the host's country nothing can be checked, and an Apple
            // room would queue songs its host may not be able to play.
            if (this.metadata.provider === 'apple' && !this.metadata.apple_storefront) {
                logger.info(`[AutoRefill] Apple room ${this.id} has no storefront yet. Abort.`);
                this.updateState({ isRefilling: false });
                return;
            }
            // Only the host's player plays an Apple room: without it nobody
            // would hear the picks. It refills once the player reports back.
            if (this.metadata.provider === 'apple' && !this.isApplePlayerReady()) {
                logger.info(`[AutoRefill] Apple room ${this.id} has no player that can play. Abort.`);
                this.updateState({ isRefilling: false });
                return;
            }
            const isBanned = (videoId) => (this.state.bannedVideos || []).some(b => b.videoId === videoId);

            // User: "Fill the playlist with half of its queue size."
            const targetFillSize = Math.floor((maxQueueSize > 0 ? maxQueueSize : 50) / 2); // Default to 25 if unlimited
            const needed = checkedOnly ? 1 : targetFillSize;

            // 2. Filter Candidates (Repetition, Duration)

            // Deduplicate history for the candidate pool to avoid frequency bias
            const uniqueHistoryMap = new Map();
            history.forEach(track => uniqueHistoryMap.set(track.videoId, track));
            const unchecked = checkedOnly ? this.uncheckedAmong(history) : new Set();
            const uniqueHistory = Array.from(uniqueHistoryMap.values()).filter((track) => !unchecked.has(track.videoId));

            // Check if we have enough unique history?
            // If unique history is small, we might just re-add same songs?
            // "If there is less than half of the queue size in history, add the total amount of songs"

            // One at a time, chance would bring back what has just played: then
            // the song that was played longest ago.
            const shuffledHistory = checkedOnly
                ? uniqueHistory.sort((a, b) => (a.playedAt || 0) - (b.playedAt || 0))
                : shuffleArray([...uniqueHistory]);

            const candidates = [];

            const historyTitles = (duplicateCooldown > 0)
                ? history.slice(-duplicateCooldown)
                    .filter(t => t.title)
                    .map(t => t.title.toLowerCase().trim())
                : [];
            const videoIdsToCheck = [];

            // Perform strict duplicate check against CURRENT QUEUE + Recent History
            const queueVideoIds = new Set(this.state.queue.map(t => t.videoId));

            for (const track of shuffledHistory) {
                if (candidates.length >= needed) break;

                if (!track.videoId || isBanned(track.videoId)) continue;

                // Duration Check (skip if known; null duration passes through for API re-fetch)
                if (maxDuration > 0 && track.duration && track.duration > maxDuration) continue;

                // Music-only filter (skip if known; null category passes through for API re-fetch)
                if (musicOnly && track.category_id && track.category_id !== '10') continue;

                // IP Cooldown Check — skip videos that recently failed due to IP blocks (30 min cooldown)
                const ipEntry = this.ipBlockedVideos.get(track.videoId);
                if (ipEntry && (Date.now() - ipEntry.lastFailedAt) < 1800000) continue;

                // Repetition Check (History cooldown) — skip if title unknown (cleared metadata)
                const title = track.title ? track.title.toLowerCase().trim() : null;
                if (title && historyTitles.includes(title)) continue;

                // Check if video is ALREADY IN QUEUE (prevent immediate duplicate)
                if (queueVideoIds.has(track.videoId)) continue;

                // Check if we already picked this title in current candidates
                if (title && candidates.some(c => c.title && c.title.toLowerCase().trim() === title)) continue;

                candidates.push(track);
                videoIdsToCheck.push(track.videoId);
            }

            // Fallback: when library is very small, relax duplicate/cooldown checks to allow looping
            if (candidates.length === 0 && uniqueHistory.length > 0) {
                logger.info(`[AutoRefill] No candidates after strict filtering. Relaxing checks for small library (${uniqueHistory.length} unique videos).`);
                for (const track of shuffledHistory) {
                    if (candidates.length >= needed) break;
                    if (!track.videoId || isBanned(track.videoId)) continue;
                    if (maxDuration > 0 && track.duration && track.duration > maxDuration) continue;
                    const ipEntry = this.ipBlockedVideos.get(track.videoId);
                    if (ipEntry && (Date.now() - ipEntry.lastFailedAt) < 1800000) continue;
                    candidates.push(track);
                    videoIdsToCheck.push(track.videoId);
                }
            }

            // Last resort: every song left failed here within the last half
            // hour. The room keeps trying rather than fall silent, the song
            // that failed longest ago first; the wait between failures
            // (moveOnFromFailedTrack) keeps the tries slow.
            if (candidates.length === 0) {
                const failedAt = (track) => this.ipBlockedVideos.get(track.videoId)?.lastFailedAt ?? 0;
                const again = uniqueHistory
                    .filter(track => track.videoId && !isBanned(track.videoId)
                        && !(maxDuration > 0 && track.duration && track.duration > maxDuration))
                    .sort((a, b) => failedAt(a) - failedAt(b))
                    .slice(0, needed);
                for (const track of again) {
                    candidates.push(track);
                    videoIdsToCheck.push(track.videoId);
                }
                if (again.length > 0) logger.info(`[AutoRefill] Every song failed here lately. Trying ${again.length} again.`);
            }

            if (candidates.length === 0) {
                logger.info("[AutoRefill] No valid candidates found after filtering.");
                this.updateState({ isRefilling: false });
                return;
            }

            // 3. Check Video Availability
            // Skip API validation when no viewers to save quota. Note: the daily
            // cleanup NULLs the titles that are too old, so candidates here may
            // carry null title/artist. That's fine — when no one is watching
            // we don't re-fetch, and the next viewer's rehydrateVisibleMetadata() fills
            // the gaps on join. Full API validation also runs here when viewers are present.
            // Apple's catalog has no daily quota, and an Apple pick that the
            // host's country does not offer would fail on the host: always check.
            // While a run of failures points to the host, YouTube is not asked
            // either: the Auto-DJ would ask about the same few songs all day
            // (see handlePlaybackError).
            const hostFailing = this.failedTrackStreak >= REQUEUE_FROM_STREAK;
            const validVideos = (!checkedOnly && this.hasViewers() && !hostFailing) || this.metadata.provider === 'apple'
                ? await this.checkVideoAvailability(videoIdsToCheck)
                : new Map(videoIdsToCheck.map(id => [id, null]));
            if (this.destroyed) return;

            const finalTracks = [];
            const invalidVideoIds = new Set();

            for (const track of candidates) {
                // Blocked by the operator while YouTube was asked. The stored
                // library keeps it, for when it is allowed again.
                if (isBlocked(track.videoId)) continue;
                if (validVideos.has(track.videoId)) {
                    const fresh = validVideos.get(track.videoId);
                    const copy = {
                        ...track,
                        ...(fresh || {}),
                        id: crypto.randomUUID(),
                        score: 0,
                        voters: {},
                        retried: undefined, // a second try does not carry over
                        suggestedBy: AUTO_DJ,
                        suggestedByUsername: 'Channel Mix',
                        // Not the guest who suggested it once.
                        suggestedByIsGuest: undefined,
                        suggestedByGuestTag: undefined,
                        wasGuestTag: undefined
                    };
                    // A new entry of the queue: the times of its earlier play
                    // stay behind. During a block a start time marks the track
                    // the block interrupted (sortQueue).
                    delete copy.startedAt;
                    delete copy.playedAt;
                    finalTracks.push(copy);
                } else {
                    invalidVideoIds.add(track.videoId);
                }
            }

            // Remove invalid videos from history entirely (use current state so we don't drop entries added during async work)
            if (invalidVideoIds.size > 0) {
                const cleanedHistory = this.state.history.filter(t => !invalidVideoIds.has(t.videoId));
                this.updateState({ history: cleanedHistory });
                // From the stored library too, or they come back when the room loads again.
                this.forgetInHistoryDb([...invalidVideoIds]);
                logger.info(`[AutoRefill] Removed ${invalidVideoIds.size} invalid videos from history.`);
            }

            if (finalTracks.length > 0) {
                // User: "Make sure that half of the queue size get succesfully added."
                // We tried our best.

                // Add to Queue
                const newQueue = [...this.state.queue, ...finalTracks];

                // tick() stops playback whenever the queue runs dry, and this
                // refill is async — so by now it has likely already stopped.
                // Setting isPlaying below is what starts it again.
                const newState = {
                    queue: newQueue,
                    isRefilling: false
                };

                // Nothing current: start the first pick. (A play pressed while
                // the refill ran makes isPlaying true without a track.)
                if (!this.state.currentTrack && newQueue.length > 0) {
                    newState.currentTrack = { ...newQueue[0], startedAt: Date.now() };
                    newQueue[0] = newState.currentTrack;
                    newState.queue = newQueue;
                    newState.isPlaying = !this.nextTrackWaits;
                    newState.progress = 0;
                }

                this.updateState(newState);
                logger.info(`[AutoRefill] Added ${finalTracks.length} videos to queue.`);

            } else {
                this.updateState({ isRefilling: false });
            }

        } catch (err) {
            logger.error("[AutoRefill] Error:", err);
            this.updateState({ isRefilling: false });
        }
    }

    /**
     * The country whose Apple Music catalog the room plays from. The host's
     * player reports the one of their account; until it has, the owner's
     * country stands in (`guessed`), so a channel made on a phone takes
     * suggestions straight away. Whatever is queued is checked again in a new
     * storefront.
     */
    setAppleStorefront(storefront, { guessed = false } = {}) {
        if (!isStorefront(storefront) || this.metadata.apple_storefront === storefront) return;
        const previous = this.metadata.apple_storefront;
        this.metadata.apple_storefront = storefront;
        try {
            db.updateRoomAppleStorefront(this.id, storefront);
        } catch (e) {
            logger.error(`[Room ${this.id}] Failed to store the Apple storefront: ${e && e.message}`);
        }
        this.updateState({ appleStorefront: storefront });
        // Which one stays out of the log: it is the owner's country.
        logger.info(`[Room ${this.id}] Apple Music storefront set${guessed ? " from the owner's connection, until their player reports the account" : ''}`);
        if (previous) {
            this.recheckAppleQueue().catch(e => logger.error(`[Room ${this.id}] Re-checking the queue failed: ${e && e.message}`));
        }
    }

    // After a storefront change: every waiting entry is looked up again in the
    // new storefront, moved to the id it has there, or dropped when the host
    // cannot play it. The current track is left to the host's player, which
    // reports it if it fails.
    async recheckAppleQueue() {
        const waiting = [...this.state.queue.slice(1), ...(this.state.pendingSuggestions || [])];
        const keys = [...new Set(waiting.map(t => t.videoId).filter(Boolean))];
        if (keys.length === 0) return;
        const checked = await this.checkAppleAvailability(keys);
        if (this.destroyed) return;
        const update = (track) => {
            if (!keys.includes(track.videoId)) return track; // queued meanwhile, checked when it came in
            if (!checked.has(track.videoId)) return null;
            const fresh = checked.get(track.videoId);
            return fresh ? { ...track, ...fresh } : track;
        };
        // State may have moved on during the lookups: apply to what is there now.
        const current = this.state.queue[0];
        const queue = [current, ...this.state.queue.slice(1).map(update).filter(Boolean)].filter(Boolean);
        const pendingSuggestions = (this.state.pendingSuggestions || []).map(update).filter(Boolean);
        const dropped = (this.state.queue.length - queue.length) + ((this.state.pendingSuggestions || []).length - pendingSuggestions.length);
        this.updateState({ queue, pendingSuggestions });
        logger.info(`[Room ${this.id}] Queue checked in the new storefront: ${dropped} not available there.`);
    }

    // Same contract as checkVideoAvailability, for Apple keys: a key maps to
    // fresh metadata, to null when it could not be checked (no catalog, no
    // storefront yet, Apple unreachable), and is absent when Apple confirmed it
    // cannot be played in the host's country. A key the storefront knows under
    // another id maps to metadata carrying that `videoId`.
    async checkAppleAvailability(keys) {
        const storefront = this.metadata.apple_storefront;
        const unchecked = () => new Map(keys.map(key => [key, null]));
        if (!appleCatalog || !storefront || keys.length === 0) return unchecked();
        let found;
        let equivalent = new Map();
        try {
            found = await appleCatalog.lookup(storefront, keys);
            if (this.destroyed) return unchecked();
            const missing = keys.filter(key => !found.has(key));
            if (missing.length > 0 && appleCatalog.equivalents) {
                equivalent = await appleCatalog.equivalents(storefront, missing);
            }
        } catch (e) {
            logger.error(`[Room ${this.id}] Apple Music lookup failed: ${e && e.code} ${e && e.message}`);
            return unchecked();
        }
        if (this.destroyed) return unchecked();
        const result = new Map();
        for (const key of keys) {
            const track = found.get(key) || equivalent.get(key);
            if (!track || isBlocked(track.videoId)) continue;
            const meta = { title: track.title, artist: track.artist, thumbnail: track.thumbnail, duration: track.duration, fetched_at: unixNow() };
            result.set(key, track.videoId === key ? meta : { ...meta, videoId: track.videoId });
            try {
                db.upsertVideo({ id: track.videoId, ...meta, category_id: null, language: null });
            } catch (e) { /* ignore cache refresh errors */ }
        }
        return result;
    }

    // What YouTube says about these videos: a map from the id to its title and
    // the rest, or to null where YouTube could not be asked. A video that is
    // gone or may not play here is not in it, and one that may not play here
    // (video-rules.js) is in `refused`.
    async checkVideoAvailability(ids, refused = new Set()) {
        // What the operator blocked needs no question.
        for (const id of ids.filter(isBlocked)) refused.add(id);
        const videoIds = ids.filter((id) => !isBlocked(id));
        if (this.metadata.provider === 'apple') return this.checkAppleAvailability(videoIds);
        const unchecked = () => new Map(videoIds.map(id => [id, null]));
        if (!this.apiKey || videoIds.length === 0) return unchecked();

        const validVideos = new Map();

        for (let i = 0; i < videoIds.length; i += ASKED_AT_ONCE) {
            // A room destroyed meanwhile asks no more and caches nothing.
            if (this.destroyed) return unchecked();
            const chunk = videoIds.slice(i, i + ASKED_AT_ONCE);
            try {
                const witnesses = db.lastConfirmedVideos(chunk, WITNESSES);
                youtubeQuota.startLookup();
                const apiUrl = `https://www.googleapis.com/youtube/v3/videos?id=${[...chunk, ...witnesses].join(',')}&part=status,snippet,contentDetails&key=${this.apiKey}`;
                const response = await fetch(apiUrl, { signal: AbortSignal.timeout(YOUTUBE_TIMEOUT_MS) });

                if (!response.ok) {
                    const errorBody = await response.text().catch(() => '');
                    logger.error(`[AutoRefill] API returned HTTP ${response.status}: ${errorBody.slice(0, 200)}`);
                    noteRefusedLookup(errorBody);
                    for (const id of chunk) validVideos.set(id, null);
                    continue;
                }

                const data = await response.json();
                if (this.destroyed) return unchecked();

                const items = new Map((data.items || []).map((item) => [item.id, item]));
                const found = chunk.map((id) => items.get(id)).filter(Boolean);
                // What YouTube does not return is gone, and stays out of
                // validVideos: it is deleted for good. Missing from a faulty
                // answer it counts as not checked.
                if (!data.items || !isSound(items, witnesses, videoIds.length)) {
                    logger.warn(`[AutoRefill] A faulty answer with ${found.length} of ${chunk.length} video(s).`);
                    for (const id of chunk) if (!items.has(id)) validVideos.set(id, null);
                }
                for (const item of found) {
                    const { status, snippet } = item;
                    if (status) {
                        if (isGone(item)) continue;
                        if (refusalOf(item)) {
                            refused.add(item.id);
                            db.refuseVideo(item.id);
                            continue;
                        }
                    }
                    if (!status || !snippet) { // It does not say enough.
                        validVideos.set(item.id, null);
                        continue;
                    }

                    const freshData = {
                        thumbnail: thumbnailOf(snippet),
                        title: snippet.title,
                        artist: snippet.channelTitle,
                        duration: item.contentDetails ? parseDuration(item.contentDetails.duration) : null,
                        fetched_at: unixNow(),
                    };
                    validVideos.set(item.id, freshData);
                    try {
                        db.upsertVideo({
                            id: item.id,
                            title: snippet.title,
                            artist: snippet.channelTitle,
                            thumbnail: freshData.thumbnail,
                            duration: freshData.duration,
                            category_id: snippet.categoryId || null,
                            language: snippet.defaultAudioLanguage || snippet.defaultLanguage || null,
                        });
                    } catch (e) { /* ignore cache refresh errors */ }
                }
            } catch (e) {
                logger.error("[AutoRefill] API Check Failed:", e);
                for (const id of chunk) validVideos.set(id, null);
            }
        }
        return validVideos;
    }

    async handleMessage(ws, message) {
        // A deletion that failed half-way leaves the destroyed room in the
        // map, and index.js still passes it room messages: it handles none.
        if (this.destroyed) return;
        const sendAck = (extra = null) => {
            // An ACK from a destroyed room would report a suggestion as taken.
            if (message.msgId && ws.readyState === 1 && !this.destroyed) {
                ws.send(JSON.stringify({ type: "ACK", msgId: message.msgId, ...extra }));
            }
        };
        const before = this.state;

        switch (message.type) {
            case "SUGGEST_SONG": {
                const r = schemas.SuggestSongPayload.safeParse(message.payload);
                if (!r.success) { ws.send(JSON.stringify({ type: "error", message: "Invalid suggestion." })); break; }
                await this.handleSuggestSong(ws, r.data);
                sendAck();
                break;
            }
            case "VOTE": {
                const r = schemas.VotePayload.safeParse(message.payload);
                if (!r.success) { ws.send(JSON.stringify({ type: "error", message: "Invalid vote." })); break; }
                this.handleVote(ws, r.data);
                sendAck();
                break;
            }
            case "PLAY_PAUSE": {
                const r = schemas.PlayPausePayload.safeParse(message.payload);
                if (!r.success) break;
                if (isOwner(this, ws)) this.setPlayingByHand(r.data);
                break;
            }
            case "NEXT_TRACK":
                if (isOwner(this, ws)) {
                    this.handleNextTrack();
                }
                break;
            case "PLAYBACK_ERROR": {
                const r = schemas.PlaybackErrorPayload.safeParse(message.payload);
                if (!r.success) break;
                if (isOwner(this, ws) && (this.metadata.provider !== 'apple' || this.isApplePlayerSocket(ws))) {
                    await this.handlePlaybackError(ws, r.data);
                }
                break;
            }
            case "APPLE_STOREFRONT": {
                // The host's MusicKit reports the country of their Apple account.
                // Suggestions are looked up there, where the host can play them.
                if (this.metadata.provider !== 'apple' || !isOwner(this, ws) || !this.isApplePlayerSocket(ws)) break;
                if (!isStorefront(message.payload)) break;
                this.setAppleStorefront(message.payload);
                break;
            }
            case "APPLE_PLAYER_STATUS": {
                // The owner's player says whether it can play (see followApplePlayer).
                const r = schemas.ApplePlayerStatusPayload.safeParse(message.payload);
                if (!r.success || this.metadata.provider !== 'apple' || !isOwner(this, ws)) break;
                this.handleApplePlayerStatus(ws, r.data);
                break;
            }
            case "APPLE_PLAYER_CLAIM": {
                // "Play here" on an owner device that is on standby.
                if (this.metadata.provider !== 'apple' || !isOwner(this, ws)) break;
                ws.applePlayerState = ws.applePlayerState || 'blocked';
                this.grantApplePlayer(ws);
                this.followApplePlayer();
                break;
            }
            case "APPLE_PLAY_AS_SONG": {
                // The room's player cannot play the current music video.
                const r = schemas.ApplePlayAsSongPayload.safeParse(message.payload);
                if (!r.success || this.metadata.provider !== 'apple' || !isOwner(this, ws) || !this.isApplePlayerSocket(ws)) break;
                await this.playAppleVideoAsSong(r.data);
                break;
            }
            case "UPDATE_DURATION": {
                const r = schemas.UpdateDurationPayload.safeParse(message.payload);
                if (!r.success) break;
                if (isOwner(this, ws) && this.state.currentTrack
                    && (this.metadata.provider !== 'apple' || this.isApplePlayerSocket(ws))) {
                    const { duration, trackId, audible } = typeof r.data === 'number' ? { duration: r.data } : r.data;
                    // A late report for an entry that is no longer current.
                    if (trackId && trackId !== this.state.currentTrack.id) break;
                    this.notePlaying(ws, { audible: audible !== false });
                    // A programme entry ends at its end point, not at the video's end.
                    if (this.isProgrammePlaying()) break;
                    // Apple's catalog gives the exact length. The player's report
                    // only fills a gap: a stale one ended the next track early.
                    if (this.metadata.provider === 'apple' && this.state.currentTrack.duration > 0) break;
                    this.updateState({
                        currentTrack: { ...this.state.currentTrack, duration },
                    });
                }
                break;
            }
            case "SEEK_TO": {
                const r = schemas.SeekToPayload.safeParse(message.payload);
                if (!r.success) break;
                if (Date.now() - (this.currentTrackSince || 0) < SEEK_AFTER_CHANGE_MS) break;
                // A running block goes by the clock: its position is the plan's.
                if (this.isProgrammePlaying()) break;
                if (isOwner(this, ws) && this.state.currentTrack) {
                    const duration = this.state.currentTrack.duration || 0;
                    const clamped = duration > 0 ? Math.min(r.data, duration) : r.data;
                    this.setTrackPosition(clamped);
                    // Apple rooms count the seek: the player goes there at once,
                    // and its reports from before it no longer move the clock.
                    this.updateState(this.metadata.provider === 'apple'
                        ? { progress: clamped, seeks: (this.state.seeks || 0) + 1 }
                        : { progress: clamped });
                }
                break;
            }
            case "UPDATE_SETTINGS": {
                const r = schemas.UpdateSettingsPayload.safeParse(message.payload);
                if (!r.success) break;
                if (isOwner(this, ws)) {
                    this.handleUpdateSettings(r.data);
                }
                break;
            }
            case "APPROVE_SUGGESTION": {
                const r = schemas.TrackIdPayload.safeParse(message.payload);
                if (!r.success) break;
                if (isOwner(this, ws)) this.handleApproveSuggestion(r.data);
                break;
            }
            case "REJECT_SUGGESTION": {
                const r = schemas.TrackIdPayload.safeParse(message.payload);
                if (!r.success) break;
                if (isOwner(this, ws)) this.handleRejectSuggestion(r.data);
                break;
            }
            case "DELETE_SONG": {
                const r = schemas.TrackIdPayload.safeParse(message.payload);
                if (!r.success) break;
                if (isOwner(this, ws)) this.handleDeleteSong(r.data);
                break;
            }
            case "BAN_SUGGESTION": {
                const r = schemas.TrackIdPayload.safeParse(message.payload);
                if (!r.success) break;
                if (isOwner(this, ws)) this.handleBanSuggestion(r.data);
                break;
            }
            case "UNBAN_SONG": {
                const r = schemas.VideoIdPayload.safeParse(message.payload);
                if (!r.success) break;
                if (isOwner(this, ws)) this.handleUnbanSong(r.data);
                break;
            }
            case "REMOVE_FROM_LIBRARY": {
                const r = schemas.VideoIdPayload.safeParse(message.payload);
                if (!r.success) break;
                if (isOwner(this, ws)) this.handleRemoveFromLibrary(r.data);
                break;
            }
            case "REMOVE_PARTICIPANT": {
                const r = schemas.TrackIdPayload.safeParse(message.payload);
                if (!r.success) break;
                if (isOwner(this, ws)) this.handleRemoveParticipant(ws, r.data);
                break;
            }
            case "UNREMOVE_PARTICIPANT": {
                const r = schemas.RemovalIdPayload.safeParse(message.payload);
                if (!r.success) break;
                if (isOwner(this, ws)) {
                    db.deleteRoomRemoval(this.id, r.data.removalId);
                    this.sendRemovedList(ws);
                }
                break;
            }
            case "LIST_REMOVED":
                if (isOwner(this, ws)) this.sendRemovedList(ws);
                break;
            case "DELETE_ROOM":
                if (isOwner(this, ws)) {
                    this.handleDeleteRoom(ws);
                } else {
                    ws.send(JSON.stringify({ type: "error", message: "Unauthorized to delete room. Are you the owner?" }));
                }
                break;
            case "DELETE_ACCOUNT":
                // Unreachable: index.js answers DELETE_ACCOUNT in its own switch
                // and returns, so it never reaches a room. Kept as an explicit
                // no-op so the case is not mistaken for an oversight.
                break;
            case "FETCH_SUGGESTIONS": {
                const r = schemas.FetchSuggestionsPayload.safeParse(message.payload);
                if (!r.success) break;
                this.handleFetchSuggestions(ws, r.data).catch((err) => {
                    logger.error({ err }, '[Suggestions] Failed');
                    // The page waits for an answer.
                    if (!this.destroyed) ws.send(JSON.stringify({ type: "error", message: "Failed to fetch suggestions." }));
                });
                break;
            }
            case "PROGRAMME_SAVE": {
                const r = schemas.ProgrammeSavePayload.safeParse(message.payload);
                if (!r.success) {
                    ws.send(JSON.stringify({ type: "error", code: "PROGRAMME_INVALID", message: "Invalid programme." }));
                    // Answered, like every other refusal: the editor sends a
                    // save again only while it has no ACK.
                    sendAck();
                    break;
                }
                // Unanswered while the database does not hold the programme
                // as the room runs it (persistProgramme): the tab sends the
                // save again.
                if (isOwner(this, ws)) {
                    const settled = this.handleProgrammeSave(ws, r.data);
                    if (!settled) break;
                    this.sendPendingTo(ws);
                    sendAck(settled === 'replaced' ? { replaced: true } : null);
                    break;
                }
                sendAck();
                break;
            }
            case "PROGRAMME_OTHER_VERSION": {
                const r = schemas.OtherVersionPayload.safeParse(message.payload);
                if (!r.success || !isOwner(this, ws)) break;
                this.handleProgrammeOtherVersion(ws, r.data.videoId).catch((err) => logger.error({ err }, '[Programme] Other version failed'));
                break;
            }
            case "PROGRAMME_STOP":
            case "PROGRAMME_DELETE": {
                const r = schemas.ProgrammeTargetPayload.safeParse(message.payload);
                if (!r.success) {
                    ws.send(JSON.stringify({ type: "error", code: "PROGRAMME_INVALID", message: "Invalid programme." }));
                } else if (isOwner(this, ws)) {
                    if (this.isProgrammeTarget(r.data)) {
                        if (message.type === "PROGRAMME_STOP") this.handleProgrammeStop();
                        else this.handleProgrammeDelete();
                    }
                    if (this.programmeUnsaved) break; // Unanswered, as a save above.
                    this.sendPendingTo(ws);
                }
                sendAck();
                break;
            }
        }
        if (LIST_MESSAGES.has(message.type) && this.state !== before) this.showOwnChange(ws);
    }

    // A queue entry by its id, wherever `ws` is shown it: playing, queued,
    // played or, to the owner alone (projectState), waiting for approval.
    // Reports, blocks and removals name a person through an entry they
    // suggested, never by their id.
    findTrack(trackId, ws) {
        if (!trackId) return null;
        const current = this.state.currentTrack;
        if (current && current.id === trackId) return current;
        for (const key of ['queue', 'pendingSuggestions', 'history']) {
            if (key === 'pendingSuggestions' && !isOwner(this, ws)) continue;
            const found = (this.state[key] || []).find((t) => t && t.id === trackId);
            if (found) return found;
        }
        return null;
    }

    // ---------------------------------------------------------------------
    // The programme: one list block at a fixed time (programme.js)
    // ---------------------------------------------------------------------

    // Whether the current track is an entry of a block, not the queue's head.
    isProgrammePlaying() {
        return !!(this.state.currentTrack && this.state.currentTrack.programmeId);
    }

    // Whether YouTube's answer (one videos.list item) says a block entry
    // cannot play for the owner. It reads the answer as the block's own check
    // does: with the owner's country and the age limit, which the answer to
    // a refused track otherwise leaves out.
    programmeEntryBlocked(item) {
        if (!item || !this.programme) return false;
        return programmes.readCheck(item, this.programme.region).status !== programmes.PLAYABLE;
    }

    // The queue in its order. Its head is the playing track and keeps its
    // place; during a block see queue-order.sortDuringBlock.
    sortQueue(queue) {
        return this.isProgrammePlaying() ? sortDuringBlock(queue) : sortUpcoming(queue);
    }

    // Until when a running block keeps guests from adding titles to the
    // queue (ms), or null when they may add now (programme.queueOpensAt).
    queueClosedUntil(now = Date.now()) {
        if (!this.programme) return null;
        const at = programmes.programmeAt(this.programme, this.programmeChecks, this.programmeShownAt(now));
        const opensAt = programmes.queueOpensAt(at, this.programme.startsAt);
        return opensAt != null && now < opensAt ? opensAt : null;
    }

    // Takes up the programme from its row.
    loadProgramme(row) {
        const programme = programmes.programmeFromRow(row);
        if (!programme) return;
        this.programme = programme;
        this.leaveOutBlocked();
        // That long after its start the block is long over, and its lengths and
        // the host's country are cleared: nothing to ask YouTube about.
        if (Date.now() - programme.startsAt >= programmes.KEEP_MS) {
            this.programmeChecked = true;
            this.publishProgramme();
            return;
        }
        this.publishProgramme();
        this.refreshProgrammeChecks().catch(err =>
            logger.error({ err }, `[Room ${this.id}] Programme check failed`));
    }

    // Writes the programme as the room runs it: its row, or no row without a
    // programme. The room takes every change at once and writes it; while
    // the database refuses, it writes again in tick() every
    // PROGRAMME_DB_RETRY_MS (retry), not on every change, and leaves the
    // owner's changes unanswered (handleMessage): the tab keeps them and
    // sends them again, also to the room woken after an unload. A room
    // whose rows are gone writes nothing: a save would only fail, and a
    // delete would bring its save ids back (takenSaves). The admin's
    // deletion destroys the room while its row is still there, so that
    // write lands, also when the deletion fails.
    persistProgramme({ retry = false } = {}) {
        if (this.rowsGone) return;
        if (this.programmeUnsaved && !retry) return;
        try {
            if (this.programme) db.saveRoomProgramme(programmes.programmeToRow(this.id, this.programme));
            else db.deleteRoomProgramme(this.id);
            this.programmeUnsaved = false;
            for (const id of this.pendingSaves) this.rememberSave(id);
            this.pendingSaves.clear();
        } catch (err) {
            this.programmeUnsaved = true;
            logger.error({ err }, `[Room ${this.id}] Writing the programme failed`);
        }
        this.programmeWrittenAt = Date.now();
    }

    // Whether the block waits for YouTube to say how long its entries run:
    // until YouTube has answered, nothing says it. From the start on, a check
    // on its way holds the block only while it can bring an answer that is
    // missing; one that renews answers does not delay it. One whose turn has
    // come holds it as well: tickProgramme sends it. Once the lengths are
    // fixed (tickProgramme), it waits no more.
    programmeWaits(now = Date.now()) {
        const programme = this.programme;
        return !!programme && !programme.lengths && (!this.programmeChecked
            || (this.programmeChecking && (now < programme.startsAt || this.programmeUnanswered()))
            || this.programmeCheckDue(now));
    }

    // Whether a check of a block still to come, or of a list its host has yet
    // to plan, waits for its turn (PROGRAMME_CHECK_CALLS), and whether its
    // turn has come.
    programmeCheckHeld() {
        return this.programmeHeld > 0 && !!this.programme && !this.programme.lengths
            && (this.programme.endedAt == null || programmes.isUnplanned(this.programme));
    }

    programmeCheckDue(now) {
        return this.programmeCheckHeld() && this.mayCallProgrammeCheck(this.programmeHeld, now);
    }

    // The moment the room shows its block at and decides by. A block that
    // waits at its start counts as just before it, as tickProgramme holds it
    // there: without its lengths it would count as over
    // (programmes.programmeAt), and with some of them as running, while
    // nothing of it plays. A tab that saw it over would drop its saves whose
    // start has passed (WebSocketProvider); one that sees it coming may still
    // change it, and guests may still add titles.
    programmeShownAt(now = Date.now()) {
        return this.programmeWaits(now) ? Math.min(now, this.programme.startsAt - 1) : now;
    }

    projectedProgramme(now = Date.now()) {
        if (!this.programme) return null;
        return programmes.projectProgramme(this.programme, this.programmeChecks, this.programmeShownAt(now), {
            checking: !this.programmeChecked || this.programmeChecking || this.programmeCheckHeld(),
            unsaved: this.programmeUnsaved,
        });
    }

    // Shows the programme as it stands. Once: a save whose videos YouTube has
    // answered for comes here twice, from its check and from itself.
    publishProgramme() {
        const programme = this.projectedProgramme();
        if (isDeepStrictEqual(programme, this.state.programme)) return;
        this.updateState({ programme });
    }

    // Asks YouTube about the programme's videos: one videos.list call per 50,
    // one quota unit each. Only videos without a recent answer, or all of them
    // shortly before the start (`fresh`). Titles also go to the videos cache,
    // which the daily cleanup covers. `follows`: a check for an earlier state
    // of the list has just ended (below).
    async refreshProgrammeChecks({ fresh = false, follows = false } = {}) {
        const programme = this.programme;
        if (!programme || this.programmeChecking) return;
        const held = this.programmeHeld > 0;
        this.programmeHeld = 0;
        const now = Date.now();
        const maxAge = fresh ? PROGRAMME_PRECHECK_FRESH_MS : PROGRAMME_CHECK_REUSE_MS;
        const videos = [...new Set(programme.items.map(item => item.videoId))];
        // From the start on a video YouTube did not answer for is not asked
        // about again and again: a save while the block waits there must not
        // hold it for one more check. Only for a check that waited for its
        // turn, a video the save added, or one last asked about before the
        // host set this start; then the others without an answer go along.
        const started = now >= programme.startsAt;
        const asking = !started || held || videos.some(id => {
            const known = this.programmeChecks.get(id);
            return !known || (unanswered(known) && known.askedAt < this.programmeStartSetAt);
        });
        const ids = videos.filter(id => {
            const known = this.programmeChecks.get(id);
            if (unanswered(known)) return asking;
            // That earlier check has renewed the old answers.
            return !(follows && started) && now - known.checkedAt > maxAge;
        });
        if (ids.length > 0) {
            this.programmeChecking = true;
            if (fresh) this.publishProgramme();
            try {
                const answers = await this.fetchProgrammeChecks(ids, programme.region);
                if (this.destroyed) return;
                this.keepProgrammeChecks(answers, programme.region);
            } finally {
                this.programmeChecking = false;
                this.programmeAskedAt = Date.now();
            }
        }
        // Saved again meanwhile: that save asks for its own videos.
        if (this.programme !== programme) {
            this.refreshProgrammeChecks({ follows: true }).catch(err =>
                logger.error({ err }, `[Room ${this.id}] Programme check failed`));
            return;
        }
        this.programmeChecked = true;
        // A room loaded during a block plays its entry before the titles are in.
        const current = this.state.currentTrack;
        const check = current && current.programmeId ? this.programmeChecks.get(current.videoId) : null;
        if (check && check.title && !current.title) {
            this.updateState({
                currentTrack: {
                    ...current,
                    title: check.title,
                    artist: check.artist,
                    thumbnail: check.thumbnail,
                    language: check.language,
                    fetched_at: check.fetched_at,
                },
            });
        }
        this.publishProgramme();
    }

    // When the oldest answer for the list came in (ms), 0 while a video has
    // none. A save that asks YouTube nothing new does not make answers fresh.
    oldestProgrammeAnswer() {
        let oldest = Infinity;
        for (const item of this.programme.items) {
            const known = this.programmeChecks.get(item.videoId);
            oldest = Math.min(oldest, known ? known.checkedAt : 0);
        }
        return Number.isFinite(oldest) ? oldest : 0;
    }

    // Whether a video of the list has no answer from YouTube itself yet: none
    // at all, or only one from the videos cache (refreshProgrammeChecks asks
    // for these again).
    programmeUnanswered() {
        return this.programme.items.some(item => unanswered(this.programmeChecks.get(item.videoId)));
    }

    // Keeps the answers that still fit the programme: only for videos in its
    // list (so the map never grows past the list), only for the country the
    // host plans in now, and never an answer from the videos cache over one
    // from YouTube.
    keepProgrammeChecks(answers, region) {
        const programme = this.programme;
        if (!programme || programme.region !== region) return;
        const wanted = new Set(programme.items.map(item => item.videoId));
        const checkedAt = Date.now();
        const fetched_at = unixNow();
        for (const [id, answer] of answers) {
            if (!wanted.has(id)) continue;
            // Blocked by the operator while YouTube was asked.
            const check = isBlocked(id) ? programmes.blockedCheck() : answer;
            if (unanswered(check) && !unanswered(this.programmeChecks.get(id))) continue;
            // A title from the videos cache is older than this answer.
            this.programmeChecks.set(id, { fetched_at, ...check, checkedAt });
        }
    }

    async fetchProgrammeChecks(videoIds, region) {
        const answers = new Map(videoIds.filter(isBlocked).map((id) => [id, programmes.blockedCheck()]));
        const ids = videoIds.filter((id) => !isBlocked(id));
        const chunks = [];
        for (let i = 0; i < ids.length; i += 50) chunks.push(ids.slice(i, i + 50));
        if (!this.apiKey) {
            for (const id of ids) answers.set(id, this.cachedProgrammeCheck(id));
            return answers;
        }
        const now = Date.now();
        if (!this.mayCallProgrammeCheck(chunks.length, now)) {
            // The check waits for its turn (tickProgramme). Until then a video
            // the videos cache does not know stays open, as while YouTube is
            // asked: nothing says it cannot play.
            this.programmeHeld = chunks.length;
            for (const id of ids) {
                const cached = this.cachedProgrammeCheck(id);
                if (cached.unverified) answers.set(id, cached);
            }
            return answers;
        }
        this.programmeCalls = this.programmeCallsLeft(now) - chunks.length;
        this.programmeCallsAt = now;
        for (const chunk of chunks) {
            // A room destroyed meanwhile asks YouTube no more and keeps
            // nothing; refreshProgrammeChecks drops its answers.
            if (this.destroyed) break;
            const askedAt = Date.now();
            try {
                const url = `https://www.googleapis.com/youtube/v3/videos?id=${chunk.join(',')}&part=snippet,status,contentDetails&key=${this.apiKey}`;
                youtubeQuota.startLookup();
                const response = await fetch(url, {
                    headers: { 'Referer': process.env.URL || 'https://cuevote.com' },
                    signal: AbortSignal.timeout(PROGRAMME_CHECK_TIMEOUT_MS),
                });
                if (!response.ok) {
                    noteRefusedLookup(await response.text());
                    throw new Error(`HTTP ${response.status}`);
                }
                const data = await response.json();
                if (this.destroyed) break;
                const found = new Map((data.items || []).map(item => [item.id, item]));
                // Several videos, some of which could play before, and now not
                // one of them is there: rather a faulty answer. Taken as it
                // is, it would cancel the block.
                const couldPlay = (id) => (this.programmeChecks.get(id) || {}).status === programmes.PLAYABLE;
                if (found.size === 0 && chunk.length > 3 && chunk.some(couldPlay)) {
                    throw new Error(`none of ${chunk.length} videos in the answer`);
                }
                for (const id of chunk) {
                    const item = found.get(id);
                    answers.set(id, item ? programmes.readCheck(item, region) : programmes.missingCheck());
                    // Only a video that can play goes to the videos cache: a hit
                    // there skips the checks a suggestion would otherwise get.
                    const playable = answers.get(id).status === programmes.PLAYABLE && answers.get(id).duration > 0;
                    try {
                        if (item && item.snippet && playable) {
                            db.upsertVideo({
                                id,
                                title: item.snippet.title,
                                artist: item.snippet.channelTitle,
                                thumbnail: answers.get(id).thumbnail,
                                duration: answers.get(id).duration || null,
                                category_id: item.snippet.categoryId || null,
                                language: answers.get(id).language,
                            });
                        } else if (![programmes.PLAYABLE, 'region_blocked'].includes(answers.get(id).status)) {
                            db.refuseVideo(id);
                        }
                    } catch (e) { /* metadata cache only */ }
                }
            } catch (err) {
                logger.error(`[Room ${this.id}] Programme check: videos.list failed: ${err && err.message}`);
                for (const id of chunk) answers.set(id, { ...this.cachedProgrammeCheck(id), askedAt });
            }
        }
        return answers;
    }

    // Without an answer from YouTube (no key, no answer, no call left): the
    // videos cache, if YouTube was asked lately (MAX_METADATA_AGE_S) whether the
    // video may play here (video-rules.js) and it knows the length. If YouTube
    // refuses it since, the player's error skips it.
    cachedProgrammeCheck(id) {
        let video = null;
        try {
            video = db.getVideo(id);
        } catch (e) { /* no cache */ }
        const fresh = video && video.checked && unixNow() - video.fetched_at <= MAX_METADATA_AGE_S;
        if (!fresh || !(video.duration > 0)) {
            return { status: 'unknown', duration: 0, title: null, artist: null, thumbnail: null };
        }
        return {
            status: programmes.PLAYABLE,
            unverified: true,
            duration: video.duration,
            title: video.title || null,
            artist: video.artist || null,
            thumbnail: video.thumbnail || null,
            language: video.language || null,
            fetched_at: video.fetched_at,
        };
    }

    // The calls left to the check. A host who keeps saving new links must not
    // use up the quota. Below zero while the calls a start took on top
    // (PROGRAMME_START_CALLS) have not come back.
    programmeCallsLeft(now) {
        const back = Math.max(0, now - this.programmeCallsAt) / PROGRAMME_CHECK_CALL_MS;
        return Math.min(PROGRAMME_CHECK_CALLS, this.programmeCalls + back);
    }

    mayCallProgrammeCheck(calls, now) {
        const started = !!this.programme && now >= this.programme.startsAt;
        return this.programmeCallsLeft(now) + (started ? PROGRAMME_START_CALLS : 0) >= calls;
    }

    // The programme's share of the room's clock, once a second (tick). True
    // while a block runs: then its entries play, and the queue waits.
    tickProgramme() {
        const programme = this.programme;
        const current = this.state.currentTrack;
        const playingEntry = !!(current && current.programmeId);
        if (!programme) {
            // Deleted meanwhile, or an entry restored from before a restart.
            if (playingEntry) this.endProgrammePlayback();
            return false;
        }
        const now = Date.now();
        // A check that waited for its turn: when a call comes back, at the
        // latest when the block starts.
        if (this.programmeCheckDue(now)) {
            this.refreshProgrammeChecks().catch(err =>
                logger.error({ err }, `[Room ${this.id}] Programme check failed`));
        }
        // Until YouTube has answered, nothing says how long the entries run.
        if (this.programmeWaits(now)) {
            if (!playingEntry || current.programmeId === programme.id) return playingEntry;
            // The last entry of the block before this one: the host planned
            // this one in the second that one ended, or the server stopped
            // before the room had left it. It does not play on meanwhile.
            this.endProgrammePlayback();
            return false;
        }

        // From the start on the lengths are fixed (schedule()), also when no
        // entry has one: a block that could not be checked by then stays
        // over, and a check after a restart does not start it halfway through.
        // Not once it is so long ago that the cleanup clears them.
        if (!programme.lengths && programme.endedAt == null && now >= programme.startsAt
            && now - programme.startsAt < programmes.KEEP_MS) {
            const held = this.programmeCheckHeld();
            programme.lengths = programmes.programmeAt(programme, this.programmeChecks, now).lengths;
            this.persistProgramme();
            // No call was left even for the start: nothing is checked any more.
            if (held) this.publishProgramme();
        }
        const at = programmes.programmeAt(programme, this.programmeChecks, now);
        if (at.phase !== 'running') {
            if (playingEntry) {
                this.endProgrammePlayback();
            } else if (!this.state.programme || this.state.programme.phase !== at.phase) {
                this.publishProgramme();
            }
            // Shortly before the start: every answer older than half an hour
            // is renewed, and a video YouTube did not answer for is asked
            // again; each at most once a minute.
            if (at.phase === 'upcoming' && programme.startsAt - now <= PROGRAMME_PRECHECK_MS && !this.programmeChecking) {
                if (now - this.oldestProgrammeAnswer() > PROGRAMME_PRECHECK_FRESH_MS && now - this.programmeRenewedAt > PROGRAMME_RETRY_MS) {
                    this.programmeRenewedAt = now;
                    this.refreshProgrammeChecks({ fresh: true }).catch(err =>
                        logger.error({ err }, `[Room ${this.id}] Programme check failed`));
                } else if (this.programmeUnanswered() && now - this.programmeAskedAt > PROGRAMME_RETRY_MS) {
                    this.refreshProgrammeChecks().catch(err =>
                        logger.error({ err }, `[Room ${this.id}] Programme check failed`));
                }
            }
            return false;
        }

        const entry = at.entries[at.index];
        const item = programme.items[entry.index];
        const wanted = programmes.entryTrack(programme, entry, this.programmeChecks.get(item.videoId));
        const position = Math.max(0, Math.floor((now - wanted.startedAt) / 1000));

        // The owner paused the room: it holds still while the block goes on,
        // and playing again joins the block where it is by then. A pause in
        // the block before, which a crash brought back, does not hold this one.
        // On a video that the operator has blocked it cannot stay: the next
        // entry comes up, paused too.
        const isHeld = playingEntry && current.programmeId === programme.id && !this.state.isPlaying;
        if (isHeld && !isBlocked(current.videoId)) return true;

        if (!current || current.id !== wanted.id) {
            this.settleFailedEntry();
            // A block starts the room as the owner's Play does: the tracks
            // that failed before it count no more (setPlayingByHand).
            if (!playingEntry) this.failedTrackStreak = 0;
            this._lastProgressBroadcast = now;
            this.updateState({
                currentTrack: wanted,
                isPlaying: !isHeld,
                progress: position,
                programme: this.projectedProgramme(now),
            });
            return true;
        }
        // The same entry, its clock moved off the plan (a pause, a seek, a
        // restart): back onto it.
        if (Math.abs(current.startedAt - wanted.startedAt) > 1000 || current.duration !== wanted.duration) {
            this._lastProgressBroadcast = now;
            this.updateState({
                currentTrack: { ...current, startedAt: wanted.startedAt, start: wanted.start, end: wanted.end, duration: wanted.duration },
                progress: position,
            });
            return true;
        }
        if (position !== this.state.progress) {
            this.state.progress = position;
            if (!this._lastProgressBroadcast || now - this._lastProgressBroadcast >= 5000) {
                this._lastProgressBroadcast = now;
                this.broadcastProgress(position);
            }
        }
        return true;
    }

    // The block changes what plays: a track that could not play waits no more
    // for its move on (moveOnFromFailedTrack). An entry is over like a track
    // that is skipped (handleNextTrack), with its notice. A queue track the
    // block interrupts comes back after it and is tried again.
    settleFailedEntry() {
        const failed = this.settleFailedMove(this.state.currentTrack);
        if (!failed || !this.isProgrammePlaying()) return;
        if (failed.notice) this.tellVideoStatus(failed.notice);
        if (failed.onDrop) failed.onDrop();
    }

    // The block is over, stopped or deleted: the queue plays again, from the
    // track the block interrupted, which stayed at its head.
    endProgrammePlayback() {
        this.settleFailedEntry();
        const next = this.state.queue[0] || null;
        if (next) {
            const track = { ...next, startedAt: Date.now() };
            this.updateState({
                currentTrack: track,
                queue: [track, ...this.state.queue.slice(1)],
                progress: 0,
                programme: this.projectedProgramme(),
            });
            return;
        }
        // A room its host paused stays paused, also when it has to wait for
        // the next track.
        this.nextTrackWaits = !this.state.isPlaying;
        this.updateState({ currentTrack: null, progress: 0, isPlaying: false, programme: this.projectedProgramme() });
        if (this.state.autoRefill && this.state.history.length > 0 && !this.state.isRefilling) {
            this.populateQueueFromHistory();
        }
    }

    // The host skips the running entry, or YouTube refuses to play it: it ends
    // now, and every entry after it moves up by what was left of it.
    cutProgrammeEntry() {
        const programme = this.programme;
        const current = this.state.currentTrack;
        if (!programme || !programme.lengths || !current || current.programmeId !== programme.id) return;
        const at = programmes.programmeAt(programme, this.programmeChecks, Date.now());
        if (at.phase !== 'running') return;
        const item = programme.items[at.index];
        if (programmes.entryTrackId(programme.id, at.index, item.videoId) !== current.id) return;
        const lengths = [...programme.lengths];
        lengths[at.index] = Math.max(0, Math.floor(at.offset));
        programme.lengths = lengths;
        this.persistProgramme();
        // A paused room holds its entry (tickProgramme), but the list and the
        // time the queue opens to guests follow the cut at once.
        if (!this.state.isPlaying) this.publishProgramme();
        this.tickProgramme();
    }

    // A block that runs has its lengths fixed: what the operator blocked since
    // it began has to be taken out of them (programme.js).
    leaveOutBlocked() {
        const lengths = this.programme && programmes.lengthsWithoutBlocked(this.programme, this.programmeChecks, Date.now());
        if (!lengths) return;
        this.programme.lengths = lengths;
        this.persistProgramme();
    }

    // Takes the owner's save. Whether it is settled: refused, or held by the
    // database with the rest of the programme (persistProgramme), or
    // 'replaced' for one the room took before and runs no more. Else it
    // stays unanswered, and the tab sends it again (handleMessage).
    // `over`: the host changed the list of a block that is over and has not
    // set the next start. The room keeps the list and stays without a block.
    // `keepsStart`: the host set no start with this save, whose `startsAt` is
    // the one of the block it is for, as the tab knew it. It moves no block,
    // begins none and brings none back.
    handleProgrammeSave(ws, { id, title, startsAt, items, over = false, keepsStart = false }) {
        const fail = (code, message) => {
            if (ws.readyState === 1) ws.send(JSON.stringify({ type: "error", code, message }));
        };
        // A save the room took changes nothing when it comes again: a tab
        // sends a save again while it has no answer (WebSocketProvider), also
        // when the answer was only slow. Taken twice, it would bring back a
        // block that was stopped or deleted in between. The room knows them
        // also after it was unloaded, and after a restart the save of its
        // block by the block's id.
        if (id && (this.programmeSaves.has(id) || this.pendingSaves.has(id) || (this.programme && this.programme.id === id))) {
            // One the room no longer runs was replaced since, by a later save
            // or a delete, maybe of another device. Once the database holds
            // it or a later state (programmeSaves), that stays so, also while
            // the database refuses writes again: the answer comes at once and
            // says so, and the tab's editor goes on from the room's plan, not
            // from this one (useProgrammeDraft). A room woken after an unload
            // never showed the tab this save, so the tab cannot tell by
            // itself. Until then the save stays unanswered, as the room's own
            // changes do: a room unloaded before it writes is woken with what
            // the database holds, and takes the save when it comes again.
            if (!this.programme || this.programme.id !== id) {
                if (this.programmeUnsaved && !this.programmeSaves.has(id)) return false;
                return 'replaced';
            }
            return !this.programmeUnsaved;
        }
        if (!this.programmeAvailable()) {
            fail("PROGRAMME_UNAVAILABLE", "Only private YouTube channels can have a programme.");
            return true;
        }
        // As for a new channel (index.js CREATE_ROOM): a banned person plans
        // nothing, the rules come first, and guests read the name.
        if (moderation.isBanned(ws.user.id)) {
            fail("PROGRAMME_BANNED", moderation.bannedRefusal().message);
            return true;
        }
        if (moderation.needsTerms(ws)) {
            const refusal = moderation.termsRefusal(ws);
            fail(refusal.code, refusal.message);
            return true;
        }
        if (isObjectionable(title)) {
            fail("PROGRAMME_NAME", "This name contains a word that is not allowed on CueVote. Please choose another.");
            return true;
        }
        const now = Date.now();
        const phase = this.programme
            ? programmes.programmeAt(this.programme, this.programmeChecks, this.programmeShownAt(now)).phase
            : null;
        if (phase === 'running') {
            fail("PROGRAMME_RUNNING", "Stop the programme before you change it.");
            return true;
        }
        if (over || keepsStart) {
            // Another device of the owner deleted the list meanwhile: that
            // counts, not a change to it.
            if (!phase) return 'replaced';
            // The block of this save came and went: nothing goes in, and the
            // tab says so, also with its editor closed.
            if (keepsStart && (phase === 'ended' || (startsAt <= now && startsAt !== this.programme.startsAt))) {
                fail("PROGRAMME_OVER", "The block of this change is over.");
                return true;
            }
            // Another device moved the block or planned the next one: the
            // change goes in at that start.
            if (phase === 'upcoming') {
                over = false;
                startsAt = this.programme.startsAt;
            }
        }
        const problem = programmes.planProblem({ startsAt, items, over }, now);
        if (problem) {
            fail(problem, {
                PROGRAMME_IN_PAST: "The start lies in the past.",
                PROGRAMME_TOO_FAR: "The start lies too far ahead.",
                PROGRAMME_BAD_CUT: "An entry ends before it starts.",
            }[problem]);
            return true;
        }
        // The check asks for the host's country: a video may be blocked there.
        const region = ws.country || (this.programme && this.programme.region) || null;
        if (this.programme && this.programme.region !== region) this.programmeChecks.clear();
        const before = this.programme;
        this.programme = {
            // The id the save carries: a stop or a delete can name it.
            id: id || crypto.randomUUID(),
            title: title.trim(),
            startsAt,
            items: items.map(({ videoId, start, end }) => ({ videoId, start, end: end != null ? end : null })),
            lengths: null,
            endedAt: over ? Math.min(now, startsAt - 1) : null, // programmes.isUnplanned
            region,
        };
        // The same start saved again, while the block still comes, is no new one.
        if (!before || before.lengths || before.endedAt != null || before.startsAt !== startsAt) this.programmeStartSetAt = now;
        this.pendingSaves.add(this.programme.id);
        if (this.pendingSaves.size > PROGRAMME_SAVES_KEPT) this.pendingSaves.delete(this.pendingSaves.values().next().value);
        // Answers only for this list: the map never grows past it.
        const wanted = new Set(this.programme.items.map(item => item.videoId));
        for (const id of [...this.programmeChecks.keys()]) {
            if (!wanted.has(id)) this.programmeChecks.delete(id);
        }
        this.persistProgramme();
        this.programmeChecked = this.programme.items.every(item => this.programmeChecks.has(item.videoId));
        this.refreshProgrammeChecks().catch(err =>
            logger.error({ err }, `[Room ${this.id}] Programme check failed`));
        // After the check began: a block that waits for it at its start shows
        // as coming, not as over or running (programmeShownAt).
        this.publishProgramme();
        return !this.programmeUnsaved;
    }

    // Keeps the id of a save the database holds, or a later state of the
    // programme, past this instance (takenSaves).
    rememberSave(id) {
        const saves = this.programmeSaves;
        saves.add(id);
        if (saves.size > PROGRAMME_SAVES_KEPT) saves.delete(saves.values().next().value);
        takenSaves.delete(this.id);
        takenSaves.set(this.id, saves);
        if (takenSaves.size > ROOMS_WITH_SAVES_KEPT) takenSaves.delete(takenSaves.keys().next().value);
    }

    // Forgets the save ids of the rooms that are gone: deleted by the admin,
    // with their owner's account, or as empty rooms by the daily cleanup.
    // index.js asks every few minutes; `exists` says whether a room is still
    // there.
    static forgetDeletedRooms(exists) {
        for (const id of [...takenSaves.keys()]) {
            if (!exists(id)) takenSaves.delete(id);
        }
    }

    // Whether a stop or a delete is meant for the room's block. It names the
    // block the tab showed, and the tab's own saves the room had not shown it
    // yet: one of them may be the block by now, also after a restart, as a
    // block keeps the id its save carried. A stop or a delete that waited out
    // a dead connection so hits no block another device planned meanwhile.
    isProgrammeTarget({ id, saves }) {
        if (!this.programme) return false;
        return this.programme.id === id || (Array.isArray(saves) && saves.includes(this.programme.id));
    }

    // The operator stops the programme, or bans its host (moderation.js): the
    // block that runs or is still to come ends, and the host keeps the list.
    // Returns whether there was one.
    stopProgramme() {
        if (!this.programme) return false;
        const now = this.programmeShownAt(Date.now());
        if (programmes.programmeAt(this.programme, this.programmeChecks, now).phase === 'ended') return false;
        this.handleProgrammeStop();
        return true;
    }

    handleProgrammeStop() {
        if (!this.programme || this.programme.endedAt != null) return;
        this.programme = { ...this.programme, endedAt: Date.now() };
        this.persistProgramme();
        if (this.isProgrammePlaying()) this.endProgrammePlayback();
        else this.publishProgramme();
    }

    handleProgrammeDelete() {
        if (!this.programme) return;
        this.programme = null;
        this.programmeChecks.clear();
        this.programmeChecked = false;
        this.persistProgramme();
        if (this.isProgrammePlaying()) this.endProgrammePlayback();
        else this.publishProgramme();
    }

    // Look a video up among the tracks this room actually holds. Used to keep
    // FETCH_SUGGESTIONS from being a free-form YouTube search.
    findRoomTrack(videoId) {
        const pools = [
            this.state.currentTrack ? [this.state.currentTrack] : [],
            this.state.queue,
            this.state.history,
            this.state.pendingSuggestions,
        ];
        for (const pool of pools) {
            const hit = Array.isArray(pool) && pool.find(t => t && t.videoId === videoId);
            if (hit) return hit;
        }
        return null;
    }

    // Of the videos stored as similar to this one, those that may play here
    // (video-rules.js). The page plays one as a preview before anybody suggests
    // it. The others leave the stored list, so that the next one who opens it
    // does not ask YouTube again; what it gave no answer about stays there.
    // Title and artist come from that check as well: the search, which the list
    // is from, writes them for a web page ("&#39;" for an apostrophe).
    async thatMayPlay(videoId, results) {
        const known = new Map(results.map((result) => [result.videoId, videoWithTitle(result.videoId)]));
        const found = await this.checkVideoAvailability([...known.keys()].filter((id) => !known.get(id)));
        const kept = results.filter((result) => known.get(result.videoId) || found.has(result.videoId));
        if (kept.length < results.length) db.trimRelatedVideos(videoId, kept);
        // One may have been blocked while YouTube was asked about the others.
        return kept.flatMap((result) => {
            const video = !isBlocked(result.videoId) && (known.get(result.videoId) || found.get(result.videoId));
            return video ? [{ ...result, title: video.title, artist: video.artist }] : [];
        });
    }

    async handleFetchSuggestions(ws, { videoId }) {
        if (!videoId) return;
        // "More from this artist" is a YouTube search; Apple rooms do not offer it.
        if (this.metadata.provider === 'apple') return;

        // The scarcest call in the room: a cache miss is a Search, out of a pot
        // of 100 a day for the whole service (youtube-quota.js). Suggesting and
        // voting were opened to guests deliberately; this was not, and
        // `!ws.user` stopped meaning "signed in" the moment guests got an
        // identity.
        if (!guest.hasAccount(ws)) {
            ws.send(JSON.stringify({ type: "error", code: "ACCOUNT_REQUIRED", message: "You must be logged in to fetch suggestions." }));
            return;
        }
        // Nor may a banned person take from that pot: they can suggest nothing.
        if (moderation.isBanned(ws.user.id)) {
            const { code, message } = moderation.bannedRefusal();
            ws.send(JSON.stringify({ type: "error", code, message }));
            return;
        }

        // Title and artist come from the server, never from the payload. The
        // client used to supply both the cache key AND the search term, which
        // let anyone write an arbitrary result list under a popular track's id —
        // platform-wide, for as long as the cache lives, and from there into
        // real queues via autoRefill. Resolving against the room's own tracks
        // (falling back to the videos table for one that just rotated out) pins
        // the search to metadata we already hold for that exact id.
        // Either may be without its title (daily cleanup, cacheSearchTerm).
        const known = [this.findRoomTrack(videoId), db.getVideo(videoId)].find((video) => video && video.title);
        if (!known) {
            ws.send(JSON.stringify({ type: "error", message: "Unknown video." }));
            return;
        }
        const { title, artist } = known;

        try {
            // 1. Check Cache
            const cached = db.getRelatedVideos(videoId);
            if (cached) {
                const age = Math.floor(Date.now() / 1000) - cached.fetched_at;
                if (age <= MAX_METADATA_AGE_S) {
                    const suggestions = await this.thatMayPlay(videoId, cached.data);
                    if (this.destroyed) return;
                    ws.send(JSON.stringify({ type: "SUGGESTION_RESULT", payload: { sourceVideoId: videoId, suggestions } }));
                    return;
                }
            }

            if (!this.apiKey) {
                ws.send(JSON.stringify({ type: "error", message: "Suggestions unavailable (No API Key)." }));
                return;
            }

            const quota = youtubeQuota.startSearch(ws.user.id);
            if (!quota.ok) {
                ws.send(JSON.stringify(searchRefusal(quota, { forSuggestion: false })));
                return;
            }

            // 2. Fetch from API (Search by keyword)
            // Strategy: Search for the ARTIST to get "More from this artist".
            //Searching for "Title + Artist" mostly returns covers/versions of the same video.
            let query = "";
            if (artist && artist.toLowerCase() !== "unknown artist") {
                query = artist; // Best for variety (other videos by same artist)
            } else {
                query = title; // Fallback
            }

            const apiUrl = `https://www.googleapis.com/youtube/v3/search?part=snippet&q=${encodeURIComponent(query)}&type=video&videoCategoryId=10&maxResults=6&key=${this.apiKey}`;
            logger.info(`[Suggestions] Searching for videos like ${videoId}.`);

            const response = await fetch(apiUrl, {
                headers: { 'Referer': process.env.URL || 'https://cuevote.com' },
                signal: AbortSignal.timeout(YOUTUBE_TIMEOUT_MS),
            });
            const data = await response.json();
            if (this.destroyed) return;
            logger.info("[Suggestions] YouTube Response: items:", data.items?.length ?? 0);
            if (isQuotaExceeded(data)) {
                youtubeQuota.searchesRanOut();
                ws.send(JSON.stringify(searchRefusal({ reason: 'paused' }, { forSuggestion: false })));
                return;
            }

            if (data.items) {
                const results = data.items
                    .filter(item => item.id.videoId !== videoId) // Exclude self
                    .map(item => ({
                        videoId: item.id.videoId,
                        title: item.snippet.title,
                        artist: item.snippet.channelTitle,
                        thumbnail: thumbnailOf(item.snippet)
                    }));

                // Save to Cache
                db.saveRelatedVideos(videoId, results);

                // Send to Client
                const suggestions = await this.thatMayPlay(videoId, results);
                if (this.destroyed) return;
                ws.send(JSON.stringify({ type: "SUGGESTION_RESULT", payload: { sourceVideoId: videoId, suggestions } }));
            } else {
                logger.error("[Suggestions] No items found in response (pageInfo: %j)", data?.pageInfo);
                ws.send(JSON.stringify({ type: "error", message: "No suggestions found." }));
            }
        } catch (e) {
            logger.error("Manual Fetch Error:", e);
            if (this.destroyed) return;
            ws.send(JSON.stringify({ type: "error", message: "Failed to fetch suggestions." }));
        }
    }

    async handleSuggestSong(ws, payload) {
        const access = this.canParticipate(ws);
        if (!access.ok) {
            ws.send(JSON.stringify({ type: "error", code: access.code, message: access.message }));
            return;
        }
        // The rules come first: the page shows them on TERMS_REQUIRED.
        if (moderation.needsTerms(ws)) {
            const refusal = moderation.termsRefusal(ws);
            ws.send(JSON.stringify({ type: "error", code: refusal.code, message: refusal.message }));
            return;
        }
        // Who suggests, and for an account since when it exists. Once YouTube
        // or Apple has answered, the suggestion goes on only while the socket
        // still speaks for them.
        const who = suggester(ws);
        const userId = who.id; // Trust server-side user object

        const isUserOwner = isOwner(this, ws);
        const canBypass = isUserOwner && this.state.ownerBypass;

        if (!this.state.suggestionsEnabled && !canBypass) {
            ws.send(JSON.stringify({ type: "error", message: "Suggestions are currently disabled by the room owner." }));
            return;
        }

        // While a block runs, guests add titles only in its last minutes; the
        // owner always can. The client shows the time from the programme.
        const closedUntil = isUserOwner ? null : this.queueClosedUntil();
        if (closedUntil != null) {
            ws.send(JSON.stringify({ type: "error", code: "QUEUE_OPENS_LATER", opensAt: closedUntil, message: "Guests can suggest songs again shortly before the programme block ends." }));
            return;
        }

        const { query, otherVersion: wantsOther = false } = payload; // Moved up for title check

        // The duplicate check compares titles, not video ids, so the same song
        // re-uploaded under a different id still counts as a repeat. It cannot
        // run here: the title only exists once the video has been resolved, so
        // it happens after that step and before anything joins the queue.

        // A low-scored track to drop when the queue is full. Kept by id, not by
        // index: the lookup below awaits, and the queue can move meanwhile.
        let trackToReplaceId = null;

        // Check Max Queue Size
        if (this.state.maxQueueSize > 0 && !canBypass && this.state.queue.length >= this.state.maxQueueSize) {
            // Smart Replacement: Look for worst video (score < 0) to replace ONLY IF ENABLED
            if (this.state.smartQueue) {
                // Skip index 0 (current track)
                const upcomingQueue = this.state.queue.slice(1);
                let worstTrackIndex = -1;
                let minScore = 0; // Must be strictly less than 0 to be considered

                upcomingQueue.forEach((track, index) => {
                    const score = track.score || 0;
                    if (score < 0) {
                        if (worstTrackIndex === -1 || score < minScore) {
                            minScore = score;
                            worstTrackIndex = index + 1; // Adjust for slice offset
                        }
                    }
                });

                if (worstTrackIndex !== -1) {
                    // Found a bad video to replace, mark it for removal later
                    trackToReplaceId = this.state.queue[worstTrackIndex].id;
                } else {
                    ws.send(JSON.stringify({ type: "error", message: `Queue is full. Max size is ${this.state.maxQueueSize}.` }));
                    return;
                }
            } else {
                ws.send(JSON.stringify({ type: "error", message: `Queue is full. Max size is ${this.state.maxQueueSize}.` }));
                return;
            }
        }

        // Rate Limiting (5 seconds) - Bypass for owner, and for whoever takes up
        // the offer of another version that came with the last refusal.
        const now = Date.now();
        const takesOffer = wantsOther && query === ws.otherVersionOffer;
        ws.otherVersionOffer = null;
        if (!canBypass && !takesOffer && ws.lastSuggestionTime && (now - ws.lastSuggestionTime < 5000)) {
            ws.send(JSON.stringify({ type: "error", message: "Please wait before suggesting another video." }));
            return;
        }
        // A suggestion turned away for the YouTube quota below gives this back,
        // so the guest can paste a link straight away.
        const previousSuggestionTime = ws.lastSuggestionTime;
        ws.lastSuggestionTime = now;

        // Apple Music rooms resolve suggestions in Apple's catalog, never on YouTube.
        if (this.metadata.provider === 'apple') {
            const appleTrack = await this.resolveAppleSuggestion(ws, query, canBypass, who);
            if (appleTrack) this.queueSuggestion(ws, appleTrack, { canBypass, isUserOwner, trackToReplaceId });
            return;
        }

        // const { query } = payload; // Already destructured above
        let videoId = null;
        // What else a search found, in case the first may not play here.
        let hits = [];
        // The video in whose place another version of its song goes in, and why
        // that one may not play here. The page says so. YouTube gave the reason,
        // so it has a date, as a title has: { videoId, code, fetched_at }.
        let versionOf = null;
        const isBanned = () => {
            if (!this.state.bannedVideos.some(b => b.videoId === videoId)) return false;
            ws.send(JSON.stringify({ type: "error", message: "This video has been banned from this channel." }));
            return true;
        };

        // 1. Resolve Video ID (URL or Search)
        const urlMatch = query.match(/(?:youtube\.com\/(?:[^/]+\/.+\/|(?:v|e(?:mbed)?|shorts|live)\/|.*[?&]v=)|youtu\.be\/)([^"&?/\s]{11})/);

        if (urlMatch) {
            videoId = urlMatch[1];
            if (wantsOther && this.apiKey) {
                if (isBanned()) return;
                const found = await this.findOtherVersion(ws, who, videoId);
                if (!found) return;
                if (found.refusal) {
                    // "Please try again in 2 seconds": the five are over by then, too.
                    const { retryAfter = 5 } = found.refusal;
                    ws.lastSuggestionTime = now - Math.max(0, 5 - retryAfter) * 1000;
                    return ws.send(JSON.stringify({ type: "error", ...found.refusal }));
                }
                if (found.code) versionOf = { videoId, code: found.code, fetched_at: unixNow() };
                videoId = found.videoId;
            }
        } else {
            // Check Search Cache
            const cachedSearchId = db.getSearchTermVideo(query);
            if (cachedSearchId && !isBlocked(cachedSearchId)) {
                logger.info(`[Search Cache] Hit for "${query}" -> ${cachedSearchId}`);
                videoId = cachedSearchId;
            } else if (this.apiKey) {
                if (this.hasEnoughWaiting(ws)) return;
                const quota = youtubeQuota.startSearch(userId);
                if (!quota.ok) {
                    ws.lastSuggestionTime = previousSuggestionTime;
                    ws.send(JSON.stringify(searchRefusal(quota, { forSuggestion: true })));
                    return;
                }
                // Search via API
                try {
                    // One of the first five is meant. The rest costs no more, and may
                    // hold the same song in another upload.
                    const searchUrl = `https://www.googleapis.com/youtube/v3/search?part=snippet&q=${encodeURIComponent(query)}&type=video&maxResults=25&key=${this.apiKey}`;
                    const searchRes = await fetch(searchUrl, {
                        headers: {
                            'Referer': process.env.URL || 'https://cuevote.com'
                        },
                        signal: AbortSignal.timeout(YOUTUBE_TIMEOUT_MS),
                    });
                    const searchData = await searchRes.json();
                    // An empty quota holds for everyone, whoever asked.
                    const ranOut = isQuotaExceeded(searchData);
                    if (ranOut) youtubeQuota.searchesRanOut();
                    if (this.destroyed) return;
                    if (!speaksFor(ws, who)) return endSuggestion(ws);
                    if (ranOut) {
                        ws.lastSuggestionTime = previousSuggestionTime;
                        ws.send(JSON.stringify(searchRefusal({ reason: 'paused' }, { forSuggestion: true })));
                        return;
                    }

                    if (searchData.items && searchData.items.length > 0) {
                        // Find first non-livestream that nobody blocked
                        const validVideo = searchData.items.slice(0, 5).find(item => item.snippet && item.snippet.liveBroadcastContent === 'none' && !isBlocked(item.id.videoId));

                        if (validVideo) {
                            videoId = validVideo.id.videoId;
                            db.cacheSearchTerm(query, videoId);
                            hits = searchData.items.map(item => item.id.videoId).filter(id => id !== videoId);
                        } else {
                            videoId = searchData.items[0].id.videoId;
                        }
                    }
                } catch (err) {
                    logger.error("Search failed:", err);
                }
            }
        }

        // Destroyed during a search that failed: nobody to answer.
        if (this.destroyed) return;
        if (!videoId) {
            ws.send(JSON.stringify({ type: "error", message: "Could not find video." }));
            return;
        }

        // 2. Fetch Details & Validate
        let track = null;

        // Check if banned before anything else
        if (isBlocked(videoId)) {
            ws.send(JSON.stringify({ type: "error", ...REFUSALS.blocked }));
            return;
        }
        const versions = urlMatch ? [] : [videoLink(videoId), versionTerm(videoId, query)].map(term => db.getSearchTermVideo(term));
        if (isBanned() || this.hasEnoughWaiting(ws, videoId, ...versions)) return;

        // Check Video DB Cache
        const cachedVideo = videoWithTitle(videoId);
        if (cachedVideo) {
            logger.info(`[Video Cache] Hit for ${videoId} (Fresh)`);

            // Validate Cached Data against Room Rules
            // Max Duration
            if (this.state.maxDuration > 0 && !canBypass && cachedVideo.duration > this.state.maxDuration) {
                const maxMinutes = Math.floor(this.state.maxDuration / 60);
                ws.send(JSON.stringify({ type: "error", message: `Video is too long. Max duration is ${maxMinutes} minutes.` }));
                return;
            }
            // Music Only
            if (this.state.musicOnly && cachedVideo.category_id !== '10') {
                ws.send(JSON.stringify({ type: "error", message: "Only music videos are allowed in this channel." }));
                return;
            }

            track = {
                id: crypto.randomUUID(),
                videoId: cachedVideo.id,
                title: cachedVideo.title,
                artist: cachedVideo.artist,
                thumbnail: cachedVideo.thumbnail,
                duration: cachedVideo.duration,
                score: 0,
                voters: {},
                suggestedBy: userId,
                suggestedByUsername: publicName(ws.user),
                suggestedByIsGuest: !!ws.user.isGuest,
                suggestedByGuestTag: ws.user.guestTag,
                language: cachedVideo.language, // Restore language from cache
                fetched_at: cachedVideo.fetched_at
            };

        } else if (this.apiKey) {
            // Words that were just searched for are kept, unless the first hit may
            // not play here and nobody has looked at the others.
            let isLeftOpen = false;
            try {
                youtubeQuota.startLookup();
                const apiUrl = `https://www.googleapis.com/youtube/v3/videos?id=${videoId}&part=contentDetails,snippet,status&key=${this.apiKey}`;
                const response = await fetch(apiUrl, {
                    headers: {
                        'Referer': process.env.URL || 'https://cuevote.com'
                    },
                    signal: AbortSignal.timeout(YOUTUBE_TIMEOUT_MS),
                });
                const data = await response.json();
                noteRefusedLookup(data);
                let [videoData] = data.items || [];
                // Videos that play in no channel (video-rules.js)
                const refusal = videoData && refusalOf(videoData);
                const replaceable = refusal && mayHaveOther(videoData, refusal);
                isLeftOpen = replaceable && hits.length > 0;
                if (this.destroyed) return;
                if (!speaksFor(ws, who)) return endSuggestion(ws);

                if (videoData) {
                    if (refusal) {
                        db.refuseVideo(videoId);
                        // Words ask for a song, not for this very video: the
                        // version known for it will do, or one of the other hits.
                        let other = null;
                        if (replaceable && !urlMatch) {
                            const inTime = AbortSignal.timeout(Math.max(0, now + SUGGESTION_TIMEOUT_MS - Date.now()));
                            try {
                                // For these words alone: what somebody typed decides
                                // nothing for whoever has the link.
                                const term = versionTerm(videoId, query);
                                const kept = await this.keptVersion(videoId, inTime) || await this.keptVersion(videoId, inTime, term);
                                other = kept ? kept.version : await this.otherVersionAmong(videoData, hits, inTime);
                                isLeftOpen = false;
                                // As long as the words, also if the link knew it: that may end before they do.
                                if (other && (hits.length > 0 || !db.getSearchTermVideo(term))) db.cacheSearchTerm(term, other.id);
                            } catch (err) {
                                logger.error({ err }, "Other hits of the search not checked");
                            }
                            if (this.destroyed) return;
                            if (!speaksFor(ws, who)) return endSuggestion(ws);
                        }
                        if (!other) {
                            const answer = { type: "error", ...REFUSALS[refusal] };
                            // Nothing to offer once a search has found none (findOtherVersion).
                            const isKnownToHaveNone = db.getSearchTermVideo(videoLink(videoId)) === videoId;
                            if (replaceable && !isKnownToHaveNone) answer.otherVersionOf = ws.otherVersionOffer = videoLink(videoId);
                            ws.send(JSON.stringify(answer));
                            return;
                        }
                        versionOf = { videoId, code: REFUSALS[refusal].code, fetched_at: unixNow() };
                        videoData = other;
                        videoId = other.id;
                        if (isBanned()) return;
                    }

                    const durationInSeconds = parseDuration(videoData.contentDetails.duration);

                    // Max Duration Check
                    if (this.state.maxDuration > 0 && !canBypass && durationInSeconds > this.state.maxDuration) {
                        const maxMinutes = Math.floor(this.state.maxDuration / 60);
                        ws.send(JSON.stringify({ type: "error", message: `Video is too long. Max duration is ${maxMinutes} minutes.` }));
                        return;
                    }

                    // Music Only Check
                    if (this.state.musicOnly) {
                        const categoryId = videoData.snippet.categoryId;
                        if (categoryId !== '10') { // 10 is Music
                            ws.send(JSON.stringify({ type: "error", message: "Only music videos are allowed in this channel." }));
                            return;
                        }
                    }

                    track = {
                        id: crypto.randomUUID(),
                        videoId: videoId,
                        title: videoData.snippet.title,
                        artist: videoData.snippet.channelTitle,
                        thumbnail: thumbnailOf(videoData.snippet),
                        duration: durationInSeconds,
                        score: 0,
                        voters: {},
                        suggestedBy: userId,
                        suggestedByUsername: publicName(ws.user),
                        suggestedByIsGuest: !!ws.user.isGuest,
                        suggestedByGuestTag: ws.user.guestTag,
                        language: videoData.snippet.defaultAudioLanguage || videoData.snippet.defaultLanguage,
                        fetched_at: unixNow()
                    };

                    // Cache to DB
                    db.upsertVideo({
                        id: videoId,
                        title: track.title,
                        artist: track.artist,
                        thumbnail: track.thumbnail,
                        duration: track.duration,
                        category_id: videoData.snippet.categoryId,
                        language: track.language
                    });
                } else {
                    // Gone: the same words may find another one.
                    if (data.items) db.forgetSearchTerm(query);
                    logger.info(`[DEBUG API] Video Details Response Missing Items. Status: ${response.status}. Error: ${data.error?.message || 'no items'}.`);
                }
            } catch (apiError) {
                logger.error("YouTube API Check failed:", apiError);
            } finally {
                if (isLeftOpen) db.forgetSearchTerm(query);
            }
        }

        // Destroyed during a lookup that failed: nobody to answer.
        if (this.destroyed) return;
        // A video id that resolved to no metadata: no API key, a quota refusal,
        // or a video that is gone. Reject rather than queue something unverified.
        if (!track) {
            ws.send(JSON.stringify({ type: "error", message: "Server could not verify video details." }));
            return;
        }
        // Added once more from the library, it still is another version.
        versionOf ??= this.state.history.findLast((played) => played.videoId === videoId)?.versionOf;
        if (versionOf) track.versionOf = versionOf;

        this.queueSuggestion(ws, track, { canBypass, isUserOwner, trackToReplaceId });
    }

    // What YouTube says about these videos: items of videos.list, in this order.
    async askAboutVideos(videoIds, signal) {
        youtubeQuota.startLookup();
        const { items, error } = await askYouTube(this.apiKey, 'videos', { id: videoIds.join(','), part: 'contentDetails,snippet,status' }, signal);
        noteRefusedLookup({ error });
        if (!items) throw new Error(error?.message || 'no items');
        return items.sort((a, b) => videoIds.indexOf(a.id) - videoIds.indexOf(b.id));
    }

    // The one of these videos that is the song of `video` and plays here
    // (other-version.js), or null.
    async otherVersionAmong(video, videoIds, signal) {
        if (videoIds.length === 0) return null;
        const items = await this.askAboutVideos(videoIds, signal);
        // YouTube has just found them, so this is no answer.
        if (items.length === 0) throw new Error('nothing about any of the videos');
        return otherVersion(video, items);
    }

    // The other version that is known for a video (findOtherVersion), or for
    // words that mean it (versionTerm): { version, video }, as items of
    // videos.list. If it is gone, or plays here no longer, it is forgotten.
    async keptVersion(videoId, signal, term = videoLink(videoId)) {
        const known = db.getSearchTermVideo(term);
        if (!known || known === videoId) return null;
        const items = await this.askAboutVideos([known, videoId], signal);
        const version = items.find(item => item.id === known);
        if (version && !refusalOf(version)) return { version, video: items.find(item => item.id === videoId) };
        db.refuseVideo(known);
        db.forgetSearchTerm(term);
        return null;
    }

    // Looks for another version of a video that YouTube shows only on its own
    // site: { videoId, code } with the reason why it may not play here, or
    // { refusal } with the answer to give. null once there is nobody to answer
    // any more. `video` is an item of videos.list, for whoever knows already
    // that it may have one (mayHaveOther).
    //
    // It takes a search, and those are scarce (youtube-quota.js). So the search
    // cache keeps what came of it for every room, under the video's link, which
    // no words are: the other version, or the video itself if there is none.
    async findOtherVersion(ws, who, videoId, video = null) {
        const none = { refusal: { code: "NO_OTHER_VERSION", message: "No other version was found that plays here." } };
        if (isBlocked(videoId)) return { refusal: REFUSALS.blocked };
        const known = db.getSearchTermVideo(videoLink(videoId));
        if (known === videoId) return none;
        if (this.hasEnoughWaiting(ws, videoId, known)) return null;

        const listens = () => {
            if (this.destroyed) return false;
            if (speaksFor(ws, who)) return true;
            endSuggestion(ws);
            return false;
        };
        const signal = AbortSignal.timeout(YOUTUBE_TIMEOUT_MS);
        const plays = (item) => item && !refusalOf(item);
        const codeOf = (item) => (item && mayHaveOther(item) ? REFUSALS[refusalOf(item)].code : null);
        try {
            const kept = await this.keptVersion(videoId, signal);
            if (!listens()) return null;
            // It plays by now: the suggestion goes on with it. A plan goes by its own check.
            if (!video && plays(kept?.video)) return { videoId };
            if (kept) return { videoId: kept.version.id, code: codeOf(kept.video) };
            if (!video) {
                [video] = await this.askAboutVideos([videoId], signal);
                if (!listens()) return null;
                // Also if it is gone.
                if (!video || plays(video)) return { videoId };
                if (!mayHaveOther(video)) return none;
            }

            // The room may know the video itself, but not what a search finds.
            if (this.hasEnoughWaiting(ws)) return null;
            const quota = youtubeQuota.startSearch(who.id);
            if (!quota.ok) return { refusal: searchRefusal(quota, { forSuggestion: true, hasLink: true }) };
            // YouTube's own channels for artists are called "Rihanna - Topic".
            const found = await askYouTube(this.apiKey, 'search', {
                part: 'snippet', q: `${songSearch(video)} topic`, type: 'video', videoCategoryId: MUSIC, maxResults: 25,
            }, signal);
            if (isQuotaExceeded(found)) {
                youtubeQuota.searchesRanOut();
                return listens() ? { refusal: searchRefusal({ reason: 'paused' }, { forSuggestion: true, hasLink: true }) } : null;
            }
            if (!found.items) throw new Error(found.error?.message || 'no items');

            const other = await this.otherVersionAmong(video, found.items.map(item => item.id.videoId), signal);
            // An answer without any video says nothing about this one. "None" is kept
            // for a week: the sound may come later, or was missing from the answer.
            if (other) db.cacheSearchTerm(videoLink(videoId), other.id);
            else if (found.items.length > 0) db.cacheSearchTerm(videoLink(videoId), videoId, 7);
            if (!listens()) return null;
            return other ? { videoId: other.id, code: codeOf(video) } : none;
        } catch (err) {
            logger.error({ err }, "Search for another version failed");
            return listens() ? { refusal: { message: "Server could not verify video details." } } : null;
        }
    }

    // The host plans with a music video that YouTube shows only on its own
    // site: the editor puts the other version in its place. The plan's check
    // mostly knows the video, so YouTube is not asked about it again.
    async handleProgrammeOtherVersion(ws, videoId) {
        if (!this.apiKey || !this.programmeAvailable()) return;
        const answer = (found) => ws.send(JSON.stringify({ type: "OTHER_VERSION", payload: { of: videoId, videoId: found.videoId, refusal: found.refusal } }));
        // A banned person plans nothing (handleProgrammeSave), so no search
        // is spent on them.
        if (moderation.isBanned(ws.user.id)) {
            const { code, message } = moderation.bannedRefusal();
            answer({ refusal: { code, message } });
            return;
        }
        const { mayHaveOther: offered, title, artist, channelId, duration } = this.programmeChecks.get(videoId) || {};
        const video = offered ? { id: videoId, snippet: { title, channelTitle: artist, channelId }, contentDetails: { duration: `PT${duration}S` } } : null;
        const found = await this.findOtherVersion(ws, suggester(ws), videoId, video);
        if (found) answer(found);
    }

    // Finds what a suggestion in an Apple Music room means: a music.apple.com
    // link, or a search in the host's country that prefers the original music
    // video (bestMatch). Sends the error itself and returns null when there is
    // nothing to queue, also when the socket no longer speaks for `who`. A room
    // destroyed during the lookup sends nothing.
    async resolveAppleSuggestion(ws, query, canBypass, who) {
        const fail = (message, code) => {
            if (this.destroyed) return null;
            ws.send(JSON.stringify(code ? { type: "error", code, message } : { type: "error", message }));
            return null;
        };
        const storefront = this.metadata.apple_storefront;
        if (!appleCatalog) return fail("Apple Music is not available on this server.", "APPLE_MUSIC_UNAVAILABLE");
        if (!storefront) return fail("The host has to connect Apple Music first.", "APPLE_MUSIC_NOT_CONNECTED");
        const isBanned = (key) => this.state.bannedVideos.some(b => b.videoId === key);

        let found = null;
        try {
            const link = parseAppleMusicLink(query);
            if (link) {
                const key = appleTrackKey(link.kind, link.id);
                if (isBanned(key)) return fail("This video has been banned from this channel.");
                found = (await appleCatalog.lookup(storefront, [key])).get(key) || null;
                if (this.destroyed) return null;
                // A link from another country may carry an id the host's
                // storefront files the same recording under another one.
                if (!found) found = (await appleCatalog.equivalents(storefront, [key])).get(key) || null;
                if (!found) return fail("This title is not available on Apple Music in the host's country.", "APPLE_MUSIC_NOT_IN_STOREFRONT");
            } else if (isAppleMusicPage(query)) {
                return fail("Paste a link to a single song or music video, or search by name.", "APPLE_MUSIC_LINK_UNSUPPORTED");
            } else if (looksLikeLink(query) || /(?:youtube\.com|youtu\.be)\//i.test(query)) {
                // Searching a Spotify or YouTube link as text found some
                // unrelated song (14.11.2026).
                return fail("This channel plays Apple Music. Paste a music.apple.com link or search by name.", "APPLE_MUSIC_ROOM");
            } else {
                // Ten of each: the original is often not among Apple's first few.
                found = bestMatch(query, await appleCatalog.search(storefront, query, { limit: 10 }));
                if (!found) return fail("Could not find this on Apple Music.", "APPLE_MUSIC_NOT_FOUND");
            }
        } catch (e) {
            logger.error(`[Room ${this.id}] Apple Music catalog: ${e && e.code} ${e && e.message}`);
            return fail("Apple Music did not answer. Please try again.", "APPLE_MUSIC_CATALOG_ERROR");
        }
        if (this.destroyed) return null;
        if (!speaksFor(ws, who)) { endSuggestion(ws); return null; }

        if (isBanned(found.videoId)) return fail("This video has been banned from this channel.");
        if (this.state.maxDuration > 0 && !canBypass && found.duration > this.state.maxDuration) {
            const maxMinutes = Math.floor(this.state.maxDuration / 60);
            return fail(`Video is too long. Max duration is ${maxMinutes} minutes.`);
        }

        return {
            id: crypto.randomUUID(),
            videoId: found.videoId,
            title: found.title,
            artist: found.artist,
            thumbnail: found.thumbnail,
            duration: found.duration,
            score: 0,
            voters: {},
            suggestedBy: ws.user.id,
            suggestedByUsername: publicName(ws.user),
            suggestedByIsGuest: !!ws.user.isGuest,
            suggestedByGuestTag: ws.user.guestTag,
            fetched_at: unixNow(),
        };
    }

    // The owner and whom they block, as for a viewer (viewerOf). The owner is
    // not shown what these suggest (projectState), so nobody decides on it: it
    // must neither fill the list of what waits, nor keep somebody else's
    // suggestion of the same video out.
    ownerAsViewer() {
        const id = this.metadata.owner_id;
        const blocks = new Set(db.listBlocks(id).map((b) => b.blocked_id));
        return { id, blocks, blockedTags: guest.tagsOf(blocks) };
    }

    // What the owner is shown of the suggestions that wait. An open page of
    // theirs hides one more: the account of a guest they block who has signed
    // in since (moderation.guestSignedIn). One in the lobby goes on hiding it
    // when it comes in. With no page open, nothing does.
    shownToOwner(pending, owner) {
        const pages = moderation.socketsOf(owner.id).map(viewerOf);
        return pending.filter((t) => !isBlockedBy(t, owner) && (pages.length === 0 || pages.some((page) => !isBlockedBy(t, page))));
    }

    // Whether whoever suggests has as many waiting as one person may, and tells
    // them so. The owner may have any number, and a video approved before does
    // not wait. `videoIds` are all it may come to, none while only YouTube could
    // tell. What waits already gets the same answer: it is not theirs to know.
    hasEnoughWaiting(ws, ...videoIds) {
        const { suggestionMode, autoApproveKnown, pendingSuggestions } = this.state;
        if (suggestionMode !== 'manual' || isOwner(this, ws) || (autoApproveKnown && videoIds.some(id => this.knownVideos.has(id)))) return false;
        // Somebody the owner blocks hears it at the same point as everybody,
        // though nothing of theirs waits.
        if (this.notKept.has(ws.user.id) && !this.ownerAsViewer().blocks.has(ws.user.id)) this.notKept.delete(ws.user.id);
        const notKept = this.notKept.get(ws.user.id)?.size ?? 0;
        if (pendingSuggestions.filter(t => t.suggestedBy === ws.user.id).length + notKept < MAX_PER_PERSON) return false;
        ws.send(JSON.stringify({ type: "error", message: `You already have ${MAX_PER_PERSON} suggestions waiting. Please wait until the host has looked at them.` }));
        return true;
    }

    // What every suggestion goes through once it is resolved, whatever the
    // provider: the duplicate check, smart replacement, manual review, the queue.
    queueSuggestion(ws, track, { canBypass, isUserOwner, trackToReplaceId }) {
        // The lookup before this waited for YouTube or Apple. Meanwhile the
        // person may have been banned or taken out of this channel, after
        // their entries were cleared. Then nothing joins the queue. Whoever
        // only left, or closed the page, still gets their song.
        const access = this.canParticipate(ws);
        if (!access.ok) {
            ws.send(JSON.stringify({ type: "error", code: access.code, message: access.message }));
            return;
        }
        if (this.isShutOut(track.suggestedBy)) return; // ejectUser told them
        // A song of Apple Music: which one it is, only the lookup said.
        if (isBlocked(track.videoId)) {
            ws.send(JSON.stringify({ type: "error", ...REFUSALS.blocked }));
            return;
        }
        // Duplicate Title Check (After we have track details)
        if (track.title && this.state.duplicateCooldown > 0 && !canBypass) {
            const cooldown = this.state.duplicateCooldown;
            const titleToCheck = track.title.toLowerCase().trim();

            // Check Queue + recent History. Skip entries whose title was cleared by
            // the metadata cleanup (null) — t.title.toLowerCase() would throw.
            const queueTitles = this.state.queue.filter(t => t.title);
            const historyToCheck = this.state.history.slice(-cooldown).filter(t => t.title);

            // Logic: Check combined list of recent history + current queue
            const combinedList = [...historyToCheck, ...queueTitles];
            const recentTracks = combinedList.slice(-cooldown);

            // On a channel YouTube made for an artist the title is only the name of
            // the song: "Hello" on "Adele - Topic" is not the one of Lionel Richie.
            const namesNoArtist = (t) => / - Topic$/.test(t.artist || '');
            const artistOf = (t) => (t.artist || '').replace(/ - Topic$/, '');
            const isDuplicate = recentTracks.some(t => t.title.toLowerCase().trim() === titleToCheck
                && (artistOf(t) === artistOf(track) || !(namesNoArtist(t) || namesNoArtist(track))));

            if (isDuplicate) {
                ws.send(JSON.stringify({ type: "error", message: `This video was recently played (Limit: ${cooldown}).` }));
                return;
            }
        }

        // Whoever suggested it learns that another version goes in, and why.
        const { versionOf } = projectTrack(track, viewerOf(ws));

        // Manual Review Check
        if (this.state.suggestionMode === 'manual' && !canBypass) {
            // Check if video is known and auto-approve is enabled
            const isKnown = this.knownVideos.has(track.videoId);
            if (this.state.autoApproveKnown && isKnown) {
                // Auto-approve: Skip adding to pending, proceed to queue
                logger.info(`[Auto-Approve] Video ${track.videoId} is known. Bypassing review.`);
                // Fallthrough to add to queue and send success at the end
            } else {
                // Others of theirs may have come in during the lookup.
                if (this.hasEnoughWaiting(ws, track.videoId)) return;
                // A video that waits already is not added again. Whoever suggests
                // it must not learn that it waits: all else goes as for a new one.
                // The same for somebody the owner blocks, whose suggestion is
                // not kept. Once the list is full, what blocked people
                // suggested before makes way, or else the oldest.
                const pending = this.state.pendingSuggestions;
                const owner = this.ownerAsViewer();
                const shown = this.shownToOwner(pending, owner);
                const waits = pending.some(t => t.videoId === track.videoId && (t.suggestedBy === track.suggestedBy || shown.includes(t)));
                const isNew = !waits && !isBlockedBy(track, owner);
                if (!waits && !isNew) this.notKept.set(track.suggestedBy, (this.notKept.get(track.suggestedBy) ?? new Set()).add(track.videoId));
                const kept = pending.length < MAX_WAITING ? pending : shown;
                const newPending = isNew ? withOneMore(kept, { ...track, suggestedAt: Date.now() }) : pending;
                this.updateState({ pendingSuggestions: newPending });
                ws.send(JSON.stringify({ type: "info", message: "Submitted", versionOf }));
                return;
            }
        }

        // Priority Check
        if (this.state.ownerQueueBypass && isUserOwner) {
            track.isOwnerPriority = true;
        }

        // Apply Smart Replacement if needed. Never index 0, the track playing
        // now, and never for a suggestion that still waits for its review.
        const kept = this.state.queue.filter((t, i) => i === 0 || t.id !== trackToReplaceId);
        const newQueue = [...kept, track];
        const newState = { queue: newQueue };
        // During a block the first suggestion waits at the head until it ends.
        if (newQueue.length === 1 && !this.isProgrammePlaying()) {
            newState.currentTrack = { ...newQueue[0], startedAt: Date.now() };
            newQueue[0] = newState.currentTrack;
            newState.isPlaying = !this.nextTrackWaits;
            newState.progress = 0;
        } else {
            // Re-order: the track just added may be a priority pick.
            newState.queue = this.sortQueue(newQueue);
        }
        this.updateState(newState);

        // Send Success Message (For all successful queue additions: Owner Bypass, Auto-Approve, or Auto-Mode)
        ws.send(JSON.stringify({ type: "success", message: "Added", versionOf }));
    }

    handleVote(ws, { trackId, voteType }) {
        const access = this.canParticipate(ws);
        if (!access.ok) {
            ws.send(JSON.stringify({ type: "error", code: access.code, message: access.message }));
            return;
        }

        const isUserOwner = isOwner(this, ws);
        const canBypass = isUserOwner && this.state.ownerBypass;

        if (!this.state.votesEnabled && !canBypass) {
            ws.send(JSON.stringify({ type: "error", message: "Voting is currently disabled." }));
            return;
        }

        const queue = [...this.state.queue];
        const trackIndex = queue.findIndex((t) => t.id === trackId);

        if (trackIndex !== -1) {
            const track = { ...queue[trackIndex] };
            const userId = ws.user.id;
            const previousVote = track.voters[userId];

            let scoreChange = 0;
            if (previousVote === voteType) {
                // Toggle off
                scoreChange = voteType === 'up' ? -1 : 1;
                delete track.voters[userId];
            } else {
                // Change vote or new vote
                if (voteType === 'up') {
                    scoreChange = previousVote === 'down' ? 2 : 1;
                } else {
                    scoreChange = previousVote === 'up' ? -2 : -1;
                }
                track.voters[userId] = voteType;
            }

            track.score = (track.score || 0) + scoreChange;
            queue[trackIndex] = track;

            this.updateState({ queue: this.sortQueue(queue) });
        }
    }

    // The library once `track` has ended: by itself, or because the host skipped
    // or deleted it. Of the guests in there, only the one behind the song that
    // ended last can still be reported, blocked or removed: somebody may be
    // writing a report just then, and a host's first step with a bad song is to
    // take it off. When the next one ends, only the guest's tag is left. One
    // that could not play, or still waits for YouTube to say whether it may,
    // does not count: nobody heard it.
    libraryAfter(track) {
        if (!track || this.waitsForCheck()) return this.state.history;
        const played = forLibrary(track);
        dbAsync.addToRoomHistory(this.id, played); // in the worker thread
        return [...this.state.history.map(withoutGuest), played].slice(-200);
    }

    // The current track may not play here (video-rules.js): the next one takes
    // its place, and it does not go to the library. A paused room stays paused.
    dropCurrentTrack() {
        const { videoId, title } = this.state.currentTrack;
        logger.info(`[Room ${this.id}] ${videoId} may not play here. Moving on.`);
        this.tellVideoStatus({ videoId, status: 'unavailable', title: title || null });
        if (this.state.isPlaying) {
            this.handleNextTrack({ saveToHistory: false });
            return;
        }
        // It stays paused, also when it has to wait for the next track.
        this.nextTrackWaits = true;
        const queue = this.state.queue.slice(1);
        this.updateState({ queue, currentTrack: queue[0] || null, progress: 0 });
    }

    // The operator blocked this video or song everywhere (video-rules.js): it
    // leaves what plays and what is still to come, the review list and the
    // library, and the programme skips it. An owner's ban on it stays, without
    // the title. Returns whether the channel had it. The database keeps it: a
    // room leaves it out when it loads.
    dropBlocked(videoId) {
        const stays = (track) => !track || track.videoId !== videoId;
        const bannedVideos = this.state.bannedVideos.map(withoutBlockedTitle);
        if (bannedVideos.some((ban, i) => ban !== this.state.bannedVideos[i])) this.updateState({ bannedVideos });
        const { currentTrack, queue, pendingSuggestions, history } = this.state;
        const tracks = [currentTrack, ...queue, ...pendingSuggestions, ...history];
        // Another version of its song stays, without the link to it (projectTrack).
        if (tracks.some((track) => track?.versionOf?.videoId === videoId)) this.broadcastDelta({ currentTrack, queue, pendingSuggestions, history });
        const isPlanned = !!this.programme && !this.programme.items.every(stays);
        if (!isPlanned && tracks.every(stays)) return false;

        // What plays stands at the head of the queue as well: it goes last.
        const plays = !stays(currentTrack) && !this.isProgrammePlaying();
        this.updateState({
            queue: queue.filter((track, i) => stays(track) || (plays && i === 0)),
            pendingSuggestions: pendingSuggestions.filter(stays),
            history: history.filter(stays),
        });
        if (plays) this.dropCurrentTrack();
        if (isPlanned) {
            this.programmeChecks.set(videoId, { ...programmes.blockedCheck(), checkedAt: Date.now() });
            this.leaveOutBlocked();
            this.publishProgramme();
            this.tickProgramme();
        }
        return true;
    }

    // Every track here as `change` returns it, or null for one that leaves its
    // list. Everybody hears once what is new. `isCurrent`: it is the current
    // track, or the copy of it at the head of the queue.
    changeTracks(change) {
        const news = {};
        const { currentTrack } = this.state;
        const headPlays = !this.isProgrammePlaying();
        const current = currentTrack && change(currentTrack, { list: 'currentTrack', isCurrent: true });
        if (current !== currentTrack) news.currentTrack = current;
        for (const list of TRACK_COLLECTIONS) {
            const before = this.state[list];
            const after = before.map((track, i) => change(track, { list, isCurrent: headPlays && list === 'queue' && i === 0 }))
                .filter(Boolean);
            if (after.length < before.length || after.some((track, i) => track !== before[i])) news[list] = after;
        }
        if (Object.keys(news).length > 0) this.updateState(news);
    }

    // YouTube was asked again about the stored videos (youtube-renewal.js).
    // `renewed` may play and have a new title in the videos table. `leaving`
    // are gone or may not play here any more: they leave the queue, the review
    // list, the library and what the owner approved before. A ban stays. What
    // somebody is watching plays on: if it cannot, the player says so
    // (handlePlaybackError). An entry of the programme has its own check.
    // What YouTube did not have today for the first time is in neither of the
    // two. When such a track comes up, the videos table says that it has to
    // wait. A current one that nobody is watching waits from now on.
    takeRenewal(renewed, leaving) {
        for (const id of this.knownVideos) if (leaving.has(id)) this.knownVideos.delete(id);
        this.changeTracks((track, { list, isCurrent }) => {
            if (track.programmeId) return track;
            if (leaving.has(track.videoId)) return isCurrent || list === 'bannedVideos' ? track : null;
            return (renewed.has(track.videoId) && withStoredTitle(track, isCurrent)) || track;
        });
        const { currentTrack, isPlaying, progress } = this.state;
        if (!currentTrack || currentTrack.programmeId || this.isWatched()) return;
        if (leaving.has(currentTrack.videoId)) {
            this.dropCurrentTrack();
        } else if (!this.waitsForCheck()) {
            this.noteWhetherChecked(currentTrack);
            if (this.waitsForCheck()) this.broadcastDelta({ currentTrack, isPlaying, progress });
        }
    }

    // Whether somebody is watching the current track. In an empty channel only
    // its clock goes on.
    isWatched() {
        return !!this.state.currentTrack && this.state.isPlaying && this.hasViewers() && !this.waitsForCheck();
    }

    // What YouTube or Apple told goes here as soon as on the disk
    // (cleanup-helpers.js), also in a channel that never empties. A title that
    // is too old gives way to the one in the videos table. Without one there
    // the track counts as never looked at, and they are asked again while
    // somebody is here. What somebody is watching keeps its title to its end.
    renewOldTitles() {
        const watched = this.isWatched() ? this.state.currentTrack.videoId : null;
        this.changeTracks((entry, { isCurrent }) => {
            if (entry.programmeId) return entry;
            const track = withoutOldVersion(entry);
            const kept = withoutOldTitle(track, unixNow());
            if (kept === track) return track;
            const fresh = withStoredTitle(track, isCurrent);
            if (fresh) return fresh;
            if (track.videoId === watched) return track;
            if (this.metadata.provider !== 'apple') this.unchecked.add(track.videoId);
            return kept;
        });
        if (!this.hasViewers()) return;
        this.rehydrateVisibleMetadata().catch((err) => logger.error({ err }, `[Room ${this.id}] Fetching the titles again failed`));
    }

    // The same for what YouTube told about the programme. Once the block is
    // that long over, nobody asks again, and its lengths and the host's country
    // go as well.
    renewOldProgrammeData() {
        const programme = this.programme;
        if (!programme || this.programmeChecking) return;
        if (Date.now() - programme.startsAt >= programmes.KEEP_MS) {
            this.programmeChecks.clear();
            if (programme.lengths || programme.region) this.programme = { ...programme, lengths: null, region: null };
            this.publishProgramme();
            return;
        }
        const old = [...this.programmeChecks].filter(([, check]) => isTooOld(check.fetched_at));
        if (old.length === 0) return;
        for (const [id] of old) this.programmeChecks.delete(id);
        this.refreshProgrammeChecks().catch((err) => logger.error({ err }, `[Room ${this.id}] Programme check failed`));
    }

    // saveToHistory: false for a track that never played (an Apple item the
    // host's storefront does not offer): history feeds the library and Auto-DJ.
    handleNextTrack({ saveToHistory = true, auto = false } = {}) {
        // A block skips within itself: the next entry starts now.
        if (this.isProgrammePlaying()) {
            this.cutProgrammeEntry();
            return;
        }
        // Whoever moves on (the host, the clock, or the wait in
        // moveOnFromFailedTrack), a track that could not play stays out of
        // the history. When the room moves on by itself (auto) and the host
        // seems to be the cause, a wish gets its one more try at the end of
        // the queue, but never straight back, and not once whoever asked for
        // it is shut out. Otherwise, and on a skip by hand, the track is
        // dropped.
        const failed = this.settleFailedMove(this.state.currentTrack);
        let requeued = null;
        if (failed) {
            saveToHistory = false;
            if (failed.notice) this.tellVideoStatus(failed.notice);
            if (auto && failed.requeue && this.state.queue.length > 1
                && !this.isShutOut(this.state.currentTrack.suggestedBy)) {
                requeued = this.requeueEntry(this.state.currentTrack);
            } else if (failed.onDrop) {
                failed.onDrop();
            }
        }
        const newQueue = [...this.state.queue];

        const newHistory = saveToHistory ? this.libraryAfter(this.state.currentTrack) : this.state.history;

        newQueue.shift();
        if (requeued) newQueue.push(requeued);
        const newCurrentTrack = newQueue[0] || null;

        if (newCurrentTrack) {
            newCurrentTrack.startedAt = Date.now(); // Init Timestamp
        }

        const newState = {
            queue: newQueue,
            history: newHistory,
            currentTrack: newCurrentTrack,
            progress: 0,
            isPlaying: true,
        };
        if (!newCurrentTrack) {
            newState.isPlaying = false;
            this.updateState(newState);

            if (this.state.autoRefill && this.state.history.length > 0 && !this.state.isRefilling) {
                this.populateQueueFromHistory();
            }
        } else {
            this.updateState(newState);
        }
    }

    // Apple playback fails on the host's side far more often than per item:
    // sign-in, subscription, DRM, another device streaming on the account. The
    // next track would fail the same way, so for those the room pauses and
    // tells the host. An item that cannot be played gives way to the next one,
    // and the room never stops for it (moveOnFromFailedTrack).
    handleApplePlaybackError({ videoId, errorCode, trackId }) {
        const current = this.state.currentTrack;
        if (!current || current.videoId !== videoId) return;
        // A late error for an earlier entry of the same song.
        if (trackId && current.id !== trackId) return;
        const code = typeof errorCode === 'string' && errorCode ? errorCode : 'UNKNOWN_ERROR';
        if (APPLE_ITEM_ERRORS.has(code)) {
            // A paused room waits for the host: playing again tries the item again.
            if (!this.state.isPlaying) return;
            // The move on from this entry is already waiting its turn.
            if (this.failedTrackMove && this.failedTrackMove.trackId === current.id) return;
            logger.info(`[PlaybackError] Apple item ${videoId} cannot be played (${code}). Moving on.`);
            // It never played here: keep it out of history and the library, or
            // the Auto-DJ queues it straight back (13.11.2026). Only a failure
            // after a track that played is surely this item's own; in a run of
            // failures the cause may be the host (a browser without video
            // support, a VPN), and the library must not lose its songs to that:
            // the Auto-DJ only leaves such an item alone for a while.
            const drop = this.failedTrackStreak === 0 ? () => {
                const history = this.state.history.filter(t => t.videoId !== videoId);
                if (history.length !== this.state.history.length) this.updateState({ history });
                this.forgetInHistoryDb([videoId]);
            } : () => this.markFailedHere(videoId);
            this.moveOnFromFailedTrack(current, {
                notice: { videoId, status: 'unavailable', title: current.title || null },
                onDrop: drop,
            });
            return;
        }
        logger.warn(`[PlaybackError] Apple playback stopped on the host's side (${code}). Pausing.`);
        this.updateState({ isPlaying: false });
        for (const client of this.clients) {
            if (isOwner(this, client) && client.readyState === 1) {
                client.send(JSON.stringify({ type: "APPLE_PLAYBACK_PROBLEM", payload: { code } }));
            }
        }
    }

    // The room's player cannot play music videos: MusicKit JS plays none on
    // Android, phones and TVs alike (checked 14.11.2026). It asks for the song
    // instead, and the current entry becomes that song, with the song's title,
    // cover and length, so the clock ends it when the song ends. Same entry, so
    // votes and who suggested it stay; the position is kept.
    async playAppleVideoAsSong({ videoId, trackId }) {
        const current = this.state.currentTrack;
        if (!current || current.videoId !== videoId || (trackId && current.id !== trackId)) return;
        const parsed = parseTrackKey(videoId);
        if (!parsed || parsed.provider !== 'apple' || parsed.kind !== 'musicVideo') return;
        if (this.appleSongLookup === current.id) return; // asked again while looking
        this.appleSongLookup = current.id;
        let song = null;
        let failed = false;
        try {
            const storefront = this.metadata.apple_storefront;
            if (appleCatalog && appleCatalog.songForVideo && isStorefront(storefront)) {
                song = await appleCatalog.songForVideo(storefront, videoId, { title: current.title, artist: current.artist });
            }
        } catch (e) {
            failed = true;
            logger.error(`[Room ${this.id}] Looking up the song of ${videoId} failed: ${e && e.code} ${e && e.message}`);
        } finally {
            if (this.appleSongLookup === current.id) this.appleSongLookup = null;
        }
        // The room may have moved on during the lookup, or been destroyed.
        const now = this.state.currentTrack;
        if (this.destroyed || !now || now.id !== current.id || now.videoId !== videoId) return;
        if (!song || isBlocked(song.videoId)) {
            // Nothing this player can play: skipped like any item it cannot play.
            this.handleApplePlaybackError({ videoId, errorCode: failed ? 'CONTENT_UNAVAILABLE' : 'NOT_FOUND', trackId: now.id });
            return;
        }
        const position = Math.min(this.currentPosition(), Math.max(0, song.duration - 5));
        const swapped = {
            ...now,
            videoId: song.videoId,
            title: song.title,
            artist: song.artist,
            thumbnail: song.thumbnail,
            duration: song.duration,
            fetched_at: unixNow(),
            startedAt: Date.now() - position * 1000,
        };
        const queue = this.state.queue[0] && this.state.queue[0].id === now.id
            ? [swapped, ...this.state.queue.slice(1)]
            : this.state.queue;
        this.updateState({ currentTrack: swapped, queue, progress: position });
        try {
            db.upsertVideo({ id: song.videoId, title: song.title, artist: song.artist, thumbnail: song.thumbnail, duration: song.duration, category_id: null, language: null });
        } catch (e) { /* metadata cache only */ }
        logger.info(`[Room ${this.id}] ${videoId} plays as the song ${song.videoId}: this player cannot play music videos.`);
    }

    // Removes these items from the stored library as well, which the room
    // reads back the next time it loads. They are gone, or cannot play here.
    forgetInHistoryDb(videoIds) {
        try {
            db.loseFromRoomHistory(this.id, videoIds);
        } catch (err) {
            logger.error(`[Room ${this.id}] Failed to remove ${videoIds.length} video(s) from the stored history: ${err && err.message}`);
        }
    }

    async handlePlaybackError(ws, { videoId, errorCode, trackId, audible }) {
        if (this.metadata.provider === 'apple') {
            this.handleApplePlaybackError({ videoId, errorCode, trackId });
            return;
        }
        const track = this.state.currentTrack;
        if (!videoId || !track || track.videoId !== videoId) return;
        // A late error for an earlier entry of the same video.
        if (trackId && track.id !== trackId) return;
        // A paused room waits for the host: playing again tries the track again.
        if (!this.state.isPlaying) return;
        // This device does not play the entry, whatever comes next.
        if (this.playingOn.trackId === track.id) this.playingOn.sockets.delete(ws);
        // The move on from this track is already waiting its turn. A device
        // the room hears that fails too becomes the one whose playing report
        // calls the move off (notePlaying); a muted phone no longer can.
        const waiting = this.failedTrackMove;
        if (waiting && waiting.trackId === track.id) {
            if (audible !== false) waiting.from = ws;
            return;
        }
        // Another owner device plays this entry right now: the error is this
        // device's own (a phone on a network that blocks the video).
        if (this.playsElsewhere(ws, track)) {
            logger.info(`[PlaybackError] ${videoId} failed on one owner device but plays on another. The room stays with it.`);
            return;
        }
        const heardBefore = this.playingOn.trackId === track.id ? this.playingOn.reports : 0;
        const ownBefore = this.playingOn.trackId === track.id ? (this.playingOn.by.get(ws) || 0) : 0;
        const turn = this.currentTrackTurn;

        const now = Date.now();
        const CACHE_TTL_MS = 5 * 60 * 1000;            // Re-check same video after 5 min

        let isGenuinelyUnavailable = true;
        let reason = 'unavailable';
        // YouTube's item for the video, when it sent one.
        let answer = null;

        // Check per-video cache to avoid burning quota for the same video
        const cached = this.videoStatusCache.get(videoId);
        if (cached && (now - cached.checkedAt) < CACHE_TTL_MS) {
            reason = cached.reason;
            answer = cached.item || null;
            isGenuinelyUnavailable = (reason !== 'ip_blocked' && reason !== 'check_failed' && reason !== 'no_api_key');
            logger.info(`[PlaybackError] Using cached status for ${videoId}: ${reason}`);
        } else if (this.apiKey && this.failedTrackStreak >= REQUEUE_FROM_STREAK) {
            // A long run of failures points to the host, and each check costs
            // YouTube quota that search needs too: a host who can play nothing
            // would ask about every song, all day long.
            isGenuinelyUnavailable = false;
            reason = 'check_skipped';
        } else if (this.apiKey) {
            // The cache above is only written after the fetch resolves, so a
            // second PLAYBACK_ERROR for the same turn of the track arriving
            // mid-check passes the entry guard again and would skip twice.
            // The next track may be the same video (a block can play two
            // parts of it in a row): it has a turn, and a check, of its own.
            if (this.videoStatusChecksInFlight.has(turn)) return;
            this.videoStatusChecksInFlight.add(turn);
            try {
                youtubeQuota.startLookup();
                const apiUrl = `https://www.googleapis.com/youtube/v3/videos?id=${videoId}&part=status,contentDetails&key=${this.apiKey}`;
                const response = await fetch(apiUrl, { signal: AbortSignal.timeout(YOUTUBE_TIMEOUT_MS) });
                const data = await response.json();

                if (!response.ok || data.error) {
                    logger.error("[PlaybackError] YouTube API returned error:", data.error?.message || `HTTP ${response.status}`);
                    noteRefusedLookup(data);
                    isGenuinelyUnavailable = false;
                    reason = 'check_failed';
                } else if (data.items && data.items.length > 0) {
                    answer = data.items[0];
                    const { status } = answer;
                    if (status) {
                        if (status.privacyStatus === 'private') {
                            reason = 'private';
                        } else if (status.uploadStatus === 'rejected') {
                            reason = 'rejected';
                        } else if (status.embeddable === false) {
                            reason = 'not_embeddable';
                        } else if (!refusalOf(answer)) {
                            isGenuinelyUnavailable = false;
                            reason = 'ip_blocked';
                        }
                    }
                    // If items exists but status is fine, video is playable from server's IP → IP block
                } else {
                    // No items: video deleted or private (not returned by API)
                    reason = 'unavailable';
                }
            } catch (e) {
                logger.error("[PlaybackError] API check failed:", e);
                isGenuinelyUnavailable = false;
                reason = 'check_failed';
            } finally {
                this.videoStatusChecksInFlight.delete(turn);
            }
            // A failure leaves a fresh answer in place that the next track of
            // the same video got meanwhile.
            const kept = this.videoStatusCache.get(videoId);
            if (reason !== 'check_failed' || !kept || kept.reason === 'check_failed' || (Date.now() - kept.checkedAt) >= CACHE_TTL_MS) {
                this.videoStatusCache.set(videoId, { reason, item: answer, checkedAt: now });
            }
            if (isGenuinelyUnavailable && !this.destroyed) db.refuseVideo(videoId);
        } else {
            isGenuinelyUnavailable = false;
            reason = 'no_api_key';
        }

        // Re-validate after the awaits above: tick() or a manual skip may have
        // advanced the queue during the API check, or the host paused. Acting
        // on the stale error now would skip a track that never failed. The
        // turn counts too: a track a block interrupted comes back after it
        // with the same id. A room destroyed meanwhile acts no more.
        const current = this.state.currentTrack;
        if (this.destroyed || !current || current.id !== track.id || this.currentTrackTurn !== turn || !this.state.isPlaying) return;
        // The track started playing during the check, for the room or on
        // this very device: the error is out of date.
        if (this.playingOn.trackId === track.id && (this.playingOn.reports !== heardBefore
            || (this.playingOn.by.get(ws) || 0) !== ownBefore)) return;

        // A block entry YouTube lets play in general, but not where the owner
        // is, cannot play for the owner: it is read as the block's own check
        // reads it, and skipped at once. Clients learn only that it cannot
        // play, as a region block would tell where the owner is. Queue tracks
        // keep the reading above.
        if (track.programmeId && reason === 'ip_blocked' && this.programmeEntryBlocked(answer)) {
            isGenuinelyUnavailable = true;
            reason = 'unavailable';
        }

        // The title travels along: by the time clients show the notice, the
        // next track may already be current.
        const notice = { videoId, status: reason, title: current.title || null };
        if (isGenuinelyUnavailable) {
            // The video itself is gone, or may not play here any more: that
            // says nothing about the host, so the next track comes at once.
            // The library does without this one.
            logger.info(`[PlaybackError] Video ${videoId} genuinely unavailable (${reason}). Moving on.`);
            this.tellVideoStatus(notice);
            this.failedTrackStreak = 0;
            this.handleNextTrack({ saveToHistory: false });
            return;
        }
        // Playable as far as YouTube says, yet not here: blocked in the
        // host's country, too slow to start on a crowded Wi-Fi, or the check
        // failed. A slow start may still turn into music, and an error on a
        // muted device (an owner's phone, while the room listens to another
        // device) may say nothing about what the room hears: both get time
        // before the room moves on.
        const slow = SLOW_TRACK_CODES.has(errorCode) || audible === false;
        logger.info(`[PlaybackError] Video ${videoId} cannot play here (${reason}, ${errorCode}). Moving on.`);
        this.moveOnFromFailedTrack(current, {
            minWaitMs: slow ? SLOW_TRACK_GRACE_MS : 0,
            notice,
            onDrop: () => this.markFailedHere(videoId),
            from: ws,
        });
    }

    // Moves on from the current track, which could not play. The first
    // failure in a row moves on at once, and each further one waits longer
    // (failedTrackWaitMs); a slow start waits at least minWaitMs. A track
    // that plays meanwhile stays (notePlaying), a pause calls the move off
    // (setPlayingByHand), and handleNextTrack settles it, whoever moves on.
    moveOnFromFailedTrack(track, { minWaitMs = 0, notice = null, onDrop = null, from = null } = {}) {
        // Paused meanwhile: playing again tries the track again.
        if (!this.state.isPlaying) return;
        const pending = this.failedTrackMove;
        if (pending && pending.trackId === track.id) return;
        if (pending) clearTimeout(pending.timer);
        this.failedTrackStreak += 1;
        if (this.failedTrackStreak >= REQUEUE_FROM_STREAK) this.failedRun.long = true;
        const move = {
            trackId: track.id,
            // A wish on its first try, from a run long enough to blame the host.
            requeue: this.failedTrackStreak >= REQUEUE_FROM_STREAK
                && track.suggestedBy !== AUTO_DJ && !track.retried,
            notice,
            onDrop,
            // The device that reported the failure: if it plays the track
            // after all, the room stays, muted or not (notePlaying).
            from,
            timer: null,
        };
        this.failedTrackMove = move;
        const waitMs = Math.max(minWaitMs, failedTrackWaitMs(this.failedTrackStreak));
        if (waitMs === 0) {
            this.handleNextTrack({ auto: true });
            return;
        }
        logger.info(`[PlaybackError] ${this.failedTrackStreak} tracks in a row could not play. Next try in ${waitMs / 1000} s.`);
        move.timer = setTimeout(() => {
            if (this.failedTrackMove !== move) return;
            const current = this.state.currentTrack;
            if (!current || current.id !== track.id || !this.state.isPlaying) {
                this.failedTrackMove = null;
                return;
            }
            this.handleNextTrack({ auto: true });
        }, waitMs);
    }

    // Calls off the waiting move on from a failed track, and hands it back
    // when it belongs to this entry.
    settleFailedMove(track) {
        const failed = this.failedTrackMove;
        if (!failed) return null;
        clearTimeout(failed.timer);
        this.failedTrackMove = null;
        return track && failed.trackId === track.id ? failed : null;
    }

    // A wish that could not play, as a new entry at the end of the queue for
    // its one more try; it sorts after everything else (compareUpcoming).
    // Its votes and who asked for it stay.
    requeueEntry(track) {
        const entry = { ...track, id: crypto.randomUUID(), retried: true };
        delete entry.startedAt;
        return entry;
    }

    // Music plays again, so the run of failures was the host's doing: the
    // wishes waiting for their second try go back to their place by votes,
    // and one that plays now is an ordinary track again.
    clearSecondTries() {
        const current = this.state.currentTrack;
        if (current?.retried) delete current.retried;
        if (!this.state.queue.some(t => t.retried)) return;
        const queue = this.state.queue.map(t => {
            if (!t.retried) return t;
            const entry = { ...t };
            delete entry.retried;
            return entry;
        });
        this.updateState({ queue: this.sortQueue(queue) });
    }

    // The Auto-DJ leaves a song that could not play here alone for half an
    // hour, unless nothing else is left (populateQueueFromHistory).
    markFailedHere(videoId) {
        this.ipBlockedVideos.set(videoId, {
            failCount: (this.ipBlockedVideos.get(videoId)?.failCount || 0) + 1,
            lastFailedAt: Date.now(),
        });
        this.failedRun.marks.add(videoId);
    }

    // Music plays again. After a long run of failures the host was the cause,
    // not the songs: the Auto-DJ may pick them again at once, or it would
    // play the few songs left unmarked over and over for half an hour.
    endFailedRun() {
        if (this.failedRun.long) {
            for (const videoId of this.failedRun.marks) this.ipBlockedVideos.delete(videoId);
        }
        if (this.failedRun.long || this.failedRun.marks.size > 0) {
            this.failedRun = { marks: new Set(), long: false };
        }
    }

    // An owner device plays the current entry. A device the room hears, or
    // the device whose failure the room is about to act on, shows that the
    // track plays: the tracks that failed before count no more, and the move
    // on from this one is off. A muted device (an owner's phone) shows
    // nothing about the speakers: it only stops shielding the entry from the
    // errors of other devices (playsElsewhere). Every player starts muted.
    notePlaying(ws, { audible = true } = {}) {
        const current = this.state.currentTrack;
        if (!current) return;
        if (this.playingOn.trackId !== current.id) {
            this.playingOn = { trackId: current.id, sockets: new Set(), reports: 0, by: new Map() };
        }
        this.playingOn.by.set(ws, (this.playingOn.by.get(ws) || 0) + 1);
        const pending = this.failedTrackMove;
        const waiting = !!pending && pending.trackId === current.id;
        if (audible) {
            this.playingOn.sockets.add(ws);
            this.playingOn.reports += 1;
        } else {
            this.playingOn.sockets.delete(ws);
            if (!waiting || pending.from !== ws) return;
        }
        this.failedTrackStreak = 0;
        this.endFailedRun();
        this.clearSecondTries();
        if (waiting) {
            clearTimeout(pending.timer);
            this.failedTrackMove = null;
            logger.info(`[PlaybackError] ${current.videoId} plays after all. The room stays with it.`);
        }
    }

    // True when another owner device that the room can hear plays this entry
    // right now.
    playsElsewhere(ws, track) {
        if (this.playingOn.trackId !== track.id) return false;
        for (const other of this.playingOn.sockets) {
            if (other !== ws && this.clients.has(other) && other.readyState === 1) return true;
        }
        return false;
    }

    // The host, or the admin console, starts or stops the music by hand. A
    // pause calls off a move on that waits its turn: playing again tries the
    // track again. Starting forgets the tracks that failed before.
    setPlayingByHand(playing) {
        if (!playing && this.failedTrackMove) {
            clearTimeout(this.failedTrackMove.timer);
            this.failedTrackMove = null;
        }
        if (playing) this.failedTrackStreak = 0;
        // A block went on during the pause: the room joins it with the play,
        // not up to a second later. Told where it stood before that, a device
        // that plays on its own where the block is by now would jump back.
        this.asOneBroadcast(() => {
            this.updateState({ isPlaying: playing });
            if (playing && this.isProgrammePlaying()) this.tickProgramme();
        });
    }

    handleUpdateSettings(settings) {
        const updates = keptSettings(settings);
        // These have columns in `rooms`, written below.
        for (const name of ['autoRefill', 'captionsEnabled', 'requireLogin']) {
            if (typeof settings[name] === 'boolean') updates[name] = settings[name];
        }

        if (Object.keys(updates).length > 0) {
            this.updateState(updates);
            this.saveState();

            // Persist DB Settings (captions_enabled)
            if (updates.captionsEnabled !== undefined) {
                this.metadata.captions_enabled = updates.captionsEnabled ? 1 : 0; // Update memory metadata
                try {
                    db.updateRoomSettings(this.id, { captions_enabled: updates.captionsEnabled });
                } catch (e) { logger.error("Failed to persist room settings", e); }
            }

            // Persist requireLogin to DB — a room's access rule has to survive
            // a restart, or a party silently reopens to guests mid-evening.
            if (updates.requireLogin !== undefined) {
                this.metadata.require_login = updates.requireLogin ? 1 : 0;
                try {
                    db.updateRoomSettings(this.id, { require_login: updates.requireLogin });
                } catch (e) { logger.error("Failed to persist require_login", e); }
            }

            // Persist autoRefill to DB
            if (updates.autoRefill !== undefined) {
                try {
                    db.updateRoomSettings(this.id, { auto_refill: updates.autoRefill });
                } catch (e) { logger.error("Failed to persist auto_refill", e); }
            }

            // Trigger Auto-Refill if enabled and queue is empty
            if (updates.autoRefill === true && this.state.queue.length === 0
                && this.state.history.length >= 1 && !this.state.isRefilling) {
                this.populateQueueFromHistory();
            }
        }
    }

    handleApproveSuggestion({ trackId }) {
        const pending = this.state.pendingSuggestions || [];
        const index = pending.findIndex(t => t.id === trackId);
        if (index !== -1) {
            // When it was made counts only while it waits.
            const { suggestedAt, ...track } = pending[index];
            const newPending = [...pending];
            newPending.splice(index, 1);

            const newQueue = [...this.state.queue, track];
            this.knownVideos.add(track.videoId);
            const newState = {
                pendingSuggestions: newPending
            };

            if (newQueue.length === 1 && !this.isProgrammePlaying()) {
                newState.currentTrack = { ...newQueue[0], startedAt: Date.now() };
                newQueue[0] = newState.currentTrack;
                newState.queue = newQueue;
                newState.isPlaying = !this.nextTrackWaits;
                newState.progress = 0;
            } else {
                newState.queue = this.sortQueue(newQueue);
            }

            this.updateState(newState);
        }
    }

    handleRejectSuggestion({ trackId }) {
        const pending = this.state.pendingSuggestions || [];
        const index = pending.findIndex(t => t.id === trackId);
        if (index !== -1) {
            const newPending = [...pending];
            newPending.splice(index, 1);
            this.updateState({ pendingSuggestions: newPending });
        }
    }

    handleBanSuggestion({ trackId }) {
        const pending = this.state.pendingSuggestions || [];
        const index = pending.findIndex(t => t.id === trackId);

        if (index !== -1) {
            const track = pending[index];
            const newPending = [...pending];
            newPending.splice(index, 1);

            // Add to banned list
            if (!this.state.bannedVideos.some(b => b.videoId === track.videoId)) {
                const newBanned = [
                    ...this.state.bannedVideos,
                    {
                        videoId: track.videoId,
                        title: track.title,
                        artist: track.artist,
                        thumbnail: track.thumbnail,
                        fetched_at: track.fetched_at,
                        bannedAt: Date.now()
                    }
                ];
                this.updateState({
                    pendingSuggestions: newPending,
                    bannedVideos: newBanned
                });
            } else {
                this.updateState({ pendingSuggestions: newPending });
            }
        }
    }

    handleUnbanSong({ videoId }) {
        const banned = this.state.bannedVideos || [];
        const newBanned = banned.filter(t => t.videoId !== videoId);
        this.updateState({ bannedVideos: newBanned });
    }

    handleRemoveFromLibrary({ videoId }) {
        if (!videoId) return;
        const initialCount = this.state.history.length;
        // Filter out all instances of this videoId
        const newHistory = this.state.history.filter(t => t.videoId !== videoId);

        // It has to be approved again from now on, also after a crash.
        if (this.knownVideos.delete(videoId)) this.saveState();

        if (newHistory.length !== initialCount) {
            logger.info(`[Room ${this.id}] Removed video ${videoId} from history.`);
            this.updateState({ history: newHistory });

            // Delete from persistent database as well
            try {
                db.removeFromRoomHistory(this.id, videoId);
            } catch (err) {
                logger.error(`[Room ${this.id}] Failed to remove track from DB history:`, err);
            }
        }
    }

    handleDeleteSong({ trackId }) {
        const queue = this.state.queue;
        const index = queue.findIndex(t => t.id === trackId);

        if (index !== -1) {
            const newQueue = [...queue];
            newQueue.splice(index, 1);

            // During a block the head of the queue waits; it is not playing.
            if (index === 0 && !this.isProgrammePlaying()) {
                // Preserve deleted current track in history for Auto-DJ pool,
                // unless it could not play here.
                const failed = this.settleFailedMove(this.state.currentTrack);
                const newHistory = failed ? this.state.history : this.libraryAfter(this.state.currentTrack);

                const newState = {
                    queue: newQueue,
                    history: newHistory,
                    progress: 0
                };
                if (newQueue.length > 0) {
                    newState.currentTrack = { ...newQueue[0], startedAt: Date.now() };
                    newQueue[0] = newState.currentTrack;
                    newState.queue = newQueue;
                    newState.isPlaying = true;
                } else {
                    newState.currentTrack = null;
                    newState.isPlaying = false;
                    this.updateState(newState);

                    if (this.state.autoRefill && this.state.history.length > 0 && !this.state.isRefilling) {
                        this.populateQueueFromHistory();
                    }
                    return;
                }
                this.updateState(newState);
            } else {
                this.updateState({ queue: newQueue });
            }
        }
    }

    // Someone shut out of this channel, or of CueVote: their upcoming entries
    // and pending suggestions leave, and their votes on what is still to come
    // are taken back. What plays now plays on; a track a programme block
    // interrupted is still to come. Returns the entries removed.
    purgeParticipant(userId) {
        if (!userId) return 0;
        const next = withoutParticipants(this.state.queue, this.state.pendingSuggestions, (id) => id === userId, this.isProgrammePlaying());
        if (!next) return 0;
        this.updateState({ queue: next.queue, pendingSuggestions: next.pendingSuggestions });
        return next.removed;
    }

    // Banned from CueVote, or taken out of this channel by its owner: nothing
    // of theirs joins the queue any more.
    isShutOut(userId) {
        if (!userId) return false;
        if (moderation.isBanned(userId)) return true;
        try {
            return db.isRemovedFromRoom(this.id, userId);
        } catch (err) {
            logger.error(`[Room ${this.id}] Could not read who was removed: ${err && err.message}`);
            return false;
        }
    }

    // The owner takes someone out of this channel and keeps them out: their
    // sockets leave, a JOIN_ROOM is refused (index.js), and their upcoming
    // entries and votes go (purgeParticipant). The owner points at an entry the
    // person suggested; their list of removals shows names only.
    handleRemoveParticipant(ws, { trackId }) {
        const person = moderation.personBehind(this.findTrack(trackId, ws));
        if (!person) {
            ws.send(JSON.stringify({ type: "error", code: "TARGET_GONE", message: "This entry is no longer there." }));
            return;
        }
        if (person.id === this.metadata.owner_id) {
            ws.send(JSON.stringify({ type: "error", code: "CANNOT_TARGET_SELF", message: "That is you." }));
            return;
        }
        db.addRoomRemoval(this.id, person.id, person.isGuest ? null : person.name);
        this.purgeParticipant(person.id);
        this.ejectUser(person.id);
        ws.send(JSON.stringify({ type: "PARTICIPANT_REMOVED", payload: moderation.nameFields(person.id, person.name) }));
        this.sendRemovedList(ws);
    }

    // Why this channel is not in the lobby (moderation.js), for its owner.
    lobbyNotice() {
        return moderation.lobbyNotice({ ...this.metadata, id: this.id, name: this.name });
    }

    refreshLobbyNotice() {
        const lobbyNotice = this.lobbyNotice();
        if (JSON.stringify(lobbyNotice) !== JSON.stringify(this.state.lobbyNotice)) this.updateState({ lobbyNotice });
    }

    // The operator closed this channel: everybody in it hears that and leaves.
    closeForAll() {
        const { code, message } = moderation.closedRefusal();
        for (const client of [...this.clients]) {
            if (client.readyState === 1) client.send(JSON.stringify({ type: "error", code, message }));
            this.removeClient(client);
        }
        this.destroy();
    }

    // Every socket of one person leaves this channel.
    ejectUser(userId) {
        for (const client of [...this.clients]) {
            if (!client.user || client.user.id !== userId) continue;
            if (client.readyState === 1) {
                client.send(JSON.stringify({ type: "error", code: "REMOVED_FROM_ROOM", message: "The host removed you from this channel." }));
            }
            this.removeClient(client);
        }
    }

    sendRemovedList(ws) {
        const items = db.listRoomRemovals(this.id).map((r) => ({
            id: r.id,
            ...moderation.nameFields(r.user_id, r.label),
            at: r.created_at,
        }));
        if (ws.readyState === 1) ws.send(JSON.stringify({ type: "REMOVED_LIST", payload: { items } }));
    }

    handleDeleteRoom(ws) {
        logger.info(`[Room ${this.id}] DELETING ROOM initiated by owner.`);
        ws.send(JSON.stringify({ type: "info", message: "Processing deletion..." }));
        try {
            const result = db.deleteRoom(this.id);
            logger.info(`[Delete Room] DB rows affected: ${result.changes}`);

            if (result.changes > 0) {
                this.deleted = true;
                this.rowsGone = true;
                takenSaves.delete(this.id);
                ws.send(JSON.stringify({ type: "success", message: `Channel deleted. Goodbye!` }));
                this.broadcast(JSON.stringify({ type: "ROOM_DELETED" }));

                // Force close connections
                setTimeout(() => {
                    this.clients.forEach(c => {
                        try { c.close(); } catch (e) { }
                    });
                    this.clients.clear();
                }, 500);
            } else {
                ws.send(JSON.stringify({ type: "error", message: "Database deletion returned 0 changes. Room ID mismatch?" }));
            }
        } catch (err) {
            logger.error("Delete room failed", err);
            ws.send(JSON.stringify({ type: "error", message: "Failed to delete room." }));
        }
    }

    /**
     * GDPR: Remove a deleted user's PII from this room's in-memory state.
     * Call this for every active room when a user account is deleted so their
     * id/name are not broadcast in voters or suggestedBy/suggestedByUsername.
     */
    /**
     * Re-key one identity's votes and attributions onto another.
     *
     * Called when a socket signs in: the person keeps their guest votes instead
     * of the queue forgetting them. Without this the guest id stays in
     * `voters` while the new account id is absent, so the client shows the
     * track as unvoted and the same human can vote on it a second time.
     *
     * If the account has already voted on a track (from another device), the
     * guest's vote is removed and its contribution taken back out of the score,
     * so one person is counted once.
     *
     * `toName` is the account's display name. A re-attributed suggestion takes
     * it over; otherwise the track kept showing "Guest AB12" in English after
     * the guest marker that lets clients translate that label was gone.
     */
    mergeIdentity(fromId, toId, toName) {
        if (!fromId || !toId || fromId === toId) return false;

        let changed = false;

        // Returns a re-keyed copy, or the original when this track knows nothing
        // about `fromId` — so untouched collections keep their identity.
        const rekey = (track) => {
            if (!track || typeof track !== 'object') return track;
            let updated = track;

            const voters = track.voters;
            if (voters && voters[fromId] !== undefined) {
                const carried = voters[fromId];
                const nextVoters = { ...voters };
                delete nextVoters[fromId];

                let score = updated.score || 0;
                if (nextVoters[toId] !== undefined) {
                    // Already counted under the account (another device) — drop
                    // the duplicate and take its contribution back out.
                    score -= carried === 'up' ? 1 : -1;
                } else {
                    nextVoters[toId] = carried;
                }
                updated = { ...updated, voters: nextVoters, score };
            }

            if (updated.suggestedBy === fromId) {
                const { suggestedByGuestTag: _tag, ...rest } = updated;
                updated = { ...rest, suggestedBy: toId, suggestedByIsGuest: false, wasGuestTag: guest.tagOf(fromId) };
                // null: the account's name is not shown (content-filter.publicName).
                if (toName !== undefined) updated.suggestedByUsername = toName;
            }

            return updated;
        };

        for (const key of TRACK_COLLECTIONS) {
            const collection = this.state[key];
            if (!Array.isArray(collection)) continue;

            let collectionChanged = false;
            const next = collection.map((track) => {
                // What has played does not move to the account, as the privacy
                // notice says. It lets go of the guest: a removal or a block
                // through that song would no longer reach the person.
                const updated = key !== 'history' ? rekey(track)
                    : track?.suggestedBy === fromId ? withoutGuest(track) : track;
                if (updated !== track) collectionChanged = true;
                return updated;
            });

            if (collectionChanged) {
                this.state[key] = next;
                changed = true;
            }
        }

        // currentTrack is a separate object from queue[0], so it has to be
        // re-keyed on its own or the now-playing row keeps the stale identity.
        const nextCurrent = rekey(this.state.currentTrack);
        if (nextCurrent !== this.state.currentTrack) {
            this.state.currentTrack = nextCurrent;
            changed = true;
        }

        if (changed) {
            this.state.queue = this.sortQueue(this.state.queue);
            this.broadcastState();
        }
        return changed;
    }

    scrubDeletedUser(userId) {
        const id = String(userId).trim();
        const guestTag = guest.tagOf(id);
        this.notKept.delete(id);
        const scrubTrack = (track) => {
            if (!track) return track;
            const next = { ...track, ...(track.voters && { voters: { ...track.voters } }) };
            scrubPersonFromTrack(next, id, guestTag);
            return next;
        };

        const scrubbed = { currentTrack: scrubTrack(this.state.currentTrack) };
        for (const key of TRACK_COLLECTIONS) scrubbed[key] = (this.state[key] || []).map(scrubTrack);
        this.state = { ...this.state, ...scrubbed };
        this.broadcastState();
    }

    // Writes the room's state to room_state. Here, not in the worker
    // (db-async.js): a save waiting there could land after a newer one, or
    // after an account was deleted, and bring back what is gone.
    saveState() {
        // A deleted room has no row any more, and an unloaded one may have
        // been loaded again: the row is the new room's.
        if (this.deleted || this.destroyed) return;
        try {
            db.saveRoomStateAndActivity(this.id, this.savedState(), this.knownVideos);
        } catch (error) {
            logger.error(`[Room ${this.id}] Failed to save the state: ${error.message}`);
        }
    }

    destroy() {
        // A room unloaded, or deleted by the admin or with its owner's
        // account, while YouTube or Apple is asked: a newer instance may hold
        // its state by the time the answer comes, and its members have gone,
        // some of them to another room (JOIN_ROOM leaves only rooms still
        // loaded). The answer acts no more: the room broadcasts nothing,
        // acknowledges nothing and handles no further room message.
        // Its sockets stay in `clients`: admin.js closes them through it
        // after deleting the room.
        this.destroyed = true;
        // No move to the next track waits from here on.
        if (this.failedTrackMove) clearTimeout(this.failedTrackMove.timer);
        clearInterval(this.interval);
        clearInterval(this.stateSaveInterval);
        clearInterval(this.cacheCleanupInterval);
        // No state broadcast waits or starts from here on.
        this.cancelBroadcast();
        // A programme change the database has not taken yet gets one more
        // try (tick tries every 30 s): the room that wakes next reads the row.
        if (this.programmeUnsaved) this.persistProgramme({ retry: true });
        try { db.saveRoomState(this.id, this.savedState(), this.knownVideos); } catch (e) { /* ignore */ }
    }
}

// index.js hands over the Apple Music catalog when MusicKit is configured.
Room.setAppleCatalog = (catalog) => { appleCatalog = catalog || null; };
// index.js hands over the YouTube quota that keeps its count in the database.
Room.setYouTubeQuota = (quota) => { youtubeQuota = quota || createYouTubeQuota(); };

module.exports = Room;
