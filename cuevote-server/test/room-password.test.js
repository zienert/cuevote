// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createSemaphore, createRoomPasswordGuard, MAX_KNOWN_WRONG, MAX_INSIDE_PER_ROOM } = require('../room-password');

function clock(start = 1_000_000) {
  let t = start;
  const now = () => t;
  now.advance = (ms) => { t += ms; };
  return now;
}

// A stand-in for bcrypt that answers after a timer tick, like the real one
// hands the event loop back, and records how many checks overlap.
function fakeBcrypt(rightPassword) {
  const fake = { compares: 0, hashes: 0, inFlight: 0, maxInFlight: 0 };
  const work = (result) => {
    fake.inFlight++;
    fake.maxInFlight = Math.max(fake.maxInFlight, fake.inFlight);
    return new Promise((resolve) => setTimeout(() => {
      fake.inFlight--;
      resolve(result);
    }, 2));
  };
  fake.compare = (password) => {
    fake.compares++;
    return work(password === rightPassword);
  };
  fake.hash = (password) => {
    fake.hashes++;
    return work(`hashed:${password}`);
  };
  return fake;
}

// A bcrypt whose checks wait until the test answers them, in the order asked.
function heldBcrypt(rightPassword) {
  const held = [];
  return {
    held,
    compare: (password) => new Promise((resolve, reject) => {
      held.push({ password, answer: () => resolve(password === rightPassword), fail: () => reject(new Error('boom')) });
    }),
  };
}

describe('semaphore', () => {
  it('runs at most the limit at once, in the order asked', async () => {
    const gate = createSemaphore(2);
    const started = [];
    let running = 0;
    let maxRunning = 0;
    const task = (n) => async () => {
      started.push(n);
      running++;
      maxRunning = Math.max(maxRunning, running);
      await new Promise((resolve) => setTimeout(resolve, 2));
      running--;
      return n;
    };
    const results = await Promise.all([1, 2, 3, 4, 5].map((n) => gate.run(task(n))));
    assert.deepEqual(results, [1, 2, 3, 4, 5]);
    assert.deepEqual(started, [1, 2, 3, 4, 5]);
    assert.equal(maxRunning, 2);
    assert.equal(gate.running, 0);
    assert.equal(gate.waiting, 0);
  });

  it('passes a failure on and frees the slot', async () => {
    const gate = createSemaphore(1);
    await assert.rejects(gate.run(async () => { throw new Error('boom'); }), /boom/);
    assert.equal(await gate.run(async () => 'next'), 'next');
    assert.equal(gate.running, 0);
  });
});

describe('room password guard', () => {
  const ROOM = { roomId: 'room-a', passwordHash: 'stored-hash' };
  const guardWith = (bcrypt, options = {}) => createRoomPasswordGuard({ compare: bcrypt.compare, hash: bcrypt.hash, ...options });
  // One attempt; `who` is a guest id, or null for a socket without one.
  const attempt = (guard, password, who = 'guest:a', more = {}) => guard.verify({ ...ROOM, password, identity: who, ...more });
  const reasons = (answers) => answers.reduce((count, a) => ({ ...count, [a.reason || 'in']: (count[a.reason || 'in'] || 0) + 1 }), {});
  // An answer if it comes at once, else 'in line': a check held back never
  // makes a test hang.
  const soon = (answer) => Promise.race([answer, new Promise((resolve) => setTimeout(() => resolve({ reason: 'in line' }), 50))]);
  // Uses up the room's budget: 300 new wrong passwords, each from a device of
  // its own.
  const emptyRoom = async (guard, room = {}) => {
    for (let i = 0; i < 300; i++) assert.equal((await attempt(guard, `guess-${i}`, `guest:guesser-${i}`, room)).reason, 'wrong', `guess ${i}`);
  };

  it('tells right from wrong passwords', async () => {
    const guard = guardWith(fakeBcrypt('secret'));
    assert.deepEqual(await attempt(guard, 'secret'), { ok: true });
    assert.deepEqual(await attempt(guard, 'nope'), { ok: false, reason: 'wrong' });
    assert.deepEqual(await attempt(guard, 'nope'), { ok: false, reason: 'wrong', again: true }, 'known now');
  });

  it('never counts a right password', async () => {
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt, { now: clock() });
    for (let i = 0; i < 100; i++) assert.deepEqual(await attempt(guard, 'secret'), { ok: true }, `join ${i + 1} of one guest`);
    for (let i = 0; i < 1000; i++) assert.deepEqual(await attempt(guard, 'secret', `guest:${i}`), { ok: true }, `guest ${i + 1}`);
    for (let i = 0; i < 100; i++) assert.deepEqual(await attempt(guard, 'secret', null, { client: {} }), { ok: true }, `socket ${i + 1}`);
    assert.equal(bcrypt.compares, 1);
    // Nothing was spent: the budgets are full.
    await emptyRoom(guard);
  });

  it('lets a crowd of 500 in at once, typos and all', async () => {
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt, { now: clock() });
    // Every fourth guest mistypes: 120 typos of their own, and five the same.
    const typo = (i) => (i % 100 === 0 ? 'secert' : `secret${i}`);
    const guests = Array.from({ length: 500 }, (_, i) => ({ who: `guest:${i}`, first: i % 4 === 0 ? typo(i) : 'secret' }));
    const answers = await Promise.all(guests.map((g) => attempt(guard, g.first, g.who)));
    assert.deepEqual(reasons(answers), { in: 375, wrong: 125 }, 'nobody is turned away');
    const again = await Promise.all(guests.filter((g) => g.first !== 'secret').map((g) => attempt(guard, 'secret', g.who)));
    assert.deepEqual(reasons(again), { in: 125 }, 'and the 125 get in with their second try');
    assert.ok(bcrypt.maxInFlight <= 2);
  });

  it('lets 500 guests back in at once after a restart, with one check', async () => {
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt, { now: clock() });
    const answers = await Promise.all(Array.from({ length: 500 }, (_, i) => attempt(guard, 'secret', `guest:${i}`)));
    assert.deepEqual(reasons(answers), { in: 500 });
    assert.equal(bcrypt.compares, 1, 'the others wait for it');
  });

  it('counts wrong passwords per device and room: 10 a minute, then one refusal for every password', async () => {
    const now = clock();
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt, { now });
    for (let i = 0; i < 10; i++) assert.equal((await attempt(guard, `guess-${i}`)).reason, 'wrong');
    assert.deepEqual(await attempt(guard, 'guess-10'), { ok: false, reason: 'limited', retryAfter: 6, firstDenial: true });
    assert.deepEqual(await attempt(guard, 'secret'), { ok: false, reason: 'limited', retryAfter: 6, firstDenial: false }, 'the right one too');
    assert.deepEqual(await attempt(guard, 'guess-0'), { ok: false, reason: 'limited', retryAfter: 6, firstDenial: false }, 'and one known to be wrong');
    assert.equal(bcrypt.compares, 10);

    // Another device, and another room, are not concerned.
    assert.equal((await attempt(guard, 'guess-11', 'guest:b')).reason, 'wrong');
    assert.equal((await attempt(guard, 'guess-11', 'guest:a', { roomId: 'room-b' })).reason, 'wrong');

    now.advance(6000);
    assert.deepEqual(await attempt(guard, 'secret'), { ok: true }, 'one more after 6 s');
  });

  it('counts a guest without an identity by the socket', async () => {
    const guard = guardWith(fakeBcrypt('secret'), { now: clock() });
    const [one, other] = [{}, {}];
    for (let i = 0; i < 10; i++) assert.equal((await attempt(guard, `guess-${i}`, null, { client: one })).reason, 'wrong');
    assert.equal((await attempt(guard, 'guess-10', null, { client: one })).reason, 'limited');
    assert.equal((await attempt(guard, 'guess-10', null, { client: other })).reason, 'wrong');
  });

  it('counts a device by its identity, over all its sockets', async () => {
    const guard = guardWith(fakeBcrypt('secret'), { now: clock() });
    for (let i = 0; i < 10; i++) assert.equal((await attempt(guard, `guess-${i}`, 'guest:a', { client: {} })).reason, 'wrong');
    assert.equal((await attempt(guard, 'guess-10', 'guest:a', { client: {} })).reason, 'limited');
  });

  it('counts wrong passwords per room: 300 at once, then 30 a minute, whoever sends them', async () => {
    const now = clock();
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt, { now });
    await emptyRoom(guard);
    const refused = { ok: false, reason: 'crowded', retryAfter: 2 };
    assert.deepEqual(await attempt(guard, 'guess-300', 'guest:b'), { ...refused, firstDenial: true });
    assert.deepEqual(await attempt(guard, 'secret', 'guest:c'), { ...refused, firstDenial: false }, 'the right one too');
    assert.deepEqual(await attempt(guard, 'guess-0', 'guest:d'), { ...refused, firstDenial: false }, 'and one known to be wrong');
    assert.equal(bcrypt.compares, 300);
    assert.equal((await attempt(guard, 'guess-300', 'guest:b', { roomId: 'room-b' })).reason, 'wrong', 'another room is not concerned');

    for (let i = 0; i < 30; i++) {
      now.advance(2000);
      assert.equal((await attempt(guard, `later-${i}`, `guest:later-${i}`)).reason, 'wrong', `after ${2 * (i + 1)} s`);
      assert.deepEqual(await attempt(guard, 'one-more', 'guest:e'), { ...refused, firstDenial: false }, 'the same run of refusals');
    }
  });

  it('lets every right password through one free token', async () => {
    const now = clock();
    const guard = guardWith(fakeBcrypt('secret'), { now });
    guard.remember(ROOM.roomId, ROOM.passwordHash, 'secret');
    await emptyRoom(guard);
    now.advance(2000);
    const answers = await Promise.all(Array.from({ length: 200 }, (_, i) => attempt(guard, 'secret', `guest:${i}`)));
    assert.deepEqual(reasons(answers), { in: 200 });
  });

  it('a room without a token costs a device nothing', async () => {
    const now = clock();
    const guard = guardWith(fakeBcrypt('secret'), { now });
    await emptyRoom(guard);
    for (let i = 0; i < 50; i++) assert.equal((await attempt(guard, 'secret', 'guest:patient')).reason, 'crowded');
    now.advance(2000);
    assert.deepEqual(await attempt(guard, 'secret', 'guest:patient'), { ok: true });
  });

  it('one device cannot use up a room', async () => {
    const guard = guardWith(fakeBcrypt('secret'), { now: clock() });
    for (let i = 0; i < 1000; i++) await attempt(guard, `guess-${i}`, 'guest:guesser');
    assert.deepEqual(await attempt(guard, 'secret', 'guest:a'), { ok: true });
    for (let i = 0; i < 9; i++) assert.equal((await attempt(guard, `typo-${i}`, 'guest:b')).reason, 'wrong');
  });

  it('counts a typo many guests make once for the room', async () => {
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt, { now: clock() });
    const together = await Promise.all(Array.from({ length: 200 }, (_, i) => attempt(guard, 'secert', `guest:${i}`)));
    const later = await Promise.all(Array.from({ length: 200 }, (_, i) => attempt(guard, 'secert', `guest:later-${i}`)));
    assert.deepEqual(reasons([...together, ...later]), { wrong: 400 });
    assert.equal(bcrypt.compares, 1);
    for (let i = 0; i < 299; i++) assert.equal((await attempt(guard, `guess-${i}`, `guest:guesser-${i}`)).reason, 'wrong', `299 left, guess ${i}`);
    assert.equal((await attempt(guard, 'guess-299', 'guest:b')).reason, 'crowded');
  });

  it('lets whoever got in in again at once, whatever the budgets', async () => {
    const now = clock();
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt, { now });
    assert.deepEqual(await attempt(guard, 'secret', 'guest:inside'), { ok: true });
    for (let i = 0; i < 10; i++) await attempt(guard, `guess-${i}`, 'guest:inside'); // and out of tokens of their own
    for (let i = 10; i < 300; i++) await attempt(guard, `guess-${i}`, `guest:guesser-${i}`);
    assert.equal((await attempt(guard, 'secret', 'guest:new')).reason, 'crowded');

    for (let i = 0; i < 20; i++) assert.deepEqual(await attempt(guard, 'secret', 'guest:inside'), { ok: true });
    assert.equal((await attempt(guard, 'guess-0', 'guest:inside')).reason, 'limited', 'only with the right password');
    assert.equal((await attempt(guard, 'secret', null, { client: {} })).reason, 'crowded', 'only with an identity');
    assert.equal((await attempt(guard, 'secret', 'guest:inside', { passwordHash: 'another-hash' })).reason, 'limited', 'only while the room keeps its password');
  });

  it('knows somebody in the room under the identity they have now', async () => {
    const guard = guardWith(fakeBcrypt('secret'), { now: clock() });
    guard.rememberInside(ROOM.roomId, ROOM.passwordHash, 'too-early'); // nobody got in yet: nothing to remember
    await attempt(guard, 'secret', 'guest:a');
    guard.rememberInside(ROOM.roomId, ROOM.passwordHash, 'account-a');
    guard.rememberInside(ROOM.roomId, ROOM.passwordHash, null);
    guard.rememberInside(ROOM.roomId, 'another-hash', 'account-b');
    await emptyRoom(guard);
    for (const who of ['guest:a', 'account-a']) assert.deepEqual(await attempt(guard, 'secret', who), { ok: true }, who);
    for (const who of ['too-early', 'account-b', null]) assert.equal((await attempt(guard, 'secret', who)).reason, 'crowded', String(who));
    assert.equal((await attempt(guard, 'guess-0', 'account-a')).reason, 'crowded', 'only with the right password');
  });

  it('forgets who got in twelve hours after their last join', async () => {
    const now = clock();
    const guard = guardWith(fakeBcrypt('secret'), { now });
    await attempt(guard, 'secret', 'guest:early');
    await attempt(guard, 'secret', 'guest:late');
    now.advance(11 * 60 * 60_000);
    await attempt(guard, 'secret', 'guest:late');
    now.advance(60 * 60_000);
    guard.prune();
    await emptyRoom(guard);
    assert.equal((await attempt(guard, 'secret', 'guest:early')).reason, 'crowded');
    assert.deepEqual(await attempt(guard, 'secret', 'guest:late'), { ok: true });
  });

  it('remembers a set number of people per room, the ones who came back last', async () => {
    assert.equal(MAX_INSIDE_PER_ROOM, 10_000);
    const guard = guardWith(fakeBcrypt('secret'), { now: clock(), maxInsidePerRoom: 2 });
    for (const who of ['guest:a', 'guest:b', 'guest:a', 'guest:c']) await attempt(guard, 'secret', who);
    await emptyRoom(guard);
    assert.deepEqual(await attempt(guard, 'secret', 'guest:a'), { ok: true });
    assert.equal((await attempt(guard, 'secret', 'guest:b')).reason, 'crowded');
    assert.deepEqual(await attempt(guard, 'secret', 'guest:c'), { ok: true });
  });

  it('keeps the tokens of a check its socket left before it ran, or while it ran', async () => {
    const bcrypt = heldBcrypt('secret');
    const guard = createRoomPasswordGuard({ compare: bcrypt.compare, concurrency: 1, now: clock(), perRoom: { capacity: 2, windowMs: 60_000 } });
    let there = true;
    const running = attempt(guard, 'guess-0', 'guest:a', { wanted: () => there });
    const waiting = attempt(guard, 'guess-1', 'guest:b', { wanted: () => there });
    await new Promise((resolve) => setImmediate(resolve));
    there = false;
    bcrypt.held[0].answer();
    assert.deepEqual([await running, await waiting], [{ ok: false, reason: 'dropped' }, { ok: false, reason: 'dropped' }]);
    assert.equal(bcrypt.held.length, 1, 'the second never reached bcrypt');
    assert.equal((await attempt(guard, 'guess-2', 'guest:c')).reason, 'crowded');
  });

  it('answers a guest although the one who sent the same password first has left', async () => {
    const bcrypt = heldBcrypt('secret');
    const guard = createRoomPasswordGuard({ compare: bcrypt.compare, now: clock() });
    let there = true;
    const left = attempt(guard, 'secret', 'guest:a', { wanted: () => there });
    const stayed = attempt(guard, 'secret', 'guest:b');
    await new Promise((resolve) => setImmediate(resolve));
    there = false;
    assert.equal(bcrypt.held.length, 1, 'one check for both');
    bcrypt.held[0].answer();
    assert.deepEqual([await left, await stayed], [{ ok: false, reason: 'dropped' }, { ok: true }]);
  });

  it('remembers the password the owner set', async () => {
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt);
    guard.remember(ROOM.roomId, ROOM.passwordHash, 'secret');
    assert.deepEqual(await attempt(guard, 'secret'), { ok: true });
    assert.deepEqual(await attempt(guard, 'secret!'), { ok: false, reason: 'wrong' });
    assert.equal(bcrypt.compares, 0, 'any other password is wrong, without bcrypt');
  });

  it('starts afresh when the room\'s password changes', async () => {
    let compares = 0;
    const guard = createRoomPasswordGuard({
      compare: async (password, passwordHash) => {
        compares++;
        return passwordHash === `hash:${password}`;
      },
    });
    const join = async (passwordHash, password, who) => (await attempt(guard, password, who, { passwordHash })).ok;
    assert.equal(await join('hash:old', 'old'), true);
    assert.equal(await join('hash:old', 'old', 'guest:b'), true);
    assert.equal(await join('hash:old', 'new'), false);
    assert.equal(await join('hash:old', 'new'), false);
    assert.equal(compares, 1, 'the right password answers for the wrong one');

    // The password is 'new' now.
    assert.equal(await join('hash:new', 'old'), false, 'also for somebody who got in with it');
    assert.equal(await join('hash:new', 'new'), true, 'wrong before, right now');
    assert.equal(compares, 3, 'both are checked again');
    assert.equal(await join('hash:new', 'new'), true);
    assert.equal(compares, 3);
  });

  it('answers from memory as bcrypt would: one answer for passwords it cannot tell apart, and only for those', async () => {
    const bcryptjs = require('bcryptjs');
    let compares = 0;
    const guard = createRoomPasswordGuard({
      compare: (password, passwordHash) => {
        compares++;
        return bcryptjs.compare(password, passwordHash);
      },
    });
    // The right password, another one, and whether bcrypt lets the other in.
    const cases = [
      ['ab', 'ab\0ab', true], // bcrypt reads the password and a zero byte, over and over
      ['ab', 'ab\0', false],
      ['ä'.repeat(36) + 'x', 'ä'.repeat(36) + 'y', true], // past 72 bytes
      ['a'.repeat(71) + 'ä', 'a'.repeat(71) + 'ö', true], // cut inside a character
      ['😀'.repeat(18) + 'a', '😀'.repeat(18) + 'b', true],
      ['x\uD800', 'x\uD801', false], // lone surrogates, which UTF-8 would make one character
    ];
    for (const [i, [right, other, same]] of cases.entries()) {
      const room = { roomId: `room-${i}`, passwordHash: bcryptjs.hashSync(right, 4) };
      assert.equal(bcryptjs.compareSync(other, room.passwordHash), same, `bcrypt itself, case ${i}`);
      assert.deepEqual(await attempt(guard, right, 'guest:a', room), { ok: true });
      const before = compares;
      assert.equal((await attempt(guard, other, 'guest:a', room)).ok, same, `case ${i}`);
      assert.equal(compares - before, 0, `case ${i}: from memory`);
    }
  });

  it('forgets a wrong password ten minutes after its last use', async () => {
    const now = clock();
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt, { now });
    const typo = () => attempt(guard, 'secert');
    await typo();
    now.advance(9 * 60_000);
    assert.equal((await typo()).again, true);
    now.advance(9 * 60_000);
    assert.equal((await typo()).again, true, 'each use keeps it ten more minutes');
    assert.equal(bcrypt.compares, 1);
    now.advance(10 * 60_000);
    guard.prune();
    assert.deepEqual(await typo(), { ok: false, reason: 'wrong' });
    assert.equal(bcrypt.compares, 2);
  });

  it('keeps at most a set number of wrong passwords, and forgets the one unused longest first', async () => {
    assert.equal(MAX_KNOWN_WRONG, 200_000);
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt, { maxKnownWrong: 3 });
    const typo = (password, room) => attempt(guard, password, `guest:${password}`, room);
    for (const password of ['a', 'b', 'c']) await typo(password);
    await typo('a'); // used again: now the newest
    await typo('d', { roomId: 'room-b' }); // a fourth, of another room: 'b' goes
    assert.equal(bcrypt.compares, 4);
    for (const password of ['a', 'c']) assert.equal((await typo(password)).again, true);
    assert.equal((await typo('b')).again, undefined, 'forgotten: checked again');
    assert.equal(bcrypt.compares, 5);
  });

  it('drops what it knows about rooms that are gone or have another password', async () => {
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt);
    for (const roomId of ['room-a', 'room-b', 'room-c']) guard.remember(roomId, `hash:${roomId}`, 'secret');
    const current = { 'room-a': 'hash:room-a', 'room-b': 'hash:another' };
    guard.prune((roomId) => current[roomId] || null);

    const join = (roomId) => attempt(guard, 'secret', 'guest:a', { roomId, passwordHash: `hash:${roomId}` });
    assert.deepEqual(await join('room-a'), { ok: true });
    assert.equal(bcrypt.compares, 0, 'room-a is kept');
    await join('room-b');
    await join('room-c');
    assert.equal(bcrypt.compares, 2, 'room-b and room-c were dropped');

    guard.prune(() => { throw new Error('database busy'); });
    await join('room-a');
    assert.equal(bcrypt.compares, 2, 'kept when the room cannot be looked up');
    guard.prune(() => null);
    await join('room-a');
    assert.equal(bcrypt.compares, 3, 'room-a is gone now');
  });

  it('runs one check per client at a time', async () => {
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt);
    const client = {};
    const answers = await Promise.all(['one', 'two', 'three', 'secret'].map((password) => attempt(guard, password, 'guest:a', { client })));
    assert.deepEqual(reasons(answers), { wrong: 3, in: 1 });
    assert.equal(bcrypt.maxInFlight, 1);
  });

  it('drops an attempt its client gave up while an earlier one was under way', async () => {
    const bcrypt = heldBcrypt('secret');
    const guard = createRoomPasswordGuard({ compare: bcrypt.compare });
    const client = {};
    const first = attempt(guard, 'one', 'guest:a', { client });
    const second = attempt(guard, 'two', 'guest:a', { client, wanted: () => false });
    await new Promise((resolve) => setImmediate(resolve));
    bcrypt.held[0].answer();
    assert.equal((await first).reason, 'wrong');
    assert.equal((await second).reason, 'dropped');
    assert.equal(bcrypt.held.length, 1);
  });

  it('is busy for new passwords when too many checks wait, at the price of a room token each', async () => {
    const bcrypt = heldBcrypt('secret');
    const guard = createRoomPasswordGuard({
      compare: bcrypt.compare, concurrency: 1, maxWaiting: 1, now: clock(), perRoom: { capacity: 4, windowMs: 60_000 },
    });
    const elsewhere = { roomId: 'room-b', passwordHash: 'hash:b' };
    const line = [attempt(guard, 'x', 'guest:x', elsewhere), attempt(guard, 'secret', 'guest:y')];
    await new Promise((resolve) => setImmediate(resolve));

    const busy = { ok: false, reason: 'busy', retryAfter: 5 };
    assert.deepEqual(await attempt(guard, 'one', 'guest:a'), busy);
    assert.deepEqual(await attempt(guard, 'two', 'guest:a'), busy);
    assert.equal((await soon(attempt(guard, 'secret', 'guest:b'))).reason, 'in line', 'the password that is being checked waits for its check');
    assert.deepEqual(await attempt(guard, 'three', 'guest:a'), busy);
    assert.equal((await attempt(guard, 'four', 'guest:a')).reason, 'crowded', 'four tokens: one check and three busy answers');

    bcrypt.held[0].answer();
    await line[0];
    await new Promise((resolve) => setImmediate(resolve));
    bcrypt.held[1].answer();
    assert.deepEqual(await line[1], { ok: true });
    // The right password gave its token back, and the room has only that one.
    assert.equal((await attempt(guard, 'five', 'guest:a')).reason, 'wrong');
    assert.equal((await attempt(guard, 'six', 'guest:a')).reason, 'crowded');
  });

  it('charges a device nothing for a busy answer', async () => {
    const bcrypt = heldBcrypt('secret');
    const guard = createRoomPasswordGuard({ compare: bcrypt.compare, concurrency: 1, maxWaiting: 0, now: clock() });
    const held = attempt(guard, 'x', 'guest:x', { roomId: 'room-b', passwordHash: 'hash:b' });
    await new Promise((resolve) => setImmediate(resolve));
    for (let i = 0; i < 20; i++) assert.equal((await attempt(guard, `guess-${i}`)).reason, 'busy');
    bcrypt.held[0].answer();
    await held;
  });

  it('answers from the known right password while the line is full', async () => {
    const bcrypt = heldBcrypt('secret');
    const guard = createRoomPasswordGuard({ compare: bcrypt.compare, concurrency: 1, maxWaiting: 0 });
    guard.remember(ROOM.roomId, ROOM.passwordHash, 'secret');
    const held = attempt(guard, 'x', 'guest:x', { roomId: 'room-b', passwordHash: 'hash:b' });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(await attempt(guard, 'secret'), { ok: true });
    assert.deepEqual(await attempt(guard, 'nope'), { ok: false, reason: 'wrong' });
    bcrypt.held[0].answer();
    await held;
  });

  it('charges nobody when bcrypt itself fails', async () => {
    const bcrypt = heldBcrypt('secret');
    const guard = createRoomPasswordGuard({ compare: bcrypt.compare, now: clock(), perRoom: { capacity: 2, windowMs: 60_000 }, perDevice: { capacity: 1, windowMs: 60_000 } });
    const both = [attempt(guard, 'guess', 'guest:a'), attempt(guard, 'guess', 'guest:b')];
    const settled = Promise.allSettled(both);
    await new Promise((resolve) => setImmediate(resolve));
    bcrypt.held[0].fail();
    assert.deepEqual((await settled).map((r) => r.status), ['rejected', 'rejected']);
    // Every token is back.
    const next = [attempt(guard, 'one', 'guest:a'), attempt(guard, 'two', 'guest:b')];
    await new Promise((resolve) => setImmediate(resolve));
    for (const check of bcrypt.held.slice(1)) check.answer();
    assert.deepEqual(reasons(await Promise.all(next)), { wrong: 2 });
  });

  it('hashes new passwords in line with the checks', async () => {
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt);
    const results = await Promise.all([
      ...['a', 'b', 'c'].map((password) => guard.hash(password)),
      ...['x', 'y', 'z'].map((password) => attempt(guard, password)),
    ]);
    assert.deepEqual(results.slice(0, 3), ['hashed:a', 'hashed:b', 'hashed:c']);
    assert.deepEqual(reasons(results.slice(3)), { wrong: 3 });
    assert.equal(bcrypt.maxInFlight, 2);
  });

  it('uses bcrypt by default', async () => {
    const guard = createRoomPasswordGuard();
    const passwordHash = await guard.hash('party');
    assert.match(passwordHash, /^\$2[aby]\$10\$/);
    assert.deepEqual(await attempt(guard, 'party', 'guest:a', { passwordHash }), { ok: true });
    assert.equal((await attempt(guard, 'partx', 'guest:a', { passwordHash })).reason, 'wrong');
  });
});
