// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// The YouTube Data API quota, shared by every room and counted per day from
// midnight Pacific Time, when YouTube resets it. Searches (search.list) have a
// pot of their own: 100 calls a day by default. Every other call draws on
// 10,000 units a day; a metadata lookup (videos.list) costs 1.
//
// The search pot is what runs out, and a guest identity costs nothing to make:
// pacing searches per identity stops one person, not a crowd of made-up
// guests. So the day's count is the guard. Searches stop, owners' included,
// once the day's calls reach the pot, or once YouTube answers a search with
// quotaExceeded. Lookups keep links, the Auto-DJ and playback checks working
// then. They stop once the day's units are spent, or once YouTube answers one
// of them with quotaExceeded: its terms allow no attempt to go beyond a quota.
// Cache hits and links are no searches.

const { BUDGETS, createTokenBuckets } = require('./limits');

const DEFAULT_SEARCH_CALLS = 100;
const DEFAULT_DAILY_UNITS = 10000;
const LOOKUP_UNITS = 1;

const PACIFIC = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit',
});

/** The quota day a moment belongs to: its date in Pacific Time, YYYY-MM-DD. */
function quotaDay(ms) {
    const part = Object.fromEntries(PACIFIC.formatToParts(new Date(ms)).map(({ type, value }) => [type, value]));
    return `${part.year}-${part.month}-${part.day}`;
}

/** Whether a YouTube Data API answer, read or as text, says the quota is used up. */
function isQuotaExceeded(body) {
    if (typeof body === 'string') return body.includes('"quotaExceeded"');
    const errors = body && body.error && body.error.errors;
    return Array.isArray(errors) && errors.some((e) => e && e.reason === 'quotaExceeded');
}

const count = (value) => (Number.isInteger(value) && value > 0 ? value : 0);

/**
 * The day's searches and lookup units, and the searches per identity. `load`
 * returns what `save` was last given ({ day, searches, units, searchesOut }),
 * so a restart keeps the day's count. `onLimit(kind, used)` runs once a day
 * per kind: 'searches' when the first search is turned away, 'units' when the
 * lookups reach the day's units.
 */
function createYouTubeQuota({
    searchCalls = DEFAULT_SEARCH_CALLS,
    dailyUnits = DEFAULT_DAILY_UNITS,
    perIdentity = BUDGETS.youtubeSearchPerIdentity,
    now = Date.now,
    load = () => null,
    save = () => {},
    onLimit = () => {},
} = {}) {
    const identities = createTokenBuckets(perIdentity, { now });

    let day = quotaDay(now());
    let searches = 0;
    let units = 0;
    let searchesOut = false; // YouTube said the search pot is spent
    const told = new Set();
    try {
        const saved = load();
        if (saved && saved.day === day) {
            searches = count(saved.searches);
            units = count(saved.units);
            searchesOut = saved.searchesOut === true;
        }
    } catch {
        // Nothing saved that can be read: count from zero.
    }

    const rollOver = () => {
        const today = quotaDay(now());
        if (today === day) return;
        day = today;
        searches = 0;
        units = 0;
        searchesOut = false;
        told.clear();
    };

    const store = () => {
        try {
            save({ day, searches, units, searchesOut });
        } catch {
            // Not saved this time: the count in memory goes on.
        }
    };

    const tell = (kind, used) => {
        if (told.has(kind)) return;
        told.add(kind);
        onLimit(kind, used);
    };

    return {
        /**
         * A search that no cache could answer, by `identityId`. { ok: true }
         * counts it. Otherwise nothing is counted, and the answer says why:
         * reason 'paused' when the day's searches are spent, or 'identity'
         * with retryAfter (whole seconds) when this identity searches faster
         * than its budget.
         */
        startSearch(identityId) {
            rollOver();
            if (searchesOut || searches >= searchCalls) {
                tell('searches', searches);
                return { ok: false, reason: 'paused' };
            }
            if (!identities.take(identityId)) {
                return { ok: false, reason: 'identity', retryAfter: Math.max(1, Math.ceil(identities.waitMs(identityId) / 1000)) };
            }
            searches++;
            store();
            return { ok: true };
        },

        /** YouTube answered a search with quotaExceeded: no more until the reset. */
        searchesRanOut() {
            rollOver();
            searchesOut = true;
            store();
            tell('searches', searches);
        },

        /**
         * A metadata lookup (videos.list) is about to go out: counted. Throws
         * once the day's units are spent, and then nothing may go out until
         * the reset: whoever asks goes on as without an answer from YouTube.
         */
        startLookup() {
            rollOver();
            if (units >= dailyUnits) throw Object.assign(new Error('The lookups of the day are spent'), { quotaIsOut: true });
            units += LOOKUP_UNITS;
            store();
            if (units >= dailyUnits) tell('units', units);
        },

        /**
         * YouTube answered a lookup with quotaExceeded: the day's units are
         * spent, whatever was counted here, and no more go out until the reset.
         */
        lookupsRanOut() {
            rollOver();
            tell('units', units);
            units = dailyUnits;
            store();
        },

        /**
         * How many lookups the day has left for work that can wait until
         * tomorrow (youtube-renewal.js), when this share of its units is to
         * stay free for what people do now.
         */
        lookupsLeft(keptFree = 0) {
            rollOver();
            return Math.max(0, Math.floor((dailyUnits * (1 - keptFree) - units) / LOOKUP_UNITS));
        },

        /** Searches and lookup units counted since the last midnight Pacific Time. */
        usedToday() {
            rollOver();
            return { searches, units, searchesOut };
        },

        /** Forgets identities whose budget is full again. */
        prune() {
            identities.prune();
        },
    };
}

module.exports = { createYouTubeQuota, quotaDay, isQuotaExceeded, DEFAULT_SEARCH_CALLS, DEFAULT_DAILY_UNITS };
