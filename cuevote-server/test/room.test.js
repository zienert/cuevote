// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
require('./helpers/no-network');
const { describe, it, before, after, mock } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const { unknownFields } = require('./helpers/room-fields');
const { HOLD_BACK_BYTES, CUT_OFF_BYTES, WAITING_ANSWER_BYTES, readsNothing } = require('../unread');

let Room;
let db;
const newFields = new Set(); // sent to a client in any of these tests, but on no list

function mockWs(user = null) {
  const messages = [];
  return {
    id: 'mock-' + Math.random().toString(36).slice(2),
    readyState: 1,
    user,
    // Accepted the community rules (ACCEPT_TERMS), which suggesting needs.
    termsVersion: 1,
    send(data) {
      const message = JSON.parse(data);
      for (const field of unknownFields(message)) newFields.add(field);
      messages.push(message);
    },
    close() { this.readyState = 3; },
    _messages: messages,
  };
}

describe('Room', () => {
  before(() => {
    process.env.NODE_ENV = 'test';
    const testDir = __dirname;
    const dbFile = path.join(testDir, 'cuevote.db');
    for (const suffix of ['', '-wal', '-shm']) {
      try { fs.unlinkSync(dbFile + suffix); } catch {}
    }
    process.chdir(testDir);
    delete require.cache[require.resolve('../db')];
    delete require.cache[require.resolve('../Room')];
    delete require.cache[require.resolve('../logger')];
    delete require.cache[require.resolve('../migrator')];
    db = require('../db');
    Room = require('../Room');

    db.upsertUser({
      id: 'owner-1',
      email: 'owner@example.com',
      name: 'Room Owner',
      picture: '',
    });
    db.upsertUser({
      id: 'guest-1',
      email: 'guest@example.com',
      name: 'Guest User',
      picture: '',
    });
  });

  after(() => {
    // Room writes through the async worker thread, which keeps the process
    // alive after the last assertion. Without this the runner hangs on a
    // finished suite instead of exiting.
    try { require('../db-async').shutdown(); } catch { /* never started */ }
    const dbFile = path.join(__dirname, 'cuevote.db');
    for (const suffix of ['', '-wal', '-shm']) {
      try { fs.unlinkSync(dbFile + suffix); } catch {}
    }
  });

  describe('Construction', () => {
    it('should create a room with default state', () => {
      const room = new Room('test-room', 'Test Room', null, { owner_id: 'owner-1' });
      assert.equal(room.id, 'test-room');
      assert.equal(room.name, 'Test Room');
      assert.equal(room.state.isPlaying, false);
      assert.deepEqual(room.state.queue, []);
      assert.equal(room.state.suggestionsEnabled, true);
      room.destroy();
    });

    it('should respect metadata settings', () => {
      const room = new Room('test-room-2', 'Room 2', null, {
        owner_id: 'owner-1',
        captions_enabled: 1,
        auto_refill: 0,
        language_flag: 'en',
      });
      assert.equal(room.state.captionsEnabled, true);
      assert.equal(room.state.autoRefill, false);
      assert.equal(room.metadata.language_flag, 'en');
      room.destroy();
    });

    it('should carry the room provider into state and summary', () => {
      const youtube = new Room('provider-yt', 'YT', null, { owner_id: 'owner-1' });
      assert.equal(youtube.state.provider, 'youtube');
      assert.equal(youtube.getSummary().provider, 'youtube');
      youtube.destroy();

      const apple = new Room('provider-am', 'AM', null, { owner_id: 'owner-1', provider: 'apple' });
      assert.equal(apple.state.provider, 'apple');
      assert.equal(apple.getSummary().provider, 'apple');
      apple.destroy();

      const unknown = new Room('provider-x', 'X', null, { owner_id: 'owner-1', provider: 'spotify' });
      assert.equal(unknown.state.provider, 'youtube');
      unknown.destroy();
    });

    it('should never show or store what an Apple room is playing in the lobby', () => {
      db.createRoom({
        id: 'provider-am-lobby', name: 'AM Lobby', description: '', owner_id: 'owner-1',
        color: 'red', is_public: 1, password: null, provider: 'apple',
      });
      const room = new Room('provider-am-lobby', 'AM Lobby', null, { owner_id: 'owner-1', provider: 'apple' });
      room.state.currentTrack = { videoId: 'am:video:1258705880', title: 'New Rules', artist: 'Dua Lipa', thumbnail: 'https://example.com/a.jpg' };
      assert.equal(room.getSummary().currentTrack, null);
      room.persistLobbyPreview();
      assert.equal(db.getRoom('provider-am-lobby').lobby_preview, null);
      room.destroy();
    });
  });

  describe('Client Management', () => {
    it('should add and remove clients', () => {
      const room = new Room('client-room', 'Client Room', null, { owner_id: 'owner-1' });
      const ws = mockWs({ id: 'guest-1', name: 'Guest' });

      room.addClient(ws);
      assert.equal(room.clients.size, 1);

      room.removeClient(ws);
      assert.equal(room.clients.size, 0);
      room.destroy();
    });

    it('should send full state on addClient', () => {
      const room = new Room('state-room', 'State Room', null, { owner_id: 'owner-1' });
      const ws = mockWs({ id: 'guest-1', name: 'Guest' });

      room.addClient(ws);
      assert.equal(ws._messages.length, 1);
      assert.equal(ws._messages[0].type, 'state');
      assert.ok(ws._messages[0].payload.roomId);
      room.removeClient(ws);
      room.destroy();
    });

    it('should reject connections to deleted rooms', () => {
      const room = new Room('deleted-room', 'Deleted', null, { owner_id: 'owner-1' });
      room.deleted = true;
      const ws = mockWs({ id: 'guest-1', name: 'Guest' });

      room.addClient(ws);
      assert.equal(room.clients.size, 0);
      assert.equal(ws._messages[0].type, 'error');
      room.destroy();
    });
  });

  describe('Voting', () => {
    it('should handle upvote on a queued track', () => {
      const room = new Room('vote-room', 'Vote Room', null, { owner_id: 'owner-1' });
      room.state.queue = [
        { id: 'track-1', videoId: 'v1', title: 'Track 1', score: 0, voters: {} },
        { id: 'track-2', videoId: 'v2', title: 'Track 2', score: 0, voters: {} },
      ];
      room.state.currentTrack = room.state.queue[0];

      const ws = mockWs({ id: 'guest-1', name: 'Guest' });
      room.addClient(ws);

      room.handleVote(ws, { trackId: 'track-2', voteType: 'up' });
      const track = room.state.queue.find(t => t.id === 'track-2');
      assert.equal(track.score, 1);
      assert.equal(track.voters['guest-1'], 'up');
      room.destroy();
    });

    it('should toggle vote off when same type is sent twice', () => {
      const room = new Room('toggle-room', 'Toggle Room', null, { owner_id: 'owner-1' });
      room.state.queue = [
        { id: 'track-1', videoId: 'v1', title: 'Track 1', score: 0, voters: {} },
        { id: 'track-2', videoId: 'v2', title: 'Track 2', score: 0, voters: {} },
      ];
      room.state.currentTrack = room.state.queue[0];

      const ws = mockWs({ id: 'guest-1', name: 'Guest' });
      room.addClient(ws);

      room.handleVote(ws, { trackId: 'track-2', voteType: 'up' });
      room.handleVote(ws, { trackId: 'track-2', voteType: 'up' });
      const track = room.state.queue.find(t => t.id === 'track-2');
      assert.equal(track.score, 0);
      assert.equal(track.voters['guest-1'], undefined);
      room.destroy();
    });

    it('should reject votes from unauthenticated users', () => {
      const room = new Room('auth-vote-room', 'Auth Vote', null, { owner_id: 'owner-1' });
      room.state.queue = [
        { id: 'track-1', videoId: 'v1', title: 'T1', score: 0, voters: {} },
      ];
      const ws = mockWs(null);
      room.addClient(ws);

      room.handleVote(ws, { trackId: 'track-1', voteType: 'up' });
      const lastMsg = ws._messages[ws._messages.length - 1];
      assert.equal(lastMsg.type, 'error');
      // No identity at all — distinct from a room that requires an account.
      assert.equal(lastMsg.code, 'NO_IDENTITY');
      assert.ok(!/signed-in account/i.test(lastMsg.message), lastMsg.message);
      room.destroy();
    });

    it('should sort queue by score after voting', () => {
      const room = new Room('sort-room', 'Sort Room', null, { owner_id: 'owner-1' });
      room.state.queue = [
        { id: 'current', videoId: 'v0', title: 'Current', score: 0, voters: {} },
        { id: 'track-a', videoId: 'v1', title: 'A', score: 0, voters: {} },
        { id: 'track-b', videoId: 'v2', title: 'B', score: 0, voters: {} },
      ];
      room.state.currentTrack = room.state.queue[0];

      const ws = mockWs({ id: 'guest-1', name: 'Guest' });
      room.addClient(ws);

      room.handleVote(ws, { trackId: 'track-b', voteType: 'up' });
      assert.equal(room.state.queue[0].id, 'current');
      assert.equal(room.state.queue[1].id, 'track-b');
      assert.equal(room.state.queue[2].id, 'track-a');
      room.destroy();
    });
  });

  describe('Owner Controls', () => {
    it('should allow owner to update settings', () => {
      const room = new Room('settings-room', 'Settings', null, { owner_id: 'owner-1' });
      const ws = mockWs({ id: 'owner-1', name: 'Owner' });
      room.addClient(ws);

      room.handleUpdateSettings({ musicOnly: true, maxDuration: 300 });
      assert.equal(room.state.musicOnly, true);
      assert.equal(room.state.maxDuration, 300);
      room.destroy();
    });

    it('should handle next track', () => {
      const room = new Room('next-room', 'Next', null, { owner_id: 'owner-1' });
      room.state.queue = [
        { id: 'current', videoId: 'v1', title: 'Current Track', score: 0, voters: {}, duration: 200, artist: 'A', thumbnail: 'x' },
        { id: 'next', videoId: 'v2', title: 'Next Track', score: 0, voters: {}, duration: 200, artist: 'B', thumbnail: 'y' },
      ];
      room.state.currentTrack = room.state.queue[0];
      room.state.isPlaying = true;

      room.handleNextTrack();
      assert.equal(room.state.currentTrack.id, 'next');
      assert.equal(room.state.queue.length, 1);
      assert.ok(room.state.history.length >= 1);
      room.destroy();
    });

    it('resumes a paused track where it stopped, however long the pause', async () => {
      const room = new Room('pause-room', 'Pause', null, { owner_id: 'owner-1' });
      const owner = mockWs({ id: 'owner-1', name: 'Owner' });
      room.addClient(owner);
      room.state.queue = [{ id: 'current', videoId: 'v1', title: 'Current', score: 0, voters: {}, duration: 210, artist: 'A', thumbnail: 'x' }];
      room.state.currentTrack = { ...room.state.queue[0], startedAt: Date.now() - 60000 };
      room.state.isPlaying = true;
      room.tick();
      assert.equal(room.state.progress, 60);

      await room.handleMessage(owner, { type: 'PLAY_PAUSE', payload: false });
      assert.equal(room.state.progress, 60, 'the pause freezes the position');

      // Ten minutes later, longer than the track.
      room.state.currentTrack.startedAt -= 600000;
      await room.handleMessage(owner, { type: 'PLAY_PAUSE', payload: true });
      room.tick();
      assert.equal(room.state.currentTrack.id, 'current', 'not skipped');
      assert.ok(room.state.progress >= 60 && room.state.progress <= 61, `goes on at 60 s, got ${room.state.progress}`);
      room.destroy();
    });

    it('tells the clients where a paused track goes on', async () => {
      const room = new Room('pause-told-room', 'Pause', null, { owner_id: 'owner-1' });
      const owner = mockWs({ id: 'owner-1', name: 'Owner' });
      room.addClient(owner);
      room.state.queue = [{ id: 'current', videoId: 'v1', title: 'Current', score: 0, voters: {}, duration: 210, artist: 'A', thumbnail: 'x' }];
      room.state.currentTrack = { ...room.state.queue[0], startedAt: Date.now() - 60000 };
      room.state.isPlaying = true;
      room.tick();
      await room.handleMessage(owner, { type: 'PLAY_PAUSE', payload: false });

      // A player counts on from the last position it was told, and from the
      // moment it was told. Told nothing on play, it added the pause.
      owner._messages.length = 0;
      await room.handleMessage(owner, { type: 'PLAY_PAUSE', payload: true });
      room.flushBroadcast(); // the end of the broadcast window the pause opened
      const delta = owner._messages.find(m => m.type === 'state_delta' && m.payload.isPlaying === true);
      assert.ok(delta, 'a play delta is sent');
      assert.equal(delta.payload.progress, 60);
      room.destroy();
    });
  });

  describe('Playback Error Handling', () => {
    const seedQueue = (room) => {
      room.state.queue = [
        { id: 'a', videoId: 'vidA', title: 'A', score: 0, voters: {}, duration: 200, artist: 'A', thumbnail: 'x' },
        { id: 'b', videoId: 'vidB', title: 'B', score: 0, voters: {}, duration: 200, artist: 'B', thumbnail: 'y' },
        { id: 'c', videoId: 'vidC', title: 'C', score: 0, voters: {}, duration: 200, artist: 'C', thumbnail: 'z' },
      ];
      room.state.currentTrack = room.state.queue[0];
      room.state.isPlaying = true;
      // YouTube was asked about each of them when it was suggested.
      for (const { videoId, title, artist, thumbnail, duration } of room.state.queue) {
        db.upsertVideo({ id: videoId, title, artist, thumbnail, duration, category_id: '10', language: null });
      }
    };
    // YouTube API shape for a deleted/private video: no items returned
    const goneResponse = { ok: true, json: async () => ({ items: [] }) };

    it('should not double-skip on concurrent PLAYBACK_ERRORs for the same video', async () => {
      const room = new Room('pberr-dupe', 'PB Dupe', 'test-key', { owner_id: 'owner-1' });
      seedQueue(room);
      const originalFetch = global.fetch;
      const resolvers = [];
      global.fetch = () => new Promise((resolve) => resolvers.push(resolve));
      try {
        const ws = mockWs({ id: 'owner-1' });
        const p1 = room.handlePlaybackError(ws, { videoId: 'vidA', errorCode: 100 });
        const p2 = room.handlePlaybackError(ws, { videoId: 'vidA', errorCode: 100 });
        assert.equal(resolvers.length, 1, 'second concurrent check should be deduped');
        resolvers.forEach((resolve) => resolve(goneResponse));
        await Promise.all([p1, p2]);
        assert.equal(room.state.currentTrack.videoId, 'vidB');
        assert.equal(room.state.queue.length, 2);
      } finally {
        global.fetch = originalFetch;
        room.destroy();
      }
    });

    it('should not skip the successor when the queue advanced during the API check', async () => {
      const room = new Room('pberr-advance', 'PB Advance', 'test-key', { owner_id: 'owner-1' });
      seedQueue(room);
      const originalFetch = global.fetch;
      let resolveFetch;
      global.fetch = () => new Promise((resolve) => { resolveFetch = resolve; });
      try {
        const ws = mockWs({ id: 'owner-1' });
        const pending = room.handlePlaybackError(ws, { videoId: 'vidA', errorCode: 100 });
        room.handleNextTrack(); // tick()-style auto-advance while the check is in flight
        assert.equal(room.state.currentTrack.videoId, 'vidB');
        resolveFetch(goneResponse);
        await pending;
        assert.equal(room.state.currentTrack.videoId, 'vidB', 'stale error must not skip the successor track');
        assert.equal(room.state.queue.length, 2);
      } finally {
        global.fetch = originalFetch;
        room.destroy();
      }
    });

    // YouTube calls these videos fine, yet the host cannot play them: blocked
    // in the host's country, too slow to start, or the check itself failed.
    const playableResponse = {
      ok: true,
      json: async () => ({ items: [{ status: { privacyStatus: 'public', uploadStatus: 'processed', embeddable: true }, contentDetails: {} }] }),
    };
    const withFetch = async (response, run) => {
      const originalFetch = global.fetch;
      global.fetch = async () => response;
      try { await run(); } finally { global.fetch = originalFetch; }
    };

    it('moves on at once from a video that cannot play here and never pauses', async () => {
      const room = new Room('pberr-here', 'PB Here', 'test-key', { owner_id: 'owner-1' });
      seedQueue(room);
      const owner = mockWs({ id: 'owner-1' });
      room.addClient(owner);
      try {
        await withFetch(playableResponse, () => room.handlePlaybackError(owner, { videoId: 'vidA', errorCode: 150 }));
        assert.equal(room.state.currentTrack.videoId, 'vidB');
        assert.equal(room.state.isPlaying, true, 'the room keeps playing');
        assert.ok(!room.state.history.some(t => t.videoId === 'vidA'), 'a track that never played stays out of the history');
        assert.ok(owner._messages.some(m => m.type === 'VIDEO_STATUS' && m.payload.status === 'ip_blocked'));
      } finally {
        room.destroy();
      }
    });

    it('tells only the host why a video did not play', async (t) => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const room = new Room('pberr-why', 'PB Why', 'test-key', { owner_id: 'owner-1' });
      seedQueue(room);
      const [owner, guest, other] = [{ id: 'owner-1' }, { id: 'guest:1', isGuest: true }, null].map(user => mockWs(user));
      for (const ws of [owner, guest, other]) room.clients.add(ws);
      const heard = (ws) => ws._messages.filter(m => m.type === 'VIDEO_STATUS').map(m => [m.payload.videoId, m.payload.status, m.payload.title]);
      const privateResponse = { ok: true, json: async () => ({ items: [{ status: { privacyStatus: 'private' } }] }) };
      try {
        await withFetch(playableResponse, () => room.handlePlaybackError(owner, { videoId: 'vidA', errorCode: 150 }));
        await withFetch(playableResponse, () => room.handlePlaybackError(owner, { videoId: 'vidB', errorCode: 150 }));
        t.mock.timers.tick(2000); // the second in a row waits
        await withFetch(privateResponse, () => room.handlePlaybackError(owner, { videoId: 'vidC', errorCode: 150 }));
        assert.deepEqual(heard(owner), [['vidA', 'ip_blocked', 'A'], ['vidB', 'ip_blocked', 'B'], ['vidC', 'private', 'C']]);
        for (const ws of [guest, other]) assert.deepEqual(heard(ws), heard(owner).map(([id, , title]) => [id, 'unavailable', title]));
      } finally {
        room.destroy();
      }
    });

    it('waits longer before each further track in a row that cannot play', async (t) => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const room = new Room('pberr-run', 'PB Run', 'test-key', { owner_id: 'owner-1' });
      seedQueue(room);
      room.state.queue.push({ id: 'd', videoId: 'vidD', title: 'D', score: 0, voters: {}, duration: 200, artist: 'D', thumbnail: 'w' });
      Object.assign(room.state.queue[2], { score: 2, voters: { u1: 'up', u2: 'up' } });
      const owner = mockWs({ id: 'owner-1' });
      try {
        await withFetch(playableResponse, async () => {
          await room.handlePlaybackError(owner, { videoId: 'vidA', errorCode: 150 });
          assert.equal(room.state.currentTrack.videoId, 'vidB', 'the first failure moves on at once');
          await room.handlePlaybackError(owner, { videoId: 'vidB', errorCode: 150 });
          await room.handlePlaybackError(owner, { videoId: 'vidB', errorCode: 'stuck_on_load' });
          t.mock.timers.tick(1999);
          assert.equal(room.state.currentTrack.videoId, 'vidB', 'the second in a row waits');
          t.mock.timers.tick(1);
          assert.equal(room.state.currentTrack.videoId, 'vidC', 'after 2 s, once');
          await room.handlePlaybackError(owner, { videoId: 'vidC', errorCode: 150 });
          t.mock.timers.tick(3999);
          assert.equal(room.state.currentTrack.videoId, 'vidC');
          t.mock.timers.tick(1);
          assert.equal(room.state.currentTrack.videoId, 'vidD', 'the third waits 4 s');
          assert.equal(room.state.isPlaying, true);
          // The first two are dropped. From the third in a row on, the host
          // is the likely cause: a wish gets one more try at the end.
          assert.deepEqual(room.state.queue.map(e => e.videoId), ['vidD', 'vidC']);
          const back = room.state.queue[1];
          assert.notEqual(back.id, 'c', 'as a new entry');
          assert.equal(back.retried, true);
          assert.equal(back.score, 2, 'with its votes');
          assert.deepEqual(back.voters, { u1: 'up', u2: 'up' });
          assert.ok(!room.state.history.some(e => ['vidA', 'vidB', 'vidC'].includes(e.videoId)), 'none of them played');
          // The Auto-DJ leaves the dropped ones alone for a while.
          assert.ok(room.ipBlockedVideos.has('vidA') && room.ipBlockedVideos.has('vidB'));
          assert.ok(!room.ipBlockedVideos.has('vidC'), 'the wish waiting for its second try is not dropped');
        });
      } finally {
        room.destroy();
      }
    });

    it('starts counting again once a track plays', async (t) => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const room = new Room('pberr-reset', 'PB Reset', 'test-key', { owner_id: 'owner-1' });
      seedQueue(room);
      const owner = mockWs({ id: 'owner-1' });
      room.addClient(owner);
      try {
        await withFetch(playableResponse, async () => {
          await room.handlePlaybackError(owner, { videoId: 'vidA', errorCode: 150 });
          await room.handleMessage(owner, { type: 'UPDATE_DURATION', payload: 200 });
          await room.handlePlaybackError(owner, { videoId: 'vidB', errorCode: 150 });
          assert.equal(room.state.currentTrack.videoId, 'vidC', 'no wait after a track that played');
        });
      } finally {
        room.destroy();
      }
    });

    it('does not move on when the host paused during the wait', async (t) => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const room = new Room('pberr-paused', 'PB Paused', 'test-key', { owner_id: 'owner-1' });
      seedQueue(room);
      const owner = mockWs({ id: 'owner-1' });
      room.addClient(owner);
      try {
        await withFetch(playableResponse, async () => {
          await room.handlePlaybackError(owner, { videoId: 'vidA', errorCode: 150 });
          await room.handlePlaybackError(owner, { videoId: 'vidB', errorCode: 150 });
          await room.handleMessage(owner, { type: 'PLAY_PAUSE', payload: false });
          t.mock.timers.tick(2000);
          assert.equal(room.state.currentTrack.videoId, 'vidB');
          assert.equal(room.state.isPlaying, false, 'the pause stands');
          await room.handleMessage(owner, { type: 'PLAY_PAUSE', payload: true });
          t.mock.timers.tick(60000);
          assert.equal(room.state.currentTrack.videoId, 'vidB', 'playing again tries the track again');
        });
      } finally {
        room.destroy();
      }
    });

    it('stays with a track that starts during the wait', async (t) => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const room = new Room('pberr-late', 'PB Late', 'test-key', { owner_id: 'owner-1' });
      seedQueue(room);
      const owner = mockWs({ id: 'owner-1' });
      room.addClient(owner);
      try {
        await withFetch(playableResponse, async () => {
          await room.handlePlaybackError(owner, { videoId: 'vidA', errorCode: 150 });
          await room.handlePlaybackError(owner, { videoId: 'vidB', errorCode: 150 });
          await room.handleMessage(owner, { type: 'UPDATE_DURATION', payload: { duration: 200, trackId: 'b' } });
          t.mock.timers.tick(60000);
          assert.equal(room.state.currentTrack.videoId, 'vidB', 'a track that plays stays');
          assert.equal(room.state.isPlaying, true);
        });
      } finally {
        room.destroy();
      }
    });

    it('gives a slow start 15 s and stays with the track once it plays', async (t) => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const room = new Room('pberr-slow', 'PB Slow', 'test-key', { owner_id: 'owner-1' });
      seedQueue(room);
      const owner = mockWs({ id: 'owner-1' });
      room.addClient(owner);
      try {
        await withFetch(playableResponse, async () => {
          await room.handlePlaybackError(owner, { videoId: 'vidA', trackId: 'a', errorCode: 'stuck_on_load' });
          t.mock.timers.tick(14999);
          assert.equal(room.state.currentTrack.videoId, 'vidA', 'a slow start gets time');
          await room.handleMessage(owner, { type: 'UPDATE_DURATION', payload: { duration: 200, trackId: 'a' } });
          t.mock.timers.tick(60000);
          assert.equal(room.state.currentTrack.videoId, 'vidA', 'and the track stays once it plays');
          await room.handlePlaybackError(owner, { videoId: 'vidA', trackId: 'a', errorCode: 'stall' });
          t.mock.timers.tick(14999);
          assert.equal(room.state.currentTrack.videoId, 'vidA');
          t.mock.timers.tick(1);
          assert.equal(room.state.currentTrack.videoId, 'vidB', 'a stall that does not end gives way after 15 s');
        });
      } finally {
        room.destroy();
      }
    });

    it('waits for the host when an error comes in while the room is paused', async () => {
      const room = new Room('pberr-pause-err', 'PB Pause Err', 'test-key', { owner_id: 'owner-1' });
      seedQueue(room);
      const owner = mockWs({ id: 'owner-1' });
      room.addClient(owner);
      try {
        await room.handleMessage(owner, { type: 'PLAY_PAUSE', payload: false });
        await withFetch(playableResponse, () => room.handlePlaybackError(owner, { videoId: 'vidA', errorCode: 150 }));
        assert.equal(room.state.currentTrack.videoId, 'vidA');
        assert.equal(room.state.isPlaying, false, 'the music does not start by itself');
      } finally {
        room.destroy();
      }
    });

    it('ignores an error for an earlier entry of the same video', async () => {
      const room = new Room('pberr-entry', 'PB Entry', 'test-key', { owner_id: 'owner-1' });
      seedQueue(room);
      const owner = mockWs({ id: 'owner-1' });
      room.addClient(owner);
      try {
        await withFetch(playableResponse, () => room.handlePlaybackError(owner, { videoId: 'vidA', trackId: 'old-entry', errorCode: 150 }));
        assert.equal(room.state.currentTrack.id, 'a');
      } finally {
        room.destroy();
      }
    });

    it('stays with a track that another owner device plays', async () => {
      const room = new Room('pberr-two', 'PB Two', 'test-key', { owner_id: 'owner-1' });
      seedQueue(room);
      const player = mockWs({ id: 'owner-1' });
      const phone = mockWs({ id: 'owner-1' });
      room.addClient(player);
      room.addClient(phone);
      try {
        await room.handleMessage(player, { type: 'UPDATE_DURATION', payload: { duration: 200, trackId: 'a', audible: true } });
        await withFetch(playableResponse, () => room.handlePlaybackError(phone, { videoId: 'vidA', trackId: 'a', errorCode: 150 }));
        assert.equal(room.state.currentTrack.videoId, 'vidA', "the phone's error is its own");
        room.removeClient(player);
        await withFetch(playableResponse, () => room.handlePlaybackError(phone, { videoId: 'vidA', trackId: 'a', errorCode: 150 }));
        assert.equal(room.state.currentTrack.videoId, 'vidB', 'once the player is gone, the error counts');
      } finally {
        room.destroy();
      }
    });

    it('gives an error on a muted device time, and stays when the device the room hears plays', async (t) => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const room = new Room('pberr-muted', 'PB Muted', 'test-key', { owner_id: 'owner-1' });
      seedQueue(room);
      const speaker = mockWs({ id: 'owner-1' });
      const phone = mockWs({ id: 'owner-1' });
      room.addClient(speaker);
      room.addClient(phone);
      try {
        await withFetch(playableResponse, () => room.handlePlaybackError(phone, { videoId: 'vidA', trackId: 'a', errorCode: 150, audible: false }));
        t.mock.timers.tick(14000);
        assert.equal(room.state.currentTrack.videoId, 'vidA', 'a muted device gets no say at once');
        await room.handleMessage(speaker, { type: 'UPDATE_DURATION', payload: { duration: 200, trackId: 'a', audible: true } });
        t.mock.timers.tick(60000);
        assert.equal(room.state.currentTrack.videoId, 'vidA', 'and the track stays once the room hears it');
      } finally {
        room.destroy();
      }
    });

    it('does not let a muted device that plays hide an error on the device the room hears', async () => {
      const room = new Room('pberr-muted-shield', 'PB Muted Shield', 'test-key', { owner_id: 'owner-1' });
      seedQueue(room);
      const speaker = mockWs({ id: 'owner-1' });
      const phone = mockWs({ id: 'owner-1' });
      room.addClient(speaker);
      room.addClient(phone);
      try {
        await room.handleMessage(phone, { type: 'UPDATE_DURATION', payload: { duration: 200, trackId: 'a', audible: false } });
        await withFetch(playableResponse, () => room.handlePlaybackError(speaker, { videoId: 'vidA', trackId: 'a', errorCode: 150, audible: true }));
        assert.equal(room.state.currentTrack.videoId, 'vidB');
      } finally {
        room.destroy();
      }
    });

    it("lets a muted phone's report neither call off nor slow down a move on the speakers need", async (t) => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const room = new Room('pberr-muted-move', 'PB Muted Move', 'test-key', { owner_id: 'owner-1' });
      seedQueue(room);
      const speaker = mockWs({ id: 'owner-1' });
      const phone = mockWs({ id: 'owner-1' });
      room.addClient(speaker);
      room.addClient(phone);
      try {
        await withFetch(playableResponse, async () => {
          await room.handlePlaybackError(speaker, { videoId: 'vidA', trackId: 'a', errorCode: 150, audible: true });
          await room.handlePlaybackError(speaker, { videoId: 'vidB', trackId: 'b', errorCode: 150, audible: true });
        });
        await room.handleMessage(phone, { type: 'UPDATE_DURATION', payload: { duration: 200, trackId: 'b', audible: false } });
        t.mock.timers.tick(2000);
        assert.equal(room.state.currentTrack.videoId, 'vidC', 'the move on goes ahead after its 2 s');
      } finally {
        room.destroy();
      }
    });

    it('stays with a track that starts late on the muted device that reported it stuck', async (t) => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const room = new Room('pberr-muted-late', 'PB Muted Late', 'test-key', { owner_id: 'owner-1' });
      seedQueue(room);
      const host = mockWs({ id: 'owner-1' });
      room.addClient(host);
      try {
        await withFetch(playableResponse, () => room.handlePlaybackError(host, { videoId: 'vidA', trackId: 'a', errorCode: 'stuck_on_load', audible: false }));
        t.mock.timers.tick(10000);
        await room.handleMessage(host, { type: 'UPDATE_DURATION', payload: { duration: 200, trackId: 'a', audible: false } });
        t.mock.timers.tick(60000);
        assert.equal(room.state.currentTrack.videoId, 'vidA');
      } finally {
        room.destroy();
      }
    });

    it('drops an error when the muted device that reported it starts playing during the check', async () => {
      const room = new Room('pberr-muted-check', 'PB Muted Check', 'test-key', { owner_id: 'owner-1' });
      seedQueue(room);
      const host = mockWs({ id: 'owner-1' });
      room.addClient(host);
      let resolveFetch;
      const originalFetch = global.fetch;
      global.fetch = () => new Promise((resolve) => { resolveFetch = resolve; });
      try {
        const pending = room.handlePlaybackError(host, { videoId: 'vidA', trackId: 'a', errorCode: 150, audible: false });
        await room.handleMessage(host, { type: 'UPDATE_DURATION', payload: { duration: 200, trackId: 'a', audible: false } });
        resolveFetch(playableResponse);
        await pending;
        assert.equal(room.state.currentTrack.videoId, 'vidA');
        assert.equal(room.failedTrackMove, null);
      } finally {
        global.fetch = originalFetch;
        room.destroy();
      }
    });

    it('counts a device as one the room hears from its report after unmuting', async () => {
      const room = new Room('pberr-unmute', 'PB Unmute', 'test-key', { owner_id: 'owner-1' });
      seedQueue(room);
      const speaker = mockWs({ id: 'owner-1' });
      const phone = mockWs({ id: 'owner-1' });
      room.addClient(speaker);
      room.addClient(phone);
      try {
        await room.handleMessage(speaker, { type: 'UPDATE_DURATION', payload: { duration: 200, trackId: 'a', audible: false } });
        await room.handleMessage(speaker, { type: 'UPDATE_DURATION', payload: { duration: 200, trackId: 'a', audible: true } });
        await withFetch(playableResponse, () => room.handlePlaybackError(phone, { videoId: 'vidA', trackId: 'a', errorCode: 'stuck_on_load', audible: false }));
        assert.equal(room.failedTrackMove, null, "the phone's error is its own");
        assert.equal(room.state.currentTrack.videoId, 'vidA');
      } finally {
        room.destroy();
      }
    });

    it('lets the Auto-DJ pick the songs of a long run of failures again once music plays', async (t) => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const room = new Room('pberr-runend', 'PB Run End', 'test-key', { owner_id: 'owner-1' });
      seedQueue(room);
      room.state.queue.push({ id: 'd', videoId: 'vidD', title: 'D', score: 0, voters: {}, duration: 200, artist: 'D', thumbnail: 'w' },
        { id: 'e', videoId: 'vidE', title: 'E', score: 0, voters: {}, duration: 200, artist: 'E', thumbnail: 'w' });
      for (const entry of room.state.queue) entry.suggestedBy = 'System';
      const owner = mockWs({ id: 'owner-1' });
      room.addClient(owner);
      const run = ['vidA', 'vidB', 'vidC', 'vidD'];
      try {
        await withFetch(playableResponse, async () => {
          await room.handlePlaybackError(owner, { videoId: 'vidA', errorCode: 150 });
          await room.handlePlaybackError(owner, { videoId: 'vidB', errorCode: 150 });
          t.mock.timers.tick(2000);
          await room.handlePlaybackError(owner, { videoId: 'vidC', errorCode: 150 });
          t.mock.timers.tick(4000);
          await room.handlePlaybackError(owner, { videoId: 'vidD', errorCode: 150 });
          t.mock.timers.tick(8000);
        });
        assert.ok(run.every(v => room.ipBlockedVideos.has(v)));
        await room.handleMessage(owner, { type: 'UPDATE_DURATION', payload: { duration: 200, trackId: 'e', audible: true } });
        assert.ok(!run.some(v => room.ipBlockedVideos.has(v)), 'the host was the cause, not the songs');
      } finally {
        room.destroy();
      }
    });

    it('keeps the mark of a single failure once music plays', async () => {
      const room = new Room('pberr-single', 'PB Single', 'test-key', { owner_id: 'owner-1' });
      seedQueue(room);
      const owner = mockWs({ id: 'owner-1' });
      room.addClient(owner);
      try {
        await withFetch(playableResponse, () => room.handlePlaybackError(owner, { videoId: 'vidA', errorCode: 150 }));
        await room.handleMessage(owner, { type: 'UPDATE_DURATION', payload: { duration: 200, trackId: 'b', audible: true } });
        assert.ok(room.ipBlockedVideos.has('vidA'), "a single failure is the song's own");
      } finally {
        room.destroy();
      }
    });

    it('lets a device the room hears take over a waiting move that a muted phone started', async (t) => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const room = new Room('pberr-takeover', 'PB Takeover', 'test-key', { owner_id: 'owner-1' });
      seedQueue(room);
      const speaker = mockWs({ id: 'owner-1' });
      const phone = mockWs({ id: 'owner-1' });
      room.addClient(speaker);
      room.addClient(phone);
      try {
        await withFetch(playableResponse, async () => {
          await room.handlePlaybackError(phone, { videoId: 'vidA', trackId: 'a', errorCode: 150, audible: false });
          await room.handlePlaybackError(speaker, { videoId: 'vidA', trackId: 'a', errorCode: 150, audible: true });
        });
        await room.handleMessage(phone, { type: 'UPDATE_DURATION', payload: { duration: 200, trackId: 'a', audible: false } });
        t.mock.timers.tick(15000);
        assert.equal(room.state.currentTrack.videoId, 'vidB', 'the muted phone cannot hold the room on it');
      } finally {
        room.destroy();
      }
    });

    it('drops a wish that fails on its second try, so nothing loops', async (t) => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const room = new Room('pberr-loop', 'PB Loop', 'test-key', { owner_id: 'owner-1' });
      seedQueue(room);
      room.state.queue.push({ id: 'd', videoId: 'vidD', title: 'D', score: 0, voters: {}, duration: 200, artist: 'D', thumbnail: 'w' });
      const owner = mockWs({ id: 'owner-1' });
      try {
        await withFetch(playableResponse, async () => {
          // A host who can play nothing: every track fails, each after its wait.
          for (let i = 0; i < 12 && room.state.currentTrack; i++) {
            await room.handlePlaybackError(owner, { videoId: room.state.currentTrack.videoId, errorCode: 150 });
            t.mock.timers.tick(60000);
          }
        });
        assert.equal(room.state.currentTrack, null, 'every wish had its two tries, then the queue ran out');
        assert.deepEqual(room.state.queue, []);
      } finally {
        room.destroy();
      }
    });

    it('never puts a wish straight back when nothing else is queued', async (t) => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const room = new Room('pberr-alone', 'PB Alone', 'test-key', { owner_id: 'owner-1' });
      seedQueue(room);
      const owner = mockWs({ id: 'owner-1' });
      try {
        await withFetch(playableResponse, async () => {
          await room.handlePlaybackError(owner, { videoId: 'vidA', errorCode: 150 });
          await room.handlePlaybackError(owner, { videoId: 'vidB', errorCode: 150 });
          t.mock.timers.tick(2000);
          await room.handlePlaybackError(owner, { videoId: 'vidC', errorCode: 150 });
          t.mock.timers.tick(4000);
        });
        assert.equal(room.state.currentTrack, null, 'the last track is dropped, not looped');
      } finally {
        room.destroy();
      }
    });

    it('drops a failing track on a skip by hand instead of giving it one more try', async (t) => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const room = new Room('pberr-skip', 'PB Skip', 'test-key', { owner_id: 'owner-1' });
      seedQueue(room);
      room.state.queue.push({ id: 'd', videoId: 'vidD', title: 'D', score: 0, voters: {}, duration: 200, artist: 'D', thumbnail: 'w' });
      const owner = mockWs({ id: 'owner-1' });
      room.addClient(owner);
      try {
        await withFetch(playableResponse, async () => {
          await room.handlePlaybackError(owner, { videoId: 'vidA', errorCode: 150 });
          await room.handlePlaybackError(owner, { videoId: 'vidB', errorCode: 150 });
          t.mock.timers.tick(2000);
          await room.handlePlaybackError(owner, { videoId: 'vidC', errorCode: 150 });
        });
        await room.handleMessage(owner, { type: 'NEXT_TRACK' });
        assert.deepEqual(room.state.queue.map(e => e.videoId), ['vidD']);
        assert.ok(!room.state.history.some(e => e.videoId === 'vidC'));
      } finally {
        room.destroy();
      }
    });

    it("gives the Auto-DJ's picks no second try", async (t) => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const room = new Room('pberr-autodj', 'PB AutoDJ', 'test-key', { owner_id: 'owner-1' });
      seedQueue(room);
      room.state.queue[2].suggestedBy = 'System';
      room.state.queue.push({ id: 'd', videoId: 'vidD', title: 'D', score: 0, voters: {}, duration: 200, artist: 'D', thumbnail: 'w' });
      const owner = mockWs({ id: 'owner-1' });
      try {
        await withFetch(playableResponse, async () => {
          await room.handlePlaybackError(owner, { videoId: 'vidA', errorCode: 150 });
          await room.handlePlaybackError(owner, { videoId: 'vidB', errorCode: 150 });
          t.mock.timers.tick(2000);
          await room.handlePlaybackError(owner, { videoId: 'vidC', errorCode: 150 });
          t.mock.timers.tick(4000);
        });
        assert.deepEqual(room.state.queue.map(e => e.videoId), ['vidD']);
      } finally {
        room.destroy();
      }
    });

    it('gives the wish of somebody shut out meanwhile no second try', async (t) => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const moderation = require('../moderation');
      const owner = mockWs({ id: 'owner-1' });
      for (const [how, shutOut] of Object.entries({
        banned: () => moderation.banUser('guest-1'),
        removed: (id) => db.addRoomRemoval(id, 'guest-1', 'Guest User'),
        welcome: () => {},
      })) {
        const id = `pberr-${how}`;
        db.createRoom({ id, name: how, description: '', owner_id: 'owner-1', color: 'x', is_public: 1, password: null });
        const room = new Room(id, how, 'test-key', { owner_id: 'owner-1' });
        seedQueue(room);
        room.state.queue[2].suggestedBy = 'guest-1';
        room.state.queue.push({ id: 'd', videoId: 'vidD', title: 'D', score: 0, voters: {}, duration: 200, artist: 'D', thumbnail: 'w' });
        try {
          await withFetch(playableResponse, async () => {
            await room.handlePlaybackError(owner, { videoId: 'vidA', errorCode: 150 });
            await room.handlePlaybackError(owner, { videoId: 'vidB', errorCode: 150 });
            t.mock.timers.tick(2000);
            assert.equal(room.state.currentTrack.videoId, 'vidC');
            shutOut(id); // what plays now stays, so the wish is still there
            await room.handlePlaybackError(owner, { videoId: 'vidC', errorCode: 150 });
            t.mock.timers.tick(4000);
          });
          assert.deepEqual(room.state.queue.map(e => e.videoId), how === 'welcome' ? ['vidD', 'vidC'] : ['vidD'], how);
        } finally {
          room.destroy();
          moderation.unbanUser('guest-1');
        }
      }
    });

    it('makes a wish that plays on its second try an ordinary track again', async (t) => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const room = new Room('pberr-second', 'PB Second', 'test-key', { owner_id: 'owner-1' });
      seedQueue(room);
      room.state.queue.push({ id: 'd', videoId: 'vidD', title: 'D', score: 0, voters: {}, duration: 200, artist: 'D', thumbnail: 'w' });
      const owner = mockWs({ id: 'owner-1' });
      room.addClient(owner);
      try {
        await withFetch(playableResponse, async () => {
          await room.handlePlaybackError(owner, { videoId: 'vidA', errorCode: 150 });
          await room.handlePlaybackError(owner, { videoId: 'vidB', errorCode: 150 });
          t.mock.timers.tick(2000);
          await room.handlePlaybackError(owner, { videoId: 'vidC', errorCode: 150 });
          t.mock.timers.tick(4000);
        });
        await room.handleMessage(owner, { type: 'NEXT_TRACK' });
        assert.equal(room.state.currentTrack.videoId, 'vidC');
        assert.equal(room.state.currentTrack.retried, true);
        await room.handleMessage(owner, { type: 'UPDATE_DURATION', payload: { duration: 200, trackId: room.state.currentTrack.id } });
        assert.equal(room.state.currentTrack.retried, undefined);
      } finally {
        room.destroy();
      }
    });

    it('puts the wishes waiting for a second try back in their place once music plays again', async (t) => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const room = new Room('pberr-back', 'PB Back', 'test-key', { owner_id: 'owner-1' });
      seedQueue(room);
      Object.assign(room.state.queue[2], { score: 2, voters: { u1: 'up', u2: 'up' } });
      room.state.queue.push(
        { id: 'd', videoId: 'vidD', title: 'D', score: 0, voters: {}, duration: 200, artist: 'D', thumbnail: 'w' },
        { id: 'e', videoId: 'vidE', title: 'E', score: 1, voters: { u1: 'up' }, duration: 200, artist: 'E', thumbnail: 'w' },
      );
      const owner = mockWs({ id: 'owner-1' });
      room.addClient(owner);
      try {
        await withFetch(playableResponse, async () => {
          await room.handlePlaybackError(owner, { videoId: 'vidA', errorCode: 150 });
          await room.handlePlaybackError(owner, { videoId: 'vidB', errorCode: 150 });
          t.mock.timers.tick(2000);
          await room.handlePlaybackError(owner, { videoId: 'vidC', errorCode: 150 });
          t.mock.timers.tick(4000);
        });
        assert.deepEqual(room.state.queue.map(e => e.videoId), ['vidD', 'vidE', 'vidC']);
        await room.handleMessage(owner, { type: 'UPDATE_DURATION', payload: { duration: 200, trackId: 'd', audible: true } });
        assert.deepEqual(room.state.queue.map(e => e.videoId), ['vidD', 'vidC', 'vidE'], 'by its votes again');
        assert.ok(!room.state.queue.some(e => e.retried));
      } finally {
        room.destroy();
      }
    });

    it('stops asking YouTube once a run points to the host, and waits half a minute at most', async (t) => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const room = new Room('pberr-quota', 'PB Quota', 'test-key', { owner_id: 'owner-1' });
      room.state.queue = Array.from({ length: 9 }, (_, i) => ({
        id: `t${i}`, videoId: `vid${i}`, title: `T${i}`, score: 0, voters: {}, duration: 200, artist: 'X', thumbnail: 'w', suggestedBy: 'System',
      }));
      room.state.currentTrack = room.state.queue[0];
      room.state.isPlaying = true;
      const owner = mockWs({ id: 'owner-1' });
      let checks = 0;
      const originalFetch = global.fetch;
      global.fetch = async () => { checks += 1; return playableResponse; };
      try {
        for (let i = 0; i < 8; i++) {
          assert.equal(room.state.currentTrack.videoId, `vid${i}`);
          await room.handlePlaybackError(owner, { videoId: `vid${i}`, errorCode: 150 });
          t.mock.timers.tick(30000);
        }
        assert.equal(room.state.currentTrack.videoId, 'vid8', 'every next try within half a minute');
        assert.equal(checks, 3, 'YouTube is asked about the first three only');
      } finally {
        global.fetch = originalFetch;
        room.destroy();
      }
    });

    describe('Auto-DJ and songs that failed here', () => {
      const song = (n) => ({ id: `h${n}`, videoId: `vid${n}`, title: `Song ${n}`, artist: 'X', duration: 200, thumbnail: 't' });
      const idleRoom = (name) => {
        const room = new Room(name, name, 'test-key', { owner_id: 'owner-1' });
        Object.assign(room.state, { queue: [], currentTrack: null, isPlaying: false, autoRefill: true });
        return room;
      };

      it('picks songs that played, even lately, before songs that failed here', async () => {
        const room = idleRoom('refill-failed');
        room.state.history = [song(1), song(2), song(3)];
        room.state.duplicateCooldown = 10;
        room.markFailedHere('vid1');
        room.markFailedHere('vid2');
        try {
          await room.populateQueueFromHistory();
          assert.deepEqual(room.state.queue.map(t => t.videoId), ['vid3']);
        } finally {
          room.destroy();
        }
      });

      it('does not ask YouTube while a run of failures points to the host', async () => {
        const originalFetch = global.fetch;
        let checks = 0;
        global.fetch = async () => { checks += 1; return { ok: true, json: async () => ({ items: [] }) }; };
        const room = idleRoom('refill-quota');
        // A guest joining an idle room with history starts a refill at once.
        room.addClient(mockWs({ id: 'guest-1' }));
        room.state.history = [song(1)];
        room.failedTrackStreak = 3;
        try {
          await room.populateQueueFromHistory();
          assert.equal(checks, 0);
          assert.deepEqual(room.state.queue.map(t => t.videoId), ['vid1'], 'the Auto-DJ still tries');
        } finally {
          global.fetch = originalFetch;
          room.destroy();
        }
      });

      it('tries songs that failed here again when nothing else is left, the oldest failure first', async () => {
        const room = idleRoom('refill-again');
        room.state.history = [song(1), song(2)];
        room.ipBlockedVideos.set('vid1', { failCount: 1, lastFailedAt: Date.now() - 1000 });
        room.ipBlockedVideos.set('vid2', { failCount: 1, lastFailedAt: Date.now() - 60000 });
        try {
          await room.populateQueueFromHistory();
          assert.deepEqual(room.state.queue.map(t => t.videoId), ['vid2', 'vid1']);
          assert.equal(room.state.isPlaying, true, 'the room keeps trying');
        } finally {
          room.destroy();
        }
      });
    });

    it('drops an error when the track starts playing during the check', async () => {
      const room = new Room('pberr-race', 'PB Race', 'test-key', { owner_id: 'owner-1' });
      seedQueue(room);
      const owner = mockWs({ id: 'owner-1' });
      room.addClient(owner);
      const originalFetch = global.fetch;
      let resolveFetch;
      global.fetch = () => new Promise((resolve) => { resolveFetch = resolve; });
      try {
        const pending = room.handlePlaybackError(owner, { videoId: 'vidA', trackId: 'a', errorCode: 150 });
        await room.handleMessage(owner, { type: 'UPDATE_DURATION', payload: { duration: 200, trackId: 'a' } });
        resolveFetch(playableResponse);
        await pending;
        assert.equal(room.state.currentTrack.videoId, 'vidA', 'the error is out of date');
        assert.equal(room.failedTrackMove, null);
      } finally {
        global.fetch = originalFetch;
        room.destroy();
      }
    });

    it('keeps a failed track out of the history when its time runs out during the wait', async (t) => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const room = new Room('pberr-clock', 'PB Clock', 'test-key', { owner_id: 'owner-1' });
      seedQueue(room);
      const owner = mockWs({ id: 'owner-1' });
      try {
        await withFetch(playableResponse, async () => {
          await room.handlePlaybackError(owner, { videoId: 'vidA', errorCode: 150 });
          await room.handlePlaybackError(owner, { videoId: 'vidB', errorCode: 150 });
        });
        room.state.currentTrack.startedAt = Date.now() - 300 * 1000; // past its 200 s
        room.tick();
        assert.equal(room.state.currentTrack.videoId, 'vidC');
        assert.ok(!room.state.history.some(e => e.videoId === 'vidB'), 'it never played');
        assert.equal(room.failedTrackMove, null);
      } finally {
        room.destroy();
      }
    });

    it('keeps a failed track out of the history when the host deletes it during the wait', async (t) => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const room = new Room('pberr-del', 'PB Del', 'test-key', { owner_id: 'owner-1' });
      seedQueue(room);
      const owner = mockWs({ id: 'owner-1' });
      room.addClient(owner);
      try {
        await withFetch(playableResponse, async () => {
          await room.handlePlaybackError(owner, { videoId: 'vidA', errorCode: 150 });
          await room.handlePlaybackError(owner, { videoId: 'vidB', errorCode: 150 });
        });
        await room.handleMessage(owner, { type: 'DELETE_SONG', payload: { trackId: 'b' } });
        assert.ok(!room.state.history.some(e => e.videoId === 'vidB'));
        assert.equal(room.failedTrackMove, null);
      } finally {
        room.destroy();
      }
    });
  });

  describe('Broadcast', () => {
    it('should broadcast delta state on updateState', () => {
      const room = new Room('broadcast-room', 'Broadcast', null, { owner_id: 'owner-1' });
      const ws = mockWs({ id: 'guest-1', name: 'Guest' });
      room.addClient(ws);
      ws._messages.length = 0;

      room.updateState({ votesEnabled: false });
      assert.equal(ws._messages.length, 1);
      assert.equal(ws._messages[0].type, 'state_delta');
      assert.equal(ws._messages[0].payload.votesEnabled, false);
      room.destroy();
    });

    it('should not send to closed connections', () => {
      const room = new Room('closed-room', 'Closed', null, { owner_id: 'owner-1' });
      const ws = mockWs({ id: 'guest-1', name: 'Guest' });
      room.addClient(ws);
      ws.readyState = 3;
      ws._messages.length = 0;

      room.updateState({ musicOnly: true });
      assert.equal(ws._messages.length, 0);
      room.destroy();
    });

    // A little longer than the broadcast window in Room.js (100 ms), and than
    // the one of the lists (500 ms).
    const windowEnds = () => new Promise((resolve) => setTimeout(resolve, 150));
    const listWindowEnds = () => new Promise((resolve) => setTimeout(resolve, 550));
    const venue = (id, guests) => {
      const room = new Room(id, 'Venue', null, { owner_id: 'owner-1' });
      room.state.queue = [
        { id: 'now', videoId: 'v0', title: 'Now', score: 0, voters: {} },
        { id: 'next', videoId: 'v1', title: 'Next', score: 0, voters: {} },
      ];
      room.state.currentTrack = room.state.queue[0];
      const sockets = Array.from({ length: guests }, (_, i) => mockWs({ id: `guest:venue${i}`, name: `Guest ${i}`, isGuest: true }));
      for (const ws of sockets) room.addClient(ws);
      for (const ws of sockets) ws._messages.length = 0;
      return { room, sockets };
    };

    it('merges the changes inside one window into a single broadcast of the latest state', async () => {
      const { room, sockets } = venue('coalesce-votes', 50);
      for (const ws of sockets) room.handleVote(ws, { trackId: 'next', voteType: 'up' });

      // The first vote goes out at once, the other 49 wait for the window's end.
      for (const ws of sockets) assert.equal(ws._messages.length, 1);
      assert.equal(sockets[0]._messages[0].payload.queue[1].score, 1);

      await listWindowEnds();
      for (const ws of sockets) assert.equal(ws._messages.length, 2, 'one broadcast for the rest');
      const merged = sockets[7]._messages[1];
      assert.equal(merged.type, 'state_delta');
      assert.deepEqual(Object.keys(merged.payload), ['queue']);
      assert.equal(merged.payload.queue[1].score, 50);
      assert.equal(merged.payload.queue[1].myVote, 'up', 'still projected for each viewer');
      assert.equal(merged.payload.queue[1].voters, undefined);
      room.destroy();
    });

    it('merges different changes into one delta with the values they ended at', async () => {
      const { room, sockets } = venue('coalesce-keys', 2);
      room.updateState({ votesEnabled: false });
      room.updateState({ musicOnly: true });
      room.updateState({ votesEnabled: true, maxQueueSize: 20 });
      assert.equal(sockets[0]._messages.length, 1);

      await windowEnds();
      assert.equal(sockets[0]._messages.length, 2);
      assert.deepEqual(sockets[0]._messages[1].payload, { musicOnly: true, votesEnabled: true, maxQueueSize: 20 });
      room.destroy();
    });

    it('sends the whole state when one is due, with the changes made since', async () => {
      const { room, sockets } = venue('coalesce-whole', 1);
      room.updateState({ votesEnabled: false });
      room.broadcastState();
      room.updateState({ musicOnly: true });

      await windowEnds();
      const messages = sockets[0]._messages;
      assert.deepEqual(messages.map((m) => m.type), ['state_delta', 'state']);
      assert.equal(messages[1].payload.musicOnly, true);
      assert.equal(messages[1].payload.votesEnabled, false);
      room.destroy();
    });

    it('answers the sender at once while a broadcast waits', async () => {
      const { room, sockets } = venue('coalesce-replies', 2);
      const [voter, other] = sockets;
      await room.handleMessage(voter, { type: 'VOTE', payload: { trackId: 'next', voteType: 'up' }, msgId: 'm1' });
      await room.handleMessage(voter, { type: 'VOTE', payload: { trackId: 'next', voteType: 'down' }, msgId: 'm2' });
      const anonymous = mockWs(null);
      room.addClient(anonymous);
      room.handleVote(anonymous, { trackId: 'next', voteType: 'up' });

      assert.deepEqual(voter._messages.map((m) => m.type), ['state_delta', 'ACK', 'ACK', 'state_delta'], 'the second vote waits, but not for the voter');
      assert.equal(voter._messages[3].payload.queue[1].myVote, 'down');
      assert.equal(anonymous._messages.at(-1).code, 'NO_IDENTITY', 'an error goes out at once');
      assert.equal(other._messages.length, 1);
      await listWindowEnds();
      assert.equal(other._messages.length, 2);
      assert.equal(other._messages[1].payload.queue[1].score, -1);
      room.destroy();
    });

    it('opens the next window with the broadcast at the end of one', async () => {
      const { room, sockets } = venue('coalesce-next', 1);
      const sent = () => sockets[0]._messages.length;
      room.updateState({ votesEnabled: false });
      room.updateState({ musicOnly: true });
      await windowEnds();
      assert.equal(sent(), 2);
      room.updateState({ smartQueue: false });
      assert.equal(sent(), 2, 'inside the window the last broadcast opened');
      await windowEnds();
      assert.equal(sent(), 3);
      await windowEnds();
      room.updateState({ smartQueue: true });
      assert.equal(sent(), 4, 'after a quiet window: at once');
      room.destroy();
    });

    it('drops a waiting broadcast when the room is destroyed', async () => {
      const { room, sockets } = venue('coalesce-destroyed', 1);
      room.updateState({ votesEnabled: false });
      room.updateState({ musicOnly: true });
      assert.ok(room.broadcastTimer, 'a broadcast waits');
      room.destroy();
      assert.equal(room.broadcastTimer, null);
      room.updateState({ smartQueue: false });
      assert.equal(room.broadcastTimer, null, 'a destroyed room starts no new one');
      await windowEnds();
      assert.equal(sockets[0]._messages.length, 1);
    });

    it('drops a waiting broadcast when the last socket leaves', async () => {
      const { room, sockets } = venue('coalesce-empty', 2);
      room.updateState({ votesEnabled: false });
      room.updateState({ musicOnly: true });
      room.removeClient(sockets[0]);
      assert.ok(room.broadcastTimer, 'somebody is still there');
      room.removeClient(sockets[1]);
      assert.equal(room.broadcastTimer, null);
      room.updateState({ smartQueue: false });
      assert.equal(room.broadcastTimer, null, 'nobody to tell');

      // Who joins next gets the whole state, then broadcasts as before.
      const late = mockWs({ id: 'guest:late', name: 'Late', isGuest: true });
      room.addClient(late);
      assert.equal(late._messages[0].type, 'state');
      assert.equal(late._messages[0].payload.smartQueue, false);
      await windowEnds();
      assert.equal(late._messages.length, 1);
      room.destroy();
    });

    describe('in a full room', () => {
      const vote = (trackId = 'next') => ({ type: 'VOTE', payload: { trackId, voteType: 'up' } });
      const full = (t, id, guests = 500) => {
        t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
        return venue(id, guests);
      };

      it('sends the lists once a second to 500 guests, and what plays at once', (t) => {
        const { room, sockets } = full(t, 'full-lists');
        const other = sockets[499]._messages;
        for (let i = 0; i < 10; i++) room.handleVote(sockets[i], vote().payload);
        assert.equal(other.length, 1, 'the first vote goes out at once');
        t.mock.timers.tick(999);
        assert.equal(other.length, 1);
        t.mock.timers.tick(1);
        assert.equal(other.length, 2);
        assert.equal(other[1].payload.queue[1].score, 10);

        // A pause does not wait for the lists' window, and takes the vote along.
        room.handleVote(sockets[10], vote().payload);
        t.mock.timers.tick(150);
        assert.equal(other.length, 2);
        room.updateState({ isPlaying: false });
        assert.equal(other.length, 3);
        assert.equal(other[2].payload.isPlaying, false);
        assert.equal(other[2].payload.queue[1].score, 11);

        // Within the short window it waits for that one alone.
        room.handleVote(sockets[11], vote().payload);
        room.updateState({ isPlaying: true });
        assert.equal(other.length, 3);
        t.mock.timers.tick(100);
        assert.equal(other.length, 4);
        t.mock.timers.tick(5000);
        assert.equal(other.length, 4, 'and nothing goes out twice');

        // Nor does the next song, though it comes with new lists.
        room.handleVote(sockets[12], vote().payload);
        t.mock.timers.tick(150);
        room.handleNextTrack({ auto: false });
        assert.equal(other.length, 6);
        assert.equal(other[5].payload.currentTrack.id, 'next');
        assert.deepEqual(other[5].payload.queue.map((track) => track.id), ['next']);
        room.destroy();
      });

      it('waits one window at most when the clock has been set back', (t) => {
        const { room, sockets } = full(t, 'full-clock');
        room.lastBroadcastAt = Date.now() + 60 * 60 * 1000;
        room.updateState({ isPlaying: false });
        t.mock.timers.tick(100);
        assert.equal(sockets[0]._messages.length, 1);
        room.destroy();
      });

      it('lets the lists wait for half a second to two', () => {
        for (const [guests, ms] of [[1, 500], [250, 500], [600, 1200], [1500, 2000]]) {
          const { room } = venue(`full-window-${guests}`, guests);
          assert.equal(room.listWindowMs(), ms, `${guests} guests`);
          room.destroy();
        }
      });

      it('shows whoever changed a list the change at once', async (t) => {
        const { room, sockets } = full(t, 'full-own-vote');
        const [first, second, other] = sockets;
        await room.handleMessage(first, vote());
        await room.handleMessage(second, vote());
        assert.equal(second._messages.length, 2, 'the broadcast of the first vote and the own one');
        const own = second._messages[1];
        assert.deepEqual(Object.keys(own.payload), ['queue']);
        assert.equal(own.payload.queue[1].score, 2);
        assert.equal(own.payload.queue[1].myVote, 'up');
        assert.equal(other._messages.length, 1, 'the others wait');
        t.mock.timers.tick(1000);
        for (const ws of [first, other]) {
          assert.equal(ws._messages.length, 2);
          assert.equal(ws._messages[1].payload.queue[1].score, 2);
        }

        // Nothing for a socket that has left the room meanwhile.
        room.updateState({ queue: [...room.state.queue] });
        room.updateState({ queue: [...room.state.queue] });
        room.removeClient(second);
        second._messages.length = 0;
        room.showOwnChange(second);
        assert.equal(second._messages.length, 0);
        room.destroy();
      });

      it('shows the owner every change of a list at once', async (t) => {
        const { room, sockets } = full(t, 'full-own-list');
        const owner = mockWs({ id: 'owner-1', name: 'Owner' });
        room.addClient(owner);
        const entry = (n) => ({ id: n, videoId: `v-${n}`, title: n, score: 0, voters: {} });
        room.state.pendingSuggestions = ['a', 'b', 'c'].map(entry);
        room.state.history = [entry('old')];
        room.updateState({ votesEnabled: false });
        for (const [type, payload, list] of [
          ['APPROVE_SUGGESTION', { trackId: 'a' }, 'queue'],
          ['REJECT_SUGGESTION', { trackId: 'b' }, 'pendingSuggestions'],
          ['BAN_SUGGESTION', { trackId: 'c' }, 'bannedVideos'],
          ['UNBAN_SONG', { videoId: 'v-c' }, 'bannedVideos'],
          ['DELETE_SONG', { trackId: 'next' }, 'queue'],
          ['REMOVE_FROM_LIBRARY', { videoId: 'v-old' }, 'history'],
        ]) {
          owner._messages.length = 0;
          await room.handleMessage(owner, { type, payload });
          assert.equal(owner._messages.length, 1, type);
          assert.ok(list in owner._messages[0].payload, `${type} changes ${list}`);
        }
        assert.equal(sockets[0]._messages.length, 1, 'the others wait');
        room.destroy();
      });

      it('sends no list for a message that changed nothing', async (t) => {
        const { room, sockets } = full(t, 'full-refused');
        const [first, second, third] = sockets;
        await room.handleMessage(first, vote());
        await room.handleMessage(second, vote());
        for (const message of [vote('gone'), { type: 'VOTE', payload: {} }, { type: 'DELETE_SONG', payload: { trackId: 'next' } }]) {
          await room.handleMessage(third, message);
        }
        const lists = third._messages.filter((m) => m.type === 'state_delta');
        assert.equal(lists.length, 1, 'the broadcast of the first vote');
        room.destroy();
      });

      it('sends a whole state no more often than the lists', (t) => {
        const { room, sockets } = full(t, 'full-whole');
        for (let i = 0; i < 5; i++) room.broadcastState();
        t.mock.timers.tick(999);
        assert.equal(sockets[0]._messages.length, 1);
        t.mock.timers.tick(1);
        assert.deepEqual(sockets[0]._messages.map((m) => m.type), ['state', 'state']);
        room.destroy();
      });
    });

    describe('to a socket on a slow line', () => {
      const FULL = HOLD_BACK_BYTES + 1;
      const slowVenue = (id) => {
        const { room, sockets } = venue(id, 3);
        const [slow, voter, other] = sockets;
        slow.bufferedAmount = FULL;
        return { room, slow, voter, other };
      };

      it('sends nothing more until it has read everything, then only what it ends at', async () => {
        const { room, slow, voter, other } = slowVenue('slow-latest');
        for (const change of [{ votesEnabled: false }, { musicOnly: true }, { votesEnabled: true }]) {
          room.updateState(change);
          await windowEnds();
        }
        room.handleVote(voter, { trackId: 'next', voteType: 'up' });
        await listWindowEnds();
        room.broadcastProgress(42);
        assert.equal(other._messages.length, 5);
        assert.equal(slow._messages.length, 0);

        slow.bufferedAmount = 1;
        room.tick();
        assert.equal(slow._messages.length, 0, 'it is still reading');
        slow.bufferedAmount = 0;
        room.tick();
        assert.equal(slow._messages.length, 1);
        assert.equal(slow._messages[0].type, 'state_delta');
        assert.deepEqual(Object.keys(slow._messages[0].payload).sort(), ['musicOnly', 'queue', 'votesEnabled']);
        assert.equal(slow._messages[0].payload.votesEnabled, true);
        assert.equal(slow._messages[0].payload.queue[1].score, 1);
        assert.equal(slow._messages[0].payload.queue[1].voters, undefined, 'projected like every other');

        // From here on it is told like the others, also with a little unread.
        room.tick();
        assert.equal(slow._messages.length, 1);
        slow.bufferedAmount = FULL - 1;
        room.updateState({ musicOnly: false });
        assert.equal(slow._messages.length, 2);
        room.destroy();
      });

      it('is told what it missed with the next change', async () => {
        const { room, slow } = slowVenue('slow-order');
        room.updateState({ maxQueueSize: 10, musicOnly: true });
        await windowEnds();
        slow.bufferedAmount = 0;
        room.updateState({ maxQueueSize: 20 });
        assert.deepEqual(slow._messages.map((m) => m.payload), [{ maxQueueSize: 20, musicOnly: true }]);
        room.tick();
        assert.equal(slow._messages.length, 1);
        room.destroy();
      });

      it('is told with it what still waits for the others', () => {
        const { room, slow, voter, other } = slowVenue('slow-waiting');
        room.handleVote(voter, { trackId: 'next', voteType: 'up' });
        room.handleNextTrack({ auto: false });
        assert.equal(other._messages.length, 1, 'the next song waits for the window');
        slow.bufferedAmount = 0;
        room.tick();
        assert.equal(slow._messages.length, 1);
        assert.equal(slow._messages[0].payload.queue[0].id, 'next');
        assert.equal(slow._messages[0].payload.currentTrack.id, 'next', 'not a new list with the old song');
        room.destroy();
      });

      it('is told no position in a song it has not heard of', () => {
        const { room, slow, other } = slowVenue('slow-position');
        room.handleNextTrack({ auto: false });
        slow.bufferedAmount = 1;
        room.broadcastProgress(1);
        assert.deepEqual(other._messages.map((m) => m.type), ['state_delta', 'progress']);
        assert.equal(slow._messages.length, 0);
        slow.bufferedAmount = 0;
        room.catchUp();
        room.broadcastProgress(6);
        assert.deepEqual(slow._messages.map((m) => m.type), ['state_delta', 'progress']);
        room.destroy();
      });

      it('is told no position that it would read late', () => {
        const { room, slow, other } = slowVenue('slow-late');
        room.broadcastProgress(1);
        assert.deepEqual(other._messages.map((m) => m.type), ['progress']);
        assert.equal(slow._messages.length, 0);
        room.destroy();
      });

      it('gets the whole state when it missed one', async () => {
        const { room, slow } = slowVenue('slow-whole');
        room.updateState({ votesEnabled: false });
        room.broadcastState();
        await listWindowEnds();
        slow.bufferedAmount = 0;
        room.tick();
        assert.deepEqual(slow._messages.map((m) => m.type), ['state']);
        assert.equal(slow._messages[0].payload.votesEnabled, false);
        room.destroy();
      });

      it('gets the whole state when it signs in, whatever it missed before', () => {
        const { room, slow } = slowVenue('slow-signs-in');
        room.updateState({ votesEnabled: false });
        slow.bufferedAmount = 0;
        room.sendStateTo(slow);
        assert.deepEqual(slow._messages.map((m) => m.type), ['state']);
        room.destroy();
      });

      it('gets the state it asks for once, however often it asks', () => {
        const { room, slow } = slowVenue('slow-asks');
        for (let i = 0; i < 5; i++) {
          room.removeClient(slow);
          room.addClient(slow);
        }
        room.sendStateTo(slow);
        assert.equal(slow._messages.length, 0);
        slow.bufferedAmount = 0;
        room.tick();
        room.tick();
        assert.deepEqual(slow._messages.map((m) => m.type), ['state']);
        room.destroy();
      });

      it('is owed nothing after it left, nor in a deleted room', () => {
        const { room, slow, voter } = slowVenue('slow-left');
        voter.bufferedAmount = FULL;
        room.updateState({ votesEnabled: false });
        assert.equal(room.missed.size, 2);
        room.removeClient(slow);
        assert.equal(room.missed.size, 1);
        room.sendStateTo(slow); // it signs in, on its way to another room
        assert.equal(room.missed.size, 1);
        room.deleted = true;
        voter.bufferedAmount = 0;
        room.tick();
        assert.equal(voter._messages.length, 0);
        room.destroy();
      });

      it('may leave the state of a very large room unread, and no more than others on top', () => {
        const { room, other } = slowVenue('slow-large');
        const title = '日本の歌'.repeat(20);
        room.state.history = Array.from({ length: 4000 }, (_, i) => ({ id: `h${i}`, videoId: `h${i}`, title }));
        room.sendStateTo(other);
        const bytes = Buffer.byteLength(JSON.stringify(other._messages[0]));
        room.updateState({ votesEnabled: false });
        assert.ok(bytes > 2 * CUT_OFF_BYTES, 'the state alone is over the limit');
        const most = CUT_OFF_BYTES - WAITING_ANSWER_BYTES; // with one answer waiting
        assert.equal(readsNothing({ ...other, bufferedAmount: bytes + most }), false);
        assert.equal(readsNothing({ ...other, bufferedAmount: bytes + most + 1 }), true);
        assert.equal(readsNothing(mockWs()), false, 'a socket without a room');
        assert.equal(readsNothing({ bufferedAmount: most }), false);
        assert.equal(readsNothing({ bufferedAmount: most + 1 }), true);
        assert.ok(CUT_OFF_BYTES > 4 * HOLD_BACK_BYTES, 'its room holds back long before');
        room.destroy();
      });

      it('may leave only so many answers unread, however short they are', () => {
        const ws = { bufferedAmount: 0 };
        const asked = () => {
          for (let n = 1; ; n++) {
            ws.bufferedAmount += 2; // the answer to a ping without content
            if (readsNothing(ws)) return n;
          }
        };
        const most = CUT_OFF_BYTES / WAITING_ANSWER_BYTES;
        assert.equal(asked(), most);
        ws.bufferedAmount = 0;
        assert.equal(readsNothing(ws), false);
        assert.equal(asked(), most, 'once it has read them, the count starts anew');
      });

      it('starts the count anew as well when its room sees that it has read everything', async () => {
        const { room, slow } = slowVenue('slow-count');
        for (let i = 0; i < 10; i++) readsNothing(slow);
        room.updateState({ votesEnabled: false });
        await windowEnds();
        slow.bufferedAmount = 0;
        room.tick();
        assert.equal(slow._messages.length, 1);
        slow.bufferedAmount = CUT_OFF_BYTES + slow.largestNews - WAITING_ANSWER_BYTES;
        assert.equal(readsNothing(slow), false, 'one answer waits, not eleven');
        room.destroy();
      });
    });
  });

  describe('A suggestion for a full queue', () => {
    const suggest = (id, suggestionMode, trackToReplaceId = 'disliked') => {
      const room = new Room(id, 'Full', null, { owner_id: 'owner-1' });
      const entry = (n, score) => ({ id: n, videoId: `v-${n}`, title: n, score, voters: {} });
      room.state.queue = [entry('now', 0), entry('liked', 2), entry('disliked', -2)];
      room.state.currentTrack = room.state.queue[0];
      Object.assign(room.state, { suggestionMode, maxQueueSize: 3 });
      const ws = mockWs({ id: 'guest-1', name: 'Guest' });
      room.addClient(ws);
      room.queueSuggestion(ws, entry('new', 0), { canBypass: false, isUserOwner: false, trackToReplaceId });
      const told = ws._messages.filter((m) => m.type.startsWith('state')).reduce((state, m) => ({ ...state, ...m.payload }), {});
      const ids = (list) => list.map((track) => track.id);
      assert.deepEqual(ids(told.queue), ids(room.state.queue), 'the guests see the queue as it is');
      room.destroy();
      return { queue: ids(room.state.queue), pending: ids(room.state.pendingSuggestions) };
    };

    it('takes the place of the title people like least', () => {
      assert.deepEqual(suggest('full-auto', 'auto'), { queue: ['now', 'liked', 'new'], pending: [] });
    });

    it('leaves that title alone once it plays', () => {
      assert.deepEqual(suggest('full-plays', 'auto', 'now'), { queue: ['now', 'liked', 'new', 'disliked'], pending: [] });
    });

    it('takes no place while it waits for the review', () => {
      assert.deepEqual(suggest('full-manual', 'manual'), { queue: ['now', 'liked', 'disliked'], pending: ['new'] });
    });
  });

  describe('Approving a suggestion', () => {
    const pendingRoom = (id) => {
      const room = new Room(id, 'Approval', null, { owner_id: 'owner-1' });
      room.state.pendingSuggestions = ['a', 'b'].map((n) => ({ id: n, videoId: `v-${n}`, title: n, score: 0, voters: {} }));
      return room;
    };

    it('starts the first one, also where play was pressed in the empty room', async () => {
      for (const isPlaying of [false, true]) {
        const room = pendingRoom(`approve-${isPlaying}`);
        const owner = mockWs({ id: 'owner-1' });
        await room.handleMessage(owner, { type: 'PLAY_PAUSE', payload: isPlaying });
        await room.handleMessage(owner, { type: 'APPROVE_SUGGESTION', payload: { trackId: 'a' } });
        assert.equal(room.state.currentTrack?.id, 'a', `play pressed before: ${isPlaying}`);
        assert.equal(room.state.isPlaying, true);
        await room.handleMessage(owner, { type: 'APPROVE_SUGGESTION', payload: { trackId: 'b' } });
        assert.equal(room.state.currentTrack.id, 'a', 'the second one waits its turn');
        assert.deepEqual(room.state.queue.map((q) => q.id), ['a', 'b']);
        room.destroy();
      }
    });
  });

  describe('Guest access', () => {
    const guestWs = () => mockWs({ id: 'guest:abc123', name: 'Guest 4F2A', guestTag: '4F2A', isGuest: true });

    it('lets a guest vote when the room does not require a login', () => {
      const room = new Room('guest-open', 'Open Room', null, { owner_id: 'owner-1' });
      room.state.queue = [
        { id: 'current', videoId: 'v0', title: 'Current', score: 0, voters: {} },
        { id: 'track-1', videoId: 'v1', title: 'T1', score: 0, voters: {} },
      ];
      const ws = guestWs();
      room.addClient(ws);

      room.handleVote(ws, { trackId: 'track-1', voteType: 'up' });

      const track = room.state.queue.find(t => t.id === 'track-1');
      assert.equal(track.score, 1);
      assert.equal(track.voters['guest:abc123'], 'up');
      room.destroy();
    });

    it('defaults requireLogin to off', () => {
      const room = new Room('guest-default', 'Default Room', null, { owner_id: 'owner-1' });
      assert.equal(room.state.requireLogin, false);
      room.destroy();
    });

    it('honours require_login from the room metadata', () => {
      const room = new Room('guest-meta', 'Meta Room', null, { owner_id: 'owner-1', require_login: 1 });
      assert.equal(room.state.requireLogin, true);
      room.destroy();
    });

    it('rejects a guest vote when the room requires a login', () => {
      const room = new Room('guest-closed', 'Closed Room', null, { owner_id: 'owner-1', require_login: 1 });
      room.state.queue = [
        { id: 'current', videoId: 'v0', title: 'Current', score: 0, voters: {} },
        { id: 'track-1', videoId: 'v1', title: 'T1', score: 0, voters: {} },
      ];
      const ws = guestWs();
      room.addClient(ws);

      room.handleVote(ws, { trackId: 'track-1', voteType: 'up' });

      const lastMsg = ws._messages[ws._messages.length - 1];
      assert.equal(lastMsg.type, 'error');
      assert.equal(lastMsg.code, 'LOGIN_REQUIRED');
      const track = room.state.queue.find(t => t.id === 'track-1');
      assert.equal(track.score, 0);
      assert.deepEqual(track.voters, {});
      room.destroy();
    });

    it('still lets a signed-in user vote when the room requires a login', () => {
      const room = new Room('guest-closed-user', 'Closed Room', null, { owner_id: 'owner-1', require_login: 1 });
      room.state.queue = [
        { id: 'current', videoId: 'v0', title: 'Current', score: 0, voters: {} },
        { id: 'track-1', videoId: 'v1', title: 'T1', score: 0, voters: {} },
      ];
      const ws = mockWs({ id: 'guest-1', name: 'Guest User' });
      room.addClient(ws);

      room.handleVote(ws, { trackId: 'track-1', voteType: 'up' });

      assert.equal(room.state.queue.find(t => t.id === 'track-1').score, 1);
      room.destroy();
    });

    it('rejects a guest suggestion when the room requires a login', async () => {
      const room = new Room('guest-suggest', 'Suggest Room', null, { owner_id: 'owner-1', require_login: 1 });
      const ws = guestWs();
      room.addClient(ws);

      await room.handleSuggestSong(ws, { query: 'anything' });

      const lastMsg = ws._messages[ws._messages.length - 1];
      assert.equal(lastMsg.type, 'error');
      assert.equal(lastMsg.code, 'LOGIN_REQUIRED');
      room.destroy();
    });

    it('persists the owner toggle so a restart keeps the rule', () => {
      db.createRoom({
        id: 'guest-persist',
        name: 'Persist Room',
        description: '',
        owner_id: 'owner-1',
        color: 'from-gray-700 to-black',
        is_public: 1,
        password: null,
      });

      const room = new Room('guest-persist', 'Persist Room', null, { owner_id: 'owner-1' });
      room.handleUpdateSettings({ requireLogin: true });
      assert.equal(room.state.requireLogin, true);
      room.destroy();

      assert.equal(db.getRoom('guest-persist').require_login, 1);

      // A room rebuilt from the stored row keeps the rule.
      const reopened = new Room('guest-persist', 'Persist Room', null, db.getRoom('guest-persist'));
      assert.equal(reopened.state.requireLogin, true);
      reopened.destroy();
    });

    it('refuses a socket with no identity for a different reason than a login-only room', () => {
      const open = new Room('guest-noid-open', 'Open', null, { owner_id: 'owner-1' });
      const closed = new Room('guest-noid-closed', 'Closed', null, { owner_id: 'owner-1', require_login: 1 });

      const noIdentity = open.canParticipate(mockWs(null));
      assert.equal(noIdentity.ok, false);
      assert.equal(noIdentity.code, 'NO_IDENTITY');
      // The room does not require an account, so the refusal must not say it does.
      assert.ok(!/signed-in account/i.test(noIdentity.message), noIdentity.message);

      const needsAccount = closed.canParticipate(guestWs());
      assert.equal(needsAccount.code, 'LOGIN_REQUIRED');
      assert.match(needsAccount.message, /signed-in account/i);

      open.destroy();
      closed.destroy();
    });

    it('keeps no vote once a track has played, and no guest id once the next one has', (t) => {
      const ends = {
        'to its end': (room) => { room.state.currentTrack.startedAt -= 1000 * 1000; room.tick(); },
        'until it was skipped': (room) => room.handleNextTrack({ auto: false }),
        'until it was removed': (room) => room.handleDeleteSong({ trackId: room.state.currentTrack.id }),
      };
      for (const [how, end] of Object.entries(ends)) {
        for (const guest of [true, false]) {
          const id = guest ? 'guest:abc123' : 'account-1';
          const track = (n) => ({
            id: `track-${n}`, videoId: `v${n}`, title: `T${n}`, duration: 200, score: 1, voters: { [id]: 'up', other: 'up' },
            suggestedBy: id, suggestedByUsername: 'Someone', suggestedByIsGuest: guest,
          });
          const queue = [1, 2, 3].map(track);
          const room = new Room(`played-${how}-${guest}`, 'Played', null, { owner_id: 'owner-1' });
          t.after(() => room.destroy());
          Object.assign(room.state, { queue, currentTrack: { ...queue[0], startedAt: Date.now() }, isPlaying: true, autoRefill: false });
          const library = () => room.state.history.map(({ playedAt, startedAt, ...left }) => {
            assert.ok(Math.abs(Date.now() - playedAt) < 5000);
            return left;
          });
          const kept = (n) => (({ voters, ...left }) => left)(track(n));
          const without = (n) => (({ suggestedBy, ...left }) => (guest ? left : { ...left, suggestedBy }))(kept(n));
          end(room);
          assert.deepEqual(library(), [kept(1)], `${how}, ${id}`);
          end(room);
          assert.deepEqual(library(), [without(1), kept(2)], `${how}, ${id}`);
          end(room);
          assert.deepEqual(library(), [without(1), without(2), kept(3)], `${how}, ${id}`);
          assert.equal(room.state.currentTrack, null);
        }
      }
    });

    it('names no guest on a song that the Auto-DJ picks', async () => {
      const room = new Room('dj-guest', 'DJ', null, { owner_id: 'owner-1' });
      room.state.history = [{
        id: 'old', videoId: 'v1', title: 'T1', duration: 200, score: 0, playedAt: 1,
        suggestedByUsername: 'Guest AB12', suggestedByIsGuest: true, suggestedByGuestTag: 'AB12',
      }];
      await room.populateQueueFromHistory();
      const { suggestedByUsername, suggestedByIsGuest, suggestedByGuestTag } = room.state.queue[0];
      assert.deepEqual([suggestedByUsername, suggestedByIsGuest, suggestedByGuestTag], ['Channel Mix', undefined, undefined]);
      room.destroy();
    });

    it('carries a guest\'s vote onto the account when they sign in', () => {
      const room = new Room('merge-room', 'Merge', null, { owner_id: 'owner-1' });
      room.state.queue = [
        { id: 'current', videoId: 'v0', title: 'Current', score: 0, voters: {} },
        { id: 'track-1', videoId: 'v1', title: 'T1', score: 0, voters: {} },
      ];
      const ws = guestWs();
      room.addClient(ws);
      room.handleVote(ws, { trackId: 'track-1', voteType: 'up' });
      assert.equal(room.state.queue.find(t => t.id === 'track-1').score, 1);

      room.mergeIdentity('guest:abc123', 'guest-1');

      const track = room.state.queue.find(t => t.id === 'track-1');
      assert.equal(track.score, 1, 'the vote is kept, not doubled or lost');
      assert.equal(track.voters['guest-1'], 'up', 'it now belongs to the account');
      assert.equal(track.voters['guest:abc123'], undefined, 'the guest key is gone');
      room.destroy();
    });

    it('does not let one person count twice when both identities voted', () => {
      const room = new Room('merge-dupe', 'Merge Dupe', null, { owner_id: 'owner-1' });
      room.state.queue = [
        { id: 'current', videoId: 'v0', title: 'Current', score: 0, voters: {} },
        { id: 'track-1', videoId: 'v1', title: 'T1', score: 2, voters: { 'guest:abc123': 'up', 'guest-1': 'up' } },
      ];

      room.mergeIdentity('guest:abc123', 'guest-1');

      const track = room.state.queue.find(t => t.id === 'track-1');
      assert.equal(track.score, 1, 'the duplicate is taken back out of the score');
      assert.equal(track.voters['guest-1'], 'up');
      assert.equal(track.voters['guest:abc123'], undefined);
      room.destroy();
    });

    it('re-attributes a suggestion and drops the guest marker', () => {
      const room = new Room('merge-attr', 'Merge Attr', null, { owner_id: 'owner-1' });
      room.state.queue = [
        { id: 'current', videoId: 'v0', title: 'Current', score: 0, voters: {} },
        {
          id: 'track-1', videoId: 'v1', title: 'T1', score: 0, voters: {},
          suggestedBy: 'guest:abc123', suggestedByIsGuest: true, suggestedByGuestTag: '4F2A',
        },
      ];

      room.mergeIdentity('guest:abc123', 'guest-1');

      const track = room.state.queue.find(t => t.id === 'track-1');
      assert.equal(track.suggestedBy, 'guest-1');
      assert.equal(track.suggestedByIsGuest, false);
      assert.equal('suggestedByGuestTag' in track, false);
      assert.equal(track.wasGuestTag, require('../guest').tagOf('guest:abc123'), 'for those who blocked the guest');
      room.destroy();
    });

    it('keeps the guest behind the last song that played while others cannot play', (t) => {
      const song = (n) => ({ id: `t${n}`, videoId: `v${n}`, title: `T${n}`, duration: 200, score: 0, voters: {}, suggestedBy: 'guest:abc123', suggestedByIsGuest: true, suggestedByGuestTag: '4F2A' });
      const room = new Room('played-then-failed', 'Played', null, { owner_id: 'owner-1' });
      t.after(() => room.destroy());
      const queue = [1, 2, 3, 4].map(song);
      Object.assign(room.state, { queue, currentTrack: { ...queue[0], startedAt: Date.now() }, isPlaying: true, autoRefill: false });
      const guests = () => room.state.history.map((track) => [track.id, track.suggestedBy]);
      room.handleNextTrack();
      room.handleNextTrack({ saveToHistory: false }); // t2 could not play
      room.failedTrackMove = { trackId: 't3' }; // nor could t3, and the host takes it off
      room.handleDeleteSong({ trackId: 't3' });
      assert.deepEqual(guests(), [['t1', 'guest:abc123']]);
      room.handleNextTrack();
      assert.deepEqual(guests(), [['t1', undefined], ['t4', 'guest:abc123']]);
    });

    it('does not move a song that has played to the account, and takes the guest off it', (t) => {
      const room = new Room('merge-played', 'Merge Played', null, { owner_id: 'owner-1' });
      t.after(() => room.destroy());
      const played = { id: 'last', videoId: 'v1', title: 'T1', suggestedBy: 'guest:abc123', suggestedByIsGuest: true, suggestedByGuestTag: '4F2A', playedAt: 1 };
      const others = { ...played, id: 'other', suggestedBy: 'guest:def456', suggestedByGuestTag: '77E1' };
      room.state.history = [others, played];
      assert.equal(room.mergeIdentity('guest:abc123', 'guest-1', 'Second User'), true);
      const { suggestedBy, ...left } = played;
      assert.deepEqual(room.state.history, [others, left]);
      assert.equal(room.mergeIdentity('guest:abc123', 'guest-1', 'Second User'), false, 'nothing is left to change');
    });

    it('shows the account name on a suggestion made as a guest', () => {
      const room = new Room('merge-name', 'Merge Name', null, { owner_id: 'owner-1' });
      room.state.queue = [
        { id: 'current', videoId: 'v0', title: 'Current', score: 0, voters: {} },
        {
          id: 'track-1', videoId: 'v1', title: 'T1', score: 0, voters: {},
          suggestedBy: 'guest:abc123', suggestedByUsername: 'Guest 4F2A',
          suggestedByIsGuest: true, suggestedByGuestTag: '4F2A',
        },
        {
          id: 'track-2', videoId: 'v2', title: 'T2', score: 0, voters: {},
          suggestedBy: 'owner-1', suggestedByUsername: 'Room Owner',
        },
      ];

      room.mergeIdentity('guest:abc123', 'guest-1', 'Second User');

      const mine = room.state.queue.find(t => t.id === 'track-1');
      assert.equal(mine.suggestedByUsername, 'Second User', 'not the English "Guest 4F2A" any more');
      const theirs = room.state.queue.find(t => t.id === 'track-2');
      assert.equal(theirs.suggestedByUsername, 'Room Owner', 'other people\'s suggestions keep their names');
      room.destroy();
    });

    it('leaves a room alone when the identity never took part', () => {
      const room = new Room('merge-noop', 'Merge Noop', null, { owner_id: 'owner-1' });
      const queue = [{ id: 'current', videoId: 'v0', title: 'Current', score: 0, voters: {} }];
      room.state.queue = queue;
      assert.equal(room.mergeIdentity('guest:nobody', 'guest-1'), false);
      assert.equal(room.state.queue, queue, 'no needless re-allocation or broadcast');
      room.destroy();
    });

    it('requires an account to spend Search quota, even for a guest', async () => {
      const room = new Room('quota-room', 'Quota', null, { owner_id: 'owner-1' });
      const ws = guestWs();
      room.addClient(ws);

      await room.handleFetchSuggestions(ws, { videoId: 'dQw4w9WgXcQ' });

      const lastMsg = ws._messages[ws._messages.length - 1];
      assert.equal(lastMsg.type, 'error');
      assert.equal(lastMsg.code, 'ACCOUNT_REQUIRED');
      room.destroy();
    });

    it('survives a database that fails while it fetches suggestions', async (t) => {
      const room = new Room('suggest-broken', 'Broken', 'test-key', { owner_id: 'owner-1' });
      const ws = mockWs({ id: 'user-1', name: 'User' });
      room.addClient(ws);
      t.mock.method(db, 'getVideo', () => { throw new Error('database is locked'); });

      await room.handleMessage(ws, { type: 'FETCH_SUGGESTIONS', payload: { videoId: 'dQw4w9WgXcQ' } });
      // A rejection nobody handles would end the process here, as in production.
      await new Promise((resolve) => setImmediate(resolve));

      assert.equal(db.getVideo.mock.callCount(), 1);
      // The page waits for an answer.
      assert.deepEqual(ws._messages.at(-1), { type: 'error', message: 'Failed to fetch suggestions.' });
      room.destroy();
    });

    it('fetches no suggestions from YouTube once the day\'s searches are spent', async () => {
      const { createYouTubeQuota } = require('../youtube-quota');
      // A pot of no searches at all: the day's searches are spent.
      Room.setYouTubeQuota(createYouTubeQuota({ searchCalls: 0 }));
      const originalFetch = global.fetch;
      let calls = 0;
      global.fetch = async () => { calls++; throw new Error('no network'); };
      const room = new Room('quota-spent-room', 'Quota', 'test-key', { owner_id: 'owner-1' });
      try {
        const ws = mockWs({ id: 'user-1', name: 'User' });
        room.addClient(ws);
        room.state.queue = [{ id: 't1', videoId: 'dQw4w9WgXcQ', title: 'Song', artist: 'Artist', score: 0, voters: {} }];

        await room.handleFetchSuggestions(ws, { videoId: 'dQw4w9WgXcQ' });

        const lastMsg = ws._messages[ws._messages.length - 1];
        assert.equal(lastMsg.code, 'SEARCH_PAUSED');
        assert.equal(calls, 0);
      } finally {
        global.fetch = originalFetch;
        Room.setYouTubeQuota(null);
        room.destroy();
      }
    });

    it('names similar videos as YouTube does, not as its search writes them for a web page', async () => {
      const videos = {
        similar0001: { title: "That's 'The One' (prod. & feat. B)", channelTitle: "Guns N' Roses" },
        similar0002: { title: '"Less" <3 is &amp; more', channelTitle: 'Tom & Jerry' },
      };
      const signs = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
      const forWebPage = (text) => text.replace(/[&<>"']/g, (sign) => signs[sign]);
      const originalFetch = global.fetch;
      global.fetch = async (url) => {
        const { pathname, searchParams } = new URL(url);
        const items = pathname.endsWith('/search')
          ? Object.entries(videos).map(([id, { title, channelTitle }]) => ({
            id: { videoId: id },
            snippet: { title: forWebPage(title), channelTitle: forWebPage(channelTitle), thumbnails: {} },
          }))
          : searchParams.get('id').split(',').map((id) => ({
            id, status: { embeddable: true }, contentDetails: { duration: 'PT3M' }, snippet: { ...videos[id], thumbnails: {} },
          }));
        return { ok: true, status: 200, json: async () => ({ items }) };
      };
      const room = new Room('similar-room', 'Similar', 'test-key', { owner_id: 'owner-1' });
      try {
        room.state.queue = [{ id: 't1', videoId: 'similarTo01', title: 'Song', artist: 'Artist', score: 0, voters: {} }];
        for (const source of ['the search', 'the stored list']) {
          const ws = mockWs({ id: 'user-1', name: 'User' });
          await room.handleFetchSuggestions(ws, { videoId: 'similarTo01' });
          const { suggestions } = ws._messages.at(-1).payload;
          assert.deepEqual(suggestions.map(({ videoId, title, artist }) => [videoId, title, artist]),
            Object.entries(videos).map(([id, { title, channelTitle }]) => [id, title, channelTitle]), `from ${source}`);
        }
      } finally {
        global.fetch = originalFetch;
        room.destroy();
      }
    });

    it('never sends a guest id to other clients', () => {
      const room = new Room('guest-projection', 'Projection Room', null, { owner_id: 'owner-1' });
      room.state.queue = [
        {
          id: 'track-1', videoId: 'v1', title: 'T1', score: 1,
          voters: { 'guest:abc123': 'up' },
          suggestedBy: 'guest:abc123',
          suggestedByUsername: 'Guest 4F2A',
          suggestedByIsGuest: true,
          suggestedByGuestTag: '4F2A',
        },
      ];
      const observer = mockWs({ id: 'owner-1', name: 'Room Owner' });
      room.addClient(observer);
      room.sendStateTo(observer);

      const stateMsg = observer._messages.filter(m => m.type === 'state').pop();
      const sent = stateMsg.payload.queue[0];
      assert.equal(sent.voters, undefined);
      assert.equal(sent.suggestedBy, undefined);
      assert.equal(sent.suggestedByIsGuest, true);
      assert.equal(sent.suggestedByGuestTag, '4F2A');
      assert.ok(!JSON.stringify(stateMsg).includes('guest:abc123'));
      room.destroy();
    });
  });

  describe('State projection (PII)', () => {
    function roomWithVotes(id) {
      const room = new Room(id, id, null, { owner_id: 'owner-1' });
      room.state.queue = [
        {
          id: 'track-1', videoId: 'v1', title: 'Track 1', score: 1,
          voters: { 'guest-1': 'up', 'guest-2': 'down' },
          suggestedBy: 'guest-2', suggestedByUsername: 'Guest Two',
        },
      ];
      room.state.currentTrack = room.state.queue[0];
      room.state.history = [{ id: 'old', videoId: 'v0', voters: { 'guest-1': 'up' }, suggestedBy: 'guest-1' }];
      room.state.pendingSuggestions = [{ id: 'p1', videoId: 'v9', voters: {}, suggestedBy: 'guest-2', suggestedByUsername: 'Guest Two' }];
      return room;
    }

    // The voters map is keyed by Google account id — it must not reach any
    // client, and JOIN_ROOM does not even require a login.
    it('never sends voters or suggestedBy to a client', () => {
      const room = roomWithVotes('project-room');
      const owner = mockWs({ id: 'owner-1', name: 'Room Owner' });
      for (const ws of [mockWs(null), owner]) {
        room.addClient(ws);
        const state = ws._messages[0].payload;
        // What waits for approval goes to the owner alone.
        const waiting = ws === owner ? state.pendingSuggestions : [];
        for (const track of [state.currentTrack, ...state.queue, ...state.history, ...waiting]) {
          assert.equal(track.voters, undefined);
          assert.equal(track.suggestedBy, undefined);
        }
      }
      room.destroy();
    });

    it('keeps the display name, which is meant to be visible', () => {
      const room = roomWithVotes('project-name-room');
      const ws = mockWs(null);
      room.addClient(ws);

      assert.equal(ws._messages[0].payload.queue[0].suggestedByUsername, 'Guest Two');
      room.removeClient(ws);
      room.destroy();
    });

    it('gives each viewer its own vote and nobody else\'s', () => {
      const room = roomWithVotes('project-myvote-room');
      const up = mockWs({ id: 'guest-1', name: 'One' });
      const down = mockWs({ id: 'guest-2', name: 'Two' });
      const guest = mockWs(null);
      room.addClient(up);
      room.addClient(down);
      room.addClient(guest);

      assert.equal(up._messages[0].payload.queue[0].myVote, 'up');
      assert.equal(down._messages[0].payload.queue[0].myVote, 'down');
      assert.equal(guest._messages[0].payload.queue[0].myVote, undefined);
      room.destroy();
    });

    it('projects deltas per viewer too', () => {
      const room = roomWithVotes('project-delta-room');
      const up = mockWs({ id: 'guest-1', name: 'One' });
      const guest = mockWs(null);
      room.addClient(up);
      room.addClient(guest);
      up._messages.length = 0;
      guest._messages.length = 0;

      room.updateState({ queue: room.state.queue });

      assert.equal(up._messages[0].payload.queue[0].myVote, 'up');
      assert.equal(up._messages[0].payload.queue[0].voters, undefined);
      assert.equal(guest._messages[0].payload.queue[0].myVote, undefined);
      assert.equal(guest._messages[0].payload.queue[0].voters, undefined);
      room.destroy();
    });

    it('leaves the server-side state untouched so voting still works', () => {
      const room = roomWithVotes('project-server-state-room');
      const ws = mockWs({ id: 'guest-1', name: 'One' });
      room.addClient(ws);

      assert.equal(room.state.queue[0].voters['guest-1'], 'up');
      room.handleVote(ws, { trackId: 'track-1', voteType: 'up' }); // toggles off
      assert.equal(room.state.queue[0].voters['guest-1'], undefined);
      room.destroy();
    });

    it('re-projects for one socket when its identity changes', () => {
      const room = roomWithVotes('project-resend-room');
      const ws = mockWs(null);
      room.addClient(ws);
      assert.equal(ws._messages[0].payload.queue[0].myVote, undefined);

      ws.user = { id: 'guest-1', name: 'One' }; // as LOGIN / RESUME_SESSION does
      ws._messages.length = 0;
      room.sendStateTo(ws);

      assert.equal(ws._messages[0].type, 'state');
      assert.equal(ws._messages[0].payload.queue[0].myVote, 'up');
      room.destroy();
    });

    // ownerId is the owner's Google account id. Anyone who opens the room
    // gets the state, signed in or not; only the owner may see the id.
    it('never sends the owner\'s id to a socket that is not the owner', () => {
      const room = roomWithVotes('project-owner-anon-room');
      const anonymous = mockWs(null); // only sent JOIN_ROOM
      const guest = mockWs({ id: 'guest:abc123', name: 'Guest 4F2A', guestTag: '4F2A', isGuest: true });
      const account = mockWs({ id: 'guest-1', name: 'Guest User' });
      for (const ws of [anonymous, guest, account]) {
        room.addClient(ws);
        const msg = ws._messages[0];
        assert.equal(msg.type, 'state');
        assert.equal('ownerId' in msg.payload, false);
        assert.equal(msg.payload.isOwner, false);
        assert.ok(!JSON.stringify(msg).includes('owner-1'));
      }
      assert.equal(room.state.ownerId, 'owner-1', 'the server keeps it');
      room.destroy();
    });

    it('tells the owner that they own the room', () => {
      const room = roomWithVotes('project-owner-room');
      const owner = mockWs({ id: 'owner-1', name: 'Room Owner' });
      room.addClient(owner);

      const state = owner._messages[0].payload;
      assert.equal(state.isOwner, true);
      assert.equal(state.ownerId, 'owner-1', 'clients from before isOwner still compare ids');
      room.destroy();
    });

    it('projects ownership per viewer in a broadcast', () => {
      const room = roomWithVotes('project-owner-broadcast-room');
      const owner = mockWs({ id: 'owner-1', name: 'Room Owner' });
      const anonymous = mockWs(null);
      const guest = mockWs({ id: 'guest:abc123', name: 'Guest 4F2A', isGuest: true });
      for (const ws of [owner, anonymous, guest]) room.addClient(ws);
      for (const ws of [owner, anonymous, guest]) ws._messages.length = 0;

      room.broadcastState();

      assert.equal(owner._messages[0].payload.isOwner, true);
      assert.equal(owner._messages[0].payload.ownerId, 'owner-1');
      for (const ws of [anonymous, guest]) {
        assert.equal(ws._messages[0].payload.isOwner, false);
        assert.equal('ownerId' in ws._messages[0].payload, false);
      }
      room.destroy();
    });

    it('leaves a delta without ownerId as it is', () => {
      const room = roomWithVotes('project-owner-delta-room');
      const owner = mockWs({ id: 'owner-1', name: 'Room Owner' });
      const anonymous = mockWs(null);
      room.addClient(owner);
      room.addClient(anonymous);
      owner._messages.length = 0;
      anonymous._messages.length = 0;

      room.updateState({ suggestionsEnabled: false });

      for (const ws of [owner, anonymous]) {
        assert.equal(ws._messages[0].type, 'state_delta');
        assert.deepEqual(ws._messages[0].payload, { suggestionsEnabled: false });
      }
      room.destroy();
    });

    it('re-projects ownership when the socket signs in and out', () => {
      const room = roomWithVotes('project-owner-resend-room');
      const ws = mockWs(null);
      room.addClient(ws);
      assert.equal(ws._messages[0].payload.isOwner, false);

      ws.user = { id: 'owner-1', name: 'Room Owner' }; // LOGIN / RESUME_SESSION
      ws._messages.length = 0;
      room.sendStateTo(ws);
      assert.equal(ws._messages[0].payload.isOwner, true);
      assert.equal(ws._messages[0].payload.ownerId, 'owner-1');

      ws.user = null; // LOGOUT
      ws._messages.length = 0;
      room.sendStateTo(ws);
      assert.equal(ws._messages[0].payload.isOwner, false);
      assert.equal('ownerId' in ws._messages[0].payload, false);
      room.destroy();
    });

    it('makes nobody the owner of a room without an owner', () => {
      const room = new Room('project-ownerless-room', 'Ownerless', null, {});
      const anonymous = mockWs(null);
      const account = mockWs({ id: 'guest-1', name: 'Guest User' });
      room.addClient(anonymous);
      room.addClient(account);

      for (const ws of [anonymous, account]) {
        assert.equal(ws._messages[0].payload.isOwner, false);
        assert.equal('ownerId' in ws._messages[0].payload, false);
      }
      room.destroy();
    });
  });

  describe('Metadata Rehydration', () => {
    it('fills cleared title/artist on the now-playing track + queue and broadcasts', async () => {
      const room = new Room('rehydrate-room', 'Rehydrate', null, { owner_id: 'owner-1' });

      // Simulate state restored from a dormant room: valid video IDs, but title/
      // artist cleared by the daily cleanup. currentTrack mirrors queue[0] by id.
      room.state.currentTrack = { id: 'c1', videoId: 'VID_CUR', title: null, artist: null, score: 0, voters: {} };
      room.state.queue = [
        { id: 'c1', videoId: 'VID_CUR', title: null, artist: null, score: 0, voters: {} },
        { id: 'q2', videoId: 'VID_Q2', title: null, artist: null, score: 5, voters: { u1: 'up' } },
        { id: 'q3', videoId: 'VID_Q3', title: 'Already Titled', artist: 'Known', score: 0, voters: {} },
      ];

      // Stub the YouTube layer so the test needs no API key / network.
      const requested = [];
      room.checkVideoAvailability = async (ids) => {
        requested.push(...ids);
        return new Map(ids.map(id => [id, {
          title: 'Title ' + id, artist: 'Artist ' + id, thumbnail: 'http://thumb/' + id, duration: 123,
        }]));
      };

      const ws = mockWs({ id: 'guest-1', name: 'Guest' });
      room.clients.add(ws);

      await room.rehydrateVisibleMetadata();

      // Only the cleared tracks were fetched (already-titled q3 skipped; VID_CUR deduped).
      assert.deepEqual(requested.sort(), ['VID_CUR', 'VID_Q2']);

      // Title/artist filled in on now-playing + queue.
      assert.equal(room.state.currentTrack.title, 'Title VID_CUR');
      assert.equal(room.state.currentTrack.artist, 'Artist VID_CUR');
      assert.equal(room.state.queue[0].title, 'Title VID_CUR');
      assert.equal(room.state.queue[1].title, 'Title VID_Q2');

      // App data preserved.
      assert.equal(room.state.queue[1].score, 5);
      assert.deepEqual(room.state.queue[1].voters, { u1: 'up' });
      assert.equal(room.state.queue[1].videoId, 'VID_Q2');

      // Already-titled track untouched.
      assert.equal(room.state.queue[2].title, 'Already Titled');

      // A state_delta carrying the refreshed queue was broadcast to the client.
      const delta = ws._messages.find(m => m.type === 'state_delta' && m.payload && m.payload.queue);
      assert.ok(delta, 'expected a state_delta broadcast with the refreshed queue');
      assert.equal(delta.payload.queue[1].title, 'Title VID_Q2');

      room.destroy();
    });

    it('does not hit the API when no visible title is missing', async () => {
      const room = new Room('rehydrate-noop', 'NoOp', null, { owner_id: 'owner-1' });
      room.state.currentTrack = { id: 'c1', videoId: 'V1', title: 'Has Title', artist: 'A', score: 0, voters: {} };
      room.state.queue = [{ id: 'c1', videoId: 'V1', title: 'Has Title', artist: 'A', score: 0, voters: {} }];

      let called = false;
      room.checkVideoAvailability = async () => { called = true; return new Map(); };

      await room.rehydrateVisibleMetadata();
      assert.equal(called, false, 'should skip the API when nothing is missing');
      room.destroy();
    });

    it('drops an upcoming track the API confirmed is gone (id absent from the result)', async () => {
      const room = new Room('rehydrate-drop', 'Drop', null, { owner_id: 'owner-1' });

      // currentTrack already has a title, so only the two title-less queue items get queried.
      room.state.currentTrack = { id: 'c1', videoId: 'VID_CUR', title: 'Now Playing', artist: 'A', score: 0, voters: {} };
      room.state.queue = [
        { id: 'c1', videoId: 'VID_CUR', title: 'Now Playing', artist: 'A', score: 0, voters: {} },
        { id: 'q2', videoId: 'VID_GONE', title: null, artist: null, score: 0, voters: {} },     // deleted/private → absent
        { id: 'q3', videoId: 'VID_OK', title: null, artist: null, score: 2, voters: { u1: 'up' } }, // resolvable
      ];

      // Successful call: VID_OK resolves, VID_GONE is OMITTED (mirrors a deleted/private/
      // non-embeddable video, which checkVideoAvailability leaves out of the Map).
      const requested = [];
      room.checkVideoAvailability = async (ids) => {
        requested.push(...ids);
        const map = new Map();
        for (const id of ids) {
          if (id === 'VID_OK') map.set(id, { title: 'OK Title', artist: 'OK Artist', thumbnail: 'http://thumb/ok', duration: 100 });
          // VID_GONE intentionally omitted → absent → confirmed unavailable
        }
        return map;
      };

      const ws = mockWs({ id: 'guest-1', name: 'Guest' });
      room.clients.add(ws);

      await room.rehydrateVisibleMetadata();

      assert.deepEqual(requested.sort(), ['VID_GONE', 'VID_OK']);
      // Confirmed-gone track removed; current + resolvable track kept, in order.
      assert.deepEqual(room.state.queue.map(t => t.videoId), ['VID_CUR', 'VID_OK']);
      assert.equal(room.state.queue[1].title, 'OK Title', 'survivor got healed');
      assert.equal(room.state.queue[1].score, 2, 'app data preserved on survivor');
      // Now-playing untouched.
      assert.equal(room.state.currentTrack.videoId, 'VID_CUR');
      assert.equal(room.state.currentTrack.title, 'Now Playing');

      // The shortened queue was broadcast.
      const delta = ws._messages.find(m => m.type === 'state_delta' && m.payload && m.payload.queue);
      assert.ok(delta, 'expected a state_delta with the cleaned queue');
      assert.equal(delta.payload.queue.length, 2);

      room.destroy();
    });

    it('keeps a track the API could not verify (present-but-null: no key / quota / error)', async () => {
      const room = new Room('rehydrate-keep', 'Keep', null, { owner_id: 'owner-1' });
      room.state.currentTrack = { id: 'c1', videoId: 'VID_CUR', title: 'Now', artist: 'A', score: 0, voters: {} };
      room.state.queue = [
        { id: 'c1', videoId: 'VID_CUR', title: 'Now', artist: 'A', score: 0, voters: {} },
        { id: 'q2', videoId: 'VID_UNVERIFIED', title: null, artist: null, score: 3, voters: { u1: 'up' } },
      ];

      // "Couldn't verify": every id comes back present-with-null, exactly as
      // checkVideoAvailability does with no API key or on an HTTP/fetch error.
      room.checkVideoAvailability = async (ids) => new Map(ids.map(id => [id, null]));

      const ws = mockWs({ id: 'guest-1', name: 'Guest' });
      room.clients.add(ws);

      await room.rehydrateVisibleMetadata();

      // Unverifiable track is retained as a skeleton (retriable later), not dropped.
      assert.equal(room.state.queue.length, 2);
      assert.equal(room.state.queue[1].videoId, 'VID_UNVERIFIED');
      assert.equal(room.state.queue[1].title, null);
      assert.equal(room.state.queue[1].score, 3, 'app data preserved');

      room.destroy();
    });

    it('never drops the now-playing track even when the API reports it gone', async () => {
      const room = new Room('rehydrate-current-gone', 'CurGone', null, { owner_id: 'owner-1' });
      // currentTrack itself is a cleared skeleton AND will come back absent.
      room.state.currentTrack = { id: 'c1', videoId: 'VID_GONE', title: null, artist: null, score: 0, voters: {} };
      room.state.queue = [
        { id: 'c1', videoId: 'VID_GONE', title: null, artist: null, score: 0, voters: {} },
        { id: 'q2', videoId: 'VID_OK', title: null, artist: null, score: 0, voters: {} },
      ];

      room.checkVideoAvailability = async (ids) => {
        const map = new Map();
        for (const id of ids) {
          if (id === 'VID_OK') map.set(id, { title: 'OK', artist: 'A', thumbnail: 'http://thumb/ok', duration: 50 });
          // VID_GONE omitted → absent
        }
        return map;
      };

      const ws = mockWs({ id: 'guest-1', name: 'Guest' });
      room.clients.add(ws);

      await room.rehydrateVisibleMetadata();

      // queue[0] mirrors currentTrack, so it is preserved despite being confirmed gone —
      // tick()/skip logic relies on queue[0] === current. It stays a skeleton; the playing
      // copy is resolved through PLAYBACK_ERROR, not yanked mid-rehydrate.
      assert.equal(room.state.queue.length, 2, 'current mirror retained, rest healed');
      assert.equal(room.state.queue[0].videoId, 'VID_GONE');
      assert.equal(room.state.currentTrack.videoId, 'VID_GONE');
      assert.equal(room.state.queue[1].title, 'OK');

      room.destroy();
    });
  });

  describe('Apple Music rooms', () => {
    const video = (id, title, duration = 221) => ({
      videoId: `am:video:${id}`, provider: 'apple', kind: 'musicVideo', title,
      artist: 'Dua Lipa', thumbnail: 'https://example.com/a.jpg', duration, explicit: false,
    });
    const song = (id, title) => ({ ...video(id, title), videoId: `am:song:${id}`, kind: 'song' });

    let calls = [];
    // songForVideo: { 'am:video:id': song track }, or a function (key) => track / promise.
    function useCatalog({ search = { videos: [], songs: [] }, items = [], fail = false, equivalents = {}, songForVideo = {} } = {}) {
      calls = [];
      const outage = () => Object.assign(new Error('down'), { code: 'APPLE_CATALOG_UNREACHABLE' });
      Room.setAppleCatalog({
        async search(storefront, term) {
          calls.push(['search', storefront, term]);
          if (fail) throw outage();
          return search;
        },
        async lookup(storefront, keys) {
          calls.push(['lookup', storefront, keys]);
          if (fail) throw outage();
          return new Map(items.filter(t => keys.includes(t.videoId)).map(t => [t.videoId, t]));
        },
        // equivalents: { 'am:song:US-id': track in this storefront }
        async equivalents(storefront, keys) {
          calls.push(['equivalents', storefront, keys]);
          if (fail) throw outage();
          return new Map(keys.filter(k => equivalents[k]).map(k => [k, equivalents[k]]));
        },
        async songForVideo(storefront, key, hint) {
          calls.push(['songForVideo', storefront, key, hint]);
          if (fail) throw outage();
          return typeof songForVideo === 'function' ? songForVideo(key) : (songForVideo[key] || null);
        },
      });
    }

    let roomCounter = 0;
    function appleRoom(storefront = 'nl') {
      const id = `apple-room-${++roomCounter}`;
      db.createRoom({ id, name: id, description: '', owner_id: 'owner-1', color: 'red', is_public: 1, password: null, provider: 'apple' });
      return new Room(id, id, null, { owner_id: 'owner-1', provider: 'apple', apple_storefront: storefront });
    }
    const ownerWs = () => mockWs({ id: 'owner-1', name: 'Owner' });
    const guestWs = () => mockWs({ id: 'guest-1', name: 'Guest' });
    const lastOf = (ws, type) => ws._messages.filter(m => m.type === type).pop();
    // A suggestion comes from a socket in the channel (queueSuggestion checks).
    const suggest = (room, ws, query) => {
      if (!room.clients.has(ws)) room.addClient(ws);
      return room.handleMessage(ws, { type: 'SUGGEST_SONG', payload: { query } });
    };

    after(() => Room.setAppleCatalog(null));

    it('needs the catalog and the host storefront before taking suggestions', async () => {
      Room.setAppleCatalog(null);
      const room = appleRoom();
      let ws = guestWs();
      await suggest(room, ws, 'new rules');
      assert.equal(lastOf(ws, 'error').code, 'APPLE_MUSIC_UNAVAILABLE');

      useCatalog();
      const unconnected = appleRoom(null);
      ws = guestWs();
      await suggest(unconnected, ws, 'new rules');
      assert.equal(lastOf(ws, 'error').code, 'APPLE_MUSIC_NOT_CONNECTED');
      assert.equal(calls.length, 0);
      room.destroy();
      unconnected.destroy();
    });

    it('stores the storefront only the host reports', async () => {
      const room = appleRoom(null);
      await room.handleMessage(guestWs(), { type: 'APPLE_STOREFRONT', payload: 'us' });
      assert.equal(room.metadata.apple_storefront, null);
      await room.handleMessage(ownerWs(), { type: 'APPLE_STOREFRONT', payload: 'DEU' });
      assert.equal(room.metadata.apple_storefront, null);
      await room.handleMessage(ownerWs(), { type: 'APPLE_STOREFRONT', payload: 'de' });
      assert.equal(room.metadata.apple_storefront, 'de');
      assert.equal(db.getRoom(room.id).apple_storefront, 'de');
      room.destroy();
    });

    it('queues the first music video of a search before any song', async () => {
      useCatalog({ search: { videos: [video(1258705880, 'New Rules')], songs: [song(1228739609, 'New Rules')] } });
      const room = appleRoom();
      const ws = guestWs();
      await suggest(room, ws, 'new rules');
      assert.deepEqual(calls[0], ['search', 'nl', 'new rules']);
      assert.equal(lastOf(ws, 'success').message, 'Added');
      assert.equal(room.state.currentTrack.videoId, 'am:video:1258705880');
      assert.equal(room.state.queue[0].suggestedBy, 'guest-1');
      room.destroy();
    });

    it('queues the original music video when Apple ranks a remix first', async () => {
      useCatalog({ search: { videos: [video(1, 'Levitating (The Blessed Madonna Remix)'), video(2, 'Levitating')], songs: [] } });
      const room = appleRoom();
      await suggest(room, guestWs(), 'dua lipa levitating');
      assert.equal(room.state.currentTrack.videoId, 'am:video:2');
      room.destroy();
    });

    it('falls back to a song when there is no music video', async () => {
      useCatalog({ search: { videos: [], songs: [song(1538003843, 'Levitating')] } });
      const room = appleRoom();
      await suggest(room, guestWs(), 'levitating');
      assert.equal(room.state.currentTrack.videoId, 'am:song:1538003843');
      room.destroy();
    });

    it('looks music.apple.com links up in the host storefront', async () => {
      useCatalog({ items: [video(1258705880, 'New Rules')] });
      const room = appleRoom('de');
      await suggest(room, guestWs(), 'https://music.apple.com/us/music-video/new-rules/1258705880');
      assert.deepEqual(calls[0], ['lookup', 'de', ['am:video:1258705880']]);
      assert.equal(room.state.currentTrack.videoId, 'am:video:1258705880');

      const ws = guestWs();
      await suggest(room, ws, 'https://music.apple.com/us/music-video/gone/999');
      assert.equal(lastOf(ws, 'error').code, 'APPLE_MUSIC_NOT_IN_STOREFRONT');
      room.destroy();
    });

    it('refuses YouTube links without asking any catalog', async () => {
      useCatalog();
      const room = appleRoom();
      const ws = guestWs();
      await suggest(room, ws, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
      assert.equal(lastOf(ws, 'error').code, 'APPLE_MUSIC_ROOM');
      assert.equal(calls.length, 0);
      assert.equal(room.state.queue.length, 0);
      room.destroy();
    });

    it('applies bans and the maximum duration', async () => {
      useCatalog({ search: { videos: [video(1, 'Long One', 900)], songs: [] }, items: [video(2, 'Banned')] });
      const room = appleRoom();
      room.state.bannedVideos = [{ videoId: 'am:video:2', title: 'Banned' }];

      let ws = guestWs();
      await suggest(room, ws, 'https://music.apple.com/nl/music-video/banned/2');
      assert.match(lastOf(ws, 'error').message, /banned/);
      assert.equal(calls.length, 0, 'a banned link needs no lookup');

      ws = guestWs();
      await suggest(room, ws, 'long one');
      assert.match(lastOf(ws, 'error').message, /too long/);
      assert.equal(room.state.queue.length, 0);
      room.destroy();
    });

    it("takes the owner's country as the storefront until the player reports the account's", async () => {
      useCatalog();
      const room = appleRoom(null);
      const guest = guestWs();
      guest.country = 'de';
      room.addClient(guest);
      assert.equal(room.metadata.apple_storefront, null, 'a guest never sets it');

      const owner = ownerWs();
      owner.country = 'nl';
      const info = mock.method(require('../logger'), 'info', () => {});
      room.addClient(owner);
      assert.equal(room.metadata.apple_storefront, 'nl');
      assert.equal(room.state.appleStorefront, 'nl', 'guests get it for previews');

      await room.handleMessage(owner, { type: 'APPLE_STOREFRONT', payload: 'be' });
      assert.equal(room.state.appleStorefront, 'be');
      const lines = info.mock.calls.map((call) => String(call.arguments[0])).filter((line) => /storefront/i.test(line));
      info.mock.restore();
      assert.equal(lines.length, 2);
      assert.ok(lines.every((line) => !/\b(nl|be)\b/i.test(line)), 'the log never names the country');
      room.destroy();
    });

    it('moves waiting entries to the ids of a new storefront and drops what it lacks', async () => {
      const dutch = { ...song(1715687117, 'Sexy Bitch (feat. Akon)'), artist: 'David Guetta' };
      useCatalog({ items: [video(1, 'Playing'), video(2, 'Everywhere')], equivalents: { 'am:song:693246512': dutch } });
      const room = appleRoom('us');
      room.state.queue = [video(1, 'Playing'), video(2, 'Everywhere'), song(693246512, 'Sexy Bitch'), video(3, 'US only')]
        .map((t, i) => ({ ...t, id: `q${i + 1}`, score: 0, voters: {} }));
      room.state.currentTrack = room.state.queue[0];
      room.state.pendingSuggestions = [{ ...video(4, 'Also US only'), id: 'p1', score: 0, voters: {} }];

      room.setAppleStorefront('nl');
      await new Promise(resolve => setTimeout(resolve, 10));
      assert.deepEqual(room.state.queue.map(t => t.videoId), ['am:video:1', 'am:video:2', 'am:song:1715687117']);
      assert.equal(room.state.queue[2].id, 'q3', 'the same entry, votes and all');
      assert.equal(room.state.pendingSuggestions.length, 0);
      room.destroy();
    });

    it('refuses links it cannot play instead of searching them as text', async () => {
      useCatalog({ search: { videos: [video(9, 'Open Your Eyes')], songs: [] } });
      const room = appleRoom();
      const ws = guestWs();
      await suggest(room, ws, 'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT');
      assert.equal(lastOf(ws, 'error').code, 'APPLE_MUSIC_ROOM');
      const another = guestWs(); // past the per-socket wait between suggestions
      await suggest(room, another, 'https://music.apple.com/nl/album/future-nostalgia/1538003494');
      assert.equal(lastOf(another, 'error').code, 'APPLE_MUSIC_LINK_UNSUPPORTED');
      assert.equal(room.state.queue.length, 0);
      assert.equal(calls.some(c => c[0] === 'search'), false, 'no text search');
      room.destroy();
    });

    it('takes a link from another country as the same recording in the host country', async () => {
      const dutch = { ...song(1715687117, 'Sexy Bitch (feat. Akon)'), artist: 'David Guetta' };
      useCatalog({ equivalents: { 'am:song:693246512': dutch } });
      const room = appleRoom('nl');
      const ws = guestWs();
      await suggest(room, ws, 'https://music.apple.com/us/song/sexy-bitch-feat-akon/693246512');
      assert.equal(room.state.queue[0] && room.state.queue[0].videoId, 'am:song:1715687117');
      room.destroy();
    });

    it('reports a catalog outage as an error', async () => {
      useCatalog({ fail: true });
      const room = appleRoom();
      const ws = guestWs();
      await suggest(room, ws, 'new rules');
      assert.equal(lastOf(ws, 'error').code, 'APPLE_MUSIC_CATALOG_ERROR');
      room.destroy();
    });

    it('checks Apple keys against the catalog, never YouTube', async () => {
      useCatalog({ items: [video(1, 'Still There')] });
      const room = appleRoom();
      const result = await room.checkVideoAvailability(['am:video:1', 'am:video:2']);
      const { fetched_at, ...meta } = result.get('am:video:1');
      assert.deepEqual(meta, { title: 'Still There', artist: 'Dua Lipa', thumbnail: 'https://example.com/a.jpg', duration: 221 });
      assert.ok(Math.abs(Date.now() / 1000 - fetched_at) < 60, 'told just now');
      assert.equal(result.has('am:video:2'), false, 'confirmed gone in this storefront');
      assert.equal(db.getVideo('am:video:1').title, 'Still There');

      useCatalog({ fail: true });
      const unchecked = await room.checkVideoAvailability(['am:video:1']);
      assert.equal(unchecked.has('am:video:1'), true);
      assert.equal(unchecked.get('am:video:1'), null);
      room.destroy();
    });

    it('pauses on host-side errors and skips only unplayable items', async () => {
      useCatalog();
      const room = appleRoom();
      const owner = ownerWs();
      room.addClient(owner);
      const first = { ...video(1, 'First'), id: 'q1', score: 0, voters: {} };
      const second = { ...video(2, 'Second'), id: 'q2', score: 0, voters: {} };
      room.state.currentTrack = { ...first, startedAt: Date.now() };
      room.state.queue = [room.state.currentTrack, second];
      room.state.isPlaying = true;

      await room.handleMessage(owner, { type: 'PLAYBACK_ERROR', payload: { videoId: 'am:video:1', errorCode: 'SUBSCRIPTION_ERROR' } });
      assert.equal(room.state.isPlaying, false);
      assert.equal(room.state.currentTrack.videoId, 'am:video:1');
      assert.deepEqual(lastOf(owner, 'APPLE_PLAYBACK_PROBLEM').payload, { code: 'SUBSCRIPTION_ERROR' });

      // While the room is paused, an item error waits for the host.
      await room.handleMessage(owner, { type: 'PLAYBACK_ERROR', payload: { videoId: 'am:video:1', errorCode: 'CONTENT_UNAVAILABLE' } });
      assert.equal(room.state.currentTrack.videoId, 'am:video:1');
      assert.equal(room.state.isPlaying, false);
      // Playing again, the item cannot be played and gives way.
      await room.handleMessage(owner, { type: 'PLAY_PAUSE', payload: true });
      await room.handleMessage(owner, { type: 'PLAYBACK_ERROR', payload: { videoId: 'am:video:1', errorCode: 'CONTENT_UNAVAILABLE' } });
      assert.equal(room.state.currentTrack.videoId, 'am:video:2');

      await room.handleMessage(owner, { type: 'PLAYBACK_ERROR', payload: { videoId: { bad: true } } });
      assert.equal(room.state.currentTrack.videoId, 'am:video:2', 'malformed payloads are ignored');
      room.destroy();
    });

    it('keeps an item the storefront does not offer out of history and the Auto-DJ', async () => {
      useCatalog({ items: [video(2, 'Second')] });
      const room = appleRoom();
      const owner = ownerWs();
      room.addClient(owner);
      const unplayable = { ...song(693246512, 'Not in NL'), id: 'q1', score: 0, voters: {} };
      // An earlier failure had already put it into the history the Auto-DJ draws from.
      room.state.history = [{ ...unplayable, playedAt: Date.now() - 60000 }, { ...video(2, 'Second'), playedAt: Date.now() - 50000 }];
      room.state.autoRefill = true;
      room.state.currentTrack = { ...unplayable, startedAt: Date.now() };
      room.state.queue = [room.state.currentTrack];
      room.state.isPlaying = true;

      await room.handleMessage(owner, { type: 'PLAYBACK_ERROR', payload: { videoId: 'am:song:693246512', errorCode: 'NOT_FOUND' } });
      await new Promise(resolve => setImmediate(resolve));

      assert.equal(room.state.history.some(t => t.videoId === 'am:song:693246512'), false, 'not in history');
      assert.equal(room.state.queue.some(t => t.videoId === 'am:song:693246512'), false, 'not queued again');
      room.destroy();
    });

    it('does not let a second click on the end of the bar skip the next track too', async () => {
      useCatalog();
      const room = appleRoom();
      const owner = ownerWs();
      room.addClient(owner);
      const first = { ...video(1, 'First'), id: 'q1', score: 0, voters: {} };
      const second = { ...video(2, 'Second'), id: 'q2', score: 0, voters: {} };
      room.state.currentTrack = { ...first, startedAt: Date.now() - 60000 };
      room.state.queue = [room.state.currentTrack, second];
      room.state.isPlaying = true;

      // The first click seeks to the end, and the next tick moves on.
      await room.handleMessage(owner, { type: 'SEEK_TO', payload: 221 });
      room.tick();
      assert.equal(room.state.currentTrack.videoId, 'am:video:2');

      // The second click, a moment later, was aimed at the first track.
      await room.handleMessage(owner, { type: 'SEEK_TO', payload: 220.8 });
      room.tick();
      assert.equal(room.state.currentTrack.videoId, 'am:video:2', 'the next track keeps playing');
      assert.ok(room.state.progress < 5, 'from its start');

      // A deliberate seek on the new track still works.
      room.currentTrackSince = Date.now() - 3000;
      await room.handleMessage(owner, { type: 'SEEK_TO', payload: 100 });
      assert.equal(room.state.progress, 100);
      room.destroy();
    });

    // An owner socket that reports a player able to play.
    const withPlayer = (room, ws, state = 'ready') => {
      if (!room.clients.has(ws)) room.addClient(ws);
      ws.applePlayerState = state;
      room.applePlayer = { ws, state, lastSeen: Date.now() };
      return ws;
    };

    it('lets one owner device play and puts the others on standby until they take over', async () => {
      useCatalog();
      const room = appleRoom();
      const tv = ownerWs();
      const laptop = ownerWs();
      room.addClient(tv);
      room.addClient(laptop);

      await room.handleMessage(tv, { type: 'APPLE_PLAYER_STATUS', payload: { state: 'ready' } });
      await room.handleMessage(laptop, { type: 'APPLE_PLAYER_STATUS', payload: { state: 'ready' } });
      assert.deepEqual(lastOf(tv, 'APPLE_PLAYER_LEASE').payload, { active: true });
      assert.deepEqual(lastOf(laptop, 'APPLE_PLAYER_LEASE').payload, { active: false });

      // Only the player's errors count.
      playing(room, [video(1, 'One'), video(2, 'Two')]);
      await room.handleMessage(laptop, { type: 'PLAYBACK_ERROR', payload: { videoId: 'am:video:1', errorCode: 'NOT_FOUND' } });
      assert.equal(room.state.currentTrack.videoId, 'am:video:1');

      await room.handleMessage(laptop, { type: 'APPLE_PLAYER_CLAIM' });
      assert.deepEqual(lastOf(laptop, 'APPLE_PLAYER_LEASE').payload, { active: true });
      assert.deepEqual(lastOf(tv, 'APPLE_PLAYER_LEASE').payload, { active: false });

      // The player closes: the device on standby takes over.
      room.removeClient(laptop);
      assert.equal(room.applePlayer.ws, tv);
      assert.deepEqual(lastOf(tv, 'APPLE_PLAYER_LEASE').payload, { active: true });
      room.destroy();
    });

    it('holds its position while no host player can play and goes on from there', async () => {
      useCatalog();
      const room = appleRoom();
      const owner = ownerWs();
      room.addClient(owner);
      playing(room, [video(1, 'One'), video(2, 'Two')]);
      room.state.currentTrack.startedAt = Date.now() - 40000;
      room.state.queue[0] = room.state.currentTrack;

      room.tick(); // no player: the grace starts, the clock still runs
      assert.equal(room.state.waitingForHost, false);
      room.hostMissingSince = Date.now() - 20000;
      room.tick();
      assert.equal(room.state.waitingForHost, true);
      const held = room.state.progress;
      assert.ok(held >= 40 && held <= 41, `held at ${held}`);

      // Ten minutes without a host: nothing moves.
      room.state.currentTrack.startedAt -= 600000;
      room.tick();
      assert.equal(room.state.currentTrack.videoId, 'am:video:1');
      assert.equal(room.state.progress, held);

      owner._messages.length = 0;
      await room.handleMessage(owner, { type: 'APPLE_PLAYER_STATUS', payload: { state: 'playing' } });
      assert.equal(room.state.waitingForHost, false);
      room.flushBroadcast(); // the end of the broadcast window the wait opened
      const back = owner._messages.find(m => m.type === 'state_delta' && m.payload.waitingForHost === false);
      assert.equal(back?.payload.progress, held, 'the clients are told where it goes on');
      room.tick();
      assert.equal(room.state.currentTrack.videoId, 'am:video:1', 'not skipped');
      assert.ok(room.state.progress >= held && room.state.progress <= held + 1, `goes on at ${held}, got ${room.state.progress}`);
      room.destroy();
    });

    describe('the clock follows the player', () => {
      const report = (room, ws, position, extra = {}) => room.handleMessage(ws, {
        type: 'APPLE_PLAYER_STATUS',
        payload: { state: 'playing', position, trackId: room.state.currentTrack.id, seeks: room.state.seeks, ...extra },
      });

      it('goes by the position its player reports', async () => {
        useCatalog();
        const room = appleRoom();
        const owner = withPlayer(room, ownerWs());
        const guest = mockWs();
        room.addClient(guest);
        playing(room, [video(1, 'One'), video(2, 'Two')]);
        // The room started the track three seconds before the player did.
        room.setTrackPosition(3);

        await report(room, owner, 0);
        assert.ok(room.exactPosition() < 0.5, `clock at ${room.exactPosition()}`);
        assert.equal(lastOf(guest, 'progress').payload, 0, 'every client is told');

        // In step with the player: nothing to tell.
        guest._messages.length = 0;
        await report(room, owner, 0);
        assert.equal(lastOf(guest, 'progress'), undefined);

        // The player buffered for a while.
        room.setTrackPosition(40);
        await report(room, owner, 31);
        assert.ok(Math.abs(room.exactPosition() - 31) < 0.5);
        assert.equal(room.state.progress, 31);
        room.destroy();
      });

      it('moves on when its player reaches the end, not before', async () => {
        useCatalog();
        const room = appleRoom();
        const owner = withPlayer(room, ownerWs());
        playing(room, [video(1, 'One', 200), video(2, 'Two')]);
        // By the room's own count the track would be over.
        room.setTrackPosition(200);
        await report(room, owner, 196);
        room.tick();
        assert.equal(room.state.currentTrack.videoId, 'am:video:1', 'the player is not through yet');

        await report(room, owner, 200);
        room.tick();
        assert.equal(room.state.currentTrack.videoId, 'am:video:2');
        room.destroy();
      });

      it('keeps a seek against reports from before it, and tells the player to jump', async () => {
        useCatalog();
        const room = appleRoom();
        const phone = withPlayer(room, ownerWs());
        const laptop = ownerWs();
        room.addClient(laptop);
        playing(room, [video(1, 'One'), video(2, 'Two')]);
        room.currentTrackSince = Date.now() - 5000;
        room.setTrackPosition(20);
        const before = room.state.seeks;

        // The laptop, on standby, seeks.
        await room.handleMessage(laptop, { type: 'SEEK_TO', payload: 120 });
        assert.equal(room.state.seeks, before + 1);
        const told = phone._messages.filter(m => m.type === 'state_delta').pop();
        assert.deepEqual(told.payload, { progress: 120, seeks: before + 1 });

        // A report the phone sent before it heard of the seek.
        await report(room, phone, 21, { seeks: before });
        assert.ok(Math.abs(room.exactPosition() - 120) < 0.5, 'the seek stands');

        // The phone has jumped and says so.
        await report(room, phone, 123);
        assert.ok(Math.abs(room.exactPosition() - 123) < 0.5);
        room.destroy();
      });

      it('takes no position for another entry, from a standby device, or while paused', async () => {
        useCatalog();
        const room = appleRoom();
        const phone = withPlayer(room, ownerWs());
        const laptop = ownerWs();
        room.addClient(laptop);
        playing(room, [video(1, 'One'), video(2, 'Two')]);
        room.setTrackPosition(50);

        await report(room, phone, 10, { trackId: 'q2' });
        assert.ok(Math.abs(room.exactPosition() - 50) < 0.5, 'a report for the previous entry');

        await room.handleMessage(laptop, { type: 'APPLE_PLAYER_STATUS', payload: { state: 'playing', position: 10, trackId: 'q1', seeks: room.state.seeks } });
        assert.ok(Math.abs(room.exactPosition() - 50) < 0.5, 'not the player');
        assert.equal(room.applePlayer.ws, phone);

        await room.handleMessage(phone, { type: 'PLAY_PAUSE', payload: false });
        await report(room, phone, 10);
        assert.equal(room.state.progress, 50, 'a report that crossed the pause');

        // On play the clock starts where the room paused; the player then says where it is.
        await room.handleMessage(phone, { type: 'PLAY_PAUSE', payload: true });
        assert.ok(Math.abs(room.exactPosition() - 50) < 0.5);
        await report(room, phone, 48);
        assert.ok(Math.abs(room.exactPosition() - 48) < 0.5);
        room.destroy();
      });

      it('leaves a room without a reporting player, and a YouTube room, as they were', async () => {
        useCatalog();
        const room = appleRoom();
        const owner = withPlayer(room, ownerWs());
        playing(room, [video(1, 'One'), video(2, 'Two')]);
        room.setTrackPosition(50);
        // A page from before players reported their position.
        await room.handleMessage(owner, { type: 'APPLE_PLAYER_STATUS', payload: { state: 'playing' } });
        assert.ok(Math.abs(room.exactPosition() - 50) < 0.5);
        room.destroy();

        const tube = new Room('yt-seeks', 'Tube', null, { owner_id: 'owner-1' });
        assert.equal('seeks' in tube.state, false);
        const tubeOwner = ownerWs();
        tube.addClient(tubeOwner);
        tube.state.currentTrack = { id: 'y1', videoId: 'abc', duration: 200, startedAt: Date.now() };
        tube.state.queue = [tube.state.currentTrack];
        tube.state.isPlaying = true;
        tube.currentTrackSince = Date.now() - 5000;
        await tube.handleMessage(tubeOwner, { type: 'SEEK_TO', payload: 100 });
        assert.deepEqual(tubeOwner._messages.filter(m => m.type === 'state_delta').pop().payload, { progress: 100 });
        tube.destroy();
      });
    });

    it('lets the Auto-DJ wait for the host and fill the room when the host is back', async () => {
      useCatalog({ items: [video(1, 'Fine')] });
      const room = appleRoom();
      room.state.autoRefill = true;
      room.state.history = [{ ...video(1, 'Fine'), playedAt: Date.now() - 60000 }];
      await room.populateQueueFromHistory();
      assert.equal(room.state.queue.length, 0, 'nobody to hear it');

      const owner = ownerWs();
      room.addClient(owner);
      await room.handleMessage(owner, { type: 'APPLE_PLAYER_STATUS', payload: { state: 'ready' } });
      await new Promise(resolve => setTimeout(resolve, 10));
      assert.equal(room.state.currentTrack && room.state.currentTrack.videoId, 'am:video:1');
      room.destroy();
    });

    const playing = (room, tracks) => {
      room.state.queue = tracks.map((t, i) => ({ ...t, id: `q${i + 1}`, score: 0, voters: {} }));
      room.state.currentTrack = { ...room.state.queue[0], startedAt: Date.now() };
      room.state.queue[0] = room.state.currentTrack;
      room.state.isPlaying = true;
    };

    describe('a player that cannot play music videos (Android)', () => {
      const asSong = (room, ws, videoId, trackId) =>
        room.handleMessage(ws, { type: 'APPLE_PLAY_AS_SONG', payload: { videoId, trackId } });

      it('plays the current music video as its song: same entry, the song\'s length, the position kept', async () => {
        useCatalog({ songForVideo: { 'am:video:1': { ...song(11, 'One (Album)'), duration: 180 } } });
        const room = appleRoom();
        const owner = withPlayer(room, ownerWs());
        playing(room, [video(1, 'One', 200), video(2, 'Two')]);
        room.state.currentTrack.suggestedBy = 'guest-1';
        room.state.queue[0] = room.state.currentTrack;
        room.setTrackPosition(60);

        await asSong(room, owner, 'am:video:1', 'q1');
        const current = room.state.currentTrack;
        assert.deepEqual(calls.pop(), ['songForVideo', 'nl', 'am:video:1', { title: 'One', artist: 'Dua Lipa' }]);
        assert.equal(current.id, 'q1');
        assert.equal(current.videoId, 'am:song:11');
        assert.equal(current.title, 'One (Album)');
        assert.equal(current.duration, 180);
        assert.equal(current.suggestedBy, 'guest-1');
        assert.equal(room.state.queue[0], current);
        assert.equal(room.state.queue[1].videoId, 'am:video:2', 'later entries stay videos');
        assert.ok(Math.abs(room.currentPosition() - 60) <= 1);
        room.destroy();
      });

      it('keeps the position inside a shorter song', async () => {
        useCatalog({ songForVideo: { 'am:video:1': { ...song(11, 'One'), duration: 180 } } });
        const room = appleRoom();
        const owner = withPlayer(room, ownerWs());
        playing(room, [video(1, 'One', 240)]);
        room.setTrackPosition(200);
        await asSong(room, owner, 'am:video:1', 'q1');
        assert.equal(room.state.currentTrack.videoId, 'am:song:11');
        assert.ok(room.currentPosition() <= 175);
        room.destroy();
      });

      it('listens only to the room\'s player, and only about the current music video', async () => {
        useCatalog({ songForVideo: { 'am:video:1': song(11, 'One'), 'am:video:2': song(12, 'Two') } });
        const room = appleRoom();
        const player = withPlayer(room, ownerWs());
        const standby = ownerWs();
        room.addClient(standby);
        const guest = guestWs();
        room.addClient(guest);
        playing(room, [video(1, 'One'), video(2, 'Two')]);

        await asSong(room, guest, 'am:video:1', 'q1');
        await asSong(room, standby, 'am:video:1', 'q1');
        await asSong(room, player, 'am:video:2', 'q2');
        await asSong(room, player, 'am:video:1', 'q9');
        await room.handleMessage(player, { type: 'APPLE_PLAY_AS_SONG', payload: { videoId: { bad: true } } });
        assert.equal(room.state.currentTrack.videoId, 'am:video:1');
        assert.equal(calls.length, 0);

        room.state.currentTrack = { ...room.state.currentTrack, videoId: 'am:song:5' };
        await asSong(room, player, 'am:song:5', 'q1');
        assert.equal(calls.length, 0, 'a song needs no swap');
        room.destroy();
      });

      it('skips a music video Apple knows no song for, like any item it cannot play', async () => {
        useCatalog();
        const room = appleRoom();
        const owner = withPlayer(room, ownerWs());
        playing(room, [video(1, 'Live'), video(2, 'Two')]);
        await asSong(room, owner, 'am:video:1', 'q1');
        assert.equal(room.state.currentTrack.videoId, 'am:video:2');
        assert.ok(!room.state.history.some(t => t.videoId === 'am:video:1'));
        room.destroy();
      });

      it('drops a song that arrives after the room moved on', async () => {
        let answer;
        useCatalog({ songForVideo: () => new Promise((resolve) => { answer = resolve; }) });
        const room = appleRoom();
        const owner = withPlayer(room, ownerWs());
        playing(room, [video(1, 'One'), video(2, 'Two')]);
        const asking = asSong(room, owner, 'am:video:1', 'q1');
        await new Promise(resolve => setImmediate(resolve));
        room.handleNextTrack();
        answer(song(11, 'One'));
        await asking;
        assert.equal(room.state.currentTrack.videoId, 'am:video:2');
        assert.ok(!room.state.queue.some(t => t.videoId === 'am:song:11'));
        room.destroy();
      });
    });

    it('moves on from item errors in a row step by step and never pauses', async (t) => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      useCatalog();
      const room = appleRoom();
      const owner = ownerWs();
      room.addClient(owner);
      playing(room, [video(1, 'One'), video(2, 'Two'), video(3, 'Three'), video(4, 'Four')]);
      const fail = (id) => room.handleMessage(owner, { type: 'PLAYBACK_ERROR', payload: { videoId: `am:video:${id}`, errorCode: 'CONTENT_UNSUPPORTED' } });

      await fail(1);
      assert.equal(room.state.currentTrack.videoId, 'am:video:2', 'the first failure moves on at once');
      await fail(2);
      await fail(2); // the same error again changes nothing
      t.mock.timers.tick(1999);
      assert.equal(room.state.currentTrack.videoId, 'am:video:2', 'the second in a row waits');
      t.mock.timers.tick(1);
      assert.equal(room.state.currentTrack.videoId, 'am:video:3', 'after 2 s');
      await fail(3);
      t.mock.timers.tick(4000);
      assert.equal(room.state.currentTrack.videoId, 'am:video:4', 'the third after 4 s');
      assert.equal(room.state.isPlaying, true, 'never paused');
      assert.deepEqual(room.state.queue.map(e => e.videoId), ['am:video:4', 'am:video:3'], 'the third goes back to the end');
      assert.ok(!room.ipBlockedVideos.has('am:video:1'), 'the first in the run is forgotten');
      assert.ok(room.ipBlockedVideos.has('am:video:2'), 'a later one only waits a while for the Auto-DJ');
      assert.equal(lastOf(owner, 'APPLE_PLAYBACK_PROBLEM'), undefined);
      room.destroy();
    });

    it('treats a geo block as a problem on the host side', async () => {
      useCatalog();
      const room = appleRoom();
      const owner = ownerWs();
      room.addClient(owner);
      playing(room, [video(1, 'One'), video(2, 'Two')]);
      await room.handleMessage(owner, { type: 'PLAYBACK_ERROR', payload: { videoId: 'am:video:1', errorCode: 'GEO_BLOCK' } });
      assert.equal(room.state.currentTrack.videoId, 'am:video:1');
      assert.equal(room.state.isPlaying, false);
      room.destroy();
    });

    it('ignores an error or a duration reported for an earlier entry of the same song', async () => {
      useCatalog();
      const room = appleRoom();
      const owner = ownerWs();
      room.addClient(owner);
      playing(room, [video(1, 'Again'), video(1, 'Again'), video(2, 'Next')]);
      room.handleNextTrack();
      assert.equal(room.state.currentTrack.id, 'q2');

      await room.handleMessage(owner, { type: 'PLAYBACK_ERROR', payload: { videoId: 'am:video:1', errorCode: 'NOT_FOUND', trackId: 'q1' } });
      assert.equal(room.state.currentTrack.id, 'q2', 'not skipped');
      await room.handleMessage(owner, { type: 'UPDATE_DURATION', payload: { duration: 30, trackId: 'q1' } });
      assert.equal(room.state.currentTrack.duration, 221, 'duration untouched');
      room.destroy();
    });

    it('keeps the catalog length over the length the player reports', async () => {
      useCatalog();
      const room = appleRoom();
      const owner = ownerWs();
      room.addClient(owner);
      playing(room, [video(1, 'Known'), { ...video(2, 'Unknown'), duration: null }]);
      await room.handleMessage(owner, { type: 'UPDATE_DURATION', payload: { duration: 30, trackId: 'q1' } });
      assert.equal(room.state.currentTrack.duration, 221);

      room.handleNextTrack();
      await room.handleMessage(owner, { type: 'UPDATE_DURATION', payload: 187 });
      assert.equal(room.state.currentTrack.duration, 187, 'fills a missing length');
      room.destroy();
    });

    it('removes an unplayable item from the stored history as well', async () => {
      useCatalog();
      const room = appleRoom();
      const owner = ownerWs();
      room.addClient(owner);
      const unplayable = { ...song(693246512, 'Not in NL'), playedAt: Date.now() - 60000 };
      db.addToRoomHistory(room.id, unplayable);
      room.state.history = [unplayable];
      playing(room, [song(693246512, 'Not in NL'), video(2, 'Two')]);

      await room.handleMessage(owner, { type: 'PLAYBACK_ERROR', payload: { videoId: 'am:song:693246512', errorCode: 'NOT_FOUND' } });
      assert.equal(db.getRoomHistory(room.id).some(t => t.videoId === 'am:song:693246512'), false);
      room.destroy();
    });

    it('lets the Auto-DJ pick only checked, unbanned items, and nothing without a storefront', async () => {
      useCatalog({ items: [video(1, 'Fine'), video(2, 'Banned')] });
      const room = appleRoom();
      room.state.autoRefill = true;
      room.state.history = [video(1, 'Fine'), video(2, 'Banned'), video(3, 'Gone')].map(t => ({ ...t, playedAt: Date.now() - 60000 }));
      room.state.bannedVideos = [{ videoId: 'am:video:2', title: 'Banned' }];
      withPlayer(room, ownerWs());

      await room.populateQueueFromHistory();
      assert.deepEqual(room.state.queue.map(t => t.videoId), ['am:video:1']);
      assert.equal(room.state.currentTrack.videoId, 'am:video:1');
      assert.equal(room.state.history.some(t => t.videoId === 'am:video:3'), false, 'gone from history');
      room.destroy();

      const unconnected = appleRoom(null);
      unconnected.state.autoRefill = true;
      unconnected.state.history = [{ ...video(1, 'Fine'), playedAt: Date.now() - 60000 }];
      await unconnected.populateQueueFromHistory();
      assert.equal(unconnected.state.queue.length, 0);
      unconnected.destroy();
    });

    it('starts the refill even when play was pressed while it ran', async () => {
      useCatalog({ items: [video(1, 'Fine')] });
      const room = appleRoom();
      room.state.history = [{ ...video(1, 'Fine'), playedAt: Date.now() - 60000 }];
      withPlayer(room, ownerWs());
      room.state.isPlaying = true; // play pressed, nothing current
      await room.populateQueueFromHistory();
      assert.equal(room.state.currentTrack && room.state.currentTrack.videoId, 'am:video:1');
      room.destroy();
    });
  });

  // Last, after everything above: also a field that no new room has, but that
  // comes with an update.
  it('sends no field that nobody has decided about', () => {
    // The Apple Music tests make their entries straight from catalog titles,
    // which have these as well. An entry of the server does not.
    for (const field of ['provider', 'kind', 'explicit']) newFields.delete(field);
    assert.deepEqual([...newFields], [], 'decide who may see it: test/helpers/room-fields.js');
  });
});
