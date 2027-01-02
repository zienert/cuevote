// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// User-content safety: reports, operator bans, blocks, and the terms people
// accept before they first take part. Storage is in db.js (migration 013),
// retention in cleanup-helpers.js; this module holds the rules and what lives
// in memory.
//
// Who filed a report is never shown to anyone: not to the reported person, not
// to the channel's owner, and not to the operator. A report keeps the reporter
// only as a keyed hash (db.reporterKey).
//
// Clients never see a person's id. They point at a person through a queue entry
// (its trackId), and the server looks up who suggested it. A block list goes
// back to its owner as sealed tokens (sealId), which only this server can read.

const crypto = require('crypto');
const db = require('./db');
const logger = require('./logger');
const guest = require('./guest');
const { BUDGETS, createTokenBuckets } = require('./limits');
const { AUTO_DJ } = require('./queue-order');
const { isObjectionable, forgetNames } = require('./content-filter');
const programmes = require('./programme');

// Raise when the terms change in a way people must accept again.
const TERMS_VERSION = 1;

const REPORT_REASONS = Object.freeze(['illegal', 'hateful', 'sexual', 'violent', 'harassment', 'spam', 'other']);
// "Breaks the law" takes the place of what the same person reported about the
// same target before, while that is open. Any other second reason is a repeat.
const REPLACING_REASON = 'illegal';
const REPORT_KINDS = Object.freeze(['room', 'track', 'person']);
const REPORT_NOTE_MAX = 300;

// Open channel reports that take a channel out of the public lobby. Three
// distinct accounts, each at least a week old when it reported: a new account
// or a guest id costs nothing, so neither counts. The channel comes back after
// 72 hours if the operator has not decided by then, so reports alone cannot
// keep it out. It keeps working for anyone with its link throughout.
// An account does not count for 30 days after the operator dismissed its report
// about the channel, or three of its channel reports in all: the same three
// people could name another reason and hide the channel again at once. What
// they report still reaches the operator.
// Once it is back, reports do not take the channel out again for 30 days,
// counted from when they did: also when it was back sooner, because the operator
// dismissed them or a deleted account took its report along. Until then the
// operator decides. After that only new ones count. Somebody whose report from
// before is still open can report the channel again, and that is a new one.
const LOBBY_HIDE_WEIGHT = 3;
const LOBBY_MAX_DISMISSED = 3;
const LOBBY_REPORTER_MIN_AGE_S = 7 * 24 * 60 * 60;
const LOBBY_HIDE_MAX_S = 72 * 60 * 60;
const LOBBY_HIDE_AGAIN_S = 30 * 24 * 60 * 60;

// What stays open at most (db.insertReport). A guest id costs nothing, so a
// budget per reporter alone does not keep a script from filling the table.
// A report over a cap is refused, never thanked: whoever hears that their
// report is in can rely on it. There is no cap per target, because its refusal
// would tell how many have reported that target.
const REPORT_CAPS = Object.freeze({
    // One person's open reports.
    perReporter: 100,
    // All open reports of guests and accounts younger than a week together:
    // far above what the parties of a day send. One more is refused, with the
    // address to write to, and the operator hears that it is full. This cap
    // never stops an older account, because it counts toward the lobby.
    unverified: 2000,
});

// A block list is a short list of people. The cap keeps a script from filling
// the table through one account, and a guest's list small enough for one
// message (index.js takes 64 KB).
const MAX_BLOCKS = 300;

const REFRESH_MS = 60 * 60 * 1000;
const WEBHOOK_TIMEOUT_MS = 5000;
const NOTICE_GAP_MS = 60 * 1000;
const FULL_NOTICE_GAP_MS = 60 * 60 * 1000;

const ctx = { rooms: new Map(), clients: new Set() };
let refreshTimer = null;
let keepsFresh = false;

function fail(code, message) {
    return { ok: false, code, message };
}

/** Hands over the live rooms and sockets, and loads bans and hidden channels. */
function init({ rooms, clients }) {
    if (rooms) ctx.rooms = rooms;
    if (clients) ctx.clients = clients;
    keepsFresh = true;
    refresh();
}

// ---- Bans and channels out of the lobby (kept in memory, read on every vote)

let banned = null;
// roomId -> { until, reasons }: until when (seconds) it stays out of the
// lobby, and what the reports that took it out name. No reasons when a person
// decided it.
let hidden = null;

// Since when (seconds) the reports about a channel count, by when reports took
// it out the last time (db.roomsHidByReports).
const countsFrom = ({ since, from }, nowSeconds) => (since + LOBBY_HIDE_AGAIN_S <= nowSeconds ? since + LOBBY_HIDE_AGAIN_S : from ?? 0);

/**
 * Channels the reports take out of the lobby, with the time they come back.
 * `lastHidden` says when they did the last time (roomId -> { since, until,
 * from }, in seconds; older reports than `from` did not count). It gets the new
 * ones, and the end of those that are back sooner. The reasons are those of the
 * reports it took, not of every one there is: their owner reads them
 * (lobbyNotice), and more would tell how many reported. Reports that took it
 * out once and still wait for a decision do not stand in the way of new ones:
 * after the 30 days these count by themselves, and only these keep it out.
 */
function hiddenByReports(rows, nowSeconds, lastHidden) {
    const reasons = new Map(); // roomId -> reporter -> reason
    const countFrom = new Map([...lastHidden].map(([roomId, time]) => [roomId, countsFrom(time, nowSeconds)])); // roomId -> since when its reports count
    const out = new Map();
    for (const row of rows) {
        const from = countFrom.get(row.room_id) ?? 0;
        if (row.created_at < from) continue;
        let seen = reasons.get(row.room_id);
        if (!seen) reasons.set(row.room_id, (seen = new Map()));
        if (seen.size >= LOBBY_HIDE_WEIGHT || seen.has(row.reporter)) continue;
        seen.set(row.reporter, row.reason);
        if (seen.size !== LOBBY_HIDE_WEIGHT) continue;
        let time = lastHidden.get(row.room_id);
        if (!time || row.created_at >= time.since + LOBBY_HIDE_AGAIN_S) time = { since: row.created_at, until: row.created_at + LOBBY_HIDE_MAX_S, from };
        if (time.until <= nowSeconds) {
            countFrom.set(row.room_id, time.since + LOBBY_HIDE_AGAIN_S);
            reasons.delete(row.room_id);
            continue;
        }
        lastHidden.set(row.room_id, time);
        const given = new Set(seen.values());
        out.set(row.room_id, { until: time.until, reasons: REPORT_REASONS.filter((reason) => given.has(reason)) });
    }
    for (const [roomId, time] of lastHidden) {
        if (time.until > nowSeconds && !out.has(roomId)) lastHidden.set(roomId, { ...time, until: nowSeconds });
    }
    return out;
}

function refresh() {
    try {
        const bans = db.listBans();
        banned = new Set(bans.map((b) => b.user_id));
        // A banned person's reports do not take a channel out of the lobby.
        const bannedReporters = new Set(bans.map((b) => db.reporterKey(b.user_id)));
        const lobbyReports = db.openLobbyReports(LOBBY_MAX_DISMISSED).filter((row) => !bannedReporters.has(row.reporter));
        const noted = db.roomsHidByReports();
        const lastHidden = new Map(noted);
        const next = hiddenByReports(lobbyReports, Math.floor(Date.now() / 1000), lastHidden);
        for (const roomId of [...db.roomsOfBannedOwners(), ...db.roomsTakenOut()]) next.set(roomId, { until: Infinity, reasons: null });
        hidden = next;
        // Last: a time that cannot be written now is written by the next refresh.
        for (const [roomId, time] of lastHidden) if (noted.get(roomId) !== time) db.noteHidByReports(roomId, time);
    } catch (err) {
        logger.error({ err }, '[Moderation] Could not load bans and reports, or note since when a channel is hidden');
        banned = banned || new Set();
        hidden = hidden || new Map();
    }
    for (const room of ctx.rooms.values()) {
        try {
            room.refreshLobbyNotice();
        } catch (err) {
            logger.error({ err }, `[Moderation] Could not tell the owner of ${room.id} about the lobby`);
        }
    }
    if (keepsFresh) refreshLater();
}

/**
 * The next refresh: within an hour, because the daily cleanup runs on another
 * connection (db-worker.js) and may drop expired bans, and as soon as reports
 * no longer keep a channel out of the lobby, so that its owner's notice goes.
 */
function refreshLater() {
    const back = Math.min(...[...hidden.values()].map((out) => out.until)) * 1000 - Date.now();
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(refresh, Math.max(1000, Math.min(REFRESH_MS, back + 1000)));
    refreshTimer.unref();
}

function isBanned(userId) {
    if (!banned) refresh();
    return !!userId && banned.has(userId);
}

/**
 * Whether a channel is out of the public lobby: reported, taken out or closed
 * by the operator, or its owner banned.
 */
function isHiddenFromLobby(roomId) {
    if (!hidden) refresh();
    const out = hidden.get(roomId);
    return out !== undefined && out.until > Date.now() / 1000;
}

/**
 * Why software keeps a channel out of the lobby, for its owner and nobody
 * else: a word in its name, or reports, with the reasons they gave. Null for a
 * channel that is in the lobby or never listed there, and when a person
 * decided it: the operator writes to the owner about that. Takes the channel's
 * row, or a loaded channel's metadata.
 */
function lobbyNotice({ id, name, is_public: isPublic, password }) {
    if (!isPublic && !password) return null;
    const out = isHiddenFromLobby(id) ? hidden.get(id) : null;
    if (out && !out.reasons) return null;
    if (isObjectionable(name)) return { kind: 'name' };
    return out && { kind: 'reports', reasons: out.reasons };
}

function closedRefusal() {
    return fail('ROOM_CLOSED', 'This channel is closed.');
}

const BANNED_MESSAGE = 'Your account can no longer take part in CueVote. If you think this is a mistake, write to abuse@cuevote.com.';

function bannedRefusal() {
    return fail('BANNED', BANNED_MESSAGE);
}

/**
 * A banned person's upcoming entries and pending suggestions leave every
 * channel, and their votes on what is still to come are taken back: in the
 * loaded channels and in the saved state of those that sleep. Returns how
 * many entries left.
 */
function clearBannedEntries(userId) {
    const id = String(userId);
    let removedEntries = 0;
    for (const room of ctx.rooms.values()) {
        try {
            removedEntries += room.purgeParticipant(id);
        } catch (err) {
            logger.error({ err }, `[Moderation] Could not clear a banned person's entries in ${room.id}`);
        }
    }
    try {
        removedEntries += db.purgeParticipantsFromRoomStates((other) => other === id, new Set(ctx.rooms.keys()));
    } catch (err) {
        logger.error({ err }, '[Moderation] Could not clear a banned person\'s entries in saved channels');
    }
    return removedEntries;
}

/**
 * Ends the programme of a channel: the block that runs or is still to come, in
 * a loaded channel or in the row of one that sleeps. The host keeps the list.
 * Returns whether there was one. A database that cannot be read or written
 * throws: the operator has to hear that nothing ended.
 */
function stopProgramme(roomId) {
    const room = ctx.rooms.get(roomId);
    if (room && !room.destroyed) return room.stopProgramme();
    const now = Date.now();
    const programme = programmes.programmeFromRow(db.getRoomProgramme(roomId));
    if (!programme || programmes.storedPhase(programme, now) === 'ended') return false;
    db.saveRoomProgramme(programmes.programmeToRow(roomId, { ...programme, endedAt: now }));
    return true;
}

/**
 * Blocks a video or song in every channel (video-rules.js): nobody can suggest
 * it, the Auto-DJ and programmes leave it out, and it leaves the channels that
 * are loaded now. One that sleeps leaves it out when it wakes. `key`: its track
 * key (track-keys.js). Returns how many loaded channels had it, and the
 * accounts it takes something from (accountsWith).
 */
function blockVideo(key, reason) {
    const people = accountsWith(key);
    db.blockVideo(key, reason);
    let channels = 0;
    for (const room of ctx.rooms.values()) {
        try {
            if (!room.destroyed && room.dropBlocked(key)) channels += 1;
        } catch (err) {
            logger.error({ err }, `[Moderation] Could not take a blocked video out of ${room.id}`);
        }
    }
    logger.info(`[Moderation] ${key} is blocked everywhere (${reason}). Channels that had it: ${channels}.`);
    return { channels, people };
}

// Whose entry of a video plays, waits or is up for review, whose programme with
// it runs or is still to come, and whom a report about it names: their entry may
// have played since. They are told when it is blocked. A guest left no address.
function accountsWith(key) {
    const people = new Set();
    const look = ({ currentTrack, queue, pendingSuggestions }) => {
        for (const track of [currentTrack, ...(queue || []), ...(pendingSuggestions || [])]) {
            if (track?.videoId === key && track.suggestedBy) people.add(track.suggestedBy);
        }
    };
    for (const room of ctx.rooms.values()) look(room.state);
    for (const { roomId, state } of db.savedStatesWith(key)) if (!ctx.rooms.has(roomId)) look(state);
    for (const row of db.savedProgrammesWith(key)) {
        const programme = programmes.programmeFromRow(row);
        if (programme && programmes.storedPhase(programme, Date.now()) !== 'ended') people.add(row.owner_id);
    }
    for (const id of db.accountsReportedWith(key)) people.add(id);
    return [...people].filter((id) => id !== AUTO_DJ && !isGuestId(id));
}

/** Lets it play again. A library has it back when its channel loads, a queue does not. */
function unblockVideo(key) {
    const lifted = db.unblockVideo(key);
    if (lifted) logger.info(`[Moderation] ${key} is not blocked any more.`);
    return lifted;
}

/**
 * Shuts a person out of taking part, everywhere: no voting, suggesting,
 * creating channels or planning programmes. What they still had coming leaves
 * every channel (clearBannedEntries), and the programmes in their channels
 * end. Those channels leave the lobby. When the account is already deleted and
 * an open report about it waits, only a hash of its sign-in identity is kept,
 * until `keptUntil` (seconds): it bans the next account of the same person.
 * Any other id of no account is refused: it is mistyped, or the deletion left
 * nothing to decide.
 */
function banUser(userId, { reason = null, reportId = null } = {}) {
    const id = String(userId);
    let keptUntil = null;
    if (isGuestId(id) || db.getUser(id)) {
        db.addBan(id, { reason, reportId });
    } else {
        keptUntil = db.banDeletedAccount(id, reason);
        if (keptUntil === null) return fail('UNKNOWN_PERSON', 'No account has this id, and no open report is about it.');
    }
    refresh();
    const removedEntries = clearBannedEntries(id);
    let stoppedProgrammes = 0;
    for (const roomId of db.roomIdsOfOwner(id)) {
        try {
            if (stopProgramme(roomId)) stoppedProgrammes += 1;
        } catch (err) {
            logger.error({ err }, `[Moderation] Could not stop a banned person's programme in ${roomId}`);
        }
    }
    logger.info(`[Moderation] Ban added (id redacted${keptUntil === null ? '' : ', account already deleted'}). Entries removed: ${removedEntries}. Programmes stopped: ${stoppedProgrammes}.`);
    return { ok: true, removedEntries, stoppedProgrammes, ...(keptUntil !== null && { keptUntil }) };
}

/** Whether a person is banned, or would be at their next sign-in. */
function hasBan(userId) {
    return isBanned(userId) || db.hasBanMarker(userId);
}

function unbanUser(userId) {
    const lifted = db.removeBan(String(userId)) > 0;
    refresh();
    return { ok: true, lifted };
}

// ---- Who is behind an entry

/**
 * The person who suggested a track, or null: the Auto-DJ, a deleted account,
 * or a guest whose track played before the last one (libraryAfter in Room.js).
 */
function personBehind(track) {
    if (!track || typeof track !== 'object') return null;
    const id = track.suggestedBy;
    if (!id || id === AUTO_DJ) return null;
    return { id, name: track.suggestedByUsername || null, isGuest: !!track.suggestedByIsGuest };
}

function isGuestId(id) {
    return typeof id === 'string' && id.startsWith('guest:');
}

// How a list (blocked people, removed people) names someone: a guest by the
// tag the client puts after its own word for "guest", an account by name.
// '' is somebody who deleted their account and came back
// (db.applyIdentityMarkers): the list says that their name is not kept.
function nameFields(id, name) {
    if (isGuestId(id)) return { name: null, guestTag: guest.tagOf(id) };
    return name === '' ? { name: null, nameNotKept: true } : { name: name || null };
}

function findTarget(ws, trackId) {
    const room = ws.roomId && ctx.rooms.get(ws.roomId);
    const track = room ? room.findTrack(trackId, ws) : null;
    return { room, track, person: personBehind(track) };
}

// ---- Sealed ids: a person's id as only this server can read it

let sealKey = null;
const SEAL_AAD = Buffer.from('cuevote-person');
// Every id is filled up to one length first. A Google id has 21 characters, a
// guest's 28 and an Apple id about 50, so otherwise the length of the token
// would tell the blocker how the person signs in.
const SEALED_ID_LENGTH = 64;

function getSealKey() {
    if (sealKey) return sealKey;
    sealKey = Buffer.from(db.setConfigIfAbsent('person_seal_key', crypto.randomBytes(32).toString('hex')), 'hex');
    return sealKey;
}

function sealId(id) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', getSealKey(), iv);
    cipher.setAAD(SEAL_AAD);
    const body = Buffer.concat([cipher.update(String(id).padEnd(SEALED_ID_LENGTH), 'utf8'), cipher.final()]);
    return Buffer.concat([iv, body, cipher.getAuthTag()]).toString('base64url');
}

function openSealed(token) {
    if (typeof token !== 'string' || token.length > 512) return null;
    try {
        const raw = Buffer.from(token, 'base64url');
        if (raw.length < 12 + 1 + 16) return null;
        const decipher = crypto.createDecipheriv('aes-256-gcm', getSealKey(), raw.subarray(0, 12));
        decipher.setAAD(SEAL_AAD);
        decipher.setAuthTag(raw.subarray(raw.length - 16));
        return Buffer.concat([decipher.update(raw.subarray(12, raw.length - 16)), decipher.final()]).toString('utf8').trimEnd();
    } catch {
        return null;
    }
}

// ---- Blocks

function viewerId(ws) {
    return (ws && ws.user && ws.user.id) || '';
}

// A socket's block set, and a short signature of it: Room caches one copy of
// the state per viewer, and two sockets of one viewer only share it when they
// hide the same people. The tags hide guests on what has played, where their
// ids are gone (libraryAfter in Room.js).
function setSocketBlocks(ws, ids) {
    ws.blocks = new Set(ids);
    // Accounts hidden along with a guest (guestSignedIn).
    for (const accountId of ws.hiddenWith?.keys() ?? []) if (!ws.blocks.has(accountId)) ws.hiddenWith.delete(accountId);
    ws.blockedTags = guest.tagsOf(ws.blocks);
    ws.blockSig = ws.blocks.size
        ? crypto.createHash('sha256').update([...ws.blocks].sort().join('\n')).digest('base64url').slice(0, 16)
        : '';
}

// Every socket of one viewer gets their whole list anew. Whom it hides along
// with a guest (guestSignedIn) stays hidden while the guest is on the list.
function replaceViewerBlocks(id, ids) {
    updateViewerBlocks(id, (set, hiddenWith) => {
        set.clear();
        for (const blockedId of ids) set.add(blockedId);
        for (const [accountId, guestId] of hiddenWith || []) if (set.has(guestId)) set.add(accountId);
    });
}

function resendState(ws) {
    const room = ws.roomId && ctx.rooms.get(ws.roomId);
    if (room) room.sendStateTo(ws);
}

/** The open pages of one person: in any channel, or in the lobby. */
function socketsOf(id) {
    return [...ctx.clients].filter((client) => viewerId(client) === id);
}

// Every socket of one viewer: a person's tabs and devices hide the same people.
function updateViewerBlocks(id, change) {
    for (const client of socketsOf(id)) {
        const next = new Set(client.blocks || []);
        change(next, client.hiddenWith);
        setSocketBlocks(client, next);
        resendState(client);
    }
}

/** After sign-in: the account's blocks. A guest's come from its device (syncBlocks). */
function loadBlocks(ws) {
    ws.hiddenWith = undefined;
    if (!ws.user || ws.user.isGuest) {
        setSocketBlocks(ws, []);
        return;
    }
    try {
        setSocketBlocks(ws, db.listBlocks(ws.user.id).map((b) => b.blocked_id));
    } catch (err) {
        logger.error({ err }, '[Moderation] Could not load blocks');
        setSocketBlocks(ws, []);
    }
}

function blockItem(id, name, at) {
    return { token: sealId(id), ...nameFields(id, name), at };
}

function block(ws, trackId) {
    if (!ws.user) return fail('NO_IDENTITY', 'Your session is not ready yet. Please reload the page.');
    const { person } = findTarget(ws, trackId);
    if (!person) return fail('TARGET_GONE', 'This entry is no longer there.');
    if (person.id === ws.user.id) return fail('CANNOT_TARGET_SELF', 'That is you.');
    if ((ws.blocks?.size || 0) >= MAX_BLOCKS) return fail('BLOCK_LIMIT', 'Your block list is full.');
    if (!ws.user.isGuest) db.addBlock(ws.user.id, person.id, isGuestId(person.id) ? null : person.name);
    updateViewerBlocks(ws.user.id, (set, hiddenWith) => {
        set.add(person.id);
        hiddenWith?.delete(person.id); // blocked themselves now
    });
    return { ok: true, item: blockItem(person.id, person.name, Math.floor(Date.now() / 1000)) };
}

function unblock(ws, token) {
    if (!ws.user) return fail('NO_IDENTITY', 'Your session is not ready yet. Please reload the page.');
    const id = openSealed(token);
    // An unreadable token blocks nobody; the client drops it from its list.
    if (id) {
        if (!ws.user.isGuest) db.removeBlock(ws.user.id, id);
        updateViewerBlocks(ws.user.id, (set, hiddenWith) => {
            set.delete(id);
            for (const [accountId, guestId] of hiddenWith || []) {
                if (guestId === id) set.delete(accountId);
            }
        });
    }
    return { ok: true, token };
}

/** An account's block list; null for a guest, whose list lives on its device. */
function listBlocks(ws) {
    if (!ws.user || ws.user.isGuest) return null;
    return db.listBlocks(ws.user.id).map((b) => blockItem(b.blocked_id, b.blocked_name, b.created_at));
}

/**
 * A guest's device sends its block list after it has an identity, so the
 * server can hide those people for it. When the device has signed in since,
 * the list moves into the account instead (`imported`), and the device can
 * forget it, but for those the account's full list did not take (`left`, by
 * their tokens).
 */
function syncBlocks(ws, items) {
    if (!ws.user) return fail('NO_IDENTITY', 'Your session is not ready yet. Please reload the page.');
    const entries = [];
    for (const item of (items || []).slice(0, MAX_BLOCKS)) {
        const id = openSealed(item && item.token);
        if (!id || id === ws.user.id) continue;
        const name = typeof item.name === 'string' ? item.name.slice(0, 100) : null;
        entries.push({ id, name, token: item.token });
    }
    if (ws.user.isGuest) {
        replaceViewerBlocks(ws.user.id, entries.map((e) => e.id));
        return { ok: true, imported: false };
    }
    // An account deleted since the device blocked it becomes a marker
    // (db.importBlock), so neither its id nor its name is stored again. A full
    // list takes no more, as in block().
    const had = new Set(db.listBlocks(ws.user.id).map((b) => b.blocked_id));
    const left = [];
    for (const e of entries) {
        if (had.size >= MAX_BLOCKS && !had.has(e.id)) {
            left.push(e.token);
            continue;
        }
        db.importBlock(ws.user.id, e.id, isGuestId(e.id) ? null : e.name);
        had.add(e.id);
    }
    replaceViewerBlocks(ws.user.id, db.listBlocks(ws.user.id).map((b) => b.blocked_id));
    return { ok: true, imported: true, items: listBlocks(ws), left };
}

/**
 * At sign-in, blocks set against the identity's earlier account came back
 * (db.applyIdentityMarkers): the blockers' open sockets hide the new account.
 */
function blockAgain(userId, blockers) {
    for (const blocker of blockers || []) updateViewerBlocks(blocker, (set) => set.add(userId));
}

/**
 * A guest has signed in, and its songs carry the account's name from now on.
 * Whoever blocked the guest goes on not seeing these songs (wasGuestTag in
 * Room.js), and on a page that is connected now, nor what the account suggests
 * next. The block itself stays with the guest id, like a removal from a
 * channel and a ban, and the account counts as a new person: at a tablet that
 * everybody uses, the next one to sign in must not get what the guest before
 * them did.
 */
function guestSignedIn(guestId, accountId) {
    for (const client of ctx.clients) {
        if (!client.blocks?.has(guestId) || client.blocks.has(accountId) || viewerId(client) === accountId) continue;
        client.hiddenWith = (client.hiddenWith || new Map()).set(accountId, guestId);
        setSocketBlocks(client, [...client.blocks, accountId]);
    }
}

/**
 * Account deletion: nobody keeps hiding an id that no longer exists. A guest's
 * list is on its device and goes on naming the id; should the person come back
 * under it, the guest's open page hides them as before (an account's:
 * blockAgain). The word filter forgets the names it has seen, this one's too.
 */
function forgetUser(userId) {
    refresh();
    forgetNames();
    for (const client of ctx.clients) {
        if (client.user?.isGuest || !client.blocks || !client.blocks.has(userId)) continue;
        const next = new Set(client.blocks);
        next.delete(userId);
        setSocketBlocks(client, next);
    }
}

// ---- Reports

const reportBudget = createTokenBuckets(BUDGETS.reportPerReporter);
setInterval(() => reportBudget.prune(), 10 * 60 * 1000).unref();

// Line breaks and tabs stay; other control characters go.
function cleanNote(note) {
    if (typeof note !== 'string') return null;
    const text = [...note].filter((ch) => {
        const code = ch.codePointAt(0);
        return code === 9 || code === 10 || (code >= 32 && code !== 127);
    }).join('').trim();
    return text ? [...text].slice(0, REPORT_NOTE_MAX).join('') : null;
}

function roomRecord(roomId) {
    const loaded = ctx.rooms.get(roomId);
    if (loaded && !loaded.deleted) return { id: loaded.id, name: loaded.name, ownerId: loaded.metadata.owner_id };
    const row = db.getRoom(roomId);
    return row ? { id: row.id, name: row.name, ownerId: row.owner_id } : null;
}

// What a report is about, as the row to store, or the refusal.
function reportTarget(ws, data) {
    if (data.kind === 'room') {
        const room = roomRecord(data.roomId);
        if (!room) return { error: fail('TARGET_GONE', 'This channel no longer exists.') };
        if (room.ownerId === ws.user.id) return { error: fail('CANNOT_TARGET_SELF', 'This is your own channel.') };
        return {
            row: { kind: 'room', target_key: `room:${room.id}`, room_id: room.id, room_name: room.name, target_user: room.ownerId },
        };
    }
    const { room, track, person } = findTarget(ws, data.trackId);
    if (!track) return { error: fail('TARGET_GONE', 'This entry is no longer there.') };
    if (person && person.id === ws.user.id) return { error: fail('CANNOT_TARGET_SELF', 'You suggested this yourself.') };
    if (data.kind === 'person' && !person) return { error: fail('TARGET_GONE', 'Nobody to report here.') };
    return {
        row: {
            kind: data.kind,
            target_key: data.kind === 'person' ? `person:${person.id}` : `track:${room.id}:${track.videoId}`,
            room_id: room.id,
            room_name: room.name,
            video_id: track.videoId || null,
            video_title: track.title || null,
            // The title goes MAX_METADATA_AGE_S after that (purgeModerationData).
            video_title_at: track.title ? track.fetched_at || 0 : null,
            target_user: person ? person.id : null,
            target_name: person ? person.name : null,
        },
    };
}

/** A signed-in account at least a week old: its channel reports count toward the lobby. */
function isEstablishedAccount(user) {
    if (!user || user.isGuest) return false;
    const created = db.getUser(user.id)?.created_at;
    return Number.isFinite(created) && created <= Date.now() / 1000 - LOBBY_REPORTER_MIN_AGE_S;
}

/**
 * Files a report. A repeat of an open report by the same person counts once
 * and costs as much from their budget as a new one. With REPLACING_REASON it
 * is no repeat: the open report takes that reason and what is new, and the
 * operator hears it. Returns { ok, duplicate, reviewed } or a refusal; reviewed
 * says the operator already looked at this person's report about the same
 * target for the same reason and took no action. A report that is not stored
 * and has none that stands for it is never answered with ok.
 */
function fileReport(ws, data) {
    if (!ws.user) return fail('NO_IDENTITY', 'Your session is not ready yet. Please reload the page.');
    const target = reportTarget(ws, data);
    if (target.error) return target.error;

    const reporterId = ws.user.id;
    if (!reportBudget.take(reporterId)) {
        return fail('REPORT_LIMIT', 'You have sent many reports in a short time. Please try again later.');
    }

    const established = isEstablishedAccount(ws.user);
    const lastHidden = target.row.kind === 'room' && db.roomsHidByReports().get(target.row.room_id);
    const result = db.insertReport({
        ...target.row,
        reason: data.reason,
        note: cleanNote(data.note),
        reporter: db.reporterKey(reporterId),
        reporter_is_guest: ws.user.isGuest ? 1 : 0,
        reporter_established: established ? 1 : 0,
    }, { ...REPORT_CAPS, replacing: REPLACING_REASON, countsFrom: lastHidden ? countsFrom(lastHidden, Math.floor(Date.now() / 1000)) : 0 });
    // A repeat, or a report the operator dismissed less than 30 days ago
    // raised again for the same reason: counted nowhere. The reporter learns
    // the second case, so that they report something else under its reason.
    if (result.duplicate) {
        if (result.quiet) {
            reportBudget.refund(reporterId);
            logger.info(`[Report] ${target.row.kind}/${data.reason} raised again after a dismissal; not counted.`);
        }
        return { ok: true, duplicate: true, reviewed: result.quiet };
    }
    if (result.full === 'reporter') {
        reportBudget.refund(reporterId);
        return fail('REPORTS_OPEN', 'You have many open reports. Please wait until we have reviewed them.');
    }
    if (result.full === 'unverified') {
        reportBudget.refund(reporterId);
        tellReportsFull();
        return fail('REPORTS_FULL', 'We cannot take more reports from guests and new accounts right now. Please write to abuse@cuevote.com.');
    }

    if (target.row.kind === 'room') refresh();
    const open = db.openReportCount(target.row.target_key);
    const hiddenNow = target.row.kind === 'room' && isHiddenFromLobby(target.row.room_id);
    logger.info(`[Report] #${result.id} ${target.row.kind}/${data.reason}${result.replaced ? ` instead of ${result.replaced}` : ''}; open on this target: ${open.reports} from ${open.reporters}.${hiddenNow ? ' Channel out of the lobby.' : ''}`);
    if (process.env.REPORT_WEBHOOK_URL) notices.add({
        event: 'report',
        id: result.id,
        kind: target.row.kind,
        reason: data.reason,
        ...(result.replaced && { replaces: result.replaced }),
        openReports: open.reports,
        hiddenFromLobby: hiddenNow,
    });
    return { ok: true, duplicate: false, reviewed: false };
}

/** Decides a report, or every open report about the same target (scope 'target'). */
function resolveReport(id, { status, resolution = null, scope = 'target' }) {
    const changed = db.resolveReports({ id, status, resolution, scope });
    refresh();
    noteRoomForReports();
    return changed;
}

/** Closes every open report of guests and new accounts, for after a flood. */
function dismissUnverifiedReports({ resolution = null } = {}) {
    const dismissed = db.dismissUnverifiedReports(resolution);
    noteRoomForReports();
    logger.info(`[Report] Closed ${dismissed} open report(s) of guests and new accounts together.`);
    return dismissed;
}

/**
 * Spaces out the operator's messages for the whole server, not per person or
 * network: the first report goes out at once, and what follows within the gap
 * goes out together when it is over. However many reports arrive, that is one
 * message a minute, and none waits longer than that. Reports that now say
 * "breaks the law" are counted apart from new ones. That the server takes no
 * more reports from guests and new accounts (reports_full) goes the same way
 * and is said in the grouped message too.
 */
function createNotices({ send, gapMs = NOTICE_GAP_MS }) {
    let timer = null; // runs while the gap after a message is open
    let held = null; // { first, count, changed, hidden, full } since that message

    const deliver = (notice) => {
        timer = setTimeout(flush, gapMs);
        timer.unref();
        send(notice);
    };

    function flush() {
        timer = null;
        if (!held) return;
        const { first, count, changed, hidden, full } = held;
        held = null;
        if (!first) deliver(full);
        else if (count + changed === 1 && !full) deliver(first);
        else deliver({ event: 'reports', count, ...(changed && { nowIllegal: changed }), hiddenFromLobby: hidden, ...(full && { reportsFull: true }) });
    }

    return {
        add(notice) {
            if (!timer) {
                deliver(notice);
                return;
            }
            held ??= { first: null, count: 0, changed: 0, hidden: false, full: null };
            if (notice.event === 'reports_full') {
                held.full = notice;
                return;
            }
            held.first ??= notice;
            if (notice.replaces) held.changed += 1;
            else held.count += 1;
            held.hidden ||= !!notice.hiddenFromLobby;
        },
    };
}

const notices = createNotices({ send: notifyOperator });

// The operator hears that reports are refused at most once an hour, and again
// at once when it fills up after their decisions cleared at least half.
let fullSaidAt = -Infinity;
function noteRoomForReports() {
    if (db.countReports('open').unverified <= REPORT_CAPS.unverified / 2) fullSaidAt = -Infinity;
}

function tellReportsFull() {
    if (Date.now() - fullSaidAt < FULL_NOTICE_GAP_MS) return;
    fullSaidAt = Date.now();
    logger.warn(`[Report] ${REPORT_CAPS.unverified} reports of guests and new accounts are open: further ones are refused until some are decided.`);
    if (process.env.REPORT_WEBHOOK_URL) notices.add({ event: 'reports_full', openUnverified: REPORT_CAPS.unverified });
}

function noticeText(event) {
    const full = 'The server takes no more reports from guests and new accounts until you decide some.';
    if (event.event === 'reports_full') {
        return `CueVote: ${event.openUnverified} reports from guests and new accounts are open. ${full}`;
    }
    if (event.event === 'reports') {
        const more = event.count ? ` ${event.count} more ${event.count === 1 ? 'report' : 'reports'} within a minute.` : '';
        const changed = event.nowIllegal ? ` ${event.nowIllegal} earlier ${event.nowIllegal === 1 ? 'report now says' : 'reports now say'}: breaks the law.` : '';
        return `CueVote:${more}${changed}${event.hiddenFromLobby ? ' At least one channel is out of the lobby until you decide.' : ''}${event.reportsFull ? ` ${full}` : ''}`;
    }
    const what = event.replaces
        ? `report #${event.id} (${event.kind}) now says: breaks the law. It said ${event.replaces} before.`
        : `new report #${event.id} (${event.kind}, ${event.reason}).`;
    return `CueVote: ${what} Open reports on this target: ${event.openReports}.${event.hiddenFromLobby ? ' The channel is out of the lobby until you decide.' : ''}`;
}

// Off unless REPORT_WEBHOOK_URL is set. Carries no names, ids, notes or
// channel names: what happened and how often, so the operator knows to look.
// The text field is for Slack-style incoming webhooks.
function notifyOperator(event) {
    const url = process.env.REPORT_WEBHOOK_URL;
    if (!url) return;
    let parsed;
    try {
        parsed = new URL(url);
    } catch {
        logger.warn('[Report] REPORT_WEBHOOK_URL is not a valid URL; no notification sent.');
        return;
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return;
    fetch(parsed, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...event, text: noticeText(event) }),
        signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
        redirect: 'error',
    }).then((res) => {
        if (!res.ok) logger.warn(`[Report] Webhook answered ${res.status}.`);
    }).catch((err) => {
        logger.warn(`[Report] Webhook failed: ${err.name}.`);
    });
}

// ---- Terms

/**
 * Whether this socket's person accepted the current terms: an account by its
 * stored version only, a guest by the ACCEPT_TERMS its device sent on this
 * socket for this guest id. What a socket accepted never counts for an
 * account that signs in on it.
 */
function hasAcceptedTerms(ws) {
    if (!ws || !ws.user) return false;
    if (ws.user.isGuest) return ws.termsVersion === TERMS_VERSION && ws.termsFor === ws.user.id;
    return ws.user.terms_version === TERMS_VERSION;
}

/**
 * The socket's identity changes (LOGIN, LOGOUT, a resumed session of someone
 * else, a deleted account): what it accepted belonged to the identity before.
 * The client sends ACCEPT_TERMS again for a guest whose device agreed.
 */
function forgetTerms(ws) {
    if (!ws) return;
    ws.termsVersion = undefined;
    ws.termsFor = undefined;
}

// What a client can do, from the `caps` query parameter of its WebSocket URL
// (a comma-separated list). 'rules': it shows the community rules and sends
// ACCEPT_TERMS. Unknown words are dropped.
const KNOWN_CAPS = new Set(['rules']);

function parseCaps(value) {
    const caps = new Set();
    if (typeof value !== 'string') return caps;
    for (const part of value.slice(0, 200).split(',')) {
        const cap = part.trim();
        if (KNOWN_CAPS.has(cap)) caps.add(cap);
    }
    return caps;
}

/**
 * Whether this socket has to accept the current rules before it suggests or
 * opens a channel. A client built before the rules cannot show them and says
 * nothing about them: it goes on as before until it reloads.
 */
function needsTerms(ws) {
    if (!ws || !(ws.caps instanceof Set) || !ws.caps.has('rules')) return false;
    return !hasAcceptedTerms(ws);
}

/**
 * The refusal before someone suggests or opens a channel without the current
 * rules. A client that cannot show them (needsTerms) shows this text instead.
 */
function termsRefusal(ws) {
    const canShow = ws.caps instanceof Set && ws.caps.has('rules');
    return fail('TERMS_REQUIRED', canShow
        ? 'Please accept the community rules first.'
        : 'Please reload this page and accept the community rules first.');
}

/**
 * Records that a signed-in person accepted the terms, on the account. A
 * guest's device keeps its answer and sends it on every new socket; the
 * socket holds it for that guest id only.
 */
function acceptTerms(ws, version) {
    if (version !== TERMS_VERSION) return fail('TERMS_OUTDATED', 'Please reload the page to see the current terms.');
    if (ws.user && !ws.user.isGuest) {
        const user = db.acceptTerms(ws.user.id, version);
        if (user) {
            for (const client of ctx.clients) {
                if (viewerId(client) === user.id) client.user = user;
            }
            ws.user = user;
        }
        return { ok: true, version };
    }
    ws.termsVersion = version;
    ws.termsFor = ws.user ? ws.user.id : null;
    return { ok: true, version };
}

module.exports = {
    TERMS_VERSION,
    REPORT_REASONS,
    REPORT_KINDS,
    REPORT_NOTE_MAX,
    LOBBY_HIDE_WEIGHT,
    REPORT_CAPS,
    init,
    refresh,
    isBanned,
    bannedRefusal,
    isHiddenFromLobby,
    lobbyNotice,
    closedRefusal,
    stopProgramme,
    blockVideo,
    unblockVideo,
    banUser,
    hasBan,
    unbanUser,
    personBehind,
    nameFields,
    sealId,
    openSealed,
    setSocketBlocks,
    loadBlocks,
    block,
    unblock,
    listBlocks,
    syncBlocks,
    forgetUser,
    fileReport,
    resolveReport,
    dismissUnverifiedReports,
    acceptTerms,
    hasAcceptedTerms,
    forgetTerms,
    blockAgain,
    guestSignedIn,
    socketsOf,
    parseCaps,
    needsTerms,
    termsRefusal,
    createNotices,
    notifyOperator,
};
