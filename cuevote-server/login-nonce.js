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
// One network gets a few nonces at a time (limits.js loginNoncePerNet), so no
// one can fill the store for everyone else. A full store refuses new nonces:
// the sign-in then waits, it never goes ahead without one.

const crypto = require('node:crypto');
const { BUDGETS, createTokenBuckets } = require('./limits');

const NONCE_TTL_MS = 10 * 60 * 1000;
// Enough for every sign-in in flight. When full, no further nonce is issued,
// instead of pushing out nonces that people are using right now.
const MAX_NONCES = 10000;
const BUDGET_PRUNE_MS = 60 * 1000;

function createNonceStore({
  ttlMs = NONCE_TTL_MS,
  max = MAX_NONCES,
  perNet = BUDGETS.loginNoncePerNet,
  now = Date.now,
} = {}) {
  // nonce -> expiry. Every nonce lives equally long, so insertion order is
  // expiry order and pruning stops at the first live one.
  const issued = new Map();
  const budgets = createTokenBuckets(perNet, { now });
  let budgetsPrunedAt = now();
  // Refusals in a row because the store was full, for logging a run once.
  let fullInARow = 0;

  function prune() {
    const t = now();
    for (const [nonce, expiresAt] of issued) {
      if (expiresAt > t) break;
      issued.delete(nonce);
    }
    if (t - budgetsPrunedAt >= BUDGET_PRUNE_MS) {
      budgets.prune();
      budgetsPrunedAt = t;
    }
  }

  return {
    /**
     * A new nonce for a sign-in from network `netKey`: { nonce }. While none
     * can be issued: { nonce: null, reason, inARow }, where reason is 'full'
     * (the store is full) or 'limited' (this network has asked for many), and
     * inARow counts the refusals of that kind in a row, 1 for the first.
     */
    issue(netKey = 'unknown') {
      prune();
      if (issued.size >= max) {
        fullInARow++;
        return { nonce: null, reason: 'full', inARow: fullInARow };
      }
      fullInARow = 0;
      if (!budgets.take(netKey)) {
        return { nonce: null, reason: 'limited', inARow: budgets.noteDenied(netKey) };
      }
      const nonce = crypto.randomBytes(24).toString('base64url');
      issued.set(nonce, now() + ttlMs);
      return { nonce };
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
