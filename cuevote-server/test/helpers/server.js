// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// The real server (index.js) in a child process, for tests that need what only
// it does: connections, limits, JOIN_ROOM. Each server gets a working
// directory of its own (db.js opens ./cuevote.db there), a free port on
// loopback, production mode, no network, and a probe that records every bcrypt
// call (server-probe.js). Given a YOUTUBE_API_KEY, it talks to a made-up
// YouTube, which counts the calls. Connections come from 127.0.0.1, like
// nginx's in production, and carry the visitor's address in X-Real-IP.

const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('ws');

const SERVER_DIR = path.resolve(__dirname, '..', '..');
const ORIGIN = 'http://localhost:5173';

// Servers started and not stopped yet. A test file can end while some still
// run: --test-force-exit ends it with process.exit() once its tests are
// through, even if a test or hook did not stop its server, and Node 20 and 22
// end a file that runs past --test-timeout with SIGTERM, before its after()
// hooks run. In both cases its servers are killed as the process exits.
const running = new Set();
function killRunning() {
  for (const child of running) child.kill('SIGKILL');
}
// SIGTERM would end the process without an 'exit' event.
function exitOnTerm() {
  process.exit(128 + 15);
}

/** A new, empty working directory for one server. */
function makeWorkDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cuevote-test-'));
}

// The system may give the same port twice while the server that is to have it
// has not taken it yet. A server whose admin API got the same port as its
// clients answered the admin's questions with an empty 404.
const handedOut = new Set();

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => {
        if (handedOut.has(port)) return resolve(freePort());
        handedOut.add(port);
        resolve(port);
      });
    });
  });
}

function healthy(port) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/health', timeout: 500 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

/**
 * Starts index.js with `cwd` as its working directory and resolves once it
 * answers /health. Extra `env` is added to a minimal environment, so nothing
 * from the developer's shell (ADMIN_TOKEN, API keys) leaks into the test.
 * `preload` names more modules to load after server-probe.js, such as
 * held-fetch.js.
 */
async function startServer({ cwd, env = {}, preload = [], timeoutMs = 30_000 }) {
  const port = await freePort();
  const bcryptLog = path.join(cwd, 'bcrypt-calls.log');
  fs.writeFileSync(bcryptLog, '');
  // Kept over a restart in the same directory, like the database.
  const youtubeLog = path.join(cwd, 'youtube-calls.log');
  if (!fs.existsSync(youtubeLog)) fs.writeFileSync(youtubeLog, '');

  const child = spawn(
    process.execPath,
    [
      '--require', path.join(__dirname, 'server-probe.js'),
      ...preload.flatMap((file) => ['--require', file]),
      path.join(SERVER_DIR, 'index.js'),
    ],
    {
      cwd,
      env: {
        PATH: process.env.PATH,
        NODE_ENV: 'production',
        PORT: String(port),
        ALLOWED_ORIGINS: ORIGIN,
        CUEVOTE_TEST_BCRYPT_LOG: bcryptLog,
        ...(env.YOUTUBE_API_KEY ? { CUEVOTE_TEST_YOUTUBE_LOG: youtubeLog } : {}),
        ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  running.add(child);
  if (running.size === 1) {
    process.on('exit', killRunning);
    process.on('SIGTERM', exitOnTerm);
  }
  child.once('exit', () => {
    running.delete(child);
    if (running.size === 0) {
      process.removeListener('exit', killRunning);
      process.removeListener('SIGTERM', exitOnTerm);
    }
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  const exited = new Promise((resolve) => child.once('exit', resolve));

  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill('SIGTERM');
    const kill = setTimeout(() => child.kill('SIGKILL'), 5000);
    await exited;
    clearTimeout(kill);
  };

  const deadline = Date.now() + timeoutMs;
  while (!(await healthy(port))) {
    if (child.exitCode !== null || Date.now() > deadline) {
      await stop();
      throw new Error(`Server did not come up on port ${port}:\n${output}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  return {
    port,
    stop,
    /** Everything the server has written to stdout and stderr so far. */
    output: () => output,
    /** The server's JSON log lines so far (production mode logs JSON). */
    logLines: () => output.split('\n').flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    }),
    /**
     * How often each bcrypt function has been called, and how many of the
     * asynchronous calls have finished: { compare, 'compare:done', hash, ... }.
     */
    bcryptCalls: () => {
      const calls = { compare: 0, 'compare:done': 0, compareSync: 0, hash: 0, 'hash:done': 0, hashSync: 0 };
      for (const line of fs.readFileSync(bcryptLog, 'utf8').split('\n')) {
        if (line in calls) calls[line]++;
      }
      return calls;
    },
    /**
     * Calls to the made-up YouTube Data API, which answers when the server is
     * started with a YOUTUBE_API_KEY: { search, videos }.
     */
    youtubeCalls: () => {
      const calls = { search: 0, videos: 0 };
      for (const line of fs.readFileSync(youtubeLog, 'utf8').split('\n')) {
        if (line in calls) calls[line]++;
      }
      return calls;
    },
    /** How many password comparisons bcrypt has started, either way. */
    passwordChecks: () => {
      const lines = fs.readFileSync(bcryptLog, 'utf8').split('\n');
      return lines.filter((line) => line === 'compare' || line === 'compareSync').length;
    },
  };
}

/**
 * A WebSocket, as nginx passes on one of a visitor at `ip`. `caps` is what the
 * client says it can do (the web client sends 'rules'); without it, it is an
 * older client.
 */
function connect(port, { ip, caps } = {}) {
  return new Promise((resolve, reject) => {
    const query = `clientId=${randomUUID()}${caps ? `&caps=${encodeURIComponent(caps)}` : ''}`;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/?${query}`, {
      origin: ORIGIN,
      headers: ip ? { 'X-Real-IP': ip } : {},
    });
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

/** Resolves once `condition()` holds, checking every few milliseconds. */
async function waitFor(condition, { timeoutMs = 20_000, what = 'a condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

// Generous: a full-cost bcrypt check takes seconds on a busy machine.
const REPLY_TIMEOUT_MS = 20_000;

/** Sends `message` and resolves with the first message back that `matches`. */
function request(ws, message, matches, timeoutMs = REPLY_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const onMessage = (data) => {
      let reply;
      try {
        reply = JSON.parse(data);
      } catch {
        return;
      }
      if (!matches(reply)) return;
      clearTimeout(timer);
      ws.off('message', onMessage);
      resolve(reply);
    };
    const timer = setTimeout(() => {
      ws.off('message', onMessage);
      reject(new Error(`No reply to ${message.type} within ${timeoutMs} ms`));
    }, timeoutMs);
    ws.on('message', onMessage);
    ws.send(JSON.stringify(message));
  });
}

/** JOIN_ROOM: resolves with the room state, or with the error sent instead. */
function joinRoom(ws, roomId, password) {
  const payload = password === undefined ? { roomId } : { roomId, password };
  return request(ws, { type: 'JOIN_ROOM', payload }, (m) => m.type === 'state' || m.type === 'error');
}

// For a server started with google-probe.js (and a GOOGLE_CLIENT_ID): the
// access token of somebody Google reports as `profile` { sub, email,
// email_verified, name, picture }.
function googleToken(profile) {
  return Buffer.from(JSON.stringify(profile)).toString('base64url');
}

/** LOGIN with Google: resolves with LOGIN_SUCCESS or the error sent instead. */
function signInWithGoogle(ws, profile) {
  return request(ws, { type: 'LOGIN', payload: { token: googleToken(profile) } }, (m) => m.type === 'LOGIN_SUCCESS' || m.type === 'error');
}

// For a server started with held-fetch.js: what it has logged in `dir`, its
// CUEVOTE_TEST_FETCH_DIR. Questions are { n, url }, answers { n, answered }.
function fetchLog(dir) {
  const file = path.join(dir, 'calls.log');
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

/** Resolves with the first question whose URL `matches`. */
async function heldQuestion(dir, matches, what = 'a question to YouTube') {
  let found;
  await waitFor(() => (found = fetchLog(dir).find((entry) => entry.url && matches(entry.url))), { what });
  return found;
}

/**
 * Answers question `n` with `body` and resolves once the server has the
 * answer. Its own handling of the answer then runs before anything else the
 * server does, such as answering a message sent after this.
 */
async function answerHeld(dir, n, body) {
  const file = path.join(dir, `answer-${n}.json`);
  // Whole or not at all: held-fetch.js may look at any moment.
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(body));
  fs.renameSync(`${file}.tmp`, file);
  await waitFor(() => fetchLog(dir).some((entry) => entry.n === n && entry.answered), { what: `the answer to question ${n}` });
}

module.exports = {
  ORIGIN, makeWorkDir, freePort, startServer, connect, request, joinRoom, waitFor, signInWithGoogle, fetchLog, heldQuestion, answerHeld,
};
