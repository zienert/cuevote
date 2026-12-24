// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Apple's server-to-server notifications for Sign in with Apple, at
// POST /api/apple/server-notifications (entered in Apple Developer as the
// App ID's Server-to-Server Notification Endpoint; DEPLOYMENT.md). Apple posts
// {"payload": "<JWT>"} signed with its keys when a person changes how they use
// Sign in with Apple with CueVote:
//
// - account-delete: they deleted their Apple account. The CueVote account of
//   that Apple identity is erased as DELETE_ACCOUNT erases it
//   (gdpr.eraseAccount). Apple has ended its tokens, so nothing is revoked.
// - consent-revoked: they stopped using Sign in with Apple with CueVote. Every
//   session of the account ends, its open sockets are signed out and its
//   refresh token goes; the account stays, and the next Apple sign-in opens it.
// - email-disabled / email-enabled: they turned mail forwarding to their
//   private relay address off or on (user_identities.relay_email).
//
// Answers 200 for every valid notification, also about an Apple identity
// CueVote does not know or of a type it does not handle; 400 for anything
// that is not a valid notification from Apple; 413 for a body over MAX_BODY;
// 503 while Apple's keys cannot be fetched (Apple delivers again); 404 while
// Sign in with Apple is off. The log names the type and what was done, never
// an id or an address.

const gdpr = require('./gdpr');

const PATH = '/api/apple/server-notifications';
const MAX_BODY = 64 * 1024;
const TYPES = new Set(['account-delete', 'consent-revoked', 'email-disabled', 'email-enabled']);
// How far Apple's event time may be off from this server's clock.
const CLOCK_TOLERANCE_S = 30;

/**
 * The body as text, or null when it is longer than MAX_BODY, or undefined when
 * it broke off.
 */
function readBody(req) {
  return new Promise((resolve) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > MAX_BODY) {
      resolve(null);
      return;
    }
    const chunks = [];
    let size = 0;
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      resolve(value);
    };
    req.on('data', (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > MAX_BODY) finish(null);
      else chunks.push(chunk);
    });
    req.on('end', () => finish(Buffer.concat(chunks).toString('utf8')));
    req.on('error', () => finish(undefined));
    req.on('aborted', () => finish(undefined));
  });
}

/**
 * @param {object} options
 * @param {object} options.appleSignIn apple-sign-in.js
 * @param {object} options.db db.js
 * @param {Map} options.rooms the loaded rooms
 * @param {Set} options.clients the server's sockets, each until it has closed
 * @param {object} options.logger
 */
function setup({ appleSignIn, db, rooms, clients, logger }) {
  /** Acts on one verified notification; returns what was done, for the log. */
  function processEvent({ type, sub, eventTime, isPrivateEmail, duplicate }) {
    if (duplicate) return 'received before, nothing more to do';
    if (!TYPES.has(type)) return 'not handled here';
    const identity = db.getIdentity('apple', sub);
    if (!identity || !db.getUser(identity.user_id)) return 'no account here signs in with that Apple ID';
    const userId = identity.user_id;

    if (type === 'account-delete') {
      if (eventTime + CLOCK_TOLERANCE_S < identity.created_at) return 'older than the account, ignored';
      // Apple has ended the tokens: the token goes without being revoked.
      db.setIdentityRefreshToken('apple', sub, null);
      const erased = gdpr.eraseAccount({ rooms, clients }, userId);
      if (!erased.found) return 'no account here signs in with that Apple ID';
      return `account erased (channels destroyed: ${erased.purge.destroyedRooms.length}, sockets signed out: ${erased.signedOut})`;
    }

    if (type === 'consent-revoked') {
      // A sign-in after the revocation gave consent again.
      if (identity.signed_in_at && eventTime + CLOCK_TOLERANCE_S < identity.signed_in_at) return 'older than the last sign-in, ignored';
      const sessions = db.endAppleConsent(sub, userId);
      const signedOut = gdpr.signOutSockets(clients, userId, { rooms });
      return `sessions ended: ${sessions}, sockets signed out: ${signedOut}; the account stays`;
    }

    // email-disabled, email-enabled: only for a relay address.
    if (!isPrivateEmail && identity.relay_email === null) return 'no relay address, nothing to change';
    db.setAppleRelayEmail(sub, type === 'email-enabled' ? 'enabled' : 'disabled');
    return 'relay mail state stored';
  }

  async function handle(req, res) {
    const reply = (status, headers = {}) => {
      if (res.headersSent) return;
      res.writeHead(status, { 'Content-Length': 0, 'Cache-Control': 'no-store', ...headers });
      res.end();
    };
    if (!appleSignIn.enabled) return reply(404);
    if (req.method !== 'POST') return reply(405, { Allow: 'POST' });

    const body = await readBody(req);
    if (body === null) {
      logger.warn('[Apple] A server notification over 64 KB was refused.');
      return reply(413, { Connection: 'close' });
    }
    if (body === undefined) return reply(400);
    let signed;
    try {
      signed = JSON.parse(body)?.payload;
    } catch {
      signed = undefined;
    }

    let event;
    try {
      event = await appleSignIn.verifyNotification(signed);
    } catch (err) {
      const status = err.status === 503 ? 503 : 400;
      logger.warn(`[Apple] A server notification was refused (${status}): ${err.message}.`);
      return reply(status);
    }

    const label = TYPES.has(event.type) ? event.type : 'of another type';
    try {
      const outcome = processEvent(event);
      if (!event.duplicate) event.remember();
      logger.info(`[Apple] Server notification ${label}: ${outcome}.`);
      return reply(200);
    } catch (err) {
      // Apple delivers it again.
      logger.error(`[Apple] Handling a server notification ${label} failed: ${err.message}`);
      return reply(500);
    }
  }

  return { handle, processEvent };
}

module.exports = { setup, PATH, MAX_BODY };
