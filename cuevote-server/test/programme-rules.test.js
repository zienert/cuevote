// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// The rules for content hold for programmes too. Somebody banned plans nothing,
// and what they had planned ends with the ban. The rules come before the first
// programme, as before the first channel. Guests read a programme's name, so
// the word filter does as well. And the operator can stop one programme.

require('./helpers/no-network');
const { describe, it, before, after, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const programmes = require('../programme');

const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
const T0 = Date.UTC(2026, 11, 5, 19, 0, 0);
const VIDEO = 'aaaaaaaaaaa';

describe('the rules for content and a programme', () => {
  const rooms = new Map();
  const clients = new Set();
  let db;
  let Room;
  let moderation;
  let dir;
  let cwd;
  let realFetch;
  let count = 0;

  const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(setImmediate); };
  const socket = (id, { caps = [] } = {}) => {
    const heard = [];
    const ws = { id: `ws-${clients.size}`, readyState: 1, user: { ...db.getUser(id) }, caps: new Set(caps), country: 'nl', heard, send: (data) => heard.push(JSON.parse(data)), close() { this.readyState = 3; } };
    clients.add(ws);
    return ws;
  };
  const wake = (id) => {
    const room = new Room(id, 'Quiz night', 'test-key', db.getRoom(id));
    rooms.set(id, room);
    return room;
  };
  const putToSleep = (room) => {
    room.destroy();
    rooms.delete(room.id);
  };
  // Each test has a host of its own.
  const host = () => {
    count += 1;
    const id = `host-${count}`;
    db.upsertUser({ id, email: `${id}@example.test`, name: `Person ${id}`, picture: '' });
    return id;
  };
  const channel = (owner, name = 'quiz') => {
    const id = `${name}-${owner}`;
    db.createRoom({ id, name: 'Quiz night', description: '', owner_id: owner, color: 'x', is_public: 0, password: null, provider: 'youtube' });
    return id;
  };
  const plan = (over = {}) => ({ title: 'Quiz', startsAt: T0, items: [{ videoId: VIDEO, start: 0, end: null }], ...over });
  // What the socket hears back for a save: the refusals, and whether it was answered.
  const save = async (room, ws, over) => {
    ws.heard.length = 0;
    await room.handleMessage(ws, { type: 'PROGRAMME_SAVE', msgId: 'm1', payload: plan(over) });
    await settle();
    return { refused: ws.heard.filter((m) => m.type === 'error').map((m) => m.code), answered: ws.heard.some((m) => m.type === 'ACK' && m.msgId === 'm1') };
  };
  const phase = (room) => room.projectedProgramme()?.phase;
  const stored = (id) => programmes.programmeFromRow(db.getRoomProgramme(id));

  before(() => {
    cwd = process.cwd();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cuevote-programme-rules-'));
    process.chdir(dir); // db.js opens ./cuevote.db
    db = require('../db');
    Room = require('../Room');
    moderation = require('../moderation');
    moderation.init({ rooms, clients });
    realFetch = globalThis.fetch;
    globalThis.fetch = async (url) => ({
      ok: true,
      json: async () => ({
        items: new URL(url).searchParams.get('id').split(',').map((id) => ({
          id,
          snippet: { title: `Title ${id}`, channelTitle: 'Channel', liveBroadcastContent: 'none', categoryId: '10', thumbnails: { high: { url: 'https://example.test/t.jpg' } } },
          status: { privacyStatus: 'public', uploadStatus: 'processed', embeddable: true, madeForKids: false },
          contentDetails: { duration: 'PT4M' },
        })),
      }),
    });
  });

  beforeEach(() => mock.timers.enable({ apis: ['Date'], now: T0 - 5 * MIN }));

  afterEach(() => {
    for (const room of rooms.values()) if (!room.destroyed) room.destroy();
    rooms.clear();
    clients.clear();
    mock.timers.reset();
  });

  after(() => {
    globalThis.fetch = realFetch;
    try { require('../db-async').shutdown(); } catch { /* never started */ }
    process.chdir(cwd);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  describe('planning', () => {
    it('takes nothing from a banned host, who can still end what is there', async () => {
      const owner = host();
      const room = wake(channel(owner));
      const ws = socket(owner);
      assert.deepEqual(await save(room, ws), { refused: [], answered: true });

      db.addBan(owner, { reason: 'spam' }); // without what banUser does to the programme
      moderation.refresh();
      assert.deepEqual(await save(room, ws, { title: 'Quiz II' }), { refused: ['PROGRAMME_BANNED'], answered: true });
      assert.equal(ws.heard.find((m) => m.type === 'error').message, moderation.bannedRefusal().message);
      assert.deepEqual([room.programme.title, stored(room.id).title], ['Quiz', 'Quiz']);

      await room.handleMessage(ws, { type: 'PROGRAMME_DELETE', msgId: 'm2', payload: { id: room.programme.id } });
      assert.deepEqual([room.programme, db.getRoomProgramme(room.id)], [null, undefined]);
    });

    it('asks for the rules first, of a client that can show them', async () => {
      const owner = host();
      const room = wake(channel(owner));
      const ws = socket(owner, { caps: ['rules'] });
      assert.deepEqual(await save(room, ws), { refused: ['TERMS_REQUIRED'], answered: true });
      assert.equal(room.programme, null);

      assert.equal(moderation.acceptTerms(ws, moderation.TERMS_VERSION).ok, true);
      assert.deepEqual(await save(room, ws), { refused: [], answered: true });
      assert.equal(phase(room), 'upcoming');

      // A page from before the rules cannot ask for them.
      const early = host();
      const other = wake(channel(early));
      assert.deepEqual(await save(other, socket(early)), { refused: [], answered: true });
    });

    it('refuses a name with a word on the list, and keeps the plan there was', async () => {
      const owner = host();
      const room = wake(channel(owner));
      const ws = socket(owner);
      await save(room, ws);
      for (const title of ['Fuck Mondays', 'f.u.c.k', '  N1GGER quiz ']) {
        assert.deepEqual(await save(room, ws, { title }), { refused: ['PROGRAMME_NAME'], answered: true }, title);
      }
      assert.deepEqual([room.programme.title, stored(room.id).title], ['Quiz', 'Quiz']);
      for (const title of ['Scunthorpe', '']) {
        assert.deepEqual(await save(room, ws, { title }), { refused: [], answered: true }, title);
        assert.equal(stored(room.id).title, title);
      }
    });
  });

  describe('a ban', () => {
    it('ends the block that runs, for everybody in the channel', async () => {
      const owner = host();
      const room = wake(channel(owner));
      await save(room, socket(owner));
      const guest = socket(host());
      room.addClient(guest);
      mock.timers.tick(6 * MIN);
      room.tick();
      assert.equal(room.isProgrammePlaying(), true);
      const told = () => guest.heard.map((m) => m.payload?.programme?.phase).filter(Boolean).at(-1);
      for (let i = 0; i < 100 && told() !== 'running'; i++) await new Promise((resolve) => setTimeout(resolve, 10));
      assert.equal(told(), 'running');

      const result = moderation.banUser(owner, { reason: 'spam' });
      assert.deepEqual(result, { ok: true, removedEntries: 0, stoppedProgrammes: 1 });
      assert.equal(room.isProgrammePlaying(), false);
      assert.equal(stored(room.id).endedAt, Date.now());
      for (let i = 0; i < 100 && told() !== 'ended'; i++) await new Promise((resolve) => setTimeout(resolve, 10));
      assert.equal(told(), 'ended');
    });

    it('ends what is still to come and keeps the list for a host who may plan again', async () => {
      const owner = host();
      const room = wake(channel(owner));
      const ws = socket(owner);
      await save(room, ws);
      assert.equal(phase(room), 'upcoming');
      assert.equal(moderation.banUser(owner).stoppedProgrammes, 1);
      assert.equal(phase(room), 'ended');
      mock.timers.tick(6 * MIN);
      room.tick();
      assert.equal(room.isProgrammePlaying(), false, 'nothing starts');
      assert.equal(room.programme.items.length, 1);

      moderation.unbanUser(owner);
      assert.equal(phase(room), 'ended', 'and nothing comes back by itself');
      assert.deepEqual(await save(room, ws, { startsAt: Date.now() + 60 * MIN }), { refused: [], answered: true });
      assert.equal(phase(room), 'upcoming');
    });

    it('ends them in channels that sleep, and only in those of the banned host', async () => {
      const [owner, other] = [host(), host()];
      const ids = { coming: channel(owner, 'coming'), missed: channel(owner, 'missed'), over: channel(owner, 'over'), empty: channel(owner, 'empty'), theirs: channel(other, 'theirs') };
      const soon = { startsAt: Date.now() + 60 * MIN };
      for (const [name, host_, over] of [['coming', owner, soon], ['missed', owner, {}], ['theirs', other, soon]]) {
        const room = wake(ids[name]);
        await save(room, socket(host_), over);
        putToSleep(room);
      }
      // Its start passes with nobody there: how long it runs is not known.
      mock.timers.tick(6 * MIN);
      assert.equal(stored(ids.missed).lengths, null);
      // This one began ten minutes ago, with its lengths, and is over.
      db.saveRoomProgramme(programmes.programmeToRow(ids.over, { id: 'over-1', title: '', startsAt: Date.now() - 10 * MIN, items: plan().items, lengths: [240], endedAt: null, region: null }));

      assert.equal(moderation.banUser(owner).stoppedProgrammes, 2);
      assert.deepEqual([stored(ids.coming).endedAt, stored(ids.missed).endedAt], [Date.now(), Date.now()]);
      assert.equal(stored(ids.over).endedAt, null);
      assert.equal(db.getRoomProgramme(ids.empty), undefined);
      assert.equal(stored(ids.theirs).endedAt, null);
      assert.equal(phase(wake(ids.missed)), 'ended', 'nor for the next one who joins');
    });
  });

  it('knows where a stored block stands', () => {
    const at = (over) => programmes.storedPhase({ id: 'p1', title: '', startsAt: T0, items: plan().items, lengths: null, endedAt: null, region: null, ...over }, T0 + 3 * MIN);
    assert.equal(at({ startsAt: T0 + 10 * MIN }), 'upcoming');
    assert.equal(at({ lengths: [240] }), 'running');
    assert.equal(at({ lengths: [60] }), 'ended');
    assert.equal(at({}), 'running', 'nobody knows how long it runs');
    assert.equal(at({ endedAt: T0 + MIN }), 'ended');
    assert.equal(at({ startsAt: T0 + 10 * MIN, endedAt: T0 }), 'ended', 'a list without a block');
    assert.equal(at({ startsAt: T0 - 12.9 * DAY }), 'running');
    assert.equal(at({ startsAt: T0 - 13.1 * DAY }), 'ended', 'the cleanup has taken its lengths');
  });

  it('says when there is nothing to stop', async () => {
    const owner = host();
    const id = channel(owner);
    assert.equal(moderation.stopProgramme(id), false);
    const room = wake(id);
    assert.equal(moderation.stopProgramme(id), false);
    await save(room, socket(owner));
    assert.equal(moderation.stopProgramme(id), true);
    assert.equal(moderation.stopProgramme(id), false);
    putToSleep(room);
    assert.equal(moderation.stopProgramme(id), false);
  });
});
