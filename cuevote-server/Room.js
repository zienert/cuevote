// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
const crypto = require("crypto");
const db = require("./db");
const dbAsync = require("./db-async");
const logger = require("./logger");
const schemas = require("./schemas");
const { sortUpcoming, withoutParticipants, AUTO_DJ } = require("./queue-order");
const { MAX_METADATA_AGE_S, scrubPersonFromTrack } = require("./cleanup-helpers");
const { keptSettings } = require("./room-settings");
const { MAX_WAITING, withOneMore, MAX_PER_PERSON, stillWaits } = require("./review-list");
const { HOLD_BACK_BYTES } = require("./unread");
const guest = require("./guest");
const { appleTrackKey, parseTrackKey } = require("./track-keys");
const { bestMatch, isAppleMusicPage, isStorefront, looksLikeLink, parseAppleMusicLink } = require("./apple-catalog");
const moderation = require("./moderation");
const { publicName } = require("./content-filter");
const { createYouTubeQuota, isQuotaExceeded } = require("./youtube-quota");

// Apple Music catalog for Apple rooms; index.js sets it when MusicKit is set up
// (Room.setAppleCatalog). Without it Apple rooms cannot resolve suggestions.
let appleCatalog = null;

// The day's YouTube quota, shared by all rooms (youtube-quota.js). index.js
// sets one that keeps its count in the database (Room.setYouTubeQuota).
let youtubeQuota = createYouTubeQuota();

// What the sender of a search hears when the quota turns it away: 'paused'
// (the day's searches are spent) or 'identity' (too fast, with retryAfter).
// Only the sender; the room goes on. The suggest field takes YouTube links,
// which need no search.
function searchRefusal({ reason, retryAfter }, { forSuggestion }) {
    if (reason === 'paused') {
        return {
            type: "error",
            code: "SEARCH_PAUSED",
            message: forSuggestion
                ? "Search is paused until YouTube's daily limit resets. Paste a YouTube link instead, links still work."
                : "Suggestions are paused until YouTube's daily limit resets. You can still add songs by YouTube link.",
        };
    }
    return {
        type: "error",
        code: "SEARCH_RATE_LIMITED",
        retryAfter,
        message: forSuggestion
            ? `You are searching too fast. Please try again in ${retryAfter} seconds, or paste a YouTube link.`
            : `Please wait ${retryAfter} seconds before fetching more suggestions.`,
    };
}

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

// The saved lists. An entry of theirs names who suggested it, or is a decision
// of the owner.
const SAVED_LISTS = ['queue', 'pendingSuggestions', 'bannedVideos'];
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
// too old to be used: then YouTube has to be asked.
function videoWithTitle(videoId) {
    const video = db.getVideo(videoId);
    return video && video.title && unixNow() - video.fetched_at <= MAX_METADATA_AGE_S ? video : null;
}

// Helper to check ownership
function isOwner(room, ws) {
    if (!ws.user) return false;
    // Ownership is the room's owner_id and nothing else.
    // For now, strict owner check
    return room.metadata.owner_id === ws.user.id;
}

// Helper to parse ISO 8601 duration (PT1H2M10S) into seconds.
// Anchored regex so we don't accept "PT1H...garbage" or "garbagePT1H";
// non-capturing groups + an explicit '0' default replace the
// parseInt("1H") trick (which used to work, just confusingly).
function parseISO8601Duration(duration) {
    const match = duration.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
    if (!match) return 0;
    const hours = parseInt(match[1] || '0', 10);
    const minutes = parseInt(match[2] || '0', 10);
    const seconds = parseInt(match[3] || '0', 10);
    return hours * 3600 + minutes * 60 + seconds;
}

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
// are left out of what the viewer gets (queue[0] plays for everyone and
// stays), and the entries that stay carry no name. Nobody else is affected,
// and the blocked person cannot tell.
//
// In place of the id, a viewer learns what it may do with an entry: `mine`
// (it suggested it), `byPerson` (somebody else did, not the Auto-DJ, so the
// person can be reported, blocked or removed: only by the id, so not a guest
// whose track has played), or `hiddenSuggester` (it blocked whoever did).
const LEFT_OUT = Symbol('left out');

function projectTrack(track, viewer, canLeaveOut = false) {
    if (!track || typeof track !== 'object') return track;
    const { voters, suggestedBy, fetched_at, ...out } = track;
    const myVote = viewer.id && voters ? voters[viewer.id] : undefined;
    if (myVote) out.myVote = myVote;
    if (suggestedBy === AUTO_DJ) return out;
    // Once it has played, a guest's track has no id any more (forLibrary): the
    // tag that everybody is shown stands for it.
    const [who, self, blocked] = suggestedBy
        ? [suggestedBy, viewer.id, viewer.blocks]
        : [track.suggestedByGuestTag, viewer.tag, viewer.blockedTags];
    if (!who) return out;
    if (who === self) {
        out.mine = true;
    } else if (blocked && blocked.has(who)) {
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

// A track as the library keeps it once it has played: without the votes, and
// without the id of a guest. The privacy notice says that both go then. The id
// of an account stays, because deleting the account finds its name by it
// (scrubDeletedUser).
function forLibrary(track) {
    const { voters, suggestedBy, ...rest } = track;
    return { ...rest, ...(rest.suggestedByIsGuest ? {} : { suggestedBy }), playedAt: Date.now() };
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
// and what is banned goes to the owner alone, who decides on it.
function projectState(state, viewer, roomOwnerId) {
    if (!state || typeof state !== 'object') return state;
    const out = { ...state };
    if (!viewer.id || viewer.id !== roomOwnerId) {
        delete out.pendingSuggestions;
        delete out.bannedVideos;
    }
    if ('currentTrack' in out) out.currentTrack = projectTrack(out.currentTrack, viewer);
    for (const key of TRACK_COLLECTIONS) {
        if (!Array.isArray(out[key])) continue;
        const canLeaveOut = key === 'queue' || key === 'pendingSuggestions';
        out[key] = out[key]
            .map((t, i) => projectTrack(t, viewer, canLeaveOut && !(key === 'queue' && i === 0)))
            .filter((t) => t !== LEFT_OUT);
    }
    if ('ownerId' in out) {
        out.isOwner = !!viewer.id && viewer.id === out.ownerId;
        if (!out.isOwner) delete out.ownerId;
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
        this.clients = new Set();
        // State changes not yet broadcast (BROADCAST_WINDOW_MS): the keys that
        // changed, or the whole state. The timer sends them at the window's end.
        this.pendingBroadcast = null;
        this.broadcastTimer = null;
        this.broadcastWaitsForLists = false; // The timer runs for the longer window of the lists
        this.lastBroadcastAt = 0;
        this.missed = new Map(); // socket -> the changes it was not told, with too much still unread
        this.knownVideos = new Set(); // Stores videoIds of approved videos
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
        this.videoStatusChecksInFlight = new Set(); // videoIds mid-API-check; dedupes concurrent PLAYBACK_ERRORs
        this.isRehydrating = false;        // Guards the on-join metadata re-fetch from concurrent duplicate runs
        this.goneBans = new Set();         // Banned videos that no longer exist: no join asks about them again
        // Apple rooms: the owner socket that plays the room { ws, state, lastSeen },
        // and since when no player has been able to play while the room plays.
        this.applePlayer = null;
        this.hostMissingSince = null;

        this.state = {
            roomId: id, // Send ID to client for validation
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
            bannedVideos: [], // List of banned videos { videoId, title, artist, ... }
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
        }, 10 * 60 * 1000);

        // Load History from Database (Persistent Library)
        try {
            const savedHistory = db.getRoomHistory(this.id);
            if (savedHistory && savedHistory.length > 0) {
                this.state.history = savedHistory.slice(-200);
            }
        } catch (error) {
            logger.error(`[Room ${this.id}] Failed to load history from DB:`, error);
        }

        // Restore what the room saved (crash recovery / dormant resume)
        try {
            const saved = db.loadRoomState(this.id);
            if (saved) {
                Object.assign(this.state, keptSettings(saved));
                if (Array.isArray(saved.pendingSuggestions)) this.state.pendingSuggestions = saved.pendingSuggestions.filter(stillWaits);
                if (Array.isArray(saved.bannedVideos)) this.state.bannedVideos = saved.bannedVideos;
                if (Array.isArray(saved.knownVideos)) this.knownVideos = new Set(saved.knownVideos);
                if (saved.queue && saved.queue.length > 0) this.state.queue = saved.queue;
                if (saved.currentTrack) this.state.currentTrack = saved.currentTrack;
                if (saved.progress) this.state.progress = saved.progress;
                if (saved.isPlaying) this.state.isPlaying = saved.isPlaying;
                // Whoever was banned, or taken out of this channel by its
                // owner, leaves what is still to come, also when the state was
                // saved before that and the server stopped without another
                // save. (A ban cleans the states of sleeping rooms as well.)
                const takenOut = new Set(db.listRoomRemovals(this.id).map((r) => r.user_id));
                const cleaned = withoutParticipants(this.state.queue, this.state.pendingSuggestions, (id) => takenOut.has(id) || moderation.isBanned(id));
                if (cleaned) {
                    this.state.queue = cleaned.queue;
                    this.state.pendingSuggestions = cleaned.pendingSuggestions;
                    logger.info(`[Room ${this.id}] Left out ${cleaned.removed} saved entr${cleaned.removed === 1 ? 'y' : 'ies'} of banned or removed people.`);
                }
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
        } catch (error) {
            logger.error(`[Room ${this.id}] Failed to restore saved state:`, error);
        }

        // Clear stale lobby preview for long-dormant rooms (YouTube metadata
        // in the preview may be > 28 days old). Playback state is preserved
        // so the room resumes exactly where it left off.
        const TWENTY_EIGHT_DAYS_S = 28 * 24 * 60 * 60;
        if (metadata.last_active_at) {
            const dormantSeconds = Math.floor(Date.now() / 1000) - metadata.last_active_at;
            if (dormantSeconds > TWENTY_EIGHT_DAYS_S) {
                logger.info(`[Room ${this.id}] Dormant for ${Math.floor(dormantSeconds / 86400)} days. Clearing stale lobby preview.`);
                try { db.updateLobbyPreview(this.id, null); } catch (e) { /* ignore */ }
            }
        }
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

    getSummary() {
        // No lobby preview for Apple rooms, see persistLobbyPreview().
        const track = this.metadata.provider === 'apple' ? null : this.state.currentTrack;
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
        // 28-day TOS cleanup, so this viewer sees real metadata instead of
        // loading skeletons. No-op (no API call) when nothing is missing.
        this.rehydrateVisibleMetadata().catch(err =>
            logger.error(`[Rehydrate] Room ${this.id} failed:`, err));
    }

    // Re-fetch metadata for the currently-playing track and for whatever is in
    // the queue, the review list, the library or among the bans and had its
    // cached title nulled by the 28-day cleanup. Keyed on "title is missing",
    // not age, so it reliably fills gaps and skips work otherwise.
    // Cheap: one batched YouTube call per 50 ids the videos table cannot tell,
    // and only the first viewer after a dormant gap pays for it — once healed,
    // later joins find nothing missing and return immediately.
    async rehydrateVisibleMetadata() {
        if (this.isRehydrating) return;

        const ids = [];
        const seen = new Set();
        const collect = (track) => {
            if (track && track.videoId && !track.title && !seen.has(track.videoId)) {
                seen.add(track.videoId);
                ids.push(track.videoId);
            }
        };
        collect(this.state.currentTrack);
        for (const track of this.state.queue) collect(track);
        for (const track of this.state.pendingSuggestions) collect(track);
        for (const track of this.state.history) if (Date.now() - track.playedAt < LIBRARY_SHOWS_MS) collect(track);
        for (const ban of this.state.bannedVideos) if (!this.goneBans.has(ban.videoId)) collect(ban);
        if (ids.length === 0) return;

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
            // checkVideoAvailability returns Map<id, {title,artist,thumbnail,duration,fetched_at}|null>
            // and re-caches each hit via db.upsertVideo (refreshing fetched_at), so the
            // DB heals too. A null value means "couldn't verify" (no API key / quota /
            // error) — leave the track as a skeleton rather than guess.
            logger.info(`[Rehydrate] Room ${this.id}: ${ids.length} visible track(s) missing metadata — fetching ${unknown.length} from YouTube.`);
            for (const [id, meta] of await this.checkVideoAvailability(unknown)) fresh.set(id, meta);
            const resolved = ids.filter(id => fresh.get(id)).length;

            const apply = (track) => {
                if (!track || !track.videoId || track.title) return track;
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
            // never fill. We deliberately keep:
            //   • present-but-null ids — "couldn't verify" (no key / quota / fetch
            //     error); checkVideoAvailability returns those present, so they stay
            //     as skeletons for a later retry. With no API key EVERY id comes back
            //     present-with-null, so nothing is dropped (no accidental queue wipe).
            //   • index 0 — it mirrors the now-playing currentTrack, and tick()/skip
            //     logic assumes queue[0] is current; removing it would desync playback.
            //     The playing copy is left in place too (PLAYBACK_ERROR handles that).
            const isConfirmedGone = (track) =>
                !!track && !track.title && seen.has(track.videoId) && !fresh.has(track.videoId);

            const newQueue = this.state.queue
                .filter((track, i) => i === 0 || !isConfirmedGone(track))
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
            for (const ban of this.state.bannedVideos) if (isConfirmedGone(ban)) this.goneBans.add(ban.videoId);
            this.forgetInHistoryDb(ids.filter((id) => !fresh.has(id)));
            const replace = (list, after) => {
                const before = this.state[list];
                if (after.length < before.length || after.some((track, i) => track !== before[i])) this.updateState({ [list]: after });
            };
            replace('pendingSuggestions', this.state.pendingSuggestions.filter((track) => !isConfirmedGone(track)).map(apply));
            replace('history', this.state.history.filter((track) => !isConfirmedGone(track)).map(applyUnderItsId));
            replace('bannedVideos', this.state.bannedVideos.map(applyUnderItsId));

            if (resolved < ids.length) {
                logger.warn(`[Rehydrate] Room ${this.id}: filled ${resolved}/${ids.length} — ${ids.length - resolved} unresolved (YOUTUBE_API_KEY missing/quota, or videos unavailable).`);
            } else {
                logger.info(`[Rehydrate] Room ${this.id}: filled ${resolved}/${ids.length} stale track(s).`);
            }
        } finally {
            this.isRehydrating = false;
        }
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

    // Sends sockets what changed, with the values the state holds now. Those
    // with too much unread are told later: with the next change after they
    // have read everything, or on the next tick (catchUp).
    //
    // Serialize once per distinct viewer, not once per socket: sockets without
    // an identity share one projection, and so do a user's several tabs, as
    // long as they block the same people. A viewer who may see nothing of the
    // change gets no message: an empty one would tell that something waits for
    // approval.
    sendChanges(clients, { whole, keys }) {
        const payload = {};
        if (!whole) for (const key of keys) payload[key] = this.state[key];
        const byViewer = new Map();
        for (const client of clients) {
            if (client.readyState !== 1) continue;
            const owed = this.missed.get(client);
            if (client.bufferedAmount > (owed ? 0 : HOLD_BACK_BYTES)) {
                this.missed.set(client, addChanges(owed, whole ? null : keys));
                continue;
            }
            if (owed) {
                client.unreadAnswers = 0; // It has read everything (unread.js).
                this.missed.delete(client);
                this.sendChanges([client], addChanges(owed, whole ? null : keys));
                continue;
            }
            const viewer = viewerOf(client);
            let news = byViewer.get(viewer.key);
            if (news === undefined) {
                const seen = projectState(whole ? this.state : payload, viewer, this.metadata.owner_id);
                const message = JSON.stringify({ type: whole ? "state" : "state_delta", payload: seen });
                news = Object.keys(seen).length > 0 ? { message, bytes: Buffer.byteLength(message) } : null;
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
        const payload = typeof message === 'string' ? message : JSON.stringify(message);
        for (const client of this.clients) {
            if (client.readyState === 1) { // OPEN
                client.send(payload);
            }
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
        this.state.currentTrack = { ...track, startedAt: Date.now() - (seconds * 1000) };
        if (this.state.queue[0] && this.state.queue[0].id === track.id) {
            this.state.queue = [this.state.currentTrack, ...this.state.queue.slice(1)];
        }
    }

    updateState(newState) {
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
        }
        const before = this.state;
        this.state = { ...before, ...newState };
        if (trackChanged) this.persistLobbyPreview();
        this.broadcastDelta(newState);
        // What leaves a list leaves the disk at once: after a crash it would be
        // back, and with it the name of whoever suggested it.
        if (SAVED_LISTS.some((list) => list in newState && hasLostEntry(before[list], newState[list]))) this.saveState();
    }

    broadcastDelta(delta) {
        this.queueBroadcast(Object.keys(delta));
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
        this.pendingBroadcast = null;
        if (!pending || this.destroyed || this.deleted) return;
        this.lastBroadcastAt = Date.now();
        this.sendChanges(this.clients, pending);
    }

    // The lists wait, but whoever changed one sees it at once: a vote that
    // shows nothing is pressed again, and the second press takes it back.
    showOwnChange(ws) {
        if (this.pendingBroadcast && this.clients.has(ws)) this.sendChanges([ws], this.pendingBroadcast);
    }

    cancelBroadcast() {
        if (this.broadcastTimer) clearTimeout(this.broadcastTimer);
        this.broadcastTimer = null;
        this.pendingBroadcast = null;
    }

    persistLobbyPreview() {
        // Apple Music artwork and titles may only appear next to playback, so an
        // Apple room's lobby card never shows what is playing.
        const track = this.metadata.provider === 'apple' ? null : this.state.currentTrack;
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

                // Move current track to history if it exists
                let newHistory = [...this.state.history];
                if (this.state.currentTrack) {
                    const trackToSave = forLibrary(this.state.currentTrack);
                    newHistory.push(trackToSave);

                    // Persist history addition to Database (non-blocking worker thread)
                    dbAsync.addToRoomHistory(this.id, trackToSave);
                }

                // Cap memory history
                if (newHistory.length > 200) {
                    newHistory = newHistory.slice(-200);
                }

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

    async populateQueueFromHistory() {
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
            let needed = targetFillSize;

            // 2. Filter Candidates (Repetition, Duration)

            // Deduplicate history for the candidate pool to avoid frequency bias
            const uniqueHistoryMap = new Map();
            history.forEach(track => uniqueHistoryMap.set(track.videoId, track));
            const uniqueHistory = Array.from(uniqueHistoryMap.values());

            // Check if we have enough unique history?
            // If unique history is small, we might just re-add same songs?
            // "If there is less than half of the queue size in history, add the total amount of songs"

            const shuffledHistory = shuffleArray([...uniqueHistory]);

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
            // Skip API validation when no viewers to save quota. Note: the 28-day
            // cleanup only NULLs the videos table (rows/IDs persist), so candidates
            // here may carry null title/artist. That's fine — when no one is watching
            // we don't re-fetch, and the next viewer's rehydrateVisibleMetadata() fills
            // the gaps on join. Full API validation also runs here when viewers are present.
            // Apple's catalog has no daily quota, and an Apple pick that the
            // host's country does not offer would fail on the host: always check.
            // While a run of failures points to the host, YouTube is not asked
            // either: the Auto-DJ would ask about the same few songs all day
            // (see handlePlaybackError).
            const hostFailing = this.failedTrackStreak >= REQUEUE_FROM_STREAK;
            const validVideos = ((this.hasViewers() && !hostFailing) || this.metadata.provider === 'apple')
                ? await this.checkVideoAvailability(videoIdsToCheck)
                : new Map(videoIdsToCheck.map(id => [id, null]));

            const finalTracks = [];
            const invalidVideoIds = new Set();

            for (const track of candidates) {
                if (validVideos.has(track.videoId)) {
                    const fresh = validVideos.get(track.videoId);
                    finalTracks.push({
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
                        suggestedByGuestTag: undefined
                    });
                } else {
                    invalidVideoIds.add(track.videoId);
                }
            }

            // Remove invalid videos from history entirely (use current state so we don't drop entries added during async work)
            if (invalidVideoIds.size > 0) {
                const cleanedHistory = this.state.history.filter(t => !invalidVideoIds.has(t.videoId));
                this.updateState({ history: cleanedHistory });
                // From the stored library too, or they come back when the room loads again.
                this.forgetInHistoryDb(invalidVideoIds);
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
                    newState.isPlaying = true;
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
        logger.info(`[Room ${this.id}] Apple Music storefront: ${storefront}${guessed ? " (the owner's country, until their player reports the account)" : ''}`);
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
        logger.info(`[Room ${this.id}] Queue checked in storefront ${this.metadata.apple_storefront}: ${dropped} not available there.`);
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
            const missing = keys.filter(key => !found.has(key));
            if (missing.length > 0 && appleCatalog.equivalents) {
                equivalent = await appleCatalog.equivalents(storefront, missing);
            }
        } catch (e) {
            logger.error(`[Room ${this.id}] Apple Music lookup failed: ${e && e.code} ${e && e.message}`);
            return unchecked();
        }
        const result = new Map();
        for (const key of keys) {
            const track = found.get(key) || equivalent.get(key);
            if (!track) continue;
            const meta = { title: track.title, artist: track.artist, thumbnail: track.thumbnail, duration: track.duration, fetched_at: unixNow() };
            result.set(key, track.videoId === key ? meta : { ...meta, videoId: track.videoId });
            try {
                db.upsertVideo({ id: track.videoId, ...meta, category_id: null, language: null });
            } catch (e) { /* ignore cache refresh errors */ }
        }
        return result;
    }

    async checkVideoAvailability(videoIds) {
        if (this.metadata.provider === 'apple') return this.checkAppleAvailability(videoIds);
        if (!this.apiKey || videoIds.length === 0) return new Map(videoIds.map(id => [id, null]));

        const validVideos = new Map();

        const chunkSize = 50;
        for (let i = 0; i < videoIds.length; i += chunkSize) {
            const chunk = videoIds.slice(i, i + chunkSize);
            youtubeQuota.noteLookup();
            try {
                const apiUrl = `https://www.googleapis.com/youtube/v3/videos?id=${chunk.join(',')}&part=status,snippet,contentDetails&key=${this.apiKey}`;
                const response = await fetch(apiUrl);

                if (!response.ok) {
                    const errorBody = await response.text().catch(() => '');
                    logger.error(`[AutoRefill] API returned HTTP ${response.status}: ${errorBody.slice(0, 200)}`);
                    for (const id of chunk) validVideos.set(id, null);
                    continue;
                }

                const data = await response.json();

                // What YouTube does not return counts as gone and is deleted
                // for good. Nothing at all for several videos is rather a
                // faulty answer: they count as not checked.
                if (!data.items || (data.items.length === 0 && chunk.length > 3)) {
                    logger.warn(`[AutoRefill] API returned none of ${chunk.length} video(s).`);
                    for (const id of chunk) validVideos.set(id, null);
                } else {
                    for (const item of data.items) {
                        const status = item.status;
                        if (status) {
                            if (status.privacyStatus === 'private') continue;
                            if (status.uploadStatus === 'rejected') continue;
                            if (status.embeddable === false) continue;

                            const snippet = item.snippet;
                            const freshData = snippet ? {
                                thumbnail: snippet.thumbnails?.high?.url || snippet.thumbnails?.default?.url,
                                title: snippet.title,
                                artist: snippet.channelTitle,
                                duration: item.contentDetails ? parseISO8601Duration(item.contentDetails.duration) : null,
                                fetched_at: unixNow(),
                            } : null;

                            validVideos.set(item.id, freshData);

                            if (snippet) {
                                try {
                                    db.upsertVideo({
                                        id: item.id,
                                        title: snippet.title,
                                        artist: snippet.channelTitle,
                                        thumbnail: freshData.thumbnail,
                                        duration: item.contentDetails ? parseISO8601Duration(item.contentDetails.duration) : null,
                                        category_id: snippet.categoryId || null,
                                        language: snippet.defaultAudioLanguage || snippet.defaultLanguage || null,
                                    });
                                } catch (e) { /* ignore cache refresh errors */ }
                            }
                        }
                    }
                    // IDs not returned by the API are genuinely deleted/private — leave them out of validVideos
                }
            } catch (e) {
                logger.error("[AutoRefill] API Check Failed:", e);
                for (const id of chunk) validVideos.set(id, null);
            }
        }
        return validVideos;
    }

    async handleMessage(ws, message) {
        const sendAck = () => {
            if (message.msgId && ws.readyState === 1) {
                ws.send(JSON.stringify({ type: "ACK", msgId: message.msgId }));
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
                this.handleFetchSuggestions(ws, r.data);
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

        // Title and artist come from the server, never from the payload. The
        // client used to supply both the cache key AND the search term, which
        // let anyone write an arbitrary result list under a popular track's id —
        // platform-wide, for the 30 days the cache lives, and from there into
        // real queues via autoRefill. Resolving against the room's own tracks
        // (falling back to the videos table for one that just rotated out) pins
        // the search to metadata we already hold for that exact id.
        const known = this.findRoomTrack(videoId) || db.getVideo(videoId);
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
                if (age < 2592000) {
                    ws.send(JSON.stringify({ type: "SUGGESTION_RESULT", payload: { sourceVideoId: videoId, suggestions: cached.data } }));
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
            logger.info("[Suggestions] Fetching Search for query:", encodeURIComponent(query));

            const response = await fetch(apiUrl, {
                headers: { 'Referer': process.env.URL || 'https://cuevote.com' }
            });
            const data = await response.json();
            logger.info("[Suggestions] YouTube Response: items:", data.items?.length ?? 0);
            if (isQuotaExceeded(data)) {
                youtubeQuota.searchesRanOut();
                ws.send(JSON.stringify(searchRefusal({ reason: 'paused' }, { forSuggestion: false })));
                return;
            }

            if (data.items) {
                const suggestions = data.items
                    .filter(item => item.id.videoId !== videoId) // Exclude self
                    .map(item => ({
                        videoId: item.id.videoId,
                        title: item.snippet.title,
                        artist: item.snippet.channelTitle,
                        thumbnail: item.snippet.thumbnails.high?.url || item.snippet.thumbnails.default?.url
                    }));

                // Save to Cache
                db.saveRelatedVideos(videoId, suggestions);

                // Send to Client
                ws.send(JSON.stringify({ type: "SUGGESTION_RESULT", payload: { sourceVideoId: videoId, suggestions } }));
            } else {
                logger.error("[Suggestions] No items found in response (pageInfo: %j)", data?.pageInfo);
                ws.send(JSON.stringify({ type: "error", message: "No suggestions found." }));
            }
        } catch (e) {
            logger.error("Manual Fetch Error:", e);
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

        const { query } = payload; // Moved up for title check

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

        // Rate Limiting (5 seconds) - Bypass for owner
        const now = Date.now();
        if (!canBypass && ws.lastSuggestionTime && (now - ws.lastSuggestionTime < 5000)) {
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
        // A search term can only be cached once its video is in the videos
        // table (foreign key): for a new video, after the lookup below.
        let searchedTerm = null;

        // 1. Resolve Video ID (URL or Search)
        const urlMatch = query.match(/(?:youtube\.com\/(?:[^/]+\/.+\/|(?:v|e(?:mbed)?)\/|.*[?&]v=)|youtu\.be\/)([^"&?/\s]{11})/);

        if (urlMatch) {
            videoId = urlMatch[1];
        } else {
            // Check Search Cache
            const cachedSearchId = db.getSearchTermVideo(query);
            if (cachedSearchId) {
                logger.info(`[Search Cache] Hit for "${query}" -> ${cachedSearchId}`);
                videoId = cachedSearchId;
            } else if (this.apiKey) {
                if (this.hasEnoughWaiting(ws, null)) return;
                const quota = youtubeQuota.startSearch(userId);
                if (!quota.ok) {
                    ws.lastSuggestionTime = previousSuggestionTime;
                    ws.send(JSON.stringify(searchRefusal(quota, { forSuggestion: true })));
                    return;
                }
                // Search via API
                try {
                    // Fetch up to 5 results to find a non-livestream
                    const searchUrl = `https://www.googleapis.com/youtube/v3/search?part=snippet&q=${encodeURIComponent(query)}&type=video&maxResults=5&key=${this.apiKey}`;
                    const searchRes = await fetch(searchUrl, {
                        headers: {
                            'Referer': process.env.URL || 'https://cuevote.com'
                        }
                    });
                    const searchData = await searchRes.json();
                    // An empty quota holds for everyone, whoever asked.
                    const ranOut = isQuotaExceeded(searchData);
                    if (ranOut) youtubeQuota.searchesRanOut();
                    if (!speaksFor(ws, who)) return endSuggestion(ws);
                    if (ranOut) {
                        ws.lastSuggestionTime = previousSuggestionTime;
                        ws.send(JSON.stringify(searchRefusal({ reason: 'paused' }, { forSuggestion: true })));
                        return;
                    }

                    if (searchData.items && searchData.items.length > 0) {
                        // Find first non-livestream
                        const validVideo = searchData.items.find(item => item.snippet && item.snippet.liveBroadcastContent === 'none');

                        if (validVideo) {
                            videoId = validVideo.id.videoId;
                        } else {
                            videoId = searchData.items[0].id.videoId;
                        }

                        // Cache the result
                        if (videoId) {
                            db.cacheSearchTerm(query, videoId);
                            searchedTerm = query;
                        }
                    }
                } catch (err) {
                    logger.error("Search failed:", err);
                }
            }
        }

        if (!videoId) {
            ws.send(JSON.stringify({ type: "error", message: "Could not find video." }));
            return;
        }

        // 2. Fetch Details & Validate
        let track = null;

        // Check if banned before anything else
        if (this.state.bannedVideos.some(b => b.videoId === videoId)) {
            ws.send(JSON.stringify({ type: "error", message: "This video has been banned from this channel." }));
            return;
        }
        if (this.hasEnoughWaiting(ws, videoId)) return;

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
            youtubeQuota.noteLookup();
            try {
                const apiUrl = `https://www.googleapis.com/youtube/v3/videos?id=${videoId}&part=contentDetails,snippet,status&key=${this.apiKey}`;
                const response = await fetch(apiUrl, {
                    headers: {
                        'Referer': process.env.URL || 'https://cuevote.com'
                    }
                });
                const data = await response.json();
                if (!speaksFor(ws, who)) return endSuggestion(ws);

                if (data.items && data.items.length > 0) {
                    const videoData = data.items[0];

                    // Check Embeddable Status
                    if (videoData.status && videoData.status.embeddable === false) {
                        ws.send(JSON.stringify({ type: "error", message: "This video playback is restricted by the owner (Not Embeddable)." }));
                        return;
                    }

                    // Check Age Restriction
                    if (videoData.contentDetails?.contentRating?.ytRating === 'ytAgeRestricted') {
                        ws.send(JSON.stringify({ type: "error", message: "Age-restricted videos are not allowed." }));
                        return;
                    }

                    const broadcastContent = videoData.snippet.liveBroadcastContent;
                    if (broadcastContent === 'live') {
                        ws.send(JSON.stringify({ type: "error", message: "Livestreams are not allowed." }));
                        return;
                    }

                    const durationInSeconds = parseISO8601Duration(videoData.contentDetails.duration);
                    if (durationInSeconds === 0 && broadcastContent !== 'none') {
                        ws.send(JSON.stringify({ type: "error", message: "Livestreams are not allowed." }));
                        return;
                    }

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
                        thumbnail: videoData.snippet.thumbnails.high?.url || videoData.snippet.thumbnails.default?.url,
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
                    if (searchedTerm) db.cacheSearchTerm(searchedTerm, videoId);
                } else {
                    logger.info(`[DEBUG API] Video Details Response Missing Items. Status: ${response.status}. Error: ${data.error?.message || 'no items'}.`);
                }
            } catch (apiError) {
                logger.error("YouTube API Check failed:", apiError);
            }
        }

        // A video id that resolved to no metadata: no API key, a quota refusal,
        // or a video that is gone. Reject rather than queue something unverified.
        if (!track) {
            ws.send(JSON.stringify({ type: "error", message: "Server could not verify video details." }));
            return;
        }

        this.queueSuggestion(ws, track, { canBypass, isUserOwner, trackToReplaceId });
    }

    // Finds what a suggestion in an Apple Music room means: a music.apple.com
    // link, or a search in the host's country that prefers the original music
    // video (bestMatch). Sends the error itself and returns null when there is
    // nothing to queue, also when the socket no longer speaks for `who`.
    async resolveAppleSuggestion(ws, query, canBypass, who) {
        const fail = (message, code) => {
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

    // Whoever the owner blocks. The owner is not shown what they suggest
    // (projectState), so nobody decides on it: it must neither fill the list
    // of what waits, nor keep somebody else's suggestion of the same video out.
    blockedByOwner() {
        return new Set(db.listBlocks(this.metadata.owner_id).map((b) => b.blocked_id));
    }

    // Whether whoever suggests has as many waiting as one person may, and tells
    // them so. The owner may have any number, and a video approved before does
    // not wait. `videoId` is null while only YouTube could tell which one is
    // meant. What waits already gets the same answer: it is not theirs to know.
    hasEnoughWaiting(ws, videoId) {
        const { suggestionMode, autoApproveKnown, pendingSuggestions } = this.state;
        if (suggestionMode !== 'manual' || isOwner(this, ws) || (autoApproveKnown && this.knownVideos.has(videoId))) return false;
        if (pendingSuggestions.filter(t => t.suggestedBy === ws.user.id).length < MAX_PER_PERSON) return false;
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
        // Duplicate Title Check (After we have track details)
        if (track.title && this.state.duplicateCooldown > 0 && !canBypass) {
            const cooldown = this.state.duplicateCooldown;
            const titleToCheck = track.title.toLowerCase().trim();

            // Check Queue + recent History. Skip entries whose title was cleared by
            // the 28-day metadata cleanup (null) — t.title.toLowerCase() would throw.
            const queueTitles = this.state.queue
                .filter(t => t.title)
                .map(t => t.title.toLowerCase().trim());
            const historyToCheck = this.state.history.slice(-cooldown)
                .filter(t => t.title)
                .map(t => t.title.toLowerCase().trim());

            // Logic: Check combined list of recent history + current queue
            const combinedList = [...historyToCheck, ...queueTitles];
            const recentTracks = combinedList.slice(-cooldown);

            const isDuplicate = recentTracks.some(t => t === titleToCheck);

            if (isDuplicate) {
                ws.send(JSON.stringify({ type: "error", message: `This video was recently played (Limit: ${cooldown}).` }));
                return;
            }
        }

        // Manual Review Check
        if (this.state.suggestionMode === 'manual' && !canBypass) {
            // Check if video is known and auto-approve is enabled
            const isKnown = this.knownVideos.has(track.videoId);
            if (this.state.autoApproveKnown && isKnown) {
                // Auto-approve: Skip adding to pending, proceed to queue
                logger.info(`[Auto-Approve] Video ${track.title} (${track.videoId}) is known. Bypassing review.`);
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
                const blocked = this.blockedByOwner();
                const shown = pending.filter(t => !blocked.has(t.suggestedBy));
                const isNew = !blocked.has(track.suggestedBy) && !shown.some(t => t.videoId === track.videoId);
                const kept = pending.length < MAX_WAITING ? pending : shown;
                const newPending = isNew ? withOneMore(kept, { ...track, suggestedAt: Date.now() }) : pending;
                this.updateState({ pendingSuggestions: newPending });
                ws.send(JSON.stringify({ type: "info", message: "Submitted" }));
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
        if (newQueue.length === 1) {
            newState.currentTrack = { ...newQueue[0], startedAt: Date.now() };
            newQueue[0] = newState.currentTrack;
            newState.isPlaying = true;
            newState.progress = 0;
        } else {
            // Re-order: the track just added may be a priority pick.
            newState.queue = sortUpcoming(newQueue);
        }
        this.updateState(newState);

        // Send Success Message (For all successful queue additions: Owner Bypass, Auto-Approve, or Auto-Mode)
        ws.send(JSON.stringify({ type: "success", message: "Added" }));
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

            this.updateState({ queue: sortUpcoming(queue) });
        }
    }

    // saveToHistory: false for a track that never played (an Apple item the
    // host's storefront does not offer): history feeds the library and Auto-DJ.
    handleNextTrack({ saveToHistory = true, auto = false } = {}) {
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
            if (failed.notice) this.broadcast({ type: "VIDEO_STATUS", payload: failed.notice });
            if (auto && failed.requeue && this.state.queue.length > 1
                && !this.isShutOut(this.state.currentTrack.suggestedBy)) {
                requeued = this.requeueEntry(this.state.currentTrack);
            } else if (failed.onDrop) {
                failed.onDrop();
            }
        }
        const newQueue = [...this.state.queue];

        // Move current track to history
        let newHistory = [...this.state.history];
        if (this.state.currentTrack && saveToHistory) {
            const trackToSave = forLibrary(this.state.currentTrack);
            newHistory.push(trackToSave);

            dbAsync.addToRoomHistory(this.id, trackToSave);
        }

        // Cap memory history
        if (newHistory.length > 200) {
            newHistory = newHistory.slice(-200);
        }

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
        // The room may have moved on during the lookup.
        const now = this.state.currentTrack;
        if (!now || now.id !== current.id || now.videoId !== videoId) return;
        if (!song) {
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
    // reads back the next time it loads.
    forgetInHistoryDb(videoIds) {
        for (const videoId of videoIds) {
            try {
                db.removeFromRoomHistory(this.id, videoId);
            } catch (err) {
                logger.error(`[Room ${this.id}] Failed to remove ${videoId} from the stored history: ${err && err.message}`);
            }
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

        const now = Date.now();
        const CACHE_TTL_MS = 5 * 60 * 1000;            // Re-check same video after 5 min

        let isGenuinelyUnavailable = true;
        let reason = 'unavailable';

        // Check per-video cache to avoid burning quota for the same video
        const cached = this.videoStatusCache.get(videoId);
        if (cached && (now - cached.checkedAt) < CACHE_TTL_MS) {
            reason = cached.reason;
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
            // second PLAYBACK_ERROR for the same video arriving mid-check
            // passes the entry guard again and would skip twice.
            if (this.videoStatusChecksInFlight.has(videoId)) return;
            this.videoStatusChecksInFlight.add(videoId);
            youtubeQuota.noteLookup();
            try {
                const apiUrl = `https://www.googleapis.com/youtube/v3/videos?id=${videoId}&part=status,contentDetails&key=${this.apiKey}`;
                const response = await fetch(apiUrl);
                const data = await response.json();

                if (!response.ok || data.error) {
                    logger.error("[PlaybackError] YouTube API returned error:", data.error?.message || `HTTP ${response.status}`);
                    isGenuinelyUnavailable = false;
                    reason = 'check_failed';
                } else if (data.items && data.items.length > 0) {
                    const status = data.items[0].status;
                    if (status) {
                        if (status.privacyStatus === 'private') {
                            reason = 'private';
                        } else if (status.uploadStatus === 'rejected') {
                            reason = 'rejected';
                        } else if (status.embeddable === false) {
                            reason = 'not_embeddable';
                        } else {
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
                this.videoStatusChecksInFlight.delete(videoId);
            }
            this.videoStatusCache.set(videoId, { reason, checkedAt: now });
        } else {
            isGenuinelyUnavailable = false;
            reason = 'no_api_key';
        }

        // Re-validate after the awaits above: tick() or a manual skip may have
        // advanced the queue during the API check, or the host paused. Acting
        // on the stale error now would skip a track that never failed.
        const current = this.state.currentTrack;
        if (!current || current.id !== track.id || !this.state.isPlaying) return;
        // The track started playing during the check, for the room or on
        // this very device: the error is out of date.
        if (this.playingOn.trackId === track.id && (this.playingOn.reports !== heardBefore
            || (this.playingOn.by.get(ws) || 0) !== ownBefore)) return;

        // The title travels along: by the time clients show the notice, the
        // next track may already be current.
        const notice = { videoId, status: reason, title: current.title || null };
        if (isGenuinelyUnavailable) {
            // The video itself is gone: that says nothing about the host, so
            // the next track comes at once.
            logger.info(`[PlaybackError] Video ${videoId} genuinely unavailable (${reason}). Skipping with history.`);
            this.broadcast({ type: "VIDEO_STATUS", payload: notice });
            this.failedTrackStreak = 0;
            this.handleNextTrack();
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
        this.updateState({ queue: sortUpcoming(queue) });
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
        this.updateState({ isPlaying: playing });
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

            if (newQueue.length === 1) {
                newState.currentTrack = { ...newQueue[0], startedAt: Date.now() };
                newQueue[0] = newState.currentTrack;
                newState.queue = newQueue;
                newState.isPlaying = true;
                newState.progress = 0;
            } else {
                newState.queue = sortUpcoming(newQueue);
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

            if (index === 0) {
                // Preserve deleted current track in history for Auto-DJ pool,
                // unless it could not play here.
                const failed = this.settleFailedMove(this.state.currentTrack);
                let newHistory = [...this.state.history];
                if (this.state.currentTrack && !failed) {
                    const trackToSave = forLibrary(this.state.currentTrack);
                    newHistory.push(trackToSave);
                    dbAsync.addToRoomHistory(this.id, trackToSave);
                }
                if (newHistory.length > 200) {
                    newHistory = newHistory.slice(-200);
                }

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
    // are taken back. What plays now plays on. Returns the entries removed.
    purgeParticipant(userId) {
        if (!userId) return 0;
        const next = withoutParticipants(this.state.queue, this.state.pendingSuggestions, (id) => id === userId);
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
                updated = { ...rest, suggestedBy: toId, suggestedByIsGuest: false };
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
                const updated = rekey(track);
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
            this.state.queue = sortUpcoming(this.state.queue);
            this.broadcastState();
        }
        return changed;
    }

    scrubDeletedUser(userId) {
        const id = String(userId).trim();
        const guestTag = guest.tagOf(id);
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
            db.saveRoomStateAndActivity(this.id, this.state, this.knownVideos);
        } catch (error) {
            logger.error(`[Room ${this.id}] Failed to save the state: ${error.message}`);
        }
    }

    destroy() {
        if (this.failedTrackMove) clearTimeout(this.failedTrackMove.timer);
        clearInterval(this.interval);
        clearInterval(this.stateSaveInterval);
        clearInterval(this.cacheCleanupInterval);
        // No state broadcast waits or starts from here on.
        this.destroyed = true;
        this.cancelBroadcast();
        try { db.saveRoomState(this.id, this.state, this.knownVideos); } catch (e) { /* ignore */ }
    }
}

// index.js hands over the Apple Music catalog when MusicKit is configured.
Room.setAppleCatalog = (catalog) => { appleCatalog = catalog || null; };
// index.js hands over the YouTube quota that keeps its count in the database.
Room.setYouTubeQuota = (quota) => { youtubeQuota = quota || createYouTubeQuota(); };

module.exports = Room;
