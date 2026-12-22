// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
const crypto = require("crypto");
const db = require("./db");
const dbAsync = require("./db-async");
const logger = require("./logger");
const schemas = require("./schemas");
const { sortUpcoming, compareUpcoming, AUTO_DJ } = require("./queue-order");
const guest = require("./guest");
const { appleTrackKey, parseTrackKey } = require("./track-keys");
const { bestMatch, isAppleMusicPage, isStorefront, looksLikeLink, parseAppleMusicLink } = require("./apple-catalog");
const { createYouTubeQuota, isQuotaExceeded } = require("./youtube-quota");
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
// videos.list calls one room may make for its programme in ten minutes.
const PROGRAMME_CHECK_CALLS = 20;
const PROGRAMME_CHECK_WINDOW_MS = 10 * 60 * 1000;
// How long the check waits for YouTube before it counts as no answer.
const PROGRAMME_CHECK_TIMEOUT_MS = 10 * 1000;
// How long a block entry the player refused waits for YouTube's answer:
// until then it plays without picture. After it, the entry goes as if YouTube
// could not be asked. A queue track waits as long as the answer takes. A
// question asked longer ago than this most likely hangs: a new refusal asks
// anew past it.
const PLAYBACK_CHECK_TIMEOUT_MS = 10 * 1000;
// How long YouTube's answer about a refused video counts before a new refusal
// asks again (handlePlaybackError, askVideoStatus).
const VIDEO_STATUS_TTL_MS = 5 * 60 * 1000;
// The daily cleanup clears the fixed lengths and the host's country this long
// after the start (db.cleanupPastProgrammes): such a block is long over.
const PROGRAMME_KEEP_MS = 28 * 24 * 60 * 60 * 1000;
// How long a room waits before it reads or writes its programme again after
// the database refused (loadProgramme, persistProgramme). A write waits up to
// 5 s for a locked database (db.js), and the whole server waits with it: the
// room does not try on every change meanwhile.
const PROGRAMME_DB_RETRY_MS = 30 * 1000;
// After a failed read, an owner's change makes the room read again at most
// this often (programmeRead): the changes a tab sends together in their
// order then all find the room as it was.
const PROGRAMME_READ_GAP_MS = 5 * 1000;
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
// Player errors that say the video cannot play here: not found or private
// (100), not embeddable (101, 150). Not 153, which a missing referrer causes
// for every video.
const PLAYER_REFUSALS = new Set([100, 101, 150]);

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
// The third item error within a minute pauses instead of skipping.
const APPLE_ITEM_ERROR_LIMIT = 3;
const APPLE_ITEM_ERROR_WINDOW_MS = 60 * 1000;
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

// How long a request to YouTube waits for its answer. After that it fails as
// one that cannot reach YouTube. Node's fetch has no limit for the whole
// request: it waits five minutes for the headers and five for each pause in
// the body, so a request that hangs can take five minutes or longer (found
// 12.12.2026).
const YOUTUBE_TIMEOUT_MS = 10 * 1000;

// A room sends its state to all its sockets at most once in this window. Every
// vote changed the state of every socket in the room, so a burst of votes cost
// sockets × votes sends: one guest on 300 sockets, 60 votes each, held the
// server for 17 s (20.12.2026). The first change after a quiet window goes out
// at once; the changes inside the window go out together at its end, with the
// state as it is then. Messages to one socket are never held back.
const BROADCAST_WINDOW_MS = 100;

// Whether YouTube itself has not said yet what a video of the programme is: no
// check at all, or one from the videos cache (cachedProgrammeCheck).
function unanswered(check) {
    return !check || check.status === 'unknown' || !!check.unverified;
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
// over localhost; the same is now true of the socket.
const TRACK_COLLECTIONS = ['queue', 'history', 'pendingSuggestions', 'bannedVideos'];

function projectTrack(track, viewerId) {
    if (!track || typeof track !== 'object') return track;
    const { voters, suggestedBy, ...rest } = track;
    const myVote = viewerId && voters ? voters[viewerId] : undefined;
    return myVote ? { ...rest, myVote } : rest;
}

// A copy of a state — or of a delta — with those fields removed and the viewer's
// own vote added. Only keys that are actually present get touched, so deltas
// pass through unchanged apart from the track collections they carry.
//
// `ownerId` is the owner's account id as well. A viewer only needs to know
// whether it is the owner, which travels as `isOwner`; the id itself goes to
// the owner alone, so that clients from before `isOwner` keep working for them.
//
// `roomOwnerId` is the room's owner (metadata.owner_id): a delta carries no
// `ownerId`. Everyone else gets the programme as guests see it.
function projectState(state, viewerId, roomOwnerId) {
    if (!state || typeof state !== 'object') return state;
    const out = { ...state };
    if ('currentTrack' in out) out.currentTrack = projectTrack(out.currentTrack, viewerId);
    for (const key of TRACK_COLLECTIONS) {
        if (Array.isArray(out[key])) out[key] = out[key].map(t => projectTrack(t, viewerId));
    }
    if ('ownerId' in out) {
        out.isOwner = !!viewerId && viewerId === out.ownerId;
        if (!out.isOwner) delete out.ownerId;
    }
    if (out.programme && !(viewerId && viewerId === roomOwnerId)) {
        out.programme = programmes.guestProgramme(out.programme);
    }
    return out;
}

function viewerIdOf(ws) {
    return (ws && ws.user && ws.user.id) || '';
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
// answer names no one.
function endSuggestion(ws) {
    if (ws.readyState !== 1) return; // 1: OPEN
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
        this.lastBroadcastAt = 0;
        this.knownVideos = new Set(); // Stores videoIds of approved videos
        this.ipBlockedVideos = new Map(); // videoId -> { failCount, lastFailedAt } for IP-blocked cooldown
        this.consecutiveIPErrors = 0;    // Consecutive confirmed IP-block events
        this.networkThrottleUntil = 0;   // Timestamp: suppress API calls and pause queue during throttle window
        this.videoStatusCache = new Map(); // videoId -> { reason, item, checkedAt } to avoid redundant API calls
        this.videoStatusQuestions = new Map(); // videoId -> [{ question, askedAt }]: the questions to YouTube on their way, oldest first, shared by the refused tracks of the video
        this.videoStatusChecksInFlight = new Set(); // videoId:trackId:turn mid-API-check; dedupes the PLAYBACK_ERRORs of one play of a track
        // Counts the changes of the current track: a track a programme block
        // interrupted comes back with its id, but in a turn of its own.
        this.currentTrackTurn = 0;
        // Set by destroy(): an answer that comes back later acts no more.
        this.destroyed = false;
        this.isRehydrating = false;        // Guards the on-join metadata re-fetch from concurrent duplicate runs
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
        this.programmeCheckCalls = [];
        // Whether the last read of the programme failed, and when the room
        // last tried (loadProgramme). Whether the database does not hold the
        // programme as the room runs it, and when the room last wrote
        // (persistProgramme).
        this.programmeUnread = false;
        this.programmeReadAt = 0;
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
            bannedVideos: [], // List of banned videos { videoId, title, artist, ... }
            // Whether the owner may plan a programme here, and the programme as
            // viewers see it (projectProgramme), or null.
            programmeAvailable: this.programmeAvailable(),
            programme: null,
        };

        // Start the Room Timer
        this.interval = setInterval(() => this.tick(), 1000);

        this.stateSaveCounter = 0;
        this.stateSaveInterval = setInterval(() => {
            if (this.state.currentTrack || this.state.queue.length > 0) {
                dbAsync.saveRoomStateAndActivity(this.id, this.state);
            }
        }, 30000);

        // Periodic cleanup of in-memory caches (every 10 minutes)
        this.cacheCleanupInterval = setInterval(() => {
            const now = Date.now();
            // Evict expired ipBlockedVideos entries (30 min cooldown)
            for (const [id, entry] of this.ipBlockedVideos) {
                if (now - entry.lastFailedAt > 1800000) this.ipBlockedVideos.delete(id);
            }
            // Evict expired videoStatusCache entries (VIDEO_STATUS_TTL_MS)
            for (const [id, entry] of this.videoStatusCache) {
                if (now - entry.checkedAt > VIDEO_STATUS_TTL_MS) this.videoStatusCache.delete(id);
            }
            // Cap knownVideos to prevent unbounded growth
            if (this.knownVideos.size > 5000) {
                const excess = this.knownVideos.size - 5000;
                const iter = this.knownVideos.values();
                for (let i = 0; i < excess; i++) {
                    this.knownVideos.delete(iter.next().value);
                }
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

        // Restore saved playback state (crash recovery / dormant resume)
        try {
            const saved = db.loadRoomState(this.id);
            if (saved) {
                if (saved.queue && saved.queue.length > 0) this.state.queue = saved.queue;
                if (saved.currentTrack) this.state.currentTrack = saved.currentTrack;
                if (saved.progress) this.state.progress = saved.progress;
                if (saved.isPlaying) this.state.isPlaying = saved.isPlaying;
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

        this.loadProgramme();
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

        try {
            const payload = JSON.stringify({ type: "state", payload: projectState(this.state, viewerIdOf(ws), this.metadata.owner_id) });
            if (ws.readyState === 1) {
                ws.send(payload);
            }
        } catch (e) {
            logger.error(`ERROR sending state to client ${ws.id}:`, e);
        }

        // TV station: refill queue with API-validated content when a viewer joins an idle station
        if (this.state.autoRefill && !this.state.isRefilling
            && this.state.queue.length === 0 && this.state.history.length > 0) {
            this.populateQueueFromHistory();
        }

        // Heal the now-playing track + queue items whose cached title/artist were
        // cleared by the 28-day TOS cleanup, so this viewer sees real metadata
        // instead of loading skeletons. No-op (no API call) when nothing is missing.
        this.rehydrateVisibleMetadata().catch(err =>
            logger.error(`[Rehydrate] Room ${this.id} failed:`, err));
    }

    // Re-fetch metadata for the currently-playing track and any queued tracks
    // whose cached title was nulled by the 28-day cleanup. Keyed on "title is
    // missing", not age, so it reliably fills gaps and skips work otherwise.
    // Cheap: one batched YouTube call per 50 ids, and only the first viewer
    // after a dormant gap pays for it — once healed, later joins find nothing
    // missing and return immediately.
    async rehydrateVisibleMetadata() {
        if (this.isRehydrating) return;

        const ids = [];
        const seen = new Set();
        const collect = (track) => {
            // A programme entry gets its title from the programme's check, and
            // its duration is its end point, not the video's length.
            if (track && track.programmeId) return;
            if (track && track.videoId && !track.title && !seen.has(track.videoId)) {
                seen.add(track.videoId);
                ids.push(track.videoId);
            }
        };
        collect(this.state.currentTrack);
        for (const track of this.state.queue) collect(track);
        if (ids.length === 0) return;

        this.isRehydrating = true;
        try {
            // checkVideoAvailability returns Map<id, {title,artist,thumbnail,duration}|null>
            // and re-caches each hit via db.upsertVideo (refreshing fetched_at), so the
            // DB heals too. A null value means "couldn't verify" (no API key / quota /
            // error) — leave the track as a skeleton rather than guess.
            logger.info(`[Rehydrate] Room ${this.id}: ${ids.length} visible track(s) missing metadata — fetching from YouTube.`);
            const fresh = await this.checkVideoAvailability(ids);
            if (this.destroyed) return;
            const resolved = ids.filter(id => fresh.get(id)).length;

            const apply = (track) => {
                if (!track || !track.videoId || track.title) return track;
                const meta = fresh.get(track.videoId);
                return meta ? { ...track, ...meta } : track;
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
                !!track && !!track.videoId && !track.title && !fresh.has(track.videoId);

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

            if (resolved < ids.length) {
                logger.warn(`[Rehydrate] Room ${this.id}: filled ${resolved}/${ids.length} — ${ids.length - resolved} unresolved (YOUTUBE_API_KEY missing/quota, or videos unavailable).`);
            } else {
                logger.info(`[Rehydrate] Room ${this.id}: filled ${resolved}/${ids.length} stale track(s).`);
            }
        } finally {
            this.isRehydrating = false;
        }
    }

    removeClient(ws) {
        this.clients.delete(ws);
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
        this.broadcast({ type: "progress", payload: Math.round(at * 10) / 10 });
    }

    // Send one socket the state as that viewer may see it. Used when ws.user
    // changes mid-session (login / resume) — the copy the client already holds
    // was projected for whoever it was at the time.
    sendStateTo(ws) {
        if (!ws || ws.readyState !== 1) return;
        try {
            ws.send(JSON.stringify({ type: "state", payload: projectState(this.state, viewerIdOf(ws), this.metadata.owner_id) }));
        } catch (e) {
            logger.error(`ERROR sending state to client ${ws.id}:`, e);
        }
    }

    // Serialize once per distinct viewer identity, not once per socket: every
    // guest shares one projection, and so do a user's several tabs.
    broadcastProjected(type, payload) {
        if (this.destroyed) return; // see destroy()
        const byViewer = new Map();
        for (const client of this.clients) {
            if (client.readyState !== 1) continue;
            const viewerId = viewerIdOf(client);
            let message = byViewer.get(viewerId);
            if (message === undefined) {
                message = JSON.stringify({ type, payload: projectState(payload, viewerId, this.metadata.owner_id) });
                byViewer.set(viewerId, message);
            }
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
            this.currentTrackTurn += 1;
        }
        this.state = { ...this.state, ...newState };
        if (trackChanged) this.persistLobbyPreview();
        this.broadcastDelta(newState);
    }

    broadcastDelta(delta) {
        this.queueBroadcast(Object.keys(delta));
    }

    // Broadcasts a state change: the keys that changed, or null for the whole
    // state. At once after a quiet window, else merged into the broadcast at
    // the window's end (BROADCAST_WINDOW_MS).
    queueBroadcast(keys) {
        if (this.destroyed || this.deleted || this.clients.size === 0) {
            this.cancelBroadcast();
            return;
        }
        if (!this.pendingBroadcast) this.pendingBroadcast = { whole: false, keys: new Set() };
        if (keys === null) this.pendingBroadcast.whole = true;
        else for (const key of keys) this.pendingBroadcast.keys.add(key);
        if (this.broadcastTimer) return;
        // At most one window: a clock that steps back must not hold it longer.
        const wait = Math.min(BROADCAST_WINDOW_MS, this.lastBroadcastAt + BROADCAST_WINDOW_MS - Date.now());
        if (wait <= 0) this.flushBroadcast();
        else this.broadcastTimer = setTimeout(() => this.flushBroadcast(), wait);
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
        this.broadcastProjected(...this.pendingState(pending));
    }

    // Sends one device what is pending ahead of the others, before the answer
    // to a change it made to the programme: its editor compares the room's
    // programme with its own as soon as the answer comes (useProgrammeDraft).
    // The broadcast at the window's end brings it the same once more. It does
    // not go out early for this: every answer would then cost a send to each
    // socket of the room.
    sendPendingTo(ws) {
        if (!this.pendingBroadcast || this.destroyed || this.deleted || ws.readyState !== 1) return;
        const [type, payload] = this.pendingState(this.pendingBroadcast);
        ws.send(JSON.stringify({ type, payload: projectState(payload, viewerIdOf(ws), this.metadata.owner_id) }));
    }

    // The message for what is pending, with the values the state holds now.
    pendingState({ whole, keys }) {
        if (whole) return ["state", this.state];
        const delta = {};
        for (const key of keys) delta[key] = this.state[key];
        return ["state_delta", delta];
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
        const newKey = track ? `${track.thumbnail}\0${track.title}\0${track.artist}` : '';
        if (newKey === this._lastLobbyPreviewKey) return;
        this._lastLobbyPreviewKey = newKey;
        try {
            db.updateLobbyPreview(this.id, track ? {
                thumbnail: track.thumbnail,
                title: track.title,
                artist: track.artist,
            } : null);
        } catch (e) {
            logger.error(`[Room ${this.id}] Failed to persist lobby preview:`, e);
        }
    }

    tick() {
        // A room that could not read or write its programme tries again now
        // and then: a block planned for now must still play, and a wake must
        // find the block as the room ran it.
        if (this.programmeUnread && Date.now() - this.programmeReadAt >= PROGRAMME_DB_RETRY_MS) this.loadProgramme();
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

            if (newProgress >= duration) {
                // Auto-Advance
                const newQueue = [...this.state.queue];

                // Move current track to history if it exists
                let newHistory = [...this.state.history];
                if (this.state.currentTrack) {
                    const trackToSave = { ...this.state.currentTrack, playedAt: Date.now() };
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
                        this.broadcast({ type: "progress", payload: told });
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
            const validVideos = (this.hasViewers() || this.metadata.provider === 'apple')
                ? await this.checkVideoAvailability(videoIdsToCheck)
                : new Map(videoIdsToCheck.map(id => [id, null]));
            if (this.destroyed) return;

            const finalTracks = [];
            const invalidVideoIds = new Set();

            for (const track of candidates) {
                if (validVideos.has(track.videoId)) {
                    const fresh = validVideos.get(track.videoId);
                    const copy = {
                        ...track,
                        ...(fresh || {}),
                        id: crypto.randomUUID(),
                        score: 0,
                        voters: {},
                        suggestedBy: AUTO_DJ,
                        suggestedByUsername: 'Channel Mix'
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
            if (!track) continue;
            const meta = { title: track.title, artist: track.artist, thumbnail: track.thumbnail, duration: track.duration };
            result.set(key, track.videoId === key ? meta : { ...meta, videoId: track.videoId });
            try {
                db.upsertVideo({ id: track.videoId, ...meta, category_id: null, language: null });
            } catch (e) { /* ignore cache refresh errors */ }
        }
        return result;
    }

    async checkVideoAvailability(videoIds) {
        if (this.metadata.provider === 'apple') return this.checkAppleAvailability(videoIds);
        const unchecked = () => new Map(videoIds.map(id => [id, null]));
        if (!this.apiKey || videoIds.length === 0) return unchecked();

        const validVideos = new Map();

        const chunkSize = 50;
        for (let i = 0; i < videoIds.length; i += chunkSize) {
            // A room destroyed meanwhile asks no more and caches nothing.
            if (this.destroyed) return unchecked();
            const chunk = videoIds.slice(i, i + chunkSize);
            youtubeQuota.noteLookup();
            try {
                const apiUrl = `https://www.googleapis.com/youtube/v3/videos?id=${chunk.join(',')}&part=status,snippet,contentDetails&key=${this.apiKey}`;
                const response = await fetch(apiUrl, { signal: AbortSignal.timeout(YOUTUBE_TIMEOUT_MS) });

                if (!response.ok) {
                    const errorBody = await response.text().catch(() => '');
                    logger.error(`[AutoRefill] API returned HTTP ${response.status}: ${errorBody.slice(0, 200)}`);
                    for (const id of chunk) validVideos.set(id, null);
                    continue;
                }

                const data = await response.json();
                if (this.destroyed) return unchecked();

                if (data.items) {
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
        // A deletion that failed half-way leaves the destroyed room in the
        // map, and index.js still passes it room messages: it handles none.
        if (this.destroyed) return;
        const sendAck = (extra = null) => {
            // An ACK from a destroyed room would report a suggestion as taken.
            if (message.msgId && ws.readyState === 1 && !this.destroyed) {
                ws.send(JSON.stringify({ type: "ACK", msgId: message.msgId, ...extra }));
            }
        };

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
                if (isOwner(this, ws)) {
                    if (r.data === true) {
                        this.networkThrottleUntil = 0;
                        this.consecutiveIPErrors = 0;
                    }
                    this.updateState({ isPlaying: r.data });
                }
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
                // A programme entry ends at its end point, not at the video's end.
                if (this.isProgrammePlaying()) break;
                if (isOwner(this, ws) && this.state.currentTrack
                    && (this.metadata.provider !== 'apple' || this.isApplePlayerSocket(ws))) {
                    const { duration, trackId } = typeof r.data === 'number' ? { duration: r.data } : r.data;
                    // A late report for an entry that is no longer current.
                    if (trackId && trackId !== this.state.currentTrack.id) break;
                    this.consecutiveIPErrors = 0;
                    this.networkThrottleUntil = 0;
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
            case "PROGRAMME_SAVE": {
                const r = schemas.ProgrammeSavePayload.safeParse(message.payload);
                if (!r.success) {
                    ws.send(JSON.stringify({ type: "error", code: "PROGRAMME_INVALID", message: "Invalid programme." }));
                    // Answered, like every other refusal: the editor sends a
                    // save again only while it has no ACK.
                    sendAck();
                    break;
                }
                // Unanswered while the room cannot read its programme
                // (programmeRead) or the database does not hold it as the
                // room runs it (persistProgramme): the tab sends the save
                // again.
                if (isOwner(this, ws)) {
                    if (!this.programmeRead()) break;
                    const settled = this.handleProgrammeSave(ws, r.data);
                    if (!settled) break;
                    this.sendPendingTo(ws);
                    sendAck(settled === 'replaced' ? { replaced: true } : null);
                    break;
                }
                sendAck();
                break;
            }
            case "PROGRAMME_STOP":
            case "PROGRAMME_DELETE": {
                const r = schemas.ProgrammeTargetPayload.safeParse(message.payload);
                if (!r.success) {
                    ws.send(JSON.stringify({ type: "error", code: "PROGRAMME_INVALID", message: "Invalid programme." }));
                } else if (isOwner(this, ws)) {
                    // Unanswered, as a save above.
                    if (!this.programmeRead()) break;
                    if (this.isProgrammeTarget(r.data)) {
                        if (message.type === "PROGRAMME_STOP") this.handleProgrammeStop();
                        else this.handleProgrammeDelete();
                    }
                    if (this.programmeUnsaved) break;
                    this.sendPendingTo(ws);
                }
                sendAck();
                break;
            }
        }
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
    // place. During a block the head keeps it only if the block interrupted
    // it (then it has a start time); a title added during the block is
    // ranked with the others.
    sortQueue(queue) {
        if (this.isProgrammePlaying() && queue.length > 0 && queue[0].startedAt == null) {
            return [...queue].sort(compareUpcoming);
        }
        return sortUpcoming(queue);
    }

    // Until when a running block keeps guests from adding titles to the
    // queue (ms), or null when they may add now (programme.queueOpensAt).
    queueClosedUntil(now = Date.now()) {
        if (!this.programme) return null;
        const at = programmes.programmeAt(this.programme, this.programmeChecks, this.programmeShownAt(now));
        const opensAt = programmes.queueOpensAt(at, this.programme.startsAt);
        return opensAt != null && now < opensAt ? opensAt : null;
    }

    // Reads the room's programme. After a failed read the room runs without
    // its block, so it reads again: in tick() every PROGRAMME_DB_RETRY_MS, and
    // before it takes a change of the programme (programmeRead).
    loadProgramme() {
        if (!this.programmeAvailable()) return;
        let row;
        this.programmeReadAt = Date.now();
        try {
            row = db.getRoomProgramme(this.id);
        } catch (err) {
            this.programmeUnread = true;
            logger.error({ err }, `[Room ${this.id}] Loading the programme failed`);
            return;
        }
        this.programmeUnread = false;
        const programme = programmes.programmeFromRow(row);
        if (!programme) return;
        this.programme = programme;
        // Past the 28 days the block is long over, and its lengths and the
        // host's country are cleared: nothing to ask YouTube about.
        if (Date.now() - programme.startsAt >= PROGRAMME_KEEP_MS) {
            this.programmeChecked = true;
            this.publishProgramme();
            return;
        }
        this.publishProgramme();
        this.refreshProgrammeChecks().catch(err =>
            logger.error({ err }, `[Room ${this.id}] Programme check failed`));
    }

    // Whether the room knows its programme, after one more read if the last
    // failed. A change it takes before would act on a room without its
    // block: a stop or delete would do nothing and the block would come back
    // with the next read, and a save it knew would no more bring it back.
    programmeRead() {
        if (this.programmeUnread && Date.now() - this.programmeReadAt >= PROGRAMME_READ_GAP_MS) this.loadProgramme();
        return !this.programmeUnread;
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
    // missing; one that renews answers does not delay it. Once the lengths
    // are fixed (tickProgramme), it waits no more.
    programmeWaits(now = Date.now()) {
        const programme = this.programme;
        return !!programme && !programme.lengths && (!this.programmeChecked
            || (this.programmeChecking && (now < programme.startsAt || this.programmeUnanswered())));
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
            checking: !this.programmeChecked || this.programmeChecking,
            unsaved: this.programmeUnsaved,
        });
    }

    publishProgramme() {
        this.updateState({ programme: this.projectedProgramme() });
    }

    // Asks YouTube about the programme's videos: one videos.list call per 50,
    // one quota unit each. Only videos without a recent answer, or all of them
    // shortly before the start (`fresh`). Titles also go to the videos cache,
    // which the 28-day cleanup covers. `follows`: a check for an earlier state
    // of the list has just ended (below).
    async refreshProgrammeChecks({ fresh = false, follows = false } = {}) {
        const programme = this.programme;
        if (!programme || this.programmeChecking) return;
        const now = Date.now();
        const maxAge = fresh ? PROGRAMME_PRECHECK_FRESH_MS : PROGRAMME_CHECK_REUSE_MS;
        const videos = [...new Set(programme.items.map(item => item.videoId))];
        // That check asked for every video without an answer. From the start on
        // the same is not asked again at once: a save while the block waits
        // there must not hold it for one more check.
        const settled = follows && now >= programme.startsAt;
        // A video the save added holds the block anyway: the others without
        // an answer go along.
        const asking = !settled || videos.some(id => !this.programmeChecks.has(id));
        const ids = videos.filter(id => {
            const known = this.programmeChecks.get(id);
            return unanswered(known) ? asking : !settled && now - known.checkedAt > maxAge;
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
                currentTrack: { ...current, title: check.title, artist: check.artist, thumbnail: check.thumbnail },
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
        for (const [id, check] of answers) {
            if (!wanted.has(id)) continue;
            if (unanswered(check) && !unanswered(this.programmeChecks.get(id))) continue;
            this.programmeChecks.set(id, { ...check, checkedAt });
        }
    }

    async fetchProgrammeChecks(ids, region) {
        const answers = new Map();
        const chunks = [];
        for (let i = 0; i < ids.length; i += 50) chunks.push(ids.slice(i, i + 50));
        if (!this.apiKey || !this.mayCallProgrammeCheck(chunks.length)) {
            for (const id of ids) answers.set(id, this.cachedProgrammeCheck(id));
            return answers;
        }
        for (const chunk of chunks) {
            // A room destroyed meanwhile asks YouTube no more and keeps
            // nothing; refreshProgrammeChecks drops its answers.
            if (this.destroyed) break;
            try {
                const url = `https://www.googleapis.com/youtube/v3/videos?id=${chunk.join(',')}&part=snippet,status,contentDetails&key=${this.apiKey}`;
                youtubeQuota.noteLookup();
                const response = await fetch(url, {
                    headers: { 'Referer': process.env.URL || 'https://cuevote.com' },
                    signal: AbortSignal.timeout(PROGRAMME_CHECK_TIMEOUT_MS),
                });
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                const data = await response.json();
                if (this.destroyed) break;
                const found = new Map((data.items || []).map(item => [item.id, item]));
                for (const id of chunk) {
                    const item = found.get(id);
                    answers.set(id, item ? programmes.readCheck(item, region) : programmes.missingCheck());
                    // Only a video that can play goes to the videos cache: a hit
                    // there skips the checks a suggestion would otherwise get.
                    const playable = answers.get(id).status === programmes.PLAYABLE && answers.get(id).duration > 0;
                    if (item && item.snippet && playable) {
                        try {
                            db.upsertVideo({
                                id,
                                title: item.snippet.title,
                                artist: item.snippet.channelTitle,
                                thumbnail: answers.get(id).thumbnail,
                                duration: answers.get(id).duration || null,
                                category_id: item.snippet.categoryId || null,
                                language: item.snippet.defaultAudioLanguage || item.snippet.defaultLanguage || null,
                            });
                        } catch (e) { /* metadata cache only */ }
                    }
                }
            } catch (err) {
                logger.error(`[Room ${this.id}] Programme check: videos.list failed: ${err && err.message}`);
                for (const id of chunk) answers.set(id, this.cachedProgrammeCheck(id));
            }
        }
        return answers;
    }

    // Without an answer from YouTube (no key, quota, the limit below): the
    // videos cache, if it knows the length. Such an entry plays unchecked; the
    // player's error skips it if YouTube refuses it after all.
    cachedProgrammeCheck(id) {
        let video = null;
        try {
            video = db.getVideo(id);
        } catch (e) { /* no cache */ }
        const fresh = video && Math.floor(Date.now() / 1000) - video.fetched_at <= 28 * 24 * 60 * 60;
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
        };
    }

    // A host who keeps saving new links must not use up the quota.
    mayCallProgrammeCheck(calls) {
        const now = Date.now();
        this.programmeCheckCalls = this.programmeCheckCalls.filter(at => now - at < PROGRAMME_CHECK_WINDOW_MS);
        if (this.programmeCheckCalls.length + calls > PROGRAMME_CHECK_CALLS) return false;
        for (let i = 0; i < calls; i++) this.programmeCheckCalls.push(now);
        return true;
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
        // Until YouTube has answered, nothing says how long the entries run.
        if (this.programmeWaits(now)) return playingEntry;

        // From the start on the lengths are fixed (schedule()), also when no
        // entry has one: a block that could not be checked by then stays
        // over, and a check after a restart does not start it halfway through.
        // Not past the 28 days, after which the cleanup clears them.
        if (!programme.lengths && programme.endedAt == null && now >= programme.startsAt
            && now - programme.startsAt < PROGRAMME_KEEP_MS) {
            programme.lengths = programmes.programmeAt(programme, this.programmeChecks, now).lengths;
            this.persistProgramme();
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
        // and playing again joins the block where it is by then.
        if (playingEntry && !this.state.isPlaying) return true;

        if (!current || current.id !== wanted.id) {
            // A block starts the room as the owner's Play does: with a clean
            // count and without a throttle from before it, so an entry the
            // player refuses gets its answer from YouTube. An entry that ran
            // to its planned end played: a failure after it is a first one
            // again (handlePlaybackError). An entry that was cut ends before
            // its planned end (cutProgrammeEntry).
            if (!playingEntry) this.networkThrottleUntil = 0;
            if (!playingEntry || now - current.startedAt >= current.duration * 1000) this.consecutiveIPErrors = 0;
            this._lastProgressBroadcast = now;
            this.updateState({
                currentTrack: wanted,
                isPlaying: true,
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
                this.broadcast({ type: "progress", payload: position });
            }
        }
        return true;
    }

    // The block is over, stopped or deleted: the queue plays again, from the
    // track the block interrupted, which stayed at its head.
    endProgrammePlayback() {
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

    // Takes the owner's save. Whether it is settled: refused, or held by the
    // database with the rest of the programme (persistProgramme), or
    // 'replaced' for one the room took before and runs no more. Else it
    // stays unanswered, and the tab sends it again (handleMessage).
    handleProgrammeSave(ws, { id, title, startsAt, items }) {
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
        const now = Date.now();
        if (this.programme && programmes.programmeAt(this.programme, this.programmeChecks, this.programmeShownAt(now)).phase === 'running') {
            fail("PROGRAMME_RUNNING", "Stop the programme before you change it.");
            return true;
        }
        const problem = programmes.planProblem({ startsAt, items }, now);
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
        this.programme = {
            // The id the save carries: a stop or a delete can name it.
            id: id || crypto.randomUUID(),
            title: title.trim(),
            startsAt,
            items: items.map(({ videoId, start, end }) => ({ videoId, start, end: end != null ? end : null })),
            lengths: null,
            endedAt: null,
            region,
        };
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
        // Who suggests, and for an account since when it exists. After each
        // answer from YouTube or Apple, the suggestion goes on only while the
        // socket still speaks for them.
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
                        },
                        signal: AbortSignal.timeout(YOUTUBE_TIMEOUT_MS),
                    });
                    const searchData = await searchRes.json();
                    if (this.destroyed) return;
                    if (!speaksFor(ws, who)) return endSuggestion(ws);
                    if (isQuotaExceeded(searchData)) {
                        youtubeQuota.searchesRanOut();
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

        // Destroyed during a search that failed: nobody to answer.
        if (this.destroyed) return;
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

        // Check Video DB Cache
        let cachedVideo = db.getVideo(videoId);
        if (cachedVideo) {
            const nowSeconds = Math.floor(Date.now() / 1000);
            // 28 Days = 2419200 seconds
            if (nowSeconds - cachedVideo.fetched_at > 2419200) {
                logger.info(`[Video Cache] Stale for ${videoId}. Refetching.`);
                cachedVideo = null;
            }
        }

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
                suggestedByUsername: ws.user.name,
                suggestedByIsGuest: !!ws.user.isGuest,
                suggestedByGuestTag: ws.user.guestTag,
                language: cachedVideo.language // Restore language from cache
            };

        } else if (this.apiKey) {
            youtubeQuota.noteLookup();
            try {
                const apiUrl = `https://www.googleapis.com/youtube/v3/videos?id=${videoId}&part=contentDetails,snippet,status&key=${this.apiKey}`;
                const response = await fetch(apiUrl, {
                    headers: {
                        'Referer': process.env.URL || 'https://cuevote.com'
                    },
                    signal: AbortSignal.timeout(YOUTUBE_TIMEOUT_MS),
                });
                const data = await response.json();
                if (this.destroyed) return;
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
                        suggestedByUsername: ws.user.name,
                        suggestedByIsGuest: !!ws.user.isGuest,
                        suggestedByGuestTag: ws.user.guestTag,
                        language: videoData.snippet.defaultAudioLanguage || videoData.snippet.defaultLanguage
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

        // Destroyed during a lookup that failed: nobody to answer.
        if (this.destroyed) return;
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
            suggestedByUsername: ws.user.name,
            suggestedByIsGuest: !!ws.user.isGuest,
            suggestedByGuestTag: ws.user.guestTag,
        };
    }

    // What every suggestion goes through once it is resolved, whatever the
    // provider: the duplicate check, smart replacement, manual review, the queue.
    queueSuggestion(ws, track, { canBypass, isUserOwner, trackToReplaceId }) {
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

        // Apply Smart Replacement if needed. Never index 0, the track playing now.
        if (trackToReplaceId) {
            const replaceIndex = this.state.queue.findIndex((t, i) => i > 0 && t.id === trackToReplaceId);
            if (replaceIndex > 0) {
                this.state.queue.splice(replaceIndex, 1);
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
                const newPending = [...(this.state.pendingSuggestions || []), track];
                this.updateState({ pendingSuggestions: newPending });
                ws.send(JSON.stringify({ type: "info", message: "Submitted" }));
                return;
            }
        }

        // Priority Check
        if (this.state.ownerQueueBypass && isUserOwner) {
            track.isOwnerPriority = true;
        }

        const newQueue = [...this.state.queue, track];
        const newState = { queue: newQueue };
        // During a block the first suggestion waits at the head until it ends.
        if (newQueue.length === 1 && !this.isProgrammePlaying()) {
            newState.currentTrack = { ...newQueue[0], startedAt: Date.now() };
            newQueue[0] = newState.currentTrack;
            newState.isPlaying = true;
            newState.progress = 0;
        } else {
            // Re-order: the track just added may be a priority pick.
            newState.queue = this.sortQueue(newQueue);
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

            this.updateState({ queue: this.sortQueue(queue) });
        }
    }

    // saveToHistory: false for a track that never played (an Apple item the
    // host's storefront does not offer): history feeds the library and Auto-DJ.
    handleNextTrack({ saveToHistory = true } = {}) {
        // A block skips within itself: the next entry starts now.
        if (this.isProgrammePlaying()) {
            this.cutProgrammeEntry();
            return;
        }
        const newQueue = [...this.state.queue];

        // Move current track to history
        let newHistory = [...this.state.history];
        if (this.state.currentTrack && saveToHistory) {
            const trackToSave = { ...this.state.currentTrack, playedAt: Date.now() };
            newHistory.push(trackToSave);

            dbAsync.addToRoomHistory(this.id, trackToSave);
        }

        // Cap memory history
        if (newHistory.length > 200) {
            newHistory = newHistory.slice(-200);
        }

        newQueue.shift();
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
    // next track would fail the same way, so the room pauses and tells the host,
    // and skips only when this one item cannot be played.
    handleApplePlaybackError({ videoId, errorCode, trackId }) {
        const current = this.state.currentTrack;
        if (!current || current.videoId !== videoId) return;
        // A late error for an earlier entry of the same song.
        if (trackId && current.id !== trackId) return;
        const code = typeof errorCode === 'string' && errorCode ? errorCode : 'UNKNOWN_ERROR';
        // Item errors one after another point at the host (a browser without
        // video support, a VPN) rather than at the songs: stop before the
        // whole queue is thrown away.
        const now = Date.now();
        this.appleItemErrors = (this.appleItemErrors || []).filter(at => now - at < APPLE_ITEM_ERROR_WINDOW_MS);
        if (APPLE_ITEM_ERRORS.has(code) && this.appleItemErrors.length < APPLE_ITEM_ERROR_LIMIT - 1) {
            this.appleItemErrors.push(now);
            logger.info(`[PlaybackError] Apple item ${videoId} cannot be played (${code}). Skipping.`);
            this.broadcast({ type: "VIDEO_STATUS", payload: { videoId, status: 'unavailable', title: current.title || null } });
            // It never played here: keep it out of history and the library, or
            // the Auto-DJ queues it straight back (13.11.2026).
            const history = this.state.history.filter(t => t.videoId !== videoId);
            if (history.length !== this.state.history.length) this.updateState({ history });
            this.forgetInHistoryDb([videoId]);
            this.handleNextTrack({ saveToHistory: false });
            return;
        }
        this.appleItemErrors = [];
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

    // Asks YouTube about a video a player refused, and keeps the answer for a
    // while (handlePlaybackError). One new question per video at a time: a
    // refused track of the video asks anew only past one asked longer ago
    // than PLAYBACK_CHECK_TIMEOUT_MS, as that one most likely hangs. Every
    // refused track goes by the first real answer of all questions out about
    // the video (firstRealAnswer). It never fails: no answer is
    // 'check_failed'.
    askVideoStatus(videoId) {
        const askedAt = Date.now();
        const question = (async () => {
            let reason = 'unavailable';
            let item = null;
            try {
                const apiUrl = `https://www.googleapis.com/youtube/v3/videos?id=${videoId}&part=status,contentDetails&key=${this.apiKey}`;
                youtubeQuota.noteLookup();
                const response = await fetch(apiUrl, { signal: AbortSignal.timeout(YOUTUBE_TIMEOUT_MS) });
                const data = await response.json();

                if (!response.ok || data.error) {
                    logger.error("[PlaybackError] YouTube API returned error:", data.error?.message || `HTTP ${response.status}`);
                    reason = 'check_failed';
                } else if (data.items && data.items.length > 0) {
                    item = data.items[0];
                    const status = item.status;
                    if (status) {
                        if (status.privacyStatus === 'private') {
                            reason = 'private';
                        } else if (status.uploadStatus === 'rejected') {
                            reason = 'rejected';
                        } else if (status.embeddable === false) {
                            reason = 'not_embeddable';
                        } else {
                            // Playable from the server's IP: the owner's network is blocked.
                            reason = 'ip_blocked';
                        }
                    }
                }
                // No items: video deleted or private (not returned by API).
            } catch (e) {
                logger.error("[PlaybackError] API check failed:", e);
                reason = 'check_failed';
            }
            // Questions overlap only when a refused track asked past one that
            // hangs. The older one, back later, leaves a newer answer in place;
            // its failure also leaves a real answer in place while that is
            // fresh.
            const kept = this.videoStatusCache.get(videoId);
            const answered = reason !== 'check_failed';
            const keptAnswered = !!kept && kept.reason !== 'check_failed';
            const keptNewer = !!kept && kept.checkedAt > askedAt;
            const keep = answered
                ? keptAnswered && keptNewer
                : keptNewer || (keptAnswered && Date.now() - kept.checkedAt < VIDEO_STATUS_TTL_MS);
            if (!keep) this.videoStatusCache.set(videoId, { reason, item, checkedAt: askedAt });
            return { reason, item };
        })();
        const open = { question, askedAt };
        this.videoStatusQuestions.set(videoId, [...(this.videoStatusQuestions.get(videoId) || []), open]);
        // Also when the question breaks: the next refusal then asks anew, and
        // no rejection goes unhandled, which ends the server in production.
        const forget = () => {
            const left = (this.videoStatusQuestions.get(videoId) || []).filter(other => other !== open);
            if (left.length > 0) this.videoStatusQuestions.set(videoId, left);
            else this.videoStatusQuestions.delete(videoId);
        };
        question.then(forget, forget);
        return question;
    }

    // A fresh real answer about a video that the cache holds, or null.
    knownVideoStatus(videoId) {
        const known = this.videoStatusCache.get(videoId);
        return known && known.reason !== 'check_failed' && Date.now() - known.checkedAt < VIDEO_STATUS_TTL_MS
            ? { reason: known.reason, item: known.item || null }
            : null;
    }

    // YouTube's first real answer among questions about one video. When one
    // fails or breaks, a fresh real answer the cache holds counts instead
    // (another question brought it); else the wait goes on for the others.
    // Once all failed, the failure counts; once all broke, the wait breaks.
    firstRealAnswer(videoId, questions) {
        return new Promise((resolve, reject) => {
            let left = questions.length;
            let failure = null;
            let broken = null;
            const failed = () => {
                const known = this.knownVideoStatus(videoId);
                if (known) resolve(known);
                else if (--left === 0) {
                    if (failure) resolve(failure);
                    else reject(broken);
                }
            };
            for (const question of questions) {
                question.then(result => {
                    if (result.reason !== 'check_failed') resolve(result);
                    else {
                        failure = result;
                        failed();
                    }
                }, err => {
                    broken = err;
                    failed();
                });
            }
        });
    }

    async handlePlaybackError(ws, { videoId, errorCode, trackId }) {
        if (this.metadata.provider === 'apple') {
            this.handleApplePlaybackError({ videoId, errorCode, trackId });
            return;
        }
        if (!videoId || !this.state.currentTrack || this.state.currentTrack.videoId !== videoId) return;
        // A late report for a track that is no longer current: a block may
        // play the same video right after it.
        if (trackId && trackId !== this.state.currentTrack.id) return;
        // The track that failed, and its turn: a track a block interrupted
        // comes back after it with the same id.
        const failedId = this.state.currentTrack.id;
        const failedTurn = this.currentTrackTurn;
        // Whether it is a block entry: the block may move on while YouTube is
        // asked below.
        const failedEntry = !!this.state.currentTrack.programmeId;

        const now = Date.now();
        const THROTTLE_WINDOW_MS = 6 * 60 * 60 * 1000; // 6 hours — IP blocks typically last hours, not minutes

        let isGenuinelyUnavailable = true;
        let reason = 'unavailable';
        // YouTube's item for the video, when it sent one.
        let answer = null;

        // If the network is already in throttle mode, skip the API call entirely and pause.
        if (now < this.networkThrottleUntil) {
            logger.info(`[PlaybackError] Network throttle active. Pausing playback instead of skipping.`);
            this.updateState({ isPlaying: false });
            this.broadcast({ type: "NETWORK_THROTTLE", payload: { until: this.networkThrottleUntil } });
            return;
        }

        // A second report of this play of the track while it waits for the
        // answer adds nothing: the first one decides.
        const checkKey = `${videoId}:${failedId}:${failedTurn}`;
        if (this.videoStatusChecksInFlight.has(checkKey)) return;

        // Check per-video cache to avoid burning quota for the same video. A
        // fresh real answer counts at once, also while YouTube is asked about
        // the video. A failure counts only for a queue track while nothing is
        // asked, as on main; a block entry never goes by one, as the block
        // start lifted the throttle so that its entries get an answer.
        // Otherwise the track goes by the first real answer of the questions
        // out about the video, and asks anew past one older than
        // PLAYBACK_CHECK_TIMEOUT_MS.
        const cached = this.videoStatusCache.get(videoId);
        const fresh = !!cached && (now - cached.checkedAt) < VIDEO_STATUS_TTL_MS;
        const out = this.videoStatusQuestions.get(videoId) || [];
        const newest = out[out.length - 1];
        const asking = !!newest && now - newest.askedAt < PLAYBACK_CHECK_TIMEOUT_MS;
        if (fresh && (cached.reason !== 'check_failed' || (!failedEntry && out.length === 0))) {
            reason = cached.reason;
            answer = cached.item || null;
            isGenuinelyUnavailable = (reason !== 'ip_blocked' && reason !== 'check_failed' && reason !== 'no_api_key');
            logger.info(`[PlaybackError] Using cached status for ${videoId}: ${reason}`);
        } else if (this.apiKey) {
            this.videoStatusChecksInFlight.add(checkKey);
            let limit = null;
            try {
                // The answer is about the video: every track of it the player
                // refuses (a block may play it twice in a row, a queue three
                // times) goes by the first real answer of all questions out
                // about it. Past one that most likely hangs the track asks
                // anew, and an older one may still bring the answer first.
                const questions = out.map(({ question }) => question);
                if (!asking) questions.push(this.askVideoStatus(videoId));
                const question = questions.length > 1 ? this.firstRealAnswer(videoId, questions) : questions[0];
                // A block entry plays without picture until it has its answer:
                // it waits PLAYBACK_CHECK_TIMEOUT_MS at most, then goes as if
                // YouTube could not be asked. A queue track waits as long as
                // the answer takes.
                const result = failedEntry
                    ? await Promise.race([question, new Promise(resolve => {
                        limit = setTimeout(() => resolve({ reason: 'check_failed', item: null }), PLAYBACK_CHECK_TIMEOUT_MS);
                    })])
                    : await question;
                reason = result.reason;
                answer = result.item;
                // A real answer another question brought meanwhile beats a
                // failure, also the end of an entry's ten seconds.
                const known = reason === 'check_failed' ? this.knownVideoStatus(videoId) : null;
                if (known) {
                    reason = known.reason;
                    answer = known.item;
                }
                isGenuinelyUnavailable = (reason !== 'ip_blocked' && reason !== 'check_failed' && reason !== 'no_api_key');
            } finally {
                clearTimeout(limit);
                this.videoStatusChecksInFlight.delete(checkKey);
            }
        } else {
            isGenuinelyUnavailable = false;
            reason = 'no_api_key';
        }

        // Re-validate after the awaits above: tick() or a manual skip may have
        // advanced the queue during the API check — acting on the stale error
        // now would skip a track that never failed. The id and the turn
        // decide: the next entry of a block can be the same video, and a
        // track a block interrupted plays again after it with the same id.
        // A room destroyed meanwhile acts no more.
        if (this.destroyed || !this.state.currentTrack || this.state.currentTrack.id !== failedId || this.currentTrackTurn !== failedTurn) return;

        // A block entry YouTube lets play in general, but not where the owner
        // is or not without an age check, cannot play for the owner: it is
        // read as the block's own check reads it, and skipped. Clients learn
        // only that it cannot play, as a region block would tell where the
        // owner is. Queue tracks keep the reading above.
        if (failedEntry && reason === 'ip_blocked' && this.programmeEntryBlocked(answer)) {
            isGenuinelyUnavailable = true;
            reason = 'unavailable';
        }

        // A block entry that played unchecked (cachedProgrammeCheck) and that
        // the player refuses while YouTube still cannot be asked ends instead
        // of pausing the room: most likely it went unchecked for the same
        // reason. A stall, an entry YouTube did answer for, and a second
        // failure before the owner plays again or an entry plays to its end
        // (tickProgramme) pause as below; then the network is the likelier
        // cause.
        const programmeCheck = this.isProgrammePlaying() ? this.programmeChecks.get(videoId) : null;
        const skipEntry = !isGenuinelyUnavailable && (reason === 'check_failed' || reason === 'no_api_key')
            && !!(programmeCheck && programmeCheck.unverified) && PLAYER_REFUSALS.has(errorCode)
            && this.consecutiveIPErrors === 0;

        // The title travels along: by the time clients show the notice, the
        // next track may already be current. A skipped entry reads as
        // unavailable, so the owner learns why it ended.
        this.broadcast({ type: "VIDEO_STATUS", payload: { videoId, status: skipEntry ? 'unavailable' : reason, title: this.state.currentTrack.title || null } });

        if (isGenuinelyUnavailable) {
            logger.info(`[PlaybackError] Video ${videoId} genuinely unavailable (${reason}). Skipping with history.`);
            this.consecutiveIPErrors = 0;
            this.handleNextTrack();
        } else if (skipEntry) {
            logger.info(`[PlaybackError] Programme entry ${videoId} played unchecked, the player refused it (${errorCode}), and YouTube could not be asked (${reason}). Skipping it.`);
            this.consecutiveIPErrors += 1;
            this.handleNextTrack();
        } else {
            logger.info(`[PlaybackError] Video ${videoId} likely IP-blocked (${reason}). Consecutive: ${this.consecutiveIPErrors + 1}`);
            this.ipBlockedVideos.set(videoId, {
                failCount: (this.ipBlockedVideos.get(videoId)?.failCount || 0) + 1,
                lastFailedAt: now
            });
            this.consecutiveIPErrors += 1;

            // Any confirmed IP block: stop immediately and warn. IP blocks are all-or-nothing —
            // every subsequent video on the same network will also fail.
            this.networkThrottleUntil = now + THROTTLE_WINDOW_MS;
            logger.warn(`[PlaybackError] IP block confirmed. Entering network throttle mode (6h). Consecutive: ${this.consecutiveIPErrors}`);
            this.updateState({ isPlaying: false });
            this.broadcast({ type: "NETWORK_THROTTLE", payload: { until: this.networkThrottleUntil } });
        }
    }

    handleUpdateSettings({ suggestionsEnabled, musicOnly, maxDuration, allowPrelisten, ownerBypass, maxQueueSize, smartQueue, playlistViewMode, suggestionMode, ownerPopups, duplicateCooldown, ownerQueueBypass, votesEnabled, autoApproveKnown, autoRefill, captionsEnabled, requireLogin }) {
        const updates = {};
        if (typeof suggestionsEnabled === 'boolean') updates.suggestionsEnabled = suggestionsEnabled;
        if (typeof musicOnly === 'boolean') updates.musicOnly = musicOnly;
        if (typeof maxDuration === 'number') updates.maxDuration = maxDuration;
        if (typeof allowPrelisten === 'boolean') updates.allowPrelisten = allowPrelisten;
        if (typeof ownerBypass === 'boolean') updates.ownerBypass = ownerBypass;
        if (typeof smartQueue === 'boolean') updates.smartQueue = smartQueue;
        if (typeof playlistViewMode === 'boolean') updates.playlistViewMode = playlistViewMode;
        if (typeof maxQueueSize === 'number') updates.maxQueueSize = maxQueueSize;
        if (typeof ownerPopups === 'boolean') updates.ownerPopups = ownerPopups;
        if (suggestionMode === 'auto' || suggestionMode === 'manual') updates.suggestionMode = suggestionMode;
        if (typeof duplicateCooldown === 'number') updates.duplicateCooldown = duplicateCooldown;
        if (typeof ownerQueueBypass === 'boolean') updates.ownerQueueBypass = ownerQueueBypass;
        if (typeof votesEnabled === 'boolean') updates.votesEnabled = votesEnabled;
        if (typeof autoApproveKnown === 'boolean') updates.autoApproveKnown = autoApproveKnown;
        if (typeof autoRefill === 'boolean') updates.autoRefill = autoRefill;
        if (typeof captionsEnabled === 'boolean') updates.captionsEnabled = captionsEnabled;
        if (typeof requireLogin === 'boolean') updates.requireLogin = requireLogin;

        if (Object.keys(updates).length > 0) {
            this.updateState(updates);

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
            const track = pending[index];
            const newPending = [...pending];
            newPending.splice(index, 1);

            const newQueue = [...this.state.queue, track];
            this.knownVideos.add(track.videoId);
            const newState = {
                pendingSuggestions: newPending
            };

            if (newQueue.length === 1 && !this.state.isPlaying && !this.isProgrammePlaying()) {
                newState.currentTrack = { ...newQueue[0], startedAt: Date.now() };
                newQueue[0] = newState.currentTrack;
                newState.queue = newQueue;
                newState.isPlaying = true;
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

        // Also remove from knownSongs cache
        if (this.knownVideos.has(videoId)) {
            this.knownVideos.delete(videoId);
        }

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
                // Preserve deleted current track in history for Auto-DJ pool
                let newHistory = [...this.state.history];
                if (this.state.currentTrack) {
                    const trackToSave = { ...this.state.currentTrack, playedAt: Date.now() };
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
                updated = { ...rest, suggestedBy: toId, suggestedByIsGuest: false };
                if (toName) updated.suggestedByUsername = toName;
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
            this.state.queue = this.sortQueue(this.state.queue);
            this.broadcastState();
        }
        return changed;
    }

    scrubDeletedUser(userId) {
        const id = String(userId).trim();
        const scrubTrack = (track) => {
            if (!track) return track;
            const next = { ...track };
            if (next.voters && next.voters[id] !== undefined) {
                const { [id]: _, ...rest } = next.voters;
                next.voters = rest;
            }
            if (next.suggestedBy === id) {
                next.suggestedBy = null;
                next.suggestedByUsername = '[deleted]';
            }
            return next;
        };

        const newQueue = (this.state.queue || []).map(scrubTrack);
        const newHistory = (this.state.history || []).map(scrubTrack);
        const newPending = (this.state.pendingSuggestions || []).map(scrubTrack);
        const newCurrentTrack = this.state.currentTrack ? scrubTrack(this.state.currentTrack) : null;

        this.state = {
            ...this.state,
            queue: newQueue,
            history: newHistory,
            pendingSuggestions: newPending,
            currentTrack: newCurrentTrack
        };
        this.broadcastState();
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
        clearInterval(this.interval);
        clearInterval(this.stateSaveInterval);
        clearInterval(this.cacheCleanupInterval);
        // No state broadcast waits or starts from here on.
        this.cancelBroadcast();
        // A programme change the database has not taken yet gets one more
        // try (tick tries every 30 s): the room that wakes next reads the row.
        if (this.programmeUnsaved) this.persistProgramme({ retry: true });
        try { db.saveRoomState(this.id, this.state); } catch (e) { /* ignore */ }
    }
}

// index.js hands over the Apple Music catalog when MusicKit is configured.
Room.setAppleCatalog = (catalog) => { appleCatalog = catalog || null; };
// index.js hands over the YouTube quota that keeps its count in the database.
Room.setYouTubeQuota = (quota) => { youtubeQuota = quota || createYouTubeQuota(); };

module.exports = Room;
