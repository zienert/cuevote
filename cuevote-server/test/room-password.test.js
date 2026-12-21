// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createAttemptBudget, createSemaphore, createRoomPasswordGuard, MAX_WAITING_PER_NET, MAX_PAID_WRONG } = require('../room-password');

function clock(start = 1_000_000) {
  let t = start;
  const now = () => t;
  now.advance = (ms) => { t += ms; };
  return now;
}

describe('room password attempt budget', () => {
  const NET = '203.0.113.7';
  // Wrong passwords as the guard counts them: a token of the network for the
  // room each.
  const wrongGuesses = (budget, n, netKey = NET, roomId = 'room-a') => {
    for (let i = 0; i < n; i++) assert.equal(budget.reserve(netKey, roomId), true, `token ${i + 1}`);
  };

  it('lets a network try 20 new passwords a minute in a room, then refuses with a wait', () => {
    const now = clock();
    const budget = createAttemptBudget({ now });
    wrongGuesses(budget, 19);
    assert.equal(budget.denial(NET, 'room-a'), null);
    wrongGuesses(budget, 1);

    const refused = budget.denial(NET, 'room-a');
    assert.equal(refused.ok, false);
    assert.equal(refused.reason, 'limited');
    assert.equal(refused.retryAfter, 3);
    assert.equal(refused.firstDenial, true);
    assert.equal(budget.denial(NET, 'room-a').firstDenial, false, 'a run of refusals is reported once');
    assert.equal(budget.reserve(NET, 'room-a'), false);

    now.advance(3000);
    assert.equal(budget.denial(NET, 'room-a'), null, 'one token is back after 3 s');
  });

  it('gives a token back, never past the full budget', () => {
    const budget = createAttemptBudget({ now: clock() });
    budget.refund(NET, 'room-a');
    for (let i = 0; i < 20; i++) assert.equal(budget.reserve(NET, 'room-a'), true);
    assert.equal(budget.reserve(NET, 'room-a'), false);
    budget.refund(NET, 'room-a');
    assert.equal(budget.reserve(NET, 'room-a'), true, 'a right password gives its token back');
    assert.equal(budget.reserve(NET, 'room-a'), false);
  });

  it('keeps a network\'s budget for each room apart', () => {
    const budget = createAttemptBudget({ now: clock() });
    wrongGuesses(budget, 20, NET, 'room-a');
    assert.equal(budget.denial(NET, 'room-a').reason, 'limited');
    assert.equal(budget.denial('198.51.100.1', 'room-a'), null, 'another network is not affected');
    assert.equal(budget.denial(NET, 'room-b'), null, 'nor is another room');
    wrongGuesses(budget, 20, NET, 'room-b');
  });

  it('has no budget per room: networks guessing do not use up anybody else\'s', () => {
    const budget = createAttemptBudget({ now: clock() });
    for (let n = 0; n < 50; n++) wrongGuesses(budget, 20, `198.51.100.${n}`);
    assert.equal(budget.denial(NET, 'room-a'), null);
    wrongGuesses(budget, 20, NET);
  });

  it('forgets networks and rooms whose budget is full again', () => {
    const now = clock();
    const budget = createAttemptBudget({ now });
    wrongGuesses(budget, 20);
    now.advance(60_000);
    budget.prune();
    wrongGuesses(budget, 19);
    assert.equal(budget.denial(NET, 'room-a'), null);
  });
});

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
  const ROOM = { netKey: '203.0.113.7', roomId: 'room-a', passwordHash: 'stored-hash' };
  const VENUE = '198.51.100.1';
  const STRANGER = '203.0.113.66';
  const guardWith = (bcrypt, options = {}) => createRoomPasswordGuard({ compare: bcrypt.compare, hash: bcrypt.hash, ...options });
  const refusal = ({ reason, retryAfter }) => ({ reason, retryAfter });
  // An attempt's answer if it comes at once, else 'in line': a check held
  // back never makes a test hang.
  const soon = (attempt) => Promise.race([attempt, new Promise((resolve) => setTimeout(() => resolve({ reason: 'in line' }), 50))]);

  it('tells right from wrong passwords', async () => {
    const guard = guardWith(fakeBcrypt('secret'));
    assert.deepEqual(await guard.verify({ ...ROOM, password: 'secret' }), { ok: true });
    assert.deepEqual(await guard.verify({ ...ROOM, password: 'nope' }), { ok: false, reason: 'wrong' });
  });

  it('checks a right password once, and gives its token back every time', async () => {
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt);
    for (let i = 0; i < 100; i++) assert.deepEqual(await guard.verify({ ...ROOM, password: 'secret' }), { ok: true }, `join ${i + 1}`);
    assert.equal(bcrypt.compares, 1);
    for (let i = 0; i < 20; i++) assert.equal((await guard.verify({ ...ROOM, password: `nope-${i}` })).reason, 'wrong', `guess ${i + 1}`);
    assert.equal(bcrypt.compares, 1, 'all 20 tokens were still there, and the known right password answered');
    const wrongOne = await guard.verify({ ...ROOM, password: 'nope-20' });
    const rightOne = await guard.verify({ ...ROOM, password: 'secret' });
    assert.equal(wrongOne.reason, 'limited');
    assert.deepEqual(refusal(rightOne), refusal(wrongOne), 'out of tokens, a network that got in is refused like any other');
  });

  it('refuses a network\'s 21st new password, right or wrong, without running bcrypt', async () => {
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt);
    for (let i = 0; i < 20; i++) {
      assert.equal((await guard.verify({ ...ROOM, password: `nope-${i}` })).reason, 'wrong');
    }
    const next = await guard.verify({ ...ROOM, password: 'nope-20' });
    assert.equal(next.reason, 'limited');
    const right = await guard.verify({ ...ROOM, password: 'secret' });
    assert.deepEqual(refusal(right), refusal(next), 'the same answer for the right password');
    assert.equal(bcrypt.compares, 20);
    assert.deepEqual(await guard.verify({ ...ROOM, netKey: '198.51.100.1', password: 'secret' }), { ok: true });
  });

  it('runs bcrypt 20 times for 30 new wrong passwords from one network at once', async () => {
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt);
    const results = await Promise.all(
      Array.from({ length: 30 }, (_, i) => guard.verify({ ...ROOM, password: `nope-${i}` })),
    );
    assert.equal(results.filter((r) => r.reason === 'wrong').length, 20);
    assert.equal(results.filter((r) => r.reason === 'limited').length, 10);
    assert.equal(bcrypt.compares, 20);
    assert.ok(bcrypt.maxInFlight <= 2, `at most two at once, saw ${bcrypt.maxInFlight}`);
  });

  it('after one right entry, makes a stranger on another network pay for every new password', async () => {
    const now = clock();
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt, { budget: createAttemptBudget({ now }), now });
    assert.deepEqual(await guard.verify({ ...ROOM, netKey: VENUE, password: 'secret' }), { ok: true });

    for (let i = 0; i < 20; i++) {
      assert.equal((await guard.verify({ ...ROOM, netKey: STRANGER, password: `pin-${i}` })).reason, 'wrong', `pin ${i}`);
    }
    const wrongOne = await guard.verify({ ...ROOM, netKey: STRANGER, password: 'pin-20' });
    const rightOne = await guard.verify({ ...ROOM, netKey: STRANGER, password: 'secret' });
    assert.equal(wrongOne.reason, 'limited');
    assert.deepEqual(refusal(rightOne), refusal(wrongOne), 'the right password is refused like any other');
    assert.equal(bcrypt.compares, 1, 'the known right password answered every PIN');

    for (let i = 0; i < 5; i++) {
      assert.deepEqual(await guard.verify({ ...ROOM, netKey: VENUE, password: 'secret' }), { ok: true }, 'the venue keeps passing');
    }

    // A token later the stranger's next new password is answered. The right
    // one passes and gives the token back.
    now.advance(3000);
    assert.deepEqual(await guard.verify({ ...ROOM, netKey: STRANGER, password: 'secret' }), { ok: true });
    assert.equal(bcrypt.compares, 1);
    assert.equal((await guard.verify({ ...ROOM, netKey: STRANGER, password: 'pin-21' })).reason, 'wrong');
    assert.equal((await guard.verify({ ...ROOM, netKey: STRANGER, password: 'pin-22' })).reason, 'limited');
  });

  it('gives a stranger on the network of a guest who got in no PIN without a token', async () => {
    const now = clock();
    const bcrypt = fakeBcrypt('4711');
    const guard = guardWith(bcrypt, { budget: createAttemptBudget({ now }), now });
    const tryPin = (n) => guard.verify({ ...ROOM, netKey: VENUE, password: String(n).padStart(4, '0') });
    assert.deepEqual(await tryPin(4711), { ok: true }, 'a guest gets in');

    // Someone else on the venue's network tries PINs: 20 new ones a minute.
    for (let n = 0; n < 20; n++) assert.equal((await tryPin(n)).reason, 'wrong', `PIN ${n}`);
    const answers = {};
    for (let n = 0; n < 10_000; n++) {
      const { reason = 'right' } = await tryPin(n);
      answers[reason] = (answers[reason] || 0) + 1;
    }
    assert.deepEqual(answers, { limited: 10_000 }, 'out of tokens, every PIN gets the same refusal, the right one and the tried ones too');
    assert.equal(bcrypt.compares, 1);

    // Trying every second, the next minute brings 20 more answers, no more.
    let next = 20;
    for (let s = 0; s < 60; s++) {
      now.advance(1000);
      while ((await tryPin(next)).reason === 'wrong') next++;
    }
    assert.equal(next, 40);
    assert.equal(bcrypt.compares, 1);
  });

  it('lets a network that guessed at one room into another', async () => {
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt);
    for (let i = 0; i < 20; i++) assert.equal((await guard.verify({ ...ROOM, netKey: VENUE, password: `x-${i}` })).reason, 'wrong');
    assert.equal((await guard.verify({ ...ROOM, netKey: VENUE, password: 'secret' })).reason, 'limited');

    const roomB = { ...ROOM, netKey: VENUE, roomId: 'room-b' };
    assert.deepEqual(await guard.verify({ ...roomB, password: 'secret' }), { ok: true }, 'room-b has 20 tokens of its own');
    for (let i = 0; i < 20; i++) assert.equal((await guard.verify({ ...roomB, password: `y-${i}` })).reason, 'wrong');
    assert.equal((await guard.verify({ ...roomB, password: 'y-20' })).reason, 'limited');
  });

  it('answers the same typo from one network once, for one token', async () => {
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt);
    const atOnce = await Promise.all(Array.from({ length: 10 }, () => guard.verify({ ...ROOM, netKey: VENUE, password: 'secert', client: {} })));
    assert.ok(atOnce.every((r) => r.reason === 'wrong'));
    for (let i = 0; i < 10; i++) assert.equal((await guard.verify({ ...ROOM, netKey: VENUE, password: 'secert' })).reason, 'wrong');
    assert.equal(bcrypt.compares, 1);

    for (let i = 0; i < 19; i++) assert.equal((await guard.verify({ ...ROOM, netKey: VENUE, password: `other-${i}` })).reason, 'wrong');
    assert.equal((await guard.verify({ ...ROOM, netKey: VENUE, password: 'other-19' })).reason, 'limited', 'one token went on the typo');
    assert.equal((await guard.verify({ ...ROOM, netKey: VENUE, password: 'secert' })).reason, 'limited', 'out of tokens, a paid-for typo is refused like any other');
  });

  it('refuses a network without tokens like any other, also for a password whose check it has under way', async () => {
    // Right after a start: a guest's check of the right password is still
    // under way while someone on the same network spends its other tokens.
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    let compares = 0;
    const guard = createRoomPasswordGuard({
      compare: async (password) => {
        compares++;
        if (password !== 'secret') return false;
        await held;
        return true;
      },
    });
    const guest = guard.verify({ ...ROOM, netKey: VENUE, password: 'secret' });
    for (let i = 0; i < 19; i++) assert.equal((await guard.verify({ ...ROOM, netKey: VENUE, password: `pin-${i}` })).reason, 'wrong', `pin ${i}`);

    const newOne = await soon(guard.verify({ ...ROOM, netKey: VENUE, password: 'pin-19' }));
    const triedOne = await soon(guard.verify({ ...ROOM, netKey: VENUE, password: 'pin-0' }));
    const rightOne = await soon(guard.verify({ ...ROOM, netKey: VENUE, password: 'secret' }));
    assert.equal(newOne.reason, 'limited');
    assert.deepEqual(refusal(triedOne), refusal(newOne), 'a remembered wrong answer is not looked up');
    assert.deepEqual(refusal(rightOne), refusal(newOne), 'the check under way is not joined');
    assert.equal(compares, 20);

    release();
    assert.deepEqual(await guest, { ok: true }, 'the guest whose check it was gets in');
  });

  it('lets 200 guests behind one router in at once, from an empty table, typos and all', async () => {
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt);
    const join = (password) => guard.verify({ ...ROOM, netKey: VENUE, password, client: {} });
    const results = await Promise.all([
      ...Array.from({ length: 200 }, () => join('secret')),
      ...Array.from({ length: 10 }, () => join('secert')),
      ...Array.from({ length: 4 }, (_, i) => join(`typo-${i}`)),
    ]);
    assert.ok(results.slice(0, 200).every((r) => r.ok), 'everybody who knows the password gets in');
    assert.ok(results.slice(200).every((r) => r.reason === 'wrong'));
    assert.equal(bcrypt.compares, 2, 'the same password for a room is checked once, and the typos behind the right one are answered by it');
    assert.ok(bcrypt.maxInFlight <= 2);

    // They come back at once, as after a Wi-Fi drop: in, without bcrypt.
    const again = await Promise.all(Array.from({ length: 200 }, () => join('secret')));
    assert.ok(again.every((r) => r.ok));
    assert.equal(bcrypt.compares, 2);

    // Five different typos took five tokens, the ten identical ones one.
    for (let i = 0; i < 15; i++) assert.equal((await join(`other-${i}`)).reason, 'wrong');
    assert.equal((await join('other-15')).reason, 'limited');
  });

  it('lets 200 guests on 200 networks in at once', async () => {
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt);
    const results = await Promise.all(Array.from({ length: 200 }, (_, i) => guard.verify({ ...ROOM, netKey: `2001:db8:${i.toString(16)}::/48`, password: 'secret', client: {} })));
    assert.ok(results.every((r) => r.ok));
    assert.equal(bcrypt.compares, 1, 'one check for all of them');
  });

  it('charges a network whose socket left before its check ran', async () => {
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt);
    assert.equal((await guard.verify({ ...ROOM, password: 'nope', wanted: () => false })).reason, 'dropped');
    assert.equal(bcrypt.compares, 0, 'nobody waits: bcrypt does not run');
    for (let i = 0; i < 19; i++) assert.equal((await guard.verify({ ...ROOM, password: `other-${i}` })).reason, 'wrong');
    assert.equal((await guard.verify({ ...ROOM, password: 'other-19' })).reason, 'limited', 'its token stayed spent');
  });

  it('charges a network for a check its socket left while bcrypt ran', async () => {
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt);
    let open = true;
    const left = guard.verify({ ...ROOM, netKey: STRANGER, password: 'nope', wanted: () => open });
    while (bcrypt.compares === 0) await new Promise((resolve) => setImmediate(resolve));
    open = false;
    assert.equal((await left).reason, 'dropped');

    assert.equal((await guard.verify({ ...ROOM, netKey: STRANGER, password: 'nope' })).reason, 'wrong', 'paid for, so answered');
    assert.equal(bcrypt.compares, 1);
    for (let i = 0; i < 19; i++) assert.equal((await guard.verify({ ...ROOM, netKey: STRANGER, password: `other-${i}` })).reason, 'wrong');
    assert.equal((await guard.verify({ ...ROOM, netKey: STRANGER, password: 'other-19' })).reason, 'limited', 'its token stayed spent');
  });

  it('lets a new network in while five others guess wrong passwords', async () => {
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt);
    const guesses = [];
    for (let n = 0; n < 5; n++) {
      for (let i = 0; i < 20; i++) guesses.push(guard.verify({ ...ROOM, netKey: `203.0.113.${100 + n}`, password: `pin-${n}-${i}` }));
    }
    assert.ok((await Promise.all(guesses)).every((r) => r.reason === 'wrong'));
    assert.deepEqual(await guard.verify({ ...ROOM, netKey: '198.51.100.99', password: 'secret' }), { ok: true });
    assert.equal((await guard.verify({ ...ROOM, netKey: '198.51.100.98', password: 'typo' })).reason, 'wrong');
  });

  it('remembers the password the owner set', async () => {
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt);
    guard.remember(ROOM.roomId, ROOM.passwordHash, 'secret');
    assert.deepEqual(await guard.verify({ ...ROOM, password: 'secret' }), { ok: true });
    assert.equal(bcrypt.compares, 0);
    assert.deepEqual(await guard.verify({ ...ROOM, password: 'secret!' }), { ok: false, reason: 'wrong' });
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
    const join = (passwordHash, password, netKey = ROOM.netKey) => guard.verify({ ...ROOM, netKey, passwordHash, password });
    assert.deepEqual(await join('hash:old', 'old'), { ok: true });
    assert.deepEqual(await join('hash:old', 'old'), { ok: true });
    assert.deepEqual(await join('hash:old', 'old', STRANGER), { ok: true });
    assert.deepEqual(await join('hash:old', 'new'), { ok: false, reason: 'wrong' });
    assert.deepEqual(await join('hash:old', 'new'), { ok: false, reason: 'wrong' });
    assert.equal(compares, 1, 'the right password answers for the wrong one');

    // The password is 'new' now.
    assert.deepEqual(await join('hash:new', 'old'), { ok: false, reason: 'wrong' });
    assert.deepEqual(await join('hash:new', 'new'), { ok: true }, 'wrong before, right now');
    assert.equal(compares, 3, 'both are checked again');
    assert.deepEqual(await join('hash:new', 'new'), { ok: true });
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
      const room = { ...ROOM, roomId: `room-${i}`, passwordHash: bcryptjs.hashSync(right, 4) };
      assert.equal(bcryptjs.compareSync(other, room.passwordHash), same, `bcrypt itself, case ${i}`);
      assert.deepEqual(await guard.verify({ ...room, password: right }), { ok: true });
      const before = compares;
      assert.equal((await guard.verify({ ...room, password: other })).ok, same, `case ${i}`);
      assert.equal(compares - before, 0, `case ${i}: from memory`);
    }
  });

  it('forgets a network\'s answers ten minutes after their last use', async () => {
    const now = clock();
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt, { budget: createAttemptBudget({ now }), now });
    const typo = () => guard.verify({ ...ROOM, password: 'secert' });
    await typo();
    now.advance(9 * 60_000);
    await typo();
    now.advance(9 * 60_000);
    await typo();
    assert.equal(bcrypt.compares, 1, 'each use keeps it ten more minutes');
    now.advance(10 * 60_000);
    guard.prune();
    assert.equal((await typo()).reason, 'wrong');
    assert.equal(bcrypt.compares, 2);
  });

  it('keeps at most a set number of wrong answers, and forgets the one unused longest first', async () => {
    assert.equal(MAX_PAID_WRONG, 200_000);
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt, { maxPaidWrong: 3 });
    const typo = (password, netKey = VENUE) => guard.verify({ ...ROOM, netKey, password });
    for (const password of ['a', 'b', 'c']) assert.equal((await typo(password)).reason, 'wrong');
    assert.equal(bcrypt.compares, 3);
    await typo('a'); // used again: now the newest
    await typo('d'); // a fourth: 'b' goes
    assert.equal(bcrypt.compares, 4);
    for (const password of ['a', 'c', 'd']) assert.equal((await typo(password)).reason, 'wrong');
    assert.equal(bcrypt.compares, 4, 'kept: answered from memory');
    assert.equal((await typo('b')).reason, 'wrong');
    assert.equal(bcrypt.compares, 5, 'forgotten: checked again, for a token');

    // The cap is server-wide: another network's answers push these out too.
    for (const password of ['e', 'f', 'g']) await typo(password, STRANGER);
    assert.equal(bcrypt.compares, 8);
    await typo('d');
    assert.equal(bcrypt.compares, 9);
  });

  it('drops what it knows about rooms that are gone or have another password', async () => {
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt);
    for (const roomId of ['room-a', 'room-b', 'room-c']) guard.remember(roomId, `hash:${roomId}`, 'secret');
    const current = { 'room-a': 'hash:room-a', 'room-b': 'hash:another' };
    guard.prune((roomId) => current[roomId] || null);

    const join = (roomId) => guard.verify({ ...ROOM, roomId, passwordHash: `hash:${roomId}`, password: 'secret' });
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

  it('checks the same password for a room once, from any network', async () => {
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt);
    const results = await Promise.all([
      guard.verify({ ...ROOM, password: 'secret' }),
      guard.verify({ ...ROOM, password: 'secret' }),
      guard.verify({ ...ROOM, netKey: '198.51.100.1', password: 'secret' }),
      guard.verify({ ...ROOM, roomId: 'room-b', password: 'secret' }),
    ]);
    assert.ok(results.every((r) => r.ok));
    assert.equal(bcrypt.compares, 2, 'once for each room');
  });

  it('charges a shared wrong password once to each network', async () => {
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt);
    const nets = [VENUE, STRANGER];
    const results = await Promise.all(nets.flatMap((netKey) => Array.from({ length: 10 }, () => guard.verify({ ...ROOM, netKey, password: 'nope' }))));
    assert.ok(results.every((r) => r.reason === 'wrong'));
    assert.equal(bcrypt.compares, 1);

    // Each network has 19 new passwords left in the room.
    for (const netKey of nets) {
      for (let i = 0; i < 19; i++) assert.equal((await guard.verify({ ...ROOM, netKey, password: `${netKey}-${i}` })).reason, 'wrong');
      assert.equal((await guard.verify({ ...ROOM, netKey, password: `${netKey}-19` })).reason, 'limited');
    }
  });

  it('runs one check per client at a time', async () => {
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt);
    const client = {};
    const results = await Promise.all(['a', 'b', 'secret'].map((password) => guard.verify({ ...ROOM, password, client })));
    assert.deepEqual(results.map((r) => r.ok), [false, false, true]);
    assert.equal(bcrypt.compares, 3);
    assert.equal(bcrypt.maxInFlight, 1, 'one after another, although two could run');
  });

  it('skips bcrypt for a check nobody waits for any more', async () => {
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt);
    const client = {};
    let latest = 0;
    const join = (password) => {
      const seq = ++latest;
      return guard.verify({ ...ROOM, password, client, wanted: () => latest === seq });
    };
    const first = join('nope');
    const second = join('wrong-too');
    const third = join('secret');
    assert.deepEqual(await Promise.all([first, second, third]), [
      { ok: false, reason: 'dropped' },
      { ok: false, reason: 'dropped' },
      { ok: true },
    ]);
    assert.equal(bcrypt.compares, 1, 'only the latest join is checked');
  });

  it('answers busy to new passwords when too many checks wait', async () => {
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt, { concurrency: 1, maxWaiting: 3 });
    const attempts = Array.from({ length: 6 }, (_, i) => guard.verify({ ...ROOM, netKey: `198.51.100.${i}`, password: `guess-${i}` }));
    attempts.push(guard.verify({ ...ROOM, netKey: '198.51.100.0', password: 'guess-0' }));
    const results = await Promise.all(attempts);
    assert.equal(results.slice(0, 4).filter((r) => r.reason === 'wrong').length, 4, 'one under way and three waiting');
    assert.deepEqual(results.slice(4, 6), [
      { ok: false, reason: 'busy', retryAfter: 5 },
      { ok: false, reason: 'busy', retryAfter: 5 },
    ]);
    assert.equal(results[6].reason, 'wrong', 'a password its network already paid for joins its check, however long the line');
    assert.equal(bcrypt.compares, 4);
    assert.deepEqual(await guard.verify({ ...ROOM, password: 'secret' }), { ok: true }, 'the line is free again');

    // A busy answer keeps its token: 19 new passwords are left.
    for (let i = 0; i < 19; i++) assert.equal((await guard.verify({ ...ROOM, netKey: '198.51.100.4', password: `next-${i}` })).reason, 'wrong');
    assert.equal((await guard.verify({ ...ROOM, netKey: '198.51.100.4', password: 'next-19' })).reason, 'limited');
  });

  it('answers from the known right password while the line is full', async () => {
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    let compares = 0;
    const guard = createRoomPasswordGuard({
      compare: async () => {
        compares++;
        await held;
        return false;
      },
      concurrency: 1,
      maxWaiting: 3,
    });
    // Guesses at another room fill the line: one under way, three waiting.
    const roomB = { ...ROOM, roomId: 'room-b' };
    const guesses = Array.from({ length: 4 }, (_, i) => guard.verify({ ...roomB, netKey: `203.0.113.${i}`, password: `guess-${i}` }));
    assert.equal((await soon(guard.verify({ ...roomB, netKey: STRANGER, password: 'guess-x' }))).reason, 'busy');

    guard.remember(ROOM.roomId, ROOM.passwordHash, 'secret');
    assert.deepEqual(await soon(guard.verify({ ...ROOM, netKey: VENUE, password: 'secret' })), { ok: true }, 'the right password is not busy');
    assert.deepEqual(await soon(guard.verify({ ...ROOM, netKey: STRANGER, password: 'guess' })), { ok: false, reason: 'wrong' }, 'nor is a wrong one');
    assert.deepEqual(await soon(guard.verify({ ...ROOM, netKey: STRANGER, password: 'guess' })), { ok: false, reason: 'wrong' });

    // The right one gave its token back. The wrong one kept its token, and
    // its repeat cost none.
    for (let i = 0; i < 20; i++) assert.equal((await soon(guard.verify({ ...ROOM, netKey: VENUE, password: `typo-${i}` }))).reason, 'wrong');
    for (let i = 0; i < 19; i++) assert.equal((await soon(guard.verify({ ...ROOM, netKey: STRANGER, password: `more-${i}` }))).reason, 'wrong');
    assert.equal((await soon(guard.verify({ ...ROOM, netKey: STRANGER, password: 'more-19' }))).reason, 'limited');
    assert.equal(compares, 1, 'none of them waited for bcrypt');

    release();
    assert.ok((await Promise.all(guesses)).every((r) => r.reason === 'wrong'));
  });

  it('holds at most 20 checks of one network at a time, over all rooms', async () => {
    assert.equal(MAX_WAITING_PER_NET, 20);
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    let compares = 0;
    const guard = createRoomPasswordGuard({
      compare: async () => {
        compares++;
        await held;
        return false;
      },
    });
    // One new password for each of 25 rooms: no room's budget stops them.
    const guess = (netKey, n, password = `guess-${n}`) => guard.verify({ ...ROOM, netKey, roomId: `room-${n}`, password });
    const inLine = Array.from({ length: 20 }, (_, n) => guess(STRANGER, n));
    const more = await Promise.all(Array.from({ length: 5 }, (_, n) => soon(guess(STRANGER, 20 + n))));
    assert.deepEqual(more.map(({ reason }) => reason), Array(5).fill('busy'), 'past 20 waiting, the network is busy');
    // 'Busy' costs a token here too. Otherwise a stranger could try passwords
    // for free, and the one a fellow guest is having checked would stand out.
    for (let i = 0; i < 19; i++) assert.equal((await soon(guess(STRANGER, 20, `next-${i}`))).reason, 'busy');
    assert.equal((await soon(guess(STRANGER, 20, 'next-19'))).reason, 'limited', 'every busy answer cost a token');
    assert.equal((await soon(guess(VENUE, 0, 'venue-guess'))).reason, 'in line', 'another network still gets in line');
    assert.equal(compares, 2, 'two under way, the others waiting');

    release();
    assert.ok((await Promise.all(inLine)).every((r) => r.reason === 'wrong'));
    assert.equal((await guess(STRANGER, 30)).reason, 'wrong', 'with its checks done, the network gets in line again');
  });

  it('does not charge a guess when bcrypt itself fails', async () => {
    let calls = 0;
    const guard = createRoomPasswordGuard({
      compare: async () => {
        calls++;
        throw new Error('Invalid salt version');
      },
    });
    for (let i = 0; i < 25; i++) {
      await assert.rejects(guard.verify({ ...ROOM, password: `x-${i}` }), /Invalid salt/);
    }
    assert.equal(calls, 25, 'failures of ours are not counted against the network');
  });

  it('hashes new passwords in line with the checks', async () => {
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt);
    const work = [
      guard.hash('one'),
      guard.verify({ ...ROOM, password: 'secret' }),
      guard.hash('two'),
      guard.verify({ ...ROOM, password: 'nope' }),
    ];
    const [one, , two] = await Promise.all(work);
    assert.equal(one, 'hashed:one');
    assert.equal(two, 'hashed:two');
    assert.equal(bcrypt.maxInFlight, 2);
  });

  it('uses bcrypt by default', async () => {
    const bcryptjs = require('bcryptjs');
    const guard = createRoomPasswordGuard();
    const passwordHash = await guard.hash('party-4711');
    assert.equal(bcryptjs.getRounds(passwordHash), 10);
    assert.deepEqual(await guard.verify({ ...ROOM, passwordHash, password: 'party-4711' }), { ok: true });
    assert.deepEqual(await guard.verify({ ...ROOM, passwordHash, password: 'party-4712' }), { ok: false, reason: 'wrong' });
  });
});
