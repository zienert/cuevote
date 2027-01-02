// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// The picture of a video has the shape of the video, 16:9. YouTube also has
// larger ones that are 4:3 with black bars, and nobody may cut those off.

require('./helpers/no-network');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { thumbnailOf } = require('../video-rules');
const programmes = require('../programme');
const { makeWorkDir } = require('./helpers/server');

const OWNER = { id: 'owner-sub', email: 'owner@example.test', name: 'Room Owner', picture: '' };
const ID = 'vid00000001';
const FILES = { default: 'default', medium: 'mqdefault', high: 'hqdefault', standard: 'sddefault', maxres: 'maxresdefault' };
const addressOf = (size, id = ID) => `https://i.ytimg.com/vi/${id}/${FILES[size]}.jpg`;
const picturesOf = (id, sizes = Object.keys(FILES)) => Object.fromEntries(sizes.map((size) => [size, { url: addressOf(size, id) }]));

describe('the picture of a video', () => {
  const cwd = process.cwd();
  const realFetch = globalThis.fetch;
  let dir;
  let db;
  let dbAsync;
  let room;

  before(() => {
    dir = makeWorkDir();
    process.chdir(dir); // db.js and the worker open ./cuevote.db
    db = require('../db');
    dbAsync = require('../db-async');
    const Room = require('../Room');
    db.upsertUser(OWNER);
    db.createRoom({ id: 'pictures', name: 'pictures', description: 'test', owner_id: OWNER.id, color: 'red', is_public: 1, password: null });
    const row = db.getRoom('pictures');
    room = new Room(row.id, row.name, 'test-key', row);
    // YouTube has every size of every video.
    const snippet = (id) => ({ title: `Song ${id}`, channelTitle: 'Artist', categoryId: '10', liveBroadcastContent: 'none', thumbnails: picturesOf(id) });
    globalThis.fetch = async (url) => {
      const { pathname, searchParams } = new URL(url);
      const items = pathname.endsWith('/search')
        ? [{ id: { videoId: 'related0001' }, snippet: snippet('related0001') }]
        : searchParams.get('id').split(',').map((id) => ({ id, status: { embeddable: true }, contentDetails: { duration: 'PT3M' }, snippet: snippet(id) }));
      return { ok: true, status: 200, json: async () => ({ items }) };
    };
  });

  after(() => {
    globalThis.fetch = realFetch;
    room.destroy();
    dbAsync.shutdown();
    process.chdir(cwd);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('is the 16:9 one, and another only where YouTube has none', () => {
    const chosen = (...sizes) => thumbnailOf({ thumbnails: picturesOf(ID, sizes) });
    assert.equal(chosen('default', 'medium', 'high', 'standard', 'maxres'), addressOf('medium'));
    assert.equal(chosen('default', 'high'), addressOf('high'));
    assert.equal(chosen('default'), addressOf('default'));
    for (const snippet of [{ thumbnails: {} }, {}, undefined]) assert.equal(thumbnailOf(snippet), undefined);
  });

  it('is the 16:9 one wherever a video comes in', async () => {
    const sent = [];
    const ws = { readyState: 1, user: { ...OWNER }, bufferedAmount: 0, send: (data) => sent.push(JSON.parse(data)) };
    await room.handleSuggestSong(ws, { query: `https://youtu.be/${ID}` });
    assert.equal(room.state.currentTrack.thumbnail, addressOf('medium'), 'a suggestion');
    assert.equal(db.getVideo(ID).thumbnail, addressOf('medium'), 'and what is kept of it');

    const found = await room.checkVideoAvailability(['vid00000002']);
    assert.equal(found.get('vid00000002').thumbnail, addressOf('medium', 'vid00000002'), 'a check');
    assert.equal(db.getVideo('vid00000002').thumbnail, addressOf('medium', 'vid00000002'));

    sent.length = 0;
    await room.handleFetchSuggestions(ws, { videoId: ID });
    assert.deepEqual(sent[0].payload.suggestions.map((video) => video.thumbnail), [addressOf('medium', 'related0001')], 'what goes with a song');

    const item = { id: ID, snippet: { thumbnails: picturesOf(ID) }, contentDetails: { duration: 'PT3M' } };
    assert.equal(programmes.readCheck(item, 'nl').thumbnail, addressOf('medium'), 'a programme');
    assert.equal(programmes.readCheck({ ...item, snippet: {} }, 'nl').thumbnail, null);
  });
});
