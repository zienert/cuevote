// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// What the operator needs to know about a person and what the AI tools of
// cuevote-mcp do not show: names, mail addresses and what people wrote. Run it
// on the server, in the folder of the database:
//
//   node scripts/operator.js ban P-1a2b3c4d    who is banned, and the mail to them (or a report's number)
//   node scripts/operator.js channel <id>      whose channel it is, and the mail about it
//   node scripts/operator.js programme <id>    the programme of a channel, and the mail after you stopped it
//   node scripts/operator.js video <id> P-…    a video you blocked everywhere, and the mail to whoever had it:
//                                              those whom block_video named, and those whom reports name
//   node scripts/operator.js report 17         the names, the note and the title of a report
//   node scripts/operator.js account           asks for a mail address and says what a deletion needs
//
// It only reads the database, sends nothing and writes no log. db.js stays out
// of it, because that opens the database for writing. `account` asks for the
// address, so that it does not stay in the history of the shell.

const readline = require('node:readline');
const Database = require('better-sqlite3');
const { KEY_NAME, pseudonym, addressHash } = require('../pseudonyms');

// An account without an address of its own holds one that no mail can reach
// (db.js isPlaceholderEmail). One of the second kind had an address until
// another account signed in with it.
const PLACEHOLDER_EMAIL_END = '.invalid';
const MOVED_EMAIL_END = '@moved.invalid';

// The reasons as the app words them (safety.reason in its en.js and nl.js).
const REASONS = {
  illegal: ['Breaks the law (for example copyright infringement)', 'In strijd met de wet (bijvoorbeeld inbreuk op het auteursrecht)'],
  hateful: ['Hate or discrimination', 'Haat of discriminatie'],
  sexual: ['Sexually explicit content', 'Seksueel expliciete inhoud'],
  violent: ['Threats, glorified violence or real cruelty', 'Bedreigingen, verheerlijking van geweld of echte wreedheid'],
  harassment: ['Harassment or bullying', 'Intimidatie of pesten'],
  spam: ['Spam or scam', 'Spam of oplichting'],
  other: ['Something else', 'Iets anders'],
};

const END_EN = 'If you disagree, write to abuse@cuevote.com and a person looks at it again. You can also go to court.';
const END_NL = 'Ben je het er niet mee eens, schrijf dan naar abuse@cuevote.com. Dan kijkt een mens er opnieuw naar. Je kunt ook naar de rechter gaan.';

// What was found, for the mails. The operator fills in what is in [ ]. A
// programme can also break the rules for programmes, which stand elsewhere in
// the terms.
const foundEn = ({ reason, reported, breaks = 'our Content Rules' }) => [
  `Reason: ${reason ? REASONS[reason][0] : '[reason]'}.`,
  'What we saw: [a sentence of your own].',
  `This breaks ${breaks}.`,
  reason === 'illegal' && 'This also breaks the law: [which law].',
  reported ? 'We acted on a report.' : 'We found this ourselves.',
].filter(Boolean).join(' ');
const foundNl = ({ reason, reported, breaks = 'onze regels voor inhoud' }) => [
  `Reden: ${reason ? REASONS[reason][1] : '[reden]'}.`,
  'Wat we zagen: [een eigen zin].',
  `Dat is in strijd met ${breaks}.`,
  reason === 'illegal' && 'Dit is ook in strijd met de wet: [welke wet].',
  reported ? 'Dit gebeurde na een melding.' : 'We hebben dit zelf gezien.',
].filter(Boolean).join(' ');

const MAILS = {
  unlisted: (m) => [
    [`Your channel “${m.name}” on CueVote`,
      `We took your channel “${m.name}” out of the lobby on ${m.date[0]}. It stays out until we put it back. ${foundEn(m)} Everyone with the link can still join. A person decided this. ${END_EN}`],
    [`Je kanaal “${m.name}” op CueVote`,
      `We hebben je kanaal “${m.name}” op ${m.date[1]} uit de lobby gehaald. Het blijft eruit totdat we het terugzetten. ${foundNl(m)} Iedereen met de link kan nog meedoen. Een mens heeft dit besloten. ${END_NL}`],
  ],
  closed: (m) => [
    [`Your channel “${m.name}” on CueVote`,
      `We closed your channel “${m.name}” on ${m.date[0]}. Nobody can open it. It stays closed until we open it again. ${foundEn(m)} A person decided this. ${END_EN}`],
    [`Je kanaal “${m.name}” op CueVote`,
      `We hebben je kanaal “${m.name}” op ${m.date[1]} gesloten. Niemand kan het openen. Het blijft gesloten totdat we het weer openen. ${foundNl(m)} Een mens heeft dit besloten. ${END_NL}`],
  ],
  stopped: (m) => [
    [`Your programme${m.title ? ` “${m.title}”` : ''} on CueVote`,
      `We stopped your programme${m.title ? ` “${m.title}”` : ''} in the channel “${m.name}” on ${m.date[0]}. ${foundEn({ ...m, breaks: 'our terms' })} A person decided this. ${END_EN}`],
    [`Je programma${m.title ? ` “${m.title}”` : ''} op CueVote`,
      `We hebben je programma${m.title ? ` “${m.title}”` : ''} in het kanaal “${m.name}” op ${m.date[1]} gestopt. ${foundNl({ ...m, breaks: 'onze voorwaarden' })} Een mens heeft dit besloten. ${END_NL}`],
  ],
  removed: (m) => [
    [`“${m.title || '[title]'}” on CueVote`,
      `We removed “${m.title || '[title]'}” from CueVote on ${m.date[0]}. It cannot play in any channel until we allow it again. ${foundEn(m)} A person decided this. ${END_EN}`],
    [`“${m.title || '[titel]'}” op CueVote`,
      `We hebben “${m.title || '[titel]'}” op ${m.date[1]} van CueVote verwijderd. Het kan in geen enkel kanaal worden afgespeeld totdat we het weer toestaan. ${foundNl(m)} Een mens heeft dit besloten. ${END_NL}`],
  ],
  banned: (m) => [
    ['Your account on CueVote',
      `You can no longer create channels, suggest or vote on CueVote, and your channels are not in the lobby. Your suggestions that had not played yet and your votes on upcoming songs were removed. If you had planned a programme, it has ended, and you cannot plan new ones. You can still watch and listen. ${foundEn(m)} A person decided this on ${m.date[0]}. It applies until we lift it. ${END_EN}`],
    ['Je account op CueVote',
      `Je kunt op CueVote geen kanalen meer aanmaken, niets meer voorstellen en niet meer stemmen. Je kanalen staan niet meer in de lobby. Je voorstellen die nog niet waren afgespeeld en je stemmen op komende nummers zijn verwijderd. Had je een programma gepland, dan is dat gestopt. Nieuwe programma's plannen kan niet meer. Kijken en luisteren kan nog wel. ${foundNl(m)} Een mens heeft dit op ${m.date[1]} besloten. Het geldt totdat we het opheffen. ${END_NL}`],
  ],
};

const dateIn = (locale) => new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Amsterdam' });
const datesOf = (seconds) => ['en-GB', 'nl-NL'].map((locale) => dateIn(locale).format(new Date(seconds * 1000)));

// People wrote it, and a terminal obeys control characters: they, and the ones
// that turn the direction of a line, become spaces.
const plain = (text) => String(text ?? '').replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]+/gu, ' ').trim();

class NotFound extends Error {}

let db;
let secret;
const lines = [];
const say = (...text) => lines.push(...text);

const personTag = (id) => (secret ? pseudonym(secret, 'P', id) : null);
const accountOf = (id) => db.prepare('SELECT id, name, email, created_at FROM users WHERE id = ?').get(id);

// Who somebody is and where a mail reaches them.
function sayPerson(id) {
  const user = accountOf(id);
  say(`Pseudonym:    ${personTag(id) ?? 'none yet'}`);
  if (!user) {
    say(String(id).startsWith('guest:')
      ? 'Mail address: none. This is a guest without an account.'
      : 'Mail address: none. The account is deleted.');
    return false;
  }
  // Sign in with Apple can hide the address, and Apple passes mail on to the
  // person until they switch that off (apple-notifications.js).
  const switchedOff = db.prepare("SELECT 1 FROM user_identities WHERE user_id = ? AND relay_email = 'disabled'").get(id);
  const why = user.email.endsWith(MOVED_EMAIL_END) ? 'Another account has signed in with it since.'
    : user.email.endsWith(PLACEHOLDER_EMAIL_END) ? 'The account has no confirmed address.'
      : switchedOff ? 'They get no mail through Apple any more.' : null;
  say(`Name:         ${plain(user.name) || 'none'}`);
  say(`Mail address: ${why ? `none. ${why}` : plain(user.email)}`);
  return !why;
}

function sayMail(kind, details) {
  const [[subjectEn, textEn], [subjectNl, textNl]] = MAILS[kind](details);
  say('', '---- English', `Subject: ${subjectEn}`, '', textEn, '', '---- Nederlands', `Onderwerp: ${subjectNl}`, '', textNl, '', '----');
  say('Fill in what stands in [ ]. Check the sentence that says whether a report came first. Never write who reported it or how many did.');
}

function sayBan(which) {
  const bans = db.prepare('SELECT user_id, reason, report_id, created_at FROM user_bans').all();
  const report = /^\d+$/.test(which) ? db.prepare('SELECT target_user FROM reports WHERE id = ?').get(Number(which)) : null;
  const found = bans.filter((ban) => (/^\d+$/.test(which)
    ? ban.user_id === report?.target_user || ban.report_id === Number(which)
    : personTag(ban.user_id) === which));
  if (found.length !== 1) throw new NotFound(found.length ? 'More than one ban fits. Take the pseudonym that list_bans shows.' : 'No ban fits. list_bans shows the pseudonyms.');
  const [ban] = found;
  // A ban keeps the report it goes back to. Its reason is the operator's own
  // words, not one the person can be told as they are.
  const reason = db.prepare('SELECT reason FROM reports WHERE id = ?').get(ban.report_id)?.reason
    ?? /^(?:report #\d+: )?([a-z]+)$/.exec(ban.reason ?? '')?.[1];
  const reachable = sayPerson(ban.user_id);
  say(`Banned:       ${datesOf(ban.created_at)[0]}${ban.reason ? `, noted as: ${plain(ban.reason)}` : ''}`);
  if (reachable) sayMail('banned', { date: datesOf(ban.created_at), reason: REASONS[reason] ? reason : null, reported: ban.report_id !== null });
}

function channelOf(id) {
  const room = db.prepare('SELECT * FROM rooms WHERE id = ? COLLATE NOCASE').get(id);
  if (!room) throw new NotFound('No channel has this id.');
  say(`Channel:      ${plain(room.name)}`, `Id:           ${room.id}`);
  return room;
}

// Whether somebody had reported the channel by then (seconds).
const reportedBy = (roomId, at) => !!db.prepare('SELECT 1 FROM reports WHERE room_id = ? AND created_at <= ?').get(roomId, at);

function sayProgramme(id) {
  const room = channelOf(id);
  const programme = db.prepare('SELECT title, starts_at, ended_at FROM room_programmes WHERE room_id = ?').get(room.id);
  if (!programme) return say('This channel has no programme.');
  const title = plain(programme.title);
  say(`Programme:    ${title || 'without a name'}`, `Start:        ${datesOf(programme.starts_at / 1000)[0]}`, 'Its host');
  const reachable = sayPerson(room.owner_id);
  if (programme.ended_at === null) return say('Nobody stopped this programme: there is no mail to send. stop_programme stops it.');
  // The host can end a programme too, and the list says nothing about who did.
  const at = Math.floor(programme.ended_at / 1000);
  say(`Stopped on ${datesOf(at)[0]}. Send the mail only if you stopped it, and not its host.`);
  if (reachable) sayMail('stopped', { title, name: plain(room.name), date: datesOf(at), reported: reportedBy(room.id, at) });
}

function sayChannel(id) {
  const room = channelOf(id);
  if (room.description) say(`Description:  ${plain(room.description)}`);
  say('Its owner');
  const reachable = sayPerson(room.owner_id);
  if (room.unlisted_at) say(`Out of the lobby since ${datesOf(room.unlisted_at)[0]}, reason: ${room.unlisted_reason}`);
  if (room.closed_at) say(`Closed since ${datesOf(room.closed_at)[0]}, reason: ${room.closed_reason}`);
  const kind = room.closed_at ? 'closed' : room.unlisted_at ? 'unlisted' : null;
  if (!kind) return say('Nobody took this channel out of the lobby or closed it: there is no mail to send.');
  const at = room[`${kind}_at`];
  if (reachable) sayMail(kind, { name: plain(room.name), date: datesOf(at), reason: REASONS[room[`${kind}_reason`]] ? room[`${kind}_reason`] : null, reported: reportedBy(room.id, at) });
}

function sayVideo(id, ...tags) {
  const blocked = db.prepare('SELECT id, reason, created_at FROM blocked_videos WHERE id = ?').get(id);
  if (!blocked) throw new NotFound('Nobody blocked this video. list_blocked_videos shows the ids of those that are blocked.');
  const reports = db.prepare('SELECT id, target_user, video_title, created_at FROM reports WHERE video_id = ? ORDER BY id DESC').all(id);
  const title = plain(db.prepare('SELECT title FROM videos WHERE id = ?').pluck().get(id) || reports.find((report) => report.video_title)?.video_title);
  say(`Video:        ${title || 'title no longer stored'} (${id})`, `Blocked since ${datesOf(blocked.created_at)[0]}, reason: ${blocked.reason}`);
  // The block took it out of every queue: only its answer (block_video) and the
  // reports say who had it.
  const accounts = tags.length > 0 ? db.prepare('SELECT id FROM users').pluck().all() : [];
  const people = new Map();
  for (const tag of tags) {
    const ids = accounts.filter((account) => personTag(account) === tag);
    if (ids.length === 0) say(`${plain(tag)}: no such account, or deleted since`);
    for (const account of ids) people.set(account, null);
  }
  for (const report of reports) if (report.target_user) people.set(report.target_user, report.id);
  if (people.size === 0 && tags.length === 0) say('No report names somebody who added it. The answer to the block named whoever had it: add those pseudonyms.');
  for (const [person, report] of people) {
    say(report === null ? 'Somebody who had it in a queue or a programme' : `Added by somebody whom report #${report} is about`);
    sayPerson(person);
  }
  sayMail('removed', { title, date: datesOf(blocked.created_at), reason: REASONS[blocked.reason] ? blocked.reason : null, reported: reports.some((report) => report.created_at <= blocked.created_at) });
}

function sayReport(id) {
  const report = /^\d+$/.test(id) ? db.prepare('SELECT * FROM reports WHERE id = ?').get(Number(id)) : null;
  if (!report) throw new NotFound('No report has this number.');
  say(`Report #${report.id}: ${report.kind}, ${report.reason}, ${report.status}, ${datesOf(report.created_at)[0]}`);
  say(`Note:         ${plain(report.note) || 'none'}`);
  if (report.room_id) say(`Channel:      ${plain(report.room_name)} (${report.room_id})`);
  if (report.video_id) say(`Video:        ${plain(report.video_title) || 'title no longer stored'} (${report.video_id})`);
  if (!report.target_user) return say('Nobody stands behind it: the Auto-DJ, or a person who is no longer known.');
  say(report.kind === 'room' ? 'The owner' : 'The person');
  if (report.target_name) say(`Shown as:     ${plain(report.target_name)}`);
  sayPerson(report.target_user);
}

// Every account of an address: the one that holds it, and each whose last
// sign-in came with it, of which a keyed hash is kept. The address itself is
// with whoever signed in with it last (db.js upsertUser).
const accountsWith = (email) => db.prepare(`
  SELECT id, created_at FROM users
  WHERE id <> 'system' AND (email = @email COLLATE NOCASE OR id IN (SELECT user_id FROM user_identities WHERE email_hash = @hash))
  ORDER BY created_at, id
`).all({ email, hash: secret ? addressHash(secret, email) : null });

async function sayAccount() {
  process.stderr.write('Mail address: ');
  let email = '';
  for await (const line of readline.createInterface({ input: process.stdin })) {
    email = line.trim();
    break;
  }
  const users = email ? accountsWith(email) : [];
  if (users.length === 0) throw new NotFound('No account has this address.');
  if (users.length > 1) say(`${users.length} accounts go with this address. They can belong to different people.`, '');
  for (const user of users) {
    sayPerson(user.id);
    const signIns = db.prepare('SELECT provider FROM user_identities WHERE user_id = ? ORDER BY provider').pluck().all(user.id);
    say(`Signs in with: ${signIns.map((provider) => (provider === 'apple' ? 'Apple' : 'Google')).join(', ') || 'Google'}`);
    const channels = db.prepare('SELECT id, name, is_public FROM rooms WHERE owner_id = ? ORDER BY name').all(user.id);
    say(`Since:        ${datesOf(user.created_at)[0]}`, `Channels:     ${channels.length}`);
    for (const room of channels) say(`              ${plain(room.name)} (${room.id}${room.is_public ? '' : ', private'})`);
    say('');
  }
  // The address alone proves nothing: whoever has it now may not be the one
  // who made the account with it.
  say(`First make sure that the account is theirs${users.length > 1 ? ', each one that you delete' : ''}. A mail from this address is not enough: it may have belonged to somebody else before.`);
  say('- They can still sign in: they delete the account themselves, in the menu behind their picture. Or they create a channel with a name you send them, and "node scripts/operator.js channel <id>" has to show the pseudonym above.');
  say('- They cannot: ask for something that only its owner knows, for example the name of a private channel.');
  say('', 'Then, to delete the account with all its data:');
  for (const user of users) {
    // By pseudonym, so that the shell's history keeps no account id.
    const person = personTag(user.id) ?? encodeURIComponent(user.id);
    say(`curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" http://127.0.0.1:${process.env.ADMIN_PORT || 8081}/admin/users/${person}/gdpr-delete`);
    if (personTag(user.id)) say(`Or the tool gdpr_delete_user of cuevote-mcp, person: ${person}`);
  }
}

// Each with the fewest and the most words it takes.
const COMMANDS = { ban: [sayBan, 1, 1], channel: [sayChannel, 1, 1], programme: [sayProgramme, 1, 1], video: [sayVideo, 1, Infinity], report: [sayReport, 1, 1], account: [sayAccount, 0, 0] };

async function main([command, ...args]) {
  const [run, fewest, most] = Object.hasOwn(COMMANDS, command ?? '') ? COMMANDS[command] : [];
  if (!run || args.length < fewest || args.length > most) {
    throw new NotFound('Usage: node scripts/operator.js ban <P-… or report number> | channel <id> | programme <id> | video <id> [P-…] | report <number> | account');
  }
  try {
    db = new Database('cuevote.db', { readonly: true, fileMustExist: true });
  } catch {
    throw new NotFound('No cuevote.db here. Run this in the folder of the server.');
  }
  try {
    secret = db.prepare('SELECT value FROM server_config WHERE key = ?').pluck().get(KEY_NAME);
    await run(...args);
  } finally {
    db.close();
  }
  process.stdout.write(`${lines.join('\n')}\n`);
}

main(process.argv.slice(2)).catch((err) => {
  // Not the error itself: it could hold what was looked for.
  process.stderr.write(`${err instanceof NotFound ? err.message : 'Could not read the database.'}\n`);
  process.exitCode = 1;
});
