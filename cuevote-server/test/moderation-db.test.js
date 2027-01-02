// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Storage for reports, bans, blocks and removals (migration 013): duplicates,
// retention in both daily-cleanup paths, and account deletion.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { deleteEmptyRooms, purgeModerationData } = require('../cleanup-helpers');

const DAY = 24 * 60 * 60;
const now = () => Math.floor(Date.now() / 1000);

describe('moderation storage', () => {
  let dir;
  let cwd;
  let db;
  let raw; // a second connection, as the write worker has

  const report = (over = {}) => ({
    kind: 'room', reason: 'spam', target_key: 'room:r1', room_id: 'r1', room_name: 'Room One',
    target_user: 'owner-a', reporter: db.reporterKey('reporter-1'), reporter_is_guest: 0, ...over,
  });

  before(() => {
    cwd = process.cwd();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cuevote-moddb-'));
    process.chdir(dir);
    db = require('../db');
    raw = new Database(path.join(dir, 'cuevote.db'));
    raw.pragma('foreign_keys = ON');
    for (const id of ['owner-a', 'owner-b', 'user-c']) {
      db.upsertUser({ id, email: `${id}@example.test`, name: id, picture: '' });
    }
    db.createRoom({ id: 'r1', name: 'Room One', description: '', owner_id: 'owner-a', color: 'x', is_public: 1, password: null });
    db.createRoom({ id: 'r2', name: 'Room Two', description: '', owner_id: 'owner-b', color: 'x', is_public: 1, password: null });
  });

  after(() => {
    raw.close();
    process.chdir(cwd);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('adds the terms columns to users', () => {
    const user = db.acceptTerms('user-c', 1);
    assert.equal(user.terms_version, 1);
    assert.ok(user.terms_accepted_at > 0);
  });

  it('keys reporters by a hash, not by their id', () => {
    const key = db.reporterKey('reporter-1');
    assert.equal(key, db.reporterKey('reporter-1'));
    assert.notEqual(key, db.reporterKey('reporter-2'));
    assert.ok(!key.includes('reporter-1'));
  });

  it('counts a repeat by the same reporter once', () => {
    const first = db.insertReport(report());
    const again = db.insertReport(report({ reason: 'hateful', note: 'second try' }));
    assert.equal(first.duplicate, false);
    assert.equal(again.duplicate, true);
    assert.equal(again.id, first.id);
    assert.deepEqual(db.openReportCount('room:r1'), { reports: 1, reporters: 1 });
  });

  describe('with a reason that replaces others', () => {
    const LAW = { replacing: 'illegal' };
    const key = 'track:r1:swap';
    const about = (over = {}) => report({ kind: 'track', target_key: key, reporter: db.reporterKey('swapper'), ...over });
    const row = (id) => raw.prepare('SELECT * FROM reports WHERE id = ?').get(id);

    it('puts it in place of the open report, with what is new, and keeps the time and an old note', () => {
      const first = db.insertReport(about({ note: 'first note', video_id: 'swap', video_title: 'Old title', video_title_at: 5, target_user: 'user-c', target_name: 'C' }), LAW);
      raw.prepare('UPDATE reports SET created_at = created_at - 1000 WHERE id = ?').run(first.id);
      const before = row(first.id);
      const now = about({ reason: 'illegal', room_id: 'r2', room_name: 'Room Two', video_id: 'swap', video_title: 'New title', video_title_at: 9, target_user: 'owner-b', target_name: 'B', reporter_established: 1 });
      assert.deepEqual(db.insertReport(now, LAW), { id: first.id, duplicate: false, quiet: false, replaced: 'spam', full: null });
      const { reporter_is_guest: guest, status, created_at: at, kind } = before;
      assert.deepEqual(row(first.id), { ...before, ...now, reporter_is_guest: guest, status, created_at: at, kind });
      assert.equal(row(first.id).note, 'first note');
      assert.deepEqual(db.openReportCount(key), { reports: 1, reporters: 1 });

      const both = { target_key: 'track:r1:noted', reporter: db.reporterKey('swapper-noted') };
      const noted = db.insertReport(about({ ...both, note: 'first note' }), LAW);
      db.insertReport(about({ ...both, reason: 'illegal', note: 'what is new' }), LAW);
      assert.equal(row(noted.id).note, 'what is new');
    });

    it('takes every further one like a repeat, whatever its reason', () => {
      const [{ id }] = db.listReports({ limit: 200 }).filter((r) => r.target_key === key);
      const before = row(id);
      for (const reason of ['illegal', 'hateful']) {
        assert.deepEqual(db.insertReport(about({ reason, note: 'second note' }), LAW), { id, duplicate: true, quiet: false, replaced: null, full: null }, reason);
      }
      assert.deepEqual(row(id), before);
    });

    it('is about the report of that person only, while it is open', () => {
      const other = db.insertReport(about({ reporter: db.reporterKey('swapper-2') }), LAW).id;
      const own = db.insertReport(about({ reporter: db.reporterKey('swapper-3'), reason: 'illegal' }), LAW);
      assert.deepEqual([own.replaced, row(other).reason], [null, 'spam']);
      db.resolveReports({ id: other, status: 'resolved', scope: 'report' });
      const later = db.insertReport(about({ reporter: db.reporterKey('swapper-2'), reason: 'illegal' }), LAW);
      assert.deepEqual([later.replaced, later.duplicate, row(other).reason], [null, false, 'spam']);
      assert.notEqual(later.id, other);
    });

    it('is no way around a dismissal: the open report stays as it is', () => {
      const own = (reason) => about({ target_key: 'track:r1:swap-quiet', reporter: db.reporterKey('swapper-4'), reason });
      db.resolveReports({ id: db.insertReport(own('illegal'), LAW).id, status: 'dismissed' });
      const { id } = db.insertReport(own('spam'), LAW);
      assert.deepEqual(db.insertReport(own('illegal'), LAW), { id: null, duplicate: true, quiet: true, replaced: null, full: null });
      assert.equal(row(id).reason, 'spam');
    });

    it('knows the reasons of the list, and one that nothing uses yet', () => {
      const insert = raw.prepare("INSERT INTO reports (kind, reason, target_key, reporter) VALUES ('room', ?, 'room:reasons', ?)");
      for (const reason of [...require('../moderation').REPORT_REASONS, 'mature']) insert.run(reason, reason);
      assert.throws(() => insert.run('boring', 'boring'), /CHECK/);
      raw.prepare("DELETE FROM reports WHERE target_key = 'room:reasons' OR target_key LIKE 'track:r1:swap%'").run();
      raw.prepare("DELETE FROM report_dismissals WHERE target_key LIKE 'track:r1:swap%'").run();
    });
  });

  it('takes a new report from the same reporter once the old one is acted on', () => {
    const first = db.insertReport(report({ target_key: 'room:r2', room_id: 'r2', target_user: 'owner-b' }));
    assert.equal(db.resolveReports({ id: first.id, status: 'resolved', scope: 'report' }), 1);
    const later = db.insertReport(report({ target_key: 'room:r2', room_id: 'r2', target_user: 'owner-b' }));
    assert.equal(later.duplicate, false);
    assert.notEqual(later.id, first.id);
  });

  it('lists only the channel reports of established accounts for the lobby', () => {
    db.insertReport(report({ reporter: db.reporterKey('reporter-2'), reporter_established: 1 }));
    db.insertReport(report({ reporter: db.reporterKey('reporter-new') }));
    db.insertReport(report({ reporter: db.reporterKey('guest:g1'), reporter_is_guest: 1 }));
    const r1 = db.openLobbyReports().filter((row) => row.room_id === 'r1');
    assert.deepEqual(r1.map((row) => row.reporter), [db.reporterKey('reporter-2')]);
  });

  it('decides every open report about a target at once', () => {
    const { id } = db.insertReport(report({ reporter: db.reporterKey('reporter-3') }));
    const changed = db.resolveReports({ id, status: 'resolved', resolution: 'channel deleted' });
    assert.equal(changed, 5);
    assert.deepEqual(db.openReportCount('room:r1'), { reports: 0, reporters: 0 });
    assert.equal(db.getReport(id).resolution, 'channel deleted');
  });

  it('pages through open reports, those of older accounts first, and counts them all', () => {
    raw.exec('DELETE FROM reports; DELETE FROM report_dismissals;');
    const file = (n, established) => db.insertReport(report({ target_key: `room:p${n}`, room_id: `p${n}`, reporter: db.reporterKey(`pager-${n}`), reporter_established: established })).id;
    const [g1, a1, g2, a2] = [file(1, 0), file(2, 1), file(3, 0), file(4, 1)];
    assert.deepEqual(db.listReports().map((r) => r.id), [a1, a2, g1, g2]);
    assert.deepEqual(db.listReports({ limit: 3 }).map((r) => r.id), [a1, a2, g1]);
    assert.deepEqual(db.listReports({ limit: 3, offset: 3 }).map((r) => r.id), [g2]);
    assert.deepEqual(db.countReports('open'), { total: 4, unverified: 2 });
    db.resolveReports({ id: a1, status: 'resolved' });
    assert.deepEqual(db.countReports('open'), { total: 3, unverified: 2 });
    assert.deepEqual(db.countReports('all'), { total: 4, unverified: 2 });
    assert.deepEqual(db.countReports('dismissed'), { total: 0, unverified: 0 });
  });

  it('closes the open reports of guests and new accounts together, without quiet times', () => {
    raw.exec('DELETE FROM reports; DELETE FROM report_dismissals;');
    const file = (n, over = {}) => db.insertReport(report({ target_key: `room:f${n}`, room_id: `f${n}`, reporter: db.reporterKey(`flood-${n}`), ...over })).id;
    file(1);
    file(2, { reporter_is_guest: 1 });
    const old = file(3, { reporter_established: 1 });
    const aboutDeleted = file(4);
    raw.prepare('UPDATE reports SET expires_at = ? WHERE id = ?').run(now() + DAY, aboutDeleted);
    assert.equal(db.dismissUnverifiedReports('flood'), 3);
    assert.deepEqual(db.listReports().map((r) => r.id), [old]);
    assert.deepEqual(db.listReports({ status: 'dismissed' }).map((r) => r.resolution), ['flood', 'flood']);
    assert.equal(db.getReport(aboutDeleted), undefined, 'a decision about a deleted account leaves nothing');
    assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM report_dismissals').get().n, 0);
    assert.equal(file(1), db.listReports().at(-1).id, 'the same people can raise the same again');
  });

  it('never hands out the reporter hash', () => {
    const [row] = db.listReports({ status: 'all', limit: 1 });
    assert.equal(row.reporter, undefined);
    assert.equal(db.getReport(row.id).reporter, undefined);
  });

  it('names reporters and people by stable pseudonyms that carry neither hash nor id', () => {
    const a = db.insertReport(report({ target_key: 'person:p1', kind: 'person', target_user: 'p1', reporter: db.reporterKey('tagger') }));
    const b = db.insertReport(report({ target_key: 'person:p2', kind: 'person', target_user: 'p2', reporter: db.reporterKey('tagger') }));
    const c = db.insertReport(report({ target_key: 'person:p1', kind: 'person', target_user: 'p1', reporter: db.reporterKey('other') }));
    const [ra, rb, rc] = [a, b, c].map(({ id }) => db.getReport(id));
    assert.match(ra.reporter_tag, /^R-[0-9a-f]{8}$/);
    assert.equal(ra.reporter_tag, rb.reporter_tag, 'the same reporter, the same pseudonym');
    assert.notEqual(ra.reporter_tag, rc.reporter_tag);
    assert.ok(!db.reporterKey('tagger').includes(ra.reporter_tag.slice(2)));
    assert.match(ra.target_tag, /^P-[0-9a-f]{8}$/);
    assert.equal(ra.target_tag, rc.target_tag);
    assert.equal(ra.target_tag, db.personTag('p1'));
    assert.notEqual(ra.target_tag, rb.target_tag);
    assert.deepEqual(db.openReporterTags('person:p1').sort(), [ra.reporter_tag, rc.reporter_tag].sort());
    // Back to the id: of an account, a banned guest, or whom a report is about.
    db.addBan('guest:tagged', {});
    for (const id of ['p1', 'guest:tagged', 'user-c']) assert.deepEqual(db.idsByPersonTag(db.personTag(id)), [id]);
    assert.deepEqual(db.idsByPersonTag(db.personTag('nobody')), []);
    db.removeBan('guest:tagged');
  });

  describe('after a dismissal', () => {
    const DAY_S = 24 * 60 * 60;
    const about = (reporter, over = {}) => report({ target_key: 'room:quiet', room_id: 'r1', reporter: db.reporterKey(reporter), ...over });

    it('takes the same reporters\' next report about the target for the same reason like a repeat', () => {
      const first = db.insertReport(about('q1'));
      db.insertReport(about('q2', { reason: 'hateful' }));
      assert.equal(db.resolveReports({ id: first.id, status: 'dismissed' }), 2);
      assert.deepEqual(db.insertReport(about('q1')), { id: null, duplicate: true, quiet: true, replaced: null, full: null });
      assert.deepEqual(db.insertReport(about('q2', { reason: 'hateful' })), { id: null, duplicate: true, quiet: true, replaced: null, full: null });
      assert.equal(db.insertReport(about('q3')).duplicate, false, 'someone new counts');
      assert.equal(db.insertReport(about('q1', { target_key: 'room:other', room_id: 'r2' })).duplicate, false, 'another target counts');
      // Each reporter's own reason is on the list, not the other's.
      const other = db.insertReport(about('q2'));
      assert.equal(other.duplicate, false, 'another reason counts');
      db.resolveReports({ id: other.id, status: 'resolved', scope: 'report' });
      const later = db.insertReport(about('q1', { reason: 'hateful' }));
      assert.equal(later.duplicate, false);
      db.resolveReports({ id: later.id, status: 'resolved', scope: 'report' });
    });

    it('keeps the quiet time after the decided report is gone, and ends it within 30 days', () => {
      const [{ until }] = raw.prepare("SELECT until FROM report_dismissals WHERE target_key = 'room:quiet'").all();
      assert.ok(Math.abs(until - (now() + 29 * DAY_S)) <= 5, 'the daily cleanup takes it on day 30 at the latest');
      raw.prepare("UPDATE reports SET resolved_at = ? WHERE target_key = 'room:quiet' AND status = 'dismissed'").run(now() - 31 * DAY_S);
      purgeModerationData(raw);
      assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM reports WHERE target_key = 'room:quiet' AND status = 'dismissed'").get().n, 0);
      assert.equal(db.insertReport(about('q1')).quiet, true);
      raw.prepare("UPDATE report_dismissals SET until = ? WHERE target_key = 'room:quiet'").run(now() - 1);
      assert.equal(db.insertReport(about('q1')).duplicate, false);
      assert.equal(purgeModerationData(raw).dismissals, 2);
      assert.deepEqual(
        raw.prepare("SELECT COUNT(*) AS n FROM report_dismissals WHERE target_key = 'room:quiet'").get(),
        { n: 0 },
      );
    });

    it('does not start one when the operator acted on the report', () => {
      const { id } = db.insertReport(about('q4', { target_key: 'room:acted', room_id: 'r2' }));
      db.resolveReports({ id, status: 'resolved', scope: 'report' });
      assert.equal(db.insertReport(about('q4', { target_key: 'room:acted', room_id: 'r2' })).duplicate, false);
    });
  });

  it('bans, lists and lifts', () => {
    db.addBan('user-c', { reason: 'spam' });
    assert.equal(db.getBan('user-c').reason, 'spam');
    db.addBan('owner-b', { reason: 'hate' });
    assert.deepEqual(db.roomsOfBannedOwners(), ['r2']);
    assert.equal(db.removeBan('owner-b'), 1);
    assert.deepEqual(db.roomsOfBannedOwners(), []);
  });

  it('keeps blocks per account', () => {
    db.addBlock('owner-a', 'user-c', 'User C');
    db.addBlock('owner-a', 'guest:g9', 'Guest G9');
    assert.deepEqual(db.listBlocks('owner-a').map((b) => b.blocked_id).sort(), ['guest:g9', 'user-c']);
    assert.equal(db.removeBlock('owner-a', 'guest:g9'), 1);
  });

  it('keeps removals per channel and drops them with the channel', () => {
    db.addRoomRemoval('r1', 'guest:g5', 'Guest G5');
    assert.equal(db.isRemovedFromRoom('r1', 'guest:g5'), true);
    assert.equal(db.isRemovedFromRoom('r2', 'guest:g5'), false);
    db.createRoom({ id: 'r3', name: 'Room Three', description: '', owner_id: 'owner-b', color: 'x', is_public: 1, password: null });
    db.addRoomRemoval('r3', 'user-c', 'User C');
    db.deleteRoom('r3');
    assert.equal(db.isRemovedFromRoom('r3', 'user-c'), false);
    const [removal] = db.listRoomRemovals('r1');
    assert.equal(db.deleteRoomRemoval('r2', removal.id), 0, 'another channel cannot lift it');
    assert.equal(db.deleteRoomRemoval('r1', removal.id), 1);
  });

  // A channel can go before its owner's account does. Its id and name are text
  // the owner wrote, so they leave the reports filed in it either way.
  describe('channel deletion', () => {
    const seed = (id) => {
      raw.exec('DELETE FROM reports; DELETE FROM report_dismissals;');
      db.createRoom({ id, name: 'Owner B Party', description: '', owner_id: 'owner-b', color: 'x', is_public: 1, password: null });
      raw.prepare('UPDATE rooms SET created_at = 1, last_active_at = 1 WHERE id = ?').run(id);
      const inRoom = { room_id: id, room_name: 'Owner B Party' };
      const file = (reporter, over) => db.insertReport(report({ ...inRoom, reporter: db.reporterKey(reporter), ...over })).id;
      const filed = {
        room: file('user-c', { target_key: `room:${id}`, target_user: 'owner-b' }),
        track: file('user-c', { kind: 'track', target_key: `track:${id}:v1`, target_user: 'owner-a' }),
        sameTrack: file('owner-a', { kind: 'track', target_key: `track:${id}:v1`, target_user: 'owner-a' }),
        person: file('user-c', { kind: 'person', target_key: 'person:owner-a', target_user: 'owner-a' }),
        elsewhere: file('user-c', { kind: 'track', target_key: `track:${id}-2:v1`, room_id: 'r2', room_name: 'Room Two', target_user: 'owner-a' }),
      };
      for (const key of [`room:${id}`, `track:${id}:v2`, `track:${id}-2:v2`]) {
        const dismissed = file('owner-a', { target_key: key, kind: key.split(':')[0], reason: 'other' });
        db.resolveReports({ id: dismissed, status: 'dismissed', scope: 'report' });
        raw.prepare('DELETE FROM reports WHERE id = ?').run(dismissed);
      }
      return filed;
    };

    const check = (id, filed) => {
      assert.equal(db.getRoom(id), undefined);
      const about = db.getReport(filed.room);
      assert.deepEqual([about.room_id, about.room_name, about.target_key], [id, 'Owner B Party', `room:${id}`], 'the operator still sees which channel was reported');
      for (const key of ['track', 'sameTrack', 'person']) {
        const { room_id: roomId, room_name: name, status } = db.getReport(filed[key]);
        assert.deepEqual([roomId, name, status], [null, null, 'open'], key);
      }
      assert.match(db.getReport(filed.track).target_key, /^track:gone-[0-9a-f]{16}:v1$/);
      assert.equal(db.openReportCount(db.getReport(filed.track).target_key).reports, 2, 'two reports about one entry stay about one entry');
      assert.equal(db.getReport(filed.person).target_key, 'person:owner-a');
      assert.equal(db.getReport(filed.elsewhere).target_key, `track:${id}-2:v1`, 'another channel is not concerned');
      const quiet = () => raw.prepare('SELECT target_key FROM report_dismissals ORDER BY target_key').all().map((r) => r.target_key);
      assert.deepEqual(quiet(), [`track:${id}-2:v2`]);
      // Decided only now: what is left of the channel gets no quiet time.
      for (const key of ['room', 'track', 'person']) db.resolveReports({ id: filed[key], status: 'dismissed' });
      assert.deepEqual(quiet(), ['person:owner-a', `track:${id}-2:v2`]);
    };

    it('takes the channel out of the reports filed in it, whoever deletes it', () => {
      const filed = seed('gone-by-owner');
      assert.equal(db.deleteRoom('gone-by-owner').changes, 1);
      check('gone-by-owner', filed);
      assert.equal(db.deleteRoom('gone-by-owner').changes, 0);
    });

    it('also when the daily cleanup deletes it, on either connection', () => {
      let filed = seed('gone-by-db');
      assert.equal(db.cleanupEmptyRooms(), 1);
      check('gone-by-db', filed);
      filed = seed('gone-by-worker');
      assert.equal(deleteEmptyRooms(raw, now()), 1);
      check('gone-by-worker', filed);
    });

    it('keeps a channel that is new, in use or was played in', () => {
      const old = 1;
      const rooms = { fresh: [now(), old], used: [old, now()], played: [old, old] };
      for (const [id, times] of Object.entries(rooms)) {
        db.createRoom({ id, name: id, description: '', owner_id: 'owner-b', color: 'x', is_public: 1, password: null });
        raw.prepare('UPDATE rooms SET created_at = ?, last_active_at = ? WHERE id = ?').run(...times, id);
      }
      db.addToRoomHistory('played', { videoId: 'v1', title: 'Song', artist: 'Artist', thumbnail: '', duration: 100 });
      assert.equal(db.cleanupEmptyRooms(), 0);
      for (const id of Object.keys(rooms)) assert.equal(db.deleteRoom(id).changes, 1, id);
    });
  });

  // Each period ends a day before the one the policy names, because the
  // cleanup runs once a day.
  describe('retention', () => {
    const age = (table, column, where, seconds) => raw.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${where}`).run(seconds);

    const seed = () => {
      raw.exec("DELETE FROM reports; DELETE FROM user_bans; DELETE FROM report_dismissals;");
      const decidedOld = db.insertReport(report({ target_key: 'person:x1', kind: 'person', reporter: db.reporterKey('a') }));
      db.resolveReports({ id: decidedOld.id, status: 'resolved', scope: 'report' });
      age('reports', 'resolved_at', `id = ${decidedOld.id}`, now() - 29 * DAY - 60);
      const decidedNew = db.insertReport(report({ target_key: 'person:x2', kind: 'person', reporter: db.reporterKey('a') }));
      db.resolveReports({ id: decidedNew.id, status: 'dismissed', scope: 'report' });
      age('reports', 'resolved_at', `id = ${decidedNew.id}`, now() - 28 * DAY);
      const openOld = db.insertReport(report({ target_key: 'person:x3', kind: 'person', reporter: db.reporterKey('a') }));
      age('reports', 'created_at', `id = ${openOld.id}`, now() - 89 * DAY - 60);
      const openNew = db.insertReport(report({ target_key: 'person:x4', kind: 'person', reporter: db.reporterKey('a') }));
      age('reports', 'created_at', `id = ${openNew.id}`, now() - 88 * DAY);
      // About accounts that were deleted: one 30 days ago, one just now.
      const goneOld = db.insertReport(report({ target_key: 'person:x5', kind: 'person', target_user: 'x5', reporter: db.reporterKey('a') }));
      const goneNew = db.insertReport(report({ target_key: 'person:x6', kind: 'person', target_user: 'x6', reporter: db.reporterKey('a') }));
      assert.equal(db.keepOpenReportsAbout('x5').kept + db.keepOpenReportsAbout('x6').kept, 2);
      age('reports', 'expires_at', `id = ${goneOld.id}`, now());
      db.addBan('guest:old', {});
      db.addBan('guest:new', {});
      db.addBan('user-c', {});
      age('user_bans', 'created_at', "user_id IN ('guest:old', 'user-c')", now() - 89 * DAY - 60);
      age('user_bans', 'created_at', "user_id = 'guest:new'", now() - 88 * DAY);
      return { kept: [decidedNew.id, openNew.id, goneNew.id].sort((a, b) => a - b) };
    };

    const check = (kept) => {
      assert.deepEqual(raw.prepare('SELECT id FROM reports ORDER BY id').all().map((r) => r.id), kept);
      assert.deepEqual(raw.prepare('SELECT user_id FROM user_bans ORDER BY user_id').all().map((r) => r.user_id), ['guest:new', 'user-c']);
    };

    it('runs in db.js daily cleanup', () => {
      const { kept } = seed();
      db.runDailyCleanup();
      check(kept);
    });

    it('runs on the write worker\'s connection too', () => {
      const { kept } = seed();
      assert.deepEqual(purgeModerationData(raw), { decided: 1, open: 1, deletedTargets: 1, guestBans: 1, banMarkers: 0, blockMarkers: 0, removalMarkers: 0, dismissals: 0, titles: 0 });
      check(kept);
    });
  });

  describe('account deletion', () => {
    it('removes what the person wrote or set, dates the open reports about them, and keeps the rest', () => {
      raw.exec('DELETE FROM reports; DELETE FROM report_dismissals; DELETE FROM user_bans; DELETE FROM user_blocks; DELETE FROM room_removals;');
      db.upsertUser({ id: 'leaver', email: 'leaver@example.test', name: 'Leaver', picture: '' });
      db.createRoom({ id: 'leaver-room', name: 'Leaver Party', description: '', owner_id: 'leaver', color: 'x', is_public: 1, password: null });

      const about = db.insertReport(report({ kind: 'person', target_key: 'person:leaver', target_user: 'leaver', reporter: db.reporterKey('owner-b') }));
      const theirRoom = db.insertReport(report({ kind: 'room', target_key: 'room:leaver-room', room_id: 'leaver-room', room_name: 'Leaver Party', target_user: 'leaver', reporter: db.reporterKey('owner-b') }));
      const filed = db.insertReport(report({ kind: 'person', target_key: 'person:user-c', target_user: 'user-c', reporter: db.reporterKey('leaver') }));
      const inTheirRoom = db.insertReport(report({ kind: 'track', target_key: 'track:leaver-room:v1', room_id: 'leaver-room', room_name: 'Leaver Party', target_user: 'user-c', reporter: db.reporterKey('owner-b') }));
      const unrelated = db.insertReport(report({ kind: 'person', target_key: 'person:owner-b', target_user: 'owner-b', reporter: db.reporterKey('user-c') }));
      // Decided earlier, with the quiet times the dismissals left: about the
      // person's channel, about an entry in it, and about an entry elsewhere.
      const decided = ['room:leaver-room', 'track:leaver-room:v2', 'track:r1:v3'].map((key) => {
        const about = { target_key: key, room_id: key.split(':')[1], kind: key.split(':')[0] };
        const { id } = db.insertReport(report({ ...about, target_user: 'leaver', reporter: db.reporterKey('user-c') }));
        db.resolveReports({ id, status: 'dismissed', scope: 'report' });
        return id;
      });
      // And the one after a dismissed report of theirs.
      const dismissed = db.insertReport(report({ kind: 'track', target_key: 'track:r1:v4', target_user: 'user-c', reporter: db.reporterKey('leaver') }));
      db.resolveReports({ id: dismissed.id, status: 'dismissed', scope: 'report' });
      db.addBlock('leaver', 'user-c', 'User C');
      db.addBlock('owner-a', 'leaver', 'Leaver');
      db.addBlock('owner-a', 'user-c', 'User C');
      db.addBan('leaver', { reason: 'spam' });
      db.addRoomRemoval('r1', 'leaver', 'Leaver');
      db.addRoomRemoval('leaver-room', 'user-c', 'User C');

      const deleted = db.deleteUser('leaver');

      assert.equal(deleted.reports, 2);
      assert.equal(deleted.reportsKept, 2);
      assert.equal(deleted.reportsDecided, 3);
      assert.equal(deleted.dismissals, 3);
      for (const { id } of [filed, dismissed]) assert.equal(db.getReport(id), undefined);
      for (const id of decided) assert.equal(db.getReport(id), undefined, 'a decided report has nothing to wait for');
      for (const { id } of [about, theirRoom]) {
        assert.ok(Math.abs(db.getReport(id).expires_at - (now() + 29 * DAY)) <= 5, 'the daily cleanup takes it within 30 days');
      }
      assert.ok(Math.abs(deleted.reportsKeptUntil - (now() + 29 * DAY)) <= 5);
      assert.equal(db.getReport(theirRoom.id).room_name, 'Leaver Party', 'what was reported stays readable until then');
      assert.equal(db.getReport(unrelated.id).expires_at, null);
      const kept = db.getReport(inTheirRoom.id);
      assert.equal(kept.room_id, null);
      assert.equal(kept.room_name, null);
      assert.match(kept.target_key, /^track:gone-[0-9a-f]{16}:v1$/, 'the channel id carries its name, so it goes too');
      assert.deepEqual(raw.prepare('SELECT target_key FROM report_dismissals').all(), [{ target_key: 'track:r1:v3' }]);
      assert.ok(db.getReport(unrelated.id));
      assert.deepEqual(raw.prepare("SELECT blocker_id, blocked_id FROM user_blocks").all(), [{ blocker_id: 'owner-a', blocked_id: 'user-c' }]);
      assert.equal(db.getBan('leaver'), undefined);
      assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM room_removals').get().n, 0);

      assert.equal(purgeModerationData(raw, now() + 30 * DAY + 60).deletedTargets, 2);
      assert.equal(db.getReport(about.id), undefined);
      assert.equal(db.getReport(theirRoom.id), undefined);
      assert.ok(db.getReport(unrelated.id));
    });

    it('does not move the date of a report when the person comes back and deletes again', () => {
      raw.exec('DELETE FROM reports;');
      const person = { id: 'boomerang', email: 'boomerang@example.test', name: 'Boomerang', picture: '' };
      db.upsertUser(person);
      const { id } = db.insertReport(report({ kind: 'person', target_key: 'person:boomerang', target_user: 'boomerang' }));
      db.deleteUser('boomerang');
      const date = now() + 10 * DAY;
      raw.prepare('UPDATE reports SET expires_at = ? WHERE id = ?').run(date, id);
      db.upsertUser(person);
      db.deleteUser('boomerang');
      assert.equal(db.getReport(id).expires_at, date);
    });

    it('lets the operator ban the person behind a report after the account is gone', () => {
      raw.exec('DELETE FROM reports; DELETE FROM user_bans; DELETE FROM ban_markers;');
      db.upsertUser({ id: 'runner', email: 'runner@example.test', name: 'Runner', picture: '' });
      const { id } = db.insertReport(report({ kind: 'person', target_key: 'person:runner', target_user: 'runner' }));
      assert.equal(db.banDeletedAccount('runner', 'hate'), null, 'an account that exists gets an ordinary ban');
      db.deleteUser('runner');
      // The deletion was ten days ago.
      raw.prepare('UPDATE reports SET expires_at = expires_at - ? WHERE id = ?').run(10 * DAY, id);
      assert.equal(db.hasBanMarker('runner'), false);
      const until = db.banDeletedAccount(db.getReport(id).target_user, 'hate');
      assert.ok(Math.abs(until - (now() + (729 - 10) * DAY)) <= 5, 'two years count from the deletion, not from the ban');
      assert.equal(db.hasBanMarker('runner'), true);
      assert.equal(db.getBan('runner'), undefined, 'no plain id in the bans');
      assert.ok(!JSON.stringify(db.listBanMarkers()).includes('runner'));
      assert.equal(db.listBanMarkers()[0].expires_at, until);
      assert.equal(db.applyBanMarker('google', 'runner', 'runner'), true);
      assert.equal(db.banDeletedAccount('guest:g9', 'spam'), null, 'a guest id has no sign-in identity');
    });

    it('deletes a report about a deleted account with its decision, and leaves no trace of the id', () => {
      raw.exec('DELETE FROM reports; DELETE FROM report_dismissals;');
      db.upsertUser({ id: 'quitter', email: 'quitter@example.test', name: 'Quitter', picture: '' });
      const about = (who, over = {}) => db.insertReport(report({ kind: 'person', target_key: 'person:quitter', target_user: 'quitter', reporter: db.reporterKey(who), ...over }));
      const first = about('owner-a');
      about('owner-b', { reason: 'hateful' });
      db.deleteUser('quitter');
      assert.equal(db.resolveReports({ id: first.id, status: 'dismissed', scope: 'report' }), 1);
      assert.equal(db.getReport(first.id), undefined);
      const [other] = raw.prepare("SELECT id FROM reports WHERE target_user = 'quitter'").all();
      assert.equal(db.resolveReports({ id: other.id, status: 'dismissed' }), 1);
      assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM reports WHERE target_user = 'quitter'").get().n, 0);
      assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM report_dismissals').get().n, 0, 'a quiet time would keep the id for 30 more days');
    });

    it('takes a report about the next account while one about the deleted account waits', () => {
      raw.exec('DELETE FROM reports; DELETE FROM report_dismissals;');
      const person = { id: 'again', email: 'again@example.test', name: 'Again', picture: '' };
      const file = () => db.insertReport(report({ kind: 'person', target_key: 'person:again', target_user: 'again' }));
      db.upsertUser(person);
      const before = file();
      db.deleteUser('again');
      db.upsertUser(person);
      const after = file();
      assert.equal(after.duplicate, false);
      assert.notEqual(after.id, before.id);
      assert.equal(file().duplicate, true, 'a repeat about the new account is a repeat');
      // Deciding them closes both, and only the one about the new account stays.
      assert.equal(db.resolveReports({ id: after.id, status: 'resolved' }), 2);
      assert.equal(db.getReport(before.id), undefined);
      assert.equal(db.getReport(after.id).status, 'resolved');
    });

    it('says which reports still wait when the deletion is asked for again', () => {
      raw.exec('DELETE FROM reports;');
      db.upsertUser({ id: 'twice', email: 'twice@example.test', name: 'Twice', picture: '' });
      db.insertReport(report({ kind: 'person', target_key: 'person:twice', target_user: 'twice' }));
      const first = db.deleteUser('twice');
      const second = db.deleteUser('twice');
      assert.equal(second.user, false);
      assert.equal(second.reportsKept, 1);
      assert.equal(second.reportsKeptUntil, first.reportsKeptUntil);
      const none = db.deleteUser('never-there');
      assert.deepEqual([none.reportsKept, none.reportsKeptUntil], [0, null]);
    });

    it('keeps a ban as a hashed marker that bans the next account of the identity', () => {
      raw.exec('DELETE FROM user_bans; DELETE FROM ban_markers;');
      db.upsertUser({ id: 'banned-sub', email: 'b@example.test', name: 'B', picture: '' });
      db.addBan('banned-sub', { reason: 'hate' });
      db.deleteUser('banned-sub');

      const markers = db.listBanMarkers();
      assert.equal(markers.length, 1);
      assert.equal(markers[0].identity_hash, db.banMarkerKey('google', 'banned-sub'));
      assert.ok(!JSON.stringify(markers).includes('banned-sub'), 'no plain account id is kept');
      assert.ok(markers[0].expires_at - markers[0].created_at <= 730 * DAY);

      db.upsertUser({ id: 'banned-sub', email: 'b@example.test', name: 'B', picture: '' });
      assert.equal(db.applyBanMarker('google', 'banned-sub', 'banned-sub'), true);
      assert.equal(db.getBan('banned-sub').reason, 'hate');
      assert.equal(db.applyBanMarker('google', 'someone-else', 'someone-else'), false);
    });

    it('lets the operator lift the ban together with its marker', () => {
      raw.exec('DELETE FROM user_bans; DELETE FROM ban_markers;');
      db.addBanMarker('google', 'lifted-sub', 'spam');
      db.addBan('lifted-sub', { reason: 'spam' });
      db.removeBan('lifted-sub');
      assert.equal(db.listBanMarkers().length, 0);
      assert.equal(db.applyBanMarker('google', 'lifted-sub', 'lifted-sub'), false);

      db.addBanMarker('google', 'other-sub', 'spam');
      assert.equal(db.removeBanMarker(db.banMarkerKey('google', 'other-sub')), 1);
      assert.equal(db.listBanMarkers().length, 0);
    });

    it('keeps a marker per sign-in identity, also for Sign in with Apple', () => {
      raw.exec('DELETE FROM user_bans; DELETE FROM ban_markers;');
      const token = () => require('node:crypto').randomBytes(16).toString('hex');
      const apple = { provider: 'apple', subject: '001.banned', email: null, emailVerified: false, name: 'A', picture: '', newUserId: 'apple:001.banned' };
      const { user } = db.signInWithIdentity(apple, token(), now() + 3600);
      db.addBan(user.id, { reason: 'harassment' });
      db.deleteUser(user.id);

      const markers = db.listBanMarkers();
      assert.equal(markers.length, 1);
      assert.equal(markers[0].identity_hash, db.banMarkerKey('apple', '001.banned'));
      assert.ok(!JSON.stringify(markers).includes('001.banned'), 'no plain Apple id is kept');

      // The same Apple ID comes back: the new account is banned at sign-in.
      const again = db.signInWithIdentity(apple, token(), now() + 3600);
      assert.equal(db.applyBanMarker('apple', '001.banned', again.user.id), true);
      assert.equal(db.getBan(again.user.id).reason, 'harassment');
      // Lifting the ban lifts the marker of each of its identities.
      db.removeBan(again.user.id);
      assert.equal(db.listBanMarkers().length, 0);
      assert.equal(db.applyBanMarker('apple', '001.banned', again.user.id), false);
      db.deleteUser(again.user.id);
    });

    it('erases a banned guest id without a marker, and says what went', () => {
      raw.exec('DELETE FROM user_bans; DELETE FROM ban_markers;');
      db.addBan('guest:gone', { reason: 'spam' });
      const deleted = db.deleteUser('guest:gone');
      assert.equal(deleted.user, false);
      assert.equal(deleted.bans, 1);
      assert.equal(deleted.banMarkers, 0);
      assert.equal(db.listBanMarkers().length, 0);
      assert.deepEqual(db.identitiesOf('guest:gone'), []);
      assert.deepEqual(db.identitiesOf('system'), []);
      assert.deepEqual(db.identitiesOf('1234'), [{ provider: 'google', subject: '1234' }]);
    });

    it('leaves no marker when the deleted account was not banned', () => {
      raw.exec('DELETE FROM user_bans; DELETE FROM ban_markers;');
      db.upsertUser({ id: 'clean-sub', email: 'c@example.test', name: 'C', picture: '' });
      db.deleteUser('clean-sub');
      assert.equal(db.listBanMarkers().length, 0);
    });

    it('drops expired markers in the daily cleanup', () => {
      raw.exec('DELETE FROM ban_markers;');
      db.addBanMarker('google', 'old-sub', null);
      raw.prepare('UPDATE ban_markers SET expires_at = ?').run(now() - 1);
      assert.equal(db.applyBanMarker('google', 'old-sub', 'old-sub'), false);
      assert.equal(purgeModerationData(raw).banMarkers, 1);
    });
  });

  describe('blocks and removals against a deleted account', () => {
    const hash = () => db.banMarkerKey('google', 'returner');
    const markers = () => ({
      blocks: raw.prepare('SELECT * FROM block_markers').all(),
      removals: raw.prepare('SELECT * FROM removal_markers').all(),
    });
    const BLOCKED_AT = now() - 40 * DAY;
    const REMOVED_AT = now() - 30 * DAY;
    const leave = () => {
      db.upsertUser({ id: 'returner', email: 'ret@example.test', name: 'Returner', picture: '' });
      db.addBlock('owner-a', 'returner', 'Returner');
      db.addRoomRemoval('r2', 'returner', 'Returner');
      raw.prepare("UPDATE user_blocks SET created_at = ? WHERE blocked_id = 'returner'").run(BLOCKED_AT);
      raw.prepare("UPDATE room_removals SET created_at = ? WHERE user_id = 'returner'").run(REMOVED_AT);
      return db.deleteUser('returner');
    };

    before(() => {
      raw.exec('DELETE FROM user_blocks; DELETE FROM room_removals; DELETE FROM block_markers; DELETE FROM removal_markers;');
    });

    it('keeps them as keyed hashes of the sign-in identity, without a name', () => {
      const deleted = leave();
      assert.equal(deleted.blockMarkers, 1);
      assert.equal(deleted.removalMarkers, 1);
      const kept = markers();
      assert.deepEqual(kept.blocks.map((m) => [m.identity_hash, m.blocker_id]), [[hash(), 'owner-a']]);
      assert.deepEqual(kept.removals.map((m) => [m.identity_hash, m.room_id]), [[hash(), 'r2']]);
      assert.ok(!JSON.stringify(kept).includes('eturner'), 'neither the id nor the name');
      for (const m of [...kept.blocks, ...kept.removals]) assert.ok(m.expires_at - now() <= 730 * DAY);
      assert.deepEqual([kept.blocks[0].created_at, kept.removals[0].created_at], [BLOCKED_AT, REMOVED_AT], 'not when the account went');
      assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM user_blocks WHERE blocked_id = 'returner'").get().n, 0);
      assert.equal(db.isRemovedFromRoom('r2', 'returner'), false);
    });

    it('blocks and keeps out the next account of the identity, without its new name and when it came', () => {
      db.upsertUser({ id: 'returner', email: 'ret@example.test', name: 'Back Again', picture: '' });
      assert.deepEqual(db.applyIdentityMarkers('google', 'returner', 'returner'), { blockers: ['owner-a'], rooms: ['r2'] });
      assert.deepEqual(db.listBlocks('owner-a').filter((b) => b.blocked_id === 'returner'), [{ blocked_id: 'returner', blocked_name: '', created_at: BLOCKED_AT }]);
      assert.equal(db.isRemovedFromRoom('r2', 'returner'), true);
      assert.deepEqual(db.listRoomRemovals('r2').filter((r) => r.user_id === 'returner').map((r) => [r.label, r.created_at]), [['', REMOVED_AT]]);
      assert.deepEqual(markers(), { blocks: [], removals: [] }, 'the markers turned back into rows');
      assert.deepEqual(db.applyIdentityMarkers('google', 'returner', 'returner'), { blockers: [], rooms: [] });
      assert.deepEqual(db.applyIdentityMarkers('google', 'stranger', 'stranger'), { blockers: [], rooms: [] });
    });

    it('drops them with the blocker\'s account and with the channel', () => {
      leave();
      db.upsertUser({ id: 'owner-z', email: 'z@example.test', name: 'Z', picture: '' });
      db.createRoom({ id: 'rz', name: 'Room Z', description: '', owner_id: 'owner-z', color: 'x', is_public: 1, password: null });
      db.upsertUser({ id: 'returner', email: 'ret@example.test', name: 'Returner', picture: '' });
      db.addBlock('owner-z', 'returner', 'Returner');
      db.addRoomRemoval('rz', 'returner', 'Returner');
      db.deleteUser('returner');
      assert.equal(markers().blocks.length, 2);
      assert.equal(markers().removals.length, 2);
      assert.equal(db.deleteUser('owner-z').ownBlockMarkers, 1, 'the blocker\'s own marker goes with their account');
      assert.deepEqual(markers().blocks.map((m) => m.blocker_id), ['owner-a']);
      assert.deepEqual(markers().removals.map((m) => m.room_id), ['r2'], 'the channel went with its owner');
      raw.prepare("DELETE FROM rooms WHERE id = 'r2'").run();
      assert.equal(markers().removals.length, 0, 'a channel deleted later takes its markers too');
    });

    it('drops them two years after the deletion, in the daily cleanup', () => {
      const returner = () => db.upsertUser({ id: 'returner', email: 'ret@example.test', name: 'Returner', picture: '' });
      const leftTwoYearsAgo = () => {
        returner();
        db.addBlock('owner-a', 'returner', 'Returner');
        db.addRoomRemoval('r1', 'returner', 'Returner');
        db.deleteUser('returner');
        for (const table of ['block_markers', 'removal_markers']) raw.prepare(`UPDATE ${table} SET expires_at = ?`).run(now() - 1);
      };
      leftTwoYearsAgo();
      returner();
      assert.deepEqual(db.applyIdentityMarkers('google', 'returner', 'returner'), { blockers: [], rooms: [] }, 'an expired marker applies no more');
      leftTwoYearsAgo();
      const { blockMarkers, removalMarkers } = purgeModerationData(raw);
      assert.deepEqual([blockMarkers, removalMarkers], [1, 1]);
      assert.deepEqual(markers(), { blocks: [], removals: [] });
    });

    it('leaves none for a guest id', () => {
      raw.exec('DELETE FROM user_blocks; DELETE FROM block_markers;');
      db.addBlock('owner-a', 'guest:someone', null);
      assert.deepEqual(db.keepMarkersOf('guest:someone'), { blockMarkers: 0, removalMarkers: 0 });
    });

    it('keeps them for an account signed in with Apple, and applies them to the next account of that Apple ID', () => {
      raw.exec('DELETE FROM user_blocks; DELETE FROM room_removals; DELETE FROM block_markers; DELETE FROM removal_markers;');
      db.upsertUser({ id: 'owner-ap', email: 'owner-ap@example.test', name: 'AP', picture: '' });
      db.createRoom({ id: 'r-ap', name: 'Room AP', description: '', owner_id: 'owner-ap', color: 'x', is_public: 1, password: null });
      const token = () => require('node:crypto').randomBytes(16).toString('hex');
      const apple = { provider: 'apple', subject: '002.blocked', email: null, emailVerified: false, name: 'Old Name', picture: '', newUserId: 'apple:002.blocked' };
      const first = db.signInWithIdentity(apple, token(), now() + 3600).user;
      db.addBlock('owner-ap', first.id, 'Old Name');
      db.addRoomRemoval('r-ap', first.id, 'Old Name');
      const deleted = db.deleteUser(first.id);
      assert.equal(deleted.blockMarkers, 1);
      assert.equal(deleted.removalMarkers, 1);
      const kept = markers();
      const appleHash = db.banMarkerKey('apple', '002.blocked');
      assert.deepEqual(kept.blocks.map((m) => [m.identity_hash, m.blocker_id]), [[appleHash, 'owner-ap']]);
      assert.deepEqual(kept.removals.map((m) => [m.identity_hash, m.room_id]), [[appleHash, 'r-ap']]);
      assert.ok(!/002\.blocked|Old Name/.test(JSON.stringify(kept)), 'neither the Apple ID nor the name');

      // A Google account with the same subject is someone else.
      assert.deepEqual(db.applyIdentityMarkers('google', '002.blocked', '002.blocked'), { blockers: [], rooms: [] });
      // The same Apple ID signs in again, now without a name.
      const again = db.signInWithIdentity({ ...apple, name: null }, token(), now() + 3600).user;
      assert.deepEqual(db.applyIdentityMarkers('apple', '002.blocked', again.id), { blockers: ['owner-ap'], rooms: ['r-ap'] });
      assert.deepEqual(db.listBlocks('owner-ap').map((b) => b.blocked_id), [again.id]);
      assert.equal(db.isRemovedFromRoom('r-ap', again.id), true);
      assert.deepEqual(markers(), { blocks: [], removals: [] }, 'the markers turned back into rows');
      db.deleteUser(again.id);
      db.deleteUser('owner-ap');
    });
  });

  describe('after a rollback', () => {
    // What an account deletion by a version without migration 013's code left:
    // the users row is gone, the moderation rows about the account are not.
    before(() => {
      raw.exec('DELETE FROM reports; DELETE FROM user_bans; DELETE FROM user_blocks; DELETE FROM room_removals; DELETE FROM ban_markers; DELETE FROM block_markers; DELETE FROM removal_markers; DELETE FROM report_dismissals;');
      for (const id of ['gone-sub', 'gone-blocker']) db.upsertUser({ id, email: `${id}@example.test`, name: id, picture: '' });
      db.insertReport(report({ kind: 'person', target_key: 'person:gone-sub', target_user: 'gone-sub', reporter: db.reporterKey('owner-a') }));
      const decided = db.insertReport(report({ kind: 'track', target_key: 'track:r1:v9', target_user: 'gone-sub', reporter: db.reporterKey('owner-a') }));
      db.resolveReports({ id: decided.id, status: 'resolved' });
      db.insertReport(report({ kind: 'person', target_key: 'person:user-c', target_user: 'user-c', reporter: db.reporterKey('gone-sub'), note: 'their words' }));
      db.insertReport(report({ kind: 'person', target_key: 'person:system', target_user: 'system', reporter: db.reporterKey('owner-a') }));
      db.insertReport(report({ kind: 'person', target_key: 'person:guest:g1', target_user: 'guest:g1', reporter: db.reporterKey('owner-a') }));
      db.addBan('gone-sub', { reason: 'slurs' });
      db.addBan('guest:g2', { reason: 'spam' });
      db.addBlock('owner-a', 'gone-sub', 'Gone');
      db.addBlock('gone-blocker', 'user-c', 'User C');
      db.addBlock('owner-a', 'guest:g3', null);
      db.addRoomRemoval('r1', 'gone-sub', 'Gone');
      db.addRoomRemoval('r1', 'guest:g4', null);
      // An account that only a quiet time still names, and quiet times that stay.
      const quiet = raw.prepare("INSERT INTO report_dismissals (reporter, target_key, reason, until) VALUES (?, ?, 'spam', ?)");
      for (const key of ['person:gone-quiet', 'person:user-c', 'person:guest:g5', 'track:r1:v8', 'track:gone-room:v8']) quiet.run('someone', key, now() + DAY);
      quiet.run(db.reporterKey('gone-sub'), 'track:r1:v6', now() + DAY);
      // Reports about and in a channel that is gone.
      db.createRoom({ id: 'gone-room', name: 'Gone Room', description: '', owner_id: 'owner-b', color: 'x', is_public: 1, password: null });
      const there = { room_id: 'gone-room', room_name: 'Gone Room', reporter: db.reporterKey('owner-a') };
      db.insertReport(report({ ...there, kind: 'track', target_key: 'track:gone-room:v7', target_user: 'user-c' }));
      db.insertReport(report({ ...there, target_key: 'room:gone-room', target_user: 'owner-b' }));
      // The old code: the rows go, with no thought for the rows above.
      raw.pragma('foreign_keys = OFF');
      raw.prepare("DELETE FROM users WHERE id IN ('gone-sub', 'gone-blocker')").run();
      raw.prepare("DELETE FROM rooms WHERE id = 'gone-room'").run();
      raw.pragma('foreign_keys = ON');
    });

    it('clears what deleted accounts and channels left at the next start, and keeps markers like a deletion', () => {
      const counts = db.purgeOrphanedModeration();
      assert.deepEqual(counts, {
        accounts: 3, rooms: 1, reports: 1, reportsDecided: 1, reportsKept: 1, dismissals: 3, bans: 1, banMarkers: 1,
        blocks: 2, blockMarkers: 1, removals: 1, removalMarkers: 1,
      });
      assert.equal(db.listBanMarkers()[0].identity_hash, db.banMarkerKey('google', 'gone-sub'));
      assert.deepEqual(raw.prepare('SELECT blocker_id FROM block_markers').all(), [{ blocker_id: 'owner-a' }]);
      assert.deepEqual(raw.prepare('SELECT room_id FROM removal_markers').all(), [{ room_id: 'r1' }]);
      const [waiting, ...others] = raw.prepare('SELECT target_user, expires_at FROM reports WHERE expires_at IS NOT NULL').all();
      assert.equal(waiting.target_user, 'gone-sub');
      assert.ok(Math.abs(waiting.expires_at - (now() + 29 * DAY)) <= 5);
      assert.equal(others.length, 0);
      assert.deepEqual(
        raw.prepare('SELECT target_key FROM report_dismissals ORDER BY target_key').all().map((r) => r.target_key),
        ['person:guest:g5', 'person:user-c', 'track:r1:v8'],
      );
      const inGoneRoom = raw.prepare("SELECT room_id, room_name, target_key FROM reports WHERE target_key LIKE 'track:gone-%'").all();
      assert.equal(inGoneRoom.length, 1);
      assert.match(inGoneRoom[0].target_key, /^track:gone-[0-9a-f]{16}:v7$/);
      assert.deepEqual([inGoneRoom[0].room_id, inGoneRoom[0].room_name], [null, null]);
      assert.equal(raw.prepare("SELECT room_name FROM reports WHERE target_key = 'room:gone-room'").get().room_name, 'Gone Room', 'a report about the channel itself keeps its name');
      const left = JSON.stringify([
        raw.prepare('SELECT target_user, note FROM reports WHERE expires_at IS NULL').all(),
        raw.prepare('SELECT * FROM user_bans').all(),
        raw.prepare('SELECT blocker_id, blocked_id FROM user_blocks').all(),
        raw.prepare('SELECT user_id FROM room_removals').all(),
      ]);
      assert.ok(!left.includes('gone-'), 'nothing else names the deleted accounts');
      assert.ok(!left.includes('their words'));
      for (const kept of ['system', 'guest:g1', 'guest:g2', 'guest:g3', 'guest:g4']) assert.ok(left.includes(kept), kept);
    });

    it('finds nothing the second time', () => {
      const { accounts, rooms } = db.purgeOrphanedModeration();
      assert.deepEqual([accounts, rooms], [0, 0]);
    });
  });
});
