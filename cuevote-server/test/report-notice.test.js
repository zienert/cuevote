// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// The message to the operator when somebody reports the same thing again as
// breaking the law. In a file of its own: after one message the next waits for
// a minute, and this one has to be the first.

const { it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const { makeWorkDir, waitFor } = require('./helpers/server');

const cwd = process.cwd();
const heard = [];
let dir;
let db;
let hook;
let moderation;

before(async () => {
  dir = makeWorkDir();
  process.chdir(dir); // db.js opens ./cuevote.db
  db = require('../db');
  moderation = require('../moderation');
  hook = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => { heard.push(JSON.parse(body)); res.end('ok'); });
  });
  await new Promise((resolve) => hook.listen(0, '127.0.0.1', resolve));
});

after(() => {
  delete process.env.REPORT_WEBHOOK_URL;
  hook.close();
  process.chdir(cwd);
  fs.rmSync(dir, { recursive: true, force: true });
});

it('names the report, what it says now and what it said before', async () => {
  db.upsertUser({ id: 'owner', email: 'owner@example.test', name: 'Person owner', picture: '' });
  db.createRoom({ id: 'noisy', name: 'Noisy', description: '', owner_id: 'owner', color: 'x', is_public: 1, password: null });
  const ws = { user: { id: 'guest:one', isGuest: true } };
  const report = (reason) => moderation.fileReport(ws, { kind: 'room', roomId: 'noisy', reason, note: 'their words' });
  report('spam');
  process.env.REPORT_WEBHOOK_URL = `http://127.0.0.1:${hook.address().port}/hook`;
  report('hateful'); // a repeat tells nobody
  assert.deepEqual(report('illegal'), { ok: true, duplicate: false, reviewed: false });
  await waitFor(() => heard.length > 0, { what: 'the message' });
  const [{ id }] = db.listReports();
  assert.deepEqual(heard, [{
    event: 'report',
    id,
    kind: 'room',
    reason: 'illegal',
    replaces: 'spam',
    openReports: 1,
    hiddenFromLobby: false,
    text: `CueVote: report #${id} (room) now says: breaks the law. It said spam before. Open reports on this target: 1.`,
  }]);
});
