// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// The proof of a consent to YouTube or Apple: what the server keeps, what it
// does not, and for how long (consent-proofs.js, migrations/020).

require('./helpers/no-network');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { makeWorkDir, startServer, connect, request } = require('./helpers/server');
const { purgeConsents, CONSENT_KEEP_DAYS } = require('../cleanup-helpers');
const { createConsentProofs } = require('../consent-proofs');

const DAY_S = 24 * 60 * 60;
const VERSION = '2026-01-02';
const unixNow = () => Math.floor(Date.now() / 1000);
/** A consent of just now, with a number of its own. */
const consent = (more) => ({ id: randomUUID(), to: 'youtube', version: VERSION, givenAgo: 0, ...more });

describe('the proof of a consent', () => {
  let dir;
  let server;
  let raw;
  const sockets = [];

  before(async () => {
    dir = makeWorkDir();
    server = await startServer({ cwd: dir });
    raw = new Database(path.join(dir, 'cuevote.db'));
  });

  after(async () => {
    sockets.forEach((ws) => ws.terminate());
    raw?.close();
    await server?.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const open = async () => {
    const ws = await connect(server.port);
    sockets.push(ws);
    return ws;
  };
  const kept = (id) => (m) => m.type === 'CONSENT_KEPT' && m.payload.id === id;
  const tell = (ws, payload) => request(ws, { type: 'CONSENT', payload }, kept(payload.id));
  const row = (id) => raw.prepare('SELECT * FROM consents WHERE id = ?').get(id);
  const count = () => raw.prepare('SELECT COUNT(*) FROM consents').pluck().get();
  /** Sends something, and proves with the answer to a second message that it was passed over. */
  const isPassedOver = async (ws, payload) => {
    const answers = [];
    const listen = (data) => answers.push(JSON.parse(data));
    ws.on('message', listen);
    ws.send(JSON.stringify({ type: 'CONSENT', payload }));
    await request(ws, { type: 'PING' }, (m) => m.type === 'PONG');
    ws.off('message', listen);
    return !answers.some((m) => m.type === 'CONSENT_KEPT' || m.type === 'error');
  };
  const isAbout = (time, expected) => assert.ok(Math.abs(time - expected) <= 2, `${time} is not about ${expected}`);

  it('holds what was allowed, when and for which texts, and nobody\'s name', async () => {
    const ws = await open();
    const given = consent({ givenAgo: 90 });
    const answer = await tell(ws, given);
    assert.equal(answer.payload.withdrawn, false);
    const proof = row(given.id);
    assert.deepEqual(Object.keys(proof).sort(), ['given_at', 'given_to', 'id', 'texts_version', 'withdrawn_at']);
    assert.equal(proof.given_to, 'youtube');
    assert.equal(proof.texts_version, VERSION);
    assert.equal(proof.withdrawn_at, null);
    isAbout(proof.given_at, unixNow() - 90);
  });

  it('is stored once, however often a browser tells it', async () => {
    const given = consent({ to: 'apple' });
    await tell(await open(), given);
    // Young enough for the clean-up after the server's start, which comes at any moment.
    const first = unixNow() - DAY_S;
    raw.prepare('UPDATE consents SET given_at = ? WHERE id = ?').run(first, given.id);
    await tell(await open(), consent({ id: given.id, version: '2026-06-01' }));
    assert.deepEqual({ ...row(given.id) }, { id: given.id, given_to: 'apple', texts_version: VERSION, given_at: first, withdrawn_at: null });
  });

  it('notes the withdrawal once', async () => {
    const ws = await open();
    const given = consent({ givenAgo: 600 });
    await tell(ws, given);
    const answer = await tell(ws, { ...given, withdrawnAgo: 30 });
    assert.equal(answer.payload.withdrawn, true);
    isAbout(row(given.id).withdrawn_at, unixNow() - 30);
    raw.prepare('UPDATE consents SET withdrawn_at = 2000 WHERE id = ?').run(given.id);
    await tell(ws, { ...given, withdrawnAgo: 0 });
    assert.equal(row(given.id).withdrawn_at, 2000);
  });

  it('holds both for somebody who allowed and withdrew while the server was away', async () => {
    const given = consent({ givenAgo: 3 * DAY_S, withdrawnAgo: 2 * DAY_S });
    await tell(await open(), given);
    isAbout(row(given.id).given_at, unixNow() - 3 * DAY_S);
    isAbout(row(given.id).withdrawn_at, unixNow() - 2 * DAY_S);
  });

  it('takes its own time where a device\'s clock has jumped', async () => {
    const ws = await open();
    const long = consent({ givenAgo: 12 * 365 * DAY_S, withdrawnAgo: 11 * 365 * DAY_S });
    await tell(ws, long);
    isAbout(row(long.id).given_at, unixNow());
    assert.equal(row(long.id).withdrawn_at, row(long.id).given_at);
    const noDay = consent({ version: '2026-99-99', givenAgo: 90 });
    await tell(ws, noDay);
    isAbout(row(noDay.id).given_at, unixNow());
  });

  it('takes nothing else', async () => {
    const ws = await open();
    const before = count();
    for (const payload of [
      null, {}, consent({ id: 'me@example.test' }), consent({ to: 'facebook' }), consent({ version: 'my name is' }), consent({ version: undefined }),
      consent({ givenAgo: undefined }), consent({ givenAgo: -1 }), consent({ givenAgo: '5' }), consent({ withdrawnAgo: 1.5 }),
    ]) {
      assert.ok(await isPassedOver(ws, payload), JSON.stringify(payload));
    }
    assert.equal(count(), before);
  });

  it('stores no more than a device can have, and the rest later', async () => {
    const ws = await open();
    for (let i = 0; i < 20; i++) await tell(ws, consent());
    const late = consent();
    assert.ok(await isPassedOver(ws, late));
    assert.equal(row(late.id), undefined);
    await tell(await open(), late);
    assert.ok(row(late.id));
  });

  it('stores no more than fits into a day, and the browser hears nothing', () => {
    let now = 0;
    const stored = [];
    const proofs = createConsentProofs({
      keep: ({ id }) => stored.push(id), together: { capacity: 3, windowMs: 3000 }, now: () => now,
    });
    const tries = ['a', 'b', 'c', 'd'].map((device) => proofs.take(device, consent()));
    assert.deepEqual(tries.map(Boolean), [true, true, true, false]);
    now = 1000;
    assert.ok(proofs.take('d', consent()));
    assert.equal(stored.length, 4);
  });

  it('goes after three years', () => {
    const add = raw.prepare("INSERT INTO consents (id, given_to, texts_version, given_at) VALUES (?, 'youtube', '2027-01-02', ?)");
    const now = unixNow();
    add.run('old', now - CONSENT_KEEP_DAYS * DAY_S - 1);
    add.run('young', now - CONSENT_KEEP_DAYS * DAY_S + 1);
    assert.ok(CONSENT_KEEP_DAYS < 3 * 365);
    purgeConsents(raw, now);
    assert.equal(row('old'), undefined);
    assert.ok(row('young'));
  });
});
