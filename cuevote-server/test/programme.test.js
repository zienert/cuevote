// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
const { describe, it, before, after, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const os = require('os');

const programmes = require('../programme');

const MIN = 60 * 1000;
const T0 = Date.UTC(2026, 11, 5, 19, 0, 0); // Saturday 5 December 2026, 20:00 in Amsterdam

// A videos.list item as YouTube sends it.
function ytItem(id, { seconds = 240, embeddable = true, privacy = 'public', upload = 'processed', age = false, live = 'none', region = null, title } = {}) {
  return {
    id,
    snippet: {
      title: title || `Title ${id}`,
      channelTitle: `Channel ${id}`,
      liveBroadcastContent: live,
      categoryId: '10',
      thumbnails: { high: { url: `https://i.ytimg.com/vi/${id}/hqdefault.jpg` } },
    },
    status: { privacyStatus: privacy, uploadStatus: upload, embeddable },
    contentDetails: {
      duration: `PT${Math.floor(seconds / 60)}M${seconds % 60}S`,
      ...(age ? { contentRating: { ytRating: 'ytAgeRestricted' } } : {}),
      ...(region ? { regionRestriction: region } : {}),
    },
  };
}

const okCheck = (seconds, extra = {}) => ({ status: 'ok', duration: seconds, title: 't', artist: 'a', thumbnail: null, ...extra });

describe('programme.js', () => {
  describe('parseDuration', () => {
    it('reads YouTube durations, days included', () => {
      assert.equal(programmes.parseDuration('PT4M5S'), 245);
      assert.equal(programmes.parseDuration('PT1H'), 3600);
      assert.equal(programmes.parseDuration('P1DT2S'), 86402);
      assert.equal(programmes.parseDuration('P0D'), 0);
      assert.equal(programmes.parseDuration('nonsense'), 0);
      assert.equal(programmes.parseDuration(undefined), 0);
    });
  });

  describe('readCheck', () => {
    it('passes a public, embeddable video and keeps its title and length', () => {
      const check = programmes.readCheck(ytItem('aaaaaaaaaaa', { seconds: 236 }), 'nl');
      assert.equal(check.status, 'ok');
      assert.equal(check.duration, 236);
      assert.equal(check.title, 'Title aaaaaaaaaaa');
      assert.equal(check.artist, 'Channel aaaaaaaaaaa');
    });

    it('names why a video cannot play', () => {
      const id = 'bbbbbbbbbbb';
      assert.equal(programmes.readCheck(ytItem(id, { privacy: 'private' })).status, 'missing');
      assert.equal(programmes.readCheck(ytItem(id, { upload: 'rejected' })).status, 'missing');
      assert.equal(programmes.readCheck(ytItem(id, { embeddable: false })).status, 'not_embeddable');
      assert.equal(programmes.readCheck(ytItem(id, { age: true })).status, 'age_restricted');
      assert.equal(programmes.readCheck(ytItem(id, { live: 'live' })).status, 'live');
      assert.equal(programmes.readCheck(ytItem(id, { seconds: 0 })).status, 'live');
    });

    it('checks the region in both directions, and only with a region', () => {
      const blocked = ytItem('ccccccccccc', { region: { blocked: ['NL'] } });
      assert.equal(programmes.readCheck(blocked, 'nl').status, 'region_blocked');
      assert.equal(programmes.readCheck(blocked, 'de').status, 'ok');
      const allowed = ytItem('ccccccccccc', { region: { allowed: ['US'] } });
      assert.equal(programmes.readCheck(allowed, 'nl').status, 'region_blocked');
      assert.equal(programmes.readCheck(allowed, null).status, 'ok');
    });
  });

  describe('entryLength', () => {
    it('runs from start to end, or to the end of the video', () => {
      assert.equal(programmes.entryLength({ start: 0, end: null }, okCheck(240)), 240);
      assert.equal(programmes.entryLength({ start: 12, end: 221 }, okCheck(240)), 209);
      assert.equal(programmes.entryLength({ start: 30, end: null }, okCheck(240)), 210);
    });

    it('stops at the end of the video, and is 0 when nothing can play', () => {
      assert.equal(programmes.entryLength({ start: 0, end: 900 }, okCheck(240)), 240);
      assert.equal(programmes.entryLength({ start: 300, end: null }, okCheck(240)), 0);
      assert.equal(programmes.entryLength({ start: 0, end: null }, { status: 'not_embeddable', duration: 240 }), 0);
      assert.equal(programmes.entryLength({ start: 0, end: null }, undefined), 0);
    });
  });

  describe('schedule and programmeAt', () => {
    const programme = {
      id: 'p1',
      startsAt: T0,
      items: [
        { videoId: 'aaaaaaaaaaa', start: 0, end: null },
        { videoId: 'bbbbbbbbbbb', start: 0, end: null },
        { videoId: 'ccccccccccc', start: 60, end: 120 },
      ],
      lengths: null,
      endedAt: null,
    };
    const checks = new Map([
      ['aaaaaaaaaaa', okCheck(240)],
      ['bbbbbbbbbbb', { status: 'not_embeddable', duration: 200 }],
      ['ccccccccccc', okCheck(300)],
    ]);

    it('lays the entries end to end and leaves out what cannot play', () => {
      const plan = programmes.schedule(programme, checks);
      assert.deepEqual(plan.lengths, [240, 0, 60]);
      assert.deepEqual(plan.entries.map(e => e.startsAt), [T0, T0 + 4 * MIN, T0 + 4 * MIN]);
      assert.equal(plan.endsAt, T0 + 5 * MIN);
    });

    it('says where the block stands at any moment', () => {
      assert.equal(programmes.programmeAt(programme, checks, T0 - 1).phase, 'upcoming');
      const first = programmes.programmeAt(programme, checks, T0 + 66 * 1000);
      assert.equal(first.phase, 'running');
      assert.equal(first.index, 0);
      assert.equal(first.offset, 66);
      const third = programmes.programmeAt(programme, checks, T0 + 4 * MIN + 10 * 1000);
      assert.equal(third.index, 2);
      assert.equal(third.offset, 10);
      assert.equal(programmes.programmeAt(programme, checks, T0 + 5 * MIN).phase, 'ended');
    });

    it('keeps the lengths fixed at the start, whatever YouTube says later', () => {
      const fixed = { ...programme, lengths: [240, 0, 60] };
      const later = new Map([['aaaaaaaaaaa', { status: 'missing', duration: 0 }]]);
      const at = programmes.programmeAt(fixed, later, T0 + 4 * MIN + 30 * 1000);
      assert.equal(at.phase, 'running');
      assert.equal(at.index, 2);
    });

    it('ends a stopped block at once', () => {
      const stopped = { ...programme, endedAt: T0 + MIN };
      assert.equal(programmes.programmeAt(stopped, checks, T0 + 2 * MIN).phase, 'ended');
      assert.equal(programmes.schedule(stopped, checks).endsAt, T0 + MIN);
    });

    it('opens the queue to guests ten minutes before a block ends, on a full minute', () => {
      // 20 minutes 30 seconds: ten minutes before the end is 10:30 into the
      // block, and the queue opens at 10:00.
      const long = { ...programme, lengths: [1230, 0, 0] };
      const opensAt = (at) => programmes.queueOpensAt(programmes.programmeAt(long, checks, at), long.startsAt);
      assert.equal(opensAt(T0 + MIN), T0 + 10 * MIN);
      assert.equal(opensAt(T0 - 1), null, 'not before the block');
      assert.equal(opensAt(T0 + 21 * MIN), null, 'not after it');
      // A block of ten minutes or less never closes the queue.
      const short = { ...programme, lengths: [600, 0, 0] };
      assert.equal(programmes.queueOpensAt(programmes.programmeAt(short, checks, T0 + MIN), short.startsAt), null);
    });
  });

  describe('entryTrack', () => {
    it('counts the clock from the video\'s zero, so the position is the second of the video', () => {
      const programme = { id: 'p1', startsAt: T0, items: [{ videoId: 'ccccccccccc', start: 60, end: 120 }], lengths: [60] };
      const entry = programmes.schedule(programme, new Map()).entries[0];
      const track = programmes.entryTrack(programme, entry, okCheck(300, { title: 'Torn' }));
      assert.equal(track.id, 'p:p1:0:ccccccccccc');
      assert.equal(track.programmeId, 'p1');
      assert.equal(track.start, 60);
      assert.equal(track.end, 120);
      assert.equal(track.duration, 120);
      assert.equal(track.startedAt, T0 - 60 * 1000);
      assert.equal(track.title, 'Torn');
    });
  });

  describe('planProblem', () => {
    const now = T0 - 30 * MIN;
    it('accepts a plan for later today, and "now"', () => {
      assert.equal(programmes.planProblem({ startsAt: T0, items: [] }, now), null);
      assert.equal(programmes.planProblem({ startsAt: now - 10 * 1000, items: [] }, now), null);
    });
    it('refuses a start in the past, one too far ahead, and a cut that ends before it starts', () => {
      assert.equal(programmes.planProblem({ startsAt: now - 5 * MIN, items: [] }, now), 'PROGRAMME_IN_PAST');
      assert.equal(programmes.planProblem({ startsAt: now + 61 * 24 * 60 * MIN, items: [] }, now), 'PROGRAMME_TOO_FAR');
      assert.equal(programmes.planProblem({ startsAt: T0, items: [{ videoId: 'x', start: 90, end: 30 }] }, now), 'PROGRAMME_BAD_CUT');
    });
  });

  describe('rows', () => {
    it('round-trips a programme through its database row', () => {
      const programme = {
        id: 'p1', title: '90er-Block', startsAt: T0,
        items: [{ videoId: 'aaaaaaaaaaa', start: 0, end: null }, { videoId: 'bbbbbbbbbbb', start: 12, end: 221 }],
        lengths: [240, 209], endedAt: null, region: 'nl',
      };
      const row = programmes.programmeToRow('room-1', programme);
      assert.equal(row.room_id, 'room-1');
      assert.deepEqual(programmes.programmeFromRow(row), programme);
    });

    it('drops lengths that do not fit the list, and rows that make no sense', () => {
      const row = programmes.programmeToRow('room-1', {
        id: 'p1', title: '', startsAt: T0, items: [{ videoId: 'aaaaaaaaaaa', start: 0, end: null }],
        lengths: [1, 2], endedAt: null, region: null,
      });
      assert.equal(programmes.programmeFromRow(row).lengths, null);
      assert.equal(programmes.programmeFromRow({ ...row, items_json: 'not json' }), null);
      assert.equal(programmes.programmeFromRow(undefined), null);
    });
  });
});

describe('Room with a programme', () => {
  let Room;
  let db;
  let workDir;
  let originalCwd;
  let originalFetch;
  let apiCalls;
  // What the fake videos.list knows: id -> options for ytItem, or absent.
  let youtube;

  function mockWs(user = null, country = 'nl') {
    const messages = [];
    return {
      id: 'mock-' + Math.random().toString(36).slice(2),
      readyState: 1,
      user,
      country,
      send(data) { messages.push(JSON.parse(data)); },
      close() { this.readyState = 3; },
      _messages: messages,
    };
  }

  const owner = () => mockWs({ id: 'owner-1', name: 'Owner' });
  const guest = () => mockWs({ id: 'guest-1', name: 'Guest' });
  let roomCount = 0;

  function makeRoom({ isPublic = 0, provider = 'youtube', apiKey = 'test-key' } = {}) {
    roomCount += 1;
    const id = `programme-room-${roomCount}`;
    db.createRoom({ id, name: 'WG Kanalstraße', description: '', owner_id: 'owner-1', color: 'x', is_public: isPublic, password: null, provider });
    return new Room(id, 'WG Kanalstraße', apiKey, { owner_id: 'owner-1', is_public: isPublic, provider });
  }

  function makeRoomWithId(id) {
    db.createRoom({ id, name: 'WG Kanalstraße', description: '', owner_id: 'owner-1', color: 'x', is_public: 0, password: null, provider: 'youtube' });
    return new Room(id, 'WG Kanalstraße', 'test-key', { owner_id: 'owner-1', is_public: 0, provider: 'youtube' });
  }

  // Lets the async check (a stubbed fetch) finish.
  const settle = () => new Promise(resolve => setImmediate(resolve));

  async function save(room, ws, plan) {
    await room.handleMessage(ws, { type: 'PROGRAMME_SAVE', payload: plan });
    for (let i = 0; i < 5; i++) await settle();
  }

  // YouTube stops answering: each check from now on runs into its time limit,
  // which timeOut() lets happen. With back() it answers new checks again.
  function hangYouTube() {
    const answer = globalThis.fetch;
    const timeouts = [];
    globalThis.fetch = (url) => { apiCalls.push(String(url)); return new Promise((resolve, reject) => timeouts.push(reject)); };
    return {
      async timeOut() {
        while (timeouts.length) timeouts.shift()(new Error('The operation was aborted due to timeout'));
        for (let i = 0; i < 10; i++) await settle();
      },
      back() { globalThis.fetch = answer; },
    };
  }

  function pass(room, seconds) {
    for (let i = 0; i < seconds; i++) {
      mock.timers.tick(1000);
      room.tick();
    }
  }

  // The phases of the block a client was shown, each change once.
  const shownPhases = (ws) => ws._messages
    .filter(m => (m.type === 'state' || m.type === 'state_delta') && m.payload.programme)
    .map(m => m.payload.programme.phase)
    .filter((phase, i, all) => i === 0 || all[i - 1] !== phase);

  function queueTrack(room, id = 'queued-1', videoId = 'qqqqqqqqqqq') {
    const track = { id, videoId, title: 'Queued', artist: 'Someone', duration: 200, score: 0, voters: {}, startedAt: Date.now() };
    room.state.queue = [track];
    room.state.currentTrack = track;
    room.state.isPlaying = true;
    return track;
  }

  before(() => {
    process.env.NODE_ENV = 'test';
    originalCwd = process.cwd();
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cuevote-programme-'));
    process.chdir(workDir);
    for (const mod of ['../db', '../Room', '../logger', '../migrator']) delete require.cache[require.resolve(mod)];
    db = require('../db');
    Room = require('../Room');
    db.upsertUser({ id: 'owner-1', email: 'owner@example.com', name: 'Owner', picture: '' });
    db.upsertUser({ id: 'guest-1', email: 'guest@example.com', name: 'Guest', picture: '' });
    originalFetch = globalThis.fetch;
  });

  after(() => {
    globalThis.fetch = originalFetch;
    try { require('../db-async').shutdown(); } catch { /* never started */ }
    process.chdir(originalCwd);
    try { fs.rmSync(workDir, { recursive: true, force: true }); } catch { /* left for the OS */ }
  });

  beforeEach(() => {
    mock.timers.enable({ apis: ['Date'], now: T0 - 30 * MIN });
    apiCalls = [];
    youtube = {
      aaaaaaaaaaa: { seconds: 240, title: '...Baby One More Time' },
      bbbbbbbbbbb: { seconds: 245, title: 'Torn' },
      ccccccccccc: { seconds: 300, title: 'Macarena' },
      nnnnnnnnnnn: { seconds: 200, embeddable: false },
      rrrrrrrrrrr: { seconds: 200, region: { blocked: ['NL'] } },
    };
    globalThis.fetch = async (url) => {
      apiCalls.push(String(url));
      const ids = new URL(url).searchParams.get('id').split(',');
      return {
        ok: true,
        json: async () => ({ items: ids.filter(id => youtube[id]).map(id => ytItem(id, youtube[id])) }),
      };
    };
  });

  afterEach(() => {
    mock.timers.reset();
  });

  const plan = (items, extra = {}) => ({ title: '90er-Block', startsAt: T0, items, ...extra });
  const item = (videoId, start = 0, end = null) => ({ videoId, start, end });

  it('saves a programme in a private YouTube room and shows what the check found', async () => {
    const room = makeRoom();
    await save(room, owner(), plan([item('aaaaaaaaaaa'), item('nnnnnnnnnnn'), item('rrrrrrrrrrr'), item('zzzzzzzzzzz')]));

    const shown = room.state.programme;
    assert.equal(shown.title, '90er-Block');
    assert.equal(shown.phase, 'upcoming');
    assert.equal(shown.checking, false);
    assert.deepEqual(shown.items.map(i => i.status), ['ok', 'not_embeddable', 'region_blocked', 'missing']);
    assert.equal(shown.items[0].title, '...Baby One More Time');
    assert.equal(shown.endsAt, T0 + 4 * MIN);
    assert.equal(apiCalls.length, 1, 'one videos.list call for all four');
    assert.match(apiCalls[0], /part=snippet,status,contentDetails/);

    const row = db.getRoomProgramme(room.id);
    assert.equal(row.title, '90er-Block');
    assert.equal(row.lengths_json, null, 'no YouTube lengths on disk before the start');
    assert.ok(!/Baby One More Time/.test(JSON.stringify(row)), 'no titles on disk');
    room.destroy();
  });

  it('refuses a programme in a public room, an Apple room and from a guest', async () => {
    const publicRoom = makeRoom({ isPublic: 1 });
    const ws = owner();
    await save(publicRoom, ws, plan([item('aaaaaaaaaaa')]));
    assert.equal(publicRoom.state.programme, null);
    assert.equal(publicRoom.state.programmeAvailable, false);
    assert.equal(ws._messages.find(m => m.type === 'error').code, 'PROGRAMME_UNAVAILABLE');
    publicRoom.destroy();

    const appleRoom = makeRoom({ provider: 'apple' });
    await save(appleRoom, owner(), plan([item('aaaaaaaaaaa')]));
    assert.equal(appleRoom.state.programme, null);
    appleRoom.destroy();

    const room = makeRoom();
    assert.equal(room.state.programmeAvailable, true);
    await save(room, guest(), plan([item('aaaaaaaaaaa')]));
    assert.equal(room.state.programme, null);
    room.destroy();
  });

  it('refuses a start in the past', async () => {
    const room = makeRoom();
    const ws = owner();
    await save(room, ws, plan([item('aaaaaaaaaaa')], { startsAt: T0 - 60 * MIN }));
    assert.equal(room.state.programme, null);
    assert.equal(ws._messages.find(m => m.type === 'error').code, 'PROGRAMME_IN_PAST');
    room.destroy();
  });

  it('acknowledges a save it refuses, an invalid one too, so the editor does not send it again', async () => {
    const room = makeRoom();
    const ws = owner();
    try {
      await room.handleMessage(ws, { type: 'PROGRAMME_SAVE', msgId: '7', payload: { title: 'Kaputt', startsAt: 'bald', items: [] } });
      await room.handleMessage(ws, { type: 'PROGRAMME_SAVE', msgId: '8', payload: plan([item('aaaaaaaaaaa')], { startsAt: T0 - 60 * MIN }) });
      assert.deepEqual(ws._messages.filter(m => m.type === 'error').map(m => m.code), ['PROGRAMME_INVALID', 'PROGRAMME_IN_PAST']);
      assert.deepEqual(ws._messages.filter(m => m.type === 'ACK').map(m => m.msgId), ['7', '8']);
    } finally {
      room.destroy();
    }
  });

  it('takes over at the start, plays the entries in turn and gives the room back to the queue', async () => {
    const room = makeRoom();
    const queued = queueTrack(room);
    await save(room, owner(), plan([item('aaaaaaaaaaa'), item('ccccccccccc', 60, 120)]));

    room.tick();
    assert.equal(room.state.currentTrack.id, queued.id, 'the queue plays until the start');

    mock.timers.tick(30 * MIN + 5 * 1000);
    room.tick();
    const first = room.state.currentTrack;
    assert.equal(first.programmeId, room.programme.id);
    assert.equal(first.videoId, 'aaaaaaaaaaa');
    assert.equal(first.title, '...Baby One More Time');
    assert.equal(room.currentPosition(), 5);
    assert.equal(room.state.isPlaying, true);
    assert.equal(room.state.queue[0].id, queued.id, 'the interrupted track waits at the head');
    assert.equal(room.state.programme.phase, 'running');
    assert.equal(room.state.programme.current, 0);
    assert.deepEqual(JSON.parse(db.getRoomProgramme(room.id).lengths_json), [240, 60], 'lengths fixed at the start');

    mock.timers.tick(4 * MIN);
    room.tick();
    const second = room.state.currentTrack;
    assert.equal(second.videoId, 'ccccccccccc');
    assert.equal(second.start, 60);
    assert.equal(second.end, 120);
    assert.equal(room.currentPosition(), 65, 'the room\'s position is the second of the video');
    assert.equal(room.state.programme.current, 1);

    mock.timers.tick(MIN);
    room.tick();
    assert.equal(room.state.currentTrack.id, queued.id, 'the queue plays again after the block');
    assert.equal(room.currentPosition(), 0);
    assert.equal(room.state.programme.phase, 'ended');
    room.destroy();
  });

  it('starts a block a late viewer joins at the right spot', async () => {
    const room = makeRoom();
    await save(room, owner(), plan([item('aaaaaaaaaaa'), item('bbbbbbbbbbb')]));
    mock.timers.tick(30 * MIN + 4 * MIN + 66 * 1000);
    room.tick();
    assert.equal(room.state.currentTrack.videoId, 'bbbbbbbbbbb');
    assert.equal(room.currentPosition(), 66);
    room.destroy();
  });

  it('lands on the same spot after a restart during the block', async () => {
    const room = makeRoom();
    await save(room, owner(), plan([item('aaaaaaaaaaa'), item('bbbbbbbbbbb')]));
    mock.timers.tick(30 * MIN + 10 * 1000);
    room.tick();
    room.destroy();

    // YouTube now says the first video is gone: the running block must not move.
    delete youtube.aaaaaaaaaaa;
    mock.timers.tick(4 * MIN);
    const again = new Room(room.id, room.name, 'test-key', { owner_id: 'owner-1', is_public: 0, provider: 'youtube' });
    for (let i = 0; i < 5; i++) await settle();
    again.tick();
    assert.equal(again.state.currentTrack.videoId, 'bbbbbbbbbbb');
    assert.equal(again.currentPosition(), 10);
    again.destroy();
  });

  it('skips an entry the host skips, and moves the rest up', async () => {
    const room = makeRoom();
    await save(room, owner(), plan([item('aaaaaaaaaaa'), item('bbbbbbbbbbb')]));
    mock.timers.tick(30 * MIN + 20 * 1000);
    room.tick();
    await room.handleMessage(owner(), { type: 'NEXT_TRACK' });
    assert.equal(room.state.currentTrack.videoId, 'bbbbbbbbbbb');
    assert.equal(room.currentPosition(), 0);
    assert.equal(room.state.programme.endsAt, T0 + 20 * 1000 + 245 * 1000);
    room.destroy();
  });

  it('keeps the block on its clock: no seeking, no foreign duration, no takeover by a suggestion', async () => {
    const room = makeRoom();
    await save(room, owner(), plan([item('aaaaaaaaaaa'), item('bbbbbbbbbbb')]));
    mock.timers.tick(30 * MIN + 20 * 1000);
    room.tick();
    const entry = room.state.currentTrack;

    mock.timers.tick(3000); // past SEEK_AFTER_CHANGE_MS
    await room.handleMessage(owner(), { type: 'SEEK_TO', payload: 200 });
    await room.handleMessage(owner(), { type: 'UPDATE_DURATION', payload: 999 });
    assert.equal(room.currentPosition(), 23);
    assert.equal(room.state.currentTrack.duration, 240);

    room.queueSuggestion(guest(), { id: 'new-1', videoId: 'ccccccccccc', title: 'Macarena', duration: 300, score: 0, voters: {} }, {});
    assert.equal(room.state.currentTrack.id, entry.id);
    assert.equal(room.state.queue[0].id, 'new-1', 'the suggestion waits at the head');
    room.destroy();
  });

  it('lets guests add to the queue only in the last ten minutes of a block, the owner always', async () => {
    youtube.ddddddddddd = { seconds: 900, title: 'Long Mix' };
    youtube.eeeeeeeeeee = { seconds: 200, title: 'Suggested' };
    const room = makeRoom();
    await save(room, owner(), plan([item('ddddddddddd'), item('ccccccccccc')]));
    mock.timers.tick(30 * MIN + 5 * 1000);
    room.tick();
    // 15 and 5 minutes: guests may add again 10 minutes in.
    assert.equal(room.state.programme.queueOpensAt, T0 + 10 * MIN);

    const suggest = async (ws, videoId) => {
      await room.handleMessage(ws, { type: 'SUGGEST_SONG', payload: { query: `https://youtu.be/${videoId}` } });
      for (let i = 0; i < 5; i++) await settle();
      return ws._messages.find(m => m.type === 'error' && m.code === 'QUEUE_OPENS_LATER') || null;
    };

    const refused = await suggest(guest(), 'eeeeeeeeeee');
    assert.equal(refused?.opensAt, T0 + 10 * MIN);
    assert.equal(room.state.queue.length, 0);

    assert.equal(await suggest(owner(), 'eeeeeeeeeee'), null, 'the owner is never held back');
    assert.equal(room.state.queue.length, 1);

    mock.timers.tick(10 * MIN);
    room.tick();
    assert.equal(await suggest(guest(), 'aaaaaaaaaaa'), null, 'open in the last ten minutes');
    assert.equal(room.state.queue.length, 2);
    room.destroy();
  });

  it('holds still while the owner pauses, and joins the plan again on play', async () => {
    const room = makeRoom();
    await save(room, owner(), plan([item('aaaaaaaaaaa'), item('bbbbbbbbbbb')]));
    mock.timers.tick(30 * MIN + 10 * 1000);
    room.tick();
    await room.handleMessage(owner(), { type: 'PLAY_PAUSE', payload: false });
    mock.timers.tick(5 * MIN);
    room.tick();
    assert.equal(room.state.isPlaying, false);
    assert.equal(room.state.currentTrack.videoId, 'aaaaaaaaaaa', 'nothing moves while paused');

    // At once, without a tick: the players would go on from before the pause.
    await room.handleMessage(owner(), { type: 'PLAY_PAUSE', payload: true });
    assert.equal(room.state.currentTrack.videoId, 'bbbbbbbbbbb');
    assert.equal(room.currentPosition(), 70);

    // Within one entry: its position goes out with the play.
    await room.handleMessage(owner(), { type: 'PLAY_PAUSE', payload: false });
    const visitor = guest();
    room.addClient(visitor);
    mock.timers.tick(40 * 1000);
    await room.handleMessage(owner(), { type: 'PLAY_PAUSE', payload: true });
    assert.equal(room.state.currentTrack.videoId, 'bbbbbbbbbbb');
    assert.equal(visitor._messages.filter(m => m.type === 'state_delta').at(-1).payload.progress, 110);
    room.destroy();
  });

  it('tells the room at once when the owner skips an entry while paused', async () => {
    youtube.sssssssssss = { seconds: 1200, title: 'Live at Wembley' };
    const room = makeRoom();
    const visitor = guest();
    room.addClient(visitor);
    await save(room, owner(), plan([item('aaaaaaaaaaa'), item('sssssssssss')]));
    mock.timers.tick(30 * MIN + 10 * 1000);
    room.tick();
    await room.handleMessage(owner(), { type: 'PLAY_PAUSE', payload: false });
    assert.equal(room.state.programme.queueOpensAt, T0 + 14 * MIN);
    await room.handleMessage(owner(), { type: 'NEXT_TRACK' });

    assert.equal(room.state.programme.endsAt, T0 + 10 * 1000 + 1200 * 1000, 'the rest moves up');
    assert.equal(room.state.programme.queueOpensAt, T0 + 10 * MIN, 'the queue opens earlier, on a full minute');
    const sent = visitor._messages.filter(m => (m.type === 'state' || m.type === 'state_delta') && m.payload.programme);
    assert.equal(sent[sent.length - 1].payload.programme.queueOpensAt, room.state.programme.queueOpensAt, 'guests are told');
    assert.equal(room.state.currentTrack.videoId, 'aaaaaaaaaaa', 'the paused room holds still');
    room.destroy();
  });

  it('stops a running block for good, and deletes a programme', async () => {
    const room = makeRoom();
    const queued = queueTrack(room);
    await save(room, owner(), plan([item('aaaaaaaaaaa')]));
    mock.timers.tick(30 * MIN + 10 * 1000);
    room.tick();
    assert.ok(room.isProgrammePlaying());

    await room.handleMessage(owner(), { type: 'PROGRAMME_STOP', payload: { id: room.programme.id } });
    assert.equal(room.state.currentTrack.id, queued.id);
    assert.equal(room.state.programme.phase, 'ended');
    room.tick();
    assert.equal(room.state.currentTrack.id, queued.id, 'a stopped block does not come back');

    await room.handleMessage(owner(), { type: 'PROGRAMME_DELETE', payload: { id: room.programme.id } });
    assert.equal(room.state.programme, null);
    assert.equal(db.getRoomProgramme(room.id), undefined);
    room.destroy();
  });

  it('stops or deletes only the block a tab meant, also when the tab saved just before', async () => {
    const room = makeRoom();
    const phone = owner();
    const laptop = owner();
    try {
      await save(room, phone, plan([item('aaaaaaaaaaa')]));
      const old = room.programme.id;
      await save(room, laptop, plan([item('bbbbbbbbbbb')], { title: 'Neuer Block' }));
      await room.handleMessage(phone, { type: 'PROGRAMME_STOP', msgId: '1', payload: { id: old } });
      await room.handleMessage(phone, { type: 'PROGRAMME_DELETE', msgId: '2', payload: { id: old } });
      assert.equal(room.state.programme.title, 'Neuer Block', 'a late stop or delete leaves the newer block');
      assert.equal(room.state.programme.phase, 'upcoming');
      await room.handleMessage(phone, { type: 'PROGRAMME_DELETE', msgId: '3' });
      assert.ok(room.state.programme, 'a delete that names no block does nothing');
      assert.deepEqual(phone._messages.filter(m => m.type === 'ACK').map(m => m.msgId), ['1', '2', '3']);
      assert.equal(phone._messages.filter(m => m.type === 'error').pop().code, 'PROGRAMME_INVALID');

      // The laptop's save went in, its answer did not come back: the delete
      // names the save with the block the laptop shows.
      const shown = room.programme.id;
      await save(room, laptop, plan([item('bbbbbbbbbbb')], { title: 'Gleich gelöscht', id: 'laptop-save-0001' }));
      assert.equal(room.programme.id, 'laptop-save-0001', 'a block keeps the id its save carried');
      await room.handleMessage(laptop, { type: 'PROGRAMME_DELETE', payload: { id: shown, saves: ['laptop-save-0001'] } });
      assert.equal(room.state.programme, null, 'its own save just before does not stop the delete');
    } finally {
      room.destroy();
    }
  });

  it('changes nothing when a save it took comes again, also after a stop or a delete', async () => {
    const room = makeRoom();
    const phone = owner();
    const laptop = owner();
    try {
      const sent = plan([item('aaaaaaaaaaa')], { id: 'phone-save-again', startsAt: Date.now() + 5 * 1000 });
      await save(room, phone, sent);
      mock.timers.tick(10 * 1000);
      room.tick();
      assert.equal(room.state.programme.phase, 'running');
      // The answer to the phone's save was slow: the phone sends it again.
      await save(room, phone, sent);
      assert.ok(!phone._messages.some(m => m.type === 'error'), 'not refused as a change of the running block');
      // The laptop stops the block, then deletes it; the save comes again each time.
      await room.handleMessage(laptop, { type: 'PROGRAMME_STOP', payload: { id: 'phone-save-again' } });
      await save(room, phone, sent);
      assert.equal(room.state.programme.phase, 'ended', 'the stopped block stays stopped');
      await room.handleMessage(laptop, { type: 'PROGRAMME_DELETE', payload: { id: 'phone-save-again' } });
      await save(room, phone, sent);
      assert.equal(room.state.programme, null, 'the deleted block stays deleted');
      // A save with an id of its own goes in.
      await save(room, phone, plan([item('aaaaaaaaaaa')], { id: 'phone-save-newer', startsAt: Date.now() + MIN }));
      assert.equal(room.programme.id, 'phone-save-newer');
    } finally {
      room.destroy();
    }
  });

  it('knows a save that comes again after another device of the owner saved more than a hundred times', async () => {
    const room = makeRoom();
    try {
      const sent = plan([item('aaaaaaaaaaa')], { id: 'phone-save-many' });
      await save(room, owner(), sent);
      // The laptop's editor saves a moment after every change.
      const laptop = owner();
      for (let i = 0; i < 150; i++) {
        await room.handleMessage(laptop, { type: 'PROGRAMME_SAVE', payload: plan([item('bbbbbbbbbbb')], { id: `laptop-save-${i}`, title: `Laptop ${i}` }) });
      }
      for (let i = 0; i < 5; i++) await settle();
      // The phone's answer got lost: it sends its save again.
      await save(room, owner(), sent);
      assert.equal(room.programme.id, 'laptop-save-149', 'the laptop\'s last plan stays');
    } finally {
      room.destroy();
    }
  });

  it('changes nothing when a save it took comes again after the room was unloaded, also after a delete or a later save', async () => {
    const room = makeRoom();
    const sent = plan([item('aaaaaaaaaaa')], { id: 'phone-save-unload' });
    await save(room, owner(), sent);
    // The phone's connection dies before the answer comes. The room empties,
    // is unloaded, and the laptop wakes it (index.js).
    room.destroy();
    const woken = new Room(room.id, room.name, 'test-key', { owner_id: 'owner-1', is_public: 0, provider: 'youtube' });
    try {
      for (let i = 0; i < 5; i++) await settle();
      await woken.handleMessage(owner(), { type: 'PROGRAMME_DELETE', payload: { id: 'phone-save-unload' } });
      assert.equal(woken.state.programme, null);
      // The phone comes back and sends its save again.
      await save(woken, owner(), sent);
      assert.equal(woken.state.programme, null, 'the deleted block stays deleted');
      await save(woken, owner(), plan([item('bbbbbbbbbbb')], { id: 'laptop-save-unload' }));
      await save(woken, owner(), sent);
      assert.equal(woken.programme.id, 'laptop-save-unload', 'the laptop\'s plan stays');
    } finally {
      woken.destroy();
    }
  });

  it('forgets the saves a room took once the room is gone', async () => {
    const room = makeRoom();
    const sent = plan([item('aaaaaaaaaaa')], { id: 'phone-save-gone' });
    await save(room, owner(), sent);
    room.destroy();
    // index.js asks every few minutes; the room is still there.
    Room.forgetDeletedRooms(id => !!db.getRoom(id));
    const woken = new Room(room.id, room.name, 'test-key', { owner_id: 'owner-1', is_public: 0, provider: 'youtube' });
    try {
      for (let i = 0; i < 5; i++) await settle();
      await woken.handleMessage(owner(), { type: 'PROGRAMME_DELETE', payload: { id: 'phone-save-gone' } });
      await save(woken, owner(), sent);
      assert.equal(woken.state.programme, null, 'the room still knows the save');
    } finally {
      woken.destroy();
    }
    // The admin deletes the room. Its id never comes back; a room under it
    // here only shows that the saves are forgotten.
    db.deleteRoom(room.id);
    Room.forgetDeletedRooms(id => !!db.getRoom(id));
    const again = makeRoomWithId(room.id);
    try {
      for (let i = 0; i < 5; i++) await settle();
      await save(again, owner(), sent);
      assert.equal(again.programme && again.programme.id, 'phone-save-gone', 'the save is forgotten');
    } finally {
      again.destroy();
    }
  });

  it('asks YouTube no more and keeps nothing when the room is destroyed during the check', async () => {
    // 51 videos: the check asks YouTube twice.
    const ids = Array.from({ length: 51 }, (_, i) => `gone${String(i).padStart(7, '0')}`);
    for (const id of ids) youtube[id] = { seconds: 60, title: `Clip ${id}` };
    const room = makeRoom();
    const answer = globalThis.fetch;
    let release;
    const held = new Promise(resolve => { release = resolve; });
    globalThis.fetch = async (url) => { await held; return answer(url); };
    try {
      await room.handleMessage(owner(), { type: 'PROGRAMME_SAVE', payload: plan(ids.map(id => item(id))) });
      await settle();
      // The room is unloaded or deleted while YouTube answers.
      room.destroy();
      release();
      for (let i = 0; i < 10; i++) await settle();
      assert.equal(apiCalls.length, 1, 'no second question');
      assert.equal(db.getVideo(ids[0]), undefined, 'no answer kept');
    } finally {
      globalThis.fetch = answer;
    }
  });

  // The database refuses writes, as when another writer holds it past the
  // 5 s it waits (db.js), the disk is full or the file is read-only.
  function refuseWrites(name) {
    const write = db[name];
    const allow = () => { db[name] = write; };
    allow.tries = 0;
    db[name] = () => { allow.tries += 1; throw new Error('SQLITE_BUSY: database is locked'); };
    return allow;
  }
  const acks = (ws) => ws._messages.filter(m => m.type === 'ACK').map(m => m.msgId);

  it('takes a stop and a save at once when the database does not take them, and answers them once it holds them', async () => {
    const room = makeRoom();
    const phone = owner();
    let allow = null;
    try {
      await save(room, phone, plan([item('aaaaaaaaaaa')]));
      const planned = room.programme.id;
      allow = refuseWrites('saveRoomProgramme');
      const later = plan([item('bbbbbbbbbbb')], { id: 'phone-save-db-001', title: 'Später', startsAt: T0 + 60 * MIN });
      const both = async () => {
        await room.handleMessage(phone, { type: 'PROGRAMME_STOP', msgId: 's1', payload: { id: planned } });
        await room.handleMessage(phone, { type: 'PROGRAMME_SAVE', msgId: 's2', payload: later });
        for (let i = 0; i < 5; i++) await settle();
      };
      await both();
      assert.deepEqual(acks(phone).filter(id => id.startsWith('s')), [], 'no answer while the database refuses');
      assert.equal(room.programme.id, 'phone-save-db-001', 'the room runs the later block at once');
      assert.equal(db.getRoomProgramme(room.id).id, planned, 'the database still holds the first block');
      // The tab sends both again: still no answer, and nothing changes.
      await both();
      assert.deepEqual(acks(phone).filter(id => id.startsWith('s')), []);
      assert.equal(room.programme.id, 'phone-save-db-001');
      assert.equal(allow.tries, 1, 'one try while the database refuses, not one per change');
      allow();
      allow = null;
      mock.timers.tick(30 * 1000);
      room.tick();
      assert.equal(db.getRoomProgramme(room.id).id, 'phone-save-db-001', 'written again');
      await both();
      assert.deepEqual(acks(phone).filter(id => id.startsWith('s')), ['s1', 's2']);
      assert.equal(room.programme.id, 'phone-save-db-001');
      assert.equal(room.programme.endedAt, null, 'the stop meant the first block');
    } finally {
      if (allow) allow();
      room.destroy();
    }
  });

  it('deletes at once when the database does not take it, and answers once the row is gone', async () => {
    const room = makeRoom();
    const phone = owner();
    let allow = null;
    try {
      await save(room, phone, plan([item('aaaaaaaaaaa')]));
      const planned = room.programme.id;
      allow = refuseWrites('deleteRoomProgramme');
      await room.handleMessage(phone, { type: 'PROGRAMME_DELETE', msgId: 'd1', payload: { id: planned } });
      assert.deepEqual(acks(phone).filter(id => id.startsWith('d')), []);
      assert.equal(room.programme, null, 'the room has no block at once');
      assert.ok(db.getRoomProgramme(room.id), 'the row stays for now');
      allow();
      allow = null;
      mock.timers.tick(30 * 1000);
      room.tick();
      assert.equal(db.getRoomProgramme(room.id), undefined, 'deleted again');
      await room.handleMessage(phone, { type: 'PROGRAMME_DELETE', msgId: 'd1', payload: { id: planned } });
      assert.deepEqual(acks(phone).filter(id => id.startsWith('d')), ['d1']);
    } finally {
      if (allow) allow();
      room.destroy();
    }
  });

  it('plays the later plan, not the old block, when the database did not take the save before the start', async () => {
    const room = makeRoom();
    const phone = owner();
    let allow = null;
    try {
      await save(room, phone, plan([item('aaaaaaaaaaa')]));
      const first = room.programme.id;
      mock.timers.tick(30 * MIN - 30 * 1000);
      room.tick();
      for (let i = 0; i < 5; i++) await settle();
      // Thirty seconds before the start the host moves the block to a later
      // hour; the database does not take it.
      allow = refuseWrites('saveRoomProgramme');
      const later = plan([item('bbbbbbbbbbb')], { id: 'phone-save-db-002', title: 'Später', startsAt: T0 + 60 * MIN });
      await room.handleMessage(phone, { type: 'PROGRAMME_SAVE', msgId: 'm1', payload: later });
      for (let i = 0; i < 5; i++) await settle();
      mock.timers.tick(40 * 1000);
      room.tick();
      assert.equal(room.programme.id, 'phone-save-db-002');
      assert.ok(!room.isProgrammePlaying(), 'the old block does not start');
      assert.equal(db.getRoomProgramme(room.id).id, first);
      allow();
      allow = null;
      mock.timers.tick(30 * 1000);
      room.tick();
      assert.equal(db.getRoomProgramme(room.id).id, 'phone-save-db-002');
      await room.handleMessage(phone, { type: 'PROGRAMME_SAVE', msgId: 'm1', payload: later });
      assert.deepEqual(acks(phone).filter(id => id === 'm1'), ['m1']);
      assert.equal(room.programme.id, 'phone-save-db-002', 'the later plan stays');
    } finally {
      if (allow) allow();
      room.destroy();
    }
  });

  it('takes a save again in the room woken after an unload when the database never held it', async () => {
    const room = makeRoom();
    const phone = owner();
    let allow = null;
    let woken = null;
    try {
      await save(room, phone, plan([item('aaaaaaaaaaa')]));
      const first = room.programme.id;
      allow = refuseWrites('saveRoomProgramme');
      const later = plan([item('bbbbbbbbbbb')], { id: 'phone-save-db-003', title: 'Später', startsAt: T0 + 60 * MIN });
      await room.handleMessage(phone, { type: 'PROGRAMME_SAVE', msgId: 'u1', payload: later });
      for (let i = 0; i < 5; i++) await settle();
      assert.equal(room.programme.id, 'phone-save-db-003');
      // The room is unloaded before the database takes the save.
      room.destroy();
      allow();
      allow = null;
      woken = new Room(room.id, room.name, 'test-key', { owner_id: 'owner-1', is_public: 0, provider: 'youtube' });
      assert.equal(woken.programme.id, first, 'the database held the first block');
      const tab = owner();
      await woken.handleMessage(tab, { type: 'PROGRAMME_SAVE', msgId: 'u1', payload: later });
      for (let i = 0; i < 5; i++) await settle();
      assert.deepEqual(acks(tab), ['u1']);
      assert.equal(woken.programme.id, 'phone-save-db-003', 'the woken room takes the save');
      assert.equal(db.getRoomProgramme(room.id).id, 'phone-save-db-003');
    } finally {
      if (allow) allow();
      if (!room.destroyed) room.destroy();
      if (woken) woken.destroy();
    }
  });

  it('answers a save it took and runs no more as replaced once the database holds a later plan, also while it refuses writes again', async () => {
    const room = makeRoom();
    const phone = owner();
    const tablet = owner();
    let allow = null;
    let woken = null;
    try {
      await save(room, phone, plan([item('aaaaaaaaaaa')]));
      allow = refuseWrites('saveRoomProgramme');
      const mine = { type: 'PROGRAMME_SAVE', msgId: 'x1', payload: plan([item('bbbbbbbbbbb')], { id: 'phone-save-db-007', title: 'X', startsAt: T0 + 60 * MIN }) };
      await room.handleMessage(phone, mine);
      const theirs = plan([item('ccccccccccc')], { id: 'tablet-save-db-007', title: 'Y', startsAt: T0 + 90 * MIN });
      await room.handleMessage(tablet, { type: 'PROGRAMME_SAVE', msgId: 'y1', payload: theirs });
      for (let i = 0; i < 5; i++) await settle();
      assert.equal(room.programme.id, 'tablet-save-db-007', 'the tablet replaced the phone\'s save');
      // The phone sends its save again: no answer while the database holds
      // neither it nor the tablet's.
      await room.handleMessage(phone, mine);
      assert.deepEqual(acks(phone), []);
      assert.deepEqual(acks(tablet), [], 'the plan the room runs waits for the database');
      allow();
      allow = null;
      mock.timers.tick(30 * 1000);
      room.tick();
      // The database holds the tablet's plan: the phone's save is answered
      // as replaced.
      await room.handleMessage(phone, mine);
      assert.deepEqual(phone._messages.filter(m => m.type === 'ACK'), [{ type: 'ACK', msgId: 'x1', replaced: true }]);
      // The room is unloaded; the database refuses again in the woken one,
      // where the tablet changes the block once more.
      room.destroy();
      woken = new Room(room.id, room.name, 'test-key', { owner_id: 'owner-1', is_public: 0, provider: 'youtube' });
      assert.equal(woken.programme.id, 'tablet-save-db-007');
      allow = refuseWrites('saveRoomProgramme');
      const tablet2 = owner();
      await woken.handleMessage(tablet2, { type: 'PROGRAMME_SAVE', msgId: 'z1', payload: plan([item('ccccccccccc')], { id: 'tablet-save-db-008', title: 'Z', startsAt: T0 + 120 * MIN }) });
      for (let i = 0; i < 5; i++) await settle();
      // The phone comes back and sends its save again: the woken room knows
      // it, never showed it to this tab, and says it is replaced.
      const phone2 = owner();
      await woken.handleMessage(phone2, mine);
      assert.deepEqual(phone2._messages.filter(m => m.type === 'ACK'), [{ type: 'ACK', msgId: 'x1', replaced: true }]);
      assert.equal(woken.programme.id, 'tablet-save-db-008', 'the tablet\'s block stays');
      assert.deepEqual(acks(tablet2), []);
    } finally {
      if (allow) allow();
      if (!room.destroyed) room.destroy();
      if (woken) woken.destroy();
    }
  });

  it('keeps a save another device replaced during a write outage unanswered, so that the room woken after an unload takes it', async () => {
    const room = makeRoom();
    const phone = owner();
    const tablet = owner();
    let allow = null;
    let woken = null;
    try {
      await save(room, phone, plan([item('aaaaaaaaaaa')]));
      const first = room.programme.id;
      allow = refuseWrites('saveRoomProgramme');
      const mine = { type: 'PROGRAMME_SAVE', msgId: 'x1', payload: plan([item('bbbbbbbbbbb')], { id: 'phone-save-db-009', title: 'X', startsAt: T0 + 60 * MIN }) };
      await room.handleMessage(phone, mine);
      await room.handleMessage(tablet, { type: 'PROGRAMME_SAVE', msgId: 'y1', payload: plan([item('ccccccccccc')], { id: 'tablet-save-db-009', title: 'Y', startsAt: T0 + 90 * MIN }) });
      for (let i = 0; i < 5; i++) await settle();
      await room.handleMessage(phone, mine);
      assert.deepEqual(acks(phone), [], 'the phone keeps its save');
      // The tablet's tab is gone. The room is unloaded before the database
      // takes a write: the woken room runs what the database holds.
      room.destroy();
      allow();
      allow = null;
      woken = new Room(room.id, room.name, 'test-key', { owner_id: 'owner-1', is_public: 0, provider: 'youtube' });
      assert.equal(woken.programme.id, first);
      const phone2 = owner();
      await woken.handleMessage(phone2, mine);
      for (let i = 0; i < 5; i++) await settle();
      assert.deepEqual(phone2._messages.filter(m => m.type === 'ACK'), [{ type: 'ACK', msgId: 'x1' }]);
      assert.equal(woken.programme.id, 'phone-save-db-009', 'the woken room takes the phone\'s save');
    } finally {
      if (allow) allow();
      if (!room.destroyed) room.destroy();
      if (woken) woken.destroy();
    }
  });

  it('writes a programme the database has not taken yet once more when the room is unloaded', async () => {
    const room = makeRoom();
    const phone = owner();
    let allow = null;
    let woken = null;
    try {
      await save(room, phone, plan([item('aaaaaaaaaaa')]));
      allow = refuseWrites('saveRoomProgramme');
      const later = plan([item('bbbbbbbbbbb')], { id: 'phone-save-db-004', title: 'Später', startsAt: T0 + 60 * MIN });
      await room.handleMessage(phone, { type: 'PROGRAMME_SAVE', msgId: 'x1', payload: later });
      for (let i = 0; i < 5; i++) await settle();
      assert.equal(allow.tries, 1);
      // The database takes writes again, and the room is unloaded (or the
      // server stops) before its next try.
      allow();
      allow = null;
      mock.timers.tick(10 * 1000);
      room.destroy();
      assert.equal(db.getRoomProgramme(room.id).id, 'phone-save-db-004', 'written on the way out');
      woken = new Room(room.id, room.name, 'test-key', { owner_id: 'owner-1', is_public: 0, provider: 'youtube' });
      assert.equal(woken.programme.id, 'phone-save-db-004', 'the woken room has the later block');
    } finally {
      if (allow) allow();
      if (!room.destroyed) room.destroy();
      if (woken) woken.destroy();
    }
  });

  // Counts the tries of a database write and lets them through.
  function countWrites(name) {
    const write = db[name];
    const restore = () => { db[name] = write; };
    restore.tries = 0;
    db[name] = (...args) => { restore.tries += 1; return write(...args); };
    return restore;
  }

  it('writes nothing for a room deleted with its owner\'s account before the database took its programme', async () => {
    const { purgeUserFromMemory } = require('../gdpr');
    db.upsertUser({ id: 'owner-2', email: 'owner2@example.com', name: 'Owner Two', picture: '' });
    const id = 'programme-room-account';
    db.createRoom({ id, name: 'WG Kanalstraße', description: '', owner_id: 'owner-2', color: 'x', is_public: 0, password: null, provider: 'youtube' });
    const room = new Room(id, 'WG Kanalstraße', 'test-key', { owner_id: 'owner-2', is_public: 0, provider: 'youtube' });
    const phone = mockWs({ id: 'owner-2', name: 'Owner Two' });
    let allow = null;
    let saves = null;
    let deletes = null;
    try {
      await save(room, phone, plan([item('aaaaaaaaaaa')]));
      allow = refuseWrites('saveRoomProgramme');
      const later = plan([item('bbbbbbbbbbb')], { id: 'phone-save-db-005', title: 'Später', startsAt: T0 + 60 * MIN });
      await room.handleMessage(phone, { type: 'PROGRAMME_SAVE', msgId: 'a1', payload: later });
      for (let i = 0; i < 5; i++) await settle();
      assert.equal(allow.tries, 1);
      // The database takes writes again, and the owner deletes their account
      // before the room's next try: the rows go first (index.js, admin.js).
      allow();
      allow = null;
      db.deleteUser('owner-2');
      saves = countWrites('saveRoomProgramme');
      deletes = countWrites('deleteRoomProgramme');
      const rooms = new Map([[id, room]]);
      purgeUserFromMemory(rooms, 'owner-2');
      assert.equal(rooms.size, 0, 'the room is gone');
      assert.equal(saves.tries + deletes.tries, 0, 'no write for the deleted room');
    } finally {
      if (allow) allow();
      if (saves) saves();
      if (deletes) deletes();
      if (!room.destroyed) room.destroy();
    }
  });

  it('writes nothing for a room its owner deleted before the database took its programme', async () => {
    const room = makeRoom();
    const phone = owner();
    let allow = null;
    let saves = null;
    let deletes = null;
    try {
      await save(room, phone, plan([item('aaaaaaaaaaa')]));
      allow = refuseWrites('saveRoomProgramme');
      const later = plan([item('bbbbbbbbbbb')], { id: 'phone-save-db-006', title: 'Später', startsAt: T0 + 60 * MIN });
      await room.handleMessage(phone, { type: 'PROGRAMME_SAVE', msgId: 'b1', payload: later });
      await room.handleMessage(phone, { type: 'PROGRAMME_DELETE', msgId: 'b2', payload: { id: 'phone-save-db-006' } });
      for (let i = 0; i < 5; i++) await settle();
      assert.equal(room.programme, null);
      // The database takes writes again, and the owner deletes the room
      // before its next try. The room stays loaded until the cleanup
      // unloads it (index.js).
      allow();
      allow = null;
      await room.handleMessage(phone, { type: 'DELETE_ROOM' });
      assert.equal(room.deleted, true);
      saves = countWrites('saveRoomProgramme');
      deletes = countWrites('deleteRoomProgramme');
      mock.timers.tick(30 * 1000);
      room.tick();
      room.destroy();
      assert.equal(saves.tries + deletes.tries, 0, 'no write for the deleted room');
    } finally {
      if (allow) allow();
      if (saves) saves();
      if (deletes) deletes();
      if (!room.destroyed) room.destroy();
    }
  });

  // A real HTTP round trip: an admin.js that stops answering fails the
  // test instead of holding up the run.
  it('writes a change the database has not taken yet when the admin\'s deletion of the room fails', { timeout: 10000 }, async () => {
    const http = require('http');
    const token = 'test-admin-token-0123456789abcdef';
    const env = { ADMIN_TOKEN: process.env.ADMIN_TOKEN, ADMIN_PORT: process.env.ADMIN_PORT };
    process.env.ADMIN_TOKEN = token;
    process.env.ADMIN_PORT = '0';
    const room = makeRoom();
    const rooms = new Map([[room.id, room]]);
    const phone = owner();
    const allows = [];
    let server = null;
    let woken = null;
    try {
      server = require('../admin').start({ rooms });
      await new Promise(resolve => server.once('listening', resolve));
      await save(room, phone, plan([item('aaaaaaaaaaa')]));
      const planned = room.programme.id;
      // The database refuses writes while the owner deletes the block, and
      // still when the admin deletes the room: that deletion fails.
      for (const name of ['saveRoomProgramme', 'deleteRoomProgramme', 'deleteRoom']) allows.push(refuseWrites(name));
      await room.handleMessage(phone, { type: 'PROGRAMME_DELETE', msgId: 'c1', payload: { id: planned } });
      const status = await new Promise((resolve, reject) => {
        const req = http.request({
          host: '127.0.0.1', port: server.address().port, method: 'DELETE', path: `/admin/rooms/${room.id}`,
          headers: { Authorization: `Bearer ${token}` }, agent: false, signal: AbortSignal.timeout(8000),
        }, res => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
        req.on('error', reject);
        req.end();
      });
      assert.equal(status, 500, 'the deletion failed');
      assert.ok(db.getRoom(room.id), 'the room stays');
      assert.equal(db.getRoomProgramme(room.id).id, planned, 'with the block, for now');
      // The database takes writes again, and the cleanup unloads the
      // destroyed room (index.js) before anyone wakes it.
      while (allows.length) allows.pop()();
      room.destroy();
      rooms.delete(room.id);
      assert.equal(db.getRoomProgramme(room.id), undefined, 'the owner\'s deletion of the block is written');
      woken = new Room(room.id, room.name, 'test-key', { owner_id: 'owner-1', is_public: 0, provider: 'youtube' });
      assert.equal(woken.programme, null, 'the woken room has no block');
    } finally {
      while (allows.length) allows.pop()();
      if (server) {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
      }
      for (const [key, value] of Object.entries(env)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      if (!room.destroyed) room.destroy();
      if (woken) woken.destroy();
    }
  });

  it('tells the owner\'s devices while the database does not hold the programme, and again once it does', async () => {
    const room = makeRoom();
    const phone = owner();
    const tablet = owner();
    const visitor = guest();
    room.addClient(tablet);
    room.addClient(visitor);
    const shown = (ws) => {
      const sent = ws._messages.filter(m => (m.type === 'state' || m.type === 'state_delta') && m.payload.programme);
      return sent[sent.length - 1].payload.programme;
    };
    let allow = null;
    try {
      await save(room, phone, plan([item('aaaaaaaaaaa')]));
      assert.equal(shown(tablet).unsaved, false);
      allow = refuseWrites('saveRoomProgramme');
      const later = plan([item('bbbbbbbbbbb')], { id: 'phone-save-db-007', title: 'Später', startsAt: T0 + 60 * MIN });
      await room.handleMessage(phone, { type: 'PROGRAMME_SAVE', msgId: 'f1', payload: later });
      for (let i = 0; i < 5; i++) await settle();
      // The owner's other device shows the later block, and that the
      // database does not hold it yet. Guests learn nothing of it.
      assert.equal(shown(tablet).id, 'phone-save-db-007');
      assert.equal(shown(tablet).unsaved, true);
      assert.equal('unsaved' in shown(visitor), false);
      allow();
      allow = null;
      mock.timers.tick(30 * 1000);
      room.tick();
      assert.equal(shown(tablet).unsaved, false, 'told again once the database holds it');
    } finally {
      if (allow) allow();
      room.destroy();
    }
  });

  it('says only that the database holds the programme when it writes it while the block waits for YouTube at its start', async () => {
    const room = makeRoom();
    const phone = owner();
    const tablet = owner();
    const visitor = guest();
    room.addClient(tablet);
    room.addClient(visitor);
    const answer = globalThis.fetch;
    let release;
    const held = new Promise(resolve => { release = resolve; });
    let allow = null;
    try {
      mock.timers.tick(30 * MIN - 25 * 1000);
      allow = refuseWrites('saveRoomProgramme');
      globalThis.fetch = async (url) => { await held; return answer(url); };
      // A block 25 s ahead whose videos YouTube has not answered for yet.
      await room.handleMessage(phone, { type: 'PROGRAMME_SAVE', msgId: 'w1', payload: plan([item('aaaaaaaaaaa'), item('bbbbbbbbbbb')]) });
      for (let i = 0; i < 5; i++) await settle();
      for (let second = 1; second <= 30; second++) {
        mock.timers.tick(1000);
        // Five seconds past the start the database takes writes again.
        if (second === 30) { allow(); allow = null; }
        room.tick();
      }
      assert.equal(room.state.programme.unsaved, false, 'written');
      assert.equal(room.state.programme.phase, 'upcoming', 'still waiting for YouTube');
      release();
      for (let i = 0; i < 10; i++) await settle();
      mock.timers.tick(1000);
      room.tick();
      assert.deepEqual(shownPhases(tablet), ['upcoming', 'running'], 'never over in between');
      assert.deepEqual(shownPhases(visitor), ['upcoming', 'running']);
    } finally {
      if (allow) allow();
      release();
      globalThis.fetch = answer;
      room.destroy();
    }
  });

  it('names its instance in the full state: the same on a rejoin, another after an unload', async () => {
    const instances = (ws) => ws._messages.filter(m => m.type === 'state').map(m => m.payload.instance);
    const room = makeRoom();
    const phone = owner();
    const tablet = owner();
    const visitor = guest();
    room.addClient(phone);
    room.addClient(tablet);
    room.addClient(visitor);
    const [first] = instances(phone);
    assert.equal(typeof first, 'string');
    assert.ok(first.length > 0);
    assert.deepEqual([...instances(tablet), ...instances(visitor)], [first, first], 'one instance, the same for everyone');
    room.destroy();
    const woken = new Room(room.id, room.name, 'test-key', { owner_id: 'owner-1', is_public: 0, provider: 'youtube' });
    try {
      const back = owner();
      woken.addClient(back);
      const [later] = instances(back);
      assert.equal(typeof later, 'string');
      assert.notEqual(later, first, 'another instance after an unload');
    } finally {
      woken.destroy();
    }
  });

  it('shows a block saved for a start that just passed as coming, not over, until YouTube answers', async () => {
    const room = makeRoom();
    const phone = owner();
    const tablet = owner();
    const visitor = guest();
    room.addClient(tablet);
    room.addClient(visitor);
    const answer = globalThis.fetch;
    let release;
    const held = new Promise(resolve => { release = resolve; });
    try {
      mock.timers.tick(30 * MIN + 5 * 1000);
      globalThis.fetch = async (url) => { await held; return answer(url); };
      // A save may start the block up to a minute back: it begins now, and
      // YouTube has not said yet how long its videos run.
      await save(room, phone, plan([item('aaaaaaaaaaa'), item('bbbbbbbbbbb')]));
      assert.equal(room.state.programme.phase, 'upcoming', 'not over before YouTube answers');
      assert.equal(room.state.programme.checking, true);
      for (let second = 1; second <= 3; second++) {
        mock.timers.tick(1000);
        room.tick();
      }
      assert.equal(room.isProgrammePlaying(), false, 'waits for the answer');
      assert.equal(room.state.programme.phase, 'upcoming');
      release();
      for (let i = 0; i < 10; i++) await settle();
      mock.timers.tick(1000);
      room.tick();
      assert.equal(room.isProgrammePlaying(), true);
      assert.deepEqual(shownPhases(tablet), ['upcoming', 'running'], 'never over in between');
      assert.deepEqual(shownPhases(visitor), ['upcoming', 'running']);
    } finally {
      release();
      globalThis.fetch = answer;
      room.destroy();
    }
  });

  it('takes changes and guests\' titles while a block that some answers would start waits for the rest', async () => {
    const room = makeRoom();
    const phone = owner();
    const tablet = owner();
    const visitor = guest();
    room.addClient(tablet);
    room.addClient(visitor);
    const answer = globalThis.fetch;
    let release;
    const held = new Promise(resolve => { release = resolve; });
    // Long enough that a running block would keep guests out for a while.
    youtube.aaaaaaaaaaa = { ...youtube.aaaaaaaaaaa, seconds: 1200 };
    youtube.guestWish01 = { seconds: 200, title: 'Gastwunsch' };
    try {
      // YouTube knows two of the videos from an earlier plan.
      await save(room, phone, plan([item('aaaaaaaaaaa'), item('bbbbbbbbbbb')], { startsAt: T0 + 60 * MIN }));
      mock.timers.tick(30 * MIN + 5 * 1000);
      globalThis.fetch = async (url) => { await held; return answer(url); };
      // A block for a start that just passed, with a video YouTube has not
      // answered for: the two lengths it knows would make it run.
      await save(room, phone, plan([item('aaaaaaaaaaa'), item('bbbbbbbbbbb'), item('ccccccccccc')]));
      assert.equal(room.state.programme.phase, 'upcoming');
      assert.equal(room.queueClosedUntil(), null, 'nothing of the block plays: guests may add titles');
      // The host changes it while it waits: the editor shows it as coming.
      await save(room, phone, plan([item('ccccccccccc'), item('aaaaaaaaaaa')], { title: 'Neu' }));
      assert.deepEqual(phone._messages.filter(m => m.type === 'error').map(m => m.code), [], 'not refused as running');
      assert.equal(room.state.programme.title, 'Neu');
      room.handleMessage(visitor, { type: 'SUGGEST_SONG', payload: { query: 'https://youtu.be/guestWish01' } }).catch(() => {});
      for (let i = 0; i < 5; i++) await settle();
      assert.deepEqual(visitor._messages.filter(m => m.type === 'error').map(m => m.code), [], 'the guest\'s title is not held back');
      release();
      for (let i = 0; i < 10; i++) await settle();
      mock.timers.tick(1000);
      room.tick();
      assert.equal(room.isProgrammePlaying(), true);
      assert.equal(room.state.currentTrack.videoId, 'ccccccccccc', 'the changed block runs');
      assert.ok(room.state.queue.some(track => track.videoId === 'guestWish01'), 'the guest\'s title came in and waits for the block');
      assert.deepEqual(shownPhases(tablet), ['upcoming', 'running']);
    } finally {
      release();
      globalThis.fetch = answer;
      room.destroy();
    }
  });

  it('starts a block that waited for YouTube at its start once the check ends, even after a save meanwhile', async () => {
    const room = makeRoom();
    const phone = owner();
    const answer = globalThis.fetch;
    const timeouts = [];
    const timeOut = () => { while (timeouts.length) timeouts.shift()(new Error('The operation was aborted due to timeout')); };
    try {
      // YouTube knows two of the videos from an earlier plan.
      await save(room, phone, plan([item('aaaaaaaaaaa'), item('bbbbbbbbbbb')], { startsAt: T0 + 60 * MIN }));
      mock.timers.tick(30 * MIN - 5 * 1000);
      // From now on YouTube does not answer: each check runs into its time limit.
      globalThis.fetch = (url) => { apiCalls.push(String(url)); return new Promise((resolve, reject) => timeouts.push(reject)); };
      // Five seconds before the start the host adds a video: its check is
      // still out at the start, so the block waits.
      await save(room, phone, plan([item('aaaaaaaaaaa'), item('bbbbbbbbbbb'), item('ccccccccccc')]));
      const asked = apiCalls.length;
      mock.timers.tick(8 * 1000);
      room.tick();
      assert.equal(room.isProgrammePlaying(), false, 'waits for the check');
      // The host renames the block while it waits.
      await save(room, phone, plan([item('aaaaaaaaaaa'), item('bbbbbbbbbbb'), item('ccccccccccc')], { title: 'Neu' }));
      assert.deepEqual(phone._messages.filter(m => m.type === 'error').map(m => m.code), []);
      mock.timers.tick(2 * 1000);
      timeOut();
      for (let i = 0; i < 10; i++) await settle();
      mock.timers.tick(1000);
      room.tick();
      assert.equal(apiCalls.length, asked, 'the video that just got no answer is not asked again at once');
      assert.equal(room.isProgrammePlaying(), true, 'the block starts when the check ends, as without the save');
      assert.equal(room.state.programme.title, 'Neu');
    } finally {
      timeOut();
      globalThis.fetch = answer;
      room.destroy();
    }
  });

  it('does not hold a block that waits at its start for a renewal of old answers when the host saves meanwhile', async () => {
    const room = makeRoom();
    const phone = owner();
    const answer = globalThis.fetch;
    const timeouts = [];
    const timeOut = () => { while (timeouts.length) timeouts.shift()(new Error('The operation was aborted due to timeout')); };
    // Planned more than six hours ahead: YouTube's answers are older than
    // that at the start, and YouTube does not answer then.
    const startsAt = T0 + 7 * 60 * MIN;
    const list = [item('aaaaaaaaaaa'), item('bbbbbbbbbbb'), item('ccccccccccc')];
    try {
      await save(room, phone, plan(list.slice(0, 2), { startsAt }));
      mock.timers.tick(startsAt - 5 * 1000 - Date.now());
      globalThis.fetch = (url) => { apiCalls.push(String(url)); return new Promise((resolve, reject) => timeouts.push(reject)); };
      await save(room, phone, plan(list, { startsAt }));
      mock.timers.tick(8 * 1000);
      room.tick();
      assert.equal(room.isProgrammePlaying(), false, 'waits for the check');
      await save(room, phone, plan(list, { startsAt, title: 'Neu' }));
      const asked = apiCalls.length;
      mock.timers.tick(2 * 1000);
      timeOut();
      for (let i = 0; i < 10; i++) await settle();
      mock.timers.tick(1000);
      room.tick();
      assert.equal(apiCalls.length, asked, 'the old answers are not renewed once more at once');
      assert.equal(room.isProgrammePlaying(), true, 'the block starts when the check ends');
    } finally {
      timeOut();
      globalThis.fetch = answer;
      room.destroy();
    }
  });

  it('asks again for a video without an answer from a block that ended at once when the host plans it again to start now', async () => {
    const room = makeRoom();
    const phone = owner();
    const answer = globalThis.fetch;
    const timeouts = [];
    const timeOut = () => { while (timeouts.length) timeouts.shift()(new Error('The operation was aborted due to timeout')); };
    youtube.overAtOnce1 = { seconds: 300, title: 'Nochmal' };
    const startsAt = T0 + 60 * MIN;
    try {
      // YouTube answers nothing from five seconds before the start on.
      globalThis.fetch = (url) => { apiCalls.push(String(url)); return new Promise((resolve, reject) => timeouts.push(reject)); };
      mock.timers.tick(startsAt - 5 * 1000 - Date.now());
      await save(room, phone, plan([item('overAtOnce1')], { startsAt }));
      mock.timers.tick(10 * 1000);
      timeOut();
      for (let i = 0; i < 10; i++) await settle();
      mock.timers.tick(1000);
      room.tick();
      assert.equal(room.state.programme.phase, 'ended', 'nothing could play: the block is over at once');
      // YouTube is back; 20 s later the host plans the block again to start now.
      globalThis.fetch = answer;
      mock.timers.tick(19 * 1000);
      const asked = apiCalls.length;
      await save(room, phone, plan([item('overAtOnce1')], { startsAt: Date.now() - 20 * 1000 }));
      assert.ok(apiCalls.slice(asked).some(url => url.includes('overAtOnce1')), 'asked again for the new block');
      mock.timers.tick(1000);
      room.tick();
      assert.equal(room.isProgrammePlaying(), true, 'the block planned again plays');
    } finally {
      timeOut();
      globalThis.fetch = answer;
      room.destroy();
    }
  });

  for (const [label, known, before] of [['over', [], 'ended'], ['running', [['aaaaaaaaaaa', 240]], 'running']]) {
    it(`shows a block planned again to start now as coming, not ${label}, while YouTube is asked again`, async () => {
      const room = makeRoom();
      const phone = owner();
      const tablet = owner();
      room.addClient(tablet);
      const list = [...known.map(([id]) => item(id)), item('againNow001')];
      if (known.length) await save(room, phone, plan(list.slice(0, -1), { startsAt: T0 + 60 * MIN }));
      const outage = hangYouTube();
      try {
        // The block starts without the video YouTube did not answer for.
        mock.timers.tick(30 * MIN);
        await save(room, phone, plan(list));
        pass(room, 10);
        await outage.timeOut();
        pass(room, 1);
        assert.equal(room.state.programme.phase, before);
        if (before === 'running') await room.handleMessage(phone, { type: 'PROGRAMME_STOP', payload: { id: room.programme.id } });
        pass(room, 10);
        // The host plans it again to start now: it waits for YouTube.
        tablet._messages.length = 0;
        const asked = apiCalls.length;
        await save(room, phone, plan(list, { startsAt: Date.now() }));
        assert.equal(apiCalls.length, asked + 1);
        assert.equal(room.state.programme.checking, true);
        assert.equal(room.queueClosedUntil(), null, 'nothing of the block plays: guests may add titles');
        pass(room, 5);
        assert.equal(room.isProgrammePlaying(), false);
        assert.deepEqual(shownPhases(tablet), ['upcoming']);
      } finally {
        await outage.timeOut();
        room.destroy();
      }
    });
  }

  it('asks for all videos without an answer together when the host adds them one by one to a block that starts now', async () => {
    const room = makeRoom();
    const phone = owner();
    const ids = ['oneByOne001', 'oneByOne002', 'oneByOne003'];
    ids.forEach((id, i) => { youtube[id] = { seconds: [200, 180, 300][i], title: `Nummer ${i + 1}` }; });
    const list = ids.map(id => item(id));
    const outage = hangYouTube();
    try {
      mock.timers.tick(30 * MIN);
      // Only the check of the first video gets no answer.
      await save(room, phone, plan(list.slice(0, 1)));
      outage.back();
      pass(room, 3);
      await save(room, phone, plan(list.slice(0, 2)));
      pass(room, 3);
      await save(room, phone, plan(list));
      pass(room, 4);
      await outage.timeOut();
      pass(room, 1);
      assert.equal(apiCalls.length, 2, 'one more request for all three');
      assert.deepEqual(room.programme.lengths, [200, 180, 300], 'the first video plays too');
      assert.equal(room.state.currentTrack.videoId, 'oneByOne001');
    } finally {
      await outage.timeOut();
      room.destroy();
    }
  });

  it('asks again for a video without an answer when the start of a waiting block moves ahead and back to now', async () => {
    const room = makeRoom();
    const phone = owner();
    youtube.aheadBack01 = { seconds: 300, title: 'Vor und zurück' };
    youtube.aheadBack02 = { seconds: 100, title: 'Dazu' };
    const list = [item('aaaaaaaaaaa'), item('aheadBack01'), item('aheadBack02')];
    await save(room, phone, plan(list.slice(0, 1), { startsAt: T0 + 60 * MIN }));
    const outage = hangYouTube();
    try {
      mock.timers.tick(30 * MIN);
      await save(room, phone, plan(list.slice(0, 2)));
      pass(room, 5);
      await save(room, phone, plan(list));
      pass(room, 5);
      // The first of the two videos got no answer, a check is on its way.
      await outage.timeOut();
      pass(room, 2);
      await save(room, phone, plan(list, { startsAt: T0 + 10 * MIN }));
      pass(room, 3);
      await save(room, phone, plan(list, { startsAt: Date.now() }));
      outage.back();
      const asked = apiCalls.length;
      await outage.timeOut();
      pass(room, 1);
      const since = apiCalls.slice(asked - 1).join(' ');
      assert.ok(since.includes('aheadBack01') && since.includes('aheadBack02'), 'both are in the last check');
    } finally {
      await outage.timeOut();
      room.destroy();
    }
  });

  it('asks again at once before the start when the host saved while YouTube did not answer', async () => {
    const room = makeRoom();
    const phone = owner();
    youtube.savedDuring = { seconds: 300, title: 'Doch noch' };
    const list = [item('aaaaaaaaaaa'), item('savedDuring')];
    const outage = hangYouTube();
    try {
      await save(room, phone, plan(list));
      pass(room, 3);
      await save(room, phone, plan(list, { title: 'Neu' }));
      outage.back();
      pass(room, 7);
      await outage.timeOut();
      assert.equal(apiCalls.length, 2);
      assert.deepEqual(room.state.programme.items.map(i => i.status), ['ok', 'ok']);
    } finally {
      await outage.timeOut();
      room.destroy();
    }
  });

  it('holds a block at its start for the check of a video the host adds, and no longer for a rename during it', async () => {
    const room = makeRoom();
    const phone = owner();
    const list = [item('aaaaaaaaaaa'), item('addedLate01'), item('addedLate02')];
    await save(room, phone, plan(list.slice(0, 1), { startsAt: T0 + 60 * MIN }));
    const outage = hangYouTube();
    try {
      mock.timers.tick(30 * MIN);
      await save(room, phone, plan(list.slice(0, 2)));
      pass(room, 5);
      await save(room, phone, plan(list));
      pass(room, 5);
      await outage.timeOut();
      pass(room, 5);
      assert.equal(room.isProgrammePlaying(), false, 'waits for the check of the video that was added');
      await save(room, phone, plan(list, { title: 'Neu' }));
      const asked = apiCalls.length;
      pass(room, 5);
      await outage.timeOut();
      pass(room, 1);
      assert.equal(apiCalls.length, asked, 'nothing is asked once more');
      assert.equal(room.isProgrammePlaying(), true);
      assert.equal(room.state.programme.title, 'Neu');
    } finally {
      await outage.timeOut();
      room.destroy();
    }
  });

  // The start field counts in minutes: "now" can lie before the failed check.
  for (const [label, back, video] of [['now', 0, 'startNow001'], ['the current minute, before that check', 40 * 1000, 'startNow002']]) {
    it(`asks YouTube again for a video without an answer when a save sets the start to ${label}`, async () => {
      const room = makeRoom();
      const phone = owner();
      const answer = globalThis.fetch;
      youtube[video] = { seconds: 300, title: 'Jetzt' };
      try {
        // YouTube cannot be asked when the host adds the video.
        globalThis.fetch = async (url) => { apiCalls.push(String(url)); throw new Error('network down'); };
        await save(room, phone, plan([item('aaaaaaaaaaa'), item(video)], { startsAt: T0 + 60 * MIN }));
        assert.equal(room.programmeChecks.get(video).status, 'unknown');
        globalThis.fetch = answer;
        mock.timers.tick(30 * 1000);
        // Half a minute later the host sets the start.
        const asked = apiCalls.length;
        await save(room, phone, plan([item('aaaaaaaaaaa'), item(video)], { startsAt: Date.now() - back }));
        assert.ok(apiCalls.slice(asked).some(url => url.includes(video)), 'asked again');
        mock.timers.tick(1000);
        room.tick();
        assert.equal(room.isProgrammePlaying(), true);
        assert.equal(room.programme.lengths[1], 300, 'the video plays in the block');
      } finally {
        globalThis.fetch = answer;
        room.destroy();
      }
    });
  }

  it('shows a block whose start the room missed while unloaded as coming, not over, while YouTube is asked again', async () => {
    const room = makeRoom();
    await save(room, owner(), plan([item('aaaaaaaaaaa'), item('bbbbbbbbbbb')]));
    room.destroy();
    mock.timers.tick(30 * MIN + 60 * 1000);
    const answer = globalThis.fetch;
    let release;
    const held = new Promise(resolve => { release = resolve; });
    globalThis.fetch = async (url) => { await held; return answer(url); };
    let again = null;
    try {
      // The room wakes a minute after the start: the database has no lengths.
      again = new Room(room.id, room.name, 'test-key', { owner_id: 'owner-1', is_public: 0, provider: 'youtube' });
      const tablet = owner();
      const visitor = guest();
      again.addClient(tablet);
      again.addClient(visitor);
      assert.equal(again.state.programme.phase, 'upcoming', 'not over before YouTube answers');
      mock.timers.tick(1000);
      again.tick();
      assert.equal(again.isProgrammePlaying(), false, 'waits for the answer');
      release();
      for (let i = 0; i < 10; i++) await settle();
      mock.timers.tick(1000);
      again.tick();
      assert.equal(again.isProgrammePlaying(), true, 'joins the block where it is by then');
      assert.deepEqual(shownPhases(tablet), ['upcoming', 'running'], 'never over in between');
      assert.deepEqual(shownPhases(visitor), ['upcoming', 'running']);
    } finally {
      release();
      globalThis.fetch = answer;
      if (again) again.destroy();
    }
  });

  it('writes the lengths fixed at the start again until the database takes them', async () => {
    const room = makeRoom();
    let allow = null;
    try {
      await save(room, owner(), plan([item('aaaaaaaaaaa')]));
      allow = refuseWrites('saveRoomProgramme');
      mock.timers.tick(30 * MIN + 5 * 1000);
      room.tick();
      assert.deepEqual(room.programme.lengths, [240], 'the block plays');
      assert.equal(db.getRoomProgramme(room.id).lengths_json, null);
      allow();
      allow = null;
      mock.timers.tick(30 * 1000);
      room.tick();
      assert.deepEqual(JSON.parse(db.getRoomProgramme(room.id).lengths_json), [240], 'written again');
    } finally {
      if (allow) allow();
      room.destroy();
    }
  });

  it('takes no change of its programme while it cannot read it, and reads it again', async () => {
    const room = makeRoom();
    await save(room, owner(), plan([item('aaaaaaaaaaa')]));
    const planned = room.programme.id;
    room.destroy();
    // The room wakes, and the database cannot be read, twice.
    const read = db.getRoomProgramme;
    let failures = 2;
    db.getRoomProgramme = (id) => {
      if (failures > 0) {
        failures -= 1;
        throw new Error('SQLITE_BUSY: database is locked');
      }
      return read(id);
    };
    const phone = owner();
    let woken;
    try {
      woken = new Room(room.id, room.name, 'test-key', { owner_id: 'owner-1', is_public: 0, provider: 'youtube' });
      assert.equal(woken.state.programme, null);
      mock.timers.tick(20 * 1000);
      await woken.handleMessage(phone, { type: 'PROGRAMME_DELETE', msgId: '1', payload: { id: planned } });
      assert.deepEqual(phone._messages.filter(m => m.type === 'ACK'), [], 'no answer while the room cannot read its programme');
      assert.ok(read(room.id), 'the block stays planned');
      // The tab sends the delete again 20 s later, and now the read works.
      mock.timers.tick(20 * 1000);
      await woken.handleMessage(phone, { type: 'PROGRAMME_DELETE', msgId: '1', payload: { id: planned } });
      assert.deepEqual(phone._messages.filter(m => m.type === 'ACK').map(m => m.msgId), ['1']);
      assert.equal(woken.state.programme, null);
      assert.equal(read(room.id), undefined, 'the block is deleted');
    } finally {
      db.getRoomProgramme = read;
      if (woken) woken.destroy();
    }
  });

  it('lets the changes a tab sends together find the room as it was, also when the read works again between them', async () => {
    const room = makeRoom();
    await save(room, owner(), plan([item('aaaaaaaaaaa'), item('bbbbbbbbbbb')]));
    const running = room.programme.id;
    mock.timers.tick(30 * MIN + 5 * 1000);
    room.tick();
    assert.ok(room.isProgrammePlaying(), 'the block runs');
    room.destroy();
    // The room wakes and cannot read its programme; the next read works.
    const read = db.getRoomProgramme;
    let failures = 2;
    db.getRoomProgramme = (id) => {
      if (failures > 0) {
        failures -= 1;
        throw new Error('SQLITE_IOERR: disk I/O error');
      }
      return read(id);
    };
    const phone = owner();
    let woken;
    try {
      woken = new Room(room.id, room.name, 'test-key', { owner_id: 'owner-1', is_public: 0, provider: 'youtube' });
      const later = plan([item('ccccccccccc')], { id: 'phone-save-gap-001', title: 'Später', startsAt: T0 + 60 * MIN });
      // The tab sends its stop, then a save made later, in this order.
      const both = async () => {
        await woken.handleMessage(phone, { type: 'PROGRAMME_STOP', msgId: '1', payload: { id: running } });
        await woken.handleMessage(phone, { type: 'PROGRAMME_SAVE', msgId: '2', payload: later });
        for (let i = 0; i < 5; i++) await settle();
      };
      mock.timers.tick(20 * 1000);
      await both();
      assert.deepEqual(phone._messages.filter(m => m.type === 'ACK'), [], 'the save waits with the stop');
      assert.deepEqual(phone._messages.filter(m => m.type === 'error'), [], 'no refusal as a change of the running block');
      mock.timers.tick(20 * 1000);
      await both();
      assert.deepEqual(phone._messages.filter(m => m.type === 'ACK').map(m => m.msgId), ['1', '2']);
      assert.equal(woken.programme.id, 'phone-save-gap-001', 'the later block is planned');
      assert.equal(read(room.id).id, 'phone-save-gap-001');
    } finally {
      db.getRoomProgramme = read;
      if (woken) woken.destroy();
    }
  });

  it('plays a block it could not read when it woke', async () => {
    const room = makeRoom();
    await save(room, owner(), plan([item('aaaaaaaaaaa')]));
    room.destroy();
    const read = db.getRoomProgramme;
    db.getRoomProgramme = () => { throw new Error('SQLITE_BUSY: database is locked'); };
    let woken;
    try {
      woken = new Room(room.id, room.name, 'test-key', { owner_id: 'owner-1', is_public: 0, provider: 'youtube' });
    } finally {
      db.getRoomProgramme = read;
    }
    try {
      assert.equal(woken.state.programme, null);
      mock.timers.tick(30 * 1000);
      woken.tick();
      for (let i = 0; i < 5; i++) await settle();
      assert.equal(woken.state.programme.phase, 'upcoming', 'the room reads again');
      mock.timers.tick(30 * MIN);
      woken.tick();
      assert.ok(woken.isProgrammePlaying(), 'the block plays at its start');
    } finally {
      woken.destroy();
    }
  });

  it('knows the save of its block after a restart when it comes again', async () => {
    const room = makeRoom();
    const sent = plan([item('aaaaaaaaaaa')], { id: 'phone-save-restart', startsAt: Date.now() + 5 * 1000 });
    await save(room, owner(), sent);
    room.destroy();
    // A restart: the new process knows none of the saves the room took.
    delete require.cache[require.resolve('../Room')];
    const Restarted = require('../Room');
    const again = new Restarted(room.id, room.name, 'test-key', { owner_id: 'owner-1', is_public: 0, provider: 'youtube' });
    try {
      for (let i = 0; i < 5; i++) await settle();
      mock.timers.tick(10 * 1000);
      again.tick();
      await again.handleMessage(owner(), { type: 'PROGRAMME_STOP', payload: { id: 'phone-save-restart' } });
      assert.equal(again.state.programme.phase, 'ended');
      await save(again, owner(), sent);
      assert.equal(again.state.programme.phase, 'ended', 'the stopped block stays stopped');
    } finally {
      again.destroy();
    }
  });

  it('takes up to 50 of the tab\'s saves with a stop or a delete', async () => {
    const room = makeRoom();
    const laptop = owner();
    try {
      await save(room, laptop, plan([item('aaaaaaaaaaa')], { id: 'laptop-save-first' }));
      const later = Array.from({ length: 49 }, (_, i) => `laptop-save-${String(i).padStart(4, '0')}`);
      await room.handleMessage(laptop, { type: 'PROGRAMME_DELETE', payload: { id: null, saves: ['laptop-save-first', ...later, 'laptop-save-more'] } });
      assert.ok(room.state.programme, 'more than 50 names no block');
      await room.handleMessage(laptop, { type: 'PROGRAMME_DELETE', payload: { id: null, saves: ['laptop-save-first', ...later] } });
      assert.equal(room.state.programme, null, 'the block among 50 saves is deleted');
    } finally {
      room.destroy();
    }
  });

  it('deletes the block a tab saved by the id its save carried, also after a restart', async () => {
    const room = makeRoom();
    const phone = owner();
    await save(room, phone, plan([item('aaaaaaaaaaa')], { id: 'phone-save-0001' }));
    // The room showed the first save; the answer to the second was lost.
    await save(room, phone, plan([item('aaaaaaaaaaa'), item('bbbbbbbbbbb')], { id: 'phone-save-0002' }));
    room.destroy();
    const again = new Room(room.id, room.name, 'test-key', { owner_id: 'owner-1', is_public: 0, provider: 'youtube' });
    try {
      for (let i = 0; i < 5; i++) await settle();
      assert.equal(again.programme.id, 'phone-save-0002');
      await again.handleMessage(owner(), { type: 'PROGRAMME_DELETE', payload: { id: 'phone-save-0001', saves: ['phone-save-0002'] } });
      assert.equal(again.state.programme, null);
      assert.equal(db.getRoomProgramme(room.id), undefined);
    } finally {
      again.destroy();
    }
  });

  it('refuses changes while the block runs', async () => {
    const room = makeRoom();
    await save(room, owner(), plan([item('aaaaaaaaaaa')]));
    mock.timers.tick(30 * MIN + 10 * 1000);
    room.tick();
    const ws = owner();
    await save(room, ws, plan([item('bbbbbbbbbbb')], { startsAt: Date.now() }));
    assert.equal(ws._messages.find(m => m.type === 'error').code, 'PROGRAMME_RUNNING');
    assert.equal(room.state.currentTrack.videoId, 'aaaaaaaaaaa');
    room.destroy();
  });

  it('reuses an answer while the host edits, and asks again shortly before the start', async () => {
    const room = makeRoom();
    const later = { startsAt: T0 + 30 * MIN };
    await save(room, owner(), plan([item('aaaaaaaaaaa')], later));
    await save(room, owner(), plan([item('aaaaaaaaaaa'), item('bbbbbbbbbbb')], later));
    assert.equal(apiCalls.length, 2);
    assert.match(apiCalls[1], /id=bbbbbbbbbbb&/, 'only the new video');

    mock.timers.tick(30 * MIN); // 30 minutes before the start: no check yet
    room.tick();
    for (let i = 0; i < 5; i++) await settle();
    assert.equal(apiCalls.length, 2);

    mock.timers.tick(25 * MIN); // 5 minutes before the start
    room.tick();
    for (let i = 0; i < 5; i++) await settle();
    assert.equal(apiCalls.length, 3, 'the check shortly before the start');
    assert.match(apiCalls[2], /id=aaaaaaaaaaa,bbbbbbbbbbb&/, 'all videos in one call');
    room.destroy();
  });

  it('asks again after YouTube did not answer, and plays a cached video unchecked meanwhile', async () => {
    const room = makeRoom();
    const working = globalThis.fetch;
    globalThis.fetch = async (url) => { apiCalls.push(String(url)); return { ok: false, status: 403, json: async () => ({}) }; };
    try {
      db.upsertVideo({ id: 'kkkkkkkkkkk', title: 'Cached title', artist: 'Cached', thumbnail: null, duration: 240, category_id: '10', language: null });
      youtube.kkkkkkkkkkk = { seconds: 240, title: 'Insomnia' };
      youtube.uuuuuuuuuuu = { seconds: 200, title: 'Killing Me Softly' };
      await save(room, owner(), plan([item('kkkkkkkkkkk'), item('uuuuuuuuuuu')]));
      assert.deepEqual(room.state.programme.items.map(i => i.status), ['ok', 'unknown']);
      assert.equal(room.state.programme.items[0].title, 'Cached title');
      assert.equal(room.state.programme.endsAt, T0 + 4 * MIN, 'the cached length counts');

      globalThis.fetch = working;
      await save(room, owner(), plan([item('kkkkkkkkkkk'), item('uuuuuuuuuuu')]));
      assert.match(apiCalls[apiCalls.length - 1], /id=kkkkkkkkkkk,uuuuuuuuuuu&/, 'both asked again');
      assert.deepEqual(room.state.programme.items.map(i => i.status), ['ok', 'ok']);
      assert.equal(room.state.programme.items[0].title, 'Insomnia');
    } finally {
      room.destroy();
    }
  });

  it('asks again in the last minutes when YouTube did not answer, so the block starts', async () => {
    const room = makeRoom();
    youtube.fffffffffff = { seconds: 240, title: 'Wannabe' };
    youtube.hhhhhhhhhhh = { seconds: 200, title: 'Zombie' };
    const working = globalThis.fetch;
    let down = true;
    globalThis.fetch = async (url) => (down ? (apiCalls.push(String(url)), { ok: false, status: 403, json: async () => ({}) }) : working(url));
    try {
      mock.timers.tick(10 * MIN); // saved 20 minutes before the start
      await save(room, owner(), plan([item('fffffffffff'), item('hhhhhhhhhhh')]));
      assert.deepEqual(room.state.programme.items.map(i => i.status), ['unknown', 'unknown']);
      down = false; // YouTube answers again

      mock.timers.tick(10 * MIN + 1000); // the last ten minutes
      room.tick();
      for (let i = 0; i < 5; i++) await settle();
      assert.deepEqual(room.state.programme.items.map(i => i.status), ['ok', 'ok'], 'asked again before the start');

      mock.timers.tick(10 * MIN);
      room.tick();
      assert.equal(room.isProgrammePlaying(), true);
      assert.equal(room.state.currentTrack.videoId, 'fffffffffff');
    } finally {
      globalThis.fetch = working;
      room.destroy();
    }
  });

  it('asks again every minute before the start while YouTube does not answer, and no more often', async () => {
    const room = makeRoom();
    const working = globalThis.fetch;
    globalThis.fetch = async (url) => { apiCalls.push(String(url)); return { ok: false, status: 403, json: async () => ({}) }; };
    try {
      mock.timers.tick(20 * MIN); // saved 10 minutes before the start
      await save(room, owner(), plan([item('iiiiiiiiiii')]));
      assert.equal(apiCalls.length, 1);
      for (let second = 1; second <= 150; second++) {
        mock.timers.tick(1000);
        room.tick();
        await settle();
      }
      assert.equal(apiCalls.length, 3, 'once a minute');
    } finally {
      globalThis.fetch = working;
      room.destroy();
    }
  });

  // Lets the time pass with the room's clock, and YouTube's answers come in.
  async function run(room, seconds) {
    for (let i = 0; i < seconds; i++) {
      mock.timers.tick(1000);
      room.tick();
      for (let j = 0; j < 5; j++) await settle();
    }
  }

  // Videos YouTube knows, as entries of a list.
  function known(prefix, count) {
    return Array.from({ length: count }, (_, i) => {
      const id = `${prefix}${String(i + 1).padStart(11 - prefix.length, '0')}`;
      youtube[id] = { seconds: 240, title: `Nummer ${i + 1}` };
      return item(id);
    });
  }

  it('plays every video of a list the host built link by link and then starts at once', async () => {
    const room = makeRoom();
    const host = owner();
    const list = known('byLink', 50);
    const startsAt = Date.now() + 60 * MIN;
    try {
      for (let i = 1; i <= list.length; i++) {
        await save(room, host, plan(list.slice(0, i), { startsAt }));
        await run(room, 5);
      }
      await save(room, host, plan(list, { startsAt: Date.now() }));
      await run(room, 1);
      assert.equal(room.isProgrammePlaying(), true);
      assert.equal(room.programme.lengths.filter(length => length > 0).length, 50, 'none is left out');
      // 250 seconds: twenty calls at once, one more every half a minute, and
      // the one at the start.
      assert.ok(apiCalls.length <= 20 + 8 + 1, `${apiCalls.length} calls`);
    } finally {
      room.destroy();
    }
  });

  it('shows a video whose check waits for its turn as being checked, and asks about all of them together', async () => {
    const room = makeRoom();
    const host = owner();
    const list = known('waitsTurn', 23);
    db.upsertVideo({ id: list[22].videoId, title: 'Cached title', artist: 'Cached', thumbnail: null, duration: 200, category_id: '10', language: null });
    try {
      for (let i = 1; i <= list.length; i++) await save(room, host, plan(list.slice(0, i), { startsAt: T0 + 60 * MIN }));
      assert.equal(apiCalls.length, 20, 'no more at once');
      let shown = room.state.programme;
      assert.deepEqual(shown.items.slice(19).map(i => i.status), ['ok', null, null, 'ok'], 'nothing says the two cannot play; the videos cache knows the last one');
      assert.equal(shown.checking, true);
      await run(room, 29);
      assert.equal(apiCalls.length, 20);
      await run(room, 1);
      assert.equal(apiCalls.length, 21, 'one call for all three');
      assert.ok(list.slice(20).every(entry => apiCalls[20].includes(entry.videoId)));
      shown = room.state.programme;
      assert.ok(shown.items.every(i => i.status === 'ok'));
      assert.equal(shown.items[22].title, 'Nummer 23');
      assert.equal(shown.checking, false);
    } finally {
      room.destroy();
    }
  });

  it('asks no more for a video that waited for its turn once the host took it out', async () => {
    const room = makeRoom();
    const host = owner();
    const list = known('takenOut', 21);
    try {
      for (let i = 1; i <= list.length; i++) await save(room, host, plan(list.slice(0, i), { startsAt: T0 + 60 * MIN }));
      assert.equal(room.state.programme.checking, true);
      await save(room, host, plan(list.slice(0, 20), { startsAt: T0 + 60 * MIN }));
      assert.equal(room.state.programme.checking, false);
      await run(room, 90);
      assert.equal(apiCalls.length, 20);
    } finally {
      room.destroy();
    }
  });

  it('asks at the start about what still waits for its turn, and shows the block as coming until then', async () => {
    const room = makeRoom();
    const host = owner();
    const tablet = owner();
    const list = known('waitsStart', 1);
    try {
      mock.timers.tick(29 * MIN + 50 * 1000); // ten seconds before the start
      // Twenty calls for videos that are gone.
      for (let i = 0; i < 20; i++) await save(room, host, plan([item(`goneBefore${String.fromCharCode(97 + i)}`)]));
      await save(room, host, plan(list));
      assert.equal(apiCalls.length, 20);
      await run(room, 9);
      assert.equal(apiCalls.length, 20, 'no call came back yet');
      mock.timers.tick(1000);
      room.addClient(tablet);
      const first = tablet._messages.find(m => m.type === 'state').payload.programme;
      assert.equal(first.phase, 'upcoming', 'not over: nobody has asked about its video');
      room.tick();
      assert.equal(apiCalls.length, 21);
      assert.equal(room.isProgrammePlaying(), false, 'the block waits for the answer');
      for (let i = 0; i < 5; i++) await settle();
      await run(room, 1);
      assert.equal(room.isProgrammePlaying(), true);
      assert.deepEqual(shownPhases(tablet), ['upcoming', 'running']);
    } finally {
      room.destroy();
    }
  });

  it('takes a change at the start of a block of which a video still waits for its turn', async () => {
    const room = makeRoom();
    const host = owner();
    const list = known('changeAtT', 2);
    try {
      mock.timers.tick(29 * MIN + 55 * 1000); // five seconds before the start
      for (let i = 0; i < 19; i++) await save(room, host, plan([item(`goneSooner${String.fromCharCode(97 + i)}`)]));
      await save(room, host, plan(list.slice(0, 1)));
      await save(room, host, plan(list));
      assert.deepEqual(room.state.programme.items.map(i => i.status), ['ok', null]);
      await run(room, 4);
      // The start has come, the room's clock has not ticked yet.
      mock.timers.tick(1000);
      host._messages.length = 0;
      await save(room, host, plan(list, { title: 'Neuer Name' }));
      assert.deepEqual(host._messages.filter(m => m.type === 'error'), [], 'nothing of it plays yet');
      await run(room, 1);
      assert.equal(room.isProgrammePlaying(), true);
      assert.deepEqual(room.programme.lengths, [240, 240]);
    } finally {
      room.destroy();
    }
  });

  it('makes no more than ten calls ahead for blocks that start, and then starts without an answer', async () => {
    const room = makeRoom();
    const host = owner();
    const gone = (i) => item(`goneAlso${String(i).padStart(3, '0')}`);
    try {
      mock.timers.tick(30 * MIN);
      for (let i = 0; i < 40; i++) await save(room, host, plan([gone(i)], { startsAt: Date.now() }));
      assert.equal(apiCalls.length, 30);
      assert.equal(room.state.programme.checking, true);
      await run(room, 1);
      assert.equal(room.state.programme.phase, 'ended', 'the block does not wait for a call to come back');
      assert.equal(room.state.programme.checking, false);
      await run(room, 120);
      assert.equal(apiCalls.length, 30, 'nothing to ask about a block that is over');
    } finally {
      room.destroy();
    }
  });

  it('plays a list the host kept changing while YouTube did not answer, right after YouTube is back', async () => {
    const room = makeRoom();
    const host = owner();
    const list = known('changed', 12);
    const outage = hangYouTube();
    try {
      mock.timers.tick(25 * MIN); // five minutes before the start
      await save(room, host, plan(list));
      // 48 changes in four minutes; YouTube fails every question at once.
      for (let i = 0; i < 48; i++) {
        await outage.timeOut();
        await run(room, 5);
        list.push(list.shift());
        await save(room, host, plan(list));
      }
      await run(room, 59);
      outage.back();
      await outage.timeOut();
      await run(room, 2);
      assert.equal(room.isProgrammePlaying(), true);
      assert.equal(room.programme.lengths.filter(length => length > 0).length, 12);
    } finally {
      await outage.timeOut();
      room.destroy();
    }
  });

  for (const [label, count, setAfter, waits] of [
    ['a short list', 12, 4, 6],
    ['the first fifty of a long list', 60, 12, 8],
  ]) {
    it(`asks again about ${label} when the question from before the start was set to now stays without an answer`, async () => {
      const room = makeRoom();
      const host = owner();
      const list = known(count === 12 ? 'askShort' : 'askLong', count);
      const answer = globalThis.fetch;
      const pending = [];
      // The first question runs into its time limit after ten seconds, the
      // next ones get their answer after ten.
      globalThis.fetch = (url) => new Promise((resolve, reject) => {
        const late = pending.length === 0 && apiCalls.length === 0;
        apiCalls.push(String(url));
        const at = Date.now() + 10 * 1000;
        const asked = [...new URL(url).searchParams.get('id').split(',')];
        pending.push({ at, end: () => (late
          ? reject(new Error('The operation was aborted due to timeout'))
          : resolve({ ok: true, json: async () => ({ items: asked.map(id => ytItem(id, youtube[id])) }) })) });
      });
      const go = async (seconds) => {
        for (let i = 0; i < seconds; i++) {
          mock.timers.tick(1000);
          for (const question of pending.filter(q => q.at === Date.now())) question.end();
          for (let j = 0; j < 10; j++) await settle();
          room.tick();
        }
      };
      try {
        await save(room, host, plan(list, { startsAt: T0 + 60 * MIN }));
        await go(setAfter);
        await save(room, host, plan(list, { startsAt: Date.now() }));
        // The question on its way ends; the block waits for one more.
        await go(waits);
        assert.equal(room.isProgrammePlaying(), false);
        assert.equal(room.state.programme.phase, 'upcoming');
        await go(10);
        assert.equal(room.isProgrammePlaying(), true);
        assert.equal(room.programme.lengths.filter(length => length > 0).length, count, 'none is left out');
        assert.equal(apiCalls.length, count === 12 ? 2 : 3);
      } finally {
        globalThis.fetch = answer;
        for (const question of pending) question.end();
        room.destroy();
      }
    });
  }

  it('does not ask once more for a rename in the second between a check without an answer and the start', async () => {
    const room = makeRoom();
    const host = owner();
    const outage = hangYouTube();
    try {
      await save(room, host, plan(known('renamed', 2), { startsAt: Date.now() }));
      await outage.timeOut();
      await save(room, host, plan(known('renamed', 2), { startsAt: Date.now(), title: 'Neuer Name' }));
      assert.equal(room.programme.title, 'Neuer Name');
      assert.equal(apiCalls.length, 1, 'YouTube was just asked');
      room.tick();
      assert.deepEqual(room.programme.lengths, [0, 0], 'the block does not wait once more');
    } finally {
      outage.back();
      await outage.timeOut();
      room.destroy();
    }
  });

  it('asks at the start about a video YouTube did not answer for until the calls ran out', async () => {
    const room = makeRoom();
    const host = owner();
    const list = known('ranOut', 2);
    const outage = hangYouTube();
    try {
      mock.timers.tick(29 * MIN + 50 * 1000); // ten seconds before the start
      for (let i = 0; i < 21; i++) {
        await save(room, host, plan([...list].reverse()));
        await outage.timeOut();
      }
      assert.equal(apiCalls.length, 20);
      outage.back();
      await run(room, 11);
      assert.equal(apiCalls.length, 21);
      assert.equal(room.isProgrammePlaying(), true);
      assert.deepEqual(room.programme.lengths, [240, 240]);
    } finally {
      await outage.timeOut();
      room.destroy();
    }
  });

  it('asks again when the host saves a block once more that is over because YouTube did not answer', async () => {
    const room = makeRoom();
    const host = owner();
    const list = known('overAgain', 1);
    const outage = hangYouTube();
    try {
      mock.timers.tick(30 * MIN);
      await save(room, host, plan(list));
      await outage.timeOut();
      await run(room, 1);
      assert.equal(room.state.programme.phase, 'ended');
      outage.back();
      await save(room, host, plan(list));
      await run(room, 1);
      assert.equal(apiCalls.length, 2);
      assert.equal(room.isProgrammePlaying(), true);
    } finally {
      await outage.timeOut();
      room.destroy();
    }
  });

  it('asks again when the host stops a block that waits at its start and plans it again for the same time', async () => {
    const room = makeRoom();
    const host = owner();
    const list = known('sameStart', 1);
    const outage = hangYouTube();
    try {
      mock.timers.tick(30 * MIN);
      await save(room, host, plan(list));
      await run(room, 3);
      await room.handleMessage(host, { type: 'PROGRAMME_STOP', payload: { id: room.programme.id } });
      await run(room, 3);
      await save(room, host, plan(list));
      outage.back();
      await outage.timeOut();
      await run(room, 1);
      assert.equal(apiCalls.length, 2);
      assert.equal(room.isProgrammePlaying(), true);
    } finally {
      await outage.timeOut();
      room.destroy();
    }
  });

  it('goes on with the queue when the host plans the next block in the second one ends', async () => {
    const room = makeRoom();
    const host = owner();
    const list = known('justEnded', 2);
    let outage = null;
    try {
      mock.timers.tick(30 * MIN);
      queueTrack(room);
      await save(room, host, plan(list.slice(0, 1)));
      await run(room, 239);
      assert.equal(room.isProgrammePlaying(), true);
      // The block is over, and the room's clock has not ticked yet.
      outage = hangYouTube();
      mock.timers.tick(1000);
      await save(room, host, plan(list, { startsAt: Date.now() + 60 * MIN }));
      await run(room, 1);
      assert.equal(room.programmeChecking, true, 'YouTube has not answered yet');
      assert.equal(room.state.currentTrack.id, 'queued-1');
      assert.equal(room.state.programme.phase, 'upcoming');
      await run(room, 5);
      assert.equal(room.state.currentTrack.id, 'queued-1', 'the clock goes on');
    } finally {
      if (outage) await outage.timeOut();
      room.destroy();
    }
  });

  it('does not bring back an entry of the block before after a restart while YouTube is asked', async () => {
    const room = makeRoom();
    const host = owner();
    const list = known('olderBlock', 1);
    try {
      mock.timers.tick(30 * MIN);
      queueTrack(room);
      await save(room, host, plan(list));
      await run(room, 3);
      assert.equal(room.isProgrammePlaying(), true);
    } finally {
      room.destroy();
    }
    // The database holds the entry, and by now another block.
    db.saveRoomProgramme({ ...db.getRoomProgramme(room.id), id: 'the-next-block', starts_at: Date.now() + 60 * MIN, lengths_json: null });
    const outage = hangYouTube();
    const again = new Room(room.id, room.name, 'test-key', { owner_id: 'owner-1', is_public: 0, provider: 'youtube' });
    try {
      assert.equal(again.isProgrammePlaying(), true, 'as the room last saved itself');
      await run(again, 1);
      assert.equal(again.programmeChecking, true);
      assert.equal(again.state.currentTrack.id, 'queued-1');
    } finally {
      await outage.timeOut();
      again.destroy();
    }
  });

  it('plays its entry on after a restart while YouTube is asked for lengths the database does not hold', async () => {
    const room = makeRoom();
    const host = owner();
    try {
      mock.timers.tick(30 * MIN);
      queueTrack(room);
      await save(room, host, plan(known('noLengths', 1)));
      await run(room, 3);
      assert.equal(room.isProgrammePlaying(), true);
    } finally {
      room.destroy();
    }
    db.saveRoomProgramme({ ...db.getRoomProgramme(room.id), lengths_json: null });
    const outage = hangYouTube();
    const again = new Room(room.id, room.name, 'test-key', { owner_id: 'owner-1', is_public: 0, provider: 'youtube' });
    try {
      await run(again, 5);
      assert.equal(again.programmeChecking, true);
      assert.equal(again.isProgrammePlaying(), true);
      assert.equal(again.state.queue[0].id, 'queued-1');
    } finally {
      await outage.timeOut();
      again.destroy();
    }
  });

  it('keeps a block over that could not be checked by its start, also after a restart', async () => {
    const room = makeRoom();
    youtube.jjjjjjjjjjj = { seconds: 240, title: 'Freed from Desire' };
    youtube.mmmmmmmmmmm = { seconds: 200, title: 'Children' };
    const working = globalThis.fetch;
    globalThis.fetch = async (url) => { apiCalls.push(String(url)); return { ok: false, status: 403, json: async () => ({}) }; };
    try {
      await save(room, owner(), plan([item('jjjjjjjjjjj'), item('mmmmmmmmmmm')]));
      mock.timers.tick(30 * MIN + 10 * 1000);
      room.tick();
      assert.equal(room.isProgrammePlaying(), false);
      assert.equal(room.state.programme.phase, 'ended');
    } finally {
      globalThis.fetch = working;
      room.destroy();
    }

    // YouTube answers again, and the room loads anew during the hour the block would run.
    mock.timers.tick(7 * MIN);
    const again = new Room(room.id, room.name, 'test-key', { owner_id: 'owner-1', is_public: 0, provider: 'youtube' });
    try {
      for (let i = 0; i < 5; i++) await settle();
      again.tick();
      assert.equal(again.isProgrammePlaying(), false, 'the block does not start halfway through');
      assert.equal(again.state.programme.phase, 'ended');
    } finally {
      again.destroy();
    }
  });

  it('clears the lengths and the host\'s country 28 days after the start', async () => {
    const room = makeRoom();
    await save(room, owner(), plan([item('aaaaaaaaaaa')]));
    mock.timers.tick(30 * MIN + 10 * 1000);
    room.tick();
    room.destroy();
    assert.ok(db.getRoomProgramme(room.id).lengths_json);
    assert.equal(db.getRoomProgramme(room.id).region, 'nl');

    mock.timers.tick(27 * 24 * 60 * MIN);
    db.cleanupPastProgrammes();
    assert.ok(db.getRoomProgramme(room.id).lengths_json, 'kept within 28 days');
    assert.equal(db.getRoomProgramme(room.id).region, 'nl');
    mock.timers.tick(2 * 24 * 60 * MIN);
    db.cleanupPastProgrammes();
    assert.equal(db.getRoomProgramme(room.id).lengths_json, null);
    assert.equal(db.getRoomProgramme(room.id).region, null);
  });

  it('goes with the room when the room is deleted', async () => {
    const room = makeRoom();
    await save(room, owner(), plan([item('aaaaaaaaaaa')]));
    room.destroy();
    db.deleteRoom(room.id);
    assert.equal(db.getRoomProgramme(room.id), undefined);
  });

  it('puts only videos that can play into the videos cache, so a suggestion still gets its checks', async () => {
    youtube.ggggggggggg = { seconds: 200, age: true };
    youtube.lllllllllll = { seconds: 0, live: 'live' };
    const room = makeRoom();
    await save(room, owner(), plan([item('aaaaaaaaaaa'), item('nnnnnnnnnnn'), item('ggggggggggg'), item('rrrrrrrrrrr'), item('lllllllllll')]));
    assert.ok(db.getVideo('aaaaaaaaaaa'), 'a playable video is cached');
    for (const id of ['nnnnnnnnnnn', 'ggggggggggg', 'rrrrrrrrrrr', 'lllllllllll']) {
      assert.ok(!db.getVideo(id), `${id} stays out of the cache`);
    }
    room.destroy();

    const open = makeRoom({ isPublic: 1 });
    const ws = guest();
    await open.handleMessage(ws, { type: 'SUGGEST_SONG', payload: { query: 'https://youtu.be/ggggggggggg' } });
    for (let i = 0; i < 5; i++) await settle();
    assert.ok(ws._messages.some(m => m.type === 'error' && /Age-restricted/.test(m.message)), 'refused as before');
    assert.equal(open.state.queue.length, 0);
    open.destroy();
  });

  it('keeps what YouTube said when a later check gets no answer', async () => {
    const room = makeRoom();
    await save(room, owner(), plan([item('aaaaaaaaaaa'), item('nnnnnnnnnnn')], { startsAt: T0 + 2 * 60 * MIN }));
    assert.equal(room.programmeChecks.get('nnnnnnnnnnn').status, 'not_embeddable');
    // The videos cache knows the video anyway, for example from an older answer.
    db.upsertVideo({ id: 'nnnnnnnnnnn', title: 'Cached', artist: 'Cached', thumbnail: null, duration: 200, category_id: '10', language: null });
    globalThis.fetch = async (url) => { apiCalls.push(String(url)); return { ok: false, status: 403, json: async () => ({}) }; };
    mock.timers.tick(31 * MIN);
    await room.refreshProgrammeChecks({ fresh: true });
    assert.equal(apiCalls.length, 2, 'asked again');
    assert.equal(room.programmeChecks.get('nnnnnnnnnnn').status, 'not_embeddable', 'the cache does not overrule YouTube');
    assert.deepEqual(room.state.programme.items.map(i => i.status), ['ok', 'not_embeddable']);
    room.destroy();
  });

  it('keeps answers only for the videos in the list', async () => {
    const room = makeRoom();
    await save(room, owner(), plan([item('aaaaaaaaaaa'), item('bbbbbbbbbbb')]));
    await save(room, owner(), plan([item('ccccccccccc')]));
    assert.deepEqual([...room.programmeChecks.keys()], ['ccccccccccc']);
    room.destroy();
  });

  it('drops answers for the country the host planned in before', async () => {
    const room = makeRoom();
    const working = globalThis.fetch;
    let release;
    const held = new Promise(resolve => { release = resolve; });
    let first = true;
    globalThis.fetch = async (url, options) => {
      if (first) { first = false; await held; }
      return working(url, options);
    };
    const host = (country) => mockWs({ id: 'owner-1', name: 'Owner' }, country);
    await room.handleMessage(host('nl'), { type: 'PROGRAMME_SAVE', payload: plan([item('rrrrrrrrrrr')]) });
    await room.handleMessage(host('de'), { type: 'PROGRAMME_SAVE', payload: plan([item('rrrrrrrrrrr')]) });
    release();
    for (let i = 0; i < 10; i++) await settle();
    assert.equal(room.programme.region, 'de');
    assert.equal(room.programmeChecks.get('rrrrrrrrrrr').status, 'ok', 'blocked in NL, not in DE');
    room.destroy();
  });

  it('gives YouTube a time limit to answer the check', async () => {
    const room = makeRoom();
    const working = globalThis.fetch;
    let signal = null;
    globalThis.fetch = async (url, options) => { signal = options && options.signal; return working(url, options); };
    await save(room, owner(), plan([item('aaaaaaaaaaa')]));
    assert.ok(signal instanceof AbortSignal);
    room.destroy();
  });

  it('keeps a channel with a programme through the cleanup of empty channels, but not for good', () => {
    const rooms = ['planned-room', 'recent-room', 'past-room', 'empty-room'];
    for (const id of rooms) {
      db.createRoom({ id, name: id, description: '', owner_id: 'owner-1', color: 'x', is_public: 0, password: null, provider: 'youtube' });
    }
    const block = (id, startsAt) => db.saveRoomProgramme(programmes.programmeToRow(id, {
      id: `p-${id}`, title: 'Block', startsAt, items: [item('aaaaaaaaaaa')], lengths: null, endedAt: null, region: 'nl',
    }));
    const DAY = 24 * 60 * MIN;
    block('planned-room', Date.now() + 20 * DAY);
    block('recent-room', Date.now() - 20 * DAY);
    block('past-room', Date.now() - 29 * DAY);
    const Database = require('better-sqlite3');
    const raw = new Database(path.join(workDir, 'cuevote.db'));
    const eightDaysAgo = Math.floor(Date.now() / 1000) - 8 * 24 * 60 * 60;
    raw.prepare(`UPDATE rooms SET created_at = ?, last_active_at = ? WHERE id IN (${rooms.map(() => '?').join(', ')})`)
      .run(eightDaysAgo, eightDaysAgo, ...rooms);
    raw.close();

    db.cleanupEmptyRooms();
    assert.ok(db.getRoom('planned-room'), 'a planned block keeps its channel');
    assert.ok(db.getRoom('recent-room'), 'so does one that began within 28 days');
    assert.equal(db.getRoom('past-room'), undefined, 'one that began longer ago keeps nothing');
    assert.equal(db.getRoomProgramme('past-room'), undefined, 'and goes with its channel');
    assert.equal(db.getRoom('empty-room'), undefined, 'an empty channel still goes');
  });

  it('ranks a title added during a block with the others, and plays the best one after the block', async () => {
    const room = makeRoom();
    await save(room, owner(), plan([item('aaaaaaaaaaa')]));
    mock.timers.tick(30 * MIN + 10 * 1000);
    room.tick();
    room.queueSuggestion(owner(), { id: 'first', videoId: 'bbbbbbbbbbb', title: 'Torn', duration: 245, score: 0, voters: {} }, {});
    room.queueSuggestion(owner(), { id: 'second', videoId: 'ccccccccccc', title: 'Macarena', duration: 300, score: 0, voters: {} }, {});
    await room.handleMessage(guest(), { type: 'VOTE', payload: { trackId: 'first', voteType: 'down' } });
    assert.deepEqual(room.state.queue.map(t => t.id), ['second', 'first'], 'the first title added is not pinned');

    mock.timers.tick(4 * MIN);
    room.tick();
    assert.equal(room.isProgrammePlaying(), false);
    assert.equal(room.state.currentTrack.id, 'second');
    room.destroy();
  });

  it('tells guests nothing about a region block a check finds after the start', async () => {
    youtube.ooooooooooo = { seconds: 240, title: 'Gangsta\'s Paradise' };
    youtube.ppppppppppp = { seconds: 245, title: 'Wonderwall' };
    const room = makeRoom();
    await save(room, owner(), plan([item('ooooooooooo'), item('ppppppppppp')]));
    mock.timers.tick(30 * MIN + 10 * 1000);
    room.tick();
    room.destroy();

    // After a restart the check finds the second video blocked in the host's
    // country; its length was fixed at the start, so it stays in the block.
    youtube.ppppppppppp = { seconds: 245, title: 'Wonderwall', region: { blocked: ['NL'] } };
    const again = new Room(room.id, room.name, 'test-key', { owner_id: 'owner-1', is_public: 0, provider: 'youtube' });
    try {
      for (let i = 0; i < 5; i++) await settle();
      again.tick();
      const visitor = guest();
      again.addClient(visitor);
      const sent = visitor._messages.filter(m => (m.type === 'state' || m.type === 'state_delta') && m.payload.programme);
      const seen = sent[sent.length - 1].payload.programme;
      assert.deepEqual(seen.items.map(i => i.videoId), ['ooooooooooo', 'ppppppppppp']);
      assert.ok(seen.items.every(i => !('status' in i)), 'no check status for guests');
      assert.ok(!JSON.stringify(visitor._messages).includes('region_blocked'));
      assert.equal(again.projectedProgramme().items[1].status, 'region_blocked', 'the owner still sees it');
    } finally {
      again.destroy();
    }
  });

  it('skips an entry that fails while YouTube cannot be asked, and pauses at a second failure', async () => {
    db.upsertVideo({ id: 'vvvvvvvvvvv', title: 'Cached one', artist: 'C', thumbnail: null, duration: 240, category_id: '10', language: null });
    db.upsertVideo({ id: 'wwwwwwwwwww', title: 'Cached two', artist: 'C', thumbnail: null, duration: 240, category_id: '10', language: null });
    const working = globalThis.fetch;
    globalThis.fetch = async (url) => { apiCalls.push(String(url)); return { ok: false, status: 403, json: async () => ({ error: { message: 'quota' } }) }; };
    const room = makeRoom();
    const host = owner();
    room.addClient(host);
    try {
      await save(room, host, plan([item('vvvvvvvvvvv'), item('wwwwwwwwwww')]));
      mock.timers.tick(30 * MIN + 5 * 1000);
      room.tick();
      assert.equal(room.state.currentTrack.videoId, 'vvvvvvvvvvv', 'plays unchecked');

      await room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId: 'vvvvvvvvvvv', errorCode: 150 } });
      for (let i = 0; i < 5; i++) await settle();
      assert.equal(room.state.currentTrack.videoId, 'wwwwwwwwwww', 'the next entry plays');
      assert.equal(room.state.isPlaying, true);
      assert.ok(!host._messages.some(m => m.type === 'NETWORK_THROTTLE'));
      assert.ok(host._messages.some(m => m.type === 'VIDEO_STATUS' && m.payload.videoId === 'vvvvvvvvvvv' && m.payload.status === 'unavailable'),
        'the owner learns why it ended');

      await room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId: 'wwwwwwwwwww', errorCode: 150 } });
      for (let i = 0; i < 5; i++) await settle();
      assert.equal(room.state.isPlaying, false, 'a second failure pauses');
      assert.ok(host._messages.some(m => m.type === 'NETWORK_THROTTLE'));
    } finally {
      globalThis.fetch = working;
      room.destroy();
    }
  });

  it('pauses instead of cutting an entry YouTube checked, or one the device only stalls on, while YouTube cannot be asked', async () => {
    db.upsertVideo({ id: 'stallentry1', title: 'Cached three', artist: 'C', thumbnail: null, duration: 240, category_id: '10', language: null });
    const working = globalThis.fetch;
    const quota = async (url) => { apiCalls.push(String(url)); return { ok: false, status: 403, json: async () => ({ error: { message: 'quota' } }) }; };
    async function failOnce(items, videoId, errorCode, quotaFromTheStart) {
      if (quotaFromTheStart) globalThis.fetch = quota;
      const room = makeRoom();
      const host = owner();
      room.addClient(host);
      try {
        await save(room, host, plan(items));
        mock.timers.tick(30 * MIN + 30 * 1000);
        room.tick();
        const lengths = [...room.programme.lengths];
        globalThis.fetch = quota;
        await room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId, errorCode } });
        for (let i = 0; i < 5; i++) await settle();
        return { current: room.state.currentTrack.videoId, isPlaying: room.state.isPlaying, cut: JSON.stringify(room.programme.lengths) !== JSON.stringify(lengths),
          throttle: host._messages.some(m => m.type === 'NETWORK_THROTTLE') };
      } finally {
        globalThis.fetch = working;
        room.destroy();
        mock.timers.reset();
        mock.timers.enable({ apis: ['Date'], now: T0 - 30 * MIN });
      }
    }
    const checked = await failOnce([item('aaaaaaaaaaa'), item('bbbbbbbbbbb')], 'aaaaaaaaaaa', 150, false);
    assert.deepEqual(checked, { current: 'aaaaaaaaaaa', isPlaying: false, cut: false, throttle: true }, 'an entry YouTube checked');
    const stalled = await failOnce([item('stallentry1'), item('bbbbbbbbbbb')], 'stallentry1', 'stall', true);
    assert.deepEqual(stalled, { current: 'stallentry1', isPlaying: false, cut: false, throttle: true }, 'a stall on an unchecked entry');
  });

  it('skips a failing unchecked entry again once an entry between them played to its end', async () => {
    for (const [id, title] of [['longa000001', 'A'], ['longb000002', 'B'], ['longc000003', 'C']]) {
      db.upsertVideo({ id, title, artist: 'C', thumbnail: null, duration: 1200, category_id: '10', language: null });
    }
    const working = globalThis.fetch;
    globalThis.fetch = async (url) => { apiCalls.push(String(url)); return { ok: false, status: 403, json: async () => ({ error: { message: 'quota' } }) }; };
    const room = makeRoom();
    const host = owner();
    room.addClient(host);
    try {
      await save(room, host, plan([item('longa000001'), item('longb000002'), item('longc000003')]));
      mock.timers.tick(30 * MIN + 5 * 1000);
      room.tick();
      await room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId: 'longa000001', errorCode: 150 } });
      for (let i = 0; i < 5; i++) await settle();
      assert.equal(room.state.currentTrack.videoId, 'longb000002', 'A is skipped');
      for (let second = 0; second < 20 * 60; second += 10) {
        mock.timers.tick(10 * 1000);
        room.tick();
      }
      assert.equal(room.state.currentTrack.videoId, 'longc000003', 'B played to its end');
      await room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId: 'longc000003', errorCode: 150 } });
      for (let i = 0; i < 5; i++) await settle();
      assert.ok(room.programme.lengths[2] < 1200, 'C is skipped like A');
      assert.ok(!host._messages.some(m => m.type === 'NETWORK_THROTTLE'), 'no pause for the network');
    } finally {
      globalThis.fetch = working;
      room.destroy();
    }
  });

  it('acts on a late answer only for the entry that failed, not on the next entry of the same video', async () => {
    db.upsertVideo({ id: 'samevideo01', title: 'Twice', artist: 'C', thumbnail: null, duration: 240, category_id: '10', language: null });
    const working = globalThis.fetch;
    globalThis.fetch = async (url) => { apiCalls.push(String(url)); return { ok: false, status: 403, json: async () => ({ error: { message: 'quota' } }) }; };
    const room = makeRoom();
    const host = owner();
    room.addClient(host);
    try {
      await save(room, host, plan([item('samevideo01', 0, 20), item('samevideo01', 100, 200)]));
      mock.timers.tick(30 * MIN + 2 * 1000);
      room.tick();
      const first = room.state.currentTrack.id;
      let release = null;
      globalThis.fetch = (url) => new Promise(resolve => {
        apiCalls.push(String(url));
        release = () => resolve({ ok: false, status: 503, json: async () => ({ error: { message: 'backend' } }) });
      });
      const pending = room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId: 'samevideo01', errorCode: 150 } });
      await settle();
      for (let second = 0; second < 25; second++) {
        mock.timers.tick(1000);
        room.tick();
      }
      const next = room.state.currentTrack.id;
      assert.notEqual(next, first, 'the second entry plays');
      release();
      await pending;
      for (let i = 0; i < 5; i++) await settle();
      assert.equal(room.state.currentTrack.id, next, 'it keeps playing');
      assert.equal(room.programme.lengths[1], 100, 'and is not cut');
      assert.equal(room.state.isPlaying, true);
    } finally {
      globalThis.fetch = working;
      room.destroy();
    }
  });

  it('decides the next entry of the same video on the answer still on its way about the first', async () => {
    db.upsertVideo({ id: 'samevideo02', title: 'Twice again', artist: 'C', thumbnail: null, duration: 240, category_id: '10', language: null });
    const working = globalThis.fetch;
    globalThis.fetch = async (url) => { apiCalls.push(String(url)); return { ok: false, status: 403, json: async () => ({ error: { message: 'quota' } }) }; };
    const room = makeRoom();
    const host = owner();
    room.addClient(host);
    try {
      await save(room, host, plan([item('samevideo02', 0, 8), item('samevideo02', 100, 200)]));
      mock.timers.tick(30 * MIN + 2 * 1000);
      room.tick();
      const held = [];
      globalThis.fetch = (url) => new Promise(resolve => {
        apiCalls.push(String(url));
        held.push(() => resolve({ ok: false, status: 503, json: async () => ({ error: { message: 'backend' } }) }));
      });
      const first = room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId: 'samevideo02', errorCode: 150 } });
      await settle();
      // The first entry plays to its end; the question is younger than the
      // ten seconds an entry waits.
      for (let second = 0; second < 9; second++) {
        mock.timers.tick(1000);
        room.tick();
      }
      assert.equal(room.programme.lengths[1], 100, 'the second entry plays');
      // The player refuses the second entry too, while the first answer is still out.
      const next = room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId: 'samevideo02', errorCode: 150 } });
      await settle();
      assert.equal(held.length, 1, 'the second entry waits for the same answer');
      for (const release of held) release();
      await first;
      await next;
      for (let i = 0; i < 5; i++) await settle();
      assert.ok(room.programme.lengths[1] < 100, 'the second entry is skipped');
      assert.ok(host._messages.some(m => m.type === 'VIDEO_STATUS' && m.payload.videoId === 'samevideo02' && m.payload.status === 'unavailable'));
      assert.ok(!host._messages.some(m => m.type === 'NETWORK_THROTTLE'), 'no pause for the network');
    } finally {
      globalThis.fetch = working;
      room.destroy();
    }
  });

  it('starts the next block with a clean count of failures', async () => {
    for (const id of ['lastblk0001', 'lastblk0002', 'nextblk0001', 'nextblk0002']) {
      db.upsertVideo({ id, title: id, artist: 'C', thumbnail: null, duration: 120, category_id: '10', language: null });
    }
    const working = globalThis.fetch;
    globalThis.fetch = async (url) => { apiCalls.push(String(url)); return { ok: false, status: 403, json: async () => ({ error: { message: 'quota' } }) }; };
    const room = makeRoom();
    const host = owner();
    room.addClient(host);
    try {
      await save(room, host, plan([item('lastblk0001'), item('lastblk0002')]));
      mock.timers.tick(30 * MIN + 3 * 1000);
      room.tick();
      await room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId: 'lastblk0001', errorCode: 150 } });
      for (let i = 0; i < 5; i++) await settle();
      assert.equal(room.state.currentTrack.videoId, 'lastblk0002', 'the first entry is skipped');
      for (let second = 0; second < 130; second++) {
        mock.timers.tick(1000);
        room.tick();
      }
      assert.equal(room.state.programme.phase, 'ended', 'the last entry played to its end');

      // A later block in the same room, nothing played in between.
      mock.timers.tick(60 * MIN);
      await save(room, host, plan([item('nextblk0001'), item('nextblk0002')], { startsAt: Date.now() + 5 * MIN }));
      mock.timers.tick(5 * MIN + 3 * 1000);
      room.tick();
      const lengths = [...room.programme.lengths];
      await room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId: 'nextblk0001', errorCode: 150 } });
      for (let i = 0; i < 5; i++) await settle();
      assert.ok(room.programme.lengths[0] < lengths[0], 'its first failing entry is skipped too');
      assert.equal(room.state.isPlaying, true);
      assert.ok(!host._messages.some(m => m.type === 'NETWORK_THROTTLE'), 'no pause for the network');
    } finally {
      globalThis.fetch = working;
      room.destroy();
    }
  });

  it('skips an entry YouTube later finds blocked where the owner is, and tells guests no country', async () => {
    const working = globalThis.fetch;
    const quota = async (url) => { apiCalls.push(String(url)); return { ok: false, status: 403, json: async () => ({ error: { message: 'quota' } }) }; };
    for (const [id, answer] of [['regionlate1', { region: { blocked: ['NL'] } }], ['agelimited1', { age: true }]]) {
      for (const video of [id, 'afterwards1']) {
        db.upsertVideo({ id: video, title: 'Cached', artist: 'C', thumbnail: null, duration: 240, category_id: '10', language: null });
      }
      globalThis.fetch = quota;
      const room = makeRoom();
      const host = owner();
      const visitor = guest();
      room.addClient(host);
      room.addClient(visitor);
      try {
        await save(room, host, plan([item(id), item('afterwards1')]));
        mock.timers.tick(30 * MIN + 3 * 1000);
        room.tick();
        const lengths = [...room.programme.lengths];
        // YouTube answers again when the player refuses the entry.
        youtube[id] = { seconds: 240, ...answer };
        globalThis.fetch = working;
        await room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId: id, errorCode: 150 } });
        for (let i = 0; i < 5; i++) await settle();
        assert.ok(room.programme.lengths[0] < lengths[0], `${id} is skipped`);
        assert.equal(room.state.currentTrack.videoId, 'afterwards1');
        assert.equal(room.state.isPlaying, true);
        assert.ok(!host._messages.some(m => m.type === 'NETWORK_THROTTLE'), 'no pause for the network');
        assert.ok(visitor._messages.some(m => m.type === 'VIDEO_STATUS' && m.payload.videoId === id && m.payload.status === 'unavailable'));
        assert.ok(!JSON.stringify(visitor._messages).includes('region_blocked'), 'no country for guests');
      } finally {
        globalThis.fetch = working;
        room.destroy();
        mock.timers.reset();
        mock.timers.enable({ apis: ['Date'], now: T0 - 30 * MIN });
      }
    }
  });

  it('lifts a network throttle from before the block at its start, so a refused entry gets its answer', async () => {
    const room = makeRoom();
    const host = owner();
    room.addClient(host);
    try {
      await save(room, host, plan([item('aaaaaaaaaaa'), item('bbbbbbbbbbb')]));
      // Before the block the player refused a queue track YouTube called fine.
      youtube.qqqqqqqqqqq = { seconds: 200 };
      queueTrack(room);
      await room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId: 'qqqqqqqqqqq', errorCode: 150 } });
      for (let i = 0; i < 5; i++) await settle();
      assert.ok(room.networkThrottleUntil > Date.now(), 'the room is throttled');
      assert.equal(room.state.isPlaying, false);

      mock.timers.tick(30 * MIN + 10 * 1000);
      room.tick();
      assert.equal(room.state.currentTrack.videoId, 'aaaaaaaaaaa', 'the block starts');
      assert.equal(room.state.isPlaying, true);
      // The first entry can no longer be embedded.
      youtube.aaaaaaaaaaa = { seconds: 240, embeddable: false };
      const lengths = [...room.programme.lengths];
      await room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId: 'aaaaaaaaaaa', errorCode: 150 } });
      for (let i = 0; i < 5; i++) await settle();
      assert.ok(room.programme.lengths[0] < lengths[0], 'the entry is skipped');
      assert.equal(room.state.currentTrack.videoId, 'bbbbbbbbbbb');
      assert.equal(room.state.isPlaying, true, 'the block goes on');
    } finally {
      room.destroy();
    }
  });

  it('reads a region block the block\'s way only for its entries, not for a queue track of the same video', async () => {
    const working = globalThis.fetch;
    for (const video of ['regionloop1', 'afterloop01']) {
      db.upsertVideo({ id: video, title: 'Cached', artist: 'C', thumbnail: null, duration: 240, category_id: '10', language: null });
    }
    globalThis.fetch = async (url) => { apiCalls.push(String(url)); return { ok: false, status: 403, json: async () => ({ error: { message: 'quota' } }) }; };
    const room = makeRoom();
    const host = owner();
    room.addClient(host);
    try {
      await save(room, host, plan([item('regionloop1'), item('afterloop01')]));
      mock.timers.tick(30 * MIN + 3 * 1000);
      room.tick();
      youtube.regionloop1 = { seconds: 240, region: { blocked: ['NL'] } };
      globalThis.fetch = working;
      await room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId: 'regionloop1', errorCode: 150 } });
      for (let i = 0; i < 5; i++) await settle();
      assert.equal(room.state.currentTrack.videoId, 'afterloop01', 'the entry is skipped');

      // After the block a guest's suggestion of the same video plays.
      await room.handleMessage(host, { type: 'PROGRAMME_STOP', payload: { id: room.programme.id } });
      const queued = queueTrack(room, 'queued-region', 'regionloop1');
      await room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId: 'regionloop1', errorCode: 150 } });
      for (let i = 0; i < 5; i++) await settle();
      assert.equal(room.state.currentTrack.id, queued.id, 'the queue track is not skipped as the entry was');
      assert.equal(room.state.isPlaying, false, 'it pauses as before');
    } finally {
      globalThis.fetch = working;
      room.destroy();
    }
  });

  it('drops a late error report for an entry that is no longer current, also of the same video', async () => {
    youtube.latereport1 = { seconds: 300 };
    const room = makeRoom();
    const host = owner();
    room.addClient(host);
    try {
      await save(room, host, plan([item('latereport1', 0, 20), item('latereport1', 100, 200)]));
      mock.timers.tick(30 * MIN + 2 * 1000);
      room.tick();
      const first = room.state.currentTrack.id;
      for (let second = 0; second < 25; second++) {
        mock.timers.tick(1000);
        room.tick();
      }
      const next = room.state.currentTrack.id;
      assert.notEqual(next, first, 'the second entry plays');
      const asked = apiCalls.length;
      await room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId: 'latereport1', trackId: first, errorCode: 'stuck_on_load' } });
      for (let i = 0; i < 5; i++) await settle();
      assert.equal(apiCalls.length, asked, 'YouTube is not asked');
      assert.equal(room.state.currentTrack.id, next);
      assert.equal(room.state.isPlaying, true, 'the second entry keeps playing');
      assert.ok(!host._messages.some(m => m.type === 'VIDEO_STATUS' || m.type === 'NETWORK_THROTTLE'));

      // A report for the entry that plays still counts.
      await room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId: 'latereport1', trackId: next, errorCode: 'stuck_on_load' } });
      for (let i = 0; i < 5; i++) await settle();
      assert.equal(apiCalls.length, asked + 1);
    } finally {
      room.destroy();
    }
  });

  it('does not decide a track a block interrupted on a report from before the block', async () => {
    const room = makeRoom();
    const host = owner();
    room.addClient(host);
    const working = globalThis.fetch;
    try {
      await save(room, host, plan([item('aaaaaaaaaaa'), item('bbbbbbbbbbb')]));
      youtube.qqqqqqqqqqq = { seconds: 200 };
      let release = null;
      globalThis.fetch = (url, options) => {
        if (!String(url).includes('qqqqqqqqqqq')) return working(url, options);
        apiCalls.push(String(url));
        return new Promise(resolve => { release = () => resolve({ ok: false, status: 503, json: async () => ({ error: { message: 'backend' } }) }); });
      };
      // Shortly before the block the player refuses a queue track, and
      // YouTube is slow to answer.
      mock.timers.tick(30 * MIN - 5 * 1000);
      const track = queueTrack(room);
      const refused = room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId: 'qqqqqqqqqqq', errorCode: 150 } });
      await settle();
      for (let second = 0; second < 500; second++) {
        mock.timers.tick(1000);
        room.tick();
      }
      assert.equal(room.state.currentTrack.id, track.id, 'after the block the queue track plays again');
      assert.equal(room.state.isPlaying, true);
      // Only now does the question from before the block fail.
      release();
      await refused;
      for (let i = 0; i < 5; i++) await settle();
      assert.equal(room.state.currentTrack.id, track.id);
      assert.equal(room.state.isPlaying, true, 'the room keeps playing');
      assert.ok(!host._messages.some(m => m.type === 'NETWORK_THROTTLE'), 'no pause for the network');
    } finally {
      globalThis.fetch = working;
      room.destroy();
    }
  });

  it('asks YouTube once about a video whose cuts the player refuses, and each refused cut goes by that answer', async () => {
    const working = globalThis.fetch;
    db.upsertVideo({ id: 'onequest001', title: 'Cached', artist: 'C', thumbnail: null, duration: 300, category_id: '10', language: null });
    // YouTube cannot be asked before the start: the cuts play unverified.
    globalThis.fetch = async (url) => { apiCalls.push(String(url)); return { ok: false, status: 403, json: async () => ({ error: { message: 'quota' } }) }; };
    const room = makeRoom();
    const host = owner();
    room.addClient(host);
    try {
      await save(room, host, plan([item('onequest001', 0, 8), item('onequest001', 100, 120), item('onequest001', 200, 260)]));
      mock.timers.tick(30 * MIN + 2 * 1000);
      room.tick();
      assert.ok(room.programmeChecks.get('onequest001').unverified, 'the cuts play unverified');
      const held = [];
      globalThis.fetch = (url, options) => new Promise(resolve => {
        held.push(() => resolve(working(url, options)));
      });
      youtube.onequest001 = { seconds: 300, embeddable: false };
      const first = room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId: 'onequest001', errorCode: 150 } });
      await settle();
      for (let second = 0; second < 9; second++) {
        mock.timers.tick(1000);
        room.tick();
      }
      assert.equal(room.programme.lengths[1], 20, 'the second cut plays');
      const next = room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId: 'onequest001', errorCode: 150 } });
      await settle();
      assert.equal(held.length, 1, 'the second cut waits for the answer on its way');
      held[0]();
      await first;
      await next;
      for (let i = 0; i < 5; i++) await settle();
      assert.ok(room.programme.lengths[1] < 20, 'the second cut is skipped');
      mock.timers.tick(2000);
      await room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId: 'onequest001', errorCode: 150 } });
      for (let i = 0; i < 5; i++) await settle();
      assert.ok(room.programme.lengths[2] < 60, 'the third cut is skipped on the same answer');
      assert.equal(held.length, 1, 'YouTube is asked once');
      assert.ok(!host._messages.some(m => m.type === 'NETWORK_THROTTLE'), 'no pause for the network');
    } finally {
      globalThis.fetch = working;
      room.destroy();
    }
  });

  it('decides a queue track on the answer still on its way about an earlier track of the same video', async () => {
    const room = makeRoom();
    const host = owner();
    room.addClient(host);
    const working = globalThis.fetch;
    try {
      youtube.twicequeue1 = { seconds: 200, embeddable: false };
      queueTrack(room, 'queued-a', 'twicequeue1');
      let release = null;
      let calls = 0;
      globalThis.fetch = (url, options) => {
        calls += 1;
        // The first question is slow; a second one would fail at once.
        if (calls === 1) return new Promise(resolve => { release = () => resolve(working(url, options)); });
        return Promise.resolve({ ok: false, status: 503, json: async () => ({ error: { message: 'backend' } }) });
      };
      const first = room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId: 'twicequeue1', errorCode: 150 } });
      await settle();
      // The host moves on to the same song, queued once more, and the player refuses it too.
      const again = queueTrack(room, 'queued-b', 'twicequeue1');
      const second = room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId: 'twicequeue1', errorCode: 150 } });
      for (let i = 0; i < 5; i++) await settle();
      assert.equal(calls, 1, 'it waits for the answer on its way');
      release();
      await first;
      await second;
      for (let i = 0; i < 5; i++) await settle();
      assert.notEqual(room.state.currentTrack?.id, again.id, 'the second track is skipped');
      assert.ok(!host._messages.some(m => m.type === 'NETWORK_THROTTLE'), 'no pause for the network');
    } finally {
      globalThis.fetch = working;
      room.destroy();
    }
  });

  it('lets a block entry wait at most ten seconds for YouTube\'s answer', async () => {
    const working = globalThis.fetch;
    for (const video of ['waitlimit01', 'waitlimit02']) {
      db.upsertVideo({ id: video, title: 'Cached', artist: 'C', thumbnail: null, duration: 240, category_id: '10', language: null });
    }
    globalThis.fetch = async (url) => { apiCalls.push(String(url)); return { ok: false, status: 403, json: async () => ({ error: { message: 'quota' } }) }; };
    const room = makeRoom();
    const host = owner();
    room.addClient(host);
    try {
      await save(room, host, plan([item('waitlimit01'), item('waitlimit02')]));
      mock.timers.tick(30 * MIN + 2 * 1000);
      room.tick();
      // YouTube does not answer.
      globalThis.fetch = (url) => { apiCalls.push(String(url)); return new Promise(() => {}); };
      const at = Date.now();
      mock.timers.reset();
      mock.timers.enable({ apis: ['Date', 'setTimeout'], now: at });
      const refused = room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId: 'waitlimit01', errorCode: 150 } });
      await settle();
      mock.timers.tick(9 * 1000);
      await settle();
      assert.equal(room.state.currentTrack.videoId, 'waitlimit01', 'the entry waits for the answer');
      mock.timers.tick(1000);
      await refused;
      for (let i = 0; i < 5; i++) await settle();
      assert.equal(room.state.currentTrack.videoId, 'waitlimit02', 'after ten seconds it is skipped as if YouTube could not be asked');
      assert.ok(!host._messages.some(m => m.type === 'NETWORK_THROTTLE'), 'no pause for the network');
    } finally {
      globalThis.fetch = working;
      room.destroy();
    }
  });

  it('lets a queue track wait for YouTube\'s answer as long as it takes, as before', async () => {
    const room = makeRoom();
    const host = owner();
    room.addClient(host);
    const working = globalThis.fetch;
    try {
      const track = queueTrack(room);
      let release = null;
      globalThis.fetch = (url) => { apiCalls.push(String(url)); return new Promise(resolve => { release = () => resolve({ ok: true, json: async () => ({ items: [] }) }); }); };
      const at = Date.now();
      mock.timers.reset();
      mock.timers.enable({ apis: ['Date', 'setTimeout'], now: at });
      const refused = room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId: 'qqqqqqqqqqq', errorCode: 150 } });
      await settle();
      mock.timers.tick(60 * 1000);
      for (let i = 0; i < 5; i++) await settle();
      assert.equal(room.state.currentTrack.id, track.id, 'the track waits for the answer');
      assert.ok(!host._messages.some(m => m.type === 'VIDEO_STATUS' || m.type === 'NETWORK_THROTTLE'));
      // YouTube no longer knows the video: the track is skipped.
      release();
      await refused;
      for (let i = 0; i < 5; i++) await settle();
      assert.notEqual(room.state.currentTrack?.id, track.id, 'the track is skipped');
      assert.ok(host._messages.some(m => m.type === 'VIDEO_STATUS' && m.payload.status === 'unavailable'));
      assert.ok(!host._messages.some(m => m.type === 'NETWORK_THROTTLE'), 'no pause for the network');
    } finally {
      globalThis.fetch = working;
      room.destroy();
    }
  });

  it('acts no more on a refusal answer that comes back after the room was unloaded', async () => {
    const room = makeRoom();
    const host = owner();
    room.addClient(host);
    const working = globalThis.fetch;
    try {
      await save(room, host, plan([item('aaaaaaaaaaa'), item('bbbbbbbbbbb')]));
      mock.timers.tick(30 * MIN + 3 * 1000);
      room.tick();
      assert.ok(room.state.currentTrack.programmeId, 'the block plays');
      let release = null;
      globalThis.fetch = (url) => {
        apiCalls.push(String(url));
        return new Promise(resolve => { release = () => resolve({ ok: true, json: async () => ({ items: [ytItem('aaaaaaaaaaa', { embeddable: false })] }) }); });
      };
      const refused = room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId: 'aaaaaaaaaaa', errorCode: 150 } });
      await settle();
      // The room is unloaded, and the block is deleted meanwhile.
      room.destroy();
      db.deleteRoomProgramme(room.id);
      const sent = host._messages.length;
      release();
      await refused;
      for (let i = 0; i < 5; i++) await settle();
      assert.equal(db.getRoomProgramme(room.id), undefined, 'the block stays deleted');
      assert.equal(host._messages.length, sent, 'nothing goes to the clients the room had');
    } finally {
      globalThis.fetch = working;
      room.destroy();
    }
  });

  it('sends nothing on the block check when the room was unloaded while YouTube checked', async () => {
    const room = makeRoom();
    const host = owner();
    room.addClient(host);
    const working = globalThis.fetch;
    let release = null;
    globalThis.fetch = (url, options) => new Promise(resolve => { release = () => resolve(working(url, options)); });
    try {
      room.handleMessage(host, { type: 'PROGRAMME_SAVE', payload: plan([item('aaaaaaaaaaa')]) });
      for (let i = 0; i < 5; i++) await settle();
      assert.ok(release, 'YouTube is asked about the block');
      room.destroy();
      const sent = host._messages.length;
      release();
      for (let i = 0; i < 10; i++) await settle();
      assert.equal(host._messages.length, sent, 'nothing goes to the clients the room had');
    } finally {
      globalThis.fetch = working;
      room.destroy();
    }
  });

  // The question about a refused track, as handlePlaybackError asks it.
  const isRefusalQuestion = (url) => String(url).includes('&part=status,contentDetails&');

  // A queue track of the video is refused shortly before the block, and
  // YouTube answers that question only when `release` is called (never, if
  // it is not). The block's first entry, checked by YouTube, plays then.
  async function blockAfterHungQuestion(room, host, working, videoId, firstAnswer) {
    youtube[videoId] = { seconds: 240 };
    await save(room, host, plan([item(videoId), item('bbbbbbbbbbb')]));
    assert.ok(!room.programmeChecks.get(videoId).unverified, 'YouTube checked the entry');
    const asked = { count: 0, release: null };
    globalThis.fetch = (url, options) => {
      if (!isRefusalQuestion(url)) return working(url, options);
      apiCalls.push(String(url));
      asked.count += 1;
      if (asked.count > 1) return working(url, options);
      return new Promise(resolve => { asked.release = () => resolve(firstAnswer()); });
    };
    mock.timers.tick(30 * MIN - 20 * 1000);
    queueTrack(room, 'queued-hung', videoId);
    room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId, errorCode: 150 } });
    await settle();
    for (let second = 0; second < 21; second++) {
      mock.timers.tick(1000);
      room.tick();
    }
    assert.ok(room.state.currentTrack.programmeId, 'the block plays its first entry');
    return asked;
  }

  // From here on, the ten seconds an entry waits run on mocked timers.
  function useMockedTimeouts() {
    const at = Date.now();
    mock.timers.reset();
    mock.timers.enable({ apis: ['Date', 'setTimeout'], now: at });
  }

  // From here on, YouTube answers no question about a refused video after
  // the first one; each waits for its function in the list returned.
  function holdLaterQuestions(asked) {
    const answering = globalThis.fetch;
    const held = [];
    globalThis.fetch = (url, options) => {
      if (!isRefusalQuestion(url)) return answering(url, options);
      asked.count += 1;
      return new Promise(resolve => held.push(resolve));
    };
    return held;
  }

  // The player refuses the playing entry; the ten seconds run on mocked timers.
  async function refuseEntry(room, host, videoId) {
    useMockedTimeouts();
    const refused = room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId, errorCode: 150 } });
    await settle();
    mock.timers.tick(10 * 1000);
    await refused;
    for (let i = 0; i < 5; i++) await settle();
  }

  const failure = () => ({ ok: false, status: 503, json: async () => ({ error: { message: 'backend' } }) });

  it('gives a block entry a question of its own when the one about its video hangs', async () => {
    const room = makeRoom();
    const host = owner();
    room.addClient(host);
    const working = globalThis.fetch;
    try {
      const asked = await blockAfterHungQuestion(room, host, working, 'hungvideo01', failure);
      youtube.hungvideo01 = { seconds: 240, embeddable: false };
      await refuseEntry(room, host, 'hungvideo01');
      assert.equal(asked.count, 2, 'the entry asks for itself');
      assert.equal(room.state.currentTrack.videoId, 'bbbbbbbbbbb', 'the refused entry is skipped');
      assert.ok(!host._messages.some(m => m.type === 'NETWORK_THROTTLE'), 'no pause for the network');
    } finally {
      globalThis.fetch = working;
      room.destroy();
    }
  });

  it('keeps the entry\'s answer when the question that hung fails later', async () => {
    const room = makeRoom();
    const host = owner();
    room.addClient(host);
    const working = globalThis.fetch;
    try {
      const asked = await blockAfterHungQuestion(room, host, working, 'hungvideo02', failure);
      youtube.hungvideo02 = { seconds: 240, embeddable: false };
      await refuseEntry(room, host, 'hungvideo02');
      assert.equal(asked.count, 2, 'the entry asks for itself');
      asked.release();
      for (let i = 0; i < 5; i++) await settle();
      assert.equal(room.videoStatusCache.get('hungvideo02').reason, 'not_embeddable', 'the newer answer stays');
    } finally {
      globalThis.fetch = working;
      room.destroy();
    }
  });

  it('takes a real answer from the question that hung over a failed one of the entry', async () => {
    const room = makeRoom();
    const host = owner();
    room.addClient(host);
    const working = globalThis.fetch;
    try {
      const asked = await blockAfterHungQuestion(room, host, working, 'hungvideo03', () => working('https://www.googleapis.com/youtube/v3/videos?id=hungvideo03&part=status,contentDetails&key=test-key'));
      youtube.hungvideo03 = { seconds: 240, embeddable: false };
      // YouTube fails the entry's own question.
      const answering = globalThis.fetch;
      globalThis.fetch = (url, options) => (isRefusalQuestion(url) && asked.count >= 1 ? (asked.count += 1, Promise.resolve(failure())) : answering(url, options));
      await refuseEntry(room, host, 'hungvideo03');
      assert.equal(asked.count, 2, 'the entry asks for itself');
      assert.equal(room.videoStatusCache.get('hungvideo03').reason, 'check_failed');
      asked.release();
      for (let i = 0; i < 5; i++) await settle();
      assert.equal(room.videoStatusCache.get('hungvideo03').reason, 'not_embeddable', 'the real answer replaces the failure');
    } finally {
      globalThis.fetch = working;
      room.destroy();
    }
  });

  it('keeps a real answer from the question that hung when the entry\'s own question fails after it', async () => {
    const room = makeRoom();
    const host = owner();
    room.addClient(host);
    const working = globalThis.fetch;
    try {
      const asked = await blockAfterHungQuestion(room, host, working, 'hungvideo04', () => working('https://www.googleapis.com/youtube/v3/videos?id=hungvideo04&part=status,contentDetails&key=test-key'));
      youtube.hungvideo04 = { seconds: 240, embeddable: false };
      // The entry's own question is slow too.
      let failOwn = null;
      const answering = globalThis.fetch;
      globalThis.fetch = (url, options) => {
        if (!isRefusalQuestion(url) || asked.count < 1) return answering(url, options);
        asked.count += 1;
        return new Promise(resolve => { failOwn = () => resolve(failure()); });
      };
      await refuseEntry(room, host, 'hungvideo04');
      assert.equal(asked.count, 2, 'the entry asks for itself');
      // The question that hung answers first, then the entry's own one fails.
      asked.release();
      for (let i = 0; i < 5; i++) await settle();
      failOwn();
      for (let i = 0; i < 5; i++) await settle();
      assert.equal(room.videoStatusCache.get('hungvideo04').reason, 'not_embeddable', 'the real answer stays');
    } finally {
      globalThis.fetch = working;
      room.destroy();
    }
  });

  it('decides the next entry of the same video by a real answer about the first that comes after its ten seconds', async () => {
    youtube.samevideo03 = { seconds: 240 };
    const working = globalThis.fetch;
    const room = makeRoom();
    const host = owner();
    room.addClient(host);
    try {
      await save(room, host, plan([item('samevideo03', 0, 8), item('samevideo03', 100, 200)]));
      assert.ok(!room.programmeChecks.get('samevideo03').unverified, 'YouTube checked the entries');
      mock.timers.tick(30 * MIN + 2 * 1000);
      room.tick();
      useMockedTimeouts();
      const held = [];
      globalThis.fetch = (url, options) => (isRefusalQuestion(url) ? new Promise(resolve => held.push(resolve)) : working(url, options));
      const first = room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId: 'samevideo03', errorCode: 150 } });
      await settle();
      for (let second = 0; second < 12; second++) {
        mock.timers.tick(1000);
        room.tick();
      }
      await first;
      assert.equal(room.programme.lengths[1], 100, 'the second entry plays');
      // The question about the first entry is twelve seconds old: the second
      // entry asks for itself.
      const next = room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId: 'samevideo03', errorCode: 150 } });
      await settle();
      assert.equal(held.length, 2, 'the second entry asks for itself');
      // The answer about the first entry comes while the second one waits.
      youtube.samevideo03 = { seconds: 240, embeddable: false };
      mock.timers.tick(3 * 1000);
      held[0](working('https://www.googleapis.com/youtube/v3/videos?id=samevideo03&part=status,contentDetails&key=test-key'));
      for (let i = 0; i < 5; i++) await settle();
      mock.timers.tick(7 * 1000);
      await next;
      for (let i = 0; i < 5; i++) await settle();
      assert.ok(room.programme.lengths[1] < 100, 'the second entry is skipped');
      assert.ok(host._messages.some(m => m.type === 'VIDEO_STATUS' && m.payload.videoId === 'samevideo03' && m.payload.status === 'not_embeddable'));
      assert.ok(!host._messages.some(m => m.type === 'NETWORK_THROTTLE'), 'no pause for the network');
    } finally {
      globalThis.fetch = working;
      room.destroy();
    }
  });

  it('decides a block entry by the real answer the question that hung brought when its own question fails', async () => {
    const room = makeRoom();
    const host = owner();
    room.addClient(host);
    const working = globalThis.fetch;
    try {
      const asked = await blockAfterHungQuestion(room, host, working, 'hungvideo05', () => working('https://www.googleapis.com/youtube/v3/videos?id=hungvideo05&part=status,contentDetails&key=test-key'));
      youtube.hungvideo05 = { seconds: 240, embeddable: false };
      const held = holdLaterQuestions(asked);
      useMockedTimeouts();
      const refused = room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId: 'hungvideo05', errorCode: 150 } });
      await settle();
      assert.equal(asked.count, 2, 'the entry asks for itself');
      asked.release();
      for (let i = 0; i < 5; i++) await settle();
      held[0](failure());
      await refused;
      for (let i = 0; i < 5; i++) await settle();
      assert.equal(room.state.currentTrack.videoId, 'bbbbbbbbbbb', 'the refused entry is skipped');
      assert.ok(!host._messages.some(m => m.type === 'NETWORK_THROTTLE'), 'no pause for the network');
    } finally {
      globalThis.fetch = working;
      room.destroy();
    }
  });

  it('goes by the real answer at hand when the player refuses an entry again while its own question hangs', async () => {
    const room = makeRoom();
    const host = owner();
    room.addClient(host);
    const working = globalThis.fetch;
    try {
      const asked = await blockAfterHungQuestion(room, host, working, 'hungvideo06', () => working('https://www.googleapis.com/youtube/v3/videos?id=hungvideo06&part=status,contentDetails&key=test-key'));
      youtube.hungvideo06 = { seconds: 240, embeddable: false };
      holdLaterQuestions(asked);
      await refuseEntry(room, host, 'hungvideo06');
      assert.ok(host._messages.some(m => m.type === 'NETWORK_THROTTLE'), 'nothing is known yet: the room pauses');
      // The question that hung answers now; the owner plays on.
      asked.release();
      for (let i = 0; i < 5; i++) await settle();
      await room.handleMessage(host, { type: 'PLAY_PAUSE', payload: true });
      const before = host._messages.length;
      const questions = asked.count;
      await refuseEntry(room, host, 'hungvideo06');
      assert.equal(asked.count, questions, 'no new question');
      assert.equal(room.state.currentTrack.videoId, 'bbbbbbbbbbb', 'the refused entry is skipped');
      assert.ok(!host._messages.slice(before).some(m => m.type === 'NETWORK_THROTTLE'), 'no second pause');
    } finally {
      globalThis.fetch = working;
      room.destroy();
    }
  });

  it('asks YouTube anew for a block entry rather than going by a failure from before the block', async () => {
    const room = makeRoom();
    const host = owner();
    room.addClient(host);
    const working = globalThis.fetch;
    let questions = 0;
    let down = true;
    try {
      youtube.stalefail01 = { seconds: 240 };
      await save(room, host, plan([item('stalefail01'), item('bbbbbbbbbbb')]));
      assert.ok(!room.programmeChecks.get('stalefail01').unverified, 'YouTube checked the entry');
      globalThis.fetch = (url, options) => {
        if (!isRefusalQuestion(url)) return working(url, options);
        questions += 1;
        return down ? Promise.resolve(failure()) : working(url, options);
      };
      // Two minutes before the block, YouTube fails on a queue track of the video.
      mock.timers.tick(28 * MIN);
      queueTrack(room, 'queued-stale', 'stalefail01');
      await room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId: 'stalefail01', errorCode: 150 } });
      for (let i = 0; i < 5; i++) await settle();
      assert.equal(room.state.isPlaying, false, 'the queue track pauses the room');
      down = false;
      youtube.stalefail01 = { seconds: 240, embeddable: false };
      for (let second = 0; second < 121; second++) {
        mock.timers.tick(1000);
        room.tick();
      }
      assert.ok(room.state.currentTrack.programmeId, 'the block plays its first entry');
      const before = host._messages.length;
      await room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId: 'stalefail01', errorCode: 150 } });
      for (let i = 0; i < 5; i++) await settle();
      assert.equal(questions, 2, 'the entry asks YouTube');
      assert.equal(room.state.currentTrack.videoId, 'bbbbbbbbbbb', 'the refused entry is skipped');
      assert.ok(!host._messages.slice(before).some(m => m.type === 'NETWORK_THROTTLE'), 'no pause for the network');
    } finally {
      globalThis.fetch = working;
      room.destroy();
    }
  });

  it('decides one play of an entry once when the player reports it twice while it waits', async () => {
    const room = makeRoom();
    const host = owner();
    room.addClient(host);
    const working = globalThis.fetch;
    try {
      // YouTube lets the video play: an answer reads as the owner's network.
      const asked = await blockAfterHungQuestion(room, host, working, 'hungvideo07', () => working('https://www.googleapis.com/youtube/v3/videos?id=hungvideo07&part=status,contentDetails&key=test-key'));
      holdLaterQuestions(asked);
      useMockedTimeouts();
      const first = room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId: 'hungvideo07', errorCode: 150 } });
      await settle();
      assert.equal(asked.count, 2, 'the entry asks for itself');
      // A second device reports the same play while the entry waits.
      mock.timers.tick(1000);
      await room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId: 'hungvideo07', errorCode: 150 } });
      for (let i = 0; i < 10; i++) await settle();
      assert.equal(asked.count, 2, 'the second report asks nothing');
      assert.equal(room.state.isPlaying, true, 'and decides nothing');
      // The question that hung brings YouTube's answer: the entry goes by it.
      mock.timers.tick(1000);
      asked.release();
      for (let i = 0; i < 10; i++) await settle();
      assert.equal(host._messages.filter(m => m.type === 'VIDEO_STATUS').length, 1, 'decided at once');
      mock.timers.tick(8 * 1000);
      await first;
      for (let i = 0; i < 5; i++) await settle();
      assert.equal(host._messages.filter(m => m.type === 'VIDEO_STATUS').length, 1, 'one decision');
      assert.equal(host._messages.filter(m => m.type === 'NETWORK_THROTTLE').length, 1, 'one pause');
      // The owner plays on: nothing pauses the room again.
      await room.handleMessage(host, { type: 'PLAY_PAUSE', payload: true });
      mock.timers.tick(10 * 1000);
      for (let i = 0; i < 5; i++) await settle();
      assert.equal(room.state.isPlaying, true, 'the owner\'s Play stands');
    } finally {
      globalThis.fetch = working;
      room.destroy();
    }
  });

  it('lets a block entry go by the real answer the question that hung brings after its own question failed', async () => {
    const room = makeRoom();
    const host = owner();
    room.addClient(host);
    const working = globalThis.fetch;
    try {
      const asked = await blockAfterHungQuestion(room, host, working, 'hungvideo08', () => working('https://www.googleapis.com/youtube/v3/videos?id=hungvideo08&part=status,contentDetails&key=test-key'));
      youtube.hungvideo08 = { seconds: 240, embeddable: false };
      const held = holdLaterQuestions(asked);
      useMockedTimeouts();
      const refused = room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId: 'hungvideo08', errorCode: 150 } });
      await settle();
      assert.equal(asked.count, 2, 'the entry asks for itself');
      // Its own question fails at once; three seconds later the one that hung
      // brings YouTube's answer, inside the entry's ten seconds.
      held[0](failure());
      for (let i = 0; i < 10; i++) await settle();
      assert.ok(!host._messages.some(m => m.type === 'NETWORK_THROTTLE'), 'the entry waits for the other question');
      mock.timers.tick(3 * 1000);
      asked.release();
      for (let i = 0; i < 10; i++) await settle();
      assert.equal(room.state.currentTrack.videoId, 'bbbbbbbbbbb', 'the refused entry is skipped');
      assert.ok(!host._messages.some(m => m.type === 'NETWORK_THROTTLE'), 'no pause for the network');
      mock.timers.tick(10 * 1000);
      await refused;
    } finally {
      globalThis.fetch = working;
      room.destroy();
    }
  });

  // Two queue tracks of one video: the first one's question hangs, the owner
  // skips to the second, which the player refuses eleven seconds later.
  async function secondTrackPastHungQuestion(room, host, videoId, held) {
    // No refill from the history: it asks YouTube too.
    room.state.autoRefill = false;
    const first = queueTrack(room, `${videoId}-1`, videoId);
    room.state.queue = [first, { ...first, id: `${videoId}-2` }];
    const firstRefusal = room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId, errorCode: 150, trackId: `${videoId}-1` } });
    await settle();
    await room.handleMessage(host, { type: 'NEXT_TRACK' });
    assert.equal(room.state.currentTrack.id, `${videoId}-2`);
    mock.timers.tick(11 * 1000);
    const refused = room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId, errorCode: 150, trackId: `${videoId}-2` } });
    await settle();
    assert.equal(held.length, 2, 'the second track asks for itself past the question that hangs');
    // Wrapped: an async function would wait for a promise it returns.
    return { done: Promise.all([firstRefusal, refused]) };
  }

  it('lets a queue track go by the real answer the question that hung brings while its own one waits', async () => {
    const room = makeRoom();
    const host = owner();
    room.addClient(host);
    const working = globalThis.fetch;
    const held = [];
    try {
      youtube.queueolder1 = { seconds: 240, embeddable: false };
      globalThis.fetch = (url, options) => (isRefusalQuestion(url) ? new Promise(resolve => held.push(resolve)) : working(url, options));
      const { done } = await secondTrackPastHungQuestion(room, host, 'queueolder1', held);
      held[0](await working('https://www.googleapis.com/youtube/v3/videos?id=queueolder1&part=status,contentDetails&key=test-key'));
      for (let i = 0; i < 10; i++) await settle();
      assert.notEqual(room.state.currentTrack?.id, 'queueolder1-2', 'skipped at once');
      held[1](failure());
      await done;
      assert.ok(!host._messages.some(m => m.type === 'NETWORK_THROTTLE'), 'no pause for the network');
    } finally {
      globalThis.fetch = working;
      room.destroy();
    }
  });

  it('lets a queue track go by the real answer the question that hung brings after its own one failed', async () => {
    const room = makeRoom();
    const host = owner();
    room.addClient(host);
    const working = globalThis.fetch;
    const held = [];
    try {
      youtube.queueolder2 = { seconds: 240, embeddable: false };
      globalThis.fetch = (url, options) => (isRefusalQuestion(url) ? new Promise(resolve => held.push(resolve)) : working(url, options));
      const { done } = await secondTrackPastHungQuestion(room, host, 'queueolder2', held);
      held[1](failure());
      for (let i = 0; i < 10; i++) await settle();
      assert.equal(room.state.currentTrack?.id, 'queueolder2-2', 'it waits for the question that hung');
      assert.ok(!host._messages.some(m => m.type === 'NETWORK_THROTTLE'), 'no pause meanwhile');
      mock.timers.tick(20 * 1000);
      held[0](await working('https://www.googleapis.com/youtube/v3/videos?id=queueolder2&part=status,contentDetails&key=test-key'));
      await done;
      assert.notEqual(room.state.currentTrack?.id, 'queueolder2-2', 'skipped by that answer');
      assert.ok(!host._messages.some(m => m.type === 'NETWORK_THROTTLE'), 'no pause for the network');
    } finally {
      globalThis.fetch = working;
      room.destroy();
    }
  });

  it('pauses a queue track only when both questions about its video failed', async () => {
    const room = makeRoom();
    const host = owner();
    room.addClient(host);
    const working = globalThis.fetch;
    const held = [];
    try {
      globalThis.fetch = (url, options) => (isRefusalQuestion(url) ? new Promise(resolve => held.push(resolve)) : working(url, options));
      const { done } = await secondTrackPastHungQuestion(room, host, 'queueolder3', held);
      held[1](failure());
      for (let i = 0; i < 10; i++) await settle();
      assert.ok(!host._messages.some(m => m.type === 'NETWORK_THROTTLE'), 'no pause after one failure');
      held[0](failure());
      await done;
      assert.equal(host._messages.filter(m => m.type === 'NETWORK_THROTTLE').length, 1, 'a pause after both');
      assert.equal(room.state.isPlaying, false);
    } finally {
      globalThis.fetch = working;
      room.destroy();
    }
  });

  // The owner skips to a third track of the video, which the player refuses
  // at once.
  async function refuseThirdTrack(room, host, videoId) {
    room.state.queue = [...room.state.queue, { ...room.state.currentTrack, id: `${videoId}-3` }];
    await room.handleMessage(host, { type: 'NEXT_TRACK' });
    assert.equal(room.state.currentTrack.id, `${videoId}-3`);
    const refused = room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId, errorCode: 150, trackId: `${videoId}-3` } });
    await settle();
    // Wrapped: an async function would wait for a promise it returns.
    return { refused };
  }

  it('lets a third queue track of a video go by the answer the question that hung brings when the question it joined fails', async () => {
    const room = makeRoom();
    const host = owner();
    room.addClient(host);
    const working = globalThis.fetch;
    const held = [];
    try {
      youtube.queuethird1 = { seconds: 240, embeddable: false };
      globalThis.fetch = (url, options) => (isRefusalQuestion(url) ? new Promise(resolve => held.push(resolve)) : working(url, options));
      const { done } = await secondTrackPastHungQuestion(room, host, 'queuethird1', held);
      const third = await refuseThirdTrack(room, host, 'queuethird1');
      assert.equal(held.length, 2, 'it joins the young question');
      held[1](failure());
      for (let i = 0; i < 10; i++) await settle();
      assert.equal(room.state.currentTrack?.id, 'queuethird1-3', 'it waits for the question that hung');
      assert.ok(!host._messages.some(m => m.type === 'NETWORK_THROTTLE'), 'no pause meanwhile');
      mock.timers.tick(3 * 1000);
      held[0](await working('https://www.googleapis.com/youtube/v3/videos?id=queuethird1&part=status,contentDetails&key=test-key'));
      await Promise.all([done, third.refused]);
      assert.notEqual(room.state.currentTrack?.id, 'queuethird1-3', 'skipped by that answer');
      assert.ok(!host._messages.some(m => m.type === 'NETWORK_THROTTLE'), 'no pause for the network');
    } finally {
      globalThis.fetch = working;
      room.destroy();
    }
  });

  it('lets a third queue track of a video go by the answer the question that hung brings after a younger question failed', async () => {
    const room = makeRoom();
    const host = owner();
    room.addClient(host);
    const working = globalThis.fetch;
    const held = [];
    try {
      youtube.queuethird2 = { seconds: 240, embeddable: false };
      globalThis.fetch = (url, options) => (isRefusalQuestion(url) ? new Promise(resolve => held.push(resolve)) : working(url, options));
      const { done } = await secondTrackPastHungQuestion(room, host, 'queuethird2', held);
      held[1](failure());
      for (let i = 0; i < 10; i++) await settle();
      const third = await refuseThirdTrack(room, host, 'queuethird2');
      assert.equal(held.length, 3, 'it asks for itself past the question that hangs');
      for (let i = 0; i < 10; i++) await settle();
      assert.ok(!host._messages.some(m => m.type === 'NETWORK_THROTTLE'), 'no pause for the failure at hand');
      held[0](await working('https://www.googleapis.com/youtube/v3/videos?id=queuethird2&part=status,contentDetails&key=test-key'));
      await Promise.all([done, third.refused]);
      assert.notEqual(room.state.currentTrack?.id, 'queuethird2-3', 'skipped by that answer');
      assert.ok(!host._messages.some(m => m.type === 'NETWORK_THROTTLE'), 'no pause for the network');
      held[2](failure());
      for (let i = 0; i < 5; i++) await settle();
    } finally {
      globalThis.fetch = working;
      room.destroy();
    }
  });

  it('lets a block entry that plays its video again go by the answer the question that hung brings when the question it joined fails', async () => {
    const room = makeRoom();
    const host = owner();
    room.addClient(host);
    const working = globalThis.fetch;
    try {
      // The block plays one video twice in a row: its first three seconds,
      // then the rest from the tenth second on.
      youtube.twicevideo1 = { seconds: 240 };
      await save(room, host, plan([item('twicevideo1', 0, 3), item('twicevideo1', 10, 200), item('bbbbbbbbbbb')]));
      assert.ok(!room.programmeChecks.get('twicevideo1').unverified, 'YouTube checked the entries');
      const held = [];
      globalThis.fetch = (url, options) => (isRefusalQuestion(url) ? new Promise(resolve => held.push(resolve)) : working(url, options));
      // A queue track of the video is refused shortly before the block, and
      // that question hangs.
      mock.timers.tick(30 * MIN - 20 * 1000);
      queueTrack(room, 'queued-twice', 'twicevideo1');
      const queued = room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId: 'twicevideo1', errorCode: 150 } });
      await settle();
      mock.timers.tick(20 * 1000);
      room.tick();
      const firstEntry = room.state.currentTrack.id;
      assert.ok(room.state.currentTrack.programmeId, 'the block plays its first entry');
      useMockedTimeouts();
      mock.timers.tick(500);
      const first = room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId: 'twicevideo1', errorCode: 150 } });
      await settle();
      assert.equal(held.length, 2, 'the first entry asks for itself');
      // The second entry plays the video again and is refused as well.
      mock.timers.tick(2500);
      room.tick();
      assert.notEqual(room.state.currentTrack.id, firstEntry, 'the second entry plays');
      assert.equal(room.state.currentTrack.videoId, 'twicevideo1');
      mock.timers.tick(500);
      const second = room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId: 'twicevideo1', errorCode: 150 } });
      await settle();
      assert.equal(held.length, 2, 'it joins the young question');
      held[1](failure());
      for (let i = 0; i < 10; i++) await settle();
      assert.ok(!host._messages.some(m => m.type === 'NETWORK_THROTTLE'), 'no pause meanwhile');
      // Two seconds later, inside the entry's ten seconds, the question that
      // hung brings YouTube's answer.
      youtube.twicevideo1 = { seconds: 240, embeddable: false };
      mock.timers.tick(2000);
      held[0](await working('https://www.googleapis.com/youtube/v3/videos?id=twicevideo1&part=status,contentDetails&key=test-key'));
      for (let i = 0; i < 10; i++) await settle();
      assert.equal(room.state.currentTrack.videoId, 'bbbbbbbbbbb', 'the second entry is skipped');
      assert.ok(!host._messages.some(m => m.type === 'NETWORK_THROTTLE'), 'no pause for the network');
      mock.timers.tick(10 * 1000);
      await Promise.all([queued, first, second]);
    } finally {
      globalThis.fetch = working;
      room.destroy();
    }
  });
  it('lets a queue track go by a fresh real answer at hand while a question about its video hangs', async () => {
    const room = makeRoom();
    const host = owner();
    room.addClient(host);
    const working = globalThis.fetch;
    let questions = 0;
    try {
      globalThis.fetch = (url, options) => {
        if (isRefusalQuestion(url)) questions += 1;
        return working(url, options);
      };
      // A question about the video hangs for a minute now; an older one brought
      // YouTube's answer after it was asked.
      room.videoStatusQuestions.set('queuefresh1', [{ question: new Promise(() => {}), askedAt: Date.now() - MIN }]);
      room.videoStatusCache.set('queuefresh1', { reason: 'not_embeddable', item: null, checkedAt: Date.now() - 2 * MIN });
      queueTrack(room, 'queued-fresh', 'queuefresh1');
      const refused = room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId: 'queuefresh1', errorCode: 150 } });
      for (let i = 0; i < 5; i++) await settle();
      assert.ok(host._messages.some(m => m.type === 'VIDEO_STATUS' && m.payload.videoId === 'queuefresh1' && m.payload.status === 'not_embeddable'), 'decided at once');
      await refused;
      assert.equal(questions, 0, 'no new question');
      assert.notEqual(room.state.currentTrack?.id, 'queued-fresh', 'the refused track is skipped');
    } finally {
      globalThis.fetch = working;
      room.destroy();
    }
  });

  it('lets a queue track ask anew past a question about its video that hangs', async () => {
    const room = makeRoom();
    const host = owner();
    room.addClient(host);
    const working = globalThis.fetch;
    let questions = 0;
    try {
      youtube.queuehung01 = { seconds: 240, embeddable: false };
      globalThis.fetch = (url, options) => {
        if (isRefusalQuestion(url)) questions += 1;
        return working(url, options);
      };
      room.videoStatusQuestions.set('queuehung01', [{ question: new Promise(() => {}), askedAt: Date.now() - MIN }]);
      queueTrack(room, 'queued-hung2', 'queuehung01');
      const refused = room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId: 'queuehung01', errorCode: 150 } });
      for (let i = 0; i < 5; i++) await settle();
      assert.equal(questions, 1, 'the track asks for itself');
      await refused;
      assert.notEqual(room.state.currentTrack?.id, 'queued-hung2', 'the refused track is skipped');
      assert.ok(!host._messages.some(m => m.type === 'NETWORK_THROTTLE'), 'no pause for the network');
    } finally {
      globalThis.fetch = working;
      room.destroy();
    }
  });

  it('lets a queue track go by a real answer another question brought when its own question fails', async () => {
    const room = makeRoom();
    const host = owner();
    room.addClient(host);
    const working = globalThis.fetch;
    const held = [];
    try {
      globalThis.fetch = (url, options) => (isRefusalQuestion(url) ? new Promise(resolve => held.push(resolve)) : working(url, options));
      room.videoStatusQuestions.set('queuelate01', [{ question: new Promise(() => {}), askedAt: Date.now() - MIN }]);
      queueTrack(room, 'queued-late', 'queuelate01');
      const refused = room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId: 'queuelate01', errorCode: 150 } });
      await settle();
      assert.equal(held.length, 1, 'the track asks for itself');
      // The question that hung brings YouTube's answer, then the track's own one fails.
      room.videoStatusCache.set('queuelate01', { reason: 'not_embeddable', item: null, checkedAt: Date.now() - MIN });
      held[0](failure());
      await refused;
      for (let i = 0; i < 5; i++) await settle();
      assert.notEqual(room.state.currentTrack?.id, 'queued-late', 'the refused track is skipped');
      assert.ok(!host._messages.some(m => m.type === 'NETWORK_THROTTLE'), 'no pause for the network');
    } finally {
      globalThis.fetch = working;
      room.destroy();
    }
  });

  it('forgets a question about a refused video that broke, so the next refusal asks anew', async () => {
    const room = makeRoom();
    const host = owner();
    room.addClient(host);
    const working = globalThis.fetch;
    let questions = 0;
    try {
      youtube.brokenq0001 = { seconds: 240, embeddable: false };
      globalThis.fetch = (url, options) => {
        if (isRefusalQuestion(url)) questions += 1;
        return working(url, options);
      };
      queueTrack(room, 'queued-broken', 'brokenq0001');
      // Writing the answer breaks once.
      room.videoStatusCache.set = () => {
        delete room.videoStatusCache.set;
        throw new Error('cache broke');
      };
      await assert.rejects(room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId: 'brokenq0001', errorCode: 150 } }), /cache broke/);
      for (let i = 0; i < 5; i++) await settle();
      assert.ok(!room.videoStatusQuestions.has('brokenq0001'), 'the broken question is gone');
      await room.handleMessage(host, { type: 'PLAYBACK_ERROR', payload: { videoId: 'brokenq0001', errorCode: 150 } });
      for (let i = 0; i < 5; i++) await settle();
      assert.equal(questions, 2, 'the next refusal asks anew');
      assert.ok(host._messages.some(m => m.type === 'VIDEO_STATUS' && m.payload.videoId === 'brokenq0001' && m.payload.status === 'not_embeddable'));
    } finally {
      globalThis.fetch = working;
      room.destroy();
    }
  });

  it('renews old answers shortly before the start, also after a save that asked YouTube nothing', async () => {
    mock.timers.reset();
    mock.timers.enable({ apis: ['Date'], now: T0 - 5 * 60 * MIN });
    youtube.ttttttttttt = { seconds: 240, title: 'Stays' };
    youtube.xxxxxxxxxxx = { seconds: 240, title: 'Goes private' };
    const room = makeRoom();
    try {
      await save(room, owner(), plan([item('ttttttttttt'), item('xxxxxxxxxxx')]));
      const first = apiCalls.length;
      youtube.xxxxxxxxxxx = { seconds: 240, title: 'Goes private', privacy: 'private' };
      mock.timers.tick(5 * 60 * MIN - 25 * MIN); // 25 minutes before the start
      await save(room, owner(), plan([item('ttttttttttt'), item('xxxxxxxxxxx')], { title: 'Umbenannt' }));
      assert.equal(apiCalls.length, first, 'a new title asks nothing');
      for (let second = 0; second < 25 * 60; second += 30) {
        mock.timers.tick(30 * 1000);
        room.tick();
        await settle();
      }
      mock.timers.tick(5 * 1000);
      room.tick();
      for (let i = 0; i < 5; i++) await settle();
      assert.ok(apiCalls.length > first, 'asked again before the start');
      assert.notEqual(room.programmeChecks.get('xxxxxxxxxxx').status, 'ok');
      assert.deepEqual(room.programme.lengths, [240, 0], 'the private video is left out');
    } finally {
      room.destroy();
    }
  });

  it('renews old answers before the start also while the owner keeps saving', async () => {
    mock.timers.reset();
    mock.timers.enable({ apis: ['Date'], now: T0 - 5 * 60 * MIN });
    youtube.keepssaved1 = { seconds: 240, title: 'Stays' };
    youtube.turnsprivat = { seconds: 240, title: 'Goes private' };
    const room = makeRoom();
    const host = owner();
    try {
      await save(room, host, plan([item('keepssaved1'), item('turnsprivat')]));
      youtube.turnsprivat = { seconds: 240, title: 'Goes private', privacy: 'private' };
      mock.timers.tick(5 * 60 * MIN - 11 * MIN); // 11 minutes before the start
      let sinceSave = 0;
      let saves = 0;
      while (Date.now() < T0 + 5 * 1000) {
        mock.timers.tick(5 * 1000);
        sinceSave += 5;
        if (sinceSave >= 50 && Date.now() < T0) {
          sinceSave = 0;
          saves += 1;
          await save(room, host, plan([item('keepssaved1'), item('turnsprivat')], { title: `Fassung ${saves}` }));
        }
        room.tick();
        await settle();
      }
      for (let i = 0; i < 5; i++) await settle();
      assert.ok(saves >= 12, 'a save every 50 s');
      assert.deepEqual(room.programme.lengths, [240, 0], 'the private video is left out');
    } finally {
      room.destroy();
    }
  });

  it('ranks a title the Auto-DJ adds during a block with the others', async () => {
    youtube.yyyyyyyyyyy = { seconds: 900, title: 'Langer Mix' };
    youtube.autodjpick1 = { seconds: 200, title: 'Alter Song' };
    youtube.guestpick01 = { seconds: 200, title: 'Gastwunsch' };
    const room = makeRoom();
    // Played earlier in this session: the history keeps the times of that play.
    room.state.history = [{ id: 'h-1', videoId: 'autodjpick1', title: 'Alter Song', artist: 'X', duration: 200, startedAt: Date.now() - 10 * MIN, playedAt: Date.now() - 7 * MIN, score: 0, voters: {} }];
    room.state.autoRefill = true;
    try {
      await save(room, owner(), plan([item('yyyyyyyyyyy')]));
      mock.timers.tick(30 * MIN + 5 * 1000);
      room.tick();
      assert.equal(room.isProgrammePlaying(), true);
      const visitor = guest();
      room.addClient(visitor); // the queue is empty: the Auto-DJ fills it
      for (let i = 0; i < 20; i++) await settle();
      assert.equal(room.state.queue[0] && room.state.queue[0].videoId, 'autodjpick1');
      assert.equal(room.state.queue[0].startedAt, undefined, 'no start time from its earlier play');

      mock.timers.tick(6 * MIN); // the last ten minutes of the block
      room.tick();
      await room.handleMessage(visitor, { type: 'SUGGEST_SONG', payload: { query: 'https://youtu.be/guestpick01' } });
      for (let i = 0; i < 20; i++) await settle();
      mock.timers.tick(10 * MIN); // the block is over
      room.tick();
      assert.equal(room.state.currentTrack.videoId, 'guestpick01', 'the guest\'s title before the Auto-DJ\'s');
    } finally {
      room.destroy();
    }
  });

  // A block over an empty queue, which the Auto-DJ fills once the block is
  // over. `during` acts while the block runs, `filling` while YouTube is asked.
  async function autoDjAfterBlock(during, filling = async () => {}) {
    youtube.blockalone1 = { seconds: 120, title: 'Programm' };
    youtube.autodjpick2 = { seconds: 200, title: 'Alter Song' };
    const room = makeRoom();
    const host = owner();
    room.addClient(host);
    room.state.history = [{ id: 'h-1', videoId: 'autodjpick2', title: 'Alter Song', artist: 'X', duration: 200, score: 0, voters: {} }];
    room.state.autoRefill = true;
    await save(room, host, plan([item('blockalone1')], { startsAt: Date.now() + 30 * MIN }));
    mock.timers.tick(30 * MIN + 5 * 1000);
    room.tick();
    assert.equal(room.isProgrammePlaying(), true);
    assert.equal(room.state.queue.length, 0);
    await during(room, host);
    mock.timers.tick(3 * MIN);
    room.tick();
    await filling(room, host);
    for (let i = 0; i < 20; i++) await settle();
    assert.equal(room.state.currentTrack && room.state.currentTrack.videoId, 'autodjpick2', 'the Auto-DJ filled the queue');
    return room;
  }

  it('leaves a paused room paused when the Auto-DJ fills the queue after the block', async () => {
    const pause = (room, host) => room.handleMessage(host, { type: 'PLAY_PAUSE', payload: false });
    const played = await autoDjAfterBlock(async () => {});
    assert.equal(played.state.isPlaying, true, 'a room that plays goes on');
    played.destroy();
    const paused = await autoDjAfterBlock(pause);
    assert.equal(paused.state.isPlaying, false, 'the pause of the host holds');
    paused.destroy();
    const resumed = await autoDjAfterBlock(pause, (room, host) => room.handleMessage(host, { type: 'PLAY_PAUSE', payload: true }));
    assert.equal(resumed.state.isPlaying, true, 'Play pressed while the queue fills counts');
    resumed.destroy();
    // Someone joins just before the block ends: the Auto-DJ asks YouTube
    // already, and the answer comes when the block is over.
    const early = await autoDjAfterBlock(async (room, host) => {
      await pause(room, host);
      room.addClient(guest());
    }, async (room) => {
      assert.equal(room.isProgrammePlaying(), false);
      assert.equal(room.state.isRefilling, true);
    });
    assert.equal(early.state.isPlaying, false, 'the pause holds for a fill begun during the block');
    early.destroy();
  });

  it('leaves a paused room paused when a guest\'s title is the first after the block', async () => {
    youtube.blockalone1 = { seconds: 120, title: 'Programm' };
    youtube.guestwish01 = { seconds: 200, title: 'Gastwunsch' };
    youtube.guestwish02 = { seconds: 200, title: 'Noch einer' };
    const suggest = async (room, ws, videoId) => {
      await room.handleMessage(ws, { type: 'SUGGEST_SONG', payload: { query: `https://youtu.be/${videoId}` } });
      for (let i = 0; i < 5; i++) await settle();
    };
    for (const paused of [false, true]) {
      for (const suggestionMode of ['auto', 'manual']) {
        const room = makeRoom();
        const host = owner();
        room.addClient(host);
        room.state.suggestionMode = suggestionMode;
        room.state.autoRefill = false;
        try {
          await save(room, host, plan([item('blockalone1')], { startsAt: Date.now() + 30 * MIN }));
          mock.timers.tick(30 * MIN + 5 * 1000);
          room.tick();
          assert.equal(room.isProgrammePlaying(), true);
          if (paused) await room.handleMessage(host, { type: 'PLAY_PAUSE', payload: false });
          mock.timers.tick(3 * MIN);
          room.tick();
          assert.equal(room.state.currentTrack, null, 'nothing waits');
          await suggest(room, guest(), 'guestwish01');
          if (suggestionMode === 'manual') {
            const [asked] = room.state.pendingSuggestions;
            await room.handleMessage(host, { type: 'APPROVE_SUGGESTION', payload: { trackId: asked.id } });
          }
          assert.equal(room.state.currentTrack.videoId, 'guestwish01');
          assert.equal(room.state.isPlaying, !paused);
          if (!paused) continue;
          await room.handleMessage(host, { type: 'PLAY_PAUSE', payload: true });
          assert.equal(room.state.isPlaying, true, 'Play starts it');
          // From there on an empty room starts with its next title, as ever.
          await room.handleMessage(host, { type: 'NEXT_TRACK', payload: { trackId: room.state.currentTrack.id } });
          assert.equal(room.state.currentTrack, null);
          await suggest(room, host, 'guestwish02');
          assert.equal(room.state.currentTrack.videoId, 'guestwish02');
          assert.equal(room.state.isPlaying, true);
        } finally {
          room.destroy();
        }
      }
    }
  });

  it('keeps that pause when the room is unloaded or the server restarts before the next track', async () => {
    youtube.blockalone1 = { seconds: 120, title: 'Programm' };
    youtube.guestwish01 = { seconds: 200, title: 'Gastwunsch' };
    for (const paused of [false, true]) {
      const room = makeRoom();
      const host = owner();
      room.addClient(host);
      room.state.autoRefill = false;
      await save(room, host, plan([item('blockalone1')], { startsAt: Date.now() + 30 * MIN }));
      mock.timers.tick(30 * MIN + 5 * 1000);
      room.tick();
      if (paused) await room.handleMessage(host, { type: 'PLAY_PAUSE', payload: false });
      mock.timers.tick(3 * MIN);
      room.tick();
      assert.equal(room.state.currentTrack, null, 'nothing waits');
      room.destroy();
      const again = new Room(room.id, room.name, 'test-key', { owner_id: 'owner-1', is_public: 0, provider: 'youtube' });
      try {
        const viewer = guest();
        again.addClient(viewer);
        assert.ok(!JSON.stringify(viewer._messages).includes('nextTrackWaits'), 'viewers get no word of it');
        await again.handleMessage(viewer, { type: 'SUGGEST_SONG', payload: { query: 'https://youtu.be/guestwish01' } });
        for (let i = 0; i < 5; i++) await settle();
        assert.equal(again.state.currentTrack.videoId, 'guestwish01');
        assert.equal(again.state.isPlaying, !paused, paused ? 'the pause of the host holds' : 'an empty room starts with its next title');
      } finally {
        again.destroy();
      }
    }
  });

  it('asks YouTube nothing and fixes no lengths for a block past the 28 days', async () => {
    youtube.oldblock001 = { seconds: 240, title: 'Old block' };
    const room = makeRoom();
    await save(room, owner(), plan([item('oldblock001')]));
    mock.timers.tick(30 * MIN + 10 * 1000);
    room.tick();
    room.destroy();
    assert.ok(db.getRoomProgramme(room.id).lengths_json);

    mock.timers.tick(29 * 24 * 60 * MIN);
    db.cleanupPastProgrammes();
    assert.equal(db.getRoomProgramme(room.id).lengths_json, null);

    const calls = apiCalls.length;
    const again = new Room(room.id, room.name, 'test-key', { owner_id: 'owner-1', is_public: 0, provider: 'youtube' });
    try {
      for (let i = 0; i < 5; i++) await settle();
      again.tick();
      assert.equal(apiCalls.length, calls, 'no question to YouTube');
      assert.equal(db.getRoomProgramme(room.id).lengths_json, null, 'the lengths stay cleared');
      assert.equal(again.state.programme.phase, 'ended');
    } finally {
      again.destroy();
    }
  });

  it('starts on time while a check that only renews answers is on its way', async () => {
    mock.timers.reset();
    mock.timers.enable({ apis: ['Date'], now: T0 - 40 * MIN });
    youtube.freshstart1 = { seconds: 240, title: 'On time' };
    const room = makeRoom();
    const working = globalThis.fetch;
    let release = null;
    try {
      await save(room, owner(), plan([item('freshstart1')]));
      // YouTube is slow from now on.
      globalThis.fetch = (url, options) => new Promise(resolve => { release = () => resolve(working(url, options)); });
      mock.timers.tick(30 * MIN + 1000); // ten minutes before the start the answer is over half an hour old
      room.tick();
      await settle();
      assert.equal(room.programmeChecking, true, 'the renewal waits for YouTube');
      mock.timers.tick(10 * MIN); // the start passes meanwhile
      room.tick();
      assert.equal(room.isProgrammePlaying(), true, 'the block starts on time');
      assert.equal(room.state.currentTrack.videoId, 'freshstart1');
    } finally {
      globalThis.fetch = working;
      if (release) release();
      for (let i = 0; i < 5; i++) await settle();
      room.destroy();
    }
  });

  it('sends guests only the entries that play, not why the others cannot', async () => {
    const room = makeRoom();
    const host = owner();
    const visitor = guest();
    room.addClient(host);
    room.addClient(visitor);
    await save(room, host, plan([item('aaaaaaaaaaa'), item('rrrrrrrrrrr'), item('nnnnnnnnnnn'), item('bbbbbbbbbbb')]));
    mock.timers.tick(30 * MIN + 4 * MIN + 10 * 1000);
    room.tick();
    assert.equal(room.state.currentTrack.videoId, 'bbbbbbbbbbb');

    const lastProgramme = (ws) => {
      const sent = ws._messages.filter(m => (m.type === 'state' || m.type === 'state_delta') && m.payload.programme);
      return sent[sent.length - 1].payload.programme;
    };
    const seen = lastProgramme(visitor);
    assert.deepEqual(seen.items.map(i => i.videoId), ['aaaaaaaaaaa', 'bbbbbbbbbbb']);
    assert.equal(seen.items[seen.current].videoId, 'bbbbbbbbbbb', 'current counts among the entries that play');
    const everything = JSON.stringify(visitor._messages);
    assert.ok(!everything.includes('region_blocked') && !everything.includes('rrrrrrrrrrr'), 'nothing about the blocked video');

    const planned = lastProgramme(host);
    assert.deepEqual(planned.items.map(i => i.status), ['ok', 'region_blocked', 'not_embeddable', 'ok']);
    assert.equal(planned.items[planned.current].videoId, 'bbbbbbbbbbb');
    room.destroy();
  });
});
