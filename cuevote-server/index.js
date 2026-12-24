// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
require('dotenv').config();
const logger = require('./logger');
logger.info("Server starting...");
process.on('uncaughtException', (error) => {
    logger.error('Uncaught Exception:', error);
    // In production, crash so the process manager can restart cleanly.
    if (process.env.NODE_ENV === 'production') {
        try {
            setTimeout(() => process.exit(1), 100);
        } catch {
            process.exit(1);
        }
    }
});

const http = require("http");
const WebSocket = require("ws");
const crypto = require("crypto");
const { slugify } = require('transliteration');
const db = require('./db');
const dbAsync = require('./db-async');
const gdpr = require('./gdpr');
const guest = require('./guest');
const roomPassword = require('./room-password');
const adminApi = require('./admin');
const appleMusic = require('./apple-music');
const backupScheduler = require('./backup_scheduler');
backupScheduler.start();

// Ensure global fetch is available (Node 18+ or polyfilled).
if (typeof fetch !== 'function') {
    logger.error('[Startup] global.fetch is not available. Require Node.js 18+ or a fetch polyfill.');
    process.exit(1);
}

function redactForLog(value) {
    if (value === undefined || value === null || value === '') return '[REDACTED]';
    return '[REDACTED]';
}

const ALLOWED_ORIGINS = process.env.ALLOWED_ORIGINS
    ? process.env.ALLOWED_ORIGINS.split(',').map(o => o.trim())
    : [];

// MusicKit developer tokens; off (404) unless APPLE_MUSIC_* is configured.
const appleMusicTokens = appleMusic.setup({ allowedOrigins: ALLOWED_ORIGINS, logger });

const server = http.createServer((req, res) => {
    if (req.url === '/health' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok' }));
        return;
    }
    // RFC 9116 security contact. Expires is computed per request (~10 months out,
    // always < 1 year), so it never lapses regardless of deploy cadence or uptime.
    // GET and HEAD both answer (HEAD returns the headers only), like a static file.
    if ((req.method === 'GET' || req.method === 'HEAD') && req.url === '/.well-known/security.txt') {
        const expires = new Date(Date.now() + 300 * 24 * 60 * 60 * 1000).toISOString();
        const body =
            'Contact: mailto:security@cuevote.com\n' +
            'Expires: ' + expires + '\n' +
            'Preferred-Languages: en\n' +
            'Canonical: https://cuevote.com/.well-known/security.txt\n' +
            'Policy: https://github.com/zienert/cuevote/blob/main/SECURITY.md\n';
        res.writeHead(200, {
            'Content-Type': 'text/plain; charset=utf-8',
            'Content-Length': Buffer.byteLength(body),
            'Cache-Control': 'public, max-age=86400',
        });
        res.end(req.method === 'HEAD' ? undefined : body);
        return;
    }
    if (req.url.split('?')[0] === appleMusic.DEVELOPER_TOKEN_PATH) {
        appleMusicTokens.handleRequest(req, res);
        return;
    }
    res.writeHead(404);
    res.end();
});

const wss = new WebSocket.Server({
    server,
    perMessageDeflate: false,
    maxPayload: 64 * 1024, // 64 KB — prevents DoS via oversized messages
    verifyClient: (info, cb) => {
        if (ALLOWED_ORIGINS.length === 0) {
            if (process.env.NODE_ENV === 'production') {
                logger.error('[Security] No ALLOWED_ORIGINS configured in production. Rejecting connection.');
                return cb(false, 503, 'Origin configuration required');
            }
            return cb(true);
        }

        const origin = info.origin;
        if (ALLOWED_ORIGINS.includes(origin)) {
            return cb(true);
        }

        logger.info(`[Security] Blocked connection from unauthorized origin: ${origin}`);
        return cb(false, 403, 'Forbidden');
    }
});
wss.on('error', (err) => {
    logger.error('[WSS] WebSocket server error:', err);
});

server.listen(process.env.PORT || 8080, '0.0.0.0');

const YOUTUBE_API_KEY = process.env.YOUTUBE_API_KEY;
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const GOOGLE_IOS_CLIENT_ID = process.env.GOOGLE_IOS_CLIENT_ID;
const VALID_GOOGLE_CLIENT_IDS = [GOOGLE_CLIENT_ID, GOOGLE_IOS_CLIENT_ID].filter(Boolean);

async function verifyGoogleToken(token) {
    try {
        const tokenInfoRes = await fetch(
            `https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(token)}`
        );
        if (!tokenInfoRes.ok) {
            throw new Error('Invalid or expired access token');
        }
        const tokenInfo = await tokenInfoRes.json();
        if (!VALID_GOOGLE_CLIENT_IDS.includes(tokenInfo.aud)) {
            throw new Error('Token was not issued for this application');
        }

        const response = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
            headers: { Authorization: `Bearer ${token}` }
        });

        if (!response.ok) {
            throw new Error('Failed to fetch user info');
        }

        const data = await response.json();
        return data;
    } catch (error) {
        logger.error("Token verification failed:", error);
        throw error;
    }
}

const Room = require('./Room');
const schemas = require('./schemas');
const { createAppleCatalog } = require('./apple-catalog');
const { createYouTubeQuota } = require('./youtube-quota');
const { readsNothing } = require('./unread');

// The day's YouTube searches and units, kept in the database so a restart
// does not start the day's count from zero. Set the two only if Google granted
// more than the defaults (100 searches, 10,000 units a day).
const positiveInt = (value) => {
    const n = Number(value);
    return Number.isInteger(n) && n > 0 ? n : undefined;
};
const youtubeQuota = createYouTubeQuota({
    searchCalls: positiveInt(process.env.YOUTUBE_SEARCH_DAILY_CALLS),
    dailyUnits: positiveInt(process.env.YOUTUBE_DAILY_UNITS),
    load: () => JSON.parse(db.getConfig('youtube_quota_day') || 'null'),
    save: (day) => db.setConfig('youtube_quota_day', JSON.stringify(day)),
    onLimit: (kind, used) => logger.warn({ event: 'youtube_quota_reached', kind, used }, '[YouTube] Daily quota reached until midnight Pacific Time'),
});
Room.setYouTubeQuota(youtubeQuota);
setInterval(() => youtubeQuota.prune(), 60 * 1000).unref();

// Apple rooms resolve suggestions in Apple's catalog with a server-only token.
if (appleMusicTokens.enabled) {
    Room.setAppleCatalog(createAppleCatalog({ getToken: appleMusicTokens.getServerToken }));
}

// Room Manager
const rooms = new Map();

// Default rooms removed

// Initialize system user (rooms are loaded on-demand via JOIN_ROOM)
function loadRooms() {
    try {
        db.upsertUser({
            id: 'system',
            email: 'system@cuevote.com',
            name: 'System',
            picture: ''
        });
    } catch (e) { logger.error("System user init failed", e); }
}

loadRooms();

// The room a JOIN_ROOM names, loaded or asleep in the DB, as far as the join
// needs it before letting anyone in, or null. Ids match in any case, for typed
// links. Throws when the database cannot answer.
function readRoom(roomId) {
    const loaded = rooms.get(roomId) || rooms.get(roomId.toLowerCase()) || rooms.get(roomId.toUpperCase());
    if (loaded) return { id: loaded.id, ownerId: loaded.metadata.owner_id, passwordHash: loaded.metadata.password };
    const row = db.getRoom(roomId) || db.getRoom(roomId.toLowerCase()) || db.getRoom(roomId.toUpperCase());
    return row ? { id: row.id, ownerId: row.owner_id, passwordHash: row.password } : null;
}

// Loads a sleeping room so it runs again: its timer starts and a queue saved
// while playing plays on. Only for someone who is let in. Null if it is gone.
// Throws when the database cannot answer: the room then stays asleep, with all
// it saved.
function wakeRoom(roomId) {
    const row = db.getRoom(roomId);
    if (!row) return null;
    logger.info(`Waking up idle room: ${row.name} (${row.id})`);
    const room = new Room(row.id, row.name, YOUTUBE_API_KEY, row);
    rooms.set(row.id, room);
    // Whoever wakes it during a block of its programme hears at once where the
    // block is by now, not a second later: the state it saved is older.
    room.tickProgramme();
    return room;
}

const clients = new Set();

// Localhost-only admin API for ops tooling (no-op unless ADMIN_TOKEN is set).
// Its GDPR deletion signs the account out of every socket of the server
// (gdpr.js): wss.clients, not `clients`. The sweep below takes a socket out of
// `clients` while it is still closing, and until it has closed, what it sends
// is still handled.
adminApi.start({ rooms, clients: wss.clients });

// A socket that was a guest and has just signed in: hand its votes to the
// account. Guest ids never appear in `users`, so nothing else would ever
// reconcile them, and the queue would show the person's own votes as somebody
// else's while letting them vote again.
function adoptGuestIdentity(ws, previousIdentity) {
    if (!guest.isGuestUser(previousIdentity)) return;
    if (!ws.user || ws.user.id === previousIdentity.id) return;
    ws.guestToken = undefined;
    if (!ws.roomId || !rooms.has(ws.roomId)) return;
    try {
        rooms.get(ws.roomId).mergeIdentity(previousIdentity.id, ws.user.id, ws.user.name);
    } catch (e) {
        logger.error({ err: e }, '[Identity] Failed to merge a guest identity into an account');
    }
}

// The line under a channel's name in the lobby, which everybody reads, also
// without an account: "Hosted by <name>", from the host's account. The client
// puts it in the reader's language.
function hostLine(user) {
    const name = [...(user.name || '').trim()].slice(0, 100).join('');
    return name ? `Hosted by ${name}` : null;
}

// Room passwords (room-password.js). Wrong ones count per device and per room,
// never per network, and right ones do not count. bcrypt runs asynchronously,
// at most two at a time. Every minute the guard forgets what it no longer
// needs, also the right passwords of rooms that are gone or have another
// password now. A room the database cannot answer for just then is kept.
const roomPasswords = roomPassword.createRoomPasswordGuard();
setInterval(() => roomPasswords.prune((roomId) => readRoom(roomId)?.passwordHash ?? null), 60 * 1000).unref();
let passwordBusyLoggedAt = 0;

// Someone in a password room under the identity their socket has now (just
// joined, signed in, or a guest again after signing out): their next reconnect
// gets in at once, also while somebody is guessing at the room. Only for a
// socket that got in with the password: the owner needs none, and whoever uses
// that page after the owner signs out has not shown that they know it.
function rememberInside(ws) {
    const room = rooms.get(ws.roomId);
    if (!ws.user || !ws.gotInWith || ws.gotInWith !== room?.metadata.password || !room.clients.has(ws)) return;
    roomPasswords.rememberInside(room.id, ws.gotInWith, ws.user.id);
}

// Whether this socket may stay in its room when it signs out: the room has no
// password, or the socket got in with it (rememberInside).
function staysSignedOut(ws, room) {
    return !room.metadata.password || ws.gotInWith === room.metadata.password;
}

// Logs a refused room password attempt, never the password: each wrong one,
// but not one that was known to be wrong, and a run of attempts over a budget
// once, so a script hammering the limit cannot flood the log. `clientId` is
// also in nginx's access log, next to the address.
function logPasswordRefusal(ws, roomId, check) {
    if (check.reason === 'wrong') {
        if (!check.again) logger.warn({ event: 'room_password_wrong', roomId, clientId: ws.id }, '[JoinRoom] Wrong room password');
    } else if (check.reason === 'limited' && check.firstDenial) {
        logger.warn(
            { event: 'room_password_limited', scope: 'device', roomId, clientId: ws.id, retryAfter: check.retryAfter },
            '[JoinRoom] Too many wrong room passwords from one device'
        );
    } else if (check.reason === 'crowded' && check.firstDenial) {
        logger.warn(
            { event: 'room_password_limited', scope: 'room', roomId, retryAfter: check.retryAfter },
            '[JoinRoom] Too many wrong passwords for one room: somebody may be guessing'
        );
    } else if (check.reason === 'busy' && Date.now() - passwordBusyLoggedAt > 60 * 1000) {
        passwordBusyLoggedAt = Date.now();
        logger.warn({ event: 'room_password_busy' }, '[JoinRoom] Too many room password checks waiting');
    }
}

// What the client is told when its password attempt was refused.
function passwordRefusal(check) {
    if (check.reason === 'wrong') {
        return { type: "error", code: "PASSWORD_REQUIRED", message: "Password required" };
    }
    const seconds = check.retryAfter === 1 ? '1 second' : `${check.retryAfter} seconds`;
    if (check.reason === 'limited') {
        return {
            type: "error",
            code: "RATE_LIMITED",
            retryAfter: check.retryAfter,
            message: `Too many password attempts. Please try again in ${seconds}.`
        };
    }
    // 'crowded' and 'busy' are not about this guest: the app waits and sends
    // the join again by itself.
    return {
        type: "error",
        code: "SERVER_BUSY",
        retryAfter: check.retryAfter,
        message: `Many people are entering passwords right now. Please try again in ${seconds}.`
    };
}

// Answers a join when the database could not give its room. That is no word of
// a deleted room: the page sends the join again by itself (useJoinRetry).
function roomUnread(ws, roomId, err) {
    logger.error({ err, roomId }, '[JoinRoom] Reading the room failed');
    ws.send(JSON.stringify({
        type: "error",
        code: "SERVER_BUSY",
        roomId,
        retryAfter: 1,
        message: "The channel could not be loaded. Please try again in a moment."
    }));
}

// Closes a socket when the database could not say who it is. Left open, it
// would go on as a stranger: a host without rights in their own channel, a
// guest whose votes are refused. The page connects again by itself, later each
// time, and sends everything anew.
function identityUnread(ws, err) {
    logger.error({ err }, `[Session] Reading the identity failed (clientId: ${ws.id})`);
    ws.turnedAway = true;
    ws.close(1013, 'Try again later');
}

// Ends a session. If the database refuses, again half a minute later: the page
// has dropped the token already, and it would stay valid for up to 24 hours.
function endSession(token) {
    try {
        db.deleteSession(token);
    } catch (err) {
        logger.error({ err }, '[Logout] Ending the session failed, trying again later');
        setTimeout(() => endSession(token), 30 * 1000).unref();
    }
}

// Cuts off a socket that asks on and on and reads none of its answers.
function cutOffUnread(ws) {
    if (!readsNothing(ws)) return false;
    if (ws.readyState === WebSocket.OPEN) {
        logger.warn(`[Security] Cutting off a client that reads none of its answers (id: ${ws.id})`);
        ws.terminate();
    }
    return true;
}

logger.info("WebSocket server started on port", process.env.PORT || 8080);

wss.on("connection", (ws, req) => {
    // Nothing is counted per address, sockets included: the guests of one
    // venue, hundreds of them, share its network and its public address.
    ws.joinSeq = 0; // numbers this socket's JOIN_ROOMs; the latest one wins

    // Country of the connection as Cloudflare sees it ("XX" unknown, "T1" Tor).
    // Only ever a default: the storefront of the owner's own Apple room until
    // their player reports the account's (Room.addClient).
    const cfCountry = typeof req.headers['cf-ipcountry'] === 'string' ? req.headers['cf-ipcountry'].trim().toLowerCase() : '';
    ws.country = /^[a-z]{2}$/.test(cfCountry) && cfCountry !== 'xx' ? cfCountry : null;

    // Parse Client ID
    const urlParams = new URLSearchParams(req.url.split('?')[1]);
    const clientId = urlParams.get('clientId');

    if (clientId) {
        ws.id = clientId;
        for (const existing of clients) {
            if (existing.id === clientId && existing !== ws) {
                logger.info(`[Reconnect] Evicting stale socket for clientId: ${clientId}`);
                if (existing.roomId) {
                    ws.lastRoomId = existing.roomId;
                    if (rooms.has(existing.roomId)) {
                        rooms.get(existing.roomId).removeClient(existing);
                    }
                }
                // Do NOT inherit existing.user — clientId travels in URL params
                // (referers, access logs, browser history) and is therefore not
                // an auth factor. The client re-sends RESUME_SESSION with the
                // session token on every reconnect (WebSocketProvider.jsx),
                // which is the only path that should set ws.user.
                clients.delete(existing);
                existing.terminate();
            }
        }
    } else {
        ws.id = crypto.randomUUID();
    }

    logger.info(`Client connected (id: ${ws.id})`);

    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });

    ws._msgCount = 0;
    ws._msgWindowStart = Date.now();

    clients.add(ws);

    // Default Join (Lobby or specific room)
    // REMOVED: Do not auto-join "synthwave". Wait for explicit JOIN_ROOM.
    /*
    const defaultRoomId = "synthwave";
    const room = rooms.get(defaultRoomId);
    if (room) {
        ws.roomId = defaultRoomId;
        room.addClient(ws);
    }
    */

    // ws answers pings of the protocol by itself. No page sends any, so whoever
    // sends more than 60 in 10 seconds only keeps the server busy.
    let pings = 0;
    let pingsSince = 0;
    ws.on("ping", () => {
        if (ws.readyState !== WebSocket.OPEN || cutOffUnread(ws)) return;
        const now = Date.now();
        if (now - pingsSince > 10000) {
            pings = 0;
            pingsSince = now;
        }
        if (++pings <= 60) return;
        logger.warn(`[Security] Cutting off a client that floods the server with pings (id: ${ws.id})`);
        ws.terminate();
    });

    ws.on("message", async (message) => {
        try {
            // What a page sent right behind its session is not read either.
            if (ws.turnedAway || cutOffUnread(ws)) return;

            // Per-message rate limit: 60 messages per 10 seconds per socket
            const now = Date.now();
            if (now - ws._msgWindowStart > 10000) {
                ws._msgCount = 0;
                ws._msgWindowStart = now;
            }
            ws._msgCount++;
            if (ws._msgCount > 60) {
                ws.send(JSON.stringify({ type: "error", message: "Rate limit exceeded. Please slow down." }));
                return;
            }

            const raw = JSON.parse(message);
            const envelopeResult = schemas.WebSocketMessage.safeParse(raw);
            if (!envelopeResult.success) {
                ws.send(JSON.stringify({ type: "error", message: "Invalid message format." }));
                return;
            }
            const parsedMessage = envelopeResult.data;
            const msgId = parsedMessage.msgId;

            const sendAck = () => {
                if (msgId && ws.readyState === 1) {
                    ws.send(JSON.stringify({ type: "ACK", msgId }));
                }
            };

            // Handle Global Messages (Auth, Routing)
            switch (parsedMessage.type) {
                case "LOGIN": {
                    const loginResult = schemas.LoginPayload.safeParse(parsedMessage.payload);
                    if (!loginResult.success) {
                        ws.send(JSON.stringify({ type: "error", message: "Invalid login payload." }));
                        return;
                    }
                    sendAck();
                    const { token } = loginResult.data;
                        logger.info("[LOGIN TRACE] Processing login request...");
                        const signIn = gdpr.watchSignIn();
                        try {
                            const payload = await verifyGoogleToken(token);
                            logger.info(`[LOGIN TRACE] Token verified for Google Subject: ${redactForLog(payload.sub)}`);
                            // Whoever has gone meanwhile gets no account and no
                            // session, and an account deleted meanwhile does not
                            // come back.
                            if (ws.readyState !== WebSocket.OPEN) return;
                            if (signIn.erased(payload.sub)) throw new Error('The account was deleted during the sign-in');

                        const userData = {
                            id: payload.sub,
                            email: payload.email,
                            name: payload.name,
                            picture: payload.picture
                        };

                        // Generate Session Token
                        const sessionToken = crypto.randomBytes(32).toString('hex');
                        const expiresAt = Math.floor(Date.now() / 1000) + (24 * 60 * 60); // 24 hours

                        // Atomic: upsert user + create session in one transaction
                        logger.info("[LOGIN TRACE] Creating user and session...");
                        const previousIdentity = ws.user;
                        try {
                            ws.user = db.loginUser(userData, sessionToken, expiresAt);
                            logger.info("[LOGIN TRACE] Login transaction successful.");
                        } catch (dbErr) {
                            logger.error("[LOGIN CRITICAL] Login transaction failed:", dbErr);
                            throw dbErr;
                        }

                        logger.info("[LOGIN TRACE] Sending LOGIN_SUCCESS");
                        ws.send(JSON.stringify({
                            type: "LOGIN_SUCCESS",
                            payload: { user: ws.user, sessionToken }
                        }));
                        // Carry the guest's votes over to the account, so signing
                        // in mid-party neither loses them nor lets the same person
                        // vote a second time on a track they already voted on.
                        adoptGuestIdentity(ws, previousIdentity);
                        rememberInside(ws);
                        // The room state this socket already holds was built for
                        // a guest, so it carries no myVote. Re-send it now that we
                        // know who they are.
                        if (ws.roomId && rooms.has(ws.roomId)) rooms.get(ws.roomId).sendStateTo(ws);
                    } catch (e) {
                        logger.error("[LOGIN FAILURE] Error Details:", e);
                        ws.send(JSON.stringify({ type: "error", message: "Login failed. Please try again." }));
                    } finally {
                        signIn.done();
                    }
                    return;
                }
                case "GUEST_SESSION": {
                    // A guest identity is what lets someone who scanned the QR
                    // code vote without an account.
                    //
                    // A socket holds one identity at a time, because the
                    // identity keys `track.voters`. Sending this again is
                    // answered with the identity the socket already has, never
                    // a new one, and a signed-in user is never downgraded to a
                    // guest. After LOGOUT the next GUEST_SESSION mints a new
                    // identity, as a new socket would.
                    if (guest.hasAccount(ws)) {
                        sendAck();
                        return;
                    }

                    const guestResult = schemas.GuestSessionPayload.safeParse(parsedMessage.payload);
                    if (!guestResult.success) {
                        ws.send(JSON.stringify({ type: "error", message: "Invalid guest session payload." }));
                        return;
                    }
                    sendAck();

                    if (guest.isGuestUser(ws.user)) {
                        // Re-affirm, do not re-mint. The client may send this
                        // more than once (queued message after a reconnect, a
                        // logout that races the socket opening).
                        ws.send(JSON.stringify({
                            type: "GUEST_SESSION_OK",
                            payload: { user: ws.user, guestToken: ws.guestToken }
                        }));
                        return;
                    }

                    const presented = guestResult.data?.token;
                    let guestId;
                    let guestToken = presented;
                    try {
                        guestId = presented ? guest.verifyToken(presented) : null;
                        if (!guestId) {
                            // A new identity for this socket. New guests are not
                            // counted per address: a venue's guests share one.
                            guestToken = guest.issueToken();
                            guestId = guest.verifyToken(guestToken);
                        }
                    } catch (err) {
                        identityUnread(ws, err); // The key of the tokens is in the database.
                        return;
                    }

                    ws.user = guest.userFromId(guestId);
                    ws.guestToken = guestToken;
                    rememberInside(ws);
                    ws.send(JSON.stringify({
                        type: "GUEST_SESSION_OK",
                        payload: { user: ws.user, guestToken }
                    }));
                    // Same reason as LOGIN: the state this socket already holds
                    // was projected for nobody, so it carries no myVote.
                    if (ws.roomId && rooms.has(ws.roomId)) rooms.get(ws.roomId).sendStateTo(ws);
                    return;
                }
                case "RESUME_SESSION": {
                    const resumeResult = schemas.ResumeSessionPayload.safeParse(parsedMessage.payload);
                    if (!resumeResult.success) {
                        logger.warn(`[Resume Session] Invalid payload schema (clientId: ${ws.id})`);
                        ws.send(JSON.stringify({ type: "SESSION_INVALID" }));
                        return;
                    }
                    sendAck();
                    const { token } = resumeResult.data;
                    logger.info(`[Resume Session] Received (clientId: ${ws.id})`);
                    let session, user;
                    try {
                        session = db.getSession(token);
                        user = session && db.getUser(session.user_id);
                    } catch (err) {
                        identityUnread(ws, err);
                        return;
                    }
                    if (session) {
                        if (user) {
                            const previousIdentity = ws.user;
                            ws.user = user;
                            adoptGuestIdentity(ws, previousIdentity);
                            rememberInside(ws);
                            const resumePayload = { user: ws.user, sessionToken: token };
                            if (ws.lastRoomId) resumePayload.lastRoomId = ws.lastRoomId;
                            logger.info(`[Resume Session] OK — user resumed (clientId: ${ws.id})`);
                            ws.send(JSON.stringify({
                                type: "LOGIN_SUCCESS",
                                payload: resumePayload
                            }));
                            if (ws.roomId && rooms.has(ws.roomId)) rooms.get(ws.roomId).sendStateTo(ws);
                        } else {
                            // Session exists but user is gone (deleted?)
                            logger.warn(`[Resume Session] Session found but user ${redactForLog(session.user_id)} is missing. Invalidating.`);
                            endSession(token);
                            ws.send(JSON.stringify({ type: "SESSION_INVALID" }));
                        }
                    } else {
                        logger.info(`[Resume Session] Token not in DB → SESSION_INVALID (clientId: ${ws.id})`);
                        ws.send(JSON.stringify({ type: "SESSION_INVALID" }));
                    }
                    return;
                }
                case "LOGOUT": {
                    // First, whatever the database does: a socket that kept the
                    // account would go on getting what only the owner may see.
                    ws.user = null;
                    const logoutResult = schemas.LogoutPayload.safeParse(parsedMessage.payload);
                    if (logoutResult.success) {
                        endSession(logoutResult.data.token);
                    } else {
                        // A malformed LOGOUT used to silently no-op the DB
                        // delete while still clearing ws.user, so the client
                        // would think they were logged out but the session
                        // stayed valid for its 24h lifetime. Log the schema
                        // mismatch so we notice if a client regresses.
                        logger.warn(`[Logout] Invalid payload (clientId: ${ws.id}). Session token not invalidated.`);
                    }
                    const room = rooms.get(ws.roomId);
                    if (!room) return;
                    if (staysSignedOut(ws, room)) {
                        // Same reason as on login: the state this socket holds
                        // still shows the previous identity's votes.
                        room.sendStateTo(ws);
                        return;
                    }
                    // An owner, who got in without the password. The page joins
                    // again by itself and is asked for it
                    // (WebSocketProvider.jsx, signOut).
                    room.removeClient(ws);
                    ws.roomId = null;
                    return;
                }


                // ... existing code ...

                case "DELETE_ACCOUNT": {
                    logger.info("[SERVER TRACE] DELETE_ACCOUNT received");
                    // Guests have no account to erase: no users row, no sessions,
                    // nothing but a signed random id. Letting one through ran a
                    // full-table room_state scan plus a WAL checkpoint per message.
                    if (!guest.hasAccount(ws)) {
                        logger.info(`[GDPR] DELETE_ACCOUNT refused: socket has no account. WS ID: ${ws.id}`);
                        ws.send(JSON.stringify({ type: "error", code: "ACCOUNT_REQUIRED", message: "Not logged in." }));
                        return;
                    }
                    const userId = ws.user.id;
                    logger.info(`[GDPR] Deleting account for user: ${redactForLog(userId)}`);

                    // 1. Delete from DB (Synchronous Transaction)
                    try {
                        logger.info(`[GDPR TRACE] Starting DB Deletion for ${redactForLog(userId)}...`);

                        // Debug: Count before
                        const beforeRooms = db.listUserRooms(userId);
                        logger.info(`[GDPR PRE-CHECK] User owns ${beforeRooms.length} rooms in DB.`);

                        const success = db.deleteUser(userId);
                        logger.info(`[GDPR TRACE] DB Deletion execution success: ${success}`);

                        // Post-check that the erasure actually took. listUserRooms
                        // reads `rooms` by owner_id without joining `users`, so an
                        // empty result here means the rooms are gone — not merely
                        // that the user row is.
                        const afterRooms = db.listUserRooms(userId);
                        logger.info(`[GDPR POST-CHECK] User owns ${afterRooms.length} rooms in DB. (Should be 0)`);

                    } catch (e) {
                        logger.info(`[GDPR ERROR] Failed to delete user from DB: ${e.message}`);
                        logger.error("Failed to delete user from DB", e);
                        ws.send(JSON.stringify({ type: "error", message: "Failed to delete account data." }));
                        return;
                    }

                    // 1b. Sign the account out of every socket that carries it:
                    // its other tabs and devices and the remote DJ would go on
                    // voting and suggesting under it. This socket is counted
                    // too; it hears DELETE_ACCOUNT_SUCCESS below, not
                    // SESSION_INVALID. Shared with the admin GDPR endpoint. All
                    // of wss.clients, not `clients`: see adminApi.start above.
                    const signedOut = gdpr.signOutSockets(wss.clients, userId, { except: ws });
                    logger.info(`[GDPR] Signed the account out of ${signedOut} socket(s).`);

                    // 2 + 2b. Destroy owned rooms and scrub the user's PII from
                    // every remaining loaded room. Shared with the admin GDPR
                    // endpoint so both paths behave identically (see gdpr.js).
                    const purge = gdpr.purgeUserFromMemory(rooms, userId);
                    logger.info(`[GDPR] Memory purge — destroyed ${purge.destroyedRooms.length} room(s), scrubbed ${purge.scrubbedRooms}.`);

                    // 3. Success
                    logger.info("[GDPR TRACE] Sending DELETE_ACCOUNT_SUCCESS");
                    ws.send(JSON.stringify({ type: "DELETE_ACCOUNT_SUCCESS" }));
                    ws.user = null;
                    return;
                }
                case "STATE_ACK": {
                    logger.info(`[SERVER TRACE] Client ${ws.id} ACKNOWLEDGED state for room: ${parsedMessage.payload.roomId}`);
                    return;
                }
                case "JOIN_ROOM": {
                    const joinResult = schemas.JoinRoomPayload.safeParse(parsedMessage.payload);
                    if (!joinResult.success) {
                        ws.send(JSON.stringify({ type: "error", message: "Invalid room ID." }));
                        return;
                    }
                    const { roomId, password } = joinResult.data;
                    const joinSeq = ++ws.joinSeq;
                    logger.info(`[SERVER TRACE] Client ${ws.id} requesting to join room: ${roomId}`);

                    // Leave ALL rooms to ensure no duplicate subscriptions
                    for (const [id, room] of rooms.entries()) {
                        if (room.clients.has(ws)) {
                            logger.info(`[SERVER TRACE] Client ${ws.id} leaving room (forced cleanup): ${id}`);
                            room.removeClient(ws);
                        }
                    }

                    // A sleeping room is only read here, not woken: waking it
                    // restarts its queue, which is for whoever gets in, not for
                    // anyone who knows the id.
                    let target;
                    try {
                        target = readRoom(roomId);
                    } catch (err) {
                        roomUnread(ws, roomId, err);
                        return;
                    }
                    if (!target) {
                        ws.send(JSON.stringify({ type: "error", code: "ROOM_NOT_FOUND", roomId, message: "Room not found" }));
                        return;
                    }

                    // Password Check
                    const isOwner = ws.user && ws.user.id === target.ownerId;
                    if (target.passwordHash && !isOwner) {
                        if (!password) {
                            ws.send(JSON.stringify({ type: "error", code: "PASSWORD_REQUIRED", message: "Password required" }));
                            return;
                        }
                        let check;
                        try {
                            check = await roomPasswords.verify({
                                password,
                                passwordHash: target.passwordHash,
                                roomId: target.id,
                                // Proven by a session or a signed guest token.
                                identity: ws.user ? ws.user.id : null,
                                client: ws,
                                // Still waiting for this answer: open, and no other room asked for since.
                                wanted: () => ws.readyState === WebSocket.OPEN && ws.joinSeq === joinSeq,
                            });
                        } catch (err) {
                            logger.error({ err, roomId: target.id }, '[JoinRoom] Room password check failed');
                            if (ws.readyState === WebSocket.OPEN) {
                                ws.send(JSON.stringify({ type: "error", code: "PASSWORD_CHECK_FAILED", message: "Could not check the password. Please try again." }));
                            }
                            return;
                        }
                        if (!check.ok) logPasswordRefusal(ws, target.id, check);
                        // Other messages ran during the check. A socket that has
                        // closed or asked for another room since is past this
                        // join: an answer would land in the wrong screen, and a
                        // closed socket added to a room would keep it loaded.
                        if (ws.readyState !== WebSocket.OPEN || ws.joinSeq !== joinSeq || check.reason === 'dropped') return;
                        if (!check.ok) {
                            ws.send(JSON.stringify(passwordRefusal(check)));
                            return;
                        }
                    }

                    let room;
                    try {
                        room = rooms.get(target.id) || wakeRoom(target.id);
                    } catch (err) {
                        roomUnread(ws, target.id, err);
                        return;
                    }
                    if (!room) {
                        ws.send(JSON.stringify({ type: "error", code: "ROOM_NOT_FOUND", roomId, message: "Room not found" }));
                        return;
                    }
                    logger.info(`Client ${ws.id} joining room: ${room.id}`);
                    ws.roomId = room.id;
                    // The hash of the password it got in with (rememberInside).
                    ws.gotInWith = isOwner ? null : target.passwordHash;
                    room.addClient(ws);
                    rememberInside(ws);
                    db.updateRoomActivity(room.id);
                    sendAck();
                    return;
                }
                case "CREATE_ROOM": {
                    // rooms.owner_id is a foreign key into users, so a guest id
                    // cannot own a room — refuse here rather than after bcrypt has
                    // run and the insert has failed on the constraint.
                    if (!guest.hasAccount(ws)) {
                        ws.send(JSON.stringify({ type: "error", code: "ACCOUNT_REQUIRED", message: "You must be logged in to create a room." }));
                        return;
                    }
                    const createResult = schemas.CreateRoomPayload.safeParse(parsedMessage.payload);
                    if (!createResult.success) {
                        ws.send(JSON.stringify({ type: "error", message: "Invalid room data. Name is required (max 100 chars)." }));
                        return;
                    }
                    const { name, showHost, color, isPrivate, password, captionsEnabled, languageFlag, provider } = createResult.data;
                    // An Apple room cannot play anything without developer tokens.
                    if (provider === 'apple' && !appleMusicTokens.enabled) {
                        ws.send(JSON.stringify({ type: "error", code: "APPLE_MUSIC_UNAVAILABLE", message: "Apple Music is not available on this server." }));
                        return;
                    }

                    // Hashed once, not once per id attempt, and in line with the
                    // password checks so it cannot hold up the event loop either.
                    const ownerId = ws.user.id;
                    let passwordHash = null;
                    if (isPrivate && password) {
                        try {
                            passwordHash = await roomPasswords.hash(password);
                        } catch (err) {
                            logger.error({ err }, '[Create Room] Hashing the room password failed');
                            if (ws.readyState === WebSocket.OPEN) {
                                ws.send(JSON.stringify({ type: "error", message: "Failed to create room." }));
                            }
                            return;
                        }
                        // Other messages ran while hashing. A creator who has
                        // gone would never hear of the room, and one who signed
                        // out no longer has the account it would belong to.
                        if (ws.readyState !== WebSocket.OPEN) return;
                        if (!ws.user || ws.user.id !== ownerId) {
                            ws.send(JSON.stringify({ type: "error", code: "ACCOUNT_REQUIRED", message: "You must be logged in to create a room." }));
                            return;
                        }
                    }

                    let attempts = 0;
                    let success = false;
                    while (attempts < 3 && !success) {
                        attempts++;
                        const id = slugify(name, { lowercase: true, separator: '-' }) + '-' + crypto.randomBytes(8).toString('hex');

                        try {
                            const roomData = {
                                id,
                                name,
                                description: (showHost ?? !isPrivate) ? hostLine(ws.user) : null,
                                owner_id: ownerId,
                                color: color || "from-gray-700 to-black",
                                is_public: isPrivate ? 0 : 1,
                                password: passwordHash,
                                captions_enabled: captionsEnabled ? 1 : 0,
                                language_flag: languageFlag || 'international',
                                provider: provider === 'apple' ? 'apple' : 'youtube'
                            };

                            db.createRoom(roomData);
                            try {
                                rooms.set(id, new Room(id, name, YOUTUBE_API_KEY, roomData));
                            } catch (err) {
                                // The room is there all the same: it wakes with its first join.
                                logger.error({ err, roomId: id }, '[Create Room] Starting the new room failed');
                            }
                            // Known right from the start: no bcrypt for the guests.
                            if (passwordHash) roomPasswords.remember(id, passwordHash, password);

                            const { password: _hash, ...safeRoomData } = roomData;
                            ws.send(JSON.stringify({ type: "ROOM_CREATED", payload: safeRoomData }));
                            success = true;
                        } catch (err) {
                            if (err.code === 'SQLITE_CONSTRAINT_PRIMARYKEY') {
                                logger.warn(`[Create Room] ID Collision for ${id}. Retrying... (${attempts}/3)`);
                                continue;
                            }
                            logger.error("Create Room Error:", err);
                            ws.send(JSON.stringify({ type: "error", message: "Failed to create room." }));
                            return; // Exit on non-collision error
                        }
                    }

                    if (!success) {
                        ws.send(JSON.stringify({ type: "error", message: "Failed to generate a unique channel ID. Please try again." }));
                    }
                    return;
                }
                case "ROOM_PROVIDER": {
                    // Before joining, the welcome screen asks for the consent the
                    // channel needs: YouTube or Apple Music.
                    const providerResult = schemas.RoomProviderPayload.safeParse(parsedMessage.payload);
                    if (!providerResult.success) return;
                    const { roomId } = providerResult.data;
                    let provider = null;
                    try {
                        provider = db.getRoomProvider(roomId);
                    } catch (e) {
                        logger.error(`ROOM_PROVIDER lookup failed: ${e && e.message}`);
                    }
                    ws.send(JSON.stringify({ type: "ROOM_PROVIDER", payload: { roomId, provider } }));
                    return;
                }
                case "LIST_ROOMS": {
                    const listResult = schemas.ListRoomsPayload.safeParse(parsedMessage.payload);
                    const listPayload = listResult.success ? (listResult.data || {}) : {};
                    const showPrivate = listPayload.type === 'private';
                    const showMyChannels = listPayload.type === 'my_channels';
                    const pageSize = listPayload.limit || 50;
                    const page = listPayload.page || 1;
                    const offset = (page - 1) * pageSize;

                    if (showMyChannels) {
                        logger.debug(`[DEBUG_MARATHON] LIST_ROOMS (My Channels) requested by: ${redactForLog(ws.user?.id)}`);
                    }

                    if (showMyChannels && !ws.user) {
                        ws.send(JSON.stringify({ type: "ROOM_LIST", payload: [], page: 1, totalPages: 0, total: 0 }));
                        return;
                    }

                    const roomList = [];
                    // 1. Get from Memory (Active)
                    for (const room of rooms.values()) {
                        if (room.deleted) continue;
                        if (showMyChannels) {
                            if (room.metadata.owner_id === ws.user.id) {
                                roomList.push(room.getSummary());
                            }
                        } else {
                            const isPublic = room.metadata.is_public === 1;
                            if ((showPrivate && !isPublic) || (!showPrivate && isPublic)) {
                                if (showPrivate && !room.metadata.password) {
                                    continue;
                                }
                                roomList.push(room.getSummary());
                            }
                        }
                    }

                    // 2. Get from DB (idle rooms not in memory)
                    let dbRooms = [];
                    if (showMyChannels) {
                        dbRooms = db.listUserRooms(ws.user.id);
                        logger.debug(`[DEBUG_MARATHON] DB returned ${dbRooms.length} rooms for user ${redactForLog(ws.user?.id)}. IDs: ${dbRooms.map(r => r.id).join(', ')}`);
                    } else {
                        dbRooms = showPrivate ? db.listPrivateRooms() : db.listPublicRooms();
                    }

                    const activeIds = new Set(roomList.map(r => r.id));

                    dbRooms.forEach(dbr => {
                        if (!showMyChannels && showPrivate && !dbr.password) {
                            return;
                        }

                        if (!activeIds.has(dbr.id)) {
                            let lobbyPreview = null;
                            if (dbr.lobby_preview) {
                                const TWENTY_EIGHT_DAYS_S = 28 * 24 * 60 * 60;
                                try {
                                    // Not shown once its title is too old. One from before it carried
                                    // that date counts from when the room was last in use.
                                    const { fetched_at = dbr.last_active_at, ...preview } = JSON.parse(dbr.lobby_preview);
                                    if (Date.now() / 1000 - fetched_at <= TWENTY_EIGHT_DAYS_S) lobbyPreview = preview;
                                } catch (e) { /* ignore */ }
                            }
                            roomList.push({
                                id: dbr.id,
                                name: dbr.name,
                                description: dbr.description,
                                color: dbr.color,
                                listeners: 0,
                                // A room that hides its track stores no preview; ignore a stray or old one.
                                currentTrack: Room.hidesTrackInLobby(dbr) ? null : lobbyPreview,
                                is_protected: !!dbr.password,
                                isActive: false,
                                language_flag: dbr.language_flag || 'international',
                                provider: dbr.provider || 'youtube'
                            });
                        }
                    });

                    // Patch active rooms with protection status
                    for (const roomItem of roomList) {
                        const activeRoom = rooms.get(roomItem.id);
                        if (activeRoom && activeRoom.metadata.password) {
                            roomItem.is_protected = true;
                        }
                    }

                    // Sort: active rooms first (by listener count desc), then idle rooms (by name)
                    roomList.sort((a, b) => {
                        if (a.isActive !== false && b.isActive === false) return -1;
                        if (a.isActive === false && b.isActive !== false) return 1;
                        return (b.listeners || 0) - (a.listeners || 0);
                    });

                    // Paginate the merged result
                    const total = roomList.length;
                    const totalPages = Math.ceil(total / pageSize);
                    const paginatedList = roomList.slice(offset, offset + pageSize);

                    ws.send(JSON.stringify({
                        type: "ROOM_LIST",
                        payload: paginatedList,
                        page,
                        totalPages,
                        total
                    }));
                    return;
                }
                case "DEBUG": {
                    if (process.env.NODE_ENV !== 'production') {
                        logger.info("[CLIENT DEBUG]", typeof parsedMessage.payload === 'string'
                            ? parsedMessage.payload.slice(0, 200)
                            : '[object]');
                    }
                    return;
                }
                case "PING": {
                    ws.send(JSON.stringify({ type: "PONG" }));
                    return;
                }
                case "MCP_AUTHORIZE": {
                    // Web consent page approving a remote-DJ OAuth authorization.
                    // The user is already authenticated on this socket; we add
                    // their id and finalize with the MCP server-to-server, so the
                    // finalize secret never reaches the browser.
                    const r = schemas.McpAuthorizePayload.safeParse(parsedMessage.payload);
                    if (!r.success) {
                        ws.send(JSON.stringify({ type: "error", message: "Invalid authorization request." }));
                        return;
                    }
                    // The grant is meant to let an AI act in a person's name. A
                    // guest identity is a browser-local random number, so binding
                    // one here burns the single-use handle and mints a grant whose
                    // every later tool call fails on a missing users row.
                    if (!guest.hasAccount(ws)) {
                        ws.send(JSON.stringify({ type: "error", code: "NOT_LOGGED_IN", message: "You must be signed in to connect an AI." }));
                        return;
                    }
                    sendAck();
                    const finalizeSecret = process.env.CUEVOTE_OAUTH_FINALIZE_SECRET;
                    if (!finalizeSecret) {
                        logger.warn('[MCP_AUTHORIZE] CUEVOTE_OAUTH_FINALIZE_SECRET not set — remote DJ OAuth disabled.');
                        ws.send(JSON.stringify({ type: "error", message: "AI connection is not available." }));
                        return;
                    }
                    const mcpUrl = (process.env.MCP_INTERNAL_URL || 'http://127.0.0.1:8082').replace(/\/$/, '');
                    try {
                        const res = await fetch(`${mcpUrl}/oauth/finalize`, {
                            method: 'POST',
                            headers: { 'Authorization': `Bearer ${finalizeSecret}`, 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                                handle: r.data.handle,
                                userId: ws.user.id,
                                shownClient: r.data.shownClient ?? '',
                                shownHost: r.data.shownHost ?? ''
                            })
                        });
                        const data = await res.json().catch(() => ({}));
                        if (!res.ok || !data.redirectTo) {
                            logger.warn(`[MCP_AUTHORIZE] finalize failed (status ${res.status})`);
                            ws.send(JSON.stringify({ type: "error", message: "Authorization expired or invalid. Please try again from your AI." }));
                            return;
                        }
                        ws.send(JSON.stringify({ type: "MCP_AUTHORIZE_RESULT", payload: { redirectTo: data.redirectTo } }));
                    } catch (e) {
                        logger.error('[MCP_AUTHORIZE] finalize error:', e);
                        ws.send(JSON.stringify({ type: "error", message: "Could not complete the AI connection." }));
                    }
                    return;
                }
            }

            // Delegate Room-Specific Messages
            if (ws.roomId && rooms.has(ws.roomId)) {
                await rooms.get(ws.roomId).handleMessage(ws, parsedMessage);
            } else {
                logger.warn(`[SERVER] Unrouted message type="${parsedMessage.type}" from client ${ws.id} (roomId=${ws.roomId})`);
                ws.send(JSON.stringify({ type: "error", message: "Not connected to a channel. Please rejoin." }));
            }

        } catch (error) {
            logger.error("Failed to handle message:", error);
        }
    });

    ws.on("error", (err) => {
        logger.error(`[WS Error] Client ${ws.id}:`, err.message);
        clients.delete(ws);
        if (ws.roomId && rooms.has(ws.roomId)) {
            rooms.get(ws.roomId).removeClient(ws);
        }
    });

    ws.on("close", (code, reason) => {
        const reasonStr = reason ? reason.toString() : '';
        logger.info(`Client disconnected (id: ${ws.id}, code: ${code}, reason: ${reasonStr || '[none]'})`);
        clients.delete(ws);
        if (ws.roomId && rooms.has(ws.roomId)) {
            rooms.get(ws.roomId).removeClient(ws);
        }
    });
});

// Server-side WebSocket heartbeat: detect and terminate dead connections that
// never sent a clean close (e.g. network drop, OS killed the app).
const WS_HEARTBEAT_INTERVAL = 30000;
setInterval(() => {
    wss.clients.forEach((ws) => {
        if (ws.isAlive === false) {
            logger.info(`[Heartbeat] Terminating dead connection: ${ws.id}`);
            clients.delete(ws);
            if (ws.roomId && rooms.has(ws.roomId)) {
                rooms.get(ws.roomId).removeClient(ws);
            }
            return ws.terminate();
        }
        ws.isAlive = false;
        ws.ping();
    });
}, WS_HEARTBEAT_INTERVAL);

// Periodic sweep: remove clients that are no longer in OPEN state
setInterval(() => {
    let cleaned = 0;
    for (const ws of clients) {
        if (ws.readyState !== WebSocket.OPEN) {
            clients.delete(ws);
            if (ws.roomId && rooms.has(ws.roomId)) {
                rooms.get(ws.roomId).removeClient(ws);
            }
            cleaned++;
        }
    }
    if (cleaned > 0) logger.info(`[Sweep] Cleaned ${cleaned} stale client entries.`);
}, 60000);

// Cleanup Idle Rooms (Every 5 minutes)
setInterval(() => {
    logger.info("Running cleanup task...");
    for (const [id, room] of rooms.entries()) {
        if (room.clients.size === 0) {
            logger.info(`Unloading idle room: ${room.name} (${id})`);
            room.destroy(); // Stop the timer
            rooms.delete(id);
        }
    }
    // The save ids of the rooms deleted meanwhile go too: a room id holds
    // the room's name.
    try {
        Room.forgetDeletedRooms(id => rooms.has(id) || !!db.getRoom(id));
    } catch (err) {
        logger.error({ err }, 'Forgetting the save ids of deleted rooms failed');
    }
}, 5 * 60 * 1000);

// Cleanup Old Room History, expired sessions, and stale API caches (Once a day)
setInterval(() => {
    logger.info("Running daily cleanup task...");
    dbAsync.runDailyCleanup();
}, 24 * 60 * 60 * 1000);

// Run all cleanups once on startup as well
dbAsync.runDailyCleanup();

function gracefulShutdown(signal) {
    logger.info(`[Shutdown] ${signal} received. Closing ${wss.clients.size} connections...`);
    const shutdownMsg = JSON.stringify({ type: "error", code: "SERVER_RESTARTING", message: "Server is restarting. Reconnecting..." });
    wss.clients.forEach((ws) => {
        try {
            ws.send(shutdownMsg);
            ws.close(1012, 'Server restarting');
        } catch (e) { /* ignore */ }
    });
    for (const room of rooms.values()) {
        room.destroy();
    }
    rooms.clear();
    dbAsync.shutdown();
    wss.close(() => {
        server.close(() => {
            logger.info('[Shutdown] Server closed.');
            process.exit(0);
        });
    });
    setTimeout(() => process.exit(0), 3000);
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
