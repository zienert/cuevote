// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Room passwords. Checking one costs a bcrypt comparison, and a wrong one is a
// guess at somebody's party.
//
// Each password is first turned into an HMAC (roomId + "\0" + password) under
// a key that exists only in this process's memory. Nothing of it is ever
// written anywhere.
//
// - A password a network has already paid for is answered from memory at no
//   cost, for ten minutes after its last use. Once one guest of a venue is in,
//   the other guests on its network pass at once, and the same typo again
//   costs nothing.
// - Any other password is a new one for that network. It takes one of the
//   network's tokens (limits.js) before anything is looked at, and is refused
//   the same way, whatever the password, when the network has no token left
//   or the room has had too many wrong guesses. A refusal says nothing about
//   the password.
// - Only then is it checked: against the room's right password, if a guest
//   got in with it since the start or the owner set it, else with bcrypt. A
//   right password gives its token back; a wrong one keeps it spent and is
//   charged to the room once.
//
// bcryptjs computes on the event loop, about 70 ms per check at cost 10. Run
// asynchronously it hands the loop back between checks (and between 100 ms
// slices of a slow one), and a semaphore keeps at most two under way, so other
// rooms' messages and timers never wait behind more than that. Each socket has
// one attempt under way at a time, and the same password for the same room,
// sent while a check of it is under way, waits for that check instead of
// running bcrypt again.

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { BUDGETS, createTokenBuckets } = require('./limits');

// bcrypt cost for new room passwords; existing hashes keep their own.
const BCRYPT_COST = 10;
const MAX_CONCURRENT_BCRYPT = 2;
// Checks waiting for bcrypt, server-wide; past this many the answer to a new
// password is 'busy'. About 15 checks a second get done, so the last one waits
// about a minute.
const MAX_WAITING_CHECKS = 1000;
const BUSY_RETRY_AFTER_S = 5;
// How long a network's checked passwords are answered from memory after their
// last use.
const PAID_FOR_MS = 10 * 60 * 1000;

const RIGHT = Object.freeze({ ok: true });
const WRONG = Object.freeze({ ok: false, reason: 'wrong' });
const BUSY = Object.freeze({ ok: false, reason: 'busy', retryAfter: BUSY_RETRY_AFTER_S });
// A network's last token went in the moment between two looks at it.
const AGAIN_SOON = Object.freeze({ ok: false, reason: 'limited', scope: 'net', retryAfter: 1, firstDenial: false });
// Nobody waits for the answer any more (socket closed, or it asked for
// another room since): there is nothing to say.
const DROPPED = Object.freeze({ ok: false, reason: 'dropped' });

function createAttemptBudget({
    perNet = BUDGETS.roomPasswordPerNet,
    perRoom = BUDGETS.roomPasswordPerRoom,
    now = Date.now,
} = {}) {
    const nets = createTokenBuckets(perNet, { now });
    const rooms = createTokenBuckets(perRoom, { now });

    const refusal = (scope, waitMs, inARow) => ({
        ok: false,
        reason: 'limited',
        scope,
        retryAfter: Math.max(1, Math.ceil(waitMs / 1000)),
        firstDenial: inARow === 1,
    });

    return {
        /**
         * Null while this network may try a new password and this room may
         * take a wrong one; otherwise why not: { ok: false, reason: 'limited',
         * scope: 'net' | 'room', retryAfter (whole seconds until both can
         * again), firstDenial }.
         */
        denial(netKey, roomId) {
            const netWait = nets.waitMs(netKey);
            const roomWait = rooms.waitMs(roomId);
            if (netWait === 0 && roomWait === 0) return null;
            const scope = netWait >= roomWait ? 'net' : 'room';
            const inARow = scope === 'net' ? nets.noteDenied(netKey) : rooms.noteDenied(roomId);
            return refusal(scope, Math.max(netWait, roomWait), inARow);
        },

        /** The same for the room alone. */
        roomDenial(roomId) {
            const wait = rooms.waitMs(roomId);
            return wait === 0 ? null : refusal('room', wait, rooms.noteDenied(roomId));
        },

        /** Takes the network's token for a new password. False if it has none. */
        reserve(netKey) {
            return nets.take(netKey);
        },

        /** Gives the token back: the password was right, or was not checked. */
        refund(netKey) {
            nets.refund(netKey);
        },

        /** A wrong password, once per check, however many networks sent it. */
        chargeRoom(roomId) {
            rooms.charge(roomId);
        },

        /** Forgets networks and rooms whose budget is full again. */
        prune() {
            nets.prune();
            rooms.prune();
        },
    };
}

/** Runs at most `limit` tasks at a time; the others wait their turn in order. */
function createSemaphore(limit) {
    let running = 0;
    const waiting = [];

    const next = () => {
        while (running < limit && waiting.length > 0) {
            const { task, resolve, reject } = waiting.shift();
            running++;
            // The slot is free again before the caller hears the outcome.
            const finish = (settle) => (outcome) => {
                running--;
                next();
                settle(outcome);
            };
            Promise.resolve().then(task).then(finish(resolve), finish(reject));
        }
    };

    return {
        run(task) {
            return new Promise((resolve, reject) => {
                waiting.push({ task, resolve, reject });
                next();
            });
        },
        get running() {
            return running;
        },
        get waiting() {
            return waiting.length;
        },
    };
}

/**
 * Room password work for the server: what each network has paid for, the
 * budgets, the right passwords seen so far, then bcrypt, asynchronously and at
 * most `concurrency` at a time.
 */
function createRoomPasswordGuard({
    budget = createAttemptBudget(),
    compare = (password, passwordHash) => bcrypt.compare(password, passwordHash),
    hash = (password) => bcrypt.hash(password, BCRYPT_COST),
    concurrency = MAX_CONCURRENT_BCRYPT,
    maxWaiting = MAX_WAITING_CHECKS,
    now = Date.now,
} = {}) {
    const gate = createSemaphore(concurrency);
    const macKey = crypto.randomBytes(32); // made at start, never stored
    const knownRight = new Map(); // room -> { passwordHash, mac } of its right password
    // room -> { passwordHash, nets: Map(netKey -> Map(mac -> entry)) }: what
    // each network has paid for, as long as the room keeps that password. An
    // entry is { right, until } once checked, { check } while it is.
    const paidFor = new Map();
    const underWay = new Map(); // room, hash, mac -> check
    const perClient = new WeakMap(); // client -> its attempt under way

    const macOf = (roomId, password) => crypto.createHmac('sha256', macKey).update(`${roomId}\0${password}`).digest();

    // The room's right password, while the room still has it.
    function isKnownRight(roomId, passwordHash, mac) {
        const entry = knownRight.get(roomId);
        if (!entry) return false;
        if (entry.passwordHash !== passwordHash) {
            knownRight.delete(roomId);
            return false;
        }
        return crypto.timingSafeEqual(entry.mac, mac);
    }

    // What this network paid for already, against the room's password now.
    function paidEntry(netKey, roomId, passwordHash, macHex) {
        const room = paidFor.get(roomId);
        if (!room) return null;
        if (room.passwordHash !== passwordHash) {
            paidFor.delete(roomId); // the password changed: all of it is void
            return null;
        }
        const list = room.nets.get(netKey);
        const entry = list && list.get(macHex);
        if (!entry || entry.check) return entry || null;
        if (entry.until <= now()) {
            list.delete(macHex);
            return null;
        }
        entry.until = now() + PAID_FOR_MS;
        return entry;
    }

    // Notes what a network paid for, unless the room has had another password
    // since the check began.
    function notePaid(netKey, roomId, passwordHash, macHex, entry) {
        let room = paidFor.get(roomId);
        if (room && room.passwordHash !== passwordHash) return;
        if (!room) {
            room = { passwordHash, nets: new Map() };
            paidFor.set(roomId, room);
        }
        let list = room.nets.get(netKey);
        if (!list) {
            list = new Map();
            room.nets.set(netKey, list);
        }
        list.set(macHex, entry);
    }

    function dropPending(netKey, roomId, passwordHash, macHex, check) {
        const room = paidFor.get(roomId);
        const list = room && room.passwordHash === passwordHash && room.nets.get(netKey);
        if (list && list.get(macHex)?.check === check) list.delete(macHex);
    }

    // The client's answer from a check; its next attempt waits for it.
    function waitFor(check, client, wanted) {
        const answer = new Promise((resolve, reject) => {
            check.requesters.push({ wanted, resolve, reject });
        });
        if (client) {
            perClient.set(client, answer);
            const done = () => {
                if (perClient.get(client) === answer) perClient.delete(client);
            };
            answer.then(done, done);
        }
        return answer;
    }

    // One check for everybody who sends this password for this room while it
    // waits or runs. `check.nets` are the networks that paid a token for it.
    function start(key, { password, passwordHash, roomId, mac, macHex }) {
        const check = { nets: new Set(), requesters: [] };
        underWay.set(key, check);
        const answerAll = (outcome) => {
            if (underWay.get(key) === check) underWay.delete(key);
            for (const requester of check.requesters) {
                requester.resolve(requester.wanted() ? outcome : DROPPED);
            }
        };
        const dropAllPending = () => {
            for (const netKey of check.nets) dropPending(netKey, roomId, passwordHash, macHex, check);
        };

        gate.run(async () => {
            // Nobody waits for the answer any more: bcrypt does not run, and
            // the networks keep what they paid.
            if (!check.requesters.some((requester) => requester.wanted())) {
                dropAllPending();
                return answerAll(DROPPED);
            }
            // Wrong guesses checked meanwhile may have used the room's budget
            // up: then no password is looked at, and the tokens go back.
            const roomRefused = budget.roomDenial(roomId);
            if (roomRefused) {
                for (const netKey of check.nets) budget.refund(netKey);
                dropAllPending();
                return answerAll(roomRefused);
            }
            // A failure of bcrypt itself rejects, and costs nobody anything.
            const right = isKnownRight(roomId, passwordHash, mac) || await compare(password, passwordHash);
            if (right) {
                knownRight.set(roomId, { passwordHash, mac });
                for (const netKey of check.nets) budget.refund(netKey);
            } else {
                budget.chargeRoom(roomId);
            }
            // Every network that paid learns the answer, also when its socket
            // has gone since.
            const until = now() + PAID_FOR_MS;
            for (const netKey of check.nets) notePaid(netKey, roomId, passwordHash, macHex, { right, until });
            return answerAll(right ? RIGHT : WRONG);
        }).catch((err) => {
            if (underWay.get(key) === check) underWay.delete(key);
            for (const netKey of check.nets) budget.refund(netKey);
            dropAllPending();
            for (const requester of check.requesters) requester.reject(err);
        });
        return check;
    }

    return {
        /**
         * Checks a guest's password for a room. `client` (the socket) has one
         * attempt under way at a time; `wanted()` says whether it still waits
         * for this answer. Resolves with { ok: true }, or { ok: false, reason }
         * for reason 'wrong', 'dropped' (nobody waits for the answer), 'busy'
         * (too many checks waiting, with retryAfter), or 'limited' (a budget's
         * refusal, the same for every password).
         */
        async verify({ password, passwordHash, netKey, roomId, client = null, wanted = () => true }) {
            for (let previous = client && perClient.get(client); previous; previous = perClient.get(client)) {
                await previous.catch(() => {});
                if (!wanted()) return DROPPED;
            }
            const mac = macOf(roomId, password);
            const macHex = mac.toString('hex');

            // Paid for by this network already: no cost, no budget.
            const paid = paidEntry(netKey, roomId, passwordHash, macHex);
            if (paid && paid.check) return waitFor(paid.check, client, wanted);
            if (paid) return paid.right ? RIGHT : WRONG;

            // A new password for this network. Without a token for it, with
            // the room out of wrong guesses, or with the line full, every
            // password gets the same answer.
            const refused = budget.denial(netKey, roomId);
            if (refused) return refused;
            if (gate.running >= concurrency && gate.waiting >= maxWaiting) return BUSY;
            if (!budget.reserve(netKey)) return AGAIN_SOON;

            if (isKnownRight(roomId, passwordHash, mac)) {
                budget.refund(netKey);
                notePaid(netKey, roomId, passwordHash, macHex, { right: true, until: now() + PAID_FOR_MS });
                return RIGHT;
            }
            const key = JSON.stringify([roomId, passwordHash, macHex]);
            const check = underWay.get(key) || start(key, { password, passwordHash, roomId, mac, macHex });
            check.nets.add(netKey);
            notePaid(netKey, roomId, passwordHash, macHex, { check });
            return waitFor(check, client, wanted);
        },

        /** The owner set this password: it passes for every network that has a token. */
        remember(roomId, passwordHash, password) {
            knownRight.set(roomId, { passwordHash, mac: macOf(roomId, password) });
        },

        /** The room's password changed or was removed, or the room is gone. */
        forget(roomId) {
            knownRight.delete(roomId);
            paidFor.delete(roomId);
        },

        /** A bcrypt hash for a new room password, in line with the checks. */
        hash(password) {
            return gate.run(() => hash(password));
        },

        /**
         * Forgets budgets that have refilled, answers unused for ten minutes,
         * and all that is known about rooms whose password is no longer the
         * one it was checked against: `passwordHashOf(roomId)` gives the
         * room's hash now, or null when it has none or is gone.
         */
        prune(passwordHashOf) {
            budget.prune();
            const t = now();
            for (const [roomId, room] of paidFor) {
                for (const [netKey, list] of room.nets) {
                    for (const [macHex, entry] of list) {
                        if (!entry.check && entry.until <= t) list.delete(macHex);
                    }
                    if (list.size === 0) room.nets.delete(netKey);
                }
                if (room.nets.size === 0) paidFor.delete(roomId);
            }
            if (!passwordHashOf) return;
            const stale = (roomId, passwordHash) => {
                try {
                    return passwordHashOf(roomId) !== passwordHash;
                } catch {
                    return false; // asked again next time
                }
            };
            for (const [roomId, entry] of knownRight) {
                if (stale(roomId, entry.passwordHash)) knownRight.delete(roomId);
            }
            for (const [roomId, room] of paidFor) {
                if (stale(roomId, room.passwordHash)) paidFor.delete(roomId);
            }
        },
    };
}

module.exports = { createAttemptBudget, createSemaphore, createRoomPasswordGuard, MAX_WAITING_CHECKS };
