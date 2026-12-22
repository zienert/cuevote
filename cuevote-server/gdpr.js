// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
const logger = require('./logger');
const moderation = require('./moderation');

/**
 * GDPR Art. 17 — remove a deleted user's footprint from the IN-MEMORY rooms.
 *
 *  - Destroys rooms the user owns (broadcasts ROOM_DELETED, stops timers,
 *    removes them from the live map).
 *  - Scrubs the user's votes / suggestedBy entries from every remaining
 *    loaded room so their id and display name stop being broadcast.
 *
 * DB-side erasure (users, sessions, owned rooms, and room_state snapshots) is
 * handled separately by db.deleteUser; this covers only the live Room objects.
 * Shared by the WebSocket DELETE_ACCOUNT handler and the admin GDPR endpoint so
 * both paths behave identically.
 *
 * @returns {{ destroyedRooms: string[], scrubbedRooms: number }}
 */
function purgeUserFromMemory(rooms, userId) {
    const targetId = String(userId).trim();
    const destroyedRooms = [];

    // 1. Destroy owned rooms.
    for (const [id, room] of rooms.entries()) {
        const owner = String(room.metadata.owner_id || '').trim();
        if (owner === targetId) {
            try {
                room.broadcast({ type: "error", code: "ROOM_DELETED", message: "Room has been deleted by owner." });
                room.destroy();
                rooms.delete(id);
                destroyedRooms.push(id);
            } catch (err) {
                logger.error(`[GDPR] Failed to destroy room ${id}:`, err);
            }
        }
    }

    // 2. Scrub the user's PII from every remaining loaded room.
    let scrubbedRooms = 0;
    for (const [id, room] of rooms.entries()) {
        try {
            room.scrubDeletedUser(userId);
            scrubbedRooms++;
        } catch (err) {
            logger.error(`[GDPR] Failed to scrub user from room ${id}:`, err);
        }
    }

    // 3. Bans and lobby state are re-read, and nobody keeps hiding an id that
    // is gone (it would come back with the same Google account).
    moderation.forgetUser(targetId);

    return { destroyedRooms, scrubbedRooms };
}

/**
 * Every open socket of a deleted account is signed out, as after LOGOUT, and
 * its page hears that the session is gone (SESSION_INVALID; a page in a
 * channel goes on as a guest). Otherwise a second tab or device, or a
 * connected AI assistant, would keep acting as the account: its id would go
 * back into the queues, and a ban on it would not reach them. `except`: a
 * socket answered on its own (DELETE_ACCOUNT's). Returns how many were signed
 * out. Shared like purgeUserFromMemory.
 */
function signOutSockets({ rooms, clients }, userId, except = null) {
    let signedOut = 0;
    for (const ws of clients || []) {
        if (ws === except || !ws.user || ws.user.isGuest || ws.user.id !== userId) continue;
        ws.user = null;
        moderation.forgetTerms(ws);
        moderation.setSocketBlocks(ws, []);
        signedOut++;
        try {
            if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'SESSION_INVALID' }));
            if (ws.roomId && rooms.has(ws.roomId)) rooms.get(ws.roomId).sendStateTo(ws);
        } catch (err) {
            logger.warn(`[GDPR] Could not tell a signed-out socket: ${err.message}`);
        }
    }
    return signedOut;
}

module.exports = { purgeUserFromMemory, signOutSockets };
