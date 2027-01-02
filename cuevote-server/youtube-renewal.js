// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Looks up every stored YouTube video again before two weeks are over. YouTube
// lets nobody keep what it told for more than 30 days without asking anew
// (Developer Policies, III.E.4.d). And what it told changes: a video is taken
// down, or may not play here any more (video-rules.js). A title goes by its age
// (cleanup-helpers.js), but an id has none: without this it would stay in a
// library or a queue for ever.
//
// index.js runs it once a day, after the clean-up, and once after a start. It
// asks about 47 videos at a time, one question after the other. Each names
// three more that show whether the answer is a sound one (youtube-witnesses.js).
//
// - One that may play gets its new title, and is as young as on its first day.
// - One that may not leaves the libraries and the saved channels.
// - One that is missing from a sound answer is asked about once more. Missing
//   again, it is gone, and leaves everything.
//
// YouTube may be wrong for a while. So on the first day this is only noted
// (db.noteUnavailable): the video stays where it is, but no channel plays it
// without asking again. It leaves once YouTube says the same on another day.
//
// What YouTube does not answer for stays as it is, until the next day. The
// channels in memory hear at the end what came of it (Room.takeRenewal).
//
// Apple's songs are not asked about, and neither are an owner's bans, reports,
// and the entries of a programme. What the operator blocked is, where a library
// still has it, for when it is allowed again. Its title is not stored
// (db.upsertVideo).

const db = require('./db');
const logger = require('./logger');
const { MAX_METADATA_AGE_S } = require('./cleanup-helpers');
const { providerOfKey } = require('./track-keys');
const { isGone, parseDuration, refusalByYouTube, thumbnailOf } = require('./video-rules');
const { isQuotaExceeded } = require('./youtube-quota');
const { WITNESSES, ASKED_AT_ONCE, isSound } = require('./youtube-witnesses');

// A day before the clean-up would clear the title: this runs once a day.
const RENEW_AFTER_S = MAX_METADATA_AGE_S - 24 * 60 * 60;
// So long after the first time it is another day. A little less than a day, as
// this runs once in 24 hours. A run after a start may come much sooner.
const ANOTHER_DAY_S = 20 * 60 * 60;
// Nobody waits for it: a question a second leaves the server to the channels.
const PAUSE_MS = 1000;
const TIMEOUT_MS = 10 * 1000;
// The share of the day's units that stays for the people who are there.
const KEPT_FREE = 1 / 5;
// After that many questions in a row without a sound answer it is no use today.
const MAX_FAILURES = 3;

const unixNow = () => Math.floor(Date.now() / 1000);
const batches = (ids, size) => Array.from({ length: Math.ceil(ids.length / size) }, (_, n) => ids.slice(n * size, (n + 1) * size));

// What is stored of a video, from YouTube's answer.
function storedOf({ id, snippet, contentDetails }) {
    return {
        id,
        title: snippet.title,
        artist: snippet.channelTitle,
        thumbnail: thumbnailOf(snippet) || null,
        duration: parseDuration(contentDetails && contentDetails.duration) || null,
        category_id: snippet.categoryId || null,
        language: snippet.defaultAudioLanguage || snippet.defaultLanguage || null,
    };
}

/**
 * `rooms` is the map of the loaded channels, `quota` the day's count
 * (youtube-quota.js). `run` resolves with what came of it, or with null when
 * it did nothing: without a key there is nothing it could ask, and one run at
 * a time is enough.
 */
function createYouTubeRenewal({ apiKey, rooms, quota, pauseMs = PAUSE_MS }) {
    let isRunning = false;

    // YouTube's items for these videos, by id. Throws without an answer.
    async function askAbout(ids) {
        quota.startLookup();
        const params = new URLSearchParams({ id: ids.join(','), part: 'snippet,status,contentDetails', key: apiKey });
        const response = await fetch(`https://www.googleapis.com/youtube/v3/videos?${params}`, {
            headers: { 'Referer': process.env.URL || 'https://cuevote.com' },
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        const body = await response.json();
        if (isQuotaExceeded(body)) quota.lookupsRanOut();
        if (!response.ok || !Array.isArray(body.items)) throw new Error(`HTTP ${response.status}`);
        return new Map(body.items.map((item) => [item.id, item]));
    }

    // Asks about these videos and stores the new titles at once.
    async function lookUp(due) {
        const renewed = new Set();
        const refused = new Set();
        let questions = 0;
        let failures = 0; // in a row

        // Keeps what the answer says about these videos.
        function take(ids, items) {
            const fresh = [];
            for (const item of ids.map((id) => items.get(id)).filter(Boolean)) {
                if (!item.status || !item.snippet) continue; // It does not say enough.
                if (isGone(item) || refusalByYouTube(item)) refused.add(item.id);
                else fresh.push(storedOf(item));
            }
            db.upsertVideos(fresh);
            for (const { id } of fresh) renewed.add(id);
        }
        // Resolves with those of `all` that YouTube does not have.
        async function missingOf(all) {
            const missing = [];
            for (const ids of batches(all, ASKED_AT_ONCE)) {
                if (failures >= MAX_FAILURES || quota.lookupsLeft(KEPT_FREE) < 1) break;
                if (questions > 0) await new Promise((resolve) => setTimeout(resolve, pauseMs));
                questions += 1;
                const witnesses = db.lastConfirmedVideos(ids, WITNESSES);
                try {
                    const items = await askAbout([...ids, ...witnesses]);
                    take(ids, items);
                    if (!isSound(items, witnesses, all.length)) throw new Error('a faulty answer');
                    missing.push(...ids.filter((id) => !items.has(id)));
                    failures = 0;
                } catch (err) {
                    failures += 1;
                    logger.warn(`[YouTube] Renewal: no answer about some of ${ids.length} video(s): ${err.message}`);
                }
            }
            return missing;
        }

        // What is missing is asked about once more.
        const gone = new Set(await missingOf(await missingOf(due)));
        return { questions, renewed, refused, gone };
    }

    async function renew() {
        const stored = db.storedVideoIds();
        const unused = db.deleteUnusedVideos(stored);
        const due = db.videosToRenew(stored, unixNow() - RENEW_AFTER_S)
            .filter((id) => providerOfKey(id) === 'youtube');
        const { questions, renewed, ...unavailable } = await lookUp(due);

        const leaving = new Set(db.noteUnavailable([...unavailable.gone, ...unavailable.refused], unixNow() - ANOTHER_DAY_S));
        const gone = [...unavailable.gone].filter((id) => leaving.has(id));
        const refused = [...unavailable.refused].filter((id) => leaving.has(id));
        const waiting = unavailable.gone.size + unavailable.refused.size - leaving.size;

        // In one go: a channel in memory saves itself over what the database
        // has of it. One that is destroyed saves no more.
        const loaded = [...rooms.values()].filter((room) => !room.destroyed);
        db.removeVideos({ gone, refused }, new Set(loaded.map((room) => room.id)));
        for (const room of loaded) {
            try {
                room.takeRenewal(renewed, leaving);
            } catch (err) {
                logger.error({ err }, `[Room ${room.id}] Taking over the renewed videos failed`);
            }
        }
        return { due: due.length, questions, renewed: renewed.size, refused: refused.length, gone: gone.length, waiting, unused };
    }

    return {
        async run() {
            if (!apiKey || isRunning) return null;
            isRunning = true;
            try {
                const result = await renew();
                logger.info({ event: 'youtube_renewal', ...result }, '[YouTube] Stored videos looked up again');
                return result;
            } finally {
                isRunning = false;
            }
        },
    };
}

module.exports = { createYouTubeRenewal };
