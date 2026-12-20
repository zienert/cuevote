// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createYouTubeQuota, quotaDay } = require('../youtube-quota');

// 20.12.2026, 12:00 in Amsterdam: 03:00 the same day in California.
const NOON_CET = Date.parse('2026-12-20T11:00:00Z');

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

describe('YouTube quota', () => {
  it('lets an identity start 3 searches at once, then one every 4 seconds', () => {
    const now = clock();
    const quota = createYouTubeQuota({ now });
    for (let i = 0; i < 3; i++) assert.deepEqual(quota.startSearch('guest:a'), { ok: true });
    assert.deepEqual(quota.startSearch('guest:a'), { ok: false, reason: 'identity', retryAfter: 4 });
    assert.equal(quota.spentToday(), 300, 'a refused search costs nothing');

    assert.deepEqual(quota.startSearch('guest:b'), { ok: true }, 'another identity has its own budget');
    now.advance(4000);
    assert.deepEqual(quota.startSearch('guest:a'), { ok: true });
    assert.equal(quota.startSearch('guest:a').ok, false);
  });

  it('stops searches at 90 % of the day, however many identities ask', () => {
    const quota = createYouTubeQuota({ now: clock() });
    assert.equal(quota.searchesStopAt, 9000);
    const answers = Array.from({ length: 200 }, (_, i) => quota.startSearch(`guest:${i}`));
    assert.equal(answers.filter((a) => a.ok).length, 90);
    assert.deepEqual(answers[90], { ok: false, reason: 'paused' });
    assert.equal(quota.spentToday(), 9000);
  });

  it('counts the lookups, and keeps them going after searches stop', () => {
    const quota = createYouTubeQuota({ now: clock() });
    for (let i = 0; i < 50; i++) quota.noteLookup();
    const started = Array.from({ length: 100 }, (_, i) => quota.startSearch(`user-${i}`)).filter((a) => a.ok).length;
    assert.equal(started, 89, '50 + 89 × 100 = 8,950; one more search would pass 9,000');
    quota.noteLookup();
    assert.equal(quota.spentToday(), 8951);
  });

  it('starts a new day at midnight Pacific Time', () => {
    const now = clock(Date.parse('2026-12-20T07:00:00Z'));
    const paused = [];
    const quota = createYouTubeQuota({ dailyUnits: 1000, now, onPause: (spent) => paused.push(spent) });
    for (let i = 0; i < 12; i++) quota.startSearch(`guest:${i}`);
    assert.equal(quota.spentToday(), 900);
    assert.deepEqual(paused, [900], 'told once, not per refused search');

    now.set(Date.parse('2026-12-20T08:00:00Z'));
    assert.equal(quota.spentToday(), 0);
    assert.deepEqual(quota.startSearch('guest:0'), { ok: true });
    for (let i = 1; i < 12; i++) quota.startSearch(`guest:${i}`);
    assert.deepEqual(paused, [900, 900], 'told again on the new day');
  });

  it('goes on from the count saved today, and not from an older one', () => {
    const now = clock();
    const saved = [];
    const quota = createYouTubeQuota({ now, load: () => ({ day: '2026-12-20', spent: 8950 }), save: (s) => saved.push(s) });
    assert.equal(quota.spentToday(), 8950);
    assert.equal(quota.startSearch('guest:a').reason, 'paused');
    quota.noteLookup();
    assert.deepEqual(saved, [{ day: '2026-12-20', spent: 8951 }]);

    assert.equal(createYouTubeQuota({ now, load: () => ({ day: '2026-12-19', spent: 8950 }) }).spentToday(), 0);
    assert.equal(createYouTubeQuota({ now, load: () => ({ day: '2026-12-20', spent: 'x' }) }).spentToday(), 0);
    assert.equal(createYouTubeQuota({ now, load: () => { throw new Error('unreadable'); } }).spentToday(), 0);
  });

  it('keeps counting when the count cannot be saved', () => {
    const quota = createYouTubeQuota({ now: clock(), save: () => { throw new Error('disk full'); } });
    assert.deepEqual(quota.startSearch('guest:a'), { ok: true });
    quota.noteLookup();
    assert.equal(quota.spentToday(), 101);
  });
});
