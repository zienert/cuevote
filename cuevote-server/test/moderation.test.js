// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// The rules in moderation.js, against a real database and real rooms.

require('./helpers/no-network');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { HOLD_BACK_BYTES } = require('../unread');

let db;
let Room;
let moderation;
let guest;
const rooms = new Map();
const clients = new Set();
let cwd;
let dir;

// caps: what the client said it can do (index.js parses the URL's `caps`).
function socket(user, { roomId = null, caps } = {}) {
  const ws = {
    id: `ws-${Math.random().toString(36).slice(2)}`,
    readyState: 1,
    user,
    roomId,
    caps: moderation.parseCaps(caps),
    _messages: [],
    send(data) { this._messages.push(JSON.parse(data)); },
    close() { this.readyState = 3; },
  };
  clients.add(ws);
  return ws;
}

const account = (id) => ({ id, name: `Person ${id}` });
// The raw connection, for moving times back.
let raw = null;
const rawDb = () => (raw ??= new (require('better-sqlite3'))(path.join(dir, 'cuevote.db')));
// A signed-in account with a users row, created `days` ago.
function accountAged(id, days) {
  db.upsertUser({ id, email: `${id}@example.test`, name: `Person ${id}`, picture: '' });
  rawDb().prepare('UPDATE users SET created_at = unixepoch() - ? WHERE id = ?').run(days * 86400, id);
  return account(id);
}
const oldAccount = (id) => accountAged(id, 8);
const newAccount = (id) => accountAged(id, 1);
const track = (id, suggestedBy, extra = {}) => ({
  id, videoId: `vid-${id}`, title: `Song ${id}`, artist: 'Artist', score: 0, voters: {},
  suggestedBy, suggestedByUsername: suggestedBy ? `Person ${suggestedBy}` : null, ...extra,
});
// One that waits for approval.
const waiting = (id, suggestedBy) => track(id, suggestedBy, { suggestedAt: Date.now() });

function openRoom(id, ownerId, queue = []) {
  db.createRoom({ id, name: `Room ${id}`, description: '', owner_id: ownerId, color: 'x', is_public: 1, password: null });
  const room = new Room(id, `Room ${id}`, null, db.getRoom(id));
  room.state.queue = queue;
  room.state.currentTrack = queue[0] || null;
  rooms.set(id, room);
  return room;
}

// A YouTube channel with an API key, whose lookups answer through `during`
// first: what happens while a suggestion waits for YouTube.
function openYouTubeRoom(id, ownerId) {
  db.createRoom({ id, name: `Room ${id}`, description: '', owner_id: ownerId, color: 'x', is_public: 1, password: null });
  const room = new Room(id, `Room ${id}`, 'test-key', db.getRoom(id));
  rooms.set(id, room);
  return room;
}

async function whileYouTubeAnswers(during, run) {
  const realFetch = global.fetch;
  global.fetch = async () => {
    await during();
    return {
      status: 200,
      json: async () => ({
        items: [{
          status: { embeddable: true },
          contentDetails: { duration: 'PT3M' },
          snippet: { title: 'A song', channelTitle: 'Artist', thumbnails: { default: { url: 'https://i.ytimg.com/vi/x/default.jpg' } }, categoryId: '10', liveBroadcastContent: 'none' },
        }],
      }),
    };
  };
  try {
    return await run();
  } finally {
    global.fetch = realFetch;
  }
}

const inQueue = (room, videoId) => [...room.state.queue, ...room.state.pendingSuggestions].some((t) => t.videoId === videoId);

function reportRow(id) {
  return db.getReport(id);
}

function lastReport() {
  return db.listReports({ status: 'all', limit: 1 })[0];
}

describe('moderation', () => {
  before(() => {
    process.env.NODE_ENV = 'test';
    cwd = process.cwd();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cuevote-moderation-'));
    process.chdir(dir);
    db = require('../db');
    Room = require('../Room');
    moderation = require('../moderation');
    guest = require('../guest');
    for (const id of ['owner', 'alice', 'bob', 'carol', 'dave', 'erin', 'frank', 'grace', 'quinn', 'rosa', 'sven', 'tess', 'ulla', 'yuri', 'zed']) {
      db.upsertUser({ id, email: `${id}@example.test`, name: `Person ${id}`, picture: '' });
    }
    moderation.init({ rooms, clients });
  });

  after(() => {
    for (const room of rooms.values()) room.destroy();
    try { require('../db-async').shutdown(); } catch { /* never started */ }
    process.chdir(cwd);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  describe('reports', () => {
    it('files a report about a channel and counts a repeat once', () => {
      openRoom('lobby-one', 'owner');
      const ws = socket(account('alice'));
      assert.deepEqual(moderation.fileReport(ws, { kind: 'room', roomId: 'lobby-one', reason: 'spam' }), { ok: true, duplicate: false, reviewed: false });
      assert.deepEqual(moderation.fileReport(ws, { kind: 'room', roomId: 'lobby-one', reason: 'hateful' }), { ok: true, duplicate: true, reviewed: false });
      assert.deepEqual(db.openReportCount('room:lobby-one'), { reports: 1, reporters: 1 });
      const row = lastReport();
      assert.equal(row.room_name, 'Room lobby-one');
      assert.equal(row.target_user, 'owner');
      assert.equal(row.reason, 'spam');
    });

    it('keeps the reporter only as a hash', () => {
      const conn = require('better-sqlite3')(path.join(dir, 'cuevote.db'));
      const rows = JSON.stringify(conn.prepare('SELECT * FROM reports').all());
      conn.close();
      assert.ok(!rows.includes('alice'));
    });

    it('refuses a report about your own channel, and about one that is gone', () => {
      const ws = socket(account('owner'));
      assert.equal(moderation.fileReport(ws, { kind: 'room', roomId: 'lobby-one', reason: 'spam' }).code, 'CANNOT_TARGET_SELF');
      assert.equal(moderation.fileReport(ws, { kind: 'room', roomId: 'no-such-room', reason: 'spam' }).code, 'TARGET_GONE');
    });

    it('needs an identity', () => {
      const ws = socket(null);
      assert.equal(moderation.fileReport(ws, { kind: 'room', roomId: 'lobby-one', reason: 'spam' }).code, 'NO_IDENTITY');
    });

    it('reports an entry together with who suggested it', () => {
      openRoom('entries', 'owner', [track('t0', 'owner'), track('t1', 'bob'), track('t2', 'System', { suggestedByUsername: 'Channel Mix' })]);
      const ws = socket(account('alice'), { roomId: 'entries' });
      assert.equal(moderation.fileReport(ws, { kind: 'track', trackId: 't1', reason: 'sexual', note: 'see title' }).ok, true);
      const row = lastReport();
      assert.equal(row.kind, 'track');
      assert.equal(row.target_key, 'track:entries:vid-t1');
      assert.equal(row.video_title, 'Song t1');
      assert.equal(row.target_user, 'bob');
      assert.equal(row.target_name, 'Person bob');
      assert.equal(row.note, 'see title');
    });

    it('reports the person behind an entry, once across channels', () => {
      openRoom('entries-2', 'owner', [track('u0', 'owner'), track('u1', 'bob')]);
      const here = socket(account('carol'), { roomId: 'entries' });
      const there = socket(account('carol'), { roomId: 'entries-2' });
      assert.equal(moderation.fileReport(here, { kind: 'person', trackId: 't1', reason: 'harassment' }).duplicate, false);
      assert.equal(moderation.fileReport(there, { kind: 'person', trackId: 'u1', reason: 'harassment' }).duplicate, true);
      assert.equal(lastReport().target_key, 'person:bob');
    });

    it('does not let anyone report themselves', () => {
      const ws = socket(account('bob'), { roomId: 'entries' });
      assert.equal(moderation.fileReport(ws, { kind: 'person', trackId: 't1', reason: 'spam' }).code, 'CANNOT_TARGET_SELF');
      assert.equal(moderation.fileReport(ws, { kind: 'track', trackId: 't1', reason: 'spam' }).code, 'CANNOT_TARGET_SELF');
    });

    it('has a song but nobody to report behind the Auto-DJ', () => {
      const ws = socket(account('dave'), { roomId: 'entries' });
      assert.equal(moderation.fileReport(ws, { kind: 'person', trackId: 't2', reason: 'spam' }).code, 'TARGET_GONE');
      assert.equal(moderation.fileReport(ws, { kind: 'track', trackId: 't2', reason: 'spam' }).ok, true);
      assert.equal(lastReport().target_user, null);
    });

    it('refuses an entry that is not in the reporter\'s channel', () => {
      const ws = socket(account('dave'), { roomId: 'entries-2' });
      assert.equal(moderation.fileReport(ws, { kind: 'track', trackId: 't1', reason: 'spam' }).code, 'TARGET_GONE');
    });

    it('cuts the note to 300 characters and drops control characters', () => {
      const ws = socket(account('erin'), { roomId: 'entries' });
      const bell = String.fromCharCode(7);
      moderation.fileReport(ws, { kind: 'track', trackId: 't0', reason: 'other', note: `  line one${bell}\nline two ${'x'.repeat(400)}` });
      const { note } = lastReport();
      assert.ok(note.startsWith('line one\nline two '));
      assert.equal([...note].length, 300);
    });

    it('takes a report about a song that a slow line still shows as playing', () => {
      const room = openRoom('rep-slow', 'owner', [track('sl0', 'bob'), track('sl1', 'alice')]);
      const ws = socket(oldAccount('lena'), { roomId: 'rep-slow' });
      room.addClient(ws);
      ws._messages.length = 0;
      ws.bufferedAmount = HOLD_BACK_BYTES + 1;
      room.handleNextTrack();
      room.flushBroadcast();
      assert.deepEqual(ws._messages, [], 'it does not know yet that the song is over');
      assert.equal(moderation.fileReport(ws, { kind: 'track', trackId: 'sl0', reason: 'spam' }).ok, true);
      assert.equal(lastReport().target_key, 'track:rep-slow:vid-sl0');
      assert.equal(moderation.fileReport(ws, { kind: 'person', trackId: 'sl0', reason: 'harassment' }).ok, true);
      assert.equal(lastReport().target_key, 'person:bob');
    });

    it('limits reports per reporter', () => {
      const queue = [track('r0', 'owner')];
      for (let i = 1; i <= 7; i++) queue.push(track(`r${i}`, 'owner'));
      openRoom('budget', 'grace', queue);
      const ws = socket(account('frank'), { roomId: 'budget' });
      for (let i = 1; i <= 5; i++) {
        assert.equal(moderation.fileReport(ws, { kind: 'track', trackId: `r${i}`, reason: 'spam' }).ok, true, `report ${i}`);
      }
      assert.equal(moderation.fileReport(ws, { kind: 'track', trackId: 'r6', reason: 'spam' }).code, 'REPORT_LIMIT');
    });

    it('stores every report it confirms, however many people report one target for one reason', () => {
      openRoom('crowd', 'grace', [track('c0', 'owner'), track('c1', 'owner')]);
      const stored = () => db.openReportCount('track:crowd:vid-c1').reports;
      const report = (user) => moderation.fileReport(socket(user, { roomId: 'crowd' }), { kind: 'track', trackId: 'c1', reason: 'spam' });
      const confirmed = { ok: true, duplicate: false, reviewed: false };
      for (let i = 1; i <= 120; i++) {
        assert.deepEqual(report(guest.userFromId(`crowd-${i}`)), confirmed);
        assert.equal(stored(), i);
      }
      assert.deepEqual([report(newAccount('crowd-new')), report(oldAccount('crowd-old'))], [confirmed, confirmed]);
      assert.equal(stored(), 122);
      assert.equal(report(guest.userFromId('crowd-1')).duplicate, true, 'a repeat is still a repeat');
      assert.equal(stored(), 122);
    });

    it('lets "breaks the law" take the place of what the same person reported before', () => {
      openRoom('law', 'grace', [track('w0', 'owner'), track('w1', 'bob')]);
      const ws = socket(oldAccount('law-1'), { roomId: 'law' });
      const report = (reason, note) => moderation.fileReport(ws, { kind: 'track', trackId: 'w1', reason, note });
      const confirmed = { ok: true, duplicate: false, reviewed: false };
      const repeat = { ok: true, duplicate: true, reviewed: false };
      const stored = () => {
        const [row, ...more] = db.listReports({ limit: 200 }).filter((r) => r.target_key === 'track:law:vid-w1');
        assert.equal(more.length, 0);
        return [row.reason, row.note];
      };
      assert.deepEqual(report('spam', 'an advert'), confirmed);
      assert.deepEqual([report('hateful', 'worse'), stored()], [repeat, ['spam', 'an advert']], 'another reason is a repeat, as before');
      assert.deepEqual([report('illegal', 'my own song'), stored()], [confirmed, ['illegal', 'my own song']]);
      assert.deepEqual([report('illegal', 'again'), stored()], [repeat, ['illegal', 'my own song']]);
      assert.deepEqual([report('sexual'), stored()], [repeat, ['illegal', 'my own song']], 'and nothing takes its place');
    });

    // Rows as a script could leave them: each from another guest about another
    // entry, so no per-person or per-target cap stops them.
    const flood = (count, { established = 0, reporter = null } = {}) => {
      const insert = rawDb().prepare(`
        INSERT INTO reports (kind, reason, target_key, reporter, reporter_is_guest, reporter_established, resolution)
        VALUES ('track', 'spam', ?, ?, ?, ?, 'flood-test')
      `);
      rawDb().transaction(() => {
        for (let i = 0; i < count; i++) insert.run(`track:flood:${established}-${i}`, reporter || `flood-hash-${i}`, established ? 0 : 1, established);
      })();
    };
    const endFlood = () => rawDb().prepare("DELETE FROM reports WHERE resolution = 'flood-test'").run();

    it('refuses more reports of guests and new accounts when too many are open, and still hears older accounts', () => {
      openRoom('flooded', 'grace', [track('f0', 'owner'), track('f1', 'owner'), track('f2', 'owner')]);
      const report = (user, trackId = 'f1') => moderation.fileReport(socket(user, { roomId: 'flooded' }), { kind: 'track', trackId, reason: 'violent' });
      const open = db.countReports('open').unverified;
      flood(moderation.REPORT_CAPS.unverified - open - 1);
      try {
        assert.deepEqual(report(guest.userFromId('flood-last')), { ok: true, duplicate: false, reviewed: false });
        const late = guest.userFromId('flood-late');
        for (let i = 0; i < 7; i++) assert.equal(report(late).code, 'REPORTS_FULL', 'a refusal costs nothing from the budget');
        assert.match(report(late).message, /abuse@cuevote\.com/);
        assert.equal(report(newAccount('flood-new')).code, 'REPORTS_FULL');
        assert.deepEqual(report(oldAccount('flood-old')), { ok: true, duplicate: false, reviewed: false });
        // Somebody the store has already heard is not told that it is full.
        assert.equal(report(guest.userFromId('flood-last')).duplicate, true);
        // One decision makes room again.
        rawDb().prepare("DELETE FROM reports WHERE id IN (SELECT id FROM reports WHERE resolution = 'flood-test' LIMIT 1)").run();
        assert.equal(report(late).ok, true);
      } finally {
        endFlood();
      }
    });

    it('keeps at most 100 open reports of one person', () => {
      openRoom('eager', 'grace', [track('e0', 'owner'), track('e1', 'owner'), track('e2', 'owner')]);
      const eager = oldAccount('eager-reporter');
      const report = (trackId) => moderation.fileReport(socket(eager, { roomId: 'eager' }), { kind: 'track', trackId, reason: 'spam' });
      flood(moderation.REPORT_CAPS.perReporter - 1, { established: 1, reporter: db.reporterKey(eager.id) });
      try {
        assert.equal(report('e1').ok, true);
        assert.equal(report('e2').code, 'REPORTS_OPEN', 'waiting a few minutes does not help, so it says why');
      } finally {
        endFlood();
      }
      assert.equal(report('e2').ok, true);
    });
  });

  describe('bans', () => {
    it('stops a banned person from voting and suggesting', async () => {
      const room = openRoom('ban-vote', 'owner', [track('b0', 'owner'), track('b1', 'owner')]);
      const ws = socket(account('dave'), { roomId: 'ban-vote' });
      room.addClient(ws);
      moderation.banUser('dave', { reason: 'spam' });
      assert.equal(room.canParticipate(ws).code, 'BANNED');
      room.handleVote(ws, { trackId: 'b1', voteType: 'up' });
      assert.equal(ws._messages.at(-1).code, 'BANNED');
      assert.equal(room.state.queue[1].score, 0);
      await room.handleSuggestSong(ws, { query: 'anything' });
      assert.equal(ws._messages.at(-1).code, 'BANNED');
      moderation.unbanUser('dave');
      assert.equal(room.canParticipate(ws).ok, true);
    });

    it('queues a suggestion once YouTube has answered', async () => {
      const room = openYouTubeRoom('wait-ok', 'owner');
      const ws = socket(account('quinn'), { roomId: 'wait-ok' });
      room.addClient(ws);
      await whileYouTubeAnswers(async () => {}, () => room.handleSuggestSong(ws, { query: 'https://youtu.be/waitok00001' }));
      assert.ok(inQueue(room, 'waitok00001'));
    });

    it('drops a suggestion that was still waiting for YouTube when the ban came', async () => {
      const room = openYouTubeRoom('wait-ban', 'owner');
      const ws = socket(account('rosa'), { roomId: 'wait-ban' });
      room.addClient(ws);
      await whileYouTubeAnswers(
        async () => { moderation.banUser('rosa', { reason: 'spam' }); },
        () => room.handleSuggestSong(ws, { query: 'https://youtu.be/waitban0001' }),
      );
      assert.equal(inQueue(room, 'waitban0001'), false);
      assert.equal(ws._messages.at(-1).code, 'BANNED');
      moderation.unbanUser('rosa');
    });

    it('drops a suggestion that was still waiting for YouTube when the host removed the person', async () => {
      const room = openYouTubeRoom('wait-removed', 'owner');
      const ws = socket(account('sven'), { roomId: 'wait-removed' });
      room.addClient(ws);
      await whileYouTubeAnswers(
        async () => {
          db.addRoomRemoval('wait-removed', 'sven', 'Person sven');
          room.purgeParticipant('sven');
          room.ejectUser('sven');
        },
        () => room.handleSuggestSong(ws, { query: 'https://youtu.be/waitrem0001' }),
      );
      assert.equal(inQueue(room, 'waitrem0001'), false);
      assert.deepEqual(ws._messages.at(-1), { type: 'error', code: 'REMOVED_FROM_ROOM', message: 'The host removed you from this channel.' }, 'and hears nothing after that');
    });

    it('drops a suggestion when the socket signed in as someone else meanwhile', async () => {
      const room = openYouTubeRoom('wait-switch', 'owner');
      const ws = socket(account('tess'), { roomId: 'wait-switch' });
      room.addClient(ws);
      await whileYouTubeAnswers(
        async () => { ws.user = account('ulla'); },
        () => room.handleSuggestSong(ws, { query: 'https://youtu.be/waitswi0001' }),
      );
      assert.equal(inQueue(room, 'waitswi0001'), false);
      assert.equal(ws._messages.at(-1).code, 'IDENTITY_CHANGED');
    });

    it('takes their upcoming entries, pending suggestions and votes out, and lets the current one play', () => {
      const room = openRoom('ban-purge', 'owner', [
        track('p0', 'erin'),
        track('p1', 'erin'),
        track('p2', 'alice', { voters: { erin: 'up', alice: 'up' }, score: 2 }),
        track('p3', 'alice', { voters: { erin: 'down' }, score: -1 }),
      ]);
      room.state.pendingSuggestions = [track('q1', 'erin'), track('q2', 'alice')];
      const result = moderation.banUser('erin');
      assert.equal(result.removedEntries, 2);
      assert.deepEqual(room.state.queue.map((t) => t.id), ['p0', 'p2', 'p3']);
      const p2 = room.state.queue.find((t) => t.id === 'p2');
      assert.deepEqual(p2.voters, { alice: 'up' });
      assert.equal(p2.score, 1);
      assert.equal(room.state.queue.find((t) => t.id === 'p3').score, 0);
      assert.deepEqual(room.state.pendingSuggestions.map((t) => t.id), ['q2']);
      moderation.unbanUser('erin');
    });

    it('clears a sleeping channel\'s saved queue too, and counts what went', () => {
      db.createRoom({ id: 'ban-asleep', name: 'Asleep', description: '', owner_id: 'owner', color: 'x', is_public: 1, password: null });
      const head = track('s0', 'yuri');
      db.saveRoomState('ban-asleep', {
        queue: [head, track('s1', 'yuri'), track('s2', 'alice', { voters: { yuri: 'up', alice: 'up' }, score: 2 }), track('s3', 'yuri')],
        currentTrack: head, progress: 12, isPlaying: true, pendingSuggestions: [waiting('s4', 'yuri'), waiting('s5', 'alice')],
      });
      const live = openRoom('ban-awake', 'owner', [track('w0', 'owner'), track('w1', 'yuri')]);

      assert.equal(moderation.banUser('yuri').removedEntries, 4, 'one loaded, three saved');
      const saved = db.loadRoomState('ban-asleep');
      assert.deepEqual(saved.queue.map((t) => t.id), ['s0', 's2'], 'what plays now stays');
      assert.deepEqual(saved.queue[1].voters, { alice: 'up' });
      assert.equal(saved.queue[1].score, 1);
      assert.deepEqual(saved.pendingSuggestions.map((t) => t.id), ['s5']);
      assert.equal(saved.currentTrack.id, 's0');
      assert.deepEqual(live.state.queue.map((t) => t.id), ['w0']);
      moderation.unbanUser('yuri');
    });

    it('leaves a banned person\'s saved entries out when a channel wakes', () => {
      moderation.banUser('zed');
      // Saved after the ban, as a late write of the room's last state could.
      db.createRoom({ id: 'ban-wake', name: 'Wake', description: '', owner_id: 'owner', color: 'x', is_public: 1, password: null });
      const head = track('z0', 'owner');
      db.saveRoomState('ban-wake', {
        queue: [head, track('z1', 'zed'), track('z2', 'owner', { voters: { zed: 'down' }, score: -1 })],
        currentTrack: head, progress: 0, isPlaying: false, pendingSuggestions: [waiting('z3', 'zed'), waiting('z4', 'alice')],
      });
      const room = new Room('ban-wake', 'Wake', null, db.getRoom('ban-wake'));
      try {
        assert.deepEqual(room.state.queue.map((t) => t.id), ['z0', 'z2']);
        assert.equal(room.state.queue[1].score, 0);
        assert.deepEqual(room.state.pendingSuggestions.map((t) => t.id), ['z4']);
      } finally {
        room.destroy();
        moderation.unbanUser('zed');
      }
    });

    it('takes a banned owner\'s channels out of the lobby until the ban is lifted', () => {
      openRoom('ban-owner-room', 'grace');
      moderation.banUser('grace');
      assert.equal(moderation.isHiddenFromLobby('ban-owner-room'), true);
      assert.deepEqual(moderation.unbanUser('grace'), { ok: true, lifted: true });
      assert.equal(moderation.isHiddenFromLobby('ban-owner-room'), false);
      assert.deepEqual(moderation.unbanUser('grace'), { ok: true, lifted: false });
    });

    it('keeps a ban on a deleted account as a marker only, and shows it as a ban', () => {
      const { id } = oldAccount('deserter');
      openRoom('deserted', 'grace', [track('d0', 'owner'), track('d1', id)]);
      moderation.fileReport(socket(account('dora'), { roomId: 'deserted' }), { kind: 'person', trackId: 'd1', reason: 'hateful' });
      db.deleteUser(id);
      assert.equal(moderation.hasBan(id), false);
      const banned = moderation.banUser(id, { reason: 'hate' });
      assert.equal(banned.ok, true);
      assert.ok(banned.keptUntil > Date.now() / 1000 + 700 * 86400);
      assert.equal(db.getBan(id), undefined, 'the id is not stored again');
      assert.equal(moderation.isBanned(id), false, 'no account is banned');
      assert.equal(moderation.hasBan(id), true, 'the next one will be');
      assert.deepEqual(moderation.unbanUser(id), { ok: true, lifted: true });
      assert.equal(moderation.hasBan(id), false);
      assert.equal(moderation.banUser('bob').keptUntil, undefined, 'an account that exists gets an ordinary ban');
      moderation.unbanUser('bob');
    });

    it('bans a guest id too', () => {
      const id = guest.userFromId('ban-guest').id;
      moderation.banUser(id);
      assert.equal(moderation.isBanned(id), true);
      moderation.unbanUser(id);
    });

    it('refuses an id of no account that no open report is about', () => {
      const { id } = oldAccount('vanished');
      openRoom('vanishing', 'grace', [track('w0', 'owner'), track('w1', id)]);
      moderation.fileReport(socket(account('dora'), { roomId: 'vanishing' }), { kind: 'person', trackId: 'w1', reason: 'hateful' });
      db.deleteUser(id);
      const { id: reportId } = db.listReports({ limit: 200 }).find((r) => r.target_user === id);
      moderation.resolveReport(reportId, { status: 'resolved' }); // decided, and gone with it
      for (const nobody of [id, 'mistyped-id']) {
        assert.equal(moderation.banUser(nobody, { reason: 'late' }).code, 'UNKNOWN_PERSON', nobody);
        assert.equal(moderation.hasBan(nobody), false);
        assert.equal(db.getBan(nobody), undefined);
      }
    });
  });

  describe('blocks', () => {
    const lastState = (ws) => ws._messages.filter((m) => m.type === 'state').at(-1).payload;

    function blockRoom(id) {
      const room = openRoom(id, 'owner', [track(`${id}-c`, 'bob'), track(`${id}-u1`, 'bob'), track(`${id}-u2`, 'alice')]);
      room.state.pendingSuggestions = [track(`${id}-p`, 'bob')];
      room.state.history = [track(`${id}-h`, 'bob')];
      return room;
    }

    it('hides the blocked person\'s entries and name from the blocker only', () => {
      const room = blockRoom('blk');
      const carol = socket(account('carol'), { roomId: 'blk' });
      const alice = socket(account('alice'), { roomId: 'blk' });
      room.addClient(carol);
      room.addClient(alice);

      const result = moderation.block(carol, 'blk-u1');
      assert.equal(result.ok, true);
      assert.equal(result.item.name, 'Person bob');

      const seen = lastState(carol);
      assert.deepEqual(seen.queue.map((t) => t.id), ['blk-c', 'blk-u2'], 'the current entry stays');
      assert.equal(seen.queue[0].suggestedByUsername, undefined);
      assert.equal(seen.queue[0].hiddenSuggester, true);
      assert.equal(seen.currentTrack.suggestedByUsername, undefined);
      assert.equal('pendingSuggestions' in seen, false, 'what waits goes to the owner alone');
      assert.equal(seen.history[0].suggestedByUsername, undefined);
      assert.ok(!JSON.stringify(seen).includes('Person bob'));

      const other = lastState(alice);
      assert.deepEqual(other.queue.map((t) => t.id), ['blk-c', 'blk-u1', 'blk-u2']);
      assert.equal(other.queue[1].byPerson, true);
      assert.equal(other.queue[2].mine, true);
      assert.equal(other.queue[2].byPerson, undefined);
    });

    it('keeps the blocks of an account and loads them at sign-in', () => {
      assert.deepEqual(db.listBlocks('carol').map((b) => b.blocked_id), ['bob']);
      const again = socket(account('carol'));
      moderation.loadBlocks(again);
      assert.ok(again.blocks.has('bob'));
      assert.deepEqual(moderation.listBlocks(again).map((b) => b.name), ['Person bob']);
    });

    it('hands out tokens that carry no id and unblock', () => {
      const carol = socket(account('carol'), { roomId: 'blk' });
      moderation.loadBlocks(carol);
      const [item] = moderation.listBlocks(carol);
      assert.ok(!item.token.includes('bob'));
      assert.notEqual(item.token, moderation.listBlocks(carol)[0].token, 'a fresh token each time');
      assert.equal(moderation.openSealed(item.token), 'bob');
      moderation.unblock(carol, item.token);
      assert.deepEqual(db.listBlocks('carol'), []);
      for (const ws of clients) {
        if (ws.user && ws.user.id === 'carol') assert.equal(ws.blocks.has('bob'), false, 'every socket of the viewer');
      }
    });

    it('hands out tokens of one length, whoever they are for', () => {
      const ids = ['109876543210987654321', guest.userFromId('A'.repeat(22)).id, 'apple:001234.0a1b2c3d4e5f60718293a4b5c6d7e8f9.0123', 'bob'];
      const tokens = ids.map(moderation.sealId);
      assert.equal(new Set(tokens.map((token) => token.length)).size, 1, JSON.stringify(tokens.map((token) => token.length)));
      assert.deepEqual(tokens.map(moderation.openSealed), ids);
    });

    it('takes a full list from a device in one message', () => {
      const { BlocksSyncPayload } = require('../schemas');
      const name = 'A long name with more than forty letters';
      const items = Array.from({ length: 300 }, (_, n) => ({ token: moderation.sealId(`person-${n}`), name }));
      assert.ok(BlocksSyncPayload.safeParse({ items }).success);
      assert.ok(Buffer.byteLength(JSON.stringify({ type: 'BLOCKS_SYNC', payload: { items } })) < 64 * 1024, 'index.js: maxPayload');
      const ws = socket(guest.userFromId('blocks-many'));
      moderation.syncBlocks(ws, items);
      assert.equal(ws.blocks.size, 300);
    });

    it('keeps a guest\'s blocks off the server and takes them from its device', () => {
      const room = blockRoom('blk-guest');
      const visitor = socket(guest.userFromId('blocker'), { roomId: 'blk-guest' });
      room.addClient(visitor);
      const { item } = moderation.block(visitor, 'blk-guest-u1');
      assert.equal(moderation.listBlocks(visitor), null);
      assert.equal(db.listBlocks(visitor.user.id).length, 0);

      const later = socket(guest.userFromId('blocker'), { roomId: 'blk-guest' });
      room.addClient(later);
      assert.equal(moderation.syncBlocks(later, [{ token: item.token, name: item.name }, { token: 'not-a-token' }]).imported, false);
      assert.deepEqual([...later.blocks], ['bob']);
      assert.deepEqual(lastState(later).queue.map((t) => t.id), ['blk-guest-c', 'blk-guest-u2']);
    });

    it('takes no more from a device than an account\'s list holds', () => {
      oldAccount('henk');
      const list = (from, count) => Array.from({ length: count }, (_, n) => ({ token: moderation.sealId(`guest:many-${from + n}`), name: null }));
      const ws = socket(db.getUser('henk'));
      assert.equal(moderation.syncBlocks(ws, list(0, 200)).items.length, 200);
      const { items, left } = moderation.syncBlocks(ws, [...list(150, 50), ...list(200, 200), ...list(0, 1)]);
      assert.deepEqual([items.length, ws.blocks.size, db.listBlocks('henk').length], [300, 300, 300]);
      // Its device keeps those, and hears which ones they are.
      assert.deepEqual(left.map(moderation.openSealed), Array.from({ length: 100 }, (_, n) => `guest:many-${300 + n}`));
      assert.deepEqual(moderation.syncBlocks(ws, list(0, 3)).left, []);
      openRoom('blk-full', 'owner', [track('fu0', 'bob')]);
      ws.roomId = 'blk-full';
      assert.equal(moderation.block(ws, 'fu0').code, 'BLOCK_LIMIT');
    });

    it('moves a device\'s list into the account once it has signed in', () => {
      const ws = socket(account('dave'));
      const result = moderation.syncBlocks(ws, [{ token: moderation.sealId('bob'), name: 'Person bob' }, { token: moderation.sealId('dave') }]);
      assert.equal(result.imported, true);
      assert.deepEqual(result.items.map((i) => i.name), ['Person bob']);
      assert.deepEqual(db.listBlocks('dave').map((b) => b.blocked_id), ['bob'], 'never yourself');
    });

    it('turns a device\'s block of an account deleted since into a marker, without its id or name', () => {
      db.upsertUser({ id: 'xavier', email: 'xavier@example.test', name: 'Xavier Example', picture: '' });
      const token = moderation.sealId('xavier');
      db.deleteUser('xavier');
      oldAccount('yara');
      const ws = socket(db.getUser('yara'));
      const result = moderation.syncBlocks(ws, [{ token, name: 'Xavier Example' }]);
      assert.equal(result.imported, true);
      assert.deepEqual(result.items, []);
      assert.equal(rawDb().prepare("SELECT COUNT(*) AS n FROM user_blocks WHERE blocked_id = 'xavier' OR blocked_name = 'Xavier Example'").get().n, 0);
      assert.equal(rawDb().prepare("SELECT COUNT(*) AS n FROM block_markers WHERE blocker_id = 'yara'").get().n, 1);
      // The same Google account signs up again: the block is back.
      db.upsertUser({ id: 'xavier', email: 'xavier@example.test', name: 'Xavier Again', picture: '' });
      assert.deepEqual(db.applyIdentityMarkers('google', 'xavier', 'xavier').blockers, ['yara']);
      assert.deepEqual(db.listBlocks('yara').map((b) => b.blocked_id), ['xavier']);
    });

    it('shows each of a viewer\'s sockets a change by its own block list', () => {
      const room = blockRoom('blk-tabs');
      // A second tab that has not sent its device's list yet.
      const tabs = [0, 1].map(() => socket(guest.userFromId('two-tabs'), { roomId: 'blk-tabs' }));
      for (const ws of tabs) room.addClient(ws);
      moderation.setSocketBlocks(tabs[0], ['bob']);
      for (const ws of tabs) ws._messages.length = 0;
      room.updateState({ queue: [...room.state.queue] });
      room.flushBroadcast();
      const queues = tabs.map((ws) => ws._messages.at(-1).payload.queue.map((t) => t.id));
      assert.deepEqual(queues, [['blk-tabs-c', 'blk-tabs-u2'], ['blk-tabs-c', 'blk-tabs-u1', 'blk-tabs-u2']]);
    });

    it('hides the person from a blocker on a slow line in what they are told late', () => {
      const room = blockRoom('blk-slow');
      const frank = socket(account('frank'), { roomId: 'blk-slow' });
      room.addClient(frank);
      frank._messages.length = 0;
      frank.bufferedAmount = HOLD_BACK_BYTES + 1;
      room.updateState({ queue: [...room.state.queue] });
      const { item } = moderation.block(frank, 'blk-slow-u1');
      room.flushBroadcast();
      assert.deepEqual(frank._messages, [], 'nothing on top of what is unread');
      frank.bufferedAmount = 0;
      room.tick();
      assert.deepEqual(frank._messages.map((m) => m.type), ['state'], 'the whole state, once');
      assert.deepEqual(lastState(frank).queue.map((t) => t.id), ['blk-slow-c', 'blk-slow-u2']);
      assert.ok(!JSON.stringify(frank._messages).includes('Person bob'));
      moderation.unblock(frank, item.token);
      assert.equal(lastState(frank).queue.length, 3, 'and back at once');
    });

    it('goes on hiding a guest who signs in, on the pages that are open', () => {
      const visitor = guest.userFromId('signs-in');
      const room = openRoom('blk-in', 'owner', [
        track('in0', 'owner'),
        track('in1', visitor.id, { suggestedByUsername: visitor.name, suggestedByIsGuest: true, suggestedByGuestTag: visitor.guestTag }),
        track('in2', 'alice'),
      ]);
      const [erin, phone, lena, tom] = [oldAccount('erin-in'), guest.userFromId('phone-in'), account('lena'), oldAccount('tom')].map((user) => socket(user, { roomId: 'blk-in' }));
      for (const ws of [erin, phone, lena, tom]) room.addClient(ws);
      const blocked = [erin, phone, tom].map((ws) => moderation.block(ws, 'in1').item);
      const queueOf = (ws) => {
        room.sendStateTo(ws);
        return lastState(ws).queue.map((t) => t.id);
      };

      // As index.js does it.
      moderation.guestSignedIn(visitor.id, 'tom');
      room.mergeIdentity(visitor.id, 'tom', 'Person tom');
      room.flushBroadcast();
      for (const ws of [erin, phone]) {
        assert.deepEqual(queueOf(ws), ['in0', 'in2']);
        assert.ok(!JSON.stringify(ws._messages).includes('Person tom'));
      }
      assert.equal(lastState(lena).queue.length, 3);
      assert.ok(JSON.stringify(lena._messages).includes('Person tom'), 'everybody else sees who it is');
      assert.deepEqual([[...tom.blocks], queueOf(tom)], [[visitor.id], ['in0', 'in1', 'in2']], 'nobody is hidden from themselves');

      // The block itself is the guest's, as it was: whoever signs in next on
      // the same device is another person.
      assert.deepEqual(db.listBlocks('erin-in').map((b) => b.blocked_id), [visitor.id]);
      const later = socket(db.getUser('erin-in'), { roomId: 'blk-in' });
      moderation.loadBlocks(later);
      room.addClient(later);
      assert.deepEqual([...later.blocks], [visitor.id]);
      // The songs from before stay hidden there as well. What the account
      // suggests from now on does not, but on a page that was open.
      assert.deepEqual(queueOf(later), ['in0', 'in2']);
      assert.ok(!JSON.stringify(later._messages).includes('Person tom'));
      room.state.queue = [...room.state.queue, track('in3', 'tom')];
      assert.deepEqual([later, erin, phone].map(queueOf), [['in0', 'in2', 'in3'], ['in0', 'in2'], ['in0', 'in2']]);
      // Nor does the list that another tab sends take it back there.
      const secondTab = socket(guest.userFromId('phone-in'), { roomId: 'blk-in' });
      room.addClient(secondTab);
      assert.equal(moderation.syncBlocks(secondTab, [{ token: blocked[1].token, name: null }]).ok, true);
      assert.equal(moderation.syncBlocks(later, []).ok, true);
      assert.deepEqual([secondTab, later, erin, phone].map(queueOf), [['in0', 'in2', 'in3'], ['in0', 'in2', 'in3'], ['in0', 'in2'], ['in0', 'in2']]);
      room.state.queue = room.state.queue.slice(0, 3);

      // Unblocked, the guest is back with the account.
      moderation.unblock(phone, blocked[1].token);
      assert.deepEqual([[...phone.blocks], queueOf(phone)], [[], ['in0', 'in1', 'in2']]);
      // Somebody who blocks the account as well keeps that block.
      assert.equal(moderation.block(later, 'in1').ok, true);
      moderation.unblock(erin, blocked[0].token);
      assert.deepEqual([[...erin.blocks], queueOf(erin)], [['tom'], ['in0', 'in2']]);
      assert.deepEqual(db.listBlocks('erin-in').map((b) => b.blocked_id), ['tom']);
    });

    it('hides what a guest suggested before signing in, wherever it stands and also after a restart', (t) => {
      t.mock.method(require('../db-async'), 'addToRoomHistory', () => {}); // a worker of its own (db-worker.js)
      const visitor = guest.userFromId('signs-in-later');
      const theirs = (id) => track(id, visitor.id, { suggestedByUsername: visitor.name, suggestedByIsGuest: true, suggestedByGuestTag: visitor.guestTag });
      const id = 'blk-moved';
      let room = openRoom(id, 'owner', ['mv0', 'mv1', 'mv2'].map(theirs));
      room.state.queue.push(track('mv3', 'alice'));
      room.state.pendingSuggestions = [{ ...theirs('mv4'), suggestedAt: Date.now() }, waiting('mv5', 'alice')];
      for (const viewer of ['owner', oldAccount('erin-moved').id]) db.addBlock(viewer, visitor.id);
      t.after(() => db.removeBlock('owner', visitor.id));
      room.mergeIdentity(visitor.id, 'tom', 'Person tom');
      room.handleNextTrack();

      // What a page that opens now shows: each song, and who is behind it.
      const shown = (userId) => {
        const ws = socket(db.getUser(userId), { roomId: id });
        moderation.loadBlocks(ws);
        room.addClient(ws);
        const state = lastState(ws);
        assert.ok(!JSON.stringify(state).includes('wasGuestTag') && !JSON.stringify(state).includes(visitor.guestTag), 'the tag from before is for the server alone');
        const who = (entry) => [entry.id, entry.hiddenSuggester ? 'hidden' : entry.suggestedByUsername];
        return Object.fromEntries(['history', 'queue', 'pendingSuggestions'].filter((key) => state[key]).map((key) => [key, state[key].map(who)]));
      };
      const [tom, alice] = ['Person tom', 'Person alice'];
      assert.deepEqual(shown('owner'), { history: [['mv0', 'hidden']], queue: [['mv1', 'hidden'], ['mv3', alice]], pendingSuggestions: [['mv5', alice]] });
      assert.deepEqual(shown('erin-moved'), { history: [['mv0', 'hidden']], queue: [['mv1', 'hidden'], ['mv3', alice]] });
      assert.deepEqual(shown('carol'), { history: [['mv0', tom]], queue: [['mv1', tom], ['mv2', tom], ['mv3', alice]] });

      db.saveRoomState(id, room.savedState());
      room.destroy();
      room = new Room(id, 'Room', null, db.getRoom(id));
      rooms.set(id, room);
      assert.deepEqual(shown('erin-moved').queue, [['mv1', 'hidden'], ['mv3', alice]]);
      assert.deepEqual(shown('owner').pendingSuggestions, [['mv5', alice]]);
      assert.deepEqual(shown('carol').queue, [['mv1', tom], ['mv2', tom], ['mv3', alice]]);
    });

    it('names a blocked guest by its tag', () => {
      const room = openRoom('blk-tag', 'owner', [track('tg0', 'owner'), track('tg1', guest.userFromId('noisy').id, { suggestedByIsGuest: true })]);
      const ws = socket(account('erin'), { roomId: 'blk-tag' });
      room.addClient(ws);
      const { item } = moderation.block(ws, 'tg1');
      assert.equal(item.name, null);
      assert.equal(item.guestTag, guest.userFromId('noisy').guestTag);
    });

    it('hides a guest on what has played, where only its tag is left', (t) => {
      t.mock.method(require('../db-async'), 'addToRoomHistory', () => {}); // a worker of its own (db-worker.js)
      const [noisy, quiet] = ['noisy-played', 'quiet-played'].map((id) => guest.userFromId(id));
      const room = openRoom('blk-played', 'owner', [
        ...[noisy, quiet].map((user, n) => track(`pl${n}`, user.id, {
          suggestedByUsername: user.name, suggestedByIsGuest: true, suggestedByGuestTag: user.guestTag,
        })),
        track('pl2', 'owner'),
      ]);
      const [erin, lena, themselves] = [account('erin'), account('lena'), noisy].map((user) => socket(user, { roomId: 'blk-played' }));
      for (const ws of [erin, lena, themselves]) room.addClient(ws);
      const { item } = moderation.block(erin, 'pl0');
      for (let n = 0; n < 3; n++) room.handleNextTrack();
      assert.ok(!JSON.stringify(room.state.history).includes('guest:'), 'the library holds no id of a guest');

      const played = (ws) => {
        room.sendStateTo(ws);
        return lastState(ws).history.slice(0, 2).map((entry) => ['hiddenSuggester', 'mine', 'suggestedByGuestTag'].map((field) => entry[field]).find(Boolean));
      };
      assert.deepEqual(played(erin), [true, quiet.guestTag]);
      assert.ok(!JSON.stringify(lastState(erin)).includes(noisy.guestTag));
      assert.deepEqual(played(lena), [noisy.guestTag, quiet.guestTag]);
      assert.deepEqual(played(themselves), [true, quiet.guestTag], 'their own');
      moderation.unblock(erin, item.token);
      assert.deepEqual(played(erin), [noisy.guestTag, quiet.guestTag]);

      // The song can still be reported, the guest from there no longer.
      assert.equal(moderation.fileReport(lena, { kind: 'track', trackId: 'pl0', reason: 'spam' }).ok, true);
      const { target_user, target_name, video_id } = lastReport();
      assert.deepEqual([target_user, target_name, video_id], [null, null, 'vid-pl0']);
      assert.equal(moderation.fileReport(lena, { kind: 'person', trackId: 'pl0', reason: 'spam' }).code, 'TARGET_GONE');
      assert.deepEqual(lastState(lena).history.map((entry) => 'byPerson' in entry), [false, false, true], 'so the page offers it only for the account');
    });

    // Somebody may be writing the report when the song ends, and a host's
    // first step with a bad song is to take it off.
    const ways = {
      ended: (room) => { room.state.currentTrack.startedAt -= 1000 * 1000; room.tick(); },
      'was skipped': (room, owner) => room.handleMessage(owner, { type: 'NEXT_TRACK' }),
      'was deleted': (room, owner) => room.handleMessage(owner, { type: 'DELETE_SONG', payload: { trackId: room.state.currentTrack.id } }),
    };
    for (const [how, end] of Object.entries(ways)) {
      it(`still finds the guest behind the song that just ${how}, until the next one is over`, async (t) => {
        t.mock.method(require('../db-async'), 'addToRoomHistory', () => {}); // a worker of its own (db-worker.js)
        const id = `last-${how}`;
        const visitor = guest.userFromId(id);
        const room = openRoom(id, 'owner', [
          track('lg0', visitor.id, { suggestedByUsername: visitor.name, suggestedByIsGuest: true, suggestedByGuestTag: visitor.guestTag }),
          track('lg1', 'owner'),
          track('lg2', 'owner'),
        ]);
        Object.assign(room.state, { isPlaying: true, autoRefill: false });
        room.state.currentTrack = { ...room.state.queue[0], duration: 200, startedAt: Date.now() };
        const [owner, viewer, themselves] = [account('owner'), oldAccount(`viewer of ${id}`), visitor].map((user) => socket(user, { roomId: id }));
        for (const ws of [owner, viewer, themselves]) room.addClient(ws);
        const offered = (ws) => {
          room.sendStateTo(ws);
          return lastState(ws).history.map((entry) => [entry.id, !!entry.byPerson, !!entry.mine]);
        };

        await end(room, owner);
        assert.deepEqual([viewer, themselves].map(offered), [[['lg0', true, false]], [['lg0', false, true]]]);
        assert.equal(moderation.fileReport(viewer, { kind: 'person', trackId: 'lg0', reason: 'hateful' }).ok, true);
        assert.equal(lastReport().target_user, visitor.id);
        const { item } = moderation.block(viewer, 'lg0');
        assert.equal(item.guestTag, visitor.guestTag);
        moderation.unblock(viewer, item.token);
        await room.handleMessage(owner, { type: 'REMOVE_PARTICIPANT', payload: { trackId: 'lg0' } });
        assert.equal(db.isRemovedFromRoom(id, visitor.id), true);
        assert.equal(themselves._messages.at(-1).code, 'REMOVED_FROM_ROOM');
        room.saveState();
        assert.ok(!rawDb().prepare('SELECT state_json FROM room_state WHERE room_id = ?').pluck().get(id).includes('guest:'), 'never on disk');

        await end(room, owner);
        assert.ok(!JSON.stringify(room.state.history).includes('guest:'));
        assert.deepEqual(offered(viewer), [['lg0', false, false], ['lg1', true, false]]);
        assert.equal(moderation.block(viewer, 'lg0').code, 'TARGET_GONE');
        assert.equal(moderation.fileReport(viewer, { kind: 'person', trackId: 'lg0', reason: 'spam' }).code, 'TARGET_GONE');
      });
    }

    it('cannot block yourself, the Auto-DJ or an entry that is gone', () => {
      openRoom('blk-self', 'owner', [track('s0', 'frank'), track('s1', 'System')]);
      const ws = socket(account('frank'), { roomId: 'blk-self' });
      assert.equal(moderation.block(ws, 's0').code, 'CANNOT_TARGET_SELF');
      assert.equal(moderation.block(ws, 's1').code, 'TARGET_GONE');
      assert.equal(moderation.block(ws, 'nope').code, 'TARGET_GONE');
    });

    it('forgets a deleted account in every block list', () => {
      const ws = socket(account('grace'));
      moderation.setSocketBlocks(ws, ['gone-user', 'bob']);
      moderation.forgetUser('gone-user');
      assert.deepEqual([...ws.blocks], ['bob']);
    });

    it('goes on hiding, for a guest, an account that is deleted and comes back', () => {
      // An account's block becomes a marker for that; a guest's list is on its
      // device and still names the id.
      const ws = socket(guest.userFromId('holds-on'));
      moderation.setSocketBlocks(ws, ['gone-user', 'bob']);
      moderation.forgetUser('gone-user');
      assert.deepEqual([...ws.blocks], ['gone-user', 'bob']);
    });
  });

  describe('removal from a channel', () => {
    const send = (room, ws, type, payload) => room.handleMessage(ws, { type, payload });

    it('takes the person out, keeps their entries out, and lists them for the owner', async () => {
      const room = openRoom('rm', 'owner', [
        track('rm0', 'alice'),
        track('rm1', 'bob'),
        track('rm2', 'alice', { voters: { bob: 'up' }, score: 1 }),
      ]);
      const owner = socket(account('owner'), { roomId: 'rm' });
      const bob = socket(account('bob'), { roomId: 'rm' });
      const bobAgain = socket(account('bob'), { roomId: 'rm' });
      for (const ws of [owner, bob, bobAgain]) room.addClient(ws);

      await send(room, owner, 'REMOVE_PARTICIPANT', { trackId: 'rm1' });

      for (const ws of [bob, bobAgain]) {
        assert.equal(ws._messages.at(-1).code, 'REMOVED_FROM_ROOM');
        assert.equal(room.clients.has(ws), false);
        assert.equal(ws.roomId, null);
      }
      assert.deepEqual(room.state.queue.map((t) => t.id), ['rm0', 'rm2']);
      assert.equal(room.state.queue[1].score, 0);
      assert.equal(db.isRemovedFromRoom('rm', 'bob'), true);
      const removed = owner._messages.find((m) => m.type === 'PARTICIPANT_REMOVED');
      assert.deepEqual(removed.payload, { name: 'Person bob' });
      const list = owner._messages.filter((m) => m.type === 'REMOVED_LIST').at(-1).payload.items;
      assert.equal(list.length, 1);
      assert.equal(list[0].name, 'Person bob');
      assert.equal(JSON.stringify(list).includes('"bob"'), false, 'names only, no ids');
    });

    // The removal is saved at once. That fails here, and the server stops
    // before the room's next save.
    it('keeps their entries and votes out when the channel comes back from a state saved before', async (t) => {
      const room = openRoom('rm-crash', 'owner', [
        track('rc0', 'bob'),
        track('rc1', 'bob'),
        track('rc2', 'alice', { voters: { bob: 'up', alice: 'up' }, score: 2 }),
      ]);
      room.state.pendingSuggestions = [waiting('rc3', 'bob'), waiting('rc4', 'alice')];
      room.knownVideos.add('vid-rc1');
      room.saveState();
      const owner = socket(account('owner'), { roomId: 'rm-crash' });
      room.addClient(owner);
      const save = t.mock.method(db, 'saveRoomStateAndActivity', () => { throw new Error('database is locked'); });
      t.mock.method(require('../logger'), 'error', () => {});
      await send(room, owner, 'REMOVE_PARTICIPANT', { trackId: 'rc3' });
      assert.equal(save.mock.callCount(), 1);
      save.mock.restore();
      assert.deepEqual(room.state.pendingSuggestions.map((t) => t.id), ['rc4']);
      assert.equal(db.loadRoomState('rm-crash').pendingSuggestions.length, 2, 'not saved since');

      const back = new Room('rm-crash', 'Room rm-crash', null, db.getRoom('rm-crash'));
      try {
        assert.deepEqual(back.state.queue.map((t) => t.id), ['rc0', 'rc2'], 'what plays now stays');
        assert.deepEqual([back.state.queue[1].voters, back.state.queue[1].score], [{ alice: 'up' }, 1]);
        assert.deepEqual(back.state.pendingSuggestions.map((t) => t.id), ['rc4']);
        assert.deepEqual([...back.knownVideos], ['vid-rc1'], 'an approval is of the video, not of the person');
      } finally {
        back.destroy();
      }
    });

    it('lets only the owner remove, and not themselves', async () => {
      const room = rooms.get('rm');
      const alice = socket(account('alice'), { roomId: 'rm' });
      room.addClient(alice);
      await send(room, alice, 'REMOVE_PARTICIPANT', { trackId: 'rm2' });
      assert.equal(db.isRemovedFromRoom('rm', 'alice'), false);
      room.state.queue.push(track('rm3', 'owner'));
      const owner = socket(account('owner'), { roomId: 'rm' });
      room.addClient(owner);
      await send(room, owner, 'REMOVE_PARTICIPANT', { trackId: 'rm3' });
      assert.equal(owner._messages.at(-1).code, 'CANNOT_TARGET_SELF');
      await send(room, alice, 'LIST_REMOVED');
      assert.equal(alice._messages.some((m) => m.type === 'REMOVED_LIST'), false);
    });

    it('lets the owner take a removal back, and nobody else', async () => {
      const room = rooms.get('rm');
      const [owner, alice] = ['owner', 'alice'].map((id) => socket(account(id), { roomId: 'rm' }));
      for (const ws of [owner, alice]) room.addClient(ws);
      await send(room, owner, 'LIST_REMOVED');
      const [entry] = owner._messages.at(-1).payload.items;
      await send(room, alice, 'UNREMOVE_PARTICIPANT', { removalId: entry.id });
      assert.equal(db.isRemovedFromRoom('rm', 'bob'), true);
      assert.ok(!alice._messages.some((m) => m.type === 'REMOVED_LIST'));
      await send(room, owner, 'UNREMOVE_PARTICIPANT', { removalId: entry.id });
      assert.equal(db.isRemovedFromRoom('rm', 'bob'), false);
      assert.deepEqual(owner._messages.at(-1).payload.items, []);
    });

    it('names nobody who deleted their account and came back, in neither list, until they are blocked again', async () => {
      const wanda = oldAccount('wanda');
      const room = openRoom('rm-back', 'owner', [track('rb0', 'owner'), track('rb1', 'wanda')]);
      const [owner, alice] = ['owner', 'alice'].map((id) => socket(account(id), { roomId: 'rm-back' }));
      for (const ws of [owner, alice]) room.addClient(ws);
      moderation.block(alice, 'rb1');
      await send(room, owner, 'REMOVE_PARTICIPANT', { trackId: 'rb1' });
      const listed = async () => {
        await send(room, owner, 'LIST_REMOVED');
        return [moderation.listBlocks(alice)[0], owner._messages.at(-1).payload.items[0]];
      };
      assert.deepEqual((await listed()).map((item) => [item.name, item.nameNotKept]), [[wanda.name, undefined], [wanda.name, undefined]]);

      db.deleteUser('wanda');
      db.upsertUser({ id: 'wanda', email: 'wanda@example.test', name: 'Wanda New', picture: '' });
      db.applyIdentityMarkers('google', 'wanda', 'wanda');
      const back = await listed();
      assert.deepEqual(back.map((item) => [item.name, item.nameNotKept]), [[null, true], [null, true]]);
      assert.ok(!JSON.stringify(back).includes('Wanda'));

      moderation.unblock(alice, back[0].token);
      room.state.queue.push(track('rb2', 'wanda', { suggestedByUsername: 'Wanda New' }));
      moderation.block(alice, 'rb2');
      assert.deepEqual((await listed()).map((item) => [item.name, item.nameNotKept]), [['Wanda New', undefined], [null, true]]);
    });

    it('removes a guest by its id and names it by its tag', async () => {
      const visitor = guest.userFromId('rm-guest');
      const room = openRoom('rm-guest-room', 'owner', [track('g0', 'owner'), track('g1', visitor.id, { suggestedByIsGuest: true, suggestedByUsername: visitor.name })]);
      const owner = socket(account('owner'), { roomId: 'rm-guest-room' });
      room.addClient(owner);
      await send(room, owner, 'REMOVE_PARTICIPANT', { trackId: 'g1' });
      assert.equal(db.isRemovedFromRoom('rm-guest-room', visitor.id), true);
      const [entry] = owner._messages.at(-1).payload.items;
      assert.equal(entry.name, null);
      assert.equal(entry.guestTag, visitor.guestTag);
    });

    it('shows the owner the list without them at once, while it waits for the others', async () => {
      const room = openRoom('rm-window', 'owner', [track('rw0', 'owner'), track('rw1', 'bob'), track('rw2', 'alice')]);
      const [owner, alice, erin] = ['owner', 'alice', 'erin'].map((id) => socket(account(id), { roomId: 'rm-window' }));
      for (const ws of [owner, alice, erin]) room.addClient(ws);
      await send(room, alice, 'VOTE', { trackId: 'rw2', voteType: 'up' }); // goes out at once, the next list waits
      for (const ws of [owner, alice, erin]) ws._messages.length = 0;
      const lists = (ws) => ws._messages.filter((m) => m.type === 'state_delta').map((m) => m.payload.queue.map((t) => t.id));
      await send(room, owner, 'REMOVE_PARTICIPANT', { trackId: 'rw1' });
      assert.deepEqual([owner, alice, erin].map(lists), [[['rw0', 'rw2']], [], []]);
      room.flushBroadcast(); // the end of the window
      assert.deepEqual([alice, erin].map(lists), [[['rw0', 'rw2']], [['rw0', 'rw2']]]);
    });

    it('owes somebody taken out on a slow line nothing any more', async () => {
      const room = openRoom('rm-slow', 'owner', [track('rs0', 'owner'), track('rs1', 'bob')]);
      const owner = socket(account('owner'), { roomId: 'rm-slow' });
      const bob = socket(account('bob'), { roomId: 'rm-slow' });
      for (const ws of [owner, bob]) room.addClient(ws);
      bob.bufferedAmount = HOLD_BACK_BYTES + 1;
      room.updateState({ votesEnabled: false });
      assert.ok(room.missed.has(bob));
      await send(room, owner, 'REMOVE_PARTICIPANT', { trackId: 'rs1' });
      assert.equal(room.missed.size, 0);
      bob.bufferedAmount = 0;
      room.updateState({ votesEnabled: true });
      room.flushBroadcast();
      room.tick();
      room.sendStateTo(bob); // it signs in, on its way out
      assert.equal(bob._messages.at(-1).code, 'REMOVED_FROM_ROOM', 'the last it hears of this channel');
    });
  });

  describe('account names', () => {
    it('shows no name on entries of an account whose name is objectionable', () => {
      const visitor = guest.userFromId('named-later');
      const room = openRoom('names', 'owner', [track('nm0', 'owner'), track('nm1', visitor.id, { suggestedByIsGuest: true, suggestedByGuestTag: visitor.guestTag, suggestedByUsername: visitor.name })]);
      room.mergeIdentity(visitor.id, 'alice', require('../content-filter').publicName({ id: 'alice', name: 'Fuck Face' }));
      const entry = room.state.queue[1];
      assert.equal(entry.suggestedBy, 'alice');
      assert.equal(entry.suggestedByUsername, null);
      assert.equal(entry.suggestedByIsGuest, false);
    });

    it('nor on what they suggest, whoever knows the title', async (t) => {
      const suggested = async (room, query) => {
        const rude = socket({ ...oldAccount('rude-name'), name: 'Fuck Face' }, { roomId: room.id });
        room.addClient(rude);
        await room.handleSuggestSong(rude, { query });
        const [entry] = room.state.queue;
        return [entry.suggestedBy, entry.suggestedByUsername];
      };
      const nameless = ['rude-name', null];
      db.upsertVideo({ id: 'rudename001', title: 'A song', artist: 'Artist', thumbnail: '', duration: 180, category_id: '10', language: null });
      assert.deepEqual(await suggested(openYouTubeRoom('rude-stored', 'owner'), 'https://youtu.be/rudename001'), nameless, 'a video we know');
      await whileYouTubeAnswers(async () => {}, async () => {
        assert.deepEqual(await suggested(openYouTubeRoom('rude-youtube', 'owner'), 'https://youtu.be/rudename002'), nameless, 'one that YouTube knows');
      });

      Room.setAppleCatalog({ lookup: async (storefront, keys) => new Map(keys.map((key) => [key, { videoId: key, title: 'A song', artist: 'Artist', thumbnail: '', duration: 180 }])) });
      t.after(() => Room.setAppleCatalog(null));
      db.createRoom({ id: 'rude-apple', name: 'Room rude-apple', description: '', owner_id: 'owner', color: 'x', is_public: 1, password: null, provider: 'apple' });
      db.updateRoomAppleStorefront('rude-apple', 'nl');
      const apple = new Room('rude-apple', 'Room rude-apple', null, db.getRoom('rude-apple'));
      rooms.set('rude-apple', apple);
      assert.deepEqual(await suggested(apple, 'https://music.apple.com/nl/music-video/song-1/1'), nameless, 'one that Apple knows');
    });
  });

  describe('blocks that come back', () => {
    it('hides an account on its blockers\' open sockets when an old block applies again', () => {
      const blocker = socket(oldAccount('vera'));
      moderation.setSocketBlocks(blocker, []);
      const other = socket(oldAccount('walt'));
      moderation.setSocketBlocks(other, []);
      moderation.blockAgain('returning-sub', ['vera']);
      assert.ok(blocker.blocks.has('returning-sub'));
      assert.ok(blocker.blockSig);
      assert.ok(!other.blocks.has('returning-sub'));
    });
  });

  describe('terms', () => {
    it('keeps an account\'s acceptance on the server', () => {
      const ws = socket(account('frank'));
      const result = moderation.acceptTerms(ws, moderation.TERMS_VERSION);
      assert.deepEqual(result, { ok: true, version: moderation.TERMS_VERSION });
      assert.equal(db.getUser('frank').terms_version, moderation.TERMS_VERSION);
      assert.equal(ws.user.terms_version, moderation.TERMS_VERSION);
    });

    it('stores nothing for a guest, whose device keeps it', () => {
      const ws = socket(guest.userFromId('terms-guest'));
      assert.equal(moderation.acceptTerms(ws, moderation.TERMS_VERSION).ok, true);
      assert.equal(ws.user.terms_version, undefined);
    });

    it('refuses a version that is not the current one', () => {
      const ws = socket(account('grace'));
      assert.equal(moderation.acceptTerms(ws, moderation.TERMS_VERSION + 1).code, 'TERMS_OUTDATED');
      assert.equal(db.getUser('grace').terms_version, null);
    });

    it('reads what a client can do from its caps, and nothing else', () => {
      assert.deepEqual([...moderation.parseCaps('rules')], ['rules']);
      assert.deepEqual([...moderation.parseCaps(' radio , rules ')], ['rules']);
      assert.deepEqual([...moderation.parseCaps('rulesx,RULES')], []);
      assert.deepEqual([...moderation.parseCaps(null)], []);
    });

    it('lets a client that cannot show the rules suggest as before', async () => {
      const room = openRoom('terms-old-client', 'owner');
      const ws = socket(account('olga'), { roomId: 'terms-old-client' });
      assert.equal(moderation.hasAcceptedTerms(ws), false);
      assert.equal(moderation.needsTerms(ws), false);
      await room.handleSuggestSong(ws, { query: 'anything' });
      assert.ok(!ws._messages.some((m) => m.code === 'TERMS_REQUIRED'));
    });

    it('refuses a suggestion until the rules are accepted', async () => {
      const room = openRoom('terms-room', 'owner');
      const ws = socket(oldAccount('heidi'), { roomId: 'terms-room', caps: 'rules' });
      await room.handleSuggestSong(ws, { query: 'anything' });
      assert.equal(ws._messages.at(-1).code, 'TERMS_REQUIRED');
      assert.equal(moderation.hasAcceptedTerms(ws), false);
      moderation.acceptTerms(ws, moderation.TERMS_VERSION);
      assert.equal(moderation.hasAcceptedTerms(ws), true);
    });

    it('counts a guest\'s acceptance for the socket that sent it only', () => {
      const ws = socket(guest.userFromId('terms-guest-2'));
      assert.equal(moderation.hasAcceptedTerms(ws), false);
      moderation.acceptTerms(ws, moderation.TERMS_VERSION);
      assert.equal(moderation.hasAcceptedTerms(ws), true);
      assert.equal(moderation.hasAcceptedTerms(socket(guest.userFromId('terms-guest-2'))), false);
    });

    it('counts an account\'s stored acceptance on every socket', () => {
      db.upsertUser({ id: 'ivan', email: 'ivan@example.test', name: 'Ivan', picture: '' });
      db.acceptTerms('ivan', moderation.TERMS_VERSION);
      assert.equal(moderation.hasAcceptedTerms(socket(db.getUser('ivan'))), true);
    });

    it('never counts what a guest accepted on the socket for the account that signs in there', () => {
      const ws = socket(guest.userFromId('terms-guest-3'), { caps: 'rules' });
      moderation.acceptTerms(ws, moderation.TERMS_VERSION);
      assert.equal(moderation.needsTerms(ws), false);
      // As LOGIN leaves the socket, but without its forgetTerms: the account
      // answers with its own record anyway.
      ws.user = db.getUser(oldAccount('judy').id);
      assert.equal(moderation.hasAcceptedTerms(ws), false);
      assert.equal(moderation.needsTerms(ws), true);
      moderation.acceptTerms(ws, moderation.TERMS_VERSION);
      assert.equal(db.getUser('judy').terms_version, moderation.TERMS_VERSION, 'the account keeps a record');
      assert.equal(moderation.hasAcceptedTerms(ws), true);
    });

    it('forgets the socket\'s acceptance when its identity changes', () => {
      const ws = socket(guest.userFromId('terms-guest-4'), { caps: 'rules' });
      moderation.acceptTerms(ws, moderation.TERMS_VERSION);
      moderation.forgetTerms(ws);
      assert.equal(moderation.hasAcceptedTerms(ws), false);
      // An acceptance sent before the socket had an identity counts for nobody.
      const early = socket(null, { caps: 'rules' });
      moderation.acceptTerms(early, moderation.TERMS_VERSION);
      early.user = guest.userFromId('terms-guest-5');
      assert.equal(moderation.hasAcceptedTerms(early), false);
    });
  });

  describe('operator notification', () => {
    const http = require('node:http');

    async function listen() {
      const received = [];
      const server = http.createServer((req, res) => {
        let body = '';
        req.on('data', (chunk) => { body += chunk; });
        req.on('end', () => {
          received.push({ headers: req.headers, body: JSON.parse(body) });
          res.end('ok');
        });
      });
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      return { received, server, url: `http://127.0.0.1:${server.address().port}/hook` };
    }

    const waitFor = async (check) => {
      for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 20));
    };

    it('sends nothing unless REPORT_WEBHOOK_URL is set', async () => {
      const hook = await listen();
      delete process.env.REPORT_WEBHOOK_URL;
      openRoom('hook-off', 'owner', [track('ho0', 'owner'), track('ho1', 'bob')]);
      moderation.fileReport(socket(account('alice'), { roomId: 'hook-off' }), { kind: 'track', trackId: 'ho1', reason: 'spam' });
      await new Promise((r) => setTimeout(r, 100));
      assert.equal(hook.received.length, 0);
      hook.server.close();
    });

    it('sends what happened and how often, without names, notes or channel names', async () => {
      const hook = await listen();
      process.env.REPORT_WEBHOOK_URL = hook.url;
      try {
        openRoom('hook-on', 'owner', [track('hn0', 'owner'), track('hn1', 'ivan')]);
        const filed = moderation.fileReport(socket(account('henry'), { roomId: 'hook-on' }), { kind: 'person', trackId: 'hn1', reason: 'harassment', note: 'Ivan keeps insulting people' });
        assert.deepEqual(filed, { ok: true, duplicate: false, reviewed: false });
        await waitFor(() => hook.received.length > 0);
        const [{ body, headers }] = hook.received;
        assert.equal(headers['content-type'], 'application/json');
        assert.deepEqual(Object.keys(body).sort(), ['event', 'hiddenFromLobby', 'id', 'kind', 'openReports', 'reason', 'text']);
        assert.equal(body.kind, 'person');
        assert.equal(body.reason, 'harassment');
        const all = JSON.stringify(body);
        for (const secret of ['ivan', 'Ivan', 'insulting', 'hook-on', 'henry']) assert.ok(!all.includes(secret), secret);
      } finally {
        delete process.env.REPORT_WEBHOOK_URL;
        hook.server.close();
      }
    });

    it('sends a flood of reports as one message per gap', async () => {
      const sent = [];
      const notices = moderation.createNotices({ send: (notice) => sent.push(notice), gapMs: 60 });
      const notice = (id, hiddenFromLobby = false) => ({ event: 'report', id, kind: 'track', reason: 'spam', openReports: 1, hiddenFromLobby });
      notices.add(notice(1));
      assert.deepEqual(sent, [notice(1)], 'the first goes out at once');
      notices.add(notice(2));
      notices.add(notice(3, true));
      notices.add(notice(4));
      assert.equal(sent.length, 1);
      await waitFor(() => sent.length > 1);
      assert.deepEqual(sent[1], { event: 'reports', count: 3, hiddenFromLobby: true });
      notices.add(notice(5));
      assert.equal(sent.length, 2, 'the gap starts again after the grouped message');
      await waitFor(() => sent.length > 2);
      assert.deepEqual(sent[2], notice(5), 'one alone keeps its details');
      await new Promise((r) => setTimeout(r, 150));
      notices.add(notice(6));
      assert.deepEqual(sent[3], notice(6), 'after a quiet gap the next goes out at once');
    });

    it('says that no more reports are taken, alone or with the grouped ones', async () => {
      const sent = [];
      const notices = moderation.createNotices({ send: (notice) => sent.push(notice), gapMs: 60 });
      const report = (id) => ({ event: 'report', id, kind: 'track', reason: 'spam', openReports: 1, hiddenFromLobby: false });
      const full = { event: 'reports_full', openUnverified: 2000 };
      notices.add(full);
      assert.deepEqual(sent, [full], 'at once when nothing went before');
      notices.add(report(1));
      notices.add(full);
      await waitFor(() => sent.length > 1);
      assert.deepEqual(sent[1], { event: 'reports', count: 1, hiddenFromLobby: false, reportsFull: true });
      notices.add(full);
      await waitFor(() => sent.length > 2);
      assert.deepEqual(sent[2], full, 'alone in its gap');
    });

    it('says that a report now names a break of the law, alone or with the grouped ones', async () => {
      const hook = await listen();
      process.env.REPORT_WEBHOOK_URL = hook.url;
      try {
        const sent = [];
        const notices = moderation.createNotices({ send: (notice) => sent.push(notice), gapMs: 60 });
        const report = (id, more) => ({ event: 'report', id, kind: 'track', reason: 'spam', openReports: 1, hiddenFromLobby: false, ...more });
        const changed = (id) => report(id, { reason: 'illegal', replaces: 'spam' });
        notices.add(changed(1));
        notices.add(changed(2));
        await waitFor(() => sent.length > 1);
        assert.deepEqual(sent, [changed(1), changed(2)], 'each alone in its gap');
        for (const notice of [changed(3), report(4), changed(5)]) notices.add(notice);
        await waitFor(() => sent.length > 2);
        assert.deepEqual(sent[2], { event: 'reports', count: 1, nowIllegal: 2, hiddenFromLobby: false });
        for (const id of [6, 7]) notices.add(changed(id));
        await waitFor(() => sent.length > 3);
        assert.deepEqual(sent[3], { event: 'reports', count: 0, nowIllegal: 2, hiddenFromLobby: false });

        const texts = [
          [sent[0], 'CueVote: report #1 (track) now says: breaks the law. It said spam before. Open reports on this target: 1.'],
          [sent[2], 'CueVote: 1 more report within a minute. 2 earlier reports now say: breaks the law.'],
          [{ ...sent[3], nowIllegal: 1 }, 'CueVote: 1 earlier report now says: breaks the law.'],
        ];
        for (const [i, [notice, text]] of texts.entries()) {
          moderation.notifyOperator(notice);
          await waitFor(() => hook.received.length > i);
          assert.equal(hook.received[i].body.text, text);
        }
      } finally {
        delete process.env.REPORT_WEBHOOK_URL;
        hook.server.close();
      }
    });

    it('says in a grouped message only how many and whether a channel is out of the lobby', async () => {
      const hook = await listen();
      process.env.REPORT_WEBHOOK_URL = hook.url;
      try {
        moderation.notifyOperator({ event: 'reports', count: 12, hiddenFromLobby: true });
        await waitFor(() => hook.received.length > 0);
        assert.deepEqual(hook.received[0].body, {
          event: 'reports',
          count: 12,
          hiddenFromLobby: true,
          text: 'CueVote: 12 more reports within a minute. At least one channel is out of the lobby until you decide.',
        });
        moderation.notifyOperator({ event: 'reports', count: 1, hiddenFromLobby: false, reportsFull: true });
        await waitFor(() => hook.received.length > 1);
        assert.equal(hook.received[1].body.text, 'CueVote: 1 more report within a minute. The server takes no more reports from guests and new accounts until you decide some.');
      } finally {
        delete process.env.REPORT_WEBHOOK_URL;
        hook.server.close();
      }
    });

    it('does not page anyone for a repeat', async () => {
      const hook = await listen();
      process.env.REPORT_WEBHOOK_URL = hook.url;
      try {
        const filed = moderation.fileReport(socket(account('henry'), { roomId: 'hook-on' }), { kind: 'person', trackId: 'hn1', reason: 'harassment' });
        assert.equal(filed.duplicate, true);
        await new Promise((r) => setTimeout(r, 100));
        assert.equal(hook.received.length, 0);
      } finally {
        delete process.env.REPORT_WEBHOOK_URL;
        hook.server.close();
      }
    });

    it('says again that no more reports are taken when they fill up after a decision', (t) => {
      const logger = require('../logger');
      const said = [];
      t.mock.method(logger, 'warn', (line) => said.push(line));
      openRoom('refilled', 'grace', [track('rf0', 'owner'), track('rf1', 'owner')]);
      const insert = rawDb().prepare(`
        INSERT INTO reports (kind, reason, target_key, reporter, reporter_is_guest, reporter_established) VALUES ('track', 'spam', ?, ?, 1, 0)
      `);
      let nr = 0;
      const fill = () => rawDb().transaction(() => {
        for (let open = db.countReports('open').unverified; open < moderation.REPORT_CAPS.unverified; open++) insert.run(`track:refill:${++nr}`, `refill-${nr}`);
      })();
      const refused = () => moderation.fileReport(socket(guest.userFromId('refill-late'), { roomId: 'refilled' }), { kind: 'track', trackId: 'rf1', reason: 'spam' }).code;
      moderation.dismissUnverifiedReports();
      try {
        fill();
        assert.deepEqual([refused(), refused()], ['REPORTS_FULL', 'REPORTS_FULL']);
        assert.equal(said.length, 1, 'once an hour');
        moderation.resolveReport(db.listReports({ limit: 200 }).at(-1).id, { status: 'dismissed', scope: 'report' });
        fill();
        refused();
        assert.equal(said.length, 1, 'one decision in a full table is no news');
        moderation.dismissUnverifiedReports();
        fill();
        refused();
        assert.equal(said.length, 2);
      } finally {
        rawDb().prepare("DELETE FROM reports WHERE target_key LIKE 'track:refill:%'").run();
      }
    });
  });

  describe('lobby', () => {
    // So many hours pass for a channel's reports.
    function later(roomId, hours) {
      rawDb().prepare('UPDATE reports SET created_at = created_at - ? * 3600 WHERE target_key = ?').run(hours, `room:${roomId}`);
      rawDb().prepare('UPDATE rooms SET reports_hid_at = reports_hid_at - @s, reports_hid_until = reports_hid_until - @s, reports_count_from = reports_count_from - @s WHERE id = @roomId').run({ s: hours * 3600, roomId });
      moderation.refresh();
    }
    // The 30 days since reports took it out are over; nothing else has aged.
    const mayHideAgain = (roomId) => rawDb().prepare('UPDATE rooms SET reports_hid_at = reports_hid_at - 30 * 86400 WHERE id = ?').run(roomId);

    it('hides a channel at three accounts older than a week; guests and new accounts do not count', () => {
      openRoom('hide-me', 'owner');
      const report = (user) => moderation.fileReport(socket(user), { kind: 'room', roomId: 'hide-me', reason: 'hateful' });
      report(guest.userFromId('lobby-g1'));
      report(guest.userFromId('lobby-g2'));
      report(guest.userFromId('lobby-g3'));
      report(newAccount('fresh-1'));
      report(newAccount('fresh-2'));
      report(newAccount('fresh-3'));
      assert.equal(moderation.isHiddenFromLobby('hide-me'), false, 'guests and new accounts');
      report(oldAccount('hide-1'));
      report(oldAccount('hide-2'));
      assert.equal(moderation.isHiddenFromLobby('hide-me'), false, 'two established accounts');
      report(oldAccount('hide-3'));
      assert.equal(moderation.isHiddenFromLobby('hide-me'), true, 'three established accounts');
    });

    it('shows the channel again after 72 hours without a decision', () => {
      openRoom('stale-hide', 'owner');
      for (const id of ['stale-r1', 'stale-r2', 'stale-r3']) {
        const filed = moderation.fileReport(socket(oldAccount(id)), { kind: 'room', roomId: 'stale-hide', reason: 'spam' });
        assert.equal(filed.ok, true, JSON.stringify(filed));
      }
      assert.equal(moderation.isHiddenFromLobby('stale-hide'), true);
      later('stale-hide', 72);
      assert.equal(moderation.isHiddenFromLobby('stale-hide'), false);
      assert.equal(db.openReportCount('room:stale-hide').reports, 3, 'the reports stay open for the operator');
    });

    it('does not let reports take it out again before 30 days have passed', () => {
      openRoom('again-hide', 'owner');
      const report = (id) => assert.equal(moderation.fileReport(socket(oldAccount(id)), { kind: 'room', roomId: 'again-hide', reason: 'spam' }).ok, true);
      for (const id of ['again-1', 'again-2', 'again-3', 'again-4', 'again-5']) report(id);
      later('again-hide', 71);
      assert.equal(moderation.isHiddenFromLobby('again-hide'), true);
      // Each of the first three deletes the account, and its report goes with
      // it. The later ones move up, but the 72 hours are those from before.
      const leave = (id) => { db.deleteUser(id); moderation.forgetUser(id); };
      leave('again-1');
      leave('again-2');
      report('again-6');
      report('again-7');
      assert.equal(moderation.isHiddenFromLobby('again-hide'), true);
      later('again-hide', 1);
      assert.equal(moderation.isHiddenFromLobby('again-hide'), false);
      leave('again-3');
      leave('again-4');
      assert.equal(moderation.isHiddenFromLobby('again-hide'), false, 'no new 72 hours for those that moved up');

      // 30 days after the first time, three new reports count again.
      rawDb().prepare("DELETE FROM reports WHERE target_key = 'room:again-hide'").run();
      later('again-hide', 30 * 24 - 72 - 1);
      for (const id of ['again-8', 'again-9', 'again-10']) report(id);
      assert.equal(moderation.isHiddenFromLobby('again-hide'), false, 'an hour too early');
      rawDb().prepare("DELETE FROM reports WHERE target_key = 'room:again-hide'").run();
      later('again-hide', 1);
      for (const id of ['again-8', 'again-9', 'again-10']) report(id);
      assert.equal(moderation.isHiddenFromLobby('again-hide'), true);
    });

    it('lets three new reports take it out again after 30 days, also when those from before still wait for a decision', () => {
      openRoom('undecided-hide', 'owner');
      const report = (id, reason) => assert.equal(moderation.fileReport(socket(oldAccount(id)), { kind: 'room', roomId: 'undecided-hide', reason }).ok, true);
      const hidden = () => moderation.isHiddenFromLobby('undecided-hide');
      for (const id of ['undecided-1', 'undecided-2', 'undecided-3']) report(id, 'spam');
      assert.equal(hidden(), true);
      later('undecided-hide', 10 * 24);
      for (const id of ['undecided-4', 'undecided-5', 'undecided-6']) report(id, 'hateful');
      assert.equal(hidden(), false, 'too early');
      later('undecided-hide', 21 * 24);
      for (const id of ['undecided-7', 'undecided-8']) report(id, 'sexual');
      assert.equal(hidden(), false, 'two new ones: those from before do not count');
      report('undecided-9', 'sexual');
      for (let time = 0; time < 2; time++) { // what it says holds for the next refresh as well
        assert.equal(hidden(), true);
        assert.deepEqual(moderation.lobbyNotice(db.getRoom('undecided-hide')).reasons, ['sexual'], 'its owner reads the reasons of the new ones');
        moderation.refresh();
      }
      later('undecided-hide', 72);
      assert.equal(hidden(), false);
      // And so a third time.
      later('undecided-hide', 28 * 24);
      for (const id of ['undecided-10', 'undecided-11', 'undecided-12']) report(id, 'spam');
      moderation.refresh();
      assert.equal(hidden(), true);
      assert.deepEqual(moderation.lobbyNotice(db.getRoom('undecided-hide')).reasons, ['spam']);
      // The operator dismisses these three. Those from before keep nothing out.
      for (const r of db.listReports({ status: 'open', limit: 200 }).filter((r) => r.target_key === 'room:undecided-hide').slice(-3)) {
        assert.equal(r.reason, 'spam');
        moderation.resolveReport(r.id, { status: 'dismissed', scope: 'report' });
      }
      assert.equal(db.openReportCount('room:undecided-hide').reports, 9);
      assert.equal(hidden(), false);
    });

    it('takes a report as a new one after the 30 days when the same person reports it again', () => {
      openRoom('renewed-hide', 'owner');
      const report = (id, reason = 'spam', note) => moderation.fileReport(socket(oldAccount(id)), { kind: 'room', roomId: 'renewed-hide', reason, note });
      const hidden = () => moderation.isHiddenFromLobby('renewed-hide');
      for (const id of ['renewed-1', 'renewed-2', 'renewed-3']) report(id);
      later('renewed-hide', 10 * 24);
      for (const id of ['renewed-4', 'renewed-5']) report(id, 'illegal', 'what I saw');
      assert.equal(report('renewed-4').duplicate, true, 'within the 30 days it is a repeat');
      later('renewed-hide', 21 * 24);

      // One who took it out before, one who reported it since then, and one more.
      assert.deepEqual([report('renewed-1'), hidden()], [{ ok: true, duplicate: false, reviewed: false }, false], 'the open ones from before do not count');
      assert.deepEqual([report('renewed-1').duplicate, report('renewed-4').duplicate, hidden()], [true, false, false], 'each counts once');
      assert.equal(report('renewed-6', 'hateful').duplicate, false);
      assert.deepEqual([hidden(), moderation.lobbyNotice(db.getRoom('renewed-hide')).reasons], [true, ['illegal', 'hateful', 'spam']]);

      const stored = db.listReports({ status: 'open', limit: 200 }).filter((r) => r.target_key === 'room:renewed-hide');
      assert.equal(stored.length, 6, 'there is one open report per person');
      assert.deepEqual(stored.slice(-3).map(({ reason, note }) => [reason, note]), [['spam', null], ['illegal', 'what I saw'], ['hateful', null]], 'these three are the newest');
    });

    it('does not count two from before with a new one after the 30 days', () => {
      openRoom('two-left', 'owner');
      const report = (id) => assert.equal(moderation.fileReport(socket(oldAccount(id)), { kind: 'room', roomId: 'two-left', reason: 'spam' }).ok, true);
      for (const id of ['left-1', 'left-2', 'left-3']) report(id);
      db.deleteUser('left-1');
      moderation.forgetUser('left-1');
      later('two-left', 31 * 24);
      report('left-4');
      assert.equal(moderation.isHiddenFromLobby('two-left'), false);
      for (const id of ['left-5', 'left-6']) report(id);
      assert.equal(moderation.isHiddenFromLobby('two-left'), true);
    });

    // What ended it does not matter: three others could else take it out right
    // after the operator has looked at it.
    const waysBack = {
      'the operator has dismissed the reports': (id) => {
        const [open] = db.listReports({ status: 'open', limit: 200 }).filter((r) => r.target_key === `room:${id}`);
        moderation.resolveReport(open.id, { status: 'dismissed' });
      },
      'somebody who reported it has deleted the account': (id) => {
        db.deleteUser(`${id}-1`);
        moderation.forgetUser(`${id}-1`);
      },
      'somebody who reported it is banned': (id) => moderation.banUser(`${id}-1`),
    };
    for (const [n, [why, bringBack]] of Object.entries(waysBack).entries()) {
      it(`leaves a channel in the lobby once it is back because ${why}`, () => {
        const id = `back-${n}`;
        openRoom(id, 'owner');
        const report = (who) => assert.equal(moderation.fileReport(socket(oldAccount(`${id}-${who}`)), { kind: 'room', roomId: id, reason: 'spam' }).ok, true);
        for (const who of [1, 2, 3]) report(who);
        later(id, 2);
        assert.equal(moderation.isHiddenFromLobby(id), true);
        bringBack(id);
        assert.equal(moderation.isHiddenFromLobby(id), false);
        for (const who of [4, 5, 6]) report(who);
        assert.equal(moderation.isHiddenFromLobby(id), false, 'three others, within the 72 hours');
        later(id, 71);
        assert.equal(moderation.isHiddenFromLobby(id), false, 'and after them');
        assert.ok(db.openReportCount(`room:${id}`).reports >= 3, 'the operator has their reports');

        rawDb().prepare('DELETE FROM reports WHERE target_key = ?').run(`room:${id}`);
        later(id, 30 * 24 - 73);
        for (const who of [7, 8, 9]) report(who);
        assert.equal(moderation.isHiddenFromLobby(id), true, 'once the 30 days are over');
      });
    }

    it('keeps a channel hidden when the time cannot be noted', (t) => {
      openRoom('unnoted-hide', 'owner');
      t.mock.method(db, 'noteHidByReports', () => { throw new Error('database is locked'); });
      for (const id of ['unnoted-1', 'unnoted-2', 'unnoted-3']) {
        moderation.fileReport(socket(oldAccount(id)), { kind: 'room', roomId: 'unnoted-hide', reason: 'spam' });
      }
      assert.equal(moderation.isHiddenFromLobby('unnoted-hide'), true);
      assert.equal(db.roomsHidByReports().has('unnoted-hide'), false);
      t.mock.restoreAll();
      moderation.refresh();
      assert.equal(db.roomsHidByReports().has('unnoted-hide'), true, 'the next refresh does it');
    });

    it('does not start the 72 hours again when a reporter says that it breaks the law', () => {
      openRoom('law-hide', 'owner');
      const people = ['law-r1', 'law-r2', 'law-r3'].map(oldAccount);
      const report = (reason) => people.map((user) => moderation.fileReport(socket(user), { kind: 'room', roomId: 'law-hide', reason }).ok);
      assert.deepEqual(report('spam'), [true, true, true]);
      later('law-hide', 71);
      assert.deepEqual(report('illegal'), [true, true, true]);
      assert.equal(moderation.isHiddenFromLobby('law-hide'), true);
      later('law-hide', 1);
      assert.equal(moderation.isHiddenFromLobby('law-hide'), false);
    });

    it('shows the channel again once the operator decides', () => {
      const [open] = db.listReports({ status: 'open', limit: 200 }).filter((r) => r.target_key === 'room:hide-me');
      assert.equal(moderation.resolveReport(open.id, { status: 'dismissed' }), 9);
      assert.equal(moderation.isHiddenFromLobby('hide-me'), false);
      assert.equal(reportRow(open.id).status, 'dismissed');
    });

    it('does not let the same people hide it again in the 30 days after a dismissal', () => {
      const report = (id, reason = 'hateful') => moderation.fileReport(socket(oldAccount(id)), { kind: 'room', roomId: 'hide-me', reason });
      const same = ['hide-1', 'hide-2', 'hide-3'];
      // They hear that it was looked at, so they can name what else is wrong.
      for (const id of same) assert.deepEqual(report(id), { ok: true, duplicate: true, reviewed: true }, id);
      assert.equal(db.openReportCount('room:hide-me').reports, 0, 'nothing was stored');
      // That reaches the operator, but the channel stays in the lobby.
      for (const id of same) assert.deepEqual(report(id, 'spam'), { ok: true, duplicate: false, reviewed: false }, id);
      assert.deepEqual(db.openReportCount('room:hide-me'), { reports: 3, reporters: 3 });
      assert.equal(moderation.isHiddenFromLobby('hide-me'), false);
      // Others count as before, and so do they once the time is over. (That
      // reports may hide the channel only once in 30 days is not the point here.)
      mayHideAgain('hide-me');
      for (const id of ['dina', 'emil']) report(id);
      assert.equal(moderation.isHiddenFromLobby('hide-me'), false, 'two others');
      report('finn');
      assert.equal(moderation.isHiddenFromLobby('hide-me'), true, 'three others');
      rawDb().prepare("DELETE FROM reports WHERE reason = 'hateful' AND target_key = 'room:hide-me' AND status = 'open'").run();
      moderation.refresh();
      assert.equal(moderation.isHiddenFromLobby('hide-me'), false);
      mayHideAgain('hide-me');
      moderation.refresh();
      assert.equal(moderation.isHiddenFromLobby('hide-me'), false, 'the time is not over');
      rawDb().prepare("UPDATE report_dismissals SET until = unixepoch() - 1 WHERE target_key = 'room:hide-me'").run();
      moderation.refresh();
      assert.equal(moderation.isHiddenFromLobby('hide-me'), true);
    });

    it('does not count an account whose reports about three channels were dismissed', () => {
      const people = ['wolf-1', 'wolf-2', 'wolf-3'];
      const all = (roomId, kind = 'room') => people.map((id) => (kind === 'room'
        ? moderation.fileReport(socket(oldAccount(id)), { kind, roomId, reason: 'spam' })
        : moderation.fileReport(socket(oldAccount(id), { roomId }), { kind, trackId: 'wolf-song', reason: 'spam' })));
      const dismiss = (key) => {
        const [open] = db.listReports({ status: 'open', limit: 200 }).filter((r) => r.target_key === key);
        moderation.resolveReport(open.id, { status: 'dismissed' });
      };
      for (const n of [1, 2, 3, 4]) openRoom(`wolf-${n}`, 'owner', [track('wolf-song', 'zed')]);
      all('wolf-1', 'track');
      dismiss('track:wolf-1:vid-wolf-song');
      for (const n of [1, 2]) {
        all(`wolf-${n}`);
        dismiss(`room:wolf-${n}`);
      }
      all('wolf-3');
      assert.equal(moderation.isHiddenFromLobby('wolf-3'), true, 'two channels, and a song, which is no channel');
      all('wolf-4');
      dismiss('room:wolf-4');
      assert.equal(moderation.isHiddenFromLobby('wolf-3'), false, 'the third one also ends what they hid before');
      assert.equal(db.openReportCount('room:wolf-3').reports, 3, 'the operator still has their reports');
      mayHideAgain('wolf-3');
      moderation.refresh();
      assert.equal(moderation.isHiddenFromLobby('wolf-3'), false);
      rawDb().prepare("UPDATE report_dismissals SET until = unixepoch() - 1 WHERE target_key = 'room:wolf-1'").run();
      moderation.refresh();
      assert.equal(moderation.isHiddenFromLobby('wolf-3'), true, 'the first was more than 30 days ago');
    });

    it('does not count the reports of a banned person toward hiding a channel', () => {
      openRoom('brigade', 'owner');
      for (const id of ['br-1', 'br-2', 'br-3']) {
        moderation.fileReport(socket(oldAccount(id)), { kind: 'room', roomId: 'brigade', reason: 'spam' });
      }
      assert.equal(moderation.isHiddenFromLobby('brigade'), true);
      moderation.banUser('br-2');
      assert.equal(moderation.isHiddenFromLobby('brigade'), false);
      mayHideAgain('brigade');
      moderation.refresh();
      assert.equal(moderation.isHiddenFromLobby('brigade'), false);
      moderation.unbanUser('br-2');
      assert.equal(moderation.isHiddenFromLobby('brigade'), true);
    });
  });
});
