// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// An account deletion signs the account out of every socket that carries it
// (gdpr.signOutSockets): on another device (index.js, DELETE_ACCOUNT), by the
// admin (admin.js) or at Apple (apple-notifications.js), all through
// gdpr.eraseAccount. account-deletion.test.js and
// apple-notifications-server.test.js cover them on the real server; this
// covers what they cannot reach there: which sockets are told and which are
// not, one that cannot be told, an account that went earlier, and an admin API
// started without the list of sockets.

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

const MEMBER = { id: 'member-sub', name: 'Deleted Member' };

let workDir;
let originalCwd;
let db;
let moderation;
let signOutSockets;
let eraseAccount;

before(() => {
  originalCwd = process.cwd();
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cuevote-sign-out-'));
  // db.js opens ./cuevote.db as it loads, and gdpr.js loads it (moderation.js).
  process.chdir(workDir);
  db = require('../db');
  moderation = require('../moderation');
  ({ signOutSockets, eraseAccount } = require('../gdpr'));
});

after(() => {
  process.chdir(originalCwd);
  fs.rmSync(workDir, { recursive: true, force: true });
});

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

  it('takes the rules the account accepted and the people it blocked off the sockets, as LOGOUT does', () => {
    const open = socket(MEMBER);
    const asking = socket(MEMBER);
    const other = socket({ id: 'other-sub', name: 'Someone Else' });
    for (const ws of [open, asking, other]) {
      ws.termsVersion = moderation.TERMS_VERSION;
      ws.termsFor = ws.user.id;
      moderation.setSocketBlocks(ws, ['blocked-sub']);
    }

    signOutSockets(new Set([open, asking, other]), MEMBER.id, { except: asking });
    for (const ws of [open, asking]) {
      assert.deepEqual([ws.termsVersion, ws.termsFor, ws.blocks.size, ws.blockSig], [undefined, undefined, 0, '']);
    }
    assert.deepEqual([other.termsFor, other.blocks.has('blocked-sub')], ['other-sub', true]);
  });

  it('sends a signed-out socket in a room its state again, but not the asking one', () => {
    const inRoom = socket(MEMBER);
    const asking = socket(MEMBER);
    const inLobby = socket(MEMBER);
    const elsewhere = socket(MEMBER);
    inRoom.roomId = 'party';
    asking.roomId = 'party';
    elsewhere.roomId = 'unloaded';
    const sentTo = [];
    const rooms = new Map([['party', { sendStateTo: (ws) => sentTo.push({ ws, user: ws.user, heard: [...ws.heard] }) }]]);

    assert.equal(signOutSockets(new Set([inRoom, asking, inLobby, elsewhere]), MEMBER.id, { except: asking, rooms }), 4);
    assert.equal(sentTo.length, 1);
    assert.equal(sentTo[0].ws, inRoom);
    assert.equal(sentTo[0].user, null, 'made for nobody, not for the account');
    assert.deepEqual(sentTo[0].heard, ['SESSION_INVALID']);
  });

  it('leaves a guest signed in: its device would come back with the same id', () => {
    const visitor = socket({ id: 'guest:abc', name: 'Guest', isGuest: true });
    assert.equal(signOutSockets(new Set([visitor]), 'guest:abc'), 0);
    assert.equal(visitor.user.id, 'guest:abc');
    assert.deepEqual(visitor.heard, []);
  });
});

describe('erasing an account', () => {
  const apple = () => {
    const told = [];
    return { told, accountDeleted: (identities) => { told.push(identities); } };
  };

  it('takes an account that went earlier off its open sockets and out of the rooms all the same', () => {
    const open = socket({ id: 'apple:000.gone', name: 'Went Earlier' });
    const scrubbed = [];
    const rooms = new Map([['party', { metadata: { owner_id: 'other-sub' }, scrubDeletedUser: (id) => scrubbed.push(id) }]]);
    const appleSignIn = apple();

    const erased = eraseAccount({ rooms, clients: new Set([open]), appleSignIn }, 'apple:000.gone');
    assert.deepEqual([erased.found, erased.signedOut], [false, 1]);
    assert.deepEqual([scrubbed, open.user, open.heard], [['apple:000.gone'], null, ['SESSION_INVALID']]);
    assert.deepEqual(appleSignIn.told, [], 'nothing was stored, so nothing ends at Apple');
  });

  it('ends the access at Apple of an account that was there', () => {
    db.signInWithIdentity({ provider: 'apple', subject: '001.here', email: null, name: MEMBER.name, picture: '', newUserId: 'apple:001.here' }, 'a session', Math.floor(Date.now() / 1000) + 3600);
    const appleSignIn = apple();

    const erased = eraseAccount({ rooms: new Map(), clients: new Set(), appleSignIn }, 'apple:001.here');
    assert.deepEqual([erased.found, erased.signedOut], [true, 0]);
    assert.deepEqual(appleSignIn.told, [[{ subject: '001.here', hasToken: false }]]);
    assert.equal(db.getUser('apple:001.here'), undefined, 'the account is gone');
  });
});

describe('the admin GDPR deletion, started without the open sockets', () => {
  const ADMIN_TOKEN = 'admin-token-for-the-sign-out-tests';
  let admin;

  before(() => {
    // db-async.js writes through a worker thread that opens ./cuevote.db in
    // the folder it starts in: here its writes go nowhere.
    const dbAsync = require('../db-async');
    for (const name of Object.keys(dbAsync)) {
      if (name !== 'shutdown') dbAsync[name] = () => {};
    }
    admin = require('../admin');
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
