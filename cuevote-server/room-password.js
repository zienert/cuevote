// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Room passwords. Checking one costs a bcrypt comparison, and a wrong one is a
// guess at somebody's party.
//
// Nothing here counts per network or address: hundreds of guests of one venue
// share both, arrive within minutes, and some of them mistype. What counts are
// wrong passwords, in two budgets (limits.js):
//
// - Per device and room, where a device is the account or guest id its socket
//   has proven, or else the socket itself. One device cannot use up a room's
//   budget.
// - Per room, whoever sends them. This is the limit on guessing: a script can
//   be as many devices as it likes.
//
// An attempt goes through these steps:
//
// 1. Whoever got in with the room's password gets in with it again at once,
//    whatever the budgets. Phones drop off and come back all evening, and
//    somebody guessing at the door must not keep them out. It tells them
//    nothing: they know the password. They stay known when they sign in or out
//    while they are in the room (rememberInside).
// 2. Every other attempt takes a token of its device and one of the room. With
//    none left, the answer is the same for every password, the right one too,
//    before anything about the password is looked up: letting the right one
//    through would show it among any number of guesses. A device without a
//    token is 'limited'. A room without one is 'crowded', which lasts about
//    two seconds unless more wrong passwords keep coming, and the app sends
//    the join again by itself.
// 3. A password that was wrong for this room in the last ten minutes is
//    answered from memory and costs the room nothing: a typo many guests make
//    counts once.
// 4. Once the room's right password is known, because a guest got in with it
//    or the owner set it, it decides at once, right or wrong. Otherwise bcrypt
//    checks the password, in line. The same password sent while its check is
//    under way waits for that check and costs the room nothing either. With
//    the line full the answer is 'busy'.
// 5. A right password gives both tokens back, so it never counts. A wrong one
//    keeps them spent.
//
// To compare passwords in memory, each one is turned into an HMAC of the room,
// the room's password hash and the bytes bcrypt reads of the password, under a
// key that exists only in this process's memory. Nothing of it is ever written
// anywhere. Passwords bcrypt cannot tell apart get one HMAC, and only those,
// so an answer from memory is always bcrypt's. A new password hash for the
// room changes every HMAC, so nothing learnt about the old one carries over.
//
// bcryptjs computes on the event loop, about 70 ms per check at cost 10. Run
// asynchronously it hands the loop back between checks (and between 100 ms
// slices of a slow one), and a semaphore keeps at most two under way, so other
// rooms' messages and timers never wait behind more than that. Each socket has
// one attempt under way at a time.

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
const BUSY_RETRY_AFTER_S = 5;
// How long a room's wrong passwords are answered from memory after their last
// use, and how many are kept at most, server-wide (about 150 bytes each). Past
// that the one unused longest goes first, and repeating it costs a token again.
const WRONG_FOR_MS = 10 * 60 * 1000;
const MAX_KNOWN_WRONG = 200_000;
// How long somebody who got in gets in again whatever the budgets, counted
// from their last join, and how many such people a room remembers.
const INSIDE_FOR_MS = 12 * 60 * 60 * 1000;
const MAX_INSIDE_PER_ROOM = 10_000;

const RIGHT = Object.freeze({ ok: true });
const WRONG = Object.freeze({ ok: false, reason: 'wrong' });
// Answered from memory, so the caller need not log it again.
const WRONG_AGAIN = Object.freeze({ ok: false, reason: 'wrong', again: true });
const BUSY = Object.freeze({ ok: false, reason: 'busy', retryAfter: BUSY_RETRY_AFTER_S });
// Nobody waits for the answer any more (socket closed, or it asked for
// another room since): there is nothing to say.
const DROPPED = Object.freeze({ ok: false, reason: 'dropped' });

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
 * Room password work for the server: the two budgets, the wrong and right
 * passwords seen so far, then bcrypt, asynchronously and at most `concurrency`
 * at a time.
 */
function createRoomPasswordGuard({
    perDevice = BUDGETS.roomPasswordPerDevice,
    perRoom = BUDGETS.roomPasswordPerRoom,
    compare = (password, passwordHash) => bcrypt.compare(password, passwordHash),
    hash = (password) => bcrypt.hash(password, BCRYPT_COST),
    concurrency = MAX_CONCURRENT_BCRYPT,
    maxWaiting = MAX_WAITING_CHECKS,
    maxKnownWrong = MAX_KNOWN_WRONG,
    maxInsidePerRoom = MAX_INSIDE_PER_ROOM,
    now = Date.now,
} = {}) {
    const devices = createTokenBuckets(perDevice, { now }); // by device and room
    const rooms = createTokenBuckets(perRoom, { now });
    const gate = createSemaphore(concurrency);
    const macKey = crypto.randomBytes(32); // made at start, never stored
    // room -> { passwordHash, mac, inside } of its right password; `inside`
    // has the people who got in with it: identity -> until.
    const knownRight = new Map();
    // candidate -> until: wrong passwords, in the order of their last use, the
    // one unused longest first. A candidate names its room (macOf).
    const knownWrong = new Map();
    const underWay = new Map(); // candidate -> its check while it waits or runs
    const perClient = new WeakMap(); // client -> its attempt under way
    const clientNumbers = new WeakMap(); // client without an identity -> its number
    let lastClientNumber = 0;

    const macOf = (roomId, passwordHash, password) => crypto
        .createHmac('sha256', macKey)
        .update(`${roomId}\0${passwordHash}\0`)
        .update(bcryptInput(password, passwordHash))
        .digest();

    // What a device's budget for a room is kept under.
    function deviceKey(identity, client, roomId) {
        if (identity) return JSON.stringify([identity, roomId]);
        if (client && !clientNumbers.has(client)) clientNumbers.set(client, ++lastClientNumber);
        return JSON.stringify([client ? clientNumbers.get(client) : 0, roomId]);
    }

    // What is known about the room's password, while the room still has the
    // hash it was checked against.
    function rightOf(roomId, passwordHash) {
        const entry = knownRight.get(roomId);
        return entry !== undefined && entry.passwordHash === passwordHash ? entry : null;
    }

    function noteRight(roomId, passwordHash, mac) {
        const entry = rightOf(roomId, passwordHash) || { passwordHash, mac, inside: new Map() };
        knownRight.set(roomId, entry);
        return entry;
    }

    function noteInside(entry, identity) {
        if (!identity) return;
        entry.inside.delete(identity);
        entry.inside.set(identity, now() + INSIDE_FOR_MS);
        if (entry.inside.size > maxInsidePerRoom) entry.inside.delete(entry.inside.keys().next().value);
    }

    // Whether this password was wrong lately. A use keeps the answer ten more
    // minutes.
    function isKnownWrong(candidate) {
        const until = knownWrong.get(candidate);
        if (until === undefined) return false;
        knownWrong.delete(candidate);
        if (until <= now()) return false;
        knownWrong.set(candidate, now() + WRONG_FOR_MS);
        return true;
    }

    function noteWrong(candidate) {
        knownWrong.delete(candidate);
        knownWrong.set(candidate, now() + WRONG_FOR_MS);
        while (knownWrong.size > maxKnownWrong) knownWrong.delete(knownWrong.keys().next().value);
    }

    // The refusal of a budget without a token: { ok: false, reason, retryAfter
    // (whole seconds until it has one), firstDenial }.
    function refusal(buckets, key, reason) {
        const retryAfter = Math.max(1, Math.ceil(buckets.waitMs(key) / 1000));
        return { ok: false, reason, retryAfter, firstDenial: buckets.noteDenied(key) === 1 };
    }

    // The client's answer from a check; its next attempt waits for it.
    function waitFor(check, { client, wanted, identity, device }) {
        const answer = new Promise((resolve, reject) => {
            check.requesters.push({ wanted, identity, device, resolve, reject });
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
    // waits or runs. Its room has paid one token for it, each device its own.
    function start(candidate, { password, passwordHash, roomId, mac }) {
        const check = { requesters: [] };
        underWay.set(candidate, check);
        const end = () => {
            if (underWay.get(candidate) === check) underWay.delete(candidate);
        };
        const refundAll = () => {
            rooms.refund(roomId);
            for (const requester of check.requesters) devices.refund(requester.device);
        };
        const answerAll = (outcome) => {
            end();
            for (const requester of check.requesters) {
                requester.resolve(requester.wanted() ? outcome : DROPPED);
            }
        };

        gate.run(async () => {
            // Nobody waits for the answer any more: bcrypt does not run, and
            // the tokens stay spent.
            if (!check.requesters.some((requester) => requester.wanted())) return answerAll(DROPPED);
            // Known by now: no bcrypt. A failure of bcrypt itself rejects,
            // and costs nobody anything.
            const known = rightOf(roomId, passwordHash);
            const right = known ? crypto.timingSafeEqual(known.mac, mac) : await compare(password, passwordHash);
            if (!right) {
                noteWrong(candidate);
                return answerAll(WRONG);
            }
            const entry = noteRight(roomId, passwordHash, mac);
            for (const requester of check.requesters) noteInside(entry, requester.identity);
            refundAll();
            return answerAll(RIGHT);
        }).catch((err) => {
            end();
            refundAll();
            for (const requester of check.requesters) requester.reject(err);
        });
        return check;
    }

    return {
        /**
         * Checks a guest's password for a room. `identity` is the account or
         * guest id the guest has proven, if any. `client` (the socket) has one
         * attempt under way at a time; `wanted()` says whether it still waits
         * for this answer. Resolves with { ok: true }, or { ok: false, reason }
         * for reason 'wrong' (with `again` when it was known), 'dropped'
         * (nobody waits for the answer), or, with retryAfter in seconds and
         * the same for every password, 'limited' (this device), 'crowded'
         * (this room) or 'busy' (too many checks waiting, server-wide).
         */
        async verify({ password, passwordHash, roomId, identity = null, client = null, wanted = () => true }) {
            for (let previous = client && perClient.get(client); previous; previous = perClient.get(client)) {
                await previous.catch(() => {});
                if (!wanted()) return DROPPED;
            }
            const mac = macOf(roomId, passwordHash, password);
            const known = rightOf(roomId, passwordHash);

            // 1. Got in before, and with the right password again.
            if (known && identity && known.inside.get(identity) > now() && crypto.timingSafeEqual(known.mac, mac)) {
                noteInside(known, identity);
                return RIGHT;
            }

            // 2. A token of the device and one of the room, or the same
            // refusal for every password.
            const device = deviceKey(identity, client, roomId);
            if (!devices.take(device)) return refusal(devices, device, 'limited');
            if (!rooms.take(roomId)) {
                devices.refund(device); // nothing was said about its password
                return refusal(rooms, roomId, 'crowded');
            }

            // 3. Wrong a moment ago is wrong now.
            const candidate = mac.toString('base64');
            if (isKnownWrong(candidate)) {
                rooms.refund(roomId);
                return WRONG_AGAIN;
            }

            // 4. The room's right password decides at once.
            if (known) {
                if (!crypto.timingSafeEqual(known.mac, mac)) {
                    noteWrong(candidate);
                    return WRONG;
                }
                rooms.refund(roomId);
                devices.refund(device);
                noteInside(known, identity);
                return RIGHT;
            }

            // Or bcrypt does, in line, once for everybody who sends this
            // password meanwhile.
            const requester = { client, wanted, identity, device };
            const pending = underWay.get(candidate);
            if (pending) {
                rooms.refund(roomId);
                return waitFor(pending, requester);
            }
            if (gate.running >= concurrency && gate.waiting >= maxWaiting) {
                // The room's token stays spent. Free guesses would show which
                // password a guest is having checked: the only one that waits
                // instead of being 'busy'.
                devices.refund(device);
                return BUSY;
            }
            return waitFor(start(candidate, { password, passwordHash, roomId, mac }), requester);
        },

        /**
         * Somebody in the room has the identity `identity` now: they are known
         * under it too the next time they send the right password. Nothing
         * happens while the room's right password is not known.
         */
        rememberInside(roomId, passwordHash, identity) {
            const known = rightOf(roomId, passwordHash);
            if (known) noteInside(known, identity);
        },

        /** The owner set this password: it needs no bcrypt for the guests. */
        remember(roomId, passwordHash, password) {
            noteRight(roomId, passwordHash, macOf(roomId, passwordHash, password));
        },

        /** A bcrypt hash for a new room password, in line with the checks. */
        hash(password) {
            return gate.run(() => hash(password));
        },

        /**
         * Forgets budgets that have refilled, wrong passwords unused for ten
         * minutes, people who got in more than twelve hours ago, and the right
         * password of rooms whose password is no longer the one it was checked
         * against: `passwordHashOf(roomId)` gives the room's hash now, or null
         * when it has none or is gone.
         */
        prune(passwordHashOf) {
            devices.prune();
            rooms.prune();
            const t = now();
            for (const [candidate, until] of knownWrong) {
                if (until <= t) knownWrong.delete(candidate);
            }
            for (const [roomId, entry] of knownRight) {
                for (const [identity, until] of entry.inside) {
                    if (until <= t) entry.inside.delete(identity);
                }
                if (!passwordHashOf) continue;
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

module.exports = { createSemaphore, createRoomPasswordGuard, MAX_WAITING_CHECKS, MAX_KNOWN_WRONG, MAX_INSIDE_PER_ROOM };
