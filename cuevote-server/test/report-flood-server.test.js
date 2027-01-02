// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// A script with fresh guest ids can file any number of reports. The real
// server (helpers/server.js) with as many open ones as it keeps from guests
// and new accounts: it refuses more, tells the operator once, still hears
// older accounts, and is back to normal after the operator cleared them.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const Database = require('better-sqlite3');
const { makeWorkDir, startServer, connect, request, waitFor } = require('./helpers/server');

const ADMIN_TOKEN = 'a'.repeat(32);
const CAP = 2000; // moderation.js REPORT_CAPS.unverified
const session = 'known'.padEnd(64, '0');

const freePort = () => new Promise((resolve, reject) => {
  const probe = net.createServer();
  probe.once('error', reject);
  probe.listen(0, '127.0.0.1', () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});

describe('a flood of reports', () => {
  let dir;
  let server;
  let hook;
  let adminPort;
  const heard = [];
  const sockets = [];

  const open = async () => {
    const ws = await connect(server.port, { ip: '192.0.2.10' });
    sockets.push(ws);
    return ws;
  };
  const guest = async () => {
    const ws = await open();
    await request(ws, { type: 'GUEST_SESSION', payload: {} }, (m) => m.type === 'GUEST_SESSION_OK');
    return ws;
  };
  const report = (ws) => request(
    ws,
    { type: 'REPORT', payload: { kind: 'room', roomId: 'target', reason: 'hateful' } },
    (m) => m.type === 'REPORT_RECEIVED' || m.type === 'error',
  );
  const admin = async (method, route, body) => {
    const res = await fetch(`http://127.0.0.1:${adminPort}${route}`, {
      method,
      headers: { Authorization: `Bearer ${ADMIN_TOKEN}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: await res.json() };
  };

  before(async () => {
    dir = makeWorkDir();
    const cwd = process.cwd();
    process.chdir(dir); // db.js opens ./cuevote.db
    const db = require('../db');
    process.chdir(cwd);
    for (const id of ['host', 'known']) db.upsertUser({ id, email: `${id}@example.test`, name: `Person ${id}`, picture: '' });
    db.createSession(session, 'known', Math.floor(Date.now() / 1000) + 3600);
    db.createRoom({ id: 'target', name: 'Target', description: '', owner_id: 'host', color: 'x', is_public: 1, password: null });
    const raw = new Database(path.join(dir, 'cuevote.db'));
    raw.prepare('UPDATE users SET created_at = unixepoch() - 8 * 86400').run();
    const insert = raw.prepare("INSERT INTO reports (kind, reason, target_key, reporter, reporter_is_guest) VALUES ('track', 'spam', ?, ?, 1)");
    raw.transaction(() => { for (let i = 0; i < CAP; i++) insert.run(`track:x:${i}`, `hash-${i}`); })();
    raw.close();

    hook = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => { heard.push(JSON.parse(body)); res.end('ok'); });
    });
    await new Promise((resolve) => hook.listen(0, '127.0.0.1', resolve));
    adminPort = await freePort();
    server = await startServer({ cwd: dir, env: { ADMIN_TOKEN, ADMIN_PORT: String(adminPort), REPORT_WEBHOOK_URL: `http://127.0.0.1:${hook.address().port}/hook` } });
  });

  after(async () => {
    for (const ws of sockets) ws.terminate();
    if (server) await server.stop();
    if (hook) hook.close();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('turns guests away with an address to write to, and tells the operator once', async () => {
    const [one, two] = [await guest(), await guest()];
    const refused = await report(one);
    assert.equal(refused.code, 'REPORTS_FULL');
    assert.match(refused.message, /abuse@cuevote\.com/);
    assert.equal((await report(two)).code, 'REPORTS_FULL');
    await waitFor(() => heard.length > 0, { what: 'the message to the operator' });
    assert.deepEqual(heard, [{
      event: 'reports_full',
      openUnverified: CAP,
      text: 'CueVote: 2000 reports from guests and new accounts are open. The server takes no more reports from guests and new accounts until you decide some.',
    }]);
    const said = (l) => typeof l.msg === 'string' && l.msg.includes('further ones are refused');
    await waitFor(() => server.logLines().some(said), { what: 'the log line' });
    assert.equal(server.logLines().filter(said).length, 1);
  });

  it('still hears an account older than a week, and shows its report first', async () => {
    const ws = await open();
    await request(ws, { type: 'RESUME_SESSION', payload: { token: session } }, (m) => m.type === 'LOGIN_SUCCESS');
    assert.equal((await report(ws)).type, 'REPORT_RECEIVED');
    const { json } = await admin('GET', '/admin/reports?limit=1');
    assert.equal(json.reports[0].room_id, 'target');
    assert.deepEqual([json.total, json.unverified], [CAP + 1, CAP]);
    assert.equal((await admin('GET', `/admin/reports?limit=200&offset=${CAP}`)).json.reports.length, 1);
  });

  it('takes guests\' reports again once the operator cleared the flood', async () => {
    assert.equal((await fetch(`http://127.0.0.1:${adminPort}/admin/reports/dismiss-unverified`, { method: 'POST' })).status, 401);
    assert.deepEqual((await admin('POST', '/admin/reports/dismiss-unverified', { resolution: 'flood' })).json, { ok: true, dismissed: CAP });
    assert.deepEqual((await admin('GET', '/admin/reports')).json.reports.map((r) => r.room_id), ['target'], 'the older account\'s report stays');
    assert.equal((await report(await guest())).type, 'REPORT_RECEIVED');
  });
});
