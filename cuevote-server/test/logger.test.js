// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// What reaches the log, as the server writes it in production: one line of
// JSON per call, on standard output.

const { it } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const LOGGER = path.join(__dirname, '..', 'logger.js');

function logged(script) {
  const out = execFileSync(process.execPath, ['-e', `const logger = require(${JSON.stringify(LOGGER)}); ${script}`], {
    env: { PATH: process.env.PATH, NODE_ENV: 'production' }, encoding: 'utf8',
  });
  return out.trim().split('\n').map((line) => JSON.parse(line));
}

it('keeps a line short, whatever a visitor sent', () => {
  const [connected, unrouted, usual] = logged(`
    logger.info('Client connected (id: ' + 'x'.repeat(60000) + ')');
    logger.warn({ roomId: 'a' }, 'Unrouted message type="' + 'y'.repeat(60000) + '"');
    logger.info('Room created: Evening');
  `);
  assert.equal(connected.msg.length, 1001);
  assert.match(connected.msg, /^Client connected \(id: x+…$/);
  assert.equal(unrouted.msg.length, 1001);
  assert.equal(unrouted.roomId, 'a');
  assert.equal(usual.msg, 'Room created: Evening');
});

it('says why something failed', () => {
  const [line] = logged(`logger.error({ err: new Error('the reason') }, 'Failed to handle message');`);
  assert.equal(line.msg, 'Failed to handle message');
  assert.equal(line.err.message, 'the reason');
});

it('says it also when the error stands behind the text, and nothing else the error holds', () => {
  const [failed, coded, named, counted, listed] = logged(`
    const token = Object.assign(new Error('Token used too late'), { payload: { email: 'somebody@example.test' } });
    logger.error('[LOGIN FAILURE] Error Details:', token);
    logger.warn('Saving failed', Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' }));
    logger.warn('Lookup failed:', 'quotaExceeded', undefined);
    logger.info('Played %d of %d', 3, 7);
    logger.info('State: %j', { a: 1 });
  `);
  assert.equal(failed.msg, '[LOGIN FAILURE] Error Details: Token used too late');
  assert.ok(!JSON.stringify(failed).includes('somebody@example.test'));
  assert.equal(coded.msg, 'Saving failed SQLITE_BUSY database is locked');
  assert.equal(named.msg, 'Lookup failed: quotaExceeded');
  assert.deepEqual([counted.msg, listed.msg], ['Played 3 of 7', 'State: {"a":1}']);
});
