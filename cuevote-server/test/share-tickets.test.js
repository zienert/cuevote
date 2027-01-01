// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert

const { describe, it, before, beforeEach, after, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { makeWorkDir } = require('./helpers/server');

const guestIn = (roomId, id = 'guest:one', more = {}) => ({ roomId, user: { id, name: 'Guest 1A2B', guestTag: '1A2B', isGuest: true }, ...more });
const accountIn = (roomId, id) => ({ roomId, user: { id, created_at: 1700000000, name: 'Somebody', email: 'somebody@example.test', picture: 'x' } });

describe('share tickets', () => {
  let dir;
  let tickets;
  let rooms = 0;
  let room;

  before(() => {
    dir = makeWorkDir();
    const cwd = process.cwd();
    process.chdir(dir); // db.js opens ./cuevote.db
    tickets = require('../share-tickets');
    process.chdir(cwd);
  });
  after(() => fs.rmSync(dir, { recursive: true, force: true }));

  beforeEach(() => {
    mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 + rooms * 7 * tickets.TTL_MS });
    room = `room-${++rooms}`;
  });
  afterEach(() => mock.timers.reset());

  it('stand for one person in one channel', () => {
    const { ticket, expiresAt } = tickets.issue(guestIn(room));
    assert.match(ticket, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(expiresAt, Date.now() + tickets.TTL_MS);
    const holder = tickets.find(ticket);
    assert.equal(holder.user.id, 'guest:one');
    assert.equal(holder.roomId, room);

    assert.notEqual(tickets.issue(guestIn(room, 'guest:two')).ticket, ticket);
    assert.notEqual(tickets.issue(guestIn(`${room}-b`)).ticket, ticket);
  });

  it('are the same for the same person on a second device, with new time', () => {
    const first = tickets.issue(guestIn(room));
    mock.timers.tick(60 * 60 * 1000);
    const second = tickets.issue(guestIn(room));
    assert.equal(second.ticket, first.ticket);
    assert.equal(second.expiresAt, first.expiresAt + 60 * 60 * 1000);
  });

  it('take over what the guest accepted since, and keep the pause between two suggestions', () => {
    const { ticket } = tickets.issue(guestIn(room, 'guest:one', { caps: new Set(['rules']) }));
    assert.equal(tickets.find(ticket).termsVersion, undefined);
    tickets.find(ticket).lastSuggestionTime = 42;
    tickets.issue(guestIn(room, 'guest:one', { caps: new Set(['rules']), termsVersion: 'v1', termsFor: 'guest:one' }));
    assert.equal(tickets.find(ticket).termsVersion, 'v1');
    assert.equal(tickets.find(ticket).lastSuggestionTime, 42);
  });

  it('end after twelve hours', () => {
    const { ticket } = tickets.issue(guestIn(room));
    mock.timers.tick(tickets.TTL_MS - 1);
    assert.ok(tickets.find(ticket));
    mock.timers.tick(1);
    assert.equal(tickets.find(ticket), null);
    assert.notEqual(tickets.issue(guestIn(room)).ticket, ticket);
  });

  it('keep nothing of an account but its id and its age, and go with it', () => {
    const { ticket } = tickets.issue(accountIn(room, 'account-1'));
    const other = tickets.issue(accountIn(room, 'account-2'));
    assert.deepEqual(tickets.find(ticket).user, { id: 'account-1', created_at: 1700000000 });
    tickets.forgetUser('account-1');
    assert.equal(tickets.find(ticket), null);
    assert.ok(tickets.find(other.ticket));
  });

  it('are not found by anything else', () => {
    for (const ticket of [undefined, null, '', 'x', {}, '__proto__', 'A'.repeat(43)]) assert.equal(tickets.find(ticket), null);
  });

  it('never grow past their limit: the oldest goes', () => {
    const first = tickets.issue(guestIn(room, 'guest:first'));
    for (let i = 1; i < tickets.MAX_TICKETS; i++) tickets.issue(guestIn(room, `guest:many-${i}`));
    assert.ok(tickets.find(first.ticket));
    const last = tickets.issue(guestIn(room, 'guest:last'));
    assert.equal(tickets.find(first.ticket), null);
    assert.ok(tickets.find(last.ticket));
  });
});
