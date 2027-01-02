// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Budgets for work that costs the server something, counted per key: a person,
// a device, a room. Never a network: a venue's guests, hundreds of them, share
// one. Each budget is a token bucket held in memory: `capacity` attempts at
// once, refilled evenly over `windowMs`. A budget of 5 per minute therefore
// allows a burst of 5, then one more every 12 seconds.

// Every budget in one table, so the numbers can be read and tuned together.
const BUDGETS = Object.freeze({
    // Wrong room passwords (room-password.js); right ones never count. Per
    // device and room: 10 at once, then one every 6 s.
    roomPasswordPerDevice: Object.freeze({ capacity: 10, windowMs: 60 * 1000 }),
    // Per room, whoever sends them: 30 a minute, with 300 in reserve for the
    // typos of a crowd that arrives at once. A four-digit PIN still takes more
    // than two and a half hours to guess on average.
    roomPasswordPerRoom: Object.freeze({ capacity: 300, windowMs: 10 * 60 * 1000 }),
    // YouTube searches no cache could answer, per identity (an account or a
    // guest id, over all its sockets): 3 at once, then one every 4 s. The whole
    // service has a pot of 100 searches a day (youtube-quota.js), which caps
    // the total for everybody.
    youtubeSearchPerIdentity: Object.freeze({ capacity: 3, windowMs: 12 * 1000 }),
    // Reports, per reporter (an account or a guest id): someone reporting a few
    // entries of one bad queue in a row. A guest id costs nothing, so this
    // slows a person, not a script. What many reporters together can do is
    // bounded elsewhere (moderation.js): only accounts at least a week old take
    // a channel out of the lobby, the open reports of everyone else are capped
    // for the whole server (REPORT_CAPS), and the operator gets at most one
    // message a minute.
    reportPerReporter: Object.freeze({ capacity: 5, windowMs: 10 * 60 * 1000 }),
    // Proofs of a consent (consent-proofs.js), so that nobody fills the disk
    // with made-up ones. A device tells one or two per visit, and up to 20 that
    // waited for the server. Everybody together: 100,000 a day.
    consentPerDevice: Object.freeze({ capacity: 20, windowMs: 20 * 60 * 1000 }),
    consentsTogether: Object.freeze({ capacity: 100000, windowMs: 24 * 60 * 60 * 1000 }),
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
            // Rested: it had more than the one token that just came in.
            const rested = tokens >= Math.min(2, capacity);
            store(key, tokens - 1, rested ? 0 : (buckets.get(key)?.denied || 0));
            return true;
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
         * 1 for the first refusal since it last had a token to spare, so a
         * caller can log a run of refusals once. A key that spends each token
         * as it comes in is still in the same run.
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
