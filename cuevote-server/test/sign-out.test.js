// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// An account deletion signs the account out of every socket that carries it
// (gdpr.signOutSockets): on another device (index.js, DELETE_ACCOUNT) or by
// the admin (admin.js). account-deletion.test.js covers both on the real
// server; this covers what it cannot reach there: which sockets are told and
// which are not, one that cannot be told, and an admin API started without the
// list of sockets.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

// Otherwise logger.js writes through a thread, which now and then keeps this
// file from ending.
process.env.NODE_ENV = 'production';
const { signOutSockets } = require('../gdpr');

const MEMBER = { id: 'member-sub', name: 'Deleted Member' };

function socket(user, readyState = 1) {
  const heard = [];
  return {
    readyState,
    user: user && { ...user },
    send(data) { heard.push(JSON.parse(data).type); },
    heard,
  };
}

describe('signing a deleted account out of its sockets', () => {
  it('signs out every socket of the account, open, asking, closing or closed, and tells only the open ones', () => {
    const open = socket(MEMBER);
    const asking = socket(MEMBER);
    const closing = socket(MEMBER, 2); // CLOSING: what it sends is still handled
    const closed = socket(MEMBER, 3);
    const other = socket({ id: 'other-sub', name: 'Someone Else' });
    const visitor = socket({ id: 'guest:abc', name: 'Guest', isGuest: true });
    const nobody = socket(null);
    const clients = new Set([open, asking, closing, closed, other, visitor, nobody]);

    assert.equal(signOutSockets(clients, MEMBER.id, { except: asking }), 4);
    assert.deepEqual([open, asking, closing, closed].map((ws) => ws.user), [null, null, null, null]);
    assert.deepEqual(open.heard, ['SESSION_INVALID']);
    // The asking socket hears DELETE_ACCOUNT_SUCCESS from index.js instead.
    assert.deepEqual([asking.heard, closing.heard, closed.heard], [[], [], []]);
    assert.deepEqual([other.user.id, visitor.user.id], ['other-sub', 'guest:abc']);
    assert.deepEqual([other.heard, visitor.heard, nobody.heard], [[], [], []]);
  });

  it('signs out the rest when telling one socket fails', () => {
    const broken = socket(MEMBER);
    broken.send = () => { throw new Error('socket gone'); };
    const open = socket(MEMBER);
    assert.equal(signOutSockets(new Set([broken, open]), MEMBER.id), 2);
    assert.deepEqual([broken.user, open.user], [null, null]);
    assert.deepEqual(open.heard, ['SESSION_INVALID']);
  });
});

describe('the admin GDPR deletion, started without the open sockets', () => {
  const ADMIN_TOKEN = 'admin-token-for-the-sign-out-tests';
  let workDir;
  let originalCwd;
  let db;
  let admin;

  before(() => {
    originalCwd = process.cwd();
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cuevote-sign-out-'));
    // db.js opens ./cuevote.db as it loads.
    process.chdir(workDir);
    db = require('../db');
    // db-async.js writes through a worker thread that opens ./cuevote.db in
    // the folder it starts in: here its writes go nowhere.
    const dbAsync = require('../db-async');
    for (const name of Object.keys(dbAsync)) {
      if (name !== 'shutdown') dbAsync[name] = () => {};
    }
    admin = require('../admin');
  });

  after(() => {
    process.chdir(originalCwd);
    fs.rmSync(workDir, { recursive: true, force: true });
  });

  it('deletes the account and answers that it signed out none, not that none was open', { timeout: 10_000 }, async () => {
    db.upsertUser({ id: MEMBER.id, email: 'member@example.test', name: MEMBER.name, picture: '' });
    const saved = { ADMIN_TOKEN: process.env.ADMIN_TOKEN, ADMIN_PORT: process.env.ADMIN_PORT };
    process.env.ADMIN_TOKEN = ADMIN_TOKEN;
    process.env.ADMIN_PORT = '0';
    let server;
    try {
      server = admin.start({ rooms: new Map() });
    } finally {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
    try {
      await once(server, 'listening');
      const answer = await new Promise((resolve, reject) => {
        const req = http.request({
          host: '127.0.0.1', port: server.address().port, method: 'POST', path: `/admin/users/${MEMBER.id}/gdpr-delete`,
          headers: { Authorization: `Bearer ${ADMIN_TOKEN}` }, agent: false,
        }, async (res) => {
          let body = '';
          for await (const chunk of res) body += chunk;
          resolve({ status: res.statusCode, body: JSON.parse(body) });
        });
        req.on('error', reject);
        req.end();
      });
      assert.equal(answer.status, 200);
      assert.equal(answer.body.signedOut, null);
      assert.equal(db.getUser(MEMBER.id), undefined, 'the account is gone');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
