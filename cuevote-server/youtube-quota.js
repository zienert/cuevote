// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// The YouTube Data API quota, shared by every room: 10,000 units a day by
// default, counted from midnight Pacific Time, when YouTube resets it. A search
// costs 100 units, a metadata lookup (videos.list) 1.
//
// Searches are what can use the day up, and a guest identity costs nothing to
// make: pacing searches per identity stops one person, not a crowd of made-up
// guests. So the day's total is the guard. Searches stop once the units spent
// today reach 90 % of the quota, owners' searches included; the rest stays for
// the lookups that keep suggestions by link, the Auto-DJ and playback checks
// working. Cache hits and links never count as searches.

const { BUDGETS, createTokenBuckets } = require('./limits');

const SEARCH_UNITS = 100;
const LOOKUP_UNITS = 1;
const DEFAULT_DAILY_UNITS = 10000;
const SEARCH_SHARE = 0.9;

const PACIFIC = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit',
});

/** The quota day a moment belongs to: its date in Pacific Time, YYYY-MM-DD. */
function quotaDay(ms) {
    const part = Object.fromEntries(PACIFIC.formatToParts(new Date(ms)).map(({ type, value }) => [type, value]));
    return `${part.year}-${part.month}-${part.day}`;
}

/**
 * The day's units and the searches per identity. `load` returns what `save`
 * was last given ({ day, spent }), so a restart keeps the day's count.
 * `onPause(spent)` runs once a day, when the first search is turned away.
 */
function createYouTubeQuota({
    dailyUnits = DEFAULT_DAILY_UNITS,
    perIdentity = BUDGETS.youtubeSearchPerIdentity,
    now = Date.now,
    load = () => null,
    save = () => {},
    onPause = () => {},
} = {}) {
    const searchesStopAt = Math.floor(dailyUnits * SEARCH_SHARE);
    const identities = createTokenBuckets(perIdentity, { now });

    let day = quotaDay(now());
    let spent = 0;
    let pauseTold = false;
    try {
        const saved = load();
        if (saved && saved.day === day && Number.isFinite(saved.spent) && saved.spent > 0) spent = saved.spent;
    } catch {
        // Nothing saved that can be read: count from zero.
    }

    const rollOver = () => {
        const today = quotaDay(now());
        if (today === day) return;
        day = today;
        spent = 0;
        pauseTold = false;
    };

    const add = (units) => {
        spent += units;
        try {
            save({ day, spent });
        } catch {
            // Not saved this time: the count in memory goes on.
        }
    };

    return {
        searchesStopAt,

        /**
         * A search that no cache could answer, by `identityId`. { ok: true }
         * counts it. Otherwise nothing is counted, and the answer says why:
         * reason 'paused' when searches are over for the day, or 'identity'
         * with retryAfter (whole seconds) when this identity searches faster
         * than its budget.
         */
        startSearch(identityId) {
            rollOver();
            if (spent + SEARCH_UNITS > searchesStopAt) {
                if (!pauseTold) {
                    pauseTold = true;
                    onPause(spent);
                }
                return { ok: false, reason: 'paused' };
            }
            if (!identities.take(identityId)) {
                return { ok: false, reason: 'identity', retryAfter: Math.max(1, Math.ceil(identities.waitMs(identityId) / 1000)) };
            }
            add(SEARCH_UNITS);
            return { ok: true };
        },

        /** A metadata lookup (videos.list) goes out: 1 unit, never refused. */
        noteLookup() {
            rollOver();
            add(LOOKUP_UNITS);
        },

        /** Units counted since the last midnight Pacific Time. */
        spentToday() {
            rollOver();
            return spent;
        },

        /** Forgets identities whose budget is full again. */
        prune() {
            identities.prune();
        },
    };
}

module.exports = { createYouTubeQuota, quotaDay, SEARCH_UNITS, LOOKUP_UNITS, DEFAULT_DAILY_UNITS };
