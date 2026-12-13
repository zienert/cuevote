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
// (its trackId), and the server looks up who suggested it.

const db = require('./db');
const logger = require('./logger');
const guest = require('./guest');
const { BUDGETS, createTokenBuckets } = require('./limits');
const { AUTO_DJ } = require('./queue-order');

const REPORT_REASONS = Object.freeze(['hateful', 'sexual', 'violent', 'harassment', 'spam', 'other']);
const REPORT_KINDS = Object.freeze(['room', 'track', 'person']);
const REPORT_NOTE_MAX = 300;

// Open channel reports that take a channel out of the public lobby until the
// operator decides. Three, so that no single person can hide a channel: every
// signed-in reporter counts once, and all guests together count once, because
// a guest id costs nothing (60 per address every 10 minutes). The channel
// keeps working for anyone with its link.
const LOBBY_HIDE_WEIGHT = 3;

const REFRESH_MS = 60 * 60 * 1000;

const ctx = { rooms: new Map(), clients: new Set() };
let refreshTimer = null;

function fail(code, message) {
    return { ok: false, code, message };
}

/** Hands over the live rooms and sockets, and loads bans and hidden channels. */
function init({ rooms, clients }) {
    if (rooms) ctx.rooms = rooms;
    if (clients) ctx.clients = clients;
    refresh();
    if (!refreshTimer) {
        // The daily cleanup runs on another connection (db-worker.js) and may
        // drop expired bans; pick that up without a restart.
        refreshTimer = setInterval(refresh, REFRESH_MS);
        refreshTimer.unref();
    }
}

// ---- Bans and channels out of the lobby (kept in memory, read on every vote)

let banned = null;
let hidden = null;

function refresh() {
    try {
        banned = new Set(db.listBans().map((b) => b.user_id));
        const next = new Set(db.roomsOfBannedOwners());
        for (const row of db.openRoomReportTally()) {
            if (row.accounts + (row.any_guest ? 1 : 0) >= LOBBY_HIDE_WEIGHT) next.add(row.room_id);
        }
        hidden = next;
    } catch (err) {
        logger.error({ err }, '[Moderation] Could not load bans and reports');
        banned = banned || new Set();
        hidden = hidden || new Set();
    }
}

function isBanned(userId) {
    if (!banned) refresh();
    return !!userId && banned.has(userId);
}

/** Whether a channel is out of the public lobby: reported, or its owner banned. */
function isHiddenFromLobby(roomId) {
    if (!hidden) refresh();
    return hidden.has(roomId);
}

const BANNED_MESSAGE = 'Your account can no longer take part in CueVote. If you think this is a mistake, write to abuse@cuevote.com.';

function bannedRefusal() {
    return fail('BANNED', BANNED_MESSAGE);
}

/**
 * Shuts a person out of taking part, everywhere: no voting, suggesting or
 * creating channels. Their upcoming entries and pending suggestions leave
 * every loaded channel, and their votes on what is still to come are taken
 * back. Their own channels leave the lobby.
 */
function banUser(userId, { reason = null, reportId = null } = {}) {
    const id = String(userId);
    db.addBan(id, { reason, reportId });
    refresh();
    let removedEntries = 0;
    for (const room of ctx.rooms.values()) {
        try {
            removedEntries += room.purgeParticipant(id);
        } catch (err) {
            logger.error({ err }, `[Moderation] Could not clear a banned person's entries in ${room.id}`);
        }
    }
    logger.info(`[Moderation] Ban added (id redacted). Entries removed: ${removedEntries}.`);
    return { ok: true, removedEntries };
}

function unbanUser(userId) {
    const lifted = db.removeBan(String(userId)) > 0;
    refresh();
    return { ok: true, lifted };
}

// ---- Who is behind an entry

/** The person who suggested a track, or null for the Auto-DJ or a deleted account. */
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
function nameFields(id, name) {
    if (isGuestId(id)) return { name: null, guestTag: guest.userFromId(id.slice('guest:'.length)).guestTag };
    return { name: name || null };
}

function findTarget(ws, trackId) {
    const room = ws.roomId && ctx.rooms.get(ws.roomId);
    const track = room ? room.findTrack(trackId) : null;
    return { room, track, person: personBehind(track) };
}

// ---- Reports

const reportBudgets = {
    reporter: createTokenBuckets(BUDGETS.reportPerReporter),
    net: createTokenBuckets(BUDGETS.reportPerNet),
};
setInterval(() => {
    reportBudgets.reporter.prune();
    reportBudgets.net.prune();
}, 10 * 60 * 1000).unref();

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
            target_user: person ? person.id : null,
            target_name: person ? person.name : null,
        },
    };
}

/**
 * Files a report. A repeat of an open report by the same person counts once
 * and costs nothing from their budget. Returns { ok, duplicate } or a refusal.
 */
function fileReport(ws, data) {
    if (!ws.user) return fail('NO_IDENTITY', 'Your session is not ready yet. Please reload the page.');
    const target = reportTarget(ws, data);
    if (target.error) return target.error;

    const reporterId = ws.user.id;
    const netKey = ws.netKey || 'unknown';
    if (!reportBudgets.reporter.take(reporterId)) {
        return fail('REPORT_LIMIT', 'You have sent many reports in a short time. Please try again later.');
    }
    if (!reportBudgets.net.take(netKey)) {
        reportBudgets.reporter.refund(reporterId);
        return fail('REPORT_LIMIT', 'Many reports came from this network in a short time. Please try again later.');
    }

    const result = db.insertReport({
        ...target.row,
        reason: data.reason,
        note: cleanNote(data.note),
        reporter: db.reporterKey(reporterId),
        reporter_is_guest: ws.user.isGuest ? 1 : 0,
    });
    if (result.duplicate) {
        reportBudgets.reporter.refund(reporterId);
        reportBudgets.net.refund(netKey);
        return { ok: true, duplicate: true };
    }

    if (target.row.kind === 'room') refresh();
    const open = db.openReportCount(target.row.target_key);
    logger.info(`[Report] #${result.id} ${target.row.kind}/${data.reason}; open on this target: ${open.reports} from ${open.reporters}.${isHiddenFromLobby(target.row.room_id) ? ' Channel out of the lobby.' : ''}`);
    return { ok: true, duplicate: false };
}

/** Decides a report, or every open report about the same target (scope 'target'). */
function resolveReport(id, { status, resolution = null, scope = 'target' }) {
    const changed = db.resolveReports({ id, status, resolution, scope });
    refresh();
    return changed;
}

module.exports = {
    REPORT_REASONS,
    REPORT_KINDS,
    REPORT_NOTE_MAX,
    LOBBY_HIDE_WEIGHT,
    init,
    refresh,
    isBanned,
    bannedRefusal,
    isHiddenFromLobby,
    banUser,
    unbanUser,
    personBehind,
    nameFields,
    fileReport,
    resolveReport,
};
