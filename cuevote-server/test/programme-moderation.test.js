// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// A programme and moderation in one channel. While a list block plays, the
// head of the queue is not what plays: the block interrupted it, and it waits
// for the end. Somebody banned, or taken out by the owner, leaves with it.
// And a channel the operator closes stops its block.

require('./helpers/no-network');
const { describe, it, before, after, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');

const SECOND = 1000;
const MIN = 60 * SECOND;
const T0 = Date.UTC(2026, 11, 5, 19, 0, 0);
const OWNER = 'owner-1';
const VIDEO = 'aaaaaaaaaaa';

describe('a programme and moderation in one channel', () => {
  const rooms = new Map();
  const clients = new Set();
  let db;
  let Room;
  let moderation;
  let raw;
  let dir;
  let cwd;
  let realFetch;
  let count = 0;

  const socket = (id) => {
    const heard = [];
    const ws = { id: `ws-${clients.size}`, readyState: 1, user: { id, name: `Person ${id}` }, country: 'nl', heard, send: (data) => heard.push(JSON.parse(data)), close() { this.readyState = 3; } };
    clients.add(ws);
    return ws;
  };
  const wake = (id) => {
    const room = new Room(id, 'Quiz night', 'test-key', db.getRoom(id));
    rooms.set(id, room);
    return room;
  };
  const song = (id, suggestedBy, extra = {}) => ({
    id, videoId: `${id}-video`.padEnd(11, '0').slice(0, 11), title: `Song ${id}`, artist: 'Artist', thumbnail: '', duration: 200,
    score: 0, voters: {}, suggestedBy, suggestedByUsername: `Person ${suggestedBy}`, fetched_at: Math.floor(T0 / 1000), ...extra,
  });
  // Each test has somebody of its own to shut out.
  const somebody = () => {
    count += 1;
    const id = `person-${count}`;
    db.upsertUser({ id, email: `${id}@example.test`, name: `Person ${id}`, picture: '' });
    return id;
  };

  // A channel in the middle of its block. `person` suggested the song it
  // interrupted; the owner's waits behind that. `watching` are there before.
  const duringBlock = async (person, voters = {}, watching = []) => {
    const id = `quiz-${count}`;
    db.createRoom({ id, name: 'Quiz night', description: '', owner_id: OWNER, color: 'x', is_public: 0, password: null, provider: 'youtube' });
    const room = wake(id);
    const interrupted = song('theirs', person, { startedAt: Date.now(), voters, score: Object.keys(voters).length });
    room.state.queue = [interrupted, song('other', OWNER)];
    // YouTube was asked about both when they were suggested.
    for (const { videoId, title } of room.state.queue) db.upsertVideo({ id: videoId, title, artist: 'Artist', thumbnail: '', duration: 200, category_id: '10', language: null });
    room.state.currentTrack = interrupted;
    room.state.isPlaying = true;
    for (const ws of watching) room.addClient(ws);
    await room.handleMessage(socket(OWNER), { type: 'PROGRAMME_SAVE', payload: { title: 'Quiz', startsAt: T0, items: [{ videoId: VIDEO, start: 0, end: null }] } });
    for (let i = 0; i < 5; i++) await new Promise(setImmediate);
    mock.timers.tick(5 * MIN + 10 * SECOND);
    room.tick();
    assert.equal(room.isProgrammePlaying(), true);
    assert.deepEqual(room.state.queue.map((track) => track.id), ['theirs', 'other']);
    return room;
  };
  const afterBlock = (room) => {
    mock.timers.tick(4 * MIN);
    room.tick();
    assert.equal(room.isProgrammePlaying(), false);
    return room.state.currentTrack && room.state.currentTrack.id;
  };

  before(() => {
    cwd = process.cwd();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cuevote-programme-moderation-'));
    process.chdir(dir); // db.js opens ./cuevote.db
    db = require('../db');
    Room = require('../Room');
    moderation = require('../moderation');
    moderation.init({ rooms, clients });
    raw = new Database(path.join(dir, 'cuevote.db'));
    db.upsertUser({ id: OWNER, email: `${OWNER}@example.test`, name: 'Owner', picture: '' });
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
    raw.close();
    process.chdir(cwd);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('plays the song it interrupted again after the block', async () => {
    assert.equal(afterBlock(await duringBlock(somebody())), 'theirs');
  });

  for (const [how, shutOut] of [
    ['is banned', (room, person) => assert.equal(moderation.banUser(person, { reason: 'spam' }).removedEntries, 1)],
    ['is taken out by the owner', (room) => room.handleRemoveParticipant(socket(OWNER), { trackId: 'theirs' })],
  ]) {
    it(`does not bring back the song it interrupted when its suggester ${how} meanwhile`, async () => {
      const person = somebody();
      const room = await duringBlock(person);
      shutOut(room, person);
      assert.equal(room.isProgrammePlaying(), true, 'the block goes on');
      assert.deepEqual(room.state.queue.map((track) => track.id), ['other']);
      assert.equal(afterBlock(room), 'other');
    });
  }

  it('takes their vote on the song it interrupted back as well, and that song keeps its place', async () => {
    const [host, voter] = [somebody(), somebody()];
    const room = await duringBlock(host, { [voter]: 'up' });
    moderation.banUser(voter, { reason: 'spam' });
    assert.deepEqual(room.state.queue.map(({ id, score, voters }) => [id, score, voters]), [['theirs', 0, {}], ['other', 0, {}]]);
    assert.equal(afterBlock(room), 'theirs');
  });

  it('hides the song it interrupted from whoever blocks its suggester, until that song plays again', async () => {
    const person = somebody();
    const [blocker, other] = [socket(somebody()), socket(somebody())];
    moderation.setSocketBlocks(blocker, [person]);
    // What a page holds: the last whole state and every change after it.
    const held = (ws) => ws.heard.filter(({ type }) => ['state', 'state_delta'].includes(type)).reduce((state, { type, payload }) => (type === 'state' ? payload : { ...state, ...payload }), {});
    const queue = (ws) => held(ws).queue.map((track) => track.id);

    const room = await duringBlock(person, {}, [blocker, other]);
    room.flushBroadcast();
    assert.equal(held(blocker).currentTrack.videoId, VIDEO);
    assert.deepEqual([queue(blocker), queue(other)], [['other'], ['theirs', 'other']]);
    // Somebody who comes in the middle of it, and any change after that.
    const late = socket(somebody());
    moderation.setSocketBlocks(late, [person]);
    room.addClient(late);
    assert.deepEqual(queue(late), ['other']);
    room.updateState({ queue: [...room.state.queue] });
    room.flushBroadcast();
    assert.deepEqual([queue(blocker), queue(late), queue(other)], [['other'], ['other'], ['theirs', 'other']]);

    assert.equal(afterBlock(room), 'theirs');
    room.flushBroadcast();
    for (const ws of [blocker, late]) {
      assert.deepEqual([held(ws).currentTrack.id, held(ws).currentTrack.hiddenSuggester, queue(ws)], ['theirs', true, ['theirs', 'other']]);
      assert.ok(!JSON.stringify(ws.heard).includes(`Person ${person}`));
    }
    assert.equal(held(other).currentTrack.suggestedByUsername, `Person ${person}`);
  });

  for (const [how, ban] of [
    ['while the channel sleeps', (person) => moderation.banUser(person, { reason: 'spam' })],
    ['that a state saved before does not know of', (person, id) => {
      const saved = raw.prepare('SELECT state_json FROM room_state WHERE room_id = ?').pluck().get(id);
      moderation.banUser(person, { reason: 'spam' });
      raw.prepare('UPDATE room_state SET state_json = ? WHERE room_id = ?').run(saved, id);
    }],
  ]) {
    it(`does not bring it back after a ban ${how}`, async () => {
      const person = somebody();
      const { id } = await duringBlock(person);
      rooms.get(id).destroy();
      rooms.delete(id);
      ban(person, id);
      const room = wake(id);
      for (let i = 0; i < 5; i++) await new Promise(setImmediate);
      room.tick();
      assert.equal(room.isProgrammePlaying(), true);
      assert.deepEqual(room.state.queue.map((track) => track.id), ['other']);
      assert.equal(afterBlock(room), 'other');
    });
  }

  it('stops in a channel the operator closes, and is where the clock is once it opens again', async () => {
    const room = await duringBlock(somebody());
    const people = [socket(OWNER), socket(somebody())];
    for (const ws of people) room.addClient(ws);
    for (const ws of people) ws.heard.length = 0;

    room.closeForAll();
    rooms.delete(room.id);
    mock.timers.tick(MIN);
    room.tick();
    for (const ws of people) assert.deepEqual(ws.heard.map(({ type, code }) => [type, code]), [['error', 'ROOM_CLOSED']]);
    assert.equal(room.interval._destroyed, true, 'nothing moves the block on');

    const again = wake(room.id);
    for (let i = 0; i < 5; i++) await new Promise(setImmediate);
    again.tick();
    assert.equal(again.state.currentTrack.videoId, VIDEO);
    assert.equal(again.currentPosition(), 70);
  });
});
