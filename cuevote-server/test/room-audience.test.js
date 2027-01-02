// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// What a room tells whom: its owner, a member with an account, a guest without
// one, and a visitor who never signed in.

require('./helpers/no-network');
const { describe, it, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { makeWorkDir, startServer, connect, request, joinRoom, waitFor } = require('./helpers/server');
const { FIELDS, APPLE_FIELDS, TRACK_FIELDS, trackFields } = require('./helpers/room-fields');
const { HOLD_BACK_BYTES } = require('../unread');

const OWNER = { id: 'owner-sub', email: 'owner@example.test', name: 'Room Owner', picture: '' };
const MEMBER = { id: 'member-sub', email: 'member@example.test', name: 'Room Member', picture: '' };
const LEAVER = { id: 'leaver-sub', email: 'leaver@example.test', name: 'Leaving Member', picture: '' };
const GUEST = { id: 'guest:0a1b2c3d', name: 'Guest AB12', guestTag: 'AB12', isGuest: true };

const videoId = (n) => `vid${String(n).padStart(8, '0')}`;

// A suggestion as it waits for approval.
const suggestion = (n, by = LEAVER) => ({
  id: `s-${n}`, videoId: videoId(n), title: `Song ${n}`, artist: `Artist ${n}`, thumbnail: '', duration: 200, score: 0,
  voters: {}, suggestedBy: by.id, suggestedByUsername: by.name, suggestedByIsGuest: false, suggestedAt: Date.now(),
});

// Longer than any broadcast waits (LIST_WINDOW_MAX_MS in Room.js).
const QUIET_MS = 5000;
// More than a socket may leave unread and still be told everything.
const LAGGING = HOLD_BACK_BYTES + 1;

describe('what a room tells whom', () => {
  let dir;
  let db;
  let Room;
  let moderation;
  let rooms = [];
  let count = 0;

  before(() => {
    dir = makeWorkDir();
    const cwd = process.cwd();
    process.chdir(dir); // db.js opens ./cuevote.db
    db = require('../db');
    process.chdir(cwd);
    Room = require('../Room');
    moderation = require('../moderation');
    for (const user of [OWNER, MEMBER, LEAVER]) db.upsertUser(user);
  });

  afterEach(() => {
    for (const room of rooms) room.destroy();
    rooms = [];
  });

  after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function newRoom(state = {}, metadata = {}) {
    const id = `audience-${++count}`;
    db.createRoom({ id, name: id, description: 'test', owner_id: OWNER.id, color: 'from-gray-700 to-black', is_public: 1, password: null });
    const room = new Room(id, id, null, { ...db.getRoom(id), ...metadata });
    Object.assign(room.state, state);
    rooms.push(room);
    return room;
  }

  // Joins the room as `user`. `news()` is what came since it was last asked.
  function join(room, user) {
    const sent = [];
    const ws = { readyState: 1, user, bufferedAmount: 0, send(data) { sent.push(JSON.parse(data)); }, news: () => sent.splice(0) };
    room.addClient(ws);
    return ws;
  }

  // The owner joins between the others: whoever is told nothing must not keep
  // those after them from hearing of it.
  const joinAll = (room) => ({ guest: join(room, GUEST), owner: join(room, OWNER), member: join(room, MEMBER), visitor: join(room, null) });
  const newsOf = (people) => Object.fromEntries(Object.entries(people).map(([who, ws]) => [who, ws.news()]));

  for (const provider of ['youtube', 'apple']) {
    it(`these fields and no others, in a ${provider} room`, () => {
      const room = newRoom({ isRefilling: false }, { provider }); // set by the first refill
      const people = joinAll(room);
      const expected = Object.fromEntries(Object.entries(FIELDS).map(([who, fields]) => (
        [who, [...fields, ...(provider === 'apple' ? APPLE_FIELDS : [])].sort()]
      )));
      const joining = Object.entries(newsOf(people)).map(([who, [{ payload }]]) => [who, Object.keys(payload).sort()]);
      assert.deepEqual(Object.fromEntries(joining), expected, 'on joining');

      // Each field changes on its own, so that one with nothing for a viewer shows.
      const told = { owner: [], member: [], guest: [], visitor: [] };
      for (const field of Object.keys(room.state)) {
        room.updateState({ [field]: room.state[field] });
        room.flushBroadcast();
        for (const [who, news] of Object.entries(newsOf(people))) {
          for (const { type, payload } of news) {
            assert.equal(type, 'state_delta');
            told[who].push(...Object.keys(payload));
          }
        }
      }
      for (const fields of Object.values(told)) fields.sort();
      assert.deepEqual(told, expected, 'in updates');
    });
  }

  it('these fields of a track and no others', () => {
    const viewers = [OWNER, MEMBER, GUEST];
    const voters = Object.fromEntries([...viewers, LEAVER].map((user) => [user.id, 'up']));
    const everything = {
      voters, language: 'en', startedAt: 1, playedAt: 1, isOwnerPriority: true, retried: true, suggestedByGuestTag: 'AB12', wasGuestTag: 'CD34',
      category_id: '10', fetched_at: 1, played_at: 1,
    };
    const track = (n, by) => {
      const { suggestedAt, ...rest } = suggestion(n, by);
      assert.ok(suggestedAt, 'only while it waits');
      return { ...rest, ...everything };
    };
    const queue = [LEAVER, ...viewers].map((by, n) => track(n, by));
    const lists = {
      queue, currentTrack: queue[0], history: [track(5)],
      pendingSuggestions: [{ ...track(6), suggestedAt: 1 }], bannedVideos: [{ videoId: videoId(7), title: 'Song', artist: 'Artist', thumbnail: '', bannedAt: 1 }],
    };
    const room = newRoom(lists);
    const people = joinAll(room);
    newsOf(people);
    // Once as somebody who blocks nobody, once as somebody who blocks LEAVER.
    const seen = { owner: [], member: [], guest: [], visitor: [] };
    for (const blocked of [[], [LEAVER.id]]) {
      for (const who of ['owner', 'member', 'guest']) moderation.setSocketBlocks(people[who], blocked);
      for (const send of [() => room.broadcastState(), () => room.updateState(lists)]) {
        send();
        room.flushBroadcast();
        for (const [who, [{ payload }]] of Object.entries(newsOf(people))) {
          seen[who].push(...trackFields(payload));
          const ids = [...viewers, LEAVER].map((user) => user.id).filter((id) => JSON.stringify(payload).includes(id));
          assert.deepEqual(ids, 'ownerId' in payload ? [OWNER.id] : [], `${who}: no id but the owner's own`);
        }
      }
    }
    const sorted = (fields) => [...new Set(fields)].sort();
    for (const who of Object.keys(seen)) assert.deepEqual(sorted(seen[who]), sorted(TRACK_FIELDS[who]), who);
  });

  describe('of the suggestions that wait for approval', () => {
    it('all of them to the owner on joining, nothing to the others', () => {
      const { owner, ...others } = newsOf(joinAll(newRoom({ pendingSuggestions: [suggestion(1), suggestion(2)] })));
      assert.deepEqual(owner[0].payload.pendingSuggestions.map((t) => [t.id, t.suggestedByUsername]), [['s-1', LEAVER.name], ['s-2', LEAVER.name]]);
      for (const [who, [{ type, payload }]] of Object.entries(others)) {
        assert.equal(type, 'state');
        assert.equal('pendingSuggestions' in payload, false, who);
        assert.equal(JSON.stringify(payload).includes(LEAVER.name), false, who);
      }
    });

    it('a new one to the owner, and to whoever made it that it was submitted', async (t) => {
      t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
      const room = newRoom({ suggestionMode: 'manual' });
      const people = joinAll(room);
      newsOf(people);
      const suggest = async (who, n) => {
        db.upsertVideo({ id: videoId(n), title: `Song ${n}`, artist: 'Artist', thumbnail: '', duration: 200, category_id: '10', language: null });
        await room.handleMessage(people[who], { type: 'SUGGEST_SONG', payload: { query: `https://youtu.be/${videoId(n)}` }, msgId: 'm' });
        const { [who]: suggester, ...others } = newsOf(people);
        assert.deepEqual(suggester, [{ type: 'info', message: 'Submitted' }, { type: 'ACK', msgId: 'm' }]);
        return others;
      };
      const list = (...ids) => [{ type: 'state_delta', ids }];
      const told = (news) => news.map(({ type, payload }) => ({ type, ids: payload.pendingSuggestions.map((s) => s.videoId) }));

      const { owner, ...others } = await suggest('member', 1);
      assert.deepEqual(told(owner), list(videoId(1)), 'at once');
      assert.deepEqual(Object.values(others), [[], []], 'the others are not even told that something changed');

      // Right after it: the second one waits for the end of the window.
      assert.deepEqual(Object.values(await suggest('guest', 2)), [[], [], []]);
      t.mock.timers.tick(QUIET_MS);
      const later = newsOf(people);
      assert.deepEqual(told(later.owner), list(videoId(1), videoId(2)));
      assert.deepEqual([later.member, later.guest, later.visitor], [[], [], []]);
    });

    it('of a decision, to the others only what it changes for them', async (t) => {
      t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
      const room = newRoom({ pendingSuggestions: [suggestion(1), suggestion(2), suggestion(3)] });
      const people = joinAll(room);
      newsOf(people);
      for (const [type, payload, ownersAlone, everybodys] of [
        ['APPROVE_SUGGESTION', { trackId: 's-1' }, ['pendingSuggestions'], ['currentTrack', 'isPlaying', 'progress', 'queue']],
        ['BAN_SUGGESTION', { trackId: 's-2' }, ['bannedVideos', 'pendingSuggestions'], []],
        ['REJECT_SUGGESTION', { trackId: 's-3' }, ['pendingSuggestions'], []],
        ['UNBAN_SONG', { videoId: videoId(2) }, ['bannedVideos'], []],
      ]) {
        await room.handleMessage(people.owner, { type, payload });
        const { owner, ...others } = newsOf(people);
        assert.deepEqual(owner.map((m) => Object.keys(m.payload).sort()), [[...everybodys, ...ownersAlone].sort()], type);
        for (const [who, news] of Object.entries(others)) {
          assert.deepEqual(news.map((m) => Object.keys(m.payload).sort()), everybodys.length ? [everybodys] : [], `${type}, ${who}`);
        }
        t.mock.timers.tick(QUIET_MS);
      }
    });

    it('nothing of them to the others when it goes out together with something else', (t) => {
      t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
      const room = newRoom();
      const people = joinAll(room);
      room.updateState({ votesEnabled: false });
      newsOf(people);
      // Both wait for the end of the window.
      room.updateState({ pendingSuggestions: [suggestion(1)] });
      room.updateState({ musicOnly: true });
      t.mock.timers.tick(QUIET_MS);
      const { owner, ...others } = newsOf(people);
      assert.deepEqual(owner.map((m) => Object.keys(m.payload)), [['pendingSuggestions', 'musicOnly']]);
      for (const news of Object.values(others)) assert.deepEqual(news, [{ type: 'state_delta', payload: { musicOnly: true } }]);
    });

    it('the latest to an owner whose device lags, and nothing to a guest whose does', (t) => {
      t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
      const room = newRoom();
      const people = joinAll(room);
      newsOf(people);
      for (const ws of Object.values(people)) ws.bufferedAmount = LAGGING;
      for (const n of [1, 2]) {
        room.updateState({ pendingSuggestions: [...room.state.pendingSuggestions, suggestion(n)] });
        t.mock.timers.tick(QUIET_MS);
      }
      assert.deepEqual(Object.values(newsOf(people)), [[], [], [], []]);

      for (const ws of Object.values(people)) ws.bufferedAmount = 0;
      room.catchUp();
      const { owner, ...others } = newsOf(people);
      assert.deepEqual(owner.map((m) => m.payload.pendingSuggestions.map((s) => s.id)), [['s-1', 's-2']]);
      assert.deepEqual(Object.values(others), [[], [], []]);
      room.broadcastProgress(7);
      for (const [message] of Object.values(newsOf(people))) assert.deepEqual(message, { type: 'progress', payload: 7 });
    });

    it('nothing of them, and nothing of who made them, to anybody else who asks by an id or in the lobby', () => {
      const room = newRoom({ suggestionMode: 'manual', queue: [suggestion(1, OWNER)], pendingSuggestions: [suggestion(2)], bannedVideos: [{ videoId: videoId(3), bannedAt: 1 }] });
      moderation.init({ rooms: new Map([[room.id, room]]), clients: new Set() });
      const people = joinAll(room);
      for (const [who, ws] of Object.entries(people)) {
        ws.roomId = room.id;
        const asks = {
          reported: (trackId) => moderation.fileReport(ws, { kind: 'track', trackId, reason: 'spam' }),
          'reported the person of': (trackId) => moderation.fileReport(ws, { kind: 'person', trackId, reason: 'spam' }),
          blocked: (trackId) => moderation.block(ws, trackId),
        };
        for (const [what, ask] of Object.entries(asks)) {
          if (who === 'owner') assert.equal(ask('s-2').ok, true, what);
          else assert.deepEqual(ask('s-2'), ask('no-such-id'), `${who} ${what} it: the answer for one that is not there`);
        }
      }
      db.removeBlock(OWNER.id, LEAVER.id);
      const lobby = JSON.stringify(room.getSummary());
      for (const secret of ['pending', 'banned', LEAVER.name, 'Song 2', videoId(2), videoId(3)]) assert.equal(lobby.includes(secret), false, secret);
    });

    it('nothing to anybody in a room without an owner', () => {
      for (const owner_id of [undefined, null, '']) {
        const room = newRoom({ pendingSuggestions: [suggestion(1)] }, { owner_id });
        for (const [{ payload }] of Object.values(newsOf(joinAll(room)))) {
          assert.deepEqual(['pendingSuggestions', 'bannedVideos'].filter((list) => list in payload), []);
        }
      }
    });
  });

  // The same with index.js, which knows who is signed in on which socket.
  it('goes by who is signed in at the time', { timeout: 90_000 }, async () => {
    const roomId = 'audience-over-the-wire';
    db.createRoom({ id: roomId, name: roomId, description: 'test', owner_id: OWNER.id, color: 'from-gray-700 to-black', is_public: 1, password: null });
    db.saveRoomState(roomId, { suggestionMode: 'manual', pendingSuggestions: [suggestion(1)], bannedVideos: [{ videoId: videoId(3), bannedAt: Date.now() }] });
    const session = (user, token) => {
      db.createSession(token, user.id, Math.floor(Date.now() / 1000) + 3600);
      return token;
    };
    const tokens = { host: session(OWNER, 'audience-host'), borrowed: session(OWNER, 'audience-borrowed'), leaver: session(LEAVER, 'audience-leaver') };

    const server = await startServer({ cwd: dir, env: { YOUTUBE_API_KEY: 'test-key' } });
    const sockets = [];
    try {
      const open = async () => {
        const ws = await connect(server.port, { ip: `198.51.100.${sockets.length + 1}` });
        sockets.push(ws);
        ws.heard = [];
        ws.on('message', (data) => ws.heard.push(JSON.parse(data)));
        return ws;
      };
      const signIn = (ws, token) => request(ws, { type: 'RESUME_SESSION', payload: { token } }, (m) => m.type === 'LOGIN_SUCCESS');
      const states = (ws) => ws.heard.filter((m) => m.type === 'state' || m.type === 'state_delta');
      const waitingIn = ({ payload }) => payload.pendingSuggestions?.map((t) => [t.videoId, t.suggestedByUsername]);
      const first = [videoId(1), LEAVER.name];

      const [host, laptop, guest, leaver] = [await open(), await open(), await open(), await open()];
      await signIn(host, tokens.host);
      assert.deepEqual(waitingIn(await joinRoom(host, roomId)), [first]);

      // Signed in as the owner for a while, on a socket that is in the room.
      assert.equal(waitingIn(await joinRoom(laptop, roomId)), undefined);
      await signIn(laptop, tokens.borrowed);
      await waitFor(() => states(laptop).length === 2, { what: 'the state after the sign-in' });
      assert.deepEqual(waitingIn(states(laptop)[1]), [first]);
      assert.deepEqual(states(laptop)[1].payload.bannedVideos.map((b) => b.videoId), [videoId(3)]);
      laptop.send(JSON.stringify({ type: 'LOGOUT', payload: { token: tokens.borrowed } }));
      await waitFor(() => states(laptop).length === 3, { what: 'the state after the sign-out' });
      const signedOut = laptop.heard.indexOf(states(laptop)[2]);

      await request(guest, { type: 'GUEST_SESSION', payload: {} }, (m) => m.type === 'GUEST_SESSION_OK');
      await joinRoom(guest, roomId);
      await signIn(leaver, tokens.leaver);
      await joinRoom(leaver, roomId);
      const suggested = guest.heard.length;
      await request(guest, { type: 'SUGGEST_SONG', payload: { query: `https://youtu.be/${videoId(2)}` }, msgId: 'mine' }, (m) => m.type === 'ACK');
      await waitFor(() => waitingIn(states(host).at(-1))?.length === 2, { what: 'the suggestion' });
      assert.deepEqual(guest.heard.slice(suggested).map((m) => m.message ?? m.type), ['Submitted', 'ACK']);

      // An account goes: everybody is sent the whole state again.
      const known = [host, laptop, guest, leaver].map((ws) => [ws, states(ws).length]);
      await request(leaver, { type: 'DELETE_ACCOUNT' }, (m) => m.type === 'DELETE_ACCOUNT_SUCCESS');
      await waitFor(() => known.every(([ws, n]) => states(ws).length > n), { what: 'the state after the deletion' });
      assert.deepEqual(waitingIn(states(host).at(-1)).map(([id]) => id), [videoId(1), videoId(2)]);
      assert.equal(waitingIn(states(host).at(-1))[0][1], '[deleted]');

      // Whoever was not the owner at the time was never sent the lists.
      for (const [who, messages] of Object.entries({ laptop: laptop.heard.slice(signedOut), guest: guest.heard, leaver: leaver.heard })) {
        assert.equal(messages.filter((m) => m.type === 'state').at(-1).payload.isOwner, false, who);
        assert.doesNotMatch(JSON.stringify(messages), /pendingSuggestions|bannedVideos/, who);
      }
    } finally {
      for (const ws of sockets) ws.terminate();
      await server.stop();
    }
  });
});
