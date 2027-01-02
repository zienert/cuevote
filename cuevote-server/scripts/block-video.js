// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Takes one video or song out of every channel, for example after a mail that
// names it. Run it on the server, in any folder, and paste the link:
//
//   node scripts/block-video.js                 asks for the link and the reason
//   node scripts/block-video.js <id> illegal    asks for nothing
//   node scripts/block-video.js --undo          asks for the link and allows it again
//
// It asks, because a link holds characters that the shell obeys. The running
// server does the work (admin.js), with the key from the .env, which appears
// nowhere. Then it prints the mail to whoever had the video (operator.js), but
// only to somebody who typed the link at a terminal. Otherwise it prints the
// command for that mail: an AI may have called it, which must not read names
// and addresses (DEPLOYMENT.md, section 10). To run it twice does no harm.

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const dotenv = require('dotenv');

// The .env and the database are here.
const SERVER = path.join(__dirname, '..');
const ENV_FILE = path.join(SERVER, '.env');

// moderation.js REPORT_REASONS, which opens the database for writing.
const REASONS = ['illegal', 'hateful', 'sexual', 'violent', 'harassment', 'spam', 'other'];

const USAGE = `Usage: node scripts/block-video.js [--undo] [<link or id>] [${REASONS.join(' | ')}]`;

class Stop extends Error {}

const say = (...lines) => process.stdout.write(`${lines.join('\n')}\n`);

let keyboard;
let typed;
async function ask(question) {
  keyboard ??= readline.createInterface({ input: process.stdin });
  typed ??= keyboard[Symbol.asyncIterator]();
  process.stdout.write(question);
  const { value, done } = await typed.next();
  if (done) throw new Stop('\nNothing changed.');
  return value.trim();
}

async function askLink() {
  let link = '';
  while (!link) link = await ask('Link or id of the video: ');
  return link;
}

async function askReason() {
  for (;;) {
    const reason = (await ask(`Reason (Enter: ${REASONS[0]}; or ${REASONS.slice(1).join(', ')}): `)).toLowerCase() || REASONS[0];
    if (REASONS.includes(reason)) return reason;
    say('Type one of these words, or only Enter.');
  }
}

// As index.js reads them: what is set outside the file wins.
function settings() {
  let file = {};
  try {
    file = dotenv.parse(fs.readFileSync(ENV_FILE));
  } catch (err) {
    if (err.code !== 'ENOENT') throw new Stop(`Cannot read ${ENV_FILE}.`);
  }
  const of = (name) => process.env[name] ?? file[name];
  const key = of('ADMIN_TOKEN');
  if (!key) throw new Stop(`There is no ADMIN_TOKEN in ${ENV_FILE}. Without it the server takes no orders.`);
  const host = of('ADMIN_HOST') || '127.0.0.1';
  return { key, address: `http://${host.includes(':') ? `[${host}]` : host}:${parseInt(of('ADMIN_PORT') || '8081', 10)}` };
}

// The server's answer, or null when it finds no video or song in the text.
async function order({ key, address }, action, body) {
  let status;
  let answer;
  try {
    const res = await fetch(`${address}/admin/videos/${action}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    status = res.status;
    answer = await res.json();
  } catch (err) {
    if (err.cause?.code === 'ECONNREFUSED') throw new Stop(`Nothing changed: the server does not answer at ${address}. "pm2 status" shows whether it runs.`);
    throw new Stop('The server gave no clear answer. Run this again to be sure.');
  }
  if (status === 200) return answer;
  if (answer.error === 'unknown_video') return null;
  if (status === 401) throw new Stop(`Nothing changed: the server does not take the key from ${ENV_FILE}. After a change in that file it has to restart.`);
  if (status === 404) throw new Stop('Nothing changed: this version of the server cannot do that.');
  throw new Stop(`The server answered with an error (${status}). Its log says more.`);
}

// A YouTube id can start with a dash too, and has eleven characters.
const isOption = (word) => word !== undefined && word.startsWith('-') && word.length < 11;

async function main(args) {
  const undo = args[0] === '--undo';
  const [link, word, ...more] = undo ? args.slice(1) : args;
  if (isOption(link) || more.length > 0 || (word !== undefined && (undo || !REASONS.includes(word)))) throw new Stop(USAGE);

  const server = settings();
  let reason = word;
  let answer = null;
  while (!answer) {
    const video = link ?? await askLink();
    if (!undo) reason ??= await askReason();
    answer = await order(server, undo ? 'unblock' : 'block', undo ? { video } : { video, reason });
    if (answer) break;
    const why = 'This is no link to a video on YouTube or to a song on Apple Music.';
    if (link !== undefined) throw new Stop(`Nothing changed. ${why}`);
    say(why);
  }

  const { video, channels, people, lifted } = answer;
  const shown = video.startsWith('am:') ? video : `https://youtu.be/${video}`;
  if (undo) {
    say(lifted ? `Allowed again: ${shown}` : `It was not blocked: ${shown}`);
    return;
  }
  say(
    '',
    `Blocked: ${shown}`,
    `${channels === 0 ? 'No open channel had it.' : `It is gone from ${channels} open channel${channels === 1 ? '' : 's'}.`} It plays in no channel any more, and nobody can add it.`,
    'A copy has a link of its own. Block that one as well.',
    `To allow it again: node ${__filename} --undo ${video}`,
  );
  if (people.length === 0) return;
  say('', `${people.length === 1 ? 'One person' : `${people.length} people`} had it. Write to them why it is gone:`, '');
  const mail = ['video', video, ...people];
  const command = `cd ${SERVER} && node scripts/operator.js ${mail.join(' ')}`;
  if (link !== undefined || !process.stdin.isTTY || !process.stdout.isTTY) {
    say(command);
    return;
  }
  const { status, stdout } = spawnSync(process.execPath, [path.join(__dirname, 'operator.js'), ...mail], { cwd: SERVER, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
  say(status === 0 ? stdout.trimEnd() : command);
}

main(process.argv.slice(2)).catch((err) => {
  // Not an unknown error itself: it could hold the key.
  process.stderr.write(`${err instanceof Stop ? err.message : 'Something went wrong. Run this again to be sure.'}\n`);
  process.exitCode = 1;
}).finally(() => keyboard?.close());
