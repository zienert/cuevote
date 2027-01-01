// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
const db = require('./db');
const logger = require('./logger');
const moderation = require('./moderation');
const shareTickets = require('./share-tickets');

/**
 * GDPR Art. 17 — remove a deleted user's footprint from the IN-MEMORY rooms.
 *
 *  - Destroys rooms the user owns (notes that their rows are gone,
 *    broadcasts ROOM_DELETED, stops timers, removes them from the live map).
 *  - Scrubs the user's votes / suggestedBy entries from every remaining
 *    loaded room so their id and display name stop being broadcast.
 *
 * DB-side erasure (users, sessions, owned rooms, and room_state snapshots) is
 * handled separately by db.deleteUser; this covers only the live Room objects.
 * Part of eraseAccount, which every way of deleting an account goes through.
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
                // Its rows went with the account (db.deleteUser): the room
                // writes nothing on its way out (Room.persistProgramme).
                room.rowsGone = true;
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
    // is gone (it would come back with the same Google or Apple account).
    moderation.forgetUser(targetId);

    return { destroyedRooms, scrubbedRooms };
}

// One entry for each sign-in that waits for Google or Apple: the accounts
// deleted meanwhile.
const waitingSignIns = new Set();

/**
 * GDPR Art. 17 — a sign-in that waits for Google or Apple while its account is
 * deleted on another device, or by the admin, must not create the account
 * again. Start it before asking them. `erased(userId)` tells afterwards whether
 * that account has been deleted since; call `done()` in any case.
 */
function watchSignIn() {
    const erased = new Set();
    waitingSignIns.add(erased);
    return {
        erased: (userId) => erased.has(String(userId).trim()),
        done: () => waitingSignIns.delete(erased),
    };
}

/**
 * Signs an account out of every socket that still carries it: the person's
 * other tabs and devices, and the remote DJ. Otherwise they go on voting and
 * suggesting under an account that was deleted, or whose sessions Apple's
 * consent-revoked ended; its id and name go back into the rooms and their
 * saved state, and a ban on it does not reach them.
 *
 * Each of them is signed out as after LOGOUT: the rules it accepted and the
 * people it blocks were the account's. Each open one is told SESSION_INVALID,
 * as it would be on its next reconnect; the web client then signs out, and in
 * a room it goes on as a guest. An open one in one of `rooms` also gets its
 * state again, which was made for the account. `except` is the socket that
 * asked for the deletion: index.js answers it with DELETE_ACCOUNT_SUCCESS.
 * `clients` must hold a socket until it has closed. A sign-in to the account
 * that still waits for Google or Apple ends too (watchSignIn).
 * Its share tickets end with them (share-tickets.js).
 * A deletion does this after purgeUserFromMemory (eraseAccount), so that no
 * state sent here still names the account. A guest id has no session to end:
 * its device comes back with it.
 *
 * @returns {number} how many sockets were signed out
 */
function signOutSockets(clients, userId, { except = null, rooms = null } = {}) {
    const targetId = String(userId).trim();
    for (const erased of waitingSignIns) erased.add(targetId);
    shareTickets.forgetUser(targetId);
    let signedOut = 0;
    for (const ws of clients) {
        if (!ws.user || ws.user.isGuest || ws.user.id !== targetId) continue;
        ws.user = null;
        moderation.forgetTerms(ws);
        moderation.setSocketBlocks(ws, []);
        signedOut++;
        if (ws === except || ws.readyState !== 1) continue; // 1: OPEN
        try {
            ws.send(JSON.stringify({ type: "SESSION_INVALID" }));
            const room = rooms && ws.roomId ? rooms.get(ws.roomId) : null;
            if (room) room.sendStateTo(ws);
        } catch (err) {
            logger.error(`[GDPR] Failed to tell a socket that its session has ended: ${err.message}`);
        }
    }
    return signedOut;
}

/**
 * Erases an account: its rows (db.deleteUser, which also keeps the ban, block
 * and removal markers and puts Apple refresh tokens into the revocation
 * queue), what the loaded rooms hold of it, its open sockets, and CueVote's
 * access at Apple. DELETE_ACCOUNT, the admin GDPR delete and Apple's
 * account-delete notification all go through here, so they erase the same.
 *
 * `found` is false when the database had nothing under the id. The rooms and
 * the sockets are cleared all the same: an account that went earlier may still
 * act on an open socket. `signedOut` is null, not a count, for a caller
 * without the open sockets (`clients`). Open reports about the account outlast
 * it until they are decided (`reportsKept`, `reportsKeptUntil`), also when it
 * went earlier.
 */
function eraseAccount({ rooms, clients = null, appleSignIn = null }, userId, { except = null } = {}) {
    // Read before the rows go: whether there is a token to revoke at Apple.
    const appleIdentities = db.appleIdentitiesOf(userId);
    const { reportsKept, reportsKeptUntil, ...deleted } = db.deleteUser(userId);
    const found = deleted.user || Object.values(deleted).some((n) => typeof n === 'number' && n > 0);
    const purge = purgeUserFromMemory(rooms, userId);
    const signedOut = clients ? signOutSockets(clients, userId, { except, rooms }) : null;
    if (found && appleSignIn) appleSignIn.accountDeleted(appleIdentities);
    return { found, deleted, reportsKept, reportsKeptUntil, purge, signedOut };
}

module.exports = { purgeUserFromMemory, signOutSockets, eraseAccount, watchSignIn };
