// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Room passwords. Checking one costs a bcrypt comparison, and a wrong one is a
// guess at somebody's party. Only wrong guesses count, per network and per
// room (limits.js); a right password costs nothing, so guests who know it never
// use the budget up, however many of them join or rejoin from one router. The
// budget is looked at before bcrypt runs and refuses only once wrong guesses
// have used it up; a wrong result is charged when bcrypt has said so.
//
// bcryptjs computes on the event loop, about 70 ms per check at cost 10. Run
// asynchronously it hands the loop back between checks (and between 100 ms
// slices of a slow one), and a semaphore keeps at most two under way, so other
// rooms' messages and timers never wait behind more than that, even when many
// networks guess at once. Each socket has one check under way at a time, and
// the same password for the same room from one network, sent while a check of
// it is under way, waits for that check instead of running bcrypt again: a
// venue whose guests all rejoin after a restart costs a few checks, not one
// per guest.

const bcrypt = require('bcryptjs');
const { BUDGETS, createTokenBuckets } = require('./limits');

// bcrypt cost for new room passwords; existing hashes keep their own.
const BCRYPT_COST = 10;
const MAX_CONCURRENT_BCRYPT = 2;
// Checks waiting for bcrypt, server-wide; past this many the answer is
// 'busy'. About 15 checks a second get done, so the last one waits about a
// minute. Every guest of a password room asks again after a restart or a
// Wi-Fi drop, and the app does not ask again when such a rejoin is refused,
// so the line has room for crowds that do not share a network.
const MAX_WAITING_CHECKS = 1000;
const BUSY_RETRY_AFTER_S = 5;

const RIGHT = Object.freeze({ ok: true });
const WRONG = Object.freeze({ ok: false, reason: 'wrong' });
// Nobody waits for the answer any more (socket closed, or it asked for
// another room since): bcrypt did not run, and there is nothing to say.
const DROPPED = Object.freeze({ ok: false, reason: 'dropped' });

function createAttemptBudget({
    perNet = BUDGETS.roomPasswordPerNet,
    perRoom = BUDGETS.roomPasswordPerRoom,
    now = Date.now,
} = {}) {
    const nets = createTokenBuckets(perNet, { now });
    const rooms = createTokenBuckets(perRoom, { now });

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
            return {
                ok: false,
                reason: 'limited',
                scope,
                retryAfter: Math.max(1, Math.ceil(Math.max(netWait, roomWait) / 1000)),
                firstDenial: inARow === 1,
            };
        },

        /** A wrong password from this network for this room. */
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
 * Room password work for the server: the attempt budget, then bcrypt,
 * asynchronously and at most `concurrency` at a time.
 */
function createRoomPasswordGuard({
    budget = createAttemptBudget(),
    compare = (password, passwordHash) => bcrypt.compare(password, passwordHash),
    hash = (password) => bcrypt.hash(password, BCRYPT_COST),
    concurrency = MAX_CONCURRENT_BCRYPT,
    maxWaiting = MAX_WAITING_CHECKS,
} = {}) {
    const gate = createSemaphore(concurrency);
    const underWay = new Map(); // network, room, password -> check
    const perClient = new WeakMap(); // client -> its check under way

    const forget = (map, key, value) => () => {
        if (map.get(key) === value) map.delete(key);
    };

    function start(key, { password, passwordHash, netKey, roomId }, wanted) {
        const check = { passwordHash, wanted: [wanted] };
        check.done = gate.run(async () => {
            if (!check.wanted.some((stillWanted) => stillWanted())) return DROPPED;
            // Wrong guesses checked while this one waited may have used the
            // budget up. Only they count: a crowd that knows the password
            // queues up freely.
            const refused = budget.denial(netKey, roomId);
            if (refused) return refused;
            // A failure of bcrypt itself rejects and is charged to nobody.
            if (await compare(password, passwordHash)) return RIGHT;
            budget.charge(netKey, roomId);
            return WRONG;
        });
        underWay.set(key, check);
        check.done.then(forget(underWay, key, check), forget(underWay, key, check));
        return check;
    }

    return {
        /**
         * Checks a guest's password for a room. `client` (the socket) has one
         * check under way at a time; `wanted()` says whether it still waits
         * for this answer. Resolves with { ok: true }, { ok: false, reason }
         * for reason 'wrong', 'dropped' (nobody waits for the answer), 'busy'
         * (too many checks waiting, with retryAfter), or the budget's denial
         * ({ ok: false, reason: 'limited', ... }). Only 'ok' and 'wrong' come
         * from bcrypt.
         */
        async verify({ password, passwordHash, netKey, roomId, client = null, wanted = () => true }) {
            // Out of guesses already: say so now, not after a wait in line.
            const refused = budget.denial(netKey, roomId);
            if (refused) return refused;

            const key = JSON.stringify([netKey, roomId, password]);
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
                check = sameUnderWay();
            }
            if (check) {
                check.wanted.push(wanted);
            } else {
                const mustWait = gate.running >= concurrency;
                if (mustWait && gate.waiting >= maxWaiting) return { ok: false, reason: 'busy', retryAfter: BUSY_RETRY_AFTER_S };
                check = start(key, { password, passwordHash, netKey, roomId }, wanted);
            }
            if (client) {
                perClient.set(client, check.done);
                check.done.then(forget(perClient, client, check.done), forget(perClient, client, check.done));
            }
            return check.done;
        },

        /** A bcrypt hash for a new room password, in line with the checks. */
        hash(password) {
            return gate.run(() => hash(password));
        },

        prune() {
            budget.prune();
        },
    };
}

module.exports = { createAttemptBudget, createSemaphore, createRoomPasswordGuard, MAX_WAITING_CHECKS };
