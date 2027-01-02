// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// How long each kind of data stays in the database. What YouTube or Apple told
// us goes after 13 days, wherever it is: with the clean-up once a day and the
// backups, it is gone within the 30 days YouTube allows. What is our own stays
// for the 28 days the privacy policy names. For the titles see
// title-age.test.js, for the other periods moderation-db.test.js.

require('./helpers/no-network');
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Database = require('better-sqlite3');
const { inspect } = require('node:util');
const { makeWorkDir, waitFor } = require('./helpers/server');
const logger = require('../logger');

const DAY_S = 24 * 60 * 60;
const OWNER = { id: 'owner-sub', email: 'owner@example.test', name: 'Room Owner', picture: '' };
const ACCOUNT = { id: 'viewer-sub', name: 'Viewer' };
const videoId = (n) => `vid${String(n).padStart(8, '0')}`;
const secondsAgo = (days) => Math.floor(Date.now() / 1000 - days * DAY_S);

// Just within the period, and just past it.
const [TOLD, TOLD_TOO_LONG_AGO] = [12.9, 13.1];
const [OURS, OURS_TOO_LONG_AGO] = [27.9, 28.1];

describe('after the daily clean-up', () => {
  const cwd = process.cwd();
  let dir;
  let db;
  let dbAsync;
  let raw; // a second connection: db.js exposes no SQL
  let Room;
  let programmes;

  before(() => {
    dir = makeWorkDir();
    process.chdir(dir); // db.js and the worker open ./cuevote.db
    db = require('../db');
    dbAsync = require('../db-async');
    Room = require('../Room');
    programmes = require('../programme');
    raw = new Database('cuevote.db');
    db.upsertUser(OWNER);
  });

  beforeEach(() => raw.exec('DELETE FROM rooms; DELETE FROM search_cache; DELETE FROM related_videos_cache; DELETE FROM videos; DELETE FROM reports'));

  after(() => {
    dbAsync.shutdown();
    raw.close();
    process.chdir(cwd);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function newRoom(id, fields = {}) {
    db.createRoom({ id, name: id, description: 'test', owner_id: OWNER.id, color: 'red', is_public: 1, password: null, ...fields });
    return id;
  }
  const count = (sql, ...args) => raw.prepare(sql).pluck().get(...args);
  const has = (sql, ...args) => count(sql, ...args) > 0;

  // Each writes one thing that is `days` old, and says whether it is still there.
  const what = {
    'a title in the videos table': (id, days) => {
      raw.prepare("INSERT INTO videos (id, title, artist, thumbnail, duration, fetched_at, checked) VALUES (?, 'Song', 'Artist', 'https://i.ytimg.com/x.jpg', 200, ?, 1)").run(id, secondsAgo(days));
      return () => has('SELECT COUNT(*) FROM videos WHERE id = ? AND COALESCE(title, artist, thumbnail, duration) IS NOT NULL', id);
    },
    'what a search found': (id, days) => {
      db.cacheSearchTerm(id, videoId(1));
      raw.prepare('UPDATE search_cache SET created_at = ? WHERE term = ?').run(secondsAgo(days), id);
      return () => has('SELECT COUNT(*) FROM search_cache WHERE term = ?', id);
    },
    'the videos similar to one': (id, days) => {
      raw.prepare("INSERT INTO related_videos_cache (source_video_id, data, fetched_at) VALUES (?, '[]', ?)").run(id, secondsAgo(days));
      return () => has('SELECT COUNT(*) FROM related_videos_cache WHERE source_video_id = ?', id);
    },
    'the title in the lobby': (id, days) => {
      db.updateLobbyPreview(newRoom(id), { title: 'Song', artist: 'Artist', thumbnail: 'https://i.ytimg.com/x.jpg', fetched_at: secondsAgo(days) });
      return () => !!db.getRoom(id).lobby_preview;
    },
    'the title in a report': (id, days) => {
      raw.prepare("INSERT INTO reports (kind, reason, target_key, video_id, video_title, video_title_at, reporter) VALUES ('track', 'sexual', ?, ?, 'Song', ?, 'somebody')").run(id, id, secondsAgo(days));
      return () => has('SELECT COUNT(*) FROM reports WHERE target_key = ? AND video_title IS NOT NULL', id);
    },
    'the title in a saved channel': (id, days) => {
      const state = { queue: [{ id: 'q1', videoId: videoId(1), title: 'Song', fetched_at: secondsAgo(days) }] };
      raw.prepare('INSERT INTO room_state (room_id, state_json) VALUES (?, ?)').run(newRoom(id), JSON.stringify(state));
      return () => has("SELECT COUNT(*) FROM room_state WHERE room_id = ? AND json_extract(state_json, '$.queue[0].title') IS NOT NULL", id);
    },
    'the lengths and the country of a programme': (id, days) => {
      newRoom(id, { is_public: 0 });
      db.saveRoomProgramme(programmes.programmeToRow(id, {
        id: `p-${id}`, title: 'Block', startsAt: secondsAgo(days) * 1000, items: [{ videoId: videoId(1), start: 0, end: null }], lengths: [200], endedAt: null, region: 'nl',
      }));
      return () => has('SELECT COUNT(*) FROM room_programmes WHERE room_id = ? AND (lengths_json IS NOT NULL OR region IS NOT NULL)', id);
    },
  };

  // db.js and the worker behind db-async.js each have a clean-up.
  for (const [where, cleanUp] of [
    ['db.js', async () => db.runDailyCleanup()],
    ['the worker', async () => {
      // The saved channels come last.
      newRoom('last');
      raw.prepare('INSERT INTO room_state (room_id, state_json, saved_at) VALUES (?, ?, 0)').run('last', JSON.stringify({ queue: [{ videoId: videoId(1), title: 'Song' }] }));
      dbAsync.runDailyCleanup();
      await waitFor(() => has("SELECT COUNT(*) FROM room_state WHERE room_id = 'last' AND state_json NOT LIKE '%Song%'"), { what: 'the clean-up' });
    }],
  ]) {
    describe(`in ${where}`, () => {
      it('nothing that YouTube or Apple told us is older than 13 days', async () => {
        const there = Object.entries(what).map(([name, write], n) => [
          name, write(`recent-${n}`, TOLD), write(`old-${n}`, TOLD_TOO_LONG_AGO),
        ]);
        assert.deepEqual(there.map(([name, recent, old]) => [name, recent(), old()]), there.map(([name]) => [name, true, true]));
        await cleanUp();
        assert.deepEqual(there.map(([name, recent, old]) => [name, recent(), old()]), there.map(([name]) => [name, true, false]));
      });

      it('what is our own is there for 28 days: a suggestion that waits, and an empty channel with a programme', async () => {
        // A day less here: whatever would be too old by the next clean-up goes now.
        const waits = (n, days) => ({ id: `w${n}`, videoId: videoId(n), title: null, suggestedAt: secondsAgo(days) * 1000, suggestedBy: ACCOUNT.id });
        raw.prepare('INSERT INTO room_state (room_id, state_json) VALUES (?, ?)')
          .run(newRoom('waiting'), JSON.stringify({ pendingSuggestions: [waits(1, OURS - 1), waits(2, OURS_TOO_LONG_AGO - 1)] }));
        for (const [id, days] of [['planned', OURS], ['forgotten', OURS_TOO_LONG_AGO]]) {
          what['the lengths and the country of a programme'](id, days);
          raw.prepare('UPDATE rooms SET created_at = 0, last_active_at = 0 WHERE id = ?').run(id);
        }
        // What was played is part of the library for as long as it has the song.
        raw.prepare('INSERT INTO videos (id) VALUES (?)').run(videoId(3));
        raw.prepare('INSERT INTO room_history (room_id, video_id, played_at) VALUES (?, ?, ?)').run(newRoom('library'), videoId(3), secondsAgo(400));

        await cleanUp();
        const { pendingSuggestions } = JSON.parse(count("SELECT state_json FROM room_state WHERE room_id = 'waiting'"));
        assert.deepEqual(pendingSuggestions.map((track) => track.id), ['w1']);
        assert.deepEqual(['planned', 'forgotten'].map((id) => !!db.getRoom(id)), [true, false]);
        assert.deepEqual(db.getRoomHistory('library').map((track) => track.videoId), [videoId(3)]);
      });
    });
  }

  it('a channel fixes the lengths of a block only as long as the clean-up keeps them', () => {
    assert.equal(programmes.KEEP_MS, 13 * DAY_S * 1000);
  });

  // The clean-up may be up to a day late.
  it('what was found for a song is not shown either once it is too old', async () => {
    const row = db.getRoom(newRoom('similar'));
    const room = new Room(row.id, row.name, null, row);
    try {
      for (const n of [1, 2]) db.upsertVideo({ id: videoId(n), title: `Song ${n}`, artist: 'Artist', thumbnail: '', duration: 200, category_id: '10', language: null });
      db.saveRelatedVideos(videoId(1), [{ videoId: videoId(2), title: 'Song 2', artist: 'Artist', thumbnail: '' }]);
      const answers = [];
      for (const days of [TOLD, TOLD_TOO_LONG_AGO]) {
        raw.prepare('UPDATE related_videos_cache SET fetched_at = ?').run(secondsAgo(days));
        await room.handleFetchSuggestions({ user: ACCOUNT, send: (data) => answers.push(JSON.parse(data).type) }, { videoId: videoId(1) });
      }
      assert.deepEqual(answers, ['SUGGESTION_RESULT', 'error'], 'without a key it cannot ask YouTube anew');
    } finally {
      room.destroy();
    }
  });

  // Nothing cleans the log, and it is kept for longer.
  it('there is no title and no channel name in the log either', async (t) => {
    const lines = [];
    for (const level of ['debug', 'info', 'warn', 'error']) t.mock.method(logger, level, (...parts) => lines.push(inspect(parts)));
    const item = (id) => ({
      id, snippet: { title: 'Sometitle', channelTitle: 'Somechannel', categoryId: '10', liveBroadcastContent: 'none', thumbnails: { medium: { url: 'https://i.ytimg.com/vi/x/mqdefault.jpg' } } },
      contentDetails: { duration: 'PT3M' }, status: { embeddable: true },
    });
    t.mock.method(globalThis, 'fetch', async (url) => {
      const { pathname, searchParams } = new URL(url);
      const items = pathname.endsWith('/search') ? [{ ...item(), id: { videoId: videoId(9) } }] : searchParams.get('id').split(',').map(item);
      return { ok: true, status: 200, json: async () => ({ items }) };
    });

    const row = db.getRoom(newRoom('logged'));
    const room = new Room(row.id, row.name, 'test-key', row);
    const ws = { readyState: 1, user: OWNER, bufferedAmount: 0, send() {} };
    try {
      // The search for similar videos takes the name of the channel, or else the title.
      for (const [n, artist] of [[1, 'Somechannel'], [2, 'Unknown Artist']]) {
        db.upsertVideo({ id: videoId(n), title: 'Sometitle', artist, thumbnail: '', duration: 200, category_id: '10', language: null });
        await room.handleFetchSuggestions(ws, { videoId: videoId(n) });
      }
      // The review lets this one through: it was accepted before.
      Object.assign(room.state, { suggestionMode: 'manual', autoApproveKnown: true, ownerBypass: false });
      room.knownVideos.add(videoId(3));
      await room.handleSuggestSong(ws, { query: `https://youtu.be/${videoId(3)}` });
      assert.equal(room.state.currentTrack.title, 'Sometitle');
    } finally {
      room.destroy();
    }
    for (const n of [1, 2, 3]) assert.ok(lines.some((line) => line.includes(videoId(n))), `a line about ${videoId(n)}`);
    assert.deepEqual(lines.filter((line) => /Sometitle|Somechannel/.test(line)), []);
  });
});
