// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { sortUpcoming, sortDuringBlock, withoutParticipants, AUTO_DJ } = require('../queue-order');

const track = (id, score = 0, extra = {}) => ({ id, score, ...extra });
const ids = (queue) => queue.map((t) => t.id);

describe('sortUpcoming', () => {
  it('never moves the head — it is the track that is playing', () => {
    const queue = [track('playing', -99), track('a', 1), track('b', 5)];
    assert.equal(sortUpcoming(queue)[0].id, 'playing');
  });

  it('orders the rest by score, highest first', () => {
    const queue = [track('playing'), track('low', 1), track('high', 9), track('mid', 5)];
    assert.deepEqual(ids(sortUpcoming(queue)), ['playing', 'high', 'mid', 'low']);
  });

  it('puts an owner priority pick ahead of a better-scored track', () => {
    const queue = [track('playing'), track('popular', 50), track('pinned', 0, { isOwnerPriority: true })];
    assert.deepEqual(ids(sortUpcoming(queue)), ['playing', 'pinned', 'popular']);
  });

  it('orders several priority picks among themselves by score', () => {
    const queue = [
      track('playing'),
      track('pinned-low', 1, { isOwnerPriority: true }),
      track('normal', 99),
      track('pinned-high', 7, { isOwnerPriority: true }),
    ];
    assert.deepEqual(ids(sortUpcoming(queue)), ['playing', 'pinned-high', 'pinned-low', 'normal']);
  });

  it('keeps arrival order for equal scores, so equal votes stay first-come', () => {
    const queue = [track('playing'), track('first', 3), track('second', 3), track('third', 3)];
    assert.deepEqual(ids(sortUpcoming(queue)), ['playing', 'first', 'second', 'third']);
  });

  it('plays the songs people asked for before the Auto-DJ picks queued earlier', () => {
    const queue = [
      track('playing'),
      track('mix-1', 0, { suggestedBy: AUTO_DJ }),
      track('mix-2', 0, { suggestedBy: AUTO_DJ }),
      track('asked', 0, { suggestedBy: 'user-1' }),
    ];
    assert.deepEqual(ids(sortUpcoming(queue)), ['playing', 'asked', 'mix-1', 'mix-2']);
  });

  it('keeps a voted-up Auto-DJ pick behind a song someone asked for', () => {
    const queue = [track('playing'), track('mix', 5, { suggestedBy: AUTO_DJ }), track('asked', 0, { suggestedBy: 'user-1' })];
    assert.deepEqual(ids(sortUpcoming(queue)), ['playing', 'asked', 'mix']);
  });

  it('orders the Auto-DJ picks among themselves by score', () => {
    const queue = [
      track('playing'),
      track('mix-low', 0, { suggestedBy: AUTO_DJ }),
      track('mix-high', 2, { suggestedBy: AUTO_DJ }),
    ];
    assert.deepEqual(ids(sortUpcoming(queue)), ['playing', 'mix-high', 'mix-low']);
  });

  it('puts a wish on its second try after everything else, whatever its votes', () => {
    const queue = [
      track('playing'),
      track('retried', 40, { retried: true }),
      track('auto-dj', 0, { suggestedBy: AUTO_DJ }),
      track('wish', 1),
      track('pinned', 0, { isOwnerPriority: true }),
    ];
    assert.deepEqual(ids(sortUpcoming(queue)), ['playing', 'pinned', 'wish', 'auto-dj', 'retried']);
  });

  it('treats a missing score as zero', () => {
    const queue = [track('playing'), { id: 'no-score' }, track('negative', -1), track('positive', 1)];
    assert.deepEqual(ids(sortUpcoming(queue)), ['playing', 'positive', 'no-score', 'negative']);
  });

  it('does not mutate the queue it was given', () => {
    const queue = [track('playing'), track('a', 1), track('b', 5)];
    const snapshot = ids(queue);
    sortUpcoming(queue);
    assert.deepEqual(ids(queue), snapshot);
  });

  it('returns a copy, not the same array', () => {
    const queue = [track('playing'), track('a', 1)];
    assert.notEqual(sortUpcoming(queue), queue);
  });

  it('handles a queue too short to order', () => {
    assert.deepEqual(sortUpcoming([]), []);
    assert.deepEqual(ids(sortUpcoming([track('only')])), ['only']);
  });

  it('passes a non-array through untouched rather than inventing a queue', () => {
    assert.equal(sortUpcoming(undefined), undefined);
    assert.equal(sortUpcoming(null), null);
  });
});

describe('sortDuringBlock', () => {
  it('keeps the track the block interrupted at the head', () => {
    const queue = [track('interrupted', -3, { startedAt: 1 }), track('low', 1), track('high', 9)];
    assert.deepEqual(ids(sortDuringBlock(queue)), ['interrupted', 'high', 'low']);
  });

  it('ranks a head added during the block with the others, and never mutates the queue', () => {
    const queue = [track('low', 1), track('high', 9)];
    assert.deepEqual(ids(sortDuringBlock(queue)), ['high', 'low']);
    assert.deepEqual(ids(queue), ['low', 'high']);
    assert.deepEqual(sortDuringBlock([]), []);
  });
});

describe('withoutParticipants', () => {
  const gone = new Set(['x', 'y']);
  const isGone = (id) => gone.has(id);

  it('takes out what the people still had coming, and their votes, but not the head', () => {
    const queue = [
      track('now', 0, { suggestedBy: 'x', voters: { y: 'up' } }),
      track('a', 1, { suggestedBy: 'y' }),
      track('b', 1, { suggestedBy: 'z', voters: { x: 'up', z: 'down', y: 'down' } }),
      track('c', 3, { suggestedBy: null }),
    ];
    const next = withoutParticipants(queue, [track('p', 0, { suggestedBy: 'x' }), track('q', 0, { suggestedBy: 'z' })], isGone);
    assert.deepEqual(ids(next.queue), ['now', 'c', 'b']);
    assert.deepEqual(next.queue[0].voters, { y: 'up' }, 'the head keeps its votes');
    assert.deepEqual(next.queue[2].voters, { z: 'down' });
    assert.equal(next.queue[2].score, 1);
    assert.deepEqual(ids(next.pendingSuggestions), ['q']);
    assert.equal(next.removed, 2);
  });

  it('takes the head too while a programme block plays, because it only waits then', () => {
    const queue = [
      track('interrupted', 0, { suggestedBy: 'x', startedAt: 1 }),
      track('a', 1, { suggestedBy: 'z' }),
      track('b', 3, { suggestedBy: 'z' }),
    ];
    const next = withoutParticipants(queue, [], isGone, true);
    assert.deepEqual(ids(next.queue), ['b', 'a']);
    assert.equal(next.removed, 1);
    assert.equal(withoutParticipants(queue, [], isGone), null, 'without a block it plays on');
  });

  it('keeps an interrupted track of somebody else at the head, without the votes of who went', () => {
    const queue = [track('interrupted', 1, { suggestedBy: 'z', voters: { x: 'up' }, startedAt: 1 }), track('a', 2, { suggestedBy: 'z' })];
    const next = withoutParticipants(queue, [], isGone, true);
    assert.deepEqual(next.queue.map(({ id, score, voters }) => [id, score, voters]), [['interrupted', 0, {}], ['a', 2, undefined]]);
    assert.equal(next.removed, 0);
  });

  it('answers null when nobody is affected', () => {
    assert.equal(withoutParticipants([track('now'), track('a', 0, { suggestedBy: 'z' })], [], isGone), null);
    assert.equal(withoutParticipants(undefined, undefined, isGone), null);
  });
});
