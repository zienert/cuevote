// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// One-time nonces for Google ID tokens. Before the app signs in, the page asks
// the server for a nonce (GET_LOGIN_NONCE) and hands it to the app, which asks
// Google for a token that carries it in its `nonce` claim. The server accepts
// such a token once, and only while the nonce is fresh, so a token that leaks
// later cannot sign anyone in again. Tokens without a nonce (the web sign-in,
// app versions that do not send one) are not affected.

const crypto = require('node:crypto');

const NONCE_TTL_MS = 10 * 60 * 1000;
// Enough for every sign-in in flight. When full, no further nonce is issued and
// the sign-in goes ahead without one, instead of pushing out nonces that people
// are using right now.
const MAX_NONCES = 10000;

function createNonceStore({ ttlMs = NONCE_TTL_MS, max = MAX_NONCES, now = Date.now } = {}) {
  // nonce -> expiry. Every nonce lives equally long, so insertion order is
  // expiry order and pruning stops at the first live one.
  const issued = new Map();

  function prune() {
    const t = now();
    for (const [nonce, expiresAt] of issued) {
      if (expiresAt > t) break;
      issued.delete(nonce);
    }
  }

  return {
    /** A new nonce, or null while the store is full. */
    issue() {
      prune();
      if (issued.size >= max) return null;
      const nonce = crypto.randomBytes(24).toString('base64url');
      issued.set(nonce, now() + ttlMs);
      return nonce;
    },
    /** True once for a nonce this store issued and that has not expired. */
    consume(nonce) {
      if (typeof nonce !== 'string') return false;
      const expiresAt = issued.get(nonce);
      if (expiresAt === undefined) return false;
      issued.delete(nonce);
      return expiresAt > now();
    },
    get size() {
      prune();
      return issued.size;
    },
  };
}

module.exports = { createNonceStore, NONCE_TTL_MS, MAX_NONCES };
