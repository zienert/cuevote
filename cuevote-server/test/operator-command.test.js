// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// The operator's own command (scripts/operator.js), run as they run it: in the
// folder of the database, while the server has it open.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const Database = require('better-sqlite3');
const { makeWorkDir } = require('./helpers/server');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'operator.js');
const LOCALES = path.join(__dirname, '..', '..', 'cuevote-client', 'src', 'contexts', 'translations', 'locales');
const JANUARY = Date.UTC(2026, 0, 2, 12) / 1000;

const cwd = process.cwd();
let dir;
let db;
let raw;

// Like a person at the terminal: what they type goes in, what they read comes out.
const run = (args, { typed = '', folder = dir } = {}) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: folder, input: typed, encoding: 'utf8', env: { PATH: process.env.PATH, NODE_ENV: 'production' },
  });
  return { status, stdout, stderr };
};
const mails = (text) => {
  const [, english, dutch] = text.split(/\n---- (?:English|Nederlands)\n/);
  return { english: english.trim(), dutch: dutch.slice(0, dutch.indexOf('\n----')).trim() };
};

before(() => {
  dir = makeWorkDir();
  process.chdir(dir); // db.js opens ./cuevote.db
  db = require('../db');
  raw = new Database(path.join(dir, 'cuevote.db'));
  for (const id of ['owner', 'singer', 'other']) db.upsertUser({ id: `g-${id}`, email: `${id}@example.test`, name: `Person ${id}`, picture: '' });
  db.upsertUser({ id: 'g-nomail', name: 'Person nomail', picture: '' });
  const create = (id, name, owner = 'g-owner') => db.createRoom({ id, name, description: '', owner_id: owner, color: 'x', is_public: 1, password: null });
  create('late-1', 'Late Night');
  raw.prepare("UPDATE rooms SET description = 'Hosted by\u0007Person owner' WHERE id = 'late-1'").run();
  create('late-2', 'Late \u001b[31mNight\u202e Two');
  create('late-3', 'Late Three', 'g-nomail');
  create('late-4', 'Late Four');
});

after(() => {
  raw.close();
  process.chdir(cwd);
  fs.rmSync(dir, { recursive: true, force: true });
});

const file = (over) => db.insertReport({ kind: 'person', reason: 'harassment', target_key: 'person:g-singer', target_user: 'g-singer', target_name: 'Shown Singer', room_id: 'late-1', room_name: 'Late Night', reporter: db.reporterKey('g-other'), ...over }).id;

describe("the operator's command", () => {
  it('prints the mail to somebody who is banned, by pseudonym or by the number of the report', () => {
    const id = file();
    db.addBan('g-singer', { reason: `report #${id}: harassment`, reportId: id });
    raw.prepare("UPDATE user_bans SET created_at = ? WHERE user_id = 'g-singer'").run(JANUARY);
    const byTag = run(['ban', db.personTag('g-singer')]);
    assert.deepEqual([byTag.status, byTag.stderr], [0, '']);
    assert.equal(run(['ban', String(id)]).stdout, byTag.stdout);
    assert.match(byTag.stdout, /Mail address: singer@example\.test\n/);
    const { english, dutch } = mails(byTag.stdout);
    assert.equal(english, `Subject: Your account on CueVote

You can no longer create channels, suggest or vote on CueVote, and your channels are not in the lobby. Your suggestions that had not played yet and your votes on upcoming songs were removed. If you had planned a programme, it has ended, and you cannot plan new ones. You can still watch and listen. Reason: Harassment or bullying. What we saw: [a sentence of your own]. This breaks our Content Rules. We acted on a report. A person decided this on 2 January 2026. It applies until we lift it. If you disagree, write to abuse@cuevote.com and a person looks at it again. You can also go to court.`);
    assert.equal(dutch, `Onderwerp: Je account op CueVote

Je kunt op CueVote geen kanalen meer aanmaken, niets meer voorstellen en niet meer stemmen. Je kanalen staan niet meer in de lobby. Je voorstellen die nog niet waren afgespeeld en je stemmen op komende nummers zijn verwijderd. Had je een programma gepland, dan is dat gestopt. Nieuwe programma's plannen kan niet meer. Kijken en luisteren kan nog wel. Reden: Intimidatie of pesten. Wat we zagen: [een eigen zin]. Dat is in strijd met onze regels voor inhoud. Dit gebeurde na een melding. Een mens heeft dit op 2 januari 2026 besloten. Het geldt totdat we het opheffen. Ben je het er niet mee eens, schrijf dan naar abuse@cuevote.com. Dan kijkt een mens er opnieuw naar. Je kunt ook naar de rechter gaan.`);
    // Nothing of who reported.
    for (const trace of ['g-other', 'other@example.test', 'Person other', db.reporterKey('g-other'), 'R-']) assert.ok(!byTag.stdout.includes(trace), trace);
  });

  it("keeps the operator's own words about a ban out of the mail", () => {
    db.addBan('g-other', { reason: 'third time, see the mail of May' });
    const { stdout } = run(['ban', db.personTag('g-other')]);
    const { english, dutch } = mails(stdout);
    assert.match(stdout, /noted as: third time, see the mail of May/);
    assert.ok(!`${english}${dutch}`.includes('third time'));
    assert.match(english, /Reason: \[reason\]\. .* We found this ourselves\./);
    assert.match(dutch, /Reden: \[reden\]\. .* We hebben dit zelf gezien\./);
  });

  it('says why nobody can write to a guest, a deleted account or one without an address', () => {
    db.addBan('guest:abc', { reason: 'spam' });
    db.addBan('g-gone', { reason: 'spam' });
    db.addBan('g-nomail', { reason: 'spam' });
    for (const [id, why] of [['guest:abc', 'This is a guest without an account.'], ['g-gone', 'The account is deleted.'], ['g-nomail', 'The account has no confirmed address.']]) {
      const { status, stdout } = run(['ban', db.personTag(id)]);
      assert.equal(status, 0);
      assert.ok(stdout.includes(`Mail address: none. ${why}`), id);
      assert.ok(!stdout.includes('Subject:'), id);
    }
    db.removeBan('g-nomail');
  });

  it('prints the mail about a channel that is out of the lobby or closed', () => {
    db.setRoomUnlisted('late-1', 'illegal');
    raw.prepare("UPDATE rooms SET unlisted_at = ? WHERE id = 'late-1'").run(JANUARY);
    const { stdout } = run(['channel', 'LATE-1']);
    assert.match(stdout, /^Channel: +Late Night\nId: +late-1\nDescription: +Hosted by Person owner\n/, 'and what the tools leave out');
    let { english, dutch } = mails(stdout);
    assert.equal(english, `Subject: Your channel “Late Night” on CueVote

We took your channel “Late Night” out of the lobby on 2 January 2026. It stays out until we put it back. Reason: Breaks the law (for example copyright infringement). What we saw: [a sentence of your own]. This breaks our Content Rules. This also breaks the law: [which law]. We found this ourselves. Everyone with the link can still join. A person decided this. If you disagree, write to abuse@cuevote.com and a person looks at it again. You can also go to court.`);
    assert.equal(dutch, `Onderwerp: Je kanaal “Late Night” op CueVote

We hebben je kanaal “Late Night” op 2 januari 2026 uit de lobby gehaald. Het blijft eruit totdat we het terugzetten. Reden: In strijd met de wet (bijvoorbeeld inbreuk op het auteursrecht). Wat we zagen: [een eigen zin]. Dat is in strijd met onze regels voor inhoud. Dit is ook in strijd met de wet: [welke wet]. We hebben dit zelf gezien. Iedereen met de link kan nog meedoen. Een mens heeft dit besloten. Ben je het er niet mee eens, schrijf dan naar abuse@cuevote.com. Dan kijkt een mens er opnieuw naar. Je kunt ook naar de rechter gaan.`);

    // The earlier report about somebody in the channel was before the decision now.
    raw.prepare("UPDATE reports SET created_at = ? WHERE room_id = 'late-1'").run(JANUARY - 60);
    db.setRoomClosed('late-1', 'spam');
    raw.prepare("UPDATE rooms SET closed_at = ? WHERE id = 'late-1'").run(JANUARY);
    ({ english, dutch } = mails(run(['channel', 'late-1']).stdout));
    assert.match(english, /\n\nWe closed your channel “Late Night” on 2 January 2026\. Nobody can open it\. It stays closed until we open it again\. Reason: Spam or scam\. .* We acted on a report\. A person decided this\./);
    assert.match(dutch, /\n\nWe hebben je kanaal “Late Night” op 2 januari 2026 gesloten\. Niemand kan het openen\. Het blijft gesloten totdat we het weer openen\. Reden: Spam of oplichting\. .* Dit gebeurde na een melding\. Een mens heeft dit besloten\./);
    assert.ok(!`${english}${dutch}`.includes('link'), 'nobody gets in with the link');

    const none = run(['channel', 'late-4']);
    assert.match(none.stdout, /Mail address: owner@example\.test\n.*there is no mail to send/s);
    assert.ok(!none.stdout.includes('Subject:'));
    db.setRoomClosed('late-3', 'spam');
    assert.ok(!run(['channel', 'late-3']).stdout.includes('Subject:'), 'no address, no mail');
  });

  it('prints the mail about a programme the operator stopped', () => {
    const programme = (over) => db.saveRoomProgramme({ room_id: 'late-4', id: 'p1', title: 'Quiz\u001b[31m night', starts_at: JANUARY * 1000, items_json: '[]', lengths_json: null, ended_at: null, region: null, ...over });
    assert.match(run(['programme', 'late-4']).stdout, /This channel has no programme\./);
    programme();
    const coming = run(['programme', 'late-4']);
    assert.deepEqual([coming.status, coming.stderr], [0, '']);
    assert.match(coming.stdout, /Programme: +Quiz \[31m night\nStart: +2 January 2026\nIts host\n/);
    assert.match(coming.stdout, /Mail address: owner@example\.test\nNobody stopped this programme: there is no mail to send\./);
    assert.ok(!coming.stdout.includes('Subject:'));

    programme({ title: 'Quiz', ended_at: (JANUARY + 86400) * 1000 });
    const { stdout } = run(['programme', 'LATE-4']);
    assert.match(stdout, /Stopped on 3 January 2026\. Send the mail only if you stopped it, and not its host\./);
    let { english, dutch } = mails(stdout);
    assert.equal(english, `Subject: Your programme “Quiz” on CueVote

We stopped your programme “Quiz” in the channel “Late Four” on 3 January 2026. Reason: [reason]. What we saw: [a sentence of your own]. This breaks our terms. We found this ourselves. A person decided this. If you disagree, write to abuse@cuevote.com and a person looks at it again. You can also go to court.`);
    assert.equal(dutch, `Onderwerp: Je programma “Quiz” op CueVote

We hebben je programma “Quiz” in het kanaal “Late Four” op 3 januari 2026 gestopt. Reden: [reden]. Wat we zagen: [een eigen zin]. Dat is in strijd met onze voorwaarden. We hebben dit zelf gezien. Een mens heeft dit besloten. Ben je het er niet mee eens, schrijf dan naar abuse@cuevote.com. Dan kijkt een mens er opnieuw naar. Je kunt ook naar de rechter gaan.`);

    // A programme needs no name, and a report may have come first.
    programme({ title: '', ended_at: JANUARY * 1000 });
    raw.prepare('UPDATE reports SET created_at = ? WHERE id = ?').run(JANUARY - 60, file({ kind: 'room', target_key: 'room:late-4', target_user: 'g-owner', room_id: 'late-4', room_name: 'Late Four' }));
    ({ english, dutch } = mails(run(['programme', 'late-4']).stdout));
    assert.match(english, /^Subject: Your programme on CueVote\n\nWe stopped your programme in the channel “Late Four” on .* We acted on a report\./);
    assert.match(dutch, /^Onderwerp: Je programma op CueVote\n\nWe hebben je programma in het kanaal “Late Four” op .* gestopt\. .* Dit gebeurde na een melding\./);
    assert.deepEqual([run(['programme', 'no-such-channel']).status, run(['programme']).status], [1, 1]);
  });

  it('prints the mail about a video that is blocked everywhere, to whoever a report names', () => {
    const key = 'lmnopqrstuv';
    assert.deepEqual([run(['video', key]).status, run(['video']).status], [1, 1]);
    db.blockVideo(key, 'illegal');
    raw.prepare('UPDATE blocked_videos SET created_at = ?').run(JANUARY);
    const unknown = run(['video', key]);
    assert.deepEqual([unknown.status, unknown.stderr], [0, '']);
    assert.match(unknown.stdout, /^Video: +title no longer stored \(lmnopqrstuv\)\nBlocked since 2 January 2026, reason: illegal\nNo report names somebody who added it\. The answer to the block named whoever had it: add those pseudonyms\.\n/);
    assert.match(mails(unknown.stdout).english, /^Subject: “\[title\]” on CueVote\n\nWe removed “\[title\]” from CueVote on /);

    // Two reports about one person, and one about the Auto-DJ, which came later.
    const about = (over) => file({ kind: 'track', target_key: `track:late-2:${key}`, room_id: 'late-2', room_name: 'Late Two', video_id: key, video_title: 'A\u001b[31m Song', video_title_at: 1, ...over });
    const first = about({});
    about({ reporter: db.reporterKey('g-owner') });
    about({ target_user: null, target_name: null, reporter: 'R-somebody' });
    raw.prepare('UPDATE reports SET created_at = ? WHERE id = ?').run(JANUARY - 60, first);
    const { stdout } = run(['video', key]);
    assert.match(stdout, new RegExp(`Added by somebody whom report #${first} is about\nPseudonym: +${db.personTag('g-singer')}\nName: +Person singer\nMail address: singer@example\\.test\n`));
    assert.equal(stdout.match(/Added by/g).length, 1);

    // Whoever had it, as the answer to the block named them. One deleted the account since.
    const named = run(['video', key, db.personTag('g-other'), db.personTag('g-singer'), 'P-00000000']);
    assert.equal(named.status, 0);
    assert.match(named.stdout, new RegExp(`\nP-00000000: no such account, or deleted since\nSomebody who had it in a queue or a programme\nPseudonym: +${db.personTag('g-other')}\nName: +Person other\nMail address: other@example\\.test\nAdded by somebody whom report #${first} is about\nPseudonym: +${db.personTag('g-singer')}\n`));
    assert.equal(named.stdout.match(/Mail address/g).length, 2, 'each person once');
    assert.deepEqual(mails(named.stdout), mails(stdout));
    const { english, dutch } = mails(stdout);
    assert.equal(english, `Subject: “A [31m Song” on CueVote

We removed “A [31m Song” from CueVote on 2 January 2026. It cannot play in any channel until we allow it again. Reason: Breaks the law (for example copyright infringement). What we saw: [a sentence of your own]. This breaks our Content Rules. This also breaks the law: [which law]. We acted on a report. A person decided this. If you disagree, write to abuse@cuevote.com and a person looks at it again. You can also go to court.`);
    assert.equal(dutch, `Onderwerp: “A [31m Song” op CueVote

We hebben “A [31m Song” op 2 januari 2026 van CueVote verwijderd. Het kan in geen enkel kanaal worden afgespeeld totdat we het weer toestaan. Reden: In strijd met de wet (bijvoorbeeld inbreuk op het auteursrecht). Wat we zagen: [een eigen zin]. Dat is in strijd met onze regels voor inhoud. Dit is ook in strijd met de wet: [welke wet]. Dit gebeurde na een melding. Een mens heeft dit besloten. Ben je het er niet mee eens, schrijf dan naar abuse@cuevote.com. Dan kijkt een mens er opnieuw naar. Je kunt ook naar de rechter gaan.`);
    for (const trace of ['g-owner', 'Person owner', db.reporterKey('g-owner'), 'R-somebody']) assert.ok(!stdout.includes(trace), 'not who reported');
    raw.prepare('DELETE FROM reports WHERE video_id = ?').run(key);
  });

  it('shows what the AI tools leave out of a report, with nothing a terminal would obey', () => {
    const id = file({
      kind: 'track', target_key: 'track:late-2:abcdefghijk', reporter: db.reporterKey('g-owner'), note: 'Look\u001b]0;x\u0007 here\nand there',
      room_id: 'late-2', room_name: 'Late \u001b[31mNight\u202e Two', video_id: 'abcdefghijk', video_title: 'A Song', video_title_at: 1,
    });
    const { status, stdout } = run(['report', String(id)]);
    assert.equal(status, 0);
    for (const line of ['Note:         Look ]0;x  here and there', 'Channel:      Late  [31mNight  Two (late-2)', 'Video:        A Song (abcdefghijk)', 'Shown as:     Shown Singer', 'Name:         Person singer', 'Mail address: singer@example.test']) {
      assert.ok(stdout.replace(/ +/g, ' ').includes(line.replace(/ +/g, ' ')), line);
    }
    assert.ok(!/[^\P{Cc}\n]|[\u202a-\u202e]/u.test(stdout));
    for (const trace of ['g-owner', db.reporterKey('g-owner'), 'R-']) assert.ok(!stdout.includes(trace), 'not who reported');
    raw.prepare('UPDATE reports SET video_title = NULL WHERE id = ?').run(id);
    assert.match(run(['report', String(id)]).stdout, /title no longer stored \(abcdefghijk\)/);
  });

  it('finds an account by its address, asked for and not taken from the command line', () => {
    const { status, stdout, stderr } = run(['account'], { typed: 'Owner@Example.test\n' });
    assert.deepEqual([status, stderr], [0, 'Mail address: ']);
    assert.match(stdout, new RegExp(`Pseudonym: +${db.personTag('g-owner')}\n`));
    assert.match(stdout, /Channels: +3\n/);
    const tag = db.personTag('g-owner');
    assert.ok(stdout.includes(`curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" http://127.0.0.1:8081/admin/users/${tag}/gdpr-delete\n`));
    assert.ok(stdout.includes(`gdpr_delete_user of cuevote-mcp, person: ${tag}\n`));
    assert.ok(!stdout.includes('g-owner'), 'no account id in the history of the shell');
    // The proof comes first, and it is one for the account, not for the address.
    assert.match(stdout, /First make sure that the account is theirs\.[^]*They can still sign in: [^]*They cannot: [^]*curl /);
    assert.match(stdout, /Channels: +3\n +Late +\[31mNight +Two \(late-2\)\n +Late Four \(late-4\)\n +Late Night \(late-1\)\n/);
    for (const typed of ['nobody@example.test\n', '\n', '']) {
      const missing = run(['account'], { typed });
      assert.deepEqual([missing.status, missing.stdout, missing.stderr], [1, '', 'Mail address: No account has this address.\n'], 'the address is not repeated');
    }
    assert.equal(run(['account', 'owner@example.test']).status, 1);

    // The server makes the key of the pseudonyms when it first needs one.
    const key = raw.prepare("SELECT * FROM server_config WHERE key = 'report_key_secret'").get();
    raw.prepare("DELETE FROM server_config WHERE key = 'report_key_secret'").run();
    const early = run(['account'], { typed: 'owner@example.test\n' }).stdout;
    raw.prepare('INSERT INTO server_config (key, value) VALUES (?, ?)').run(key.key, key.value);
    assert.match(early, /Pseudonym: +none yet\n/);
    assert.match(early, /\/admin\/users\/g-owner\/gdpr-delete$/m);
    assert.ok(!early.includes('gdpr_delete_user'));
  });

  it('finds every account of an address, whichever of them holds it, and how it signs in', () => {
    const signIn = (provider, subject, extra) => db.signInWithIdentity({
      provider, subject, email: 'Both@example.test', emailVerified: true, name: `Person ${subject}`, picture: '',
      newUserId: provider === 'apple' ? `apple:${subject}` : subject, ...extra,
    }, crypto.randomBytes(32).toString('hex'), Math.floor(Date.now() / 1000) + 3600).user.id;
    const ids = [signIn('google', 'g-both'), signIn('apple', 'a-both')];
    raw.prepare("UPDATE users SET created_at = ? WHERE id = 'g-both'").run(JANUARY);
    signIn('google', 'g-claims', { emailVerified: false });
    const { stdout } = run(['account'], { typed: ' both@EXAMPLE.test\n' });
    const [google, apple] = ids.map((id) => db.personTag(id));
    assert.match(stdout, /^2 accounts go with this address\. They can belong to different people\.\n/);
    assert.ok(stdout.includes(`Pseudonym:    ${google}\nName:         Person g-both\nMail address: none. Another account has signed in with it since.\nSigns in with: Google\n`), stdout);
    assert.ok(stdout.includes(`Pseudonym:    ${apple}\nName:         Person a-both\nMail address: Both@example.test\nSigns in with: Apple\n`), stdout);
    for (const person of [google, apple]) assert.ok(stdout.includes(`/admin/users/${person}/gdpr-delete\n`));
    assert.match(stdout, /First make sure that the account is theirs, each one that you delete\./);
    for (const id of ids) assert.ok(!stdout.includes(`users/${id}`), 'no account id in the history of the shell');

    // Apple stops passing mail on when the person switches it off.
    db.setAppleRelayEmail('a-both', 'disabled');
    db.addBan(ids[1], { reason: 'spam' });
    const ban = run(['ban', apple]).stdout;
    assert.match(ban, /Mail address: none\. They get no mail through Apple any more\.\n/);
    assert.ok(!ban.includes('Subject:'));
    for (const id of [...ids, 'g-claims']) db.deleteUser(id);
    db.removeBan(ids[1]);
  });

  it('changes nothing, and says plainly what it could not find', () => {
    raw.pragma('wal_checkpoint(TRUNCATE)');
    const digest = () => crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, 'cuevote.db'))).digest('hex');
    const [before, files] = [digest(), fs.readdirSync(dir).sort()];
    for (const args of [['ban', db.personTag('g-singer')], ['channel', 'late-1'], ['report', '1']]) assert.equal(run(args).status, 0);
    run(['account'], { typed: 'owner@example.test\n' });
    for (const args of [['ban', 'P-00000000'], ['ban', '999'], ['channel', 'nowhere'], ['report', '999'], ['report', 'x'], [], ['delete', 'x'], ['toString', 'x']]) {
      const { status, stdout, stderr } = run(args);
      assert.deepEqual([status, stdout], [1, ''], args.join(' '));
      assert.match(stderr, /^(No |Usage: )/);
    }
    assert.deepEqual([digest(), fs.readdirSync(dir).sort()], [before, files]);
    assert.equal(raw.prepare('PRAGMA wal_checkpoint(PASSIVE)').get().log, 0, 'nothing waits to be written either');

    // Nor does it write what a server that was killed left behind.
    raw.prepare("UPDATE rooms SET last_active_at = last_active_at + 1 WHERE id = 'late-4'").run();
    const left = makeWorkDir();
    const both = ['cuevote.db', 'cuevote.db-wal'];
    const contents = (folder) => both.map((name) => crypto.createHash('sha256').update(fs.readFileSync(path.join(folder, name))).digest('hex'));
    for (const name of both) fs.copyFileSync(path.join(dir, name), path.join(left, name));
    const as = contents(left);
    assert.match(run(['channel', 'late-1'], { folder: left }).stdout, /Late Night/);
    assert.deepEqual(contents(left), as);
    fs.rmSync(left, { recursive: true, force: true });

    const empty = makeWorkDir();
    const { status, stderr } = run(['report', '1'], { folder: empty });
    assert.deepEqual([status, stderr, fs.readdirSync(empty)], [1, 'No cuevote.db here. Run this in the folder of the server.\n', []]);
    fs.rmSync(empty, { recursive: true, force: true });
  });

  it('words the reasons as the app does', async () => {
    const [en, nl] = await Promise.all(['en', 'nl'].map(async (code) => (await import(pathToFileURL(path.join(LOCALES, `${code}.js`)).href)).default.safety.reason));
    const [, list] = fs.readFileSync(SCRIPT, 'utf8').match(/const REASONS = (\{[\s\S]*?\n\});/);
    const words = new Function(`return ${list}`)();
    assert.deepEqual(Object.keys(words), [...require('../moderation').REPORT_REASONS]);
    for (const [reason, texts] of Object.entries(words)) assert.deepEqual(texts, [en[reason], nl[reason]], reason);
  });
});
