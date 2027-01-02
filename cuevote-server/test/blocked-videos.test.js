// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// The operator can block a video or song in every channel (video-rules.js).
// Nobody can suggest it, the Auto-DJ, the list of similar ones and programmes
// leave it out, and it leaves the channels that have it, also those that sleep.

require('./helpers/no-network');
const { describe, it, before, after, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { makeWorkDir, freePort, startServer, connect, request, joinRoom } = require('./helpers/server');

const SECOND = 1000;
const MIN = 60 * SECOND;
const T0 = Date.UTC(2026, 11, 5, 19, 0, 0);
const OWNER = { id: 'owner-sub', email: 'owner@example.test', name: 'Room Owner', picture: '' };
const GUEST = { id: 'guest:0a1b2c3d', name: 'Guest AB12', guestTag: 'AB12', isGuest: true };

const videoId = (n) => `vid${String(n).padStart(8, '0')}`;
const song = (n) => `am:song:${n}`;
const link = (n) => `https://youtu.be/${videoId(n)}`;
const track = (n, extra = {}) => ({
  id: `s-${n}`, videoId: videoId(n), title: `Song ${n}`, artist: 'Artist', thumbnail: '', duration: 200, score: 0, voters: {},
  suggestedBy: GUEST.id, suggestedByUsername: GUEST.name, fetched_at: Math.floor(Date.now() / 1000),
  playedAt: Date.now(), suggestedAt: Date.now(), ...extra,
});
const ids = (list) => list.map((entry) => entry.videoId);

describe('a video that the operator blocked', () => {
  const cwd = process.cwd();
  const rooms = new Map();
  let dir;
  let db;
  let raw; // a second connection: db.js exposes no SQL
  let dbAsync;
  let Room;
  let moderation;
  let count = 0;
  let asked; // the ids of every question to YouTube
  let found; // what a search finds
  const realFetch = globalThis.fetch;

  before(() => {
    dir = makeWorkDir();
    process.chdir(dir); // db.js and the worker open ./cuevote.db
    db = require('../db');
    dbAsync = require('../db-async');
    raw = new Database('cuevote.db');
    Room = require('../Room');
    moderation = require('../moderation');
    moderation.init({ rooms, clients: new Set() });
    db.upsertUser(OWNER);
  });

  beforeEach(() => {
    asked = [];
    found = [];
    raw.exec('DELETE FROM room_history; DELETE FROM search_cache; DELETE FROM videos; DELETE FROM related_videos_cache');
    globalThis.fetch = async (url) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname.endsWith('/search')) {
        return { ok: true, status: 200, json: async () => ({ items: found.map((n) => ({ id: { videoId: videoId(n) }, snippet: { title: `Song ${n}`, channelTitle: 'Artist', liveBroadcastContent: 'none', thumbnails: {} } })) }) };
      }
      const wanted = searchParams.get('id').split(',');
      asked.push(wanted);
      return { ok: true, status: 200, json: async () => ({ items: wanted.map((id) => ({
        id, status: { privacyStatus: 'public', uploadStatus: 'processed', embeddable: true, madeForKids: false }, contentDetails: { duration: 'PT4M' },
        snippet: { title: `Title ${id}`, channelTitle: 'Artist', categoryId: '10', liveBroadcastContent: 'none', thumbnails: {} },
      })) }) };
    };
  });

  afterEach(() => {
    for (const room of rooms.values()) if (!room.destroyed) room.destroy();
    rooms.clear();
    for (const { id } of db.listBlockedVideos()) moderation.unblockVideo(id);
    Room.setAppleCatalog(null);
    mock.timers.reset();
  });

  after(() => {
    globalThis.fetch = realFetch;
    dbAsync.shutdown();
    raw.close();
    process.chdir(cwd);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function create({ saved = null, library = [], ...over } = {}) {
    const id = `blocked-${++count}`;
    db.createRoom({ id, name: id, description: '', owner_id: OWNER.id, color: 'x', is_public: 1, password: null, ...over });
    for (const n of library) db.addToRoomHistory(id, track(n));
    if (saved) db.saveRoomState(id, { queue: [], currentTrack: null, pendingSuggestions: [], bannedVideos: [], progress: 0, isPlaying: false, ...saved });
    return id;
  }
  // As index.js loads a channel when somebody joins.
  function wake(id, state = {}) {
    const row = db.getRoom(id);
    const room = new Room(row.id, row.name, 'test-key', row);
    Object.assign(room.state, state);
    rooms.set(id, room);
    return room;
  }
  function sleep(room) {
    room.destroy();
    rooms.delete(room.id);
  }
  const load = (what = {}, state = {}) => wake(create(what), state);

  function socket(user = GUEST) {
    const sent = [];
    return { readyState: 1, user: { ...user }, bufferedAmount: 0, send(data) { sent.push(JSON.parse(data)); }, sent, close() {} };
  }
  // What whoever suggests hears back.
  async function suggest(room, query, user) {
    const ws = socket(user);
    await room.handleSuggestSong(ws, { query });
    return ws.sent.map(({ type, code, message }) => (type === 'error' ? code ?? message : type));
  }
  const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(setImmediate); };

  it('cannot be suggested by its link, not even by the owner, and YouTube is not asked', async () => {
    const room = load({}, { autoRefill: false });
    assert.equal(moderation.blockVideo(videoId(1), 'illegal').channels, 0);
    for (const query of [link(1), `https://www.youtube.com/watch?v=${videoId(1)}&t=30`]) {
      for (const user of [GUEST, OWNER]) assert.deepEqual(await suggest(room, query, user), ['VIDEO_BLOCKED']);
    }
    assert.deepEqual([asked, room.state.queue], [[], []]);
    // The page says it in its own words. This is for programs without them.
    const ws = socket();
    await room.handleSuggestSong(ws, { query: link(1) });
    assert.match(ws.sent[0].message, /blocked on CueVote .* abuse@cuevote\.com/);

    assert.deepEqual(await suggest(room, link(2)), ['success']);
    assert.equal(moderation.unblockVideo(videoId(1)), true);
    assert.equal(moderation.unblockVideo(videoId(1)), false);
    assert.deepEqual(await suggest(room, link(1)), ['success']);
  });

  it('is not what words find, now or from an earlier search', async () => {
    const room = load({}, { autoRefill: false });
    db.cacheSearchTerm('a song', videoId(1));
    moderation.blockVideo(videoId(1), 'illegal');
    found = [1, 2, 3];
    assert.deepEqual(await suggest(room, 'a song'), ['success']);
    assert.deepEqual(ids(room.state.queue), [videoId(2)]);
    assert.equal(db.getSearchTermVideo('a song'), videoId(2), 'the next one costs no search');
    found = [1];
    assert.deepEqual(await suggest(room, 'other words'), ['VIDEO_BLOCKED']);
  });

  it('is turned away as well when it is blocked while YouTube is asked about it', async () => {
    const room = load({}, { autoRefill: false });
    const answering = globalThis.fetch;
    globalThis.fetch = async (url) => {
      moderation.blockVideo(videoId(1), 'violent');
      return answering(url);
    };
    assert.deepEqual(await suggest(room, link(1)), ['VIDEO_BLOCKED']);
    assert.deepEqual([room.state.queue, db.getVideo(videoId(1))], [[], undefined]);
  });

  it('leaves what plays, the queue, the review list and the library of a channel at once', () => {
    const room = load({
      library: [1, 4],
      saved: { currentTrack: track(1), queue: [track(1), track(2), track(1, { id: 'again' }), track(3)], pendingSuggestions: [track(5), track(1, { id: 'waits' })], isPlaying: true, progress: 90 },
    });
    const viewer = socket();
    room.clients.add(viewer);
    const other = load({ saved: { currentTrack: track(2), queue: [track(2)], isPlaying: true, progress: 90 } });
    const before = JSON.stringify(other.state);

    assert.equal(moderation.blockVideo(videoId(1), 'sexual').channels, 1);
    assert.deepEqual([room.state.currentTrack.videoId, room.state.isPlaying, room.state.progress], [videoId(2), true, 0]);
    assert.deepEqual([ids(room.state.queue), ids(room.state.pendingSuggestions), ids(room.state.history)], [[2, 3].map(videoId), [videoId(5)], [videoId(4)]]);
    assert.deepEqual(viewer.sent.filter((m) => m.type === 'VIDEO_STATUS').map((m) => m.payload.status), ['unavailable'], 'the page says why it moves on');
    assert.equal(JSON.stringify(other.state), before);
  });

  it('is nothing that another version of its song leads to any more, and that one stays', () => {
    const versionOf = { videoId: videoId(1), code: 'AGE_RESTRICTED', fetched_at: Math.floor(Date.now() / 1000) };
    const [plays, next, waits, played] = [2, 3, 4, 5].map((n) => track(n, { versionOf }));
    const room = load({}, { currentTrack: plays, queue: [plays, next], pendingSuggestions: [waits], history: [played], autoRefill: false });
    const host = socket(OWNER);
    const entries = ({ currentTrack, queue, pendingSuggestions, history }) => [currentTrack, ...queue, ...pendingSuggestions, ...history];
    room.addClient(host);
    const before = entries(host.sent.find(({ type }) => type === 'state').payload);
    assert.deepEqual(before.map((entry) => entry.versionOf), before.map(() => ({ videoId: videoId(1), code: 'AGE_RESTRICTED' })));

    host.sent.length = 0;
    assert.equal(moderation.blockVideo(videoId(1), 'illegal').channels, 0);
    room.flushBroadcast();
    const after = entries(host.sent.find(({ type }) => type === 'state_delta').payload);
    assert.deepEqual(ids(after), [2, 2, 3, 4, 5].map(videoId));
    assert.deepEqual(after.filter((entry) => 'versionOf' in entry), []);
  });

  it('gives way to nothing, or to the next one that waits for Play', () => {
    const alone = load({ saved: { currentTrack: track(1), queue: [track(1)], isPlaying: true } }, { autoRefill: false });
    const paused = load({ saved: { currentTrack: track(1), queue: [track(1), track(2)], isPlaying: false, progress: 90 } });
    assert.equal(moderation.blockVideo(videoId(1), 'other').channels, 2);
    assert.deepEqual([alone.state.currentTrack, alone.state.queue, alone.state.isPlaying], [null, [], false]);
    assert.deepEqual([paused.state.currentTrack.videoId, paused.state.isPlaying, paused.state.progress], [videoId(2), false, 0]);
  });

  it('is named with the accounts that lose something by it, or that a report names, and no guest', () => {
    const HOUR = 3600 * 1000;
    const by = (who, more = {}) => track(1, { id: `by-${who}`, suggestedBy: who, ...more });
    const awake = load({ saved: { queue: [track(2), by('before-the-last-save')] } });
    Object.assign(awake.state, {
      currentTrack: by('plays'),
      queue: [by('plays'), by('queued'), by('System'), by(GUEST.id), track(2, { suggestedBy: 'another-video' })],
      pendingSuggestions: [by('waits'), by('queued')],
      history: [by('has-played')],
    });
    create({ saved: { currentTrack: by('plays-asleep'), queue: [by('plays-asleep'), by('queued-asleep')], pendingSuggestions: [by('waits-asleep')] } });
    raw.prepare('UPDATE room_state SET state_json = ? WHERE room_id = ?').run(`{"queue": "${videoId(1)}`, create({ saved: {} })); // must not stop the block
    for (const [host, videos, startsAt, endedAt] of [
      ['planned', [2, 1], Date.now() + HOUR, null], ['runs', [1], Date.now() - 1000, null],
      ['is-over', [1], Date.now() - 48 * HOUR, null], ['stopped', [1], Date.now() - 1000, Date.now()], ['planned-another', [2], Date.now() + HOUR, null],
    ]) {
      db.upsertUser({ id: host, email: `${host}@example.test`, name: host, picture: '' });
      const items = videos.map((n) => ({ videoId: videoId(n), start: 0, end: 60 }));
      const lengths = startsAt < Date.now() ? JSON.stringify(videos.map(() => 60)) : null; // fixed when it starts
      db.saveRoomProgramme({ room_id: create({ is_public: 0, owner_id: host }), id: host, title: '', starts_at: startsAt, items_json: JSON.stringify(items), lengths_json: lengths, ended_at: endedAt, region: null });
    }
    // Theirs has played since. The account 'deleted-since' is gone.
    for (const id of ['in-a-report', 'in-another-report']) db.upsertUser({ id, email: `${id}@example.test`, name: id, picture: '' });
    const report = raw.prepare("INSERT INTO reports (kind, reason, target_key, video_id, target_user, reporter) VALUES ('track', 'illegal', 'track', ?, ?, ?)");
    for (const [i, [n, who]] of [[1, 'in-a-report'], [1, 'in-a-report'], [1, GUEST.id], [1, 'deleted-since'], [2, 'in-another-report']].entries()) report.run(videoId(n), who, `reporter-${i}`);
    const { channels, people } = moderation.blockVideo(videoId(1), 'illegal');
    assert.equal(channels, 1);
    assert.deepEqual(people.sort(), ['in-a-report', 'planned', 'plays', 'plays-asleep', 'queued', 'queued-asleep', 'runs', 'waits', 'waits-asleep']);
    assert.deepEqual(moderation.blockVideo(videoId(9), 'illegal'), { channels: 0, people: [] });
  });

  it('is not there when a channel wakes up, and its library has it back once it is allowed again', () => {
    const id = create({
      library: [1, 4],
      saved: { currentTrack: track(1), queue: [track(1), track(2)], pendingSuggestions: [track(1, { id: 'waits' }), track(5)], isPlaying: true, progress: 90 },
    });
    const others = create({ saved: { currentTrack: track(2), queue: [track(2)] } });
    for (const roomId of [id, others]) db.updateLobbyPreview(roomId, { title: 'Song', artist: 'Artist', thumbnail: '' });
    raw.prepare("UPDATE room_state SET state_json = '{' WHERE room_id = ?").run(create({ saved: {} })); // must not stop the block
    assert.equal(moderation.blockVideo(videoId(1), 'illegal').channels, 0);
    assert.deepEqual([db.getRoom(id).lobby_preview, !!db.getRoom(others).lobby_preview], [null, true], 'the lobby shows it no more');

    const room = wake(id);
    assert.deepEqual([room.state.currentTrack.videoId, room.state.isPlaying, room.state.progress], [videoId(2), true, 0]);
    assert.ok(Date.now() - room.state.currentTrack.startedAt < 1000);
    assert.deepEqual([ids(room.state.queue), ids(room.state.pendingSuggestions), ids(room.state.history)], [[videoId(2)], [videoId(5)], [videoId(4)]]);
    sleep(room);

    const only = wake(create({ saved: { currentTrack: track(1), queue: [track(1)], isPlaying: true } }));
    assert.deepEqual([only.state.currentTrack, only.state.queue, only.state.isPlaying], [null, [], false]);

    moderation.unblockVideo(videoId(1));
    const again = wake(id);
    assert.deepEqual(ids(again.state.history).sort(), [1, 4].map(videoId));
    assert.deepEqual(ids(again.state.queue), [videoId(2)]);
  });

  describe('and that an owner had banned from the channel', () => {
    const ban = (n, more) => ({ videoId: videoId(n), title: `Song ${n}`, artist: 'Artist', thumbnail: `https://i.ytimg.com/vi/${videoId(n)}/mqdefault.jpg`, fetched_at: Math.floor(Date.now() / 1000), bannedAt: 1000 + n, ...more });
    const withoutTitle = { title: null, artist: null, thumbnail: null };
    // What the owner is shown of the bans: on coming in, or as news.
    const shown = (ws) => ws.sent.map(({ payload }) => payload?.bannedVideos).filter(Boolean).at(-1)
      ?.map(({ videoId: id, title, artist, thumbnail }) => ({ id, title, artist, thumbnail }));
    const entry = (n, more) => ({ id: videoId(n), title: `Song ${n}`, artist: 'Artist', thumbnail: ban(n).thumbnail, ...more });

    it('stays banned, and its title and picture go, also in a channel that sleeps', async () => {
      const saved = { bannedVideos: [ban(1), ban(2)] };
      const [room, asleep] = [load({ saved }), create({ saved })];
      const owner = socket(OWNER);
      room.addClient(owner);
      assert.deepEqual(shown(owner), [entry(1), entry(2)]);
      owner.sent.length = 0;
      assert.equal(moderation.blockVideo(videoId(1), 'sexual').channels, 0);
      room.flushBroadcast();
      assert.deepEqual(shown(owner), [entry(1, withoutTitle), entry(2)]);

      const later = socket(OWNER);
      const woken = wake(asleep);
      woken.addClient(later);
      assert.deepEqual(shown(later), [entry(1, withoutTitle), entry(2)]);
      assert.equal(woken.state.bannedVideos[0].bannedAt, 1001);

      // Nobody asks YouTube for the title, until the video is allowed again.
      await woken.rehydrateVisibleMetadata();
      assert.deepEqual(asked, []);
      moderation.unblockVideo(videoId(1));
      await woken.rehydrateVisibleMetadata();
      assert.deepEqual(asked, [[videoId(1)]]);
      assert.deepEqual(woken.state.bannedVideos.map(({ title }) => title), [`Title ${videoId(1)}`, 'Song 2']);
    });

    it('gets no title from an answer that was on its way', async () => {
      db.upsertVideo({ id: videoId(1), title: 'Song 1', artist: 'Artist', thumbnail: null, duration: 200, category_id: '10', language: null });
      const room = load({ saved: { bannedVideos: [ban(1, withoutTitle), ban(2, withoutTitle)] } });
      const answering = globalThis.fetch;
      globalThis.fetch = async (url) => {
        moderation.blockVideo(videoId(1), 'sexual');
        return answering(url);
      };
      await room.rehydrateVisibleMetadata();
      assert.deepEqual(asked.map((question) => question[0]), [videoId(2)]);
      assert.deepEqual(room.state.bannedVideos.map(({ title }) => title), [null, `Title ${videoId(2)}`]);
    });
  });

  it('is left out by the Auto-DJ, also when it is blocked while YouTube is asked', async () => {
    const room = load({ library: [1, 2, 3] });
    room.clients.add(socket());
    moderation.blockVideo(videoId(1), 'illegal');
    const answering = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const answer = await answering(url);
      moderation.blockVideo(videoId(2), 'illegal');
      return answer;
    };
    await room.populateQueueFromHistory();
    assert.deepEqual(asked.flat().sort(), [2, 3].map(videoId));
    assert.deepEqual(ids(room.state.queue), [videoId(3)]);
    assert.equal(room.state.currentTrack.videoId, videoId(3));
  });

  // YouTube takes 50 videos in one question.
  for (const [when, library, blocksAt] of [
    ['and YouTube does not answer then', [1, 2], 1],
    ['and it was in a question before', Array.from({ length: 80 }, (_, n) => n + 1), 2],
  ]) {
    it(`is left out by the Auto-DJ when it is blocked meanwhile ${when}, and the library has it back later`, async () => {
      const room = load({ library }, { maxQueueSize: 200 });
      room.clients.add(socket());
      const answering = globalThis.fetch;
      let first;
      globalThis.fetch = async (url) => {
        const answer = await answering(url);
        first ??= asked[0][0];
        if (asked.length < blocksAt) return answer;
        moderation.blockVideo(first, 'illegal');
        return { ok: false, status: 503, text: async () => 'unavailable' };
      };
      await room.populateQueueFromHistory();
      assert.equal(asked.length, blocksAt);
      const left = library.map(videoId).filter((id) => id !== first);
      assert.ok(room.state.queue.length > 0);
      assert.deepEqual(ids(room.state.queue).filter((id) => !left.includes(id)), []);
      assert.notEqual(room.state.currentTrack.videoId, first);
      await settle();
      sleep(room);
      moderation.unblockVideo(first);
      assert.ok(ids(wake(room.id).state.history).includes(first));
    });
  }

  it('is not offered as similar to another one', async () => {
    for (const n of [1, 2, 9]) db.upsertVideo({ id: videoId(n), title: `Song ${n}`, artist: 'Artist', thumbnail: '', duration: 200, category_id: '10', language: null });
    db.saveRelatedVideos(videoId(9), [1, 2].map((n) => ({ videoId: videoId(n), title: `Song ${n}`, artist: 'Artist', thumbnail: '' })));
    moderation.blockVideo(videoId(1), 'hateful');
    const ws = socket(OWNER);
    await load().handleFetchSuggestions(ws, { videoId: videoId(9) });
    assert.deepEqual(ids(ws.sent[0].payload.suggestions), [videoId(2)]);
    assert.deepEqual(asked, []);

    // Nor when it is blocked while YouTube is asked about another of them.
    db.saveRelatedVideos(videoId(9), [2, 3].map((n) => ({ videoId: videoId(n), title: `Song ${n}`, artist: 'Artist', thumbnail: '' })));
    const answering = globalThis.fetch;
    globalThis.fetch = async (url) => { const answer = await answering(url); moderation.blockVideo(videoId(2), 'hateful'); return answer; };
    const next = socket(OWNER);
    await load().handleFetchSuggestions(next, { videoId: videoId(9) });
    // The others are there to check the answer (youtube-witnesses.js).
    assert.deepEqual([asked.map(([first]) => first), ids(next.sent[0].payload.suggestions)], [[videoId(3)], [videoId(3)]]);
  });

  describe('on Apple Music', () => {
    const recording = (n) => ({ videoId: song(n), title: `Song ${n}`, artist: 'Artist', thumbnail: '', duration: 200 });
    let catalog;
    beforeEach(() => {
      catalog = {
        lookup: async (_, keys) => new Map(keys.filter((key) => /^am:song:[1-9]$/.test(key)).map((key) => [key, recording(key.at(-1))])),
        equivalents: async (_, keys) => new Map(keys.map((key) => [key, recording(1)])), // each is song 1 in this country
        search: async () => ({ songs: [1, 2].map(recording) }),
        songForVideo: async () => recording(1),
      };
      Room.setAppleCatalog(catalog);
    });
    const apple = (saved) => load({ provider: 'apple', saved }, { autoRefill: false });
    const appleTrack = (key) => track(0, { id: key, videoId: key });

    it('cannot be suggested by link, by name or under the id of another country', async () => {
      const room = apple();
      room.metadata.apple_storefront = 'nl';
      moderation.blockVideo(song(1), 'illegal');
      for (const query of ['https://music.apple.com/nl/song/x/1', 'https://music.apple.com/us/album/x/500?i=77']) {
        assert.deepEqual(await suggest(room, query), ['VIDEO_BLOCKED'], query);
      }
      assert.deepEqual(await suggest(room, 'Song'), ['success']);
      assert.deepEqual(ids(room.state.queue), [song(2)], 'words find the next one');
      assert.deepEqual([...await room.checkVideoAvailability([song(1), song(2), song(77)])].map(([key]) => key), [song(2)]);
    });

    it('does not play in place of a music video that a player cannot play', async () => {
      const video = appleTrack('am:video:9');
      const room = apple({ currentTrack: video, queue: [video, appleTrack(song(2))], isPlaying: true });
      room.metadata.apple_storefront = 'nl';
      moderation.blockVideo(song(1), 'illegal');
      await room.playAppleVideoAsSong({ videoId: 'am:video:9', trackId: video.id });
      assert.ok(!JSON.stringify(room.state).includes(song(1)));
      assert.ok(room.failedTrackMove || room.state.currentTrack.videoId === song(2), 'the channel moves on');
    });
  });

  describe('in a programme', () => {
    const HOST = { ...OWNER, isGuest: false };
    beforeEach(() => mock.timers.enable({ apis: ['Date'], now: T0 - 5 * MIN }));

    // Three videos of four minutes each, from T0 on.
    async function planned(at = 0) {
      const room = load({ is_public: 0 }, { autoRefill: false });
      const items = [1, 2, 3].map((n) => ({ videoId: videoId(n), start: 0, end: null }));
      await room.handleMessage(socket(HOST), { type: 'PROGRAMME_SAVE', payload: { title: 'Quiz', startsAt: T0, items } });
      await settle();
      if (at) {
        mock.timers.tick(5 * MIN + at);
        room.tick();
        assert.equal(room.isProgrammePlaying(), true);
      }
      return room;
    }
    const statuses = (room) => room.projectedProgramme().items.map((item) => item.status);
    const stored = (room) => JSON.parse(db.getRoomProgramme(room.id).lengths_json);

    it('is marked in the list, and the block starts without it', async () => {
      const room = await planned();
      assert.deepEqual(statuses(room), ['ok', 'ok', 'ok']);
      assert.equal(moderation.blockVideo(videoId(1), 'illegal').channels, 1);
      assert.deepEqual(statuses(room), ['blocked', 'ok', 'ok']);
      mock.timers.tick(5 * MIN + SECOND);
      room.tick();
      assert.equal(room.state.currentTrack.videoId, videoId(2));
      assert.equal(room.projectedProgramme().endsAt, T0 + 8 * MIN);

      // A new list with it: known without a question.
      asked = [];
      const other = load({ is_public: 0 });
      await other.handleMessage(socket(HOST), { type: 'PROGRAMME_SAVE', payload: { title: '', startsAt: T0 + 60 * MIN, items: [{ videoId: videoId(1), start: 0, end: null }] } });
      await settle();
      assert.deepEqual([statuses(other), asked], [['blocked'], []]);
    });

    it('stays blocked when that comes while YouTube is asked about the rest of a long list', async () => {
      const room = load({ is_public: 0 }, { autoRefill: false });
      const items = Array.from({ length: 60 }, (_, n) => ({ videoId: videoId(n + 1), start: 0, end: null }));
      const answering = globalThis.fetch;
      globalThis.fetch = async (url) => {
        const answer = await answering(url);
        if (asked.length === 2) moderation.blockVideo(videoId(1), 'illegal');
        return answer;
      };
      await room.handleMessage(socket(HOST), { type: 'PROGRAMME_SAVE', payload: { title: '', startsAt: T0, items } });
      await settle();
      await settle();
      assert.equal(asked.length, 2);
      assert.deepEqual(statuses(room), ['blocked', ...Array(59).fill('ok')]);
      mock.timers.tick(5 * MIN + SECOND);
      room.tick();
      assert.equal(room.state.currentTrack.videoId, videoId(2));
    });

    it('ends at once when it plays, and the next ones move up', async () => {
      const room = await planned(MIN);
      const viewer = socket();
      room.clients.add(viewer);
      moderation.blockVideo(videoId(1), 'violent');
      assert.deepEqual([room.state.currentTrack.videoId, room.state.isPlaying, room.currentPosition()], [videoId(2), true, 0]);
      assert.deepEqual(stored(room), [60, 240, 240]);
      assert.equal(room.projectedProgramme().endsAt, T0 + 9 * MIN);
      // One still to come is skipped, and one that has played stays as it was.
      moderation.blockVideo(videoId(3), 'violent');
      assert.deepEqual(stored(room), [60, 240, 0]);
      mock.timers.tick(4 * MIN);
      room.tick();
      assert.equal(room.isProgrammePlaying(), false);
      moderation.blockVideo(videoId(2), 'violent');
      assert.deepEqual(stored(room), [60, 240, 0]);
    });

    it('does not stay on the screen of a channel that is paused', async () => {
      const room = await planned(MIN);
      room.updateState({ isPlaying: false });
      mock.timers.tick(10 * SECOND);
      moderation.blockVideo(videoId(1), 'violent');
      assert.deepEqual([room.state.currentTrack.videoId, room.state.isPlaying], [videoId(2), false]);
      mock.timers.tick(10 * SECOND);
      room.tick();
      assert.deepEqual([room.state.currentTrack.videoId, room.state.isPlaying], [videoId(2), false]);
    });

    for (const isPlaying of [true, false]) {
      it(`is not there when a channel wakes up in its block ${isPlaying ? '' : 'and is paused'}`, async () => {
        const before_ = await planned(MIN);
        if (!isPlaying) before_.updateState({ isPlaying });
        sleep(before_);
        moderation.blockVideo(videoId(1), 'violent');
        const room = wake(before_.id);
        assert.deepEqual([room.state.currentTrack.videoId, room.state.isPlaying], [videoId(2), isPlaying]);
        assert.deepEqual(stored(room), [60, 240, 240]);
      });
    }

    it('does not come back after the block when it was the song the block interrupted', async () => {
      const room = load({ is_public: 0, saved: { currentTrack: track(7), queue: [track(7), track(8)], isPlaying: true } }, { autoRefill: false });
      await room.handleMessage(socket(HOST), { type: 'PROGRAMME_SAVE', payload: { title: '', startsAt: T0, items: [{ videoId: videoId(1), start: 0, end: null }] } });
      await settle();
      mock.timers.tick(5 * MIN + SECOND);
      room.tick();
      assert.equal(room.state.currentTrack.videoId, videoId(1));
      moderation.blockVideo(videoId(7), 'illegal');
      assert.equal(room.state.currentTrack.videoId, videoId(1), 'the block goes on');
      mock.timers.tick(4 * MIN);
      room.tick();
      assert.equal(room.state.currentTrack.videoId, videoId(8));
    });
  });
});

describe('the operator blocks a video over the admin API', () => {
  const ADMIN_TOKEN = 'a'.repeat(32);
  let dir;
  let server;
  let adminPort;
  const start = async () => { server = await startServer({ cwd: dir, env: { ADMIN_TOKEN, ADMIN_PORT: String(adminPort) } }); };
  const admin = async (method, route, body, token = ADMIN_TOKEN) => {
    const res = await fetch(`http://127.0.0.1:${adminPort}/admin/videos/${route}`, {
      method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
    });
    return { status: res.status, json: await res.json() };
  };
  const block = (video, reason) => admin('POST', 'block', { video, reason });

  before(async () => {
    dir = makeWorkDir();
    adminPort = await freePort();
    await start();
    await server.stop(); // the tables are there now
    const raw = new Database(path.join(dir, 'cuevote.db'));
    raw.prepare("INSERT INTO users (id, email, name) VALUES ('owner', 'owner@example.test', 'Owner')").run();
    raw.prepare("INSERT INTO rooms (id, name, owner_id, is_public) VALUES ('party', 'Party', 'owner', 1)").run();
    raw.close();
    await start();
  });

  after(async () => {
    await server.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('by a link as a notice has it, or by its id', async () => {
    const forms = {
      dQw4w9WgXcQ: ['dQw4w9WgXcQ', ' https://www.youtube.com/watch?list=PL1&v=dQw4w9WgXcQ&t=4 ', 'https://youtu.be/dQw4w9WgXcQ?si=x', 'https://m.youtube.com/shorts/dQw4w9WgXcQ', 'music.youtube.com/watch?v=dQw4w9WgXcQ', 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0', 'https://youtube.com/live/dQw4w9WgXcQ'],
      'am:song:1440899467': ['am:song:1440899467', 'https://music.apple.com/nl/album/x/1440899000?i=1440899467', 'https://music.apple.com/nl/song/x/1440899467'],
      'am:video:1258705880': ['https://music.apple.com/us/music-video/x/1258705880'],
    };
    for (const [key, links] of Object.entries(forms)) {
      for (const video of links) {
        assert.deepEqual(await block(video, 'illegal'), { status: 200, json: { ok: true, action: 'block', video: key, reason: 'illegal', channels: 0, people: [] } }, video);
      }
      assert.deepEqual((await admin('POST', 'unblock', { video: links.at(-1) })).json, { ok: true, action: 'unblock', video: key, lifted: true });
      assert.equal((await admin('POST', 'unblock', { video: key })).json.lifted, false);
    }
    for (const video of ['', undefined, 7, 'a song', 'https://example.test/watch?v=dQw4w9WgXcQ', 'https://youtu.be/dQw4w9WgXcQQ', 'https://music.apple.com/nl/album/x/1440899000']) {
      const { status, json } = await block(video, 'illegal');
      assert.deepEqual([status, json.error], [400, 'unknown_video'], String(video));
    }
    assert.deepEqual([(await block('dQw4w9WgXcQ', 'boring')).json.error, (await block('dQw4w9WgXcQ')).json.error], ['unknown_reason', 'unknown_reason']);
    assert.equal((await admin('GET', 'blocked', undefined, 'wrong')).status, 401);
    assert.deepEqual((await admin('GET', 'blocked')).json, { videos: [] });
  });

  it('and it stays blocked after a restart', async () => {
    await block('dQw4w9WgXcQ', 'spam');
    await block('dQw4w9WgXcQ', 'illegal');
    await server.stop();
    await start();
    const { videos } = (await admin('GET', 'blocked')).json;
    assert.deepEqual(videos.map(({ id, reason }) => [id, reason]), [['dQw4w9WgXcQ', 'illegal']]);
    assert.ok(Math.abs(videos[0].created_at - Date.now() / 1000) < 60);

    const ws = await connect(server.port, { ip: '192.0.2.10' });
    await request(ws, { type: 'GUEST_SESSION', payload: {} }, (m) => m.type === 'GUEST_SESSION_OK');
    assert.equal((await joinRoom(ws, 'party')).type, 'state');
    const answer = await request(ws, { type: 'SUGGEST_SONG', payload: { query: 'https://youtu.be/dQw4w9WgXcQ' } }, (m) => m.type === 'error');
    assert.equal(answer.code, 'VIDEO_BLOCKED');
    ws.terminate();
  });
});
