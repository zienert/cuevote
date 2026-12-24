// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Preloaded after server-probe.js (startServer's `preload`). The server under
// test asks YouTube, or Google who signs in, and waits until the test answers,
// so the test can act while the server waits, as a slow answer leaves time to. Every question is
// appended to calls.log in CUEVOTE_TEST_FETCH_DIR as { n, url }, its answer
// is the JSON body the test writes to answer-<n>.json there (answerHeld in
// server.js), and { n, answered: true } follows once the server has it.
// Every other request still fails, as in server-probe.js.

const fs = require('node:fs');
const path = require('node:path');

const HELD = ['https://www.googleapis.com/youtube/', 'https://oauth2.googleapis.com/tokeninfo', 'https://www.googleapis.com/oauth2/'];
const dir = process.env.CUEVOTE_TEST_FETCH_DIR;
const log = (entry) => fs.appendFileSync(path.join(dir, 'calls.log'), `${JSON.stringify(entry)}\n`);
let asked = 0;

globalThis.fetch = async (url) => {
  const href = String(url);
  if (!dir || !HELD.some((start) => href.startsWith(start))) throw new Error(`No network in tests: ${href}`);
  const n = ++asked;
  log({ n, url: href });
  const file = path.join(dir, `answer-${n}.json`);
  while (!fs.existsSync(file)) await new Promise((resolve) => setTimeout(resolve, 10));
  const body = JSON.parse(fs.readFileSync(file, 'utf8'));
  log({ n, answered: true });
  return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
};
