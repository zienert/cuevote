// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// The operator's command that takes a video out of every channel
// (scripts/block-video.js), run as they run it: from another folder, against
// the running server, which reads the same .env.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { makeWorkDir, freePort, startServer, connect, joinRoom } = require('./helpers/server');

const SOURCE = path.join(__dirname, '..');
const KEY = 'b'.repeat(32);
const VIDEO = 'dQw4w9WgXcQ';
const LINK = `https://www.youtube.com/watch?list=PL1&v=${VIDEO}&t=4`;
const NO_LINK = 'This is no link to a video on YouTube or to a song on Apple Music.';
const REASON = 'Reason (Enter: illegal; or hateful, sexual, violent, harassment, spam, other): ';

describe("the operator's command to block a video everywhere", () => {
  let dir; // the server's folder: its scripts, its .env and its database
  let server;
  let adminPort;
  let db;
  const said = [];

  // What somebody types goes in, and what they read comes out: a person at the
  // terminal, or, without one, maybe an AI.
  const TERMINAL = ['--import', 'data:text/javascript,process.stdin.isTTY=process.stdout.isTTY=true'];
  const run = (args = [], { typed = '', env = {}, terminal = true } = {}) => new Promise((resolve) => {
    const child = execFile(process.execPath, [...(terminal ? TERMINAL : []), path.join(dir, 'scripts', 'block-video.js'), ...args], {
      cwd: os.tmpdir(), env: { PATH: process.env.PATH, ...env },
    }, (_err, stdout, stderr) => {
      said.push(stdout, stderr);
      resolve({ status: child.exitCode, stdout, stderr });
    });
    child.stdin.end(typed);
  });
  // A connection of its own each time: the server closes one that waits for
  // five seconds, which the runs in between can take on a busy machine.
  const admin = async (method, route, body) => {
    const res = await fetch(`http://127.0.0.1:${adminPort}/admin/videos/${route}`, { method, headers: { Authorization: `Bearer ${KEY}`, Connection: 'close' }, body });
    return res.json();
  };
  const blocked = async () => (await admin('GET', 'blocked')).videos.map(({ id, reason }) => [id, reason]).sort();
  // What somebody who comes in now finds in the channel.
  const videosIn = async (roomId) => {
    const ws = await connect(server.port, { ip: '192.0.2.10' });
    const { payload } = await joinRoom(ws, roomId);
    ws.terminate();
    return payload.queue.map((entry) => entry.videoId);
  };

  before(async () => {
    dir = makeWorkDir();
    fs.cpSync(path.join(SOURCE, 'scripts'), path.join(dir, 'scripts'), { recursive: true });
    fs.copyFileSync(path.join(SOURCE, 'pseudonyms.js'), path.join(dir, 'pseudonyms.js'));
    fs.symlinkSync(fs.realpathSync(path.join(SOURCE, 'node_modules')), path.join(dir, 'node_modules'));
    adminPort = await freePort();
    fs.writeFileSync(path.join(dir, '.env'), `ADMIN_TOKEN="${KEY}" # the operator's key\nADMIN_PORT=${adminPort}\n`);

    const cwd = process.cwd();
    process.chdir(dir); // db.js opens ./cuevote.db
    db = require('../db');
    process.chdir(cwd);
    for (const id of ['owner', 'singer', 'dancer']) db.upsertUser({ id: `g-${id}`, email: `${id}@example.test`, name: `Person ${id}`, picture: '' });
    const entry = (id, videoId, by) => ({ id, videoId, title: `Song ${id}`, artist: 'Artist', thumbnail: '', duration: 200, score: 0, voters: {}, suggestedBy: `g-${by}`, suggestedByUsername: `Person ${by}` });
    for (const [id, by] of [['awake', 'singer'], ['asleep', 'dancer']]) {
      db.createRoom({ id, name: `Room ${id}`, description: '', owner_id: 'g-owner', color: 'x', is_public: 1, password: null });
      const first = entry('1', 'vid00000001', 'owner');
      db.saveRoomState(id, { queue: [first, entry('2', VIDEO, by), entry('3', 'vid00000003', by)], currentTrack: first, progress: 0, isPlaying: false });
    }
    server = await startServer({ cwd: dir });
  });

  after(async () => {
    if (server) await server.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('asks for the link and the reason, and prints the mail to whoever had the video', async () => {
    assert.deepEqual(await videosIn('awake'), ['vid00000001', VIDEO, 'vid00000003']);
    const { status, stdout, stderr } = await run([], { typed: `\n${LINK}\n\n` });
    assert.deepEqual([status, stderr], [0, '']);
    assert.ok(stdout.startsWith(`Link or id of the video: Link or id of the video: ${REASON}\nBlocked: https://youtu.be/${VIDEO}\nIt is gone from 1 open channel. It plays in no channel any more, and nobody can add it.\n`), stdout);
    assert.deepEqual(await blocked(), [[VIDEO, 'illegal']]);
    assert.deepEqual(await videosIn('awake'), ['vid00000001', 'vid00000003']);
    assert.deepEqual(await videosIn('asleep'), ['vid00000001', 'vid00000003'], 'a channel that slept');

    assert.match(stdout, /\n2 people had it\. Write to them why it is gone:\n/);
    assert.deepEqual(stdout.match(/Mail address: .*/g).sort(), ['Mail address: dancer@example.test', 'Mail address: singer@example.test']);
    assert.match(stdout, /\nSubject: “.+” on CueVote\n\nWe removed “.+” from CueVote on /);
  });

  it('allows it again with the command that it printed', async () => {
    const again = await run([VIDEO, 'spam']);
    assert.equal(again.status, 0);
    assert.match(again.stdout, /No open channel had it\./);
    assert.ok(!again.stdout.includes('Mail address'), 'nobody has it any more');
    assert.deepEqual(await blocked(), [[VIDEO, 'spam']]);

    const [, script, option, id] = /^To allow it again: node (\S+) (\S+) (\S+)$/m.exec(again.stdout);
    assert.equal(fs.realpathSync(script), fs.realpathSync(path.join(dir, 'scripts', 'block-video.js')));
    assert.equal((await run([option, id])).stdout, `Allowed again: https://youtu.be/${VIDEO}\n`);
    assert.deepEqual(await blocked(), []);
    assert.equal((await run(['--undo'], { typed: `${LINK}\n` })).stdout, `Link or id of the video: It was not blocked: https://youtu.be/${VIDEO}\n`);
  });

  it('shows no address where an AI may have called it, with the id or through a pipe: only the command that does', async () => {
    const played = 'vid00000004'; // it is in no queue any more, but a report says whose it was
    db.insertReport({ kind: 'track', reason: 'spam', target_key: `track:awake:${played}`, room_id: 'awake', video_id: played, target_user: 'g-dancer', reporter: 'somebody' });
    const calls = [await run([played, 'spam']), await run([played, 'spam'], { terminal: false }), await run([], { typed: `${played}\nspam\n`, terminal: false })];
    const commands = calls.map(({ status, stdout, stderr }) => {
      assert.deepEqual([status, stderr], [0, '']);
      assert.match(stdout, /\nOne person had it\. Write to them why it is gone:\n\n.*\n$/);
      assert.ok(!/@|dancer/.test(stdout), stdout);
      return stdout.trimEnd().split('\n').at(-1);
    });
    assert.equal(new Set(commands).size, 1);
    const mail = await new Promise((resolve) => execFile('/bin/sh', ['-c', commands[0]], { env: { PATH: `${path.dirname(process.execPath)}:${process.env.PATH}` } }, (_err, out) => resolve(out)));
    await run(['--undo', played]);
    assert.match(mail, /\nAdded by somebody whom report #\d+ is about\n/);
    assert.match(mail, /\nMail address: dancer@example\.test\n/);
  });

  it('asks again after something else than a link, and after an unknown reason', async () => {
    const song = 'https://music.apple.com/nl/album/x/1440899000?i=1440899467';
    const dashes = '--Aw4w9WgXc'; // an id can start like an option
    const [{ status, stdout }, other] = await Promise.all([run([], { typed: `a song\nboring\nSexual\n${song}\n` }), run([dashes, 'other'])]);
    assert.deepEqual([status, other.status], [0, 0]);
    assert.ok(stdout.startsWith(`Link or id of the video: ${REASON}Type one of these words, or only Enter.\n${REASON}${NO_LINK}\nLink or id of the video: \nBlocked: am:song:1440899467\n`), stdout);
    assert.deepEqual(await blocked(), [[dashes, 'other'], ['am:song:1440899467', 'sexual']]);
    await Promise.all([run(['--undo', song]), run(['--undo', dashes])]);
    assert.deepEqual(await blocked(), []);
  });

  it('changes nothing when somebody stops or calls it wrongly', async () => {
    await Promise.all([
      [[], '', 'Nothing changed.'],
      [[], `${LINK}\n`, 'Nothing changed.'],
      [['a song', 'illegal'], '', `Nothing changed. ${NO_LINK}`],
      [[VIDEO, 'boring'], '', 'Usage: '],
      [[VIDEO, 'spam', 'illegal'], '', 'Usage: '],
      [['--undo', VIDEO, 'spam'], '', 'Usage: '],
      [['--help'], '', 'Usage: '],
    ].map(async ([args, typed, text]) => {
      const { status, stderr } = await run(args, { typed });
      assert.equal(status, 1, args.join(' '));
      assert.ok(stderr.trim().startsWith(text), `${args.join(' ')}: ${stderr}`);
    }));
    assert.deepEqual(await blocked(), []);
  });

  it('says plainly when the server does not take the order', async () => {
    const closed = String(await freePort());
    const [down, refused, without] = await Promise.all([{ ADMIN_PORT: closed }, { ADMIN_TOKEN: 'another-key' }, { ADMIN_TOKEN: '' }].map((env) => run([VIDEO, 'illegal'], { env })));
    assert.ok(down.stderr.startsWith(`Nothing changed: the server does not answer at http://127.0.0.1:${closed}.`), down.stderr);
    assert.match(refused.stderr, /^Nothing changed: the server does not take the key from .*\.env\. /);
    assert.match(without.stderr, /^There is no ADMIN_TOKEN in .*\.env\. /);
    assert.deepEqual([down.status, refused.status, without.status], [1, 1, 1]);
    assert.deepEqual(await blocked(), []);
  });

  it('offers the reasons that the server knows', async () => {
    const { message } = await admin('POST', 'block', JSON.stringify({ video: VIDEO }));
    const [first, ...others] = message.replace('reason is one of: ', '').split(', ');
    assert.equal(REASON, `Reason (Enter: ${first}; or ${others.join(', ')}): `);
  });

  it('never shows the key', () => {
    assert.ok(said.length > 30);
    for (const text of said) assert.ok(!text.includes(KEY) && !text.includes('another-key'));
  });
});
