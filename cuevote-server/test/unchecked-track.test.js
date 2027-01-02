// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// YouTube has to be asked about a video before it plays: whether it is made
// for kids, has an age limit, or may play here at all (video-rules.js). A
// current track nobody has asked about yet waits for the answer: saved before
// that, or for longer than an answer counts (Room.waitsForCheck). Until then
// it plays for nobody, and nobody is told of it.

require('./helpers/no-network');
const { describe, it, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Database = require('better-sqlite3');
const { programmeToRow } = require('../programme');
const { makeWorkDir } = require('./helpers/server');

const OWNER = { id: 'owner-sub', email: 'owner@example.test', name: 'Room Owner', picture: '' };
const GUEST = { id: 'guest:0a1b2c3d', name: 'Guest AB12', guestTag: 'AB12', isGuest: true };
const MINUTE = 60;

const PLAYS = { status: { embeddable: true, madeForKids: false }, contentDetails: { duration: 'PT3M', contentRating: {} } };
const FOR_KIDS = { ...PLAYS, status: { embeddable: true, madeForKids: true } };

const videoId = (n) => `vid${String(n).padStart(8, '0')}`;
const number = (track) => track && Number(track.videoId.slice(3));
const numbers = (tracks) => tracks.map(number);
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const track = (n, more) => ({
  id: `s-${n}`, videoId: videoId(n), title: `Song ${n}`, artist: 'Artist', thumbnail: '', duration: 200, score: 0, voters: {},
  suggestedBy: 'auto-dj', fetched_at: Math.floor(Date.now() / 1000), playedAt: Date.now(), suggestedAt: Date.now(), ...more,
});
const tracks = (...ns) => ns.map((n) => track(n));

describe('a current track that nobody has asked YouTube about', () => {
  const cwd = process.cwd();
  let dir;
  let db;
  let dbAsync;
  let raw; // a second connection: db.js exposes no SQL
  let Room;
  let rooms = [];
  let count = 0;

  let youtube; // what YouTube has: videoId → item. Any other video is gone.
  let isDown; // it gives no answer
  let asked; // the ids of every question to it
  let held; // the questions it has not answered yet, if it takes its time
  const realFetch = globalThis.fetch;

  before(() => {
    dir = makeWorkDir();
    process.chdir(dir); // db.js and the worker open ./cuevote.db
    db = require('../db');
    dbAsync = require('../db-async');
    Room = require('../Room');
    raw = new Database('cuevote.db');
    db.upsertUser(OWNER);
  });

  beforeEach((t) => {
    youtube = Object.fromEntries(range(1, 200).map((n) => [videoId(n), PLAYS]));
    isDown = false;
    asked = [];
    held = null;
    raw.exec('DELETE FROM room_history; DELETE FROM videos');
    globalThis.fetch = async (url) => {
      const ids = new URL(url).searchParams.get('id').split(',');
      asked.push(ids);
      if (held) await new Promise((resolve) => held.push(resolve));
      if (isDown) return { ok: false, status: 503, text: async () => 'down' };
      const items = ids.filter((id) => youtube[id]).map((id) => ({
        id, ...youtube[id], snippet: { title: `Title ${id}`, channelTitle: 'Artist', categoryId: '10', liveBroadcastContent: 'none', thumbnails: {} },
      }));
      return { ok: true, status: 200, json: async () => ({ items }) };
    };
    t.mock?.timers.reset();
  });

  afterEach(() => {
    for (const room of rooms) room.destroy();
    rooms = [];
  });

  after(() => {
    globalThis.fetch = realFetch;
    dbAsync.shutdown();
    raw.close();
    process.chdir(cwd);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // YouTube was asked about these a while ago.
  const lookedAt = (...ns) => { for (const n of ns) db.upsertVideo({ id: videoId(n), title: `Song ${n}`, artist: 'Artist', thumbnail: '', duration: 200, category_id: '10', language: null }); };

  // A room as index.js loads it when somebody joins, with what was saved of it.
  // Its time goes on only with `seconds`.
  function load(t, { saved = {}, library = [], apiKey = 'test-key', programme = null, autoRefill = false, ...row } = {}) {
    t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'], now: Date.now() });
    const id = `unchecked-${++count}`;
    db.createRoom({ id, name: id, description: 'test', owner_id: OWNER.id, color: 'from-gray-700 to-black', is_public: 1, password: null, ...row });
    for (const n of library) db.addToRoomHistory(id, track(n));
    db.saveRoomState(id, { queue: [], currentTrack: null, pendingSuggestions: [], progress: 0, isPlaying: true, ...saved });
    if (programme) db.saveRoomProgramme(programmeToRow(id, { id: 'p1', title: 'Block', endedAt: null, region: null, lengths: null, ...programme }));
    const info = db.getRoom(id);
    const room = new Room(info.id, info.name, apiKey, info);
    room.state.autoRefill = autoRefill;
    rooms.push(room);
    return room;
  }

  const settled = async () => { for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve)); };
  // The room's time goes on, second by second, and what is asked is answered.
  async function seconds(t, n) {
    await settled();
    for (let i = 0; i < n; i++) {
      t.mock.timers.tick(1000);
      await settled();
    }
  }
  const answer = async () => {
    for (const resolve of held.splice(0)) resolve();
    await settled();
  };

  function join(room, user = OWNER) {
    const sent = [];
    const ws = { readyState: 1, user: user && { ...user }, bufferedAmount: 0, send(data) { sent.push(JSON.parse(data)); }, sent };
    room.addClient(ws);
    return ws;
  }
  // What a page has after all it was sent, as WebSocketProvider puts it together.
  function page({ sent }) {
    const state = {};
    for (const { type, payload } of sent) {
      if (type === 'state' || type === 'state_delta') Object.assign(state, payload);
      if (type === 'progress') state.progress = payload;
    }
    return state;
  }
  const NOTHING = [null, false, 0];
  const plays = (ws) => {
    const { currentTrack, isPlaying, progress } = page(ws);
    return [number(currentTrack), isPlaying, progress];
  };
  // The current tracks a page has been told of, one after the other.
  const told = ({ sent }) => sent.flatMap(({ type, payload }) => (type.startsWith('state') && 'currentTrack' in payload ? [number(payload.currentTrack)] : []))
    .filter((n, i, all) => i === 0 || n !== all[i - 1]);
  const serverHas = ({ state }) => [number(state.currentTrack), numbers(state.queue), state.isPlaying, state.progress];

  it('plays for nobody until YouTube says that it may, however many join, and then for all from where it was saved', async (t) => {
    const room = load(t, { saved: { currentTrack: track(1), queue: tracks(1, 2), progress: 30 } });
    held = [];
    const people = [OWNER, GUEST, null].map((user) => join(room, user));
    await seconds(t, 5);
    people.push(join(room, GUEST));
    for (const ws of people) {
      assert.deepEqual(plays(ws), NOTHING);
      assert.deepEqual(numbers(page(ws).queue), [1, 2], 'it is still the first one in the queue');
    }
    assert.deepEqual(asked, [[videoId(1), videoId(2)]]);
    assert.deepEqual(serverHas(room), [1, [1, 2], true, 30]);

    await answer();
    await seconds(t, 1);
    for (const ws of people) assert.deepEqual([plays(ws), told(ws)], [[1, true, 31], [null, 1]]);
    await seconds(t, 10);
    for (const ws of people) assert.deepEqual([plays(ws), told(ws)], [[1, true, 41], [null, 1]]);
    assert.equal(asked.length, 1);
    assert.deepEqual(plays(join(room)), [1, true, 41]);
  });

  it('stands where it was saved when the room is paused', async (t) => {
    const room = load(t, { saved: { currentTrack: track(1), queue: tracks(1), progress: 30, isPlaying: false } });
    held = [];
    const ws = join(room);
    await seconds(t, 3);
    assert.deepEqual(plays(ws), NOTHING);
    await answer();
    await seconds(t, 3);
    assert.deepEqual(plays(ws), [1, false, 30]);
    room.setPlayingByHand(true);
    await seconds(t, 2);
    assert.deepEqual([plays(ws)[1], room.state.progress], [true, 32]);
  });

  it('does what the host says meanwhile once the answer is there', async (t) => {
    const room = load(t, { saved: { currentTrack: track(1), queue: tracks(1), progress: 30 } });
    held = [];
    const ws = join(room);
    await seconds(t, 8);
    room.setPlayingByHand(false);
    await seconds(t, 1);
    assert.deepEqual(plays(ws), NOTHING);
    await answer();
    await seconds(t, 1);
    assert.deepEqual(plays(ws), [1, false, 30]);
  });

  it('is saved as it is meanwhile, for after a restart', async (t) => {
    const room = load(t, { saved: { currentTrack: track(1), queue: tracks(1, 2), progress: 30 } });
    held = [];
    join(room);
    await seconds(t, 3);
    room.saveState();
    const { currentTrack, queue, progress, isPlaying } = db.loadRoomState(room.id);
    assert.deepEqual([number(currentTrack), numbers(queue), progress, isPlaying], [1, [1, 2], 30, true]);
  });

  describe('gives way to the first one that may play', () => {
    const refusals = { 'is made for kids': FOR_KIDS, 'is gone': undefined };
    for (const [what, item] of Object.entries(refusals)) {
      for (const isPlaying of [true, false]) {
        it(`when it ${what}, in a ${isPlaying ? 'playing' : 'paused'} room`, async (t) => {
          youtube[videoId(1)] = youtube[videoId(2)] = item;
          const room = load(t, { saved: { currentTrack: track(1), queue: tracks(1, 2, 3, 4), progress: 30, isPlaying } });
          const ws = join(room);
          await seconds(t, 1);
          assert.deepEqual([plays(ws), told(ws)], [[3, isPlaying, isPlaying ? plays(ws)[2] : 0], [null, 3]]);
          assert.ok(plays(ws)[2] <= 1, 'from its beginning');
          assert.deepEqual(numbers(page(ws).queue), [3, 4]);
          assert.deepEqual(ws.sent.filter((m) => m.type === 'VIDEO_STATUS').map((m) => m.payload.title), ['Song 1']);
          assert.deepEqual(room.state.history, []);
        });
      }
    }

    it('and leaves nothing when it was the only one; the next song waits for a host who paused', async (t) => {
      youtube[videoId(1)] = undefined;
      for (const isPlaying of [true, false]) {
        const room = load(t, { saved: { currentTrack: track(1), queue: tracks(1), progress: 30, isPlaying } });
        const ws = join(room);
        await seconds(t, 1);
        assert.deepEqual([serverHas(room), plays(ws)], [[null, [], false, 0], NOTHING]);
        await room.handleSuggestSong(ws, { query: `https://youtu.be/${videoId(2)}` });
        await seconds(t, 1);
        assert.deepEqual(plays(ws).slice(0, 2), [2, isPlaying]);
        t.mock.timers.reset();
      }
    });
  });

  describe('while YouTube gives no answer', () => {
    it('comes after the next one that it was asked about before', async (t) => {
      lookedAt(3);
      isDown = true;
      const room = load(t, { saved: { currentTrack: track(1), queue: tracks(1, 2, 3, 4), progress: 30 } });
      held = [];
      const ws = join(room);
      await seconds(t, 9);
      assert.deepEqual([plays(ws), serverHas(room)], [NOTHING, [1, [1, 2, 3, 4], true, 30]], 'not before YouTube had its time');
      await answer();
      held = null;
      await seconds(t, 2);
      assert.deepEqual([told(ws), numbers(page(ws).queue)], [[null, 3], [3, 1, 2, 4]], 'and no song is lost');
      assert.deepEqual(plays(ws).slice(0, 2), [3, true]);

      // By the time it is over, YouTube answers again.
      isDown = false;
      youtube[videoId(2)] = undefined;
      await seconds(t, 205);
      assert.deepEqual([told(ws), numbers(page(ws).queue)], [[null, 3, null, 1], [1, 4]]);
      assert.deepEqual([plays(ws)[1], room.state.progress < 10], [true, true], 'from its beginning');
    });

    it('comes after it in a paused room as well, so that the host can go on', async (t) => {
      lookedAt(2);
      isDown = true;
      const room = load(t, { saved: { currentTrack: track(1), queue: tracks(1, 2), progress: 30, isPlaying: false } });
      const ws = join(room);
      await seconds(t, 2);
      assert.deepEqual([plays(ws), numbers(page(ws).queue)], [[2, false, 0], [2, 1]]);
    });

    it('waits without playing if there is none, asks once a minute, and begins with the answer', async (t) => {
      isDown = true;
      const room = load(t, { saved: { currentTrack: track(1), queue: tracks(1, 2, 3), progress: 30 } });
      const ws = join(room);
      await seconds(t, 3 * MINUTE - 5);
      assert.equal(asked.length, 3);
      assert.deepEqual([plays(ws), told(ws), serverHas(room)], [NOTHING, [null], [1, [1, 2, 3], true, 30]]);
      isDown = false;
      await seconds(t, MINUTE);
      assert.equal(asked.length, 4);
      assert.deepEqual([told(ws), numbers(page(ws).queue)], [[null, 1], [1, 2, 3]]);
      assert.ok(room.state.progress >= 30 && room.state.progress < 90);
    });

    describe('comes after a song of the library that it was asked about before, if the Auto-DJ is on', () => {
      const MORE = { queue: tracks(1, 2), currentTrack: track(1), progress: 30 };

      it('by the rules of the Auto-DJ, the one played longest ago first, without another question', async (t) => {
        isDown = true;
        lookedAt(11, 12, 13, 14, 15, 16);
        const room = load(t, { saved: { ...MORE, bannedVideos: tracks(12) }, library: [10, 11, 12, 13, 14, 15, 16], autoRefill: true });
        for (const song of room.state.history) song.playedAt = Date.now() - number(song) * MINUTE;
        room.state.maxDuration = 300;
        room.state.history.find((song) => number(song) === 13).duration = 301;
        room.ipBlockedVideos.set(videoId(14), { lastFailedAt: Date.now() });
        const ws = join(room);
        await seconds(t, 3);
        assert.deepEqual([told(ws), numbers(page(ws).queue), plays(ws)[1]], [[null, 16], [16, 1, 2], true]);
        assert.deepEqual([asked.length, room.state.queue[0].suggestedByUsername], [1, 'Channel Mix']);

        // Still no answer when it is over.
        for (const next of [15, 11, 16]) {
          await seconds(t, 205);
          assert.deepEqual([number(page(ws).currentTrack), numbers(page(ws).queue)], [next, [next, 1, 2]]);
        }
        assert.equal(asked.length, 4);
        isDown = false;
        await seconds(t, 205);
        assert.deepEqual([told(ws).at(-1), numbers(page(ws).queue)], [1, [1, 2]]);
      });

      it('at once, also when YouTube was asked a moment ago', async (t) => {
        isDown = true;
        lookedAt(11);
        const room = load(t, { saved: MORE, library: [11], autoRefill: true });
        const ws = join(room);
        await seconds(t, 4);
        const ends = {
          'the host skips it': () => room.handleNextTrack(),
          'the titles are looked up again shortly before its end': async () => {
            await seconds(t, 190);
            await room.rehydrateVisibleMetadata();
            for (let i = 0; i < 30 && !room.waitsForCheck(); i++) await seconds(t, 1);
          },
        };
        for (const [what, end] of Object.entries(ends)) {
          await end();
          assert.ok(room.waitsWithoutAnswer(), what);
          const before = asked.length;
          await seconds(t, 3);
          assert.deepEqual([number(page(ws).currentTrack), asked.length], [11, before], what);
        }
      });

      it('not after one that it was not asked about either, which it looks for once a minute', async (t) => {
        isDown = true;
        const room = load(t, { saved: MORE, library: [10, 11], autoRefill: true });
        const looks = t.mock.method(room, 'populateQueueFromHistory');
        const ws = join(room);
        await seconds(t, 3 * MINUTE - 5);
        assert.deepEqual([told(ws), numbers(page(ws).queue), asked.length, looks.mock.callCount()], [[null], [1, 2], 3, 3]);
      });

      it('one at a time, and none when the queue has one', async (t) => {
        isDown = true;
        for (const [looked, added] of [[[10, 11], 1], [[2, 10, 11], 0]]) {
          lookedAt(...looked);
          const room = load(t, { saved: MORE, library: [10, 11], autoRefill: true });
          join(room);
          await seconds(t, 3);
          assert.deepEqual([room.waitsForCheck(), room.state.queue.length], [false, 2 + added]);
          t.mock.timers.reset();
        }
      });
    });

    it('asks nothing while nobody is there, and does not run on', async (t) => {
      const room = load(t, { saved: { currentTrack: track(1), queue: tracks(1, 2), progress: 30 } });
      await seconds(t, 5 * MINUTE);
      assert.deepEqual([asked, serverHas(room)], [[], [1, [1, 2], true, 30]]);
    });
  });

  it('keeps the votes it gets in the queue meanwhile', async (t) => {
    lookedAt(3);
    isDown = true;
    const room = load(t, { saved: { currentTrack: track(1), queue: tracks(1, 2), progress: 30 } });
    const people = [OWNER, GUEST].map((user) => join(room, user));
    const votes = () => room.state.queue.map(({ score, voters }) => [score, voters]);
    await seconds(t, 2);
    for (const ws of people) room.handleVote(ws, { trackId: 's-1', voteType: 'up' });
    await seconds(t, 3);
    assert.deepEqual(votes(), [[2, { [OWNER.id]: 'up', [GUEST.id]: 'up' }], [0, {}]]);
    room.handleVote(people[1], { trackId: 's-1', voteType: 'up' }); // takes it back
    await seconds(t, 3);
    assert.deepEqual(votes()[0], [1, { [OWNER.id]: 'up' }]);

    // It has them when another one goes first, and when it plays.
    room.updateState({ queue: [...room.state.queue, track(3)] });
    await seconds(t, 1);
    assert.deepEqual([numbers(room.state.queue), votes()[1]], [[3, 1, 2], [1, { [OWNER.id]: 'up' }]]);
    isDown = false;
    await seconds(t, 205);
    assert.deepEqual([number(room.state.currentTrack), room.state.currentTrack.score, votes()[0]], [1, 1, [1, { [OWNER.id]: 'up' }]]);
  });

  it('does not come to the library when the host skips it or takes it away', async (t) => {
    const played = t.mock.method(dbAsync, 'addToRoomHistory', () => {});
    isDown = true;
    for (const act of [(room) => room.handleNextTrack(), (room) => room.handleDeleteSong({ trackId: room.state.currentTrack.id })]) {
      raw.prepare('UPDATE videos SET checked = 0').run();
      const room = load(t, { saved: { currentTrack: track(1), queue: tracks(1, 2, 3), progress: 0 } });
      join(room);
      await seconds(t, 2);
      assert.ok(room.waitsForCheck());
      act(room);
      assert.deepEqual([number(room.state.currentTrack), room.state.history, played.mock.callCount()], [2, [], 0]);
      // One that plays does.
      lookedAt(2);
      await seconds(t, 2);
      act(room);
      assert.deepEqual([number(room.state.currentTrack), numbers(room.state.history), played.mock.callCount()], [3, [2], 1]);
      played.mock.resetCalls();
      t.mock.timers.reset();
    }
  });

  it('is asked about with the first question, whatever else has no title', async (t) => {
    const nameless = (n) => track(n, { title: null, suggestedBy: GUEST.id });
    const room = load(t, { saved: { currentTrack: track(1), queue: tracks(1, 2), pendingSuggestions: range(3, 120).map(nameless) } });
    held = [];
    const ws = join(room);
    assert.deepEqual(asked, [range(1, 47).map(videoId)]);
    await answer();
    await seconds(t, 1);
    assert.deepEqual(told(ws), [null, 1], 'it begins before the others are there');
    for (let i = 0; i < 3; i++) await answer();
    // Each with three that YouTube confirmed last (youtube-witnesses.js).
    assert.deepEqual(asked.slice(1).map((ids) => ids.slice(0, -3)), [range(48, 94).map(videoId), range(95, 120).map(videoId)]);
    assert.ok(room.state.pendingSuggestions.every((song) => song.title));
    assert.equal(room.state.pendingSuggestions.length, 118, 'what was not asked about yet does not count as gone');
  });

  it('gives way after the first question without an answer, and no other question follows', async (t) => {
    lookedAt(2);
    isDown = true;
    const nameless = (n) => track(n, { title: null, suggestedBy: GUEST.id });
    const room = load(t, { saved: { currentTrack: track(1), queue: tracks(1, 2), pendingSuggestions: range(3, 120).map(nameless) } });
    held = [];
    const ws = join(room);
    await answer();
    await seconds(t, 1);
    assert.deepEqual([told(ws), asked.length], [[null, 2], 1]);
  });

  it('costs one question a minute while there is no answer, however many are missing a title and however many join', async (t) => {
    isDown = true;
    const nameless = (n) => track(n, { title: null, suggestedBy: GUEST.id });
    const room = load(t, { saved: { currentTrack: track(1), queue: tracks(1, 2), pendingSuggestions: range(3, 120).map(nameless) } });
    join(room);
    for (let minute = 1; minute <= 3; minute++) {
      await seconds(t, 20);
      join(room, GUEST);
      await seconds(t, 20);
      join(room, null);
      await seconds(t, 19);
      assert.deepEqual(asked, Array(minute).fill(range(1, 47).map(videoId)));
      await seconds(t, 1);
    }
    isDown = false;
    await seconds(t, MINUTE);
    assert.ok(room.state.pendingSuggestions.every((song) => song.title), 'and all the others once it is back');
    assert.equal(asked.length, 4 + 3);
  });

  describe('is one as well', () => {
    it('when it comes up after another one', async (t) => {
      lookedAt(1);
      const room = load(t, { saved: { currentTrack: track(1), queue: tracks(1, 2), progress: 190 } });
      isDown = true;
      const ws = join(room);
      await seconds(t, 5);
      assert.deepEqual(plays(ws)[0], 1);
      await seconds(t, 10);
      const last = ws.sent.findLast((m) => m.type === 'state_delta' && 'currentTrack' in m.payload);
      assert.deepEqual([last.payload.currentTrack, last.payload.isPlaying, last.payload.progress], NOTHING, 'told in one message');
      assert.deepEqual([plays(ws), numbers(page(ws).queue)], [NOTHING, [2]]);
      isDown = false;
      await seconds(t, MINUTE);
      assert.deepEqual([told(ws), plays(ws)[1]], [[1, null, 2], true]);
    });

    it('when the host skips to it or takes away the one before', async (t) => {
      lookedAt(1);
      isDown = true;
      for (const act of [(room) => room.handleNextTrack(), (room) => room.handleDeleteSong({ trackId: 's-1' })]) {
        const room = load(t, { saved: { currentTrack: track(1), queue: tracks(1, 2), progress: 5 } });
        const ws = join(room);
        await seconds(t, 1);
        act(room);
        await seconds(t, 1);
        assert.deepEqual([told(ws), plays(ws)], [[1, null], NOTHING]);
        t.mock.timers.reset();
      }
    });

    it('when the Auto-DJ took it while nobody was there', async (t) => {
      youtube[videoId(2)] = FOR_KIDS;
      const room = load(t, { library: [1, 2, 3], autoRefill: true });
      raw.prepare('UPDATE videos SET checked = 0').run();
      room.unchecked = new Set([1, 2, 3].map(videoId));
      await room.populateQueueFromHistory();
      await seconds(t, 30);
      assert.deepEqual([asked, room.state.queue.length, room.state.progress], [[], 3, 0]);
      const ws = join(room);
      await seconds(t, 1);
      assert.equal(asked.length, 1);
      assert.ok([1, 3].includes(plays(ws)[0]));
      assert.ok(!told(ws).includes(2) && plays(ws)[1]);
      assert.deepEqual(numbers(page(ws).queue).sort(), [1, 3]);
    });

    it('but not when the Auto-DJ has just asked about it', async (t) => {
      const room = load(t, { library: [1], autoRefill: true });
      room.unchecked = new Set([videoId(1)]);
      const ws = join(room); // starts the Auto-DJ
      await seconds(t, 1);
      assert.deepEqual([asked.length, plays(ws).slice(0, 2)], [2, [1, true]]);
    });

    it('when it may not play any more, as another channel has heard meanwhile', async (t) => {
      lookedAt(1, 2, 3);
      const room = load(t, { saved: { currentTrack: track(1), queue: tracks(1, 2, 3), progress: 190 } });
      const ws = join(room);
      await seconds(t, 5);
      assert.deepEqual([plays(ws)[0], asked], [1, []]);
      youtube[videoId(2)] = FOR_KIDS;
      db.refuseVideo(videoId(2));
      await seconds(t, 15);
      // Two that YouTube confirmed go with the question (youtube-witnesses.js).
      assert.deepEqual([told(ws), asked.map((ids) => [ids[0], ids.length]), numbers(page(ws).queue)], [[1, null, 3], [[videoId(2), 3]], [3]]);
    });

    it('when the Auto-DJ takes it again, unasked, after it was refused while somebody watched it', async (t) => {
      lookedAt(1, 2);
      const room = load(t, { library: [2], saved: { currentTrack: track(1), queue: tracks(1), progress: 190 }, autoRefill: true });
      const ws = join(room);
      await seconds(t, 1);
      youtube[videoId(1)] = FOR_KIDS;
      db.refuseVideo(videoId(1));
      room.takeRenewal(new Set(), new Set([videoId(1)]));
      assert.equal(plays(ws)[0], 1, 'it plays to its end');
      room.removeClient(ws);
      await seconds(t, 30);
      assert.deepEqual([numbers(room.state.queue).sort(), asked], [[1, 2], []]);
      room.state.queue.sort((a, b) => number(a) - number(b));
      room.updateState({ currentTrack: room.state.queue[0] });
      const back = join(room);
      await seconds(t, 2);
      assert.deepEqual([told(back), plays(back)[1], numbers(page(back).queue)], [[null, 2], true, [2]]);
    });

    it('when the owner approves a suggestion from before', async (t) => {
      const room = load(t, { saved: { pendingSuggestions: [track(1, { suggestedBy: GUEST.id })] } });
      isDown = true;
      const ws = join(room);
      await seconds(t, 1);
      room.handleApproveSuggestion({ trackId: 's-1' });
      await seconds(t, 1);
      assert.deepEqual([plays(ws), serverHas(room).slice(0, 2)], [NOTHING, [1, [1]]]);
      isDown = false;
      await seconds(t, MINUTE);
      assert.deepEqual([told(ws).at(-1), plays(ws)[1]], [1, true]);
    });

    it('but begins at once when somebody suggests the same video, which has just been looked up', async (t) => {
      isDown = true;
      const room = load(t, { saved: { currentTrack: track(1), queue: tracks(1), progress: 30 } });
      room.state.duplicateCooldown = 0;
      const ws = join(room);
      await seconds(t, 1);
      isDown = false;
      await room.handleSuggestSong(ws, { query: `https://youtu.be/${videoId(1)}` });
      await seconds(t, 1);
      assert.deepEqual([plays(ws).slice(0, 2), numbers(page(ws).queue)], [[1, true], [1, 1]]);
    });

    it('but begins without another question once the videos table knows it, whoever asked', async (t) => {
      isDown = true;
      const room = load(t, { saved: { currentTrack: track(1), queue: tracks(1, 2), progress: 30 } });
      const ws = join(room);
      await seconds(t, 5);
      assert.deepEqual(plays(ws), NOTHING);
      lookedAt(1);
      await seconds(t, 2);
      assert.deepEqual([plays(ws).slice(0, 2), asked.length], [[1, true], 1]);
    });

    it('when the block of a programme ends that has interrupted it', async (t) => {
      isDown = true;
      const room = load(t, {
        is_public: 0, library: [9], saved: { currentTrack: track(1), queue: tracks(1), progress: 30 },
        programme: { startsAt: Date.now() - 10_000, items: [{ videoId: videoId(9), start: 0, end: 20 }], lengths: [20] },
      });
      room.tickProgramme(); // as index.js does when it wakes a room
      const ws = join(room);
      await seconds(t, 5);
      assert.ok(room.unchecked.has(videoId(9)));
      assert.deepEqual(plays(ws).slice(0, 2), [9, true], 'the block goes on: its entries have a check of their own');
      await seconds(t, 10);
      assert.deepEqual([told(ws), plays(ws)], [[9, null], NOTHING]);
      isDown = false;
      await seconds(t, MINUTE);
      assert.deepEqual([told(ws), plays(ws)[1]], [[9, null, 1], true]);
    });
  });

  it('is hidden meanwhile from whoever blocks its suggester, as what comes next', async (t) => {
    const room = load(t, { saved: { currentTrack: track(1, { suggestedBy: GUEST.id }), queue: [track(1, { suggestedBy: GUEST.id }), track(2)], progress: 30 } });
    held = [];
    const [ws, other] = [OWNER, null].map((user) => join(room, user));
    ws.blocks = new Set([GUEST.id]);
    room.sendStateTo(ws);
    assert.deepEqual([numbers(page(ws).queue), numbers(page(other).queue)], [[2], [1, 2]]);
    await answer();
    await seconds(t, 1);
    assert.deepEqual([numbers(page(ws).queue), page(ws).currentTrack.hiddenSuggester, plays(ws)[0]], [[1, 2], true, 1]);
  });

  it('does not stop a channel, or the server, when the videos table cannot be read', async (t) => {
    lookedAt(1, 2);
    isDown = true;
    const room = load(t, { saved: { currentTrack: track(1), queue: tracks(1, 2, 3), progress: 190 } });
    const ws = join(room);
    await seconds(t, 1);
    t.mock.method(db, 'uncheckedVideos', () => { throw new Error('disk I/O error'); });
    await seconds(t, 20);
    assert.deepEqual([told(ws), plays(ws)[1]], [[1, 2], true], 'this one was looked at, as far as the room knows');
    room.handleNextTrack();
    await seconds(t, 5);
    assert.deepEqual([told(ws), plays(ws)], [[1, 2, null], NOTHING], 'and this one was not');
  });

  it('is none in an Apple Music room, which plays on', async (t) => {
    t.after(() => Room.setAppleCatalog(null));
    Room.setAppleCatalog({ lookup: async () => { throw new Error('down'); } });
    const song = { ...track(1), videoId: 'am:song:1' };
    const room = load(t, { provider: 'apple', saved: { currentTrack: song, queue: [song], progress: 30 } });
    const ws = join(room);
    assert.deepEqual([page(ws).currentTrack.videoId, page(ws).isPlaying, page(ws).progress], ['am:song:1', true, 30]);
    assert.equal(room.waitsForCheck(), false);
  });

  it('plays on without a key, as there is nobody to ask', async (t) => {
    const room = load(t, { apiKey: null, saved: { currentTrack: track(1), queue: tracks(1), progress: 30 } });
    const ws = join(room);
    await seconds(t, 10);
    assert.deepEqual([asked, told(ws), plays(ws)[1], room.state.progress], [[], [1], true, 40]);
  });
});
