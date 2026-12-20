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
  const wrongGuesses = (budget, n, netKey = NET, roomId = 'room-a') => {
    for (let i = 0; i < n; i++) budget.charge(netKey, roomId);
  };

  it('lets a network guess wrong 20 times a minute, then refuses with a wait', () => {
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

    now.advance(3000);
    assert.equal(budget.denial(NET, 'room-a'), null, 'one guess is back after 3 s');
  });

  it('applies the network budget across rooms', () => {
    const budget = createAttemptBudget({ now: clock() });
    for (let i = 0; i < 20; i++) budget.charge(NET, `room-${i}`);
    assert.equal(budget.denial(NET, 'room-99').scope, 'net');
    assert.equal(budget.denial('198.51.100.1', 'room-99'), null, 'another network is not affected');
  });

  it('lets a room be guessed at wrong 30 times a minute across all networks', () => {
    const budget = createAttemptBudget({ now: clock() });
    for (let n = 0; n < 3; n++) wrongGuesses(budget, 10, `198.51.100.${n}`);
    const refused = budget.denial('198.51.100.200', 'room-a');
    assert.equal(refused.scope, 'room');
    assert.equal(refused.retryAfter, 2, 'one guess per 2 s comes back to the room');
    assert.equal(budget.denial('198.51.100.200', 'room-b'), null, 'other rooms are not affected');
  });

  it('spends nothing when it refuses', () => {
    const budget = createAttemptBudget({ now: clock() });
    for (let n = 0; n < 3; n++) wrongGuesses(budget, 10, `198.51.100.${n}`);
    // The room is out. A fresh network trying it keeps its own guesses.
    for (let i = 0; i < 5; i++) assert.equal(budget.denial(NET, 'room-a').scope, 'room');
    wrongGuesses(budget, 19, NET, 'room-b');
    assert.equal(budget.denial(NET, 'room-b'), null);
  });

  it('counts wrong guesses past the budget as debt', () => {
    const now = clock();
    const budget = createAttemptBudget({ now });
    wrongGuesses(budget, 21); // two checks under way when the budget ran out
    assert.equal(budget.denial(NET, 'room-a').retryAfter, 6);
    now.advance(3000);
    assert.notEqual(budget.denial(NET, 'room-a'), null);
    now.advance(3000);
    assert.equal(budget.denial(NET, 'room-a'), null);
  });

  it('says how long until both the network and the room can guess again', () => {
    const budget = createAttemptBudget({ perNet: { capacity: 1, windowMs: 10_000 }, perRoom: { capacity: 1, windowMs: 60_000 }, now: clock() });
    budget.charge(NET, 'room-a');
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
  const guardWith = (bcrypt, options = {}) => createRoomPasswordGuard({ compare: bcrypt.compare, hash: bcrypt.hash, ...options });

  it('tells right from wrong passwords', async () => {
    const guard = guardWith(fakeBcrypt('secret'));
    assert.deepEqual(await guard.verify({ ...ROOM, password: 'secret' }), { ok: true });
    assert.deepEqual(await guard.verify({ ...ROOM, password: 'nope' }), { ok: false, reason: 'wrong' });
  });

  it('never charges a right password, and checks it with bcrypt once', async () => {
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt);
    for (let i = 0; i < 100; i++) assert.deepEqual(await guard.verify({ ...ROOM, password: 'secret' }), { ok: true }, `join ${i + 1}`);
    for (let i = 0; i < 20; i++) assert.equal((await guard.verify({ ...ROOM, password: `nope-${i}` })).reason, 'wrong', `guess ${i + 1}`);
    assert.equal(bcrypt.compares, 21);
  });

  it('lets a right password in at once after one right entry, whatever the budgets say', async () => {
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt);
    assert.deepEqual(await guard.verify({ ...ROOM, password: 'secret' }), { ok: true });

    // 30 wrong guesses spend the room's budget; the first network is out too.
    for (let i = 0; i < 30; i++) {
      const netKey = i < 20 ? '198.51.100.1' : '198.51.100.2';
      assert.equal((await guard.verify({ ...ROOM, netKey, password: `nope-${i}` })).reason, 'wrong', `guess ${i + 1}`);
    }
    assert.equal((await guard.verify({ ...ROOM, netKey: '198.51.100.3', password: 'nope-30' })).scope, 'room');
    assert.equal(bcrypt.compares, 31);

    for (const netKey of ['198.51.100.1', '198.51.100.2', '198.51.100.3', ROOM.netKey]) {
      assert.deepEqual(await guard.verify({ ...ROOM, netKey, password: 'secret' }), { ok: true }, netKey);
    }
    assert.equal(bcrypt.compares, 31, 'no bcrypt and no budget for the known password');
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

  it('forgets a known password when the room\'s password changes', async () => {
    let compares = 0;
    const guard = createRoomPasswordGuard({
      compare: async (password, passwordHash) => {
        compares++;
        return passwordHash === `hash:${password}`;
      },
    });
    const join = (passwordHash, password) => guard.verify({ ...ROOM, passwordHash, password });
    assert.deepEqual(await join('hash:old', 'old'), { ok: true });
    assert.deepEqual(await join('hash:old', 'old'), { ok: true });
    assert.equal(compares, 1);

    // The password is 'new' now.
    assert.deepEqual(await join('hash:new', 'old'), { ok: false, reason: 'wrong' });
    assert.equal(compares, 2, 'the old password is checked again, and is wrong');
    assert.deepEqual(await join('hash:new', 'new'), { ok: true });
    assert.deepEqual(await join('hash:new', 'new'), { ok: true });
    assert.equal(compares, 3);
    assert.deepEqual(await join('hash:new', 'old'), { ok: false, reason: 'wrong' });
    assert.equal(compares, 4);

    guard.forget(ROOM.roomId);
    assert.deepEqual(await join('hash:new', 'new'), { ok: true });
    assert.equal(compares, 5, 'forgotten: checked again');
  });

  it('drops the known passwords of rooms that are gone or have another password', async () => {
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt);
    for (const roomId of ['room-a', 'room-b', 'room-c']) guard.remember(roomId, `hash:${roomId}`, 'secret');
    const now = { 'room-a': 'hash:room-a', 'room-b': 'hash:another' };
    guard.prune((roomId) => now[roomId] || null);

    const join = (roomId) => guard.verify({ ...ROOM, roomId, passwordHash: `hash:${roomId}`, password: 'secret' });
    assert.deepEqual(await join('room-a'), { ok: true });
    assert.equal(bcrypt.compares, 0, 'room-a is kept');
    await join('room-b');
    await join('room-c');
    assert.equal(bcrypt.compares, 2, 'room-b and room-c were dropped');

    guard.prune(() => { throw new Error('database busy'); });
    await join('room-a');
    assert.equal(bcrypt.compares, 2, 'kept when the room cannot be looked up');
  });

  it('refuses the 21st wrong password of a network without running bcrypt', async () => {
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt);
    for (let i = 0; i < 20; i++) {
      assert.equal((await guard.verify({ ...ROOM, password: `nope-${i}` })).reason, 'wrong');
    }
    const next = await guard.verify({ ...ROOM, password: 'nope-20' });
    assert.equal(next.reason, 'limited');
    assert.equal(next.scope, 'net');
    assert.equal(bcrypt.compares, 20);

    const right = await guard.verify({ ...ROOM, password: 'secret' });
    assert.equal(right.reason, 'limited', 'over budget, even the right password is not checked');
    assert.equal(bcrypt.compares, 20);
    assert.deepEqual(await guard.verify({ ...ROOM, netKey: '198.51.100.1', password: 'secret' }), { ok: true });
  });

  it('runs bcrypt at most 21 times for 30 wrong passwords sent at once', async () => {
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt);
    const results = await Promise.all(
      Array.from({ length: 30 }, (_, i) => guard.verify({ ...ROOM, password: `nope-${i}` })),
    );
    const wrong = results.filter((r) => r.reason === 'wrong').length;
    assert.ok(wrong >= 20 && wrong <= 21, `${wrong} checked: the budget, and one more under way when it ran out`);
    assert.equal(results.filter((r) => r.reason === 'limited').length, 30 - wrong);
    assert.equal(bcrypt.compares, wrong);
    assert.ok(bcrypt.maxInFlight <= 2, `at most two at once, saw ${bcrypt.maxInFlight}`);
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
    const nets = ['198.51.100.1', '198.51.100.2'];
    const results = await Promise.all(nets.flatMap((netKey) => Array.from({ length: 10 }, () => guard.verify({ ...ROOM, netKey, password: 'nope' }))));
    assert.ok(results.every((r) => r.reason === 'wrong'));
    assert.equal(bcrypt.compares, 1);

    // Each network has 19 wrong guesses left, in any room.
    for (const netKey of nets) {
      const roomId = `room-of-${netKey}`;
      for (let i = 0; i < 19; i++) assert.equal((await guard.verify({ ...ROOM, netKey, roomId, password: `other-${i}` })).reason, 'wrong');
      assert.equal((await guard.verify({ ...ROOM, netKey, roomId, password: 'other-19' })).scope, 'net');
    }
    // The room has 29.
    for (let i = 0; i < 29; i++) assert.equal((await guard.verify({ ...ROOM, netKey: `192.0.2.${i}`, password: `more-${i}` })).reason, 'wrong');
    assert.equal((await guard.verify({ ...ROOM, netKey: '192.0.2.200', password: 'more-29' })).scope, 'room');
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

  it('answers busy when too many checks wait, and runs them all otherwise', async () => {
    const bcrypt = fakeBcrypt('secret');
    const guard = guardWith(bcrypt, { concurrency: 1, maxWaiting: 3 });
    const attempts = Array.from({ length: 6 }, (_, i) => guard.verify({ ...ROOM, netKey: `198.51.100.${i}`, password: `guess-${i}` }));
    attempts.push(guard.verify({ ...ROOM, password: 'guess-0' }));
    const results = await Promise.all(attempts);
    assert.equal(results.slice(0, 4).filter((r) => r.reason === 'wrong').length, 4, 'one under way and three waiting');
    assert.deepEqual(results.slice(4, 6), [
      { ok: false, reason: 'busy', retryAfter: 5 },
      { ok: false, reason: 'busy', retryAfter: 5 },
    ]);
    assert.equal(results[6].reason, 'wrong', 'a password already under way joins its check, however long the line');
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
