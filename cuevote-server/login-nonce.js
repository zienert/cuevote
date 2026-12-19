// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// One-time nonces for Google ID tokens. Before an app signs in, the page asks
// the server for a nonce (GET_LOGIN_NONCE) and hands it to the app, which asks
// Google for a token that carries it in its `nonce` claim. The server accepts
// such a token once, and only while the nonce is fresh, so a token that leaks
// later cannot sign anyone in again. A token from an app must carry one
// (google-id-token.js).
//
// A nonce carries its own proof: random bytes, the time it expires, and an
// HMAC over both with a key that exists only in this process. Issuing one
// stores nothing, so asking for many fills nothing that others need. The
// server remembers a nonce only after a sign-in with a valid Google token has
// used it, and only until it expires: that list grows with real sign-ins
// alone. A restart makes a new key, so every nonce from before it is void.
//
// The budget per network (limits.js loginNoncePerNet) only keeps a script from
// asking without end. It is wide enough for a party behind one address.

const crypto = require('node:crypto');
const { BUDGETS, createTokenBuckets } = require('./limits');

const NONCE_TTL_MS = 10 * 60 * 1000;
// Used nonces, each kept until it expires. Every one stands for a sign-in with
// a valid Google token in the last ten minutes, far fewer than this. Should
// the list ever be full, a sign-in fails rather than let a used nonce count
// again.
const MAX_USED = 50000;
const RANDOM_BYTES = 16;
const EXPIRY_BYTES = 6; // milliseconds since 1970
const MAC_BYTES = 20;
const BODY_BYTES = RANDOM_BYTES + EXPIRY_BYTES;
// 42 bytes are 56 base64url characters, without padding.
const NONCE_LENGTH = ((BODY_BYTES + MAC_BYTES) / 3) * 4;
const PRUNE_MS = 60 * 1000;

function createNonceStore({
  ttlMs = NONCE_TTL_MS,
  maxUsed = MAX_USED,
  perNet = BUDGETS.loginNoncePerNet,
  now = Date.now,
  key = crypto.randomBytes(32),
} = {}) {
  // nonce -> expiry, for the nonces a sign-in has used.
  const used = new Map();
  const budgets = createTokenBuckets(perNet, { now });
  let prunedAt = now();

  const mac = (body) => crypto.createHmac('sha256', key).update(body).digest().subarray(0, MAC_BYTES);

  function prune(force = false) {
    const t = now();
    if (!force && t - prunedAt < PRUNE_MS) return;
    prunedAt = t;
    for (const [nonce, expiresAt] of used) {
      if (expiresAt <= t) used.delete(nonce);
    }
    budgets.prune();
  }

  return {
    /**
     * A new nonce for a sign-in from network `netKey`: { nonce }. When this
     * network has asked for many: { nonce: null, reason: 'limited', inARow },
     * where inARow counts the refusals in a row, 1 for the first.
     */
    issue(netKey = 'unknown') {
      prune();
      if (!budgets.take(netKey)) {
        return { nonce: null, reason: 'limited', inARow: budgets.noteDenied(netKey) };
      }
      const body = Buffer.alloc(BODY_BYTES);
      crypto.randomFillSync(body, 0, RANDOM_BYTES);
      body.writeUIntBE(Math.ceil(now() + ttlMs), RANDOM_BYTES, EXPIRY_BYTES);
      return { nonce: Buffer.concat([body, mac(body)]).toString('base64url') };
    },
    /**
     * True once for a nonce this process issued and that has not expired.
     * Call it only for a token whose signature has been checked: each true
     * is remembered until the nonce expires.
     */
    consume(nonce) {
      if (typeof nonce !== 'string' || nonce.length !== NONCE_LENGTH) return false;
      const raw = Buffer.from(nonce, 'base64url');
      // One spelling per nonce: anything that decodes loosely is refused.
      if (raw.length !== BODY_BYTES + MAC_BYTES || raw.toString('base64url') !== nonce) return false;
      const body = raw.subarray(0, BODY_BYTES);
      if (!crypto.timingSafeEqual(raw.subarray(BODY_BYTES), mac(body))) return false;
      const expiresAt = body.readUIntBE(RANDOM_BYTES, EXPIRY_BYTES);
      const t = now();
      // Also when the clock has stepped back: no nonce lives longer than ttlMs.
      if (expiresAt <= t || expiresAt - t > ttlMs) return false;
      prune();
      if (used.has(nonce)) return false;
      if (used.size >= maxUsed) {
        prune(true);
        if (used.size >= maxUsed) return false;
      }
      used.set(nonce, expiresAt);
      return true;
    },
    /** How many used nonces are remembered right now. */
    get size() {
      prune(true);
      return used.size;
    },
  };
}

module.exports = { createNonceStore, NONCE_TTL_MS, NONCE_LENGTH, MAX_USED };
