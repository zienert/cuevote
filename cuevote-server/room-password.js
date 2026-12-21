// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Room passwords. Checking one costs a bcrypt comparison, and a wrong one is a
// guess at somebody's party.
//
// Each password is first turned into an HMAC of the room, the room's password
// hash and the bytes bcrypt reads of the password, under a key that exists
// only in this process's memory. Nothing of it is ever written anywhere.
// Passwords bcrypt cannot tell apart get one HMAC, and only those, so an answer
// from memory is always bcrypt's. A new password hash for the room changes
// every HMAC, so nothing learnt about the old one carries over.
//
// A network is what client-ip.js passwordNetKey makes of the guest's address:
// the address itself for IPv4, the /48 for IPv6. Its tokens, the wrong
// passwords and the checks under way it paid for, and its count of waiting
// checks are all kept under that key.
//
// - A network without a token for the room (limits.js) gets the same refusal
//   for every password, before anything about the password is looked up.
//   Guessing at one room leaves its tokens for other rooms alone.
// - A wrong password a network has already paid for in a room is answered
//   from memory at no cost, for ten minutes after its last use: the same typo
//   again costs nothing. At most MAX_PAID_WRONG such answers are kept,
//   server-wide; past that the one unused longest goes first, and repeating
//   it only costs a token again. A password whose check the network has paid for and
//   that is still under way waits for that check, also at no cost.
// - Any other password, the right one too, first takes one of the network's
//   tokens for the room. The right one does not pass for free because a guest
//   on the same network got in with it before: that would show it to anyone
//   who shares the network (venue Wi-Fi, carrier NAT) among their guesses, at
//   no cost.
// - Then, once a guest got in with the room's right password since the start
//   or the owner set it, that decides at once: right or wrong, without bcrypt
//   and whatever the line. Otherwise bcrypt checks it, in line; with the line
//   full, or with MAX_WAITING_PER_NET checks of this network waiting over all
//   rooms, the answer is 'busy', the same for every password.
// - A right password gives its token back at once. A wrong one or a busy
//   answer keeps it spent, and a wrong one is remembered as paid for.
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
// password bcrypt has to check is 'busy'. About 15 checks a second get done,
// so the last one waits about a minute.
const MAX_WAITING_CHECKS = 1000;
// Checks one network may have waiting for their answer, in line or under way,
// over all rooms; past this many its next password for bcrypt is 'busy' too.
// A network guessing at many rooms cannot fill the line on its own.
const MAX_WAITING_PER_NET = 20;
const BUSY_RETRY_AFTER_S = 5;
// How long a network's paid-for wrong passwords are answered from memory after
// their last use, and how many are kept at most (about 280 bytes each, so
// about 56 MB when full).
const PAID_FOR_MS = 10 * 60 * 1000;
const MAX_PAID_WRONG = 200_000;

const RIGHT = Object.freeze({ ok: true });
const WRONG = Object.freeze({ ok: false, reason: 'wrong' });
const BUSY = Object.freeze({ ok: false, reason: 'busy', retryAfter: BUSY_RETRY_AFTER_S });
// A network's last token went in the moment between two looks at it.
const AGAIN_SOON = Object.freeze({ ok: false, reason: 'limited', retryAfter: 1, firstDenial: false });
// Nobody waits for the answer any more (socket closed, or it asked for
// another room since): there is nothing to say.
const DROPPED = Object.freeze({ ok: false, reason: 'dropped' });

function createAttemptBudget({ perNetAndRoom = BUDGETS.roomPasswordPerNetAndRoom, now = Date.now } = {}) {
    // Each network has a budget of its own for each room.
    const nets = createTokenBuckets(perNetAndRoom, { now });
    const netIn = (netKey, roomId) => JSON.stringify([netKey, roomId]);

    return {
        /**
         * Null while this network may try a new password in this room;
         * otherwise why not: { ok: false, reason: 'limited', retryAfter
         * (whole seconds until it can again), firstDenial }.
         */
        denial(netKey, roomId) {
            const key = netIn(netKey, roomId);
            const waitMs = nets.waitMs(key);
            if (waitMs === 0) return null;
            return {
                ok: false,
                reason: 'limited',
                retryAfter: Math.max(1, Math.ceil(waitMs / 1000)),
                firstDenial: nets.noteDenied(key) === 1,
            };
        },

        /** Takes the network's token for a new password in this room. False if it has none. */
        reserve(netKey, roomId) {
            return nets.take(netIn(netKey, roomId));
        },

        /** Gives the token back: the password was right, or was not checked. */
        refund(netKey, roomId) {
            nets.refund(netIn(netKey, roomId));
        },

        /** Forgets budgets that are full again. */
        prune() {
            nets.prune();
        },
    };
}

/**
 * The 72 bytes bcrypt reads of a password, built as bcryptjs builds them: its
 * UTF-8, with a lone surrogate as three bytes of its own, then a zero byte for
 * $2a$, $2b$ and $2y$ hashes, repeated and cut at 72. Passwords that give the
 * same bytes are one password to bcrypt (the same first 72 bytes; 'ab' and
 * 'ab\0ab'), and passwords that give different bytes are not.
 */
function bcryptInput(password, passwordHash) {
    const bytes = [];
    for (let i = 0; i < password.length; i++) {
        let c = password.charCodeAt(i);
        if (c < 0x80) {
            bytes.push(c);
        } else if (c < 0x800) {
            bytes.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
        } else if ((c & 0xfc00) === 0xd800 && (password.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
            c = 0x10000 + ((c & 0x3ff) << 10) + (password.charCodeAt(++i) & 0x3ff);
            bytes.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 0x3f), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
        } else {
            bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
        }
    }
    if (passwordHash.charAt(2) >= 'a') bytes.push(0);
    const key = Buffer.alloc(72);
    for (let i = 0; i < key.length && bytes.length > 0; i++) key[i] = bytes[i % bytes.length];
    return key;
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
 * Room password work for the server: the budgets, the wrong passwords each
 * network has paid for, the right passwords seen so far, then bcrypt,
 * asynchronously and at most `concurrency` at a time.
 */
function createRoomPasswordGuard({
    budget = createAttemptBudget(),
    compare = (password, passwordHash) => bcrypt.compare(password, passwordHash),
    hash = (password) => bcrypt.hash(password, BCRYPT_COST),
    concurrency = MAX_CONCURRENT_BCRYPT,
    maxWaiting = MAX_WAITING_CHECKS,
    maxWaitingPerNet = MAX_WAITING_PER_NET,
    maxPaidWrong = MAX_PAID_WRONG,
    now = Date.now,
} = {}) {
    const gate = createSemaphore(concurrency);
    const macKey = crypto.randomBytes(32); // made at start, never stored
    const knownRight = new Map(); // room -> { passwordHash, mac } of its right password
    // `${netKey} ${candidate}` -> until: the wrong passwords each network has
    // paid for, in the order of their last use, the one unused longest first.
    const paidWrong = new Map();
    // candidate -> its check while it waits or runs.
    const underWay = new Map();
    const waitingOf = new Map(); // netKey -> its checks waiting for their answer
    const perClient = new WeakMap(); // client -> its attempt under way

    const macOf = (roomId, passwordHash, password) => crypto
        .createHmac('sha256', macKey)
        .update(`${roomId}\0${passwordHash}\0`)
        .update(bcryptInput(password, passwordHash))
        .digest();

    // Whether a password is right, from the room's right password, once a
    // guest got in with it or the owner set it, while the room still has the
    // hash it was checked against. Null when there is none.
    function knownAnswer(roomId, passwordHash, mac) {
        const entry = knownRight.get(roomId);
        if (entry === undefined || entry.passwordHash !== passwordHash) return null;
        return crypto.timingSafeEqual(entry.mac, mac);
    }

    // Whether this network paid for this password and was told it is wrong.
    // A use keeps the answer ten more minutes.
    function isPaidWrong(netKey, candidate) {
        const key = `${netKey} ${candidate}`;
        const until = paidWrong.get(key);
        if (until === undefined) return false;
        paidWrong.delete(key);
        if (until <= now()) return false;
        paidWrong.set(key, now() + PAID_FOR_MS);
        return true;
    }

    function notePaidWrong(netKey, candidate) {
        const key = `${netKey} ${candidate}`;
        paidWrong.delete(key);
        paidWrong.set(key, now() + PAID_FOR_MS);
        while (paidWrong.size > maxPaidWrong) paidWrong.delete(paidWrong.keys().next().value);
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

    // The network paid a token for this check and waits for it until it ends.
    function addNet(check, netKey) {
        if (check.nets.has(netKey)) return;
        check.nets.add(netKey);
        waitingOf.set(netKey, (waitingOf.get(netKey) || 0) + 1);
    }

    // One check for everybody who sends this password for this room while it
    // waits or runs. `check.nets` are the networks that paid a token for it.
    function start(candidate, { password, passwordHash, roomId, mac }) {
        const check = { nets: new Set(), requesters: [] };
        underWay.set(candidate, check);
        let ended = false;
        const settled = () => {
            if (ended) return;
            ended = true;
            if (underWay.get(candidate) === check) underWay.delete(candidate);
            for (const netKey of check.nets) {
                const left = waitingOf.get(netKey) - 1;
                if (left > 0) waitingOf.set(netKey, left);
                else waitingOf.delete(netKey);
            }
        };
        const answerAll = (outcome) => {
            settled();
            for (const requester of check.requesters) {
                requester.resolve(requester.wanted() ? outcome : DROPPED);
            }
        };

        gate.run(async () => {
            // Nobody waits for the answer any more: bcrypt does not run, and
            // the networks' tokens stay spent.
            if (!check.requesters.some((requester) => requester.wanted())) return answerAll(DROPPED);
            // Known by now: no bcrypt. A failure of bcrypt itself rejects,
            // and costs nobody anything.
            const right = knownAnswer(roomId, passwordHash, mac) ?? await compare(password, passwordHash);
            if (right) {
                knownRight.set(roomId, { passwordHash, mac });
                for (const netKey of check.nets) budget.refund(netKey, roomId);
            } else {
                // Every network that paid learns the answer, also when its
                // socket has gone since.
                for (const netKey of check.nets) notePaidWrong(netKey, candidate);
            }
            return answerAll(right ? RIGHT : WRONG);
        }).catch((err) => {
            settled();
            for (const netKey of check.nets) budget.refund(netKey, roomId);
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
         * (too many checks waiting, server-wide or of this network, with
         * retryAfter), or 'limited' (a budget's refusal, the same for every
         * password).
         */
        async verify({ password, passwordHash, netKey, roomId, client = null, wanted = () => true }) {
            for (let previous = client && perClient.get(client); previous; previous = perClient.get(client)) {
                await previous.catch(() => {});
                if (!wanted()) return DROPPED;
            }
            // Without a token for this room, every password gets the same
            // refusal before anything about it is looked up: neither a
            // remembered answer nor a check under way may tell right from
            // wrong then.
            const refused = budget.denial(netKey, roomId);
            if (refused) return refused;

            const mac = macOf(roomId, passwordHash, password);
            const candidate = mac.toString('base64');

            // Already paid for by this network: a wrong answer it got, or a
            // check still under way.
            if (isPaidWrong(netKey, candidate)) return WRONG;
            const pending = underWay.get(candidate);
            if (pending && pending.nets.has(netKey)) return waitFor(pending, client, wanted);

            // Any other password takes a token, the right one too.
            if (!budget.reserve(netKey, roomId)) return AGAIN_SOON;

            // With the room's right password known, the answer is at hand:
            // right gives the token back, wrong keeps it and is remembered.
            const known = knownAnswer(roomId, passwordHash, mac);
            if (known) {
                budget.refund(netKey, roomId);
                return RIGHT;
            }
            if (known === false) {
                notePaidWrong(netKey, candidate);
                return WRONG;
            }

            // Only a password for bcrypt waits in line. With the line full,
            // or with this network's share of it taken, every such password
            // gets the same answer, and the token stays spent: free guesses
            // would show which password a fellow guest is having checked, the
            // only one that waits (above) instead of being 'busy'.
            if (gate.running >= concurrency && gate.waiting >= maxWaiting) return BUSY;
            if ((waitingOf.get(netKey) || 0) >= maxWaitingPerNet) return BUSY;
            const check = pending || start(candidate, { password, passwordHash, roomId, mac });
            addNet(check, netKey);
            return waitFor(check, client, wanted);
        },

        /** The owner set this password: it needs no bcrypt for the guests. */
        remember(roomId, passwordHash, password) {
            knownRight.set(roomId, { passwordHash, mac: macOf(roomId, passwordHash, password) });
        },

        /** A bcrypt hash for a new room password, in line with the checks. */
        hash(password) {
            return gate.run(() => hash(password));
        },

        /**
         * Forgets budgets that have refilled, wrong answers unused for ten
         * minutes, and the right password of rooms whose password is no
         * longer the one it was checked against: `passwordHashOf(roomId)`
         * gives the room's hash now, or null when it has none or is gone.
         */
        prune(passwordHashOf) {
            budget.prune();
            const t = now();
            for (const [key, until] of paidWrong) {
                if (until <= t) paidWrong.delete(key);
            }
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

module.exports = { createAttemptBudget, createSemaphore, createRoomPasswordGuard, MAX_WAITING_CHECKS, MAX_WAITING_PER_NET, MAX_PAID_WRONG };
