// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Localhost-only HTTP admin API for ops tooling (consumed by cuevote-mcp,
// Phase 1b). It exposes live in-memory room state and moderation actions that
// the read-only DB layer cannot reach.
//
// SECURITY: disabled unless ADMIN_TOKEN is set; binds to 127.0.0.1 by default.
// NEVER proxy this port publicly. Every request must carry
//   Authorization: Bearer <ADMIN_TOKEN>
const http = require('http');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const logger = require('./logger');
const db = require('./db');
const dbAsync = require('./db-async');
const { eraseAccount } = require('./gdpr');
const moderation = require('./moderation');

function sendJson(res, code, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(code, { 'Content-Type': 'application/json' });
    res.end(body);
}

function readBody(req) {
    return new Promise((resolve) => {
        let data = '';
        req.on('data', (chunk) => {
            data += chunk;
            if (data.length > 1_000_000) req.destroy(); // 1 MB cap
        });
        req.on('end', () => {
            if (!data) return resolve({});
            try { resolve(JSON.parse(data)); } catch { resolve({}); }
        });
        req.on('error', () => resolve({}));
    });
}

function tokensMatch(provided, expected) {
    const a = Buffer.from(provided || '', 'utf8');
    const b = Buffer.from(expected || '', 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
}

// Drop the password hash from any room metadata before it leaves the process.
function safeMeta(meta) {
    if (!meta) return meta;
    const { password, ...rest } = meta;
    return { ...rest, is_protected: !!password };
}

// Strip per-user identifiers (voter ids, suggestedBy) from a track. Display
// fields (title/artist/score/suggestedByUsername) are kept for moderation.
function stripTrackPII(track) {
    if (!track || typeof track !== 'object') return track;
    const { voters, suggestedBy, ...rest } = track;
    return rest;
}

// Copy of a room's live or saved state with raw user ids scrubbed from every track
// collection — they don't need to leave the server even over localhost.
function sanitizeState(state) {
    if (!state || typeof state !== 'object') return state;
    const s = { ...state };
    if (Array.isArray(s.queue)) s.queue = s.queue.map(stripTrackPII);
    if (Array.isArray(s.history)) s.history = s.history.map(stripTrackPII);
    if (Array.isArray(s.pendingSuggestions)) s.pendingSuggestions = s.pendingSuggestions.map(stripTrackPII);
    if (s.currentTrack) s.currentTrack = stripTrackPII(s.currentTrack);
    return s;
}

function nowPlaying(room) {
    const t = room.state.currentTrack;
    return t ? { title: t.title, artist: t.artist, videoId: t.videoId } : null;
}

function listActiveRooms(rooms) {
    const list = [];
    for (const [id, room] of rooms.entries()) {
        list.push({
            id,
            name: room.name,
            listeners: room.clients.size,
            isPlaying: !!room.state.isPlaying,
            queueLength: (room.state.queue || []).length,
            pending: (room.state.pendingSuggestions || []).length,
            banned: (room.state.bannedVideos || []).length,
            isPublic: room.metadata.is_public === 1,
            nowPlaying: nowPlaying(room),
        });
    }
    return list;
}

function roomAction(room, action, body, _rooms, _roomId) {
    switch (action) {
        case 'skip':
            room.handleNextTrack();
            return { ok: true, action, nowPlaying: nowPlaying(room) };
        case 'pause': {
            const playing = !!body.playing;
            room.setPlayingByHand(playing);
            return { ok: true, action, isPlaying: playing };
        }
        case 'ban':
            if (!body.trackId) return { error: 'missing_trackId' };
            room.handleBanSuggestion({ trackId: body.trackId });
            return { ok: true, action, banned: (room.state.bannedVideos || []).length };
        case 'unban':
            if (!body.videoId) return { error: 'missing_videoId' };
            room.handleUnbanSong({ videoId: body.videoId });
            return { ok: true, action, banned: (room.state.bannedVideos || []).length };
        case 'approve':
            if (!body.trackId) return { error: 'missing_trackId' };
            room.handleApproveSuggestion({ trackId: body.trackId });
            return { ok: true, action, pending: (room.state.pendingSuggestions || []).length };
        case 'reject':
            if (!body.trackId) return { error: 'missing_trackId' };
            room.handleRejectSuggestion({ trackId: body.trackId });
            return { ok: true, action, pending: (room.state.pendingSuggestions || []).length };
        case 'remove':
            if (!body.trackId) return { error: 'missing_trackId' };
            room.handleDeleteSong({ trackId: body.trackId });
            return { ok: true, action, queueLength: (room.state.queue || []).length };
        case 'broadcast': {
            const message = String(body.message || '').slice(0, 500);
            if (!message) return { error: 'missing_message' };
            room.broadcast({ type: 'info', message });
            return { ok: true, action, delivered: room.clients.size };
        }
        default:
            return { error: 'unknown_action' };
    }
}

function deleteRoom(rooms, roomId) {
    const room = rooms.get(roomId);
    if (room) {
        room.deleted = true;
        try { room.broadcast(JSON.stringify({ type: 'ROOM_DELETED' })); } catch { /* ignore */ }
        setTimeout(() => {
            room.clients.forEach((c) => { try { c.close(); } catch { /* ignore */ } });
            room.clients.clear();
        }, 200);
        // Stop timers (and let destroy() checkpoint) while the row still exists,
        // so the deleteRoom below cleanly CASCADE-removes its room_state.
        try { room.destroy(); } catch { /* ignore */ }
    }
    const result = db.deleteRoom(roomId);
    if (room) rooms.delete(roomId);
    return { ok: true, dbChanges: result.changes, wasActive: !!room };
}

// Erases an account (or the traces of a guest id) as DELETE_ACCOUNT does
// (gdpr.eraseAccount). Null when nothing was there under that id: no account
// row and nothing about it in the database, and no open socket. Open reports
// about the person outlast the deletion until they are decided or their date;
// the answer names them, also when the account itself went earlier.
function gdprDelete({ rooms, clients, appleSignIn }, userId) {
    // Started without index.js's list of the sockets, as a test may start it,
    // this server can sign out none: `signedOut` is then null, not a count.
    if (!clients) logger.warn('[Admin][GDPR] Started without the open sockets: none signed out.');
    const erased = eraseAccount({ rooms, clients, appleSignIn }, userId);
    const { deleted, purge, signedOut, reportsKept, reportsKeptUntil } = erased;
    if (!erased.found && !reportsKept && !signedOut) {
        logger.info('[Admin][GDPR] Nothing stored under the id (redacted); nothing deleted.');
        return null;
    }
    logger.info(`[Admin][GDPR] Deleted user (redacted). Rooms destroyed: ${purge.destroyedRooms.length}, scrubbed: ${purge.scrubbedRooms}, sockets signed out: ${signedOut}. Open reports about them kept: ${reportsKept}.`);
    // dbDeleted, destroyedRooms, scrubbedRooms and the kept reports are what
    // the operator tool prints; `deleted` counts the rows per kind.
    return {
        ok: true,
        dbDeleted: erased.found,
        deleted,
        signedOut,
        reportsKept,
        reportsKeptUntil,
        destroyedRooms: purge.destroyedRooms.length,
        scrubbedRooms: purge.scrubbedRooms,
    };
}

// ---- Reports and bans (operator moderation)

const REPORT_LIST_STATUSES = new Set(['open', 'resolved', 'dismissed', 'all']);
const DECISIONS = new Set(['resolved', 'dismissed']);
const TEXT_MAX = 500;

// A path segment as the MCP sends it (encodeURIComponent); guest ids carry a colon.
function segment(raw) {
    try { return decodeURIComponent(raw || ''); } catch { return ''; }
}

function shortText(value) {
    if (value === undefined || value === null || value === '') return null;
    return String(value).slice(0, TEXT_MAX);
}

// One report with what the operator needs to decide: how many reports and
// reporters there are on the same target and their pseudonyms, whether the
// person is banned (or their next account will be), and whether the channel is
// out of the lobby. A reporter
// is only ever a pseudonym (R-…, db.listReports): the same person gets the
// same one on every report, so the operator sees who keeps coming back
// without learning who it is.
function reportView(report) {
    const open = db.openReportCount(report.target_key);
    return {
        report,
        openOnTarget: open,
        openReporters: db.openReporterTags(report.target_key),
        targetBanned: report.target_user ? moderation.hasBan(report.target_user) : false,
        hiddenFromLobby: report.room_id ? moderation.isHiddenFromLobby(report.room_id) : false,
    };
}

function resolveReport(reportId, body) {
    const report = db.getReport(reportId);
    if (!report) return { status: 404, json: { error: 'report_not_found' } };
    const status = body.status;
    if (!DECISIONS.has(status)) return { status: 400, json: { error: 'invalid_status', message: "status must be 'resolved' or 'dismissed'" } };
    const scope = body.scope === 'report' ? 'report' : 'target';
    const changed = moderation.resolveReport(reportId, { status, resolution: shortText(body.resolution), scope });
    return { status: 200, json: { ok: true, changed, scope } };
}

// Bans the person a report is about: the suggester for an entry or a person,
// the owner for a channel. Unless resolve is false, every open report on the
// same target is closed as resolved.
function banFromReport(reportId, body) {
    const report = db.getReport(reportId);
    if (!report) return { status: 404, json: { error: 'report_not_found' } };
    if (!report.target_user) {
        return { status: 409, json: { error: 'no_person', message: 'Nobody stands behind this report: the Auto-DJ, or an account deleted before the report.' } };
    }
    const reason = shortText(body.reason) || `report #${reportId}: ${report.reason}`;
    const result = moderation.banUser(report.target_user, { reason, reportId });
    if (!result.ok) return { status: 404, json: { error: 'unknown_person', message: result.message } };
    let resolved = 0;
    if (body.resolve !== false) {
        resolved = moderation.resolveReport(reportId, { status: 'resolved', resolution: shortText(body.resolution) || 'banned', scope: 'target' });
    }
    return { status: 200, json: { ...result, resolved, userId: report.target_user, person: report.target_tag } };
}

// Mint a short-lived CueVote session for a user — used by the remote DJ MCP to
// open a WS connection AS that user after it has authenticated them via OAuth.
// `approvedAt` (seconds) is when the person approved that AI. An account made
// later is another one, also when the same person signed in again after
// deleting the first, and is answered like none at all. Without the time (an
// MCP process from before it was sent), any account does.
function mintSession(userId, approvedAt) {
    const user = db.getUser(userId);
    if (!user || (approvedAt !== undefined && !(user.created_at <= approvedAt))) return { error: 'user_not_found' };
    // A banned person's AI cannot act for them either.
    if (moderation.isBanned(userId)) return { error: 'user_banned' };
    const token = crypto.randomBytes(32).toString('hex');
    const ttl = parseInt(process.env.MCP_SESSION_TTL || '3600', 10);
    const expiresAt = Math.floor(Date.now() / 1000) + ttl;
    db.createSession(token, userId, expiresAt);
    return { ok: true, token, expiresAt };
}

async function handle(req, res, { rooms, clients, appleSignIn }, secrets) {
    const url = new URL(req.url, 'http://localhost');
    const parts = url.pathname.split('/').filter(Boolean); // e.g. ['admin','rooms','id','skip']
    const M = req.method;
    const auth = req.headers['authorization'] || '';
    const provided = auth.startsWith('Bearer ') ? auth.slice(7) : '';

    // Internal API for the remote DJ MCP — gated by MCP_SESSION_SECRET (a narrower
    // secret than ADMIN_TOKEN, so the public DJ service never holds admin power).
    if (parts[0] === 'internal') {
        if (!secrets.mcpSecret) return sendJson(res, 404, { error: 'not_found' });
        if (!tokensMatch(provided, secrets.mcpSecret)) return sendJson(res, 401, { error: 'unauthorized' });
        if (parts[1] === 'mint-session' && M === 'POST') {
            const body = await readBody(req);
            const userId = body && body.userId ? String(body.userId) : '';
            if (!userId) return sendJson(res, 400, { error: 'missing_userId' });
            const result = mintSession(userId, body.approvedAt);
            const status = !result.error ? 200 : result.error === 'user_banned' ? 403 : 404;
            return sendJson(res, status, result);
        }
        return sendJson(res, 404, { error: 'not_found' });
    }

    // Admin (ops) routes — gated by ADMIN_TOKEN (timing-safe).
    if (parts[0] !== 'admin') return sendJson(res, 404, { error: 'not_found' });
    if (!secrets.adminToken) return sendJson(res, 404, { error: 'not_found' });
    if (!tokensMatch(provided, secrets.adminToken)) return sendJson(res, 401, { error: 'unauthorized' });

    // GET /admin/health
    if (parts[1] === 'health' && M === 'GET') {
        return sendJson(res, 200, { status: 'ok', activeRooms: rooms.size });
    }

    // /admin/rooms ...
    if (parts[1] === 'rooms') {
        // GET /admin/rooms  → live, in-memory rooms
        if (parts.length === 2 && M === 'GET') {
            return sendJson(res, 200, { rooms: listActiveRooms(rooms) });
        }
        const roomId = parts[2];
        if (!roomId) return sendJson(res, 404, { error: 'not_found' });

        // DELETE /admin/rooms/:id
        if (parts.length === 3 && M === 'DELETE') {
            try { return sendJson(res, 200, deleteRoom(rooms, roomId)); }
            catch (e) { return sendJson(res, 500, { error: 'delete_failed', message: e.message }); }
        }

        // GET /admin/rooms/:id → true live state, or persisted snapshot fallback
        if (parts.length === 3 && M === 'GET') {
            const room = rooms.get(roomId);
            if (room) {
                return sendJson(res, 200, {
                    active: true,
                    listeners: room.clients.size,
                    metadata: safeMeta(room.metadata),
                    state: sanitizeState(room.state),
                });
            }
            const meta = db.getRoom(roomId);
            if (!meta) return sendJson(res, 404, { error: 'room_not_found' });
            return sendJson(res, 200, {
                active: false,
                metadata: safeMeta(meta),
                snapshot: sanitizeState(db.loadRoomState(roomId)),
            });
        }

        // POST /admin/rooms/:id/:action → live moderation
        if (parts.length === 4 && M === 'POST') {
            const room = rooms.get(roomId);
            if (!room) {
                return sendJson(res, 409, {
                    error: 'room_not_active',
                    message: 'Room is not loaded in memory; live actions require an active room.',
                });
            }
            const body = await readBody(req);
            const result = roomAction(room, parts[3], body, rooms, roomId);
            return sendJson(res, result.error ? 400 : 200, result);
        }
    }

    // /admin/reports ...
    if (parts[1] === 'reports') {
        // GET /admin/reports?status=open|resolved|dismissed|all&limit=N&offset=N
        // `total` counts the whole status, `unverified` those of it from guests
        // and accounts younger than a week.
        if (parts.length === 2 && M === 'GET') {
            const status = url.searchParams.get('status') || 'open';
            if (!REPORT_LIST_STATUSES.has(status)) return sendJson(res, 400, { error: 'invalid_status' });
            const limit = parseInt(url.searchParams.get('limit') || '50', 10);
            const offset = parseInt(url.searchParams.get('offset') || '0', 10);
            return sendJson(res, 200, { reports: db.listReports({ status, limit, offset }), ...db.countReports(status) });
        }
        // POST /admin/reports/dismiss-unverified {resolution?}: closes every
        // open report of guests and new accounts, for after a flood.
        if (parts.length === 3 && parts[2] === 'dismiss-unverified' && M === 'POST') {
            const body = await readBody(req);
            return sendJson(res, 200, { ok: true, dismissed: moderation.dismissUnverifiedReports({ resolution: shortText(body.resolution) }) });
        }
        const reportId = /^\d{1,12}$/.test(parts[2] || '') ? Number(parts[2]) : null;
        if (!reportId) return sendJson(res, 404, { error: 'not_found' });

        // GET /admin/reports/:id
        if (parts.length === 3 && M === 'GET') {
            const report = db.getReport(reportId);
            if (!report) return sendJson(res, 404, { error: 'report_not_found' });
            return sendJson(res, 200, reportView(report));
        }
        // POST /admin/reports/:id/resolve {status, resolution?, scope?}
        if (parts.length === 4 && parts[3] === 'resolve' && M === 'POST') {
            const result = resolveReport(reportId, await readBody(req));
            return sendJson(res, result.status, result.json);
        }
        // POST /admin/reports/:id/ban {reason?, resolution?, resolve?}
        if (parts.length === 4 && parts[3] === 'ban' && M === 'POST') {
            const result = banFromReport(reportId, await readBody(req));
            return sendJson(res, result.status, result.json);
        }
        return sendJson(res, 404, { error: 'not_found' });
    }

    // GET /admin/bans, each with the person's pseudonym (P-…) as reports show it.
    if (parts[1] === 'bans' && parts.length === 2 && M === 'GET') {
        return sendJson(res, 200, { bans: db.listBans().map((b) => ({ ...b, user_tag: db.personTag(b.user_id) })) });
    }

    // GET /admin/ban-markers: bans kept after the account was deleted, as a
    // keyed hash of the sign-in identity only.
    if (parts[1] === 'ban-markers' && parts.length === 2 && M === 'GET') {
        return sendJson(res, 200, { markers: db.listBanMarkers() });
    }

    // DELETE /admin/ban-markers/:hash lifts one.
    if (parts[1] === 'ban-markers' && parts.length === 3 && M === 'DELETE') {
        const hash = segment(parts[2]);
        if (!hash || hash.length > 100) return sendJson(res, 400, { error: 'missing_marker' });
        return sendJson(res, 200, { ok: true, lifted: db.removeBanMarker(hash) > 0 });
    }

    // POST /admin/users/:id/ban {reason?, reportId?} and /unban. 404 for a ban
    // on an id that nobody has (moderation.banUser).
    if (parts[1] === 'users' && parts.length === 4 && (parts[3] === 'ban' || parts[3] === 'unban') && M === 'POST') {
        const userId = segment(parts[2]);
        if (!userId || userId.length > 200) return sendJson(res, 400, { error: 'missing_user' });
        if (parts[3] === 'unban') return sendJson(res, 200, moderation.unbanUser(userId));
        const body = await readBody(req);
        const reportId = Number.isSafeInteger(body.reportId) && body.reportId > 0 ? body.reportId : null;
        const result = moderation.banUser(userId, { reason: shortText(body.reason), reportId });
        if (!result.ok) return sendJson(res, 404, { error: 'unknown_person', message: result.message });
        return sendJson(res, 200, { ...result, person: db.personTag(userId) });
    }

    // POST /admin/accounts/find-by-email {email}: every account an address
    // belongs to, for a request about a person's data (db.findAccountsByEmail).
    // The address comes in the body, never in the URL, and is not logged.
    if (parts[1] === 'accounts' && parts.length === 3 && parts[2] === 'find-by-email' && M === 'POST') {
        const body = await readBody(req);
        const email = typeof body.email === 'string' ? body.email.trim() : '';
        if (!email || email.length > 320 || !email.includes('@')) return sendJson(res, 400, { error: 'invalid_email' });
        const accounts = db.findAccountsByEmail(email);
        logger.info(`[Admin] Address search: ${accounts.length} account(s) found.`);
        return sendJson(res, 200, { accounts });
    }

    // POST /admin/users/:id/gdpr-delete; 404 when nothing is stored under the id.
    if (parts[1] === 'users' && parts.length === 4 && parts[3] === 'gdpr-delete' && M === 'POST') {
        const userId = segment(parts[2]);
        if (!userId || userId.length > 200) return sendJson(res, 400, { error: 'missing_user' });
        try {
            const result = gdprDelete({ rooms, clients, appleSignIn }, userId);
            if (!result) return sendJson(res, 404, { error: 'user_not_found' });
            return sendJson(res, 200, result);
        } catch (e) { return sendJson(res, 500, { error: 'gdpr_delete_failed', message: e.message }); }
    }

    // POST /admin/maintenance/:task
    if (parts[1] === 'maintenance' && M === 'POST') {
        const task = parts[2];
        if (task === 'cleanup') {
            dbAsync.runDailyCleanup();
            return sendJson(res, 200, { ok: true, task: 'cleanup', note: 'dispatched to async worker' });
        }
        if (task === 'backup') {
            const body = await readBody(req);
            const backupsDir = path.resolve('./backups');
            // Constrain to the backups dir: strip any directory component from a
            // caller-supplied name so it can't traverse out (e.g. ../../public).
            const name = body.dest ? path.basename(String(body.dest)) : `admin-backup-${Date.now()}.db`;
            const dest = path.join(backupsDir, name);
            try {
                fs.mkdirSync(backupsDir, { recursive: true });
                await db.backup(dest);
                return sendJson(res, 200, { ok: true, dest });
            } catch (e) {
                return sendJson(res, 500, { error: 'backup_failed', message: e.message });
            }
        }
        return sendJson(res, 404, { error: 'unknown_task' });
    }

    return sendJson(res, 404, { error: 'not_found' });
}

/**
 * Start the admin HTTP server. No-op (returns null) unless ADMIN_TOKEN is set,
 * so existing deployments are unaffected until they opt in. `clients` are the
 * server's sockets, each until it has closed (index.js): a GDPR deletion signs
 * the account out of them. Without them, it signs out none and says so
 * (gdprDelete).
 * `appleSignIn` (apple-sign-in.js) ends CueVote's access at Apple for an
 * account that signed in with Apple.
 */
function start({ rooms, clients = null, appleSignIn = null }) {
    const adminToken = process.env.ADMIN_TOKEN || '';
    const mcpSecret = process.env.MCP_SESSION_SECRET || '';
    if (!adminToken && !mcpSecret) {
        logger.info('[Admin] Neither ADMIN_TOKEN nor MCP_SESSION_SECRET set — internal API disabled.');
        return null;
    }
    if (adminToken && adminToken.length < 16) {
        logger.warn('[Admin] ADMIN_TOKEN is shorter than 16 chars — use a strong random token.');
    }
    if (mcpSecret && mcpSecret.length < 16) {
        logger.warn('[Admin] MCP_SESSION_SECRET is shorter than 16 chars — use a strong random token.');
    }
    const port = parseInt(process.env.ADMIN_PORT || '8081', 10);
    const host = process.env.ADMIN_HOST || '127.0.0.1';
    if (host !== '127.0.0.1' && host !== '::1' && host !== 'localhost') {
        logger.warn(`[Admin] Binding to non-loopback host "${host}". This internal API must never be publicly reachable — ensure a firewall restricts this port.`);
    }

    const server = http.createServer((req, res) => {
        handle(req, res, { rooms, clients, appleSignIn }, { adminToken, mcpSecret }).catch((err) => {
            logger.error('[Admin] handler error:', err);
            try { sendJson(res, 500, { error: 'internal_error' }); } catch { /* ignore */ }
        });
    });
    server.on('error', (err) => logger.error('[Admin] server error:', err));
    server.listen(port, host, () => {
        logger.info(`[Admin] Internal API on http://${host}:${port} (localhost only; admin=${adminToken ? 'on' : 'off'}, mint=${mcpSecret ? 'on' : 'off'})`);
    });
    return server;
}

module.exports = { start };
