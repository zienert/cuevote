// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Budgets for work that costs the server something, counted per key: a network
// (client-ip.js netKey) in a room, a room, an identity. Each budget is a token bucket held
// in memory: `capacity` attempts at once, refilled evenly over `windowMs`. A
// budget of 5 per minute therefore allows a burst of 5, then one more every 12
// seconds.

// Every budget in one table, so the numbers can be read and tuned together.
const BUDGETS = Object.freeze({
    // Room passwords (room-password.js), per network and room: guessing at
    // one room leaves the network's budget for other rooms alone. Each
    // password a network has not tried yet in the room, the right one too,
    // takes one of its tokens before it is checked; a right one gives it back
    // at once. A wrong password the network
    // has tried is answered from memory at no cost, so the guests of a venue,
    // who share its network, spend tokens on new typos only. Each check costs
    // a bcrypt comparison on the event loop (~70 ms), and a wrong one is a
    // guess at somebody's party.
    roomPasswordPerNetAndRoom: Object.freeze({ capacity: 20, windowMs: 60 * 1000 }),
    // Wrong passwords per room, from all networks together. To use it up
    // within a minute a stranger needs five networks, and that keeps only
    // networks out that nobody has got in from yet.
    roomPasswordPerRoom: Object.freeze({ capacity: 100, windowMs: 60 * 1000 }),
    // YouTube searches no cache could answer, per identity (an account or a
    // guest id, over all its sockets): 3 at once, then one every 4 s. The whole
    // service has a pot of 100 searches a day (youtube-quota.js), which caps
    // the total for everybody.
    youtubeSearchPerIdentity: Object.freeze({ capacity: 3, windowMs: 12 * 1000 }),
});

/**
 * One token bucket per key. A key that has never spent anything, or has
 * refilled completely, holds no memory.
 */
function createTokenBuckets({ capacity, windowMs }, { now = Date.now } = {}) {
    const perMs = capacity / windowMs;
    const buckets = new Map(); // key -> { tokens, at, denied }

    // Tokens a key holds right now. A clock that steps back refills nothing.
    const tokensOf = (key) => {
        const bucket = buckets.get(key);
        if (!bucket) return capacity;
        return Math.min(capacity, bucket.tokens + Math.max(0, now() - bucket.at) * perMs);
    };

    const store = (key, tokens, denied) => {
        if (tokens >= capacity && !denied) buckets.delete(key);
        else buckets.set(key, { tokens, at: now(), denied });
    };

    return {
        /** Milliseconds until `key` has a token; 0 when it has one now. */
        waitMs(key) {
            const tokens = tokensOf(key);
            return tokens >= 1 ? 0 : Math.ceil((1 - tokens) / perMs);
        },

        /** Spends a token. False, spending nothing, when there is none. */
        take(key) {
            const tokens = tokensOf(key);
            if (tokens < 1) return false;
            store(key, tokens - 1, 0);
            return true;
        },

        /**
         * Spends a token even when there is none, for a cost that is only
         * known afterwards (a wrong password). The bucket goes into debt and
         * refills from there.
         */
        charge(key) {
            store(key, tokensOf(key) - 1, 0);
        },

        /**
         * Gives back a token that was taken for work that cost nothing in the
         * end (a right password). Never past the capacity.
         */
        refund(key) {
            const bucket = buckets.get(key);
            if (bucket) store(key, Math.min(capacity, tokensOf(key) + 1), bucket.denied);
        },

        /**
         * Notes that `key` was turned away. Returns how many times in a row:
         * 1 for the first refusal since it last got a token, so a caller can
         * log a run of refusals once instead of once per message.
         */
        noteDenied(key) {
            const denied = (buckets.get(key)?.denied || 0) + 1;
            store(key, tokensOf(key), denied);
            return denied;
        },

        /** Forgets keys that have refilled completely. */
        prune() {
            for (const key of [...buckets.keys()]) {
                if (tokensOf(key) >= capacity) buckets.delete(key);
            }
        },

        get size() {
            return buckets.size;
        },
    };
}

module.exports = { BUDGETS, createTokenBuckets };
