// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createYouTubeQuota, quotaDay, isQuotaExceeded } = require('../youtube-quota');

// 20.12.2026, 12:00 in Amsterdam: 03:00 the same day in California.
const NOON_CET = Date.parse('2026-12-20T11:00:00Z');
const DAY_MS = 24 * 60 * 60 * 1000;

function clock(start = NOON_CET) {
  let t = start;
  const now = () => t;
  now.advance = (ms) => { t += ms; };
  now.set = (ms) => { t = ms; };
  return now;
}

describe('quota day', () => {
  it('turns at midnight Pacific Time', () => {
    assert.equal(quotaDay(Date.parse('2026-12-20T07:59:59Z')), '2026-12-19');
    assert.equal(quotaDay(Date.parse('2026-12-20T08:00:00Z')), '2026-12-20', 'PST is UTC-8');
    assert.equal(quotaDay(Date.parse('2026-07-01T06:59:59Z')), '2026-06-30');
    assert.equal(quotaDay(Date.parse('2026-07-01T07:00:00Z')), '2026-07-01', 'PDT is UTC-7');
  });
});

describe('quotaExceeded answers', () => {
  it('tells a spent quota from other errors and from results', () => {
    const answer = (reason) => ({ error: { code: 403, message: 'x', errors: [{ domain: 'youtube.quota', reason }] } });
    assert.equal(isQuotaExceeded(answer('quotaExceeded')), true);
    assert.equal(isQuotaExceeded(answer('forbidden')), false);
    assert.equal(isQuotaExceeded({ items: [] }), false);
    assert.equal(isQuotaExceeded(null), false);
    // As text, before anybody has read it.
    assert.equal(isQuotaExceeded(JSON.stringify(answer('quotaExceeded'), null, 2)), true);
    assert.equal(isQuotaExceeded(JSON.stringify(answer('forbidden'))), false);
    assert.equal(isQuotaExceeded('<html>502 Bad Gateway</html>'), false);
  });
});

describe('YouTube quota', () => {
  it('lets an identity start 3 searches at once, then one every 4 seconds', () => {
    const now = clock();
    const quota = createYouTubeQuota({ now });
    for (let i = 0; i < 3; i++) assert.deepEqual(quota.startSearch('guest:a'), { ok: true });
    assert.deepEqual(quota.startSearch('guest:a'), { ok: false, reason: 'identity', retryAfter: 4 });
    assert.equal(quota.usedToday().searches, 3, 'a refused search is not counted');

    assert.deepEqual(quota.startSearch('guest:b'), { ok: true }, 'another identity has its own budget');
    now.advance(4000);
    assert.deepEqual(quota.startSearch('guest:a'), { ok: true });
    assert.equal(quota.startSearch('guest:a').ok, false);
  });

  it('stops searches at the day\'s pot of 100, however many identities ask', () => {
    const quota = createYouTubeQuota({ now: clock() });
    const answers = Array.from({ length: 200 }, (_, i) => quota.startSearch(`guest:${i}`));
    assert.equal(answers.filter((a) => a.ok).length, 100);
    assert.deepEqual(answers[100], { ok: false, reason: 'paused' });
    assert.equal(quota.usedToday().searches, 100);
  });

  it('counts lookups apart from searches, and lets none out once the day\'s units are spent', () => {
    const now = clock();
    const limits = [];
    const quota = createYouTubeQuota({ searchCalls: 2, dailyUnits: 3, now, onLimit: (kind, used) => limits.push([kind, used]) });
    for (let i = 0; i < 3; i++) quota.startLookup();
    for (let i = 0; i < 2; i++) assert.throws(() => quota.startLookup(), { quotaIsOut: true });
    assert.deepEqual(quota.usedToday(), { searches: 0, units: 3, searchesOut: false }, 'what does not go out is not counted');
    assert.deepEqual(limits, [['units', 3]], 'reaching the day\'s units is told once');
    assert.equal(quota.startSearch('guest:a').ok, true, 'lookups take nothing from the searches');
    assert.equal(quota.startSearch('guest:b').ok, true);
    assert.equal(quota.startSearch('guest:c').reason, 'paused');
    now.advance(DAY_MS);
    quota.startLookup();
    assert.equal(quota.usedToday().units, 1, 'a new day');
  });

  it('says how many lookups are left for what can wait, and keeps a share of the day free', () => {
    const now = clock();
    const quota = createYouTubeQuota({ dailyUnits: 10, now });
    assert.deepEqual([quota.lookupsLeft(), quota.lookupsLeft(1 / 5)], [10, 8]);
    for (let i = 0; i < 7; i++) quota.startLookup();
    assert.deepEqual([quota.lookupsLeft(), quota.lookupsLeft(1 / 5)], [3, 1]);
    for (let i = 0; i < 3; i++) quota.startLookup();
    assert.deepEqual([quota.lookupsLeft(), quota.lookupsLeft(1 / 5)], [0, 0]);
    now.advance(DAY_MS);
    assert.equal(quota.lookupsLeft(1 / 5), 8, 'a new day');
  });

  it('stops searches for the day when YouTube says the pot is spent', () => {
    const limits = [];
    const quota = createYouTubeQuota({ now: clock(), onLimit: (kind, used) => limits.push([kind, used]) });
    quota.startSearch('guest:a');
    quota.searchesRanOut();
    assert.deepEqual(quota.startSearch('guest:b'), { ok: false, reason: 'paused' });
    assert.deepEqual(quota.usedToday(), { searches: 1, units: 0, searchesOut: true });
    assert.deepEqual(limits, [['searches', 1]]);
  });

  it('lets no lookup out for the rest of the day when YouTube says the units are spent, also after a restart', () => {
    const now = clock();
    const limits = [];
    let saved = null;
    const start = () => createYouTubeQuota({ now, load: () => saved, save: (s) => { saved = s; }, onLimit: (kind, used) => limits.push([kind, used]) });
    const running = start();
    running.startLookup();
    running.lookupsRanOut();
    running.lookupsRanOut();
    for (const quota of [running, start()]) {
      assert.throws(() => quota.startLookup(), { quotaIsOut: true });
      assert.deepEqual([quota.lookupsLeft(), quota.startSearch('guest:a').ok], [0, true], 'searches have a pot of their own');
    }
    assert.deepEqual(limits, [['units', 1]], 'told once, with what was counted here');
    now.advance(DAY_MS);
    running.startLookup();
    assert.equal(running.usedToday().units, 1, 'a new day');
  });

  it('starts a new day at midnight Pacific Time', () => {
    const now = clock(Date.parse('2026-12-20T07:00:00Z'));
    const limits = [];
    const quota = createYouTubeQuota({ searchCalls: 9, now, onLimit: (kind, used) => limits.push([kind, used]) });
    for (let i = 0; i < 12; i++) quota.startSearch(`guest:${i}`);
    quota.searchesRanOut();
    quota.startLookup();
    assert.deepEqual(limits, [['searches', 9]], 'told once, not per refused search');

    now.set(Date.parse('2026-12-20T08:00:00Z'));
    assert.deepEqual(quota.usedToday(), { searches: 0, units: 0, searchesOut: false });
    assert.deepEqual(quota.startSearch('guest:0'), { ok: true });
    for (let i = 1; i < 12; i++) quota.startSearch(`guest:${i}`);
    assert.deepEqual(limits, [['searches', 9], ['searches', 9]], 'told again on the new day');
  });

  it('goes on from the count saved today, and not from an older one', () => {
    const now = clock();
    const saved = [];
    const today = { day: '2026-12-20', searches: 100, units: 40, searchesOut: false };
    const quota = createYouTubeQuota({ now, load: () => today, save: (s) => saved.push(s) });
    assert.deepEqual(quota.usedToday(), { searches: 100, units: 40, searchesOut: false });
    assert.equal(quota.startSearch('guest:a').reason, 'paused');
    quota.startLookup();
    assert.deepEqual(saved, [{ day: '2026-12-20', searches: 100, units: 41, searchesOut: false }]);

    const spent = createYouTubeQuota({ now, load: () => ({ day: '2026-12-20', searches: 3, units: 0, searchesOut: true }) });
    assert.equal(spent.startSearch('guest:a').reason, 'paused', 'a pot YouTube called spent stays spent');

    assert.equal(createYouTubeQuota({ now, load: () => ({ ...today, day: '2026-12-19' }) }).usedToday().searches, 0);
    assert.deepEqual(createYouTubeQuota({ now, load: () => ({ day: '2026-12-20', searches: 'x', units: -4 }) }).usedToday(), { searches: 0, units: 0, searchesOut: false });
    assert.equal(createYouTubeQuota({ now, load: () => { throw new Error('unreadable'); } }).usedToday().searches, 0);
  });

  it('keeps counting when the count cannot be saved', () => {
    const quota = createYouTubeQuota({ now: clock(), save: () => { throw new Error('disk full'); } });
    assert.deepEqual(quota.startSearch('guest:a'), { ok: true });
    quota.startLookup();
    assert.deepEqual(quota.usedToday(), { searches: 1, units: 1, searchesOut: false });
  });
});
