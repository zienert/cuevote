// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createAttemptBudget, createSemaphore, createRoomPasswordGuard } = require('../room-password');

function clock(start = 1_000_000) {
  let t = start;
  const now = () => t;
  now.advance = (ms) => { t += ms; };
  return now;
}

describe('room password attempt budget', () => {
  const NET = '203.0.113.7';
  // Wrong passwords as the guard counts them: a token of the network for the
  // room each, then the room.
  const wrongGuesses = (budget, n, netKey = NET, roomId = 'room-a') => {
    for (let i = 0; i < n; i++) {
      assert.equal(budget.reserve(netKey, roomId), true, `token ${i + 1}`);
      budget.chargeRoom(roomId);
    }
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
    assert.equal(refused.scope, 'net');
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
    assert.equal(budget.denial(NET, 'room-a').scope, 'net');
    assert.equal(budget.denial('198.51.100.1', 'room-a'), null, 'another network is not affected');
    assert.equal(budget.denial(NET, 'room-b'), null, 'nor is another room');
    wrongGuesses(budget, 20, NET, 'room-b');
  });

  it('lets a room take 100 wrong guesses a minute from all networks together', () => {
    const budget = createAttemptBudget({ now: clock() });
    for (let n = 0; n < 4; n++) wrongGuesses(budget, 20, `198.51.100.${n}`);
    wrongGuesses(budget, 19, '198.51.100.4');
    assert.equal(budget.denial('198.51.100.200', 'room-a'), null, 'after 99');
    wrongGuesses(budget, 1, '198.51.100.4');
    const refused = budget.denial('198.51.100.200', 'room-a');
    assert.equal(refused.scope, 'room');
    assert.equal(refused.retryAfter, 1, 'one guess per 0.6 s comes back to the room');
    assert.equal(budget.denial('198.51.100.200', 'room-b'), null, 'other rooms are not affected');
  });

  it('spends nothing when it refuses', () => {
    const budget = createAttemptBudget({ now: clock() });
    for (let n = 0; n < 5; n++) wrongGuesses(budget, 20, `198.51.100.${n}`);
    // The room is out. A fresh network trying it keeps its own tokens.
    for (let i = 0; i < 5; i++) assert.equal(budget.denial(NET, 'room-a').scope, 'room');
    wrongGuesses(budget, 19, NET, 'room-b');
    assert.equal(budget.denial(NET, 'room-b'), null);
  });

  it('counts wrong guesses past the room budget as debt', () => {
    const now = clock();
    const budget = createAttemptBudget({ now });
    for (let i = 0; i < 102; i++) budget.chargeRoom('room-a'); // checks under way when it ran out
    assert.equal(budget.denial(NET, 'room-a').retryAfter, 2);
    now.advance(1200);
    assert.notEqual(budget.denial(NET, 'room-a'), null);
    now.advance(600);
    assert.equal(budget.denial(NET, 'room-a'), null);
  });

  it('says how long until both the network and the room can guess again', () => {
    const budget = createAttemptBudget({ perNetAndRoom: { capacity: 1, windowMs: 10_000 }, perRoom: { capacity: 1, windowMs: 60_000 }, now: clock() });
    wrongGuesses(budget, 1);
    const refused = budget.denial(NET, 'room-a');
    assert.equal(refused.scope, 'room');
    assert.equal(refused.retryAfter, 60);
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
  const refusal = ({ reason, scope, retryAfter }) => ({ reason, scope, retryAfter });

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
    assert.equal(bcrypt.compares, 21, 'all 20 tokens were still there');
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
    assert.equal(next.scope, 'net');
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
    assert.equal(bcrypt.compares, 21);

    for (let i = 0; i < 5; i++) {
      assert.deepEqual(await guard.verify({ ...ROOM, netKey: VENUE, password: 'secret' }), { ok: true }, 'the venue keeps passing');
    }

    // A token later the stranger's next new password is checked. The right
    // one passes without bcrypt and gives the token back.
    now.advance(3000);
    assert.deepEqual(await guard.verify({ ...ROOM, netKey: STRANGER, password: 'secret' }), { ok: true });
    assert.equal(bcrypt.compares, 21);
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
    assert.deepEqual(answers, { wrong: 20, limited: 9980 }, 'out of tokens, every PIN is refused, the right one too; tried ones stay wrong');
    assert.equal(bcrypt.compares, 21);

    // Trying every second, the next minute brings 20 more checks, no more.
    let next = 20;
    for (let s = 0; s < 60; s++) {
      now.advance(1000);
      while ((await tryPin(next)).reason === 'wrong') next++;
    }
    assert.equal(next, 40);
    assert.equal(bcrypt.compares, 41);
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
    assert.equal((await guard.verify({ ...ROOM, netKey: VENUE, password: 'secert' })).reason, 'wrong', 'paid for, so still answered');
  });

  it('lets a crowd behind one router in at once, typos and all', async () => {
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt);
    const results = await Promise.all([
      ...Array.from({ length: 30 }, () => guard.verify({ ...ROOM, password: 'secret', client: {} })),
      ...Array.from({ length: 5 }, (_, i) => guard.verify({ ...ROOM, password: `typo-${i}`, client: {} })),
    ]);
    assert.ok(results.slice(0, 30).every((r) => r.ok), 'everybody who knows the password gets in');
    assert.ok(results.slice(30).every((r) => r.reason === 'wrong'));
    assert.equal(bcrypt.compares, 6, 'the same password for a room is checked once');
    assert.ok(bcrypt.maxInFlight <= 2);
  });

  it('charges a network whose socket left before its check ran', async () => {
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt);
    assert.equal((await guard.verify({ ...ROOM, password: 'nope', wanted: () => false })).reason, 'dropped');
    assert.equal(bcrypt.compares, 0, 'nobody waits: bcrypt does not run');
    for (let i = 0; i < 19; i++) assert.equal((await guard.verify({ ...ROOM, password: `other-${i}` })).reason, 'wrong');
    assert.equal((await guard.verify({ ...ROOM, password: 'other-19' })).reason, 'limited', 'its token stayed spent');
  });

  it('charges a network and the room for a check its socket left while bcrypt ran', async () => {
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt, { budget: createAttemptBudget({ perRoom: { capacity: 2, windowMs: 60_000 } }) });
    let open = true;
    const left = guard.verify({ ...ROOM, netKey: STRANGER, password: 'nope', wanted: () => open });
    while (bcrypt.compares === 0) await new Promise((resolve) => setImmediate(resolve));
    open = false;
    assert.equal((await left).reason, 'dropped');

    assert.equal((await guard.verify({ ...ROOM, netKey: STRANGER, password: 'nope' })).reason, 'wrong', 'paid for, so answered');
    assert.equal(bcrypt.compares, 1);
    assert.equal((await guard.verify({ ...ROOM, netKey: VENUE, password: 'other' })).reason, 'wrong');
    assert.equal((await guard.verify({ ...ROOM, netKey: VENUE, password: 'more' })).scope, 'room', 'the room was charged for it');
  });

  it('remembers the password the owner set', async () => {
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt);
    guard.remember(ROOM.roomId, ROOM.passwordHash, 'secret');
    assert.deepEqual(await guard.verify({ ...ROOM, password: 'secret' }), { ok: true });
    assert.equal(bcrypt.compares, 0);
    assert.deepEqual(await guard.verify({ ...ROOM, password: 'secret!' }), { ok: false, reason: 'wrong' });
    assert.equal(bcrypt.compares, 1, 'any other password still goes to bcrypt');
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
    assert.equal(compares, 2);

    // The password is 'new' now.
    assert.deepEqual(await join('hash:new', 'old'), { ok: false, reason: 'wrong' });
    assert.deepEqual(await join('hash:new', 'new'), { ok: true }, 'wrong before, right now');
    assert.equal(compares, 4, 'both are checked again');
    assert.deepEqual(await join('hash:new', 'new'), { ok: true });
    assert.equal(compares, 4);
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

  it('charges a shared wrong password once to the room and once to each network', async () => {
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt);
    const nets = [VENUE, STRANGER];
    const results = await Promise.all(nets.flatMap((netKey) => Array.from({ length: 10 }, () => guard.verify({ ...ROOM, netKey, password: 'nope' }))));
    assert.ok(results.every((r) => r.reason === 'wrong'));
    assert.equal(bcrypt.compares, 1);

    // Each network has 19 new passwords left in the room, and the room has
    // 99 wrong ones: 38 of them go to the two networks here.
    for (const netKey of nets) {
      for (let i = 0; i < 19; i++) assert.equal((await guard.verify({ ...ROOM, netKey, password: `${netKey}-${i}` })).reason, 'wrong');
      assert.equal((await guard.verify({ ...ROOM, netKey, password: `${netKey}-19` })).scope, 'net');
    }
    const more = await Promise.all(Array.from({ length: 61 }, (_, i) => guard.verify({ ...ROOM, netKey: `192.0.2.${i}`, password: `more-${i}` })));
    assert.ok(more.every((r) => r.reason === 'wrong'));
    assert.equal((await guard.verify({ ...ROOM, netKey: '192.0.2.200', password: 'more-61' })).scope, 'room');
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
