// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Preloaded into the server under test (node --require, see server.js).
// Appends a line per bcrypt call to the file named by CUEVOTE_TEST_BCRYPT_LOG
// ('compare' when one starts, 'compare:done' when its promise settles), so a
// test can tell whether an attempt reached bcrypt at all. Keeps the server off
// the network (a stand-in on 127.0.0.1 is the test's own), and keeps its daily
// backup (written next to the source, not into the test's directory) from
// running.
//
// With CUEVOTE_TEST_YOUTUBE_LOG set, a made-up YouTube Data API answers instead
// of no network at all, and each call adds a line to that file: 'search' or
// 'videos'. A search for "x" finds one video, whose id is made from "x". With
// CUEVOTE_TEST_YOUTUBE_SEARCH_POT set, searches past that many in this process
// are answered with quotaExceeded, as YouTube does once its pot is spent.

const fs = require('node:fs');
const net = require('node:net');
const bcrypt = require('bcryptjs');
const backupScheduler = require('../../backup_scheduler');

backupScheduler.start = () => {};

// index.js listens on every interface. A server under test answers on
// loopback only, so nobody else on the network can reach it.
const listen = net.Server.prototype.listen;
net.Server.prototype.listen = function loopbackOnly(...args) {
  if (args[1] === '0.0.0.0') args[1] = '127.0.0.1';
  return listen.apply(this, args);
};

const logFile = process.env.CUEVOTE_TEST_BCRYPT_LOG;
const record = (line) => {
  if (logFile) fs.appendFileSync(logFile, `${line}\n`);
};

for (const name of ['compare', 'compareSync', 'hash', 'hashSync']) {
  const original = bcrypt[name];
  bcrypt[name] = function probe(...args) {
    record(name);
    const result = original.apply(this, args);
    if (result && typeof result.then === 'function') {
      result.then(() => record(`${name}:done`), () => record(`${name}:done`));
    }
    return result;
  };
}

const youtubeLog = process.env.CUEVOTE_TEST_YOUTUBE_LOG;
const searchPot = process.env.CUEVOTE_TEST_YOUTUBE_SEARCH_POT === undefined ? Infinity : Number(process.env.CUEVOTE_TEST_YOUTUBE_SEARCH_POT);
let searchesAnswered = 0;

// An 11-character video id for a search term, the same every time.
const videoIdFor = (term) => require('node:crypto').createHash('sha256').update(term).digest('base64url').slice(0, 11);

const answer = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });

function fakeYouTube(url) {
  const { pathname, searchParams } = new URL(url);
  if (pathname === '/youtube/v3/search') {
    fs.appendFileSync(youtubeLog, 'search\n');
    if (++searchesAnswered > searchPot) {
      const body = { error: { code: 403, message: 'quota', errors: [{ domain: 'youtube.quota', reason: 'quotaExceeded' }] } };
      return { ok: false, status: 403, json: async () => body, text: async () => JSON.stringify(body) };
    }
    const q = searchParams.get('q');
    return answer({
      items: [{ id: { videoId: videoIdFor(q) }, snippet: { title: q, channelTitle: 'Artist', liveBroadcastContent: 'none', thumbnails: {} } }],
    });
  }
  if (pathname === '/youtube/v3/videos') {
    fs.appendFileSync(youtubeLog, 'videos\n');
    return answer({
      items: searchParams.get('id').split(',').map((id) => ({
        id,
        status: { embeddable: true, privacyStatus: 'public', uploadStatus: 'processed' },
        snippet: { title: `Video ${id}`, channelTitle: 'Artist', categoryId: '10', liveBroadcastContent: 'none', thumbnails: {} },
        contentDetails: { duration: 'PT3M' },
      })),
    });
  }
  return null;
}

const realFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  if (new URL(String(url)).hostname === '127.0.0.1') return realFetch(url, options);
  if (youtubeLog && String(url).startsWith('https://www.googleapis.com/youtube/v3/')) {
    const reply = fakeYouTube(String(url));
    if (reply) return reply;
  }
  throw new Error(`No network in tests: ${url}`);
};
