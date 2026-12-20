// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Room passwords. Checking one costs a bcrypt comparison, and a wrong one is a
// guess at somebody's party.
//
// A right password passes at once, whatever the budgets say, once one guest
// has got into the room with it since the server started: the guard keeps an
// HMAC of it per room, under a key that exists only in this process's memory,
// and compares that first. Nothing of it is ever written anywhere. Before that
// first right entry, and for every other attempt, only wrong guesses count,
// per network and per room (limits.js); a right password costs nothing. The
// budgets are looked at before bcrypt runs and refuse only once wrong guesses
// have used them up; a wrong result is charged when bcrypt has said so.
//
// bcryptjs computes on the event loop, about 70 ms per check at cost 10. Run
// asynchronously it hands the loop back between checks (and between 100 ms
// slices of a slow one), and a semaphore keeps at most two under way, so other
// rooms' messages and timers never wait behind more than that, even when many
// networks guess at once. Each socket has one check under way at a time, and
// the same password for the same room, sent while a check of it is under way,
// waits for that check instead of running bcrypt again.

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { BUDGETS, createTokenBuckets } = require('./limits');

// bcrypt cost for new room passwords; existing hashes keep their own.
const BCRYPT_COST = 10;
const MAX_CONCURRENT_BCRYPT = 2;
// Checks waiting for bcrypt, server-wide; past this many the answer is
// 'busy'. About 15 checks a second get done, so the last one waits about a
// minute. Every guest of a password room asks again after a restart or a
// Wi-Fi drop; until one of them is in again, each distinct password is a
// check, so the line has room for crowds.
const MAX_WAITING_CHECKS = 1000;
const BUSY_RETRY_AFTER_S = 5;

const RIGHT = Object.freeze({ ok: true });
const WRONG = Object.freeze({ ok: false, reason: 'wrong' });
const BUSY = Object.freeze({ ok: false, reason: 'busy', retryAfter: BUSY_RETRY_AFTER_S });
// A network's budget filled up again in the moment between two looks at it.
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
         * Null while this network and this room may still guess; otherwise why
         * not: { ok: false, reason: 'limited', scope: 'net' | 'room', retryAfter
         * (whole seconds until both have a guess again), firstDenial }.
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

        /** The same for the network alone. */
        netDenial(netKey) {
            const wait = nets.waitMs(netKey);
            return wait === 0 ? null : refusal('net', wait, nets.noteDenied(netKey));
        },

        /** Whether this network may still guess, without noting a refusal. */
        netMayGuess(netKey) {
            return nets.waitMs(netKey) === 0;
        },

        /** A wrong password: once for the room, once for each network that sent it. */
        chargeRoom(roomId) {
            rooms.charge(roomId);
        },
        chargeNet(netKey) {
            nets.charge(netKey);
        },
        charge(netKey, roomId) {
            nets.charge(netKey);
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
 * Room password work for the server: the right passwords seen so far, the
 * attempt budget, then bcrypt, asynchronously and at most `concurrency` at a
 * time.
 */
function createRoomPasswordGuard({
    budget = createAttemptBudget(),
    compare = (password, passwordHash) => bcrypt.compare(password, passwordHash),
    hash = (password) => bcrypt.hash(password, BCRYPT_COST),
    concurrency = MAX_CONCURRENT_BCRYPT,
    maxWaiting = MAX_WAITING_CHECKS,
} = {}) {
    const gate = createSemaphore(concurrency);
    const macKey = crypto.randomBytes(32); // made at start, never stored
    const knownRight = new Map(); // room -> { passwordHash, mac } of its right password
    const underWay = new Map(); // room, password -> check
    const perClient = new WeakMap(); // client -> its attempt under way

    const macOf = (roomId, password) => crypto.createHmac('sha256', macKey).update(`${roomId}\0${password}`).digest();

    // A password this room's guests got in with, against the hash the room
    // has now: a changed password does not match, and drops the entry.
    function isKnownRight(roomId, passwordHash, password) {
        const entry = knownRight.get(roomId);
        if (!entry) return false;
        if (entry.passwordHash !== passwordHash) {
            knownRight.delete(roomId);
            return false;
        }
        return crypto.timingSafeEqual(entry.mac, macOf(roomId, password));
    }

    function remember(roomId, passwordHash, password) {
        knownRight.set(roomId, { passwordHash, mac: macOf(roomId, password) });
    }

    // One bcrypt run for everybody who sends this password for this room
    // while it waits or runs. Each gets its own answer.
    function start(key, { password, passwordHash, roomId }, first) {
        const check = { passwordHash, requesters: [first] };
        underWay.set(key, check);
        const settle = (answerFor) => {
            if (underWay.get(key) === check) underWay.delete(key);
            for (const requester of check.requesters) {
                requester.resolve(requester.wanted() ? answerFor(requester) : DROPPED);
            }
        };
        gate.run(async () => {
            const waiting = check.requesters.filter((requester) => requester.wanted());
            if (waiting.length === 0) return settle(() => DROPPED);
            // Another check may have found the password meanwhile.
            if (isKnownRight(roomId, passwordHash, password)) return settle(() => RIGHT);
            // Wrong guesses checked while this one waited may have used the
            // budgets up. bcrypt runs if one of the networks may still guess.
            const roomRefused = budget.roomDenial(roomId);
            if (roomRefused) return settle(() => roomRefused);
            if (!waiting.some((requester) => budget.netMayGuess(requester.netKey))) {
                return settle((requester) => budget.netDenial(requester.netKey) || AGAIN_SOON);
            }
            // A failure of bcrypt itself rejects and is charged to nobody.
            if (await compare(password, passwordHash)) {
                remember(roomId, passwordHash, password);
                return settle(() => RIGHT);
            }
            budget.chargeRoom(roomId);
            const nets = new Set(check.requesters.filter((requester) => requester.wanted()).map((requester) => requester.netKey));
            for (const netKey of nets) budget.chargeNet(netKey);
            return settle(() => WRONG);
        }).catch((err) => {
            if (underWay.get(key) === check) underWay.delete(key);
            for (const requester of check.requesters) requester.reject(err);
        });
        return check;
    }

    return {
        /**
         * Checks a guest's password for a room. `client` (the socket) has one
         * check under way at a time; `wanted()` says whether it still waits
         * for this answer. Resolves with { ok: true }, { ok: false, reason }
         * for reason 'wrong', 'dropped' (nobody waits for the answer), 'busy'
         * (too many checks waiting, with retryAfter), or a budget's denial
         * ({ ok: false, reason: 'limited', ... }).
         */
        async verify({ password, passwordHash, netKey, roomId, client = null, wanted = () => true }) {
            // A password this room's guests already got in with: at once, at
            // no cost, whatever the budgets say.
            if (isKnownRight(roomId, passwordHash, password)) return RIGHT;
            // Out of guesses already: say so now, not after a wait in line.
            const refused = budget.denial(netKey, roomId);
            if (refused) return refused;

            const key = JSON.stringify([roomId, password]);
            const sameUnderWay = () => {
                const check = underWay.get(key);
                return check && check.passwordHash === passwordHash ? check : null;
            };
            let check = sameUnderWay();
            // One check per client: another attempt of its own waits for the
            // one under way.
            for (let previous = client && perClient.get(client); !check && previous; previous = perClient.get(client)) {
                await previous.catch(() => {});
                if (!wanted()) return DROPPED;
                if (isKnownRight(roomId, passwordHash, password)) return RIGHT;
                check = sameUnderWay();
            }
            if (!check && gate.running >= concurrency && gate.waiting >= maxWaiting) return BUSY;
            let requester;
            const answer = new Promise((resolve, reject) => {
                requester = { netKey, wanted, resolve, reject };
            });
            if (check) check.requesters.push(requester);
            else start(key, { password, passwordHash, roomId }, requester);
            if (client) {
                perClient.set(client, answer);
                const done = () => {
                    if (perClient.get(client) === answer) perClient.delete(client);
                };
                answer.then(done, done);
            }
            return answer;
        },

        /** The owner set this password: it passes at once from now on. */
        remember(roomId, passwordHash, password) {
            remember(roomId, passwordHash, password);
        },

        /** The room's password changed or was removed, or the room is gone. */
        forget(roomId) {
            knownRight.delete(roomId);
        },

        /** A bcrypt hash for a new room password, in line with the checks. */
        hash(password) {
            return gate.run(() => hash(password));
        },

        /**
         * Forgets budgets that have refilled, and the right passwords of rooms
         * whose password is no longer the one they were checked against:
         * `passwordHashOf(roomId)` gives the room's hash now, or null when it
         * has none or is gone.
         */
        prune(passwordHashOf) {
            budget.prune();
            if (!passwordHashOf) return;
            for (const [roomId, entry] of knownRight) {
                let current;
                try {
                    current = passwordHashOf(roomId);
                } catch {
                    continue; // asked again next time
                }
                if (current !== entry.passwordHash) knownRight.delete(roomId);
            }
        },
    };
}

module.exports = { createAttemptBudget, createSemaphore, createRoomPasswordGuard, MAX_WAITING_CHECKS };
