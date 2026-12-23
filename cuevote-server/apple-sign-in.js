// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Sign in with Apple for the iOS app. The app signs in natively and hands the
// page Apple's identity token, the authorization code and the raw nonce; the
// page sends them with LOGIN. Here:
//
// - the identity token is checked against Apple's published keys: issuer,
//   audience (the app's bundle ID, or the Services ID of a web sign-in),
//   expiry, and that its nonce is the SHA-256 of the raw nonce, once only;
// - the authorization code is exchanged for a refresh token, which is stored
//   encrypted, so that deleting the account can revoke it at Apple (App Store
//   Review Guideline 5.1.1(v)). A deleted account's token waits, still
//   encrypted, in apple_revocations (migration 014) until Apple confirms the
//   revocation: tried at once, then again with growing pauses, also after a
//   restart (processRevocations).
//
// - Apple's server-to-server notifications (account deleted at Apple, consent
//   revoked, relay mail on or off) are checked like identity tokens
//   (verifyNotification) and handled in apple-notifications.js.
//
// Off unless APPLE_TEAM_ID, APPLE_SIWA_KEY_ID, APPLE_SIWA_PRIVATE_KEY_PATH and
// APPLE_BUNDLE_ID are set (APPLE_SERVICES_ID is optional). Clients learn it
// from the FEATURES message and show no Apple button while it is off.

const crypto = require('node:crypto');
const fs = require('node:fs');

const APPLE_ISSUER = 'https://appleid.apple.com';
const APPLE_URLS = {
  jwks: 'https://appleid.apple.com/auth/keys',
  token: 'https://appleid.apple.com/auth/token',
  revoke: 'https://appleid.apple.com/auth/revoke',
};
const RELAY_SUFFIX = '@privaterelay.appleid.com';
const TIMEOUT_MS = 10_000;
// How far a token's times may be off from this server's clock.
const CLOCK_TOLERANCE_S = 30;
const DAY_S = 24 * 60 * 60;
// The pause after the first, second, ... failed revocation of a token; after
// these, one day.
const REVOKE_RETRY_S = [60, 5 * 60, 30 * 60, 2 * 60 * 60, 12 * 60 * 60];
// A token Apple has not confirmed revoked this long after the deletion is
// given up, with an error in the log. The privacy notice says at most 30 days:
// tries are up to a day apart, so the last one comes within them.
const REVOKE_GIVE_UP_S = 29 * DAY_S;
const REVOKE_BATCH = 20;
// How old a server-to-server notification may be (Apple delivers again for a
// while when the server did not answer); each one is taken once within it.
const NOTIFICATION_MAX_AGE_S = 7 * DAY_S;
// jose's codes for Apple's keys being out of reach, or not yet holding the key
// a token names (Apple rotated them): the notification may come again.
const KEYS_UNAVAILABLE = new Set(['ERR_JWKS_TIMEOUT', 'ERR_JOSE_GENERIC', 'ERR_JWKS_INVALID', 'ERR_JWKS_NO_MATCHING_KEY']);

function notificationError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

// jose is an ES module and this server is CommonJS.
let josePromise = null;
function loadJose() {
  josePromise ??= import('jose');
  return josePromise;
}

const truthy = (value) => value === true || value === 'true';

function sha256Hex(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

// The AES key for stored refresh tokens, from a Sign in with Apple private key.
// From the key itself, not from the file's text, so a copy with other line
// breaks (a rotation moves the old file around) opens the same tokens.
function deriveTokenKey(pem) {
  const der = crypto.createPrivateKey(pem).export({ format: 'der', type: 'pkcs8' });
  return Buffer.from(crypto.hkdfSync('sha256', der, Buffer.from('cuevote'), Buffer.from('apple-refresh-token'), 32));
}

/**
 * @param {object} options
 * @param {object} [options.env] where the APPLE_* settings come from
 * @param {object} options.logger
 * @param {object} [options.db] db.js: used nonces, stored refresh tokens and
 *   the revocation queue; without it, used nonces are kept in memory and
 *   nothing is queued
 * @param {object} [options.urls] Apple's endpoints, for tests
 * @param {Function} [options.fetchImpl] fetch, for tests
 * @param {Function} [options.now] the clock in milliseconds, for tests
 * @param {Function} [options.setTimer] (callback, ms) => handle, for the next
 *   run of the revocation queue; tests pass one that only records
 * @param {Function} [options.clearTimer]
 */
function setup({
  env = process.env,
  logger,
  db = null,
  urls = APPLE_URLS,
  fetchImpl = (...args) => globalThis.fetch(...args),
  now = () => Date.now(),
  setTimer = (callback, ms) => setTimeout(callback, ms).unref(),
  clearTimer = (handle) => clearTimeout(handle),
} = {}) {
  const teamId = env.APPLE_TEAM_ID;
  const keyId = env.APPLE_SIWA_KEY_ID;
  const keyPath = env.APPLE_SIWA_PRIVATE_KEY_PATH;
  const bundleId = env.APPLE_BUNDLE_ID;
  const servicesId = env.APPLE_SERVICES_ID;
  const audiences = [bundleId, servicesId].filter(Boolean);

  // The refresh tokens are encrypted with a key derived from the Sign in with
  // Apple key, which lives outside the database: a copy of the database or a
  // backup alone cannot revoke or use them.
  let keyPem = null;
  let tokenKey = null;
  if (teamId && keyId && keyPath && bundleId) {
    try {
      keyPem = fs.readFileSync(keyPath, 'utf8');
      tokenKey = deriveTokenKey(keyPem);
    } catch (err) {
      keyPem = null;
      logger?.error(`[Apple] Cannot read the Sign in with Apple key: ${err.code || err.message}. Sign in with Apple stays off.`);
    }
  } else if (teamId || keyId || keyPath || bundleId) {
    logger?.warn('[Apple] Sign in with Apple needs APPLE_TEAM_ID, APPLE_SIWA_KEY_ID, APPLE_SIWA_PRIVATE_KEY_PATH and APPLE_BUNDLE_ID; it stays off.');
  }
  const enabled = keyPem !== null;

  // After a key change, the key the stored tokens were encrypted with
  // (APPLE_SIWA_PREVIOUS_KEY_PATH, DEPLOYMENT.md): decrypt falls back to it,
  // and reencryptStoredTokens moves every token it opens to the current key.
  let previousTokenKey = null;
  if (enabled && env.APPLE_SIWA_PREVIOUS_KEY_PATH) {
    try {
      previousTokenKey = deriveTokenKey(fs.readFileSync(env.APPLE_SIWA_PREVIOUS_KEY_PATH, 'utf8'));
    } catch (err) {
      logger?.error(`[Apple] Cannot read the previous Sign in with Apple key (APPLE_SIWA_PREVIOUS_KEY_PATH): ${err.code || err.message}. Tokens stored under it stay unreadable.`);
    }
  }

  let keys = null;
  let signingKey = null;
  // Nonces seen, by hash, until their token can no longer pass (its expiry
  // plus the clock tolerance): a token works once. In the database, so a
  // restart does not forget them; in memory only without one (tests).
  const usedNonces = new Map();

  // Whether a nonce (or a notification, verifyNotification) was taken and
  // still counts, without taking it.
  function nonceSeen(hash) {
    const nowSeconds = Math.floor(now() / 1000);
    if (db) return db.appleNonceTaken(hash, nowSeconds);
    const end = usedNonces.get(hash);
    return end !== undefined && end > nowSeconds;
  }

  function rememberNonce(hash, expiresAtSeconds) {
    const until = expiresAtSeconds + CLOCK_TOLERANCE_S;
    const nowSeconds = Math.floor(now() / 1000);
    if (db) return db.takeAppleNonce(hash, until, nowSeconds);
    for (const [seen, end] of usedNonces) if (end <= nowSeconds) usedNonces.delete(seen);
    if (usedNonces.has(hash)) return false;
    usedNonces.set(hash, until);
    return true;
  }

  /**
   * Resolves with { sub, email, emailVerified, isPrivateEmail, clientId } for
   * a valid identity token whose nonce matches `rawNonce`; rejects otherwise.
   */
  async function verifyIdentityToken(identityToken, rawNonce) {
    if (!enabled) throw new Error('Sign in with Apple is off');
    if (typeof rawNonce !== 'string' || rawNonce.length < 16) throw new Error('No nonce');
    const { createRemoteJWKSet, jwtVerify } = await loadJose();
    keys ??= createRemoteJWKSet(new URL(urls.jwks));
    const { payload } = await jwtVerify(identityToken, keys, {
      algorithms: ['RS256'],
      issuer: APPLE_ISSUER,
      audience: audiences,
      requiredClaims: ['sub', 'exp', 'iat', 'nonce'],
      clockTolerance: CLOCK_TOLERANCE_S,
      currentDate: new Date(now()),
    });
    if (typeof payload.sub !== 'string' || payload.sub.length === 0) throw new Error('No subject');
    const expected = sha256Hex(rawNonce);
    const given = String(payload.nonce);
    if (given.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected))) {
      throw new Error('Nonce does not match');
    }
    if (!rememberNonce(expected, payload.exp)) throw new Error('Nonce used before');
    const email = typeof payload.email === 'string' && payload.email ? payload.email : null;
    return {
      sub: payload.sub,
      email,
      emailVerified: truthy(payload.email_verified),
      isPrivateEmail: truthy(payload.is_private_email) || (email !== null && email.toLowerCase().endsWith(RELAY_SUFFIX)),
      clientId: Array.isArray(payload.aud) ? payload.aud.find((aud) => audiences.includes(aud)) : payload.aud,
    };
  }

  /**
   * Checks the signed payload of one of Apple's server-to-server
   * notifications (apple-notifications.js): signed with Apple's keys, issued
   * by Apple for this app, at most NOTIFICATION_MAX_AGE_S old. Resolves with
   * { type, sub, email, isPrivateEmail, eventTime (seconds), duplicate,
   * remember }: duplicate says the same notification was handled before, and
   * remember() marks it handled, once it has been. Rejects with an error whose
   * status is 400 for anything that is not such a notification, or 503 when
   * Apple's keys cannot be fetched now (Apple sends it again).
   */
  async function verifyNotification(signed) {
    if (!enabled) throw notificationError(404, 'Sign in with Apple is off');
    if (typeof signed !== 'string' || !signed || signed.length > 16_384) throw notificationError(400, 'no signed payload');
    const { createRemoteJWKSet, jwtVerify } = await loadJose();
    keys ??= createRemoteJWKSet(new URL(urls.jwks));
    let payload;
    try {
      ({ payload } = await jwtVerify(signed, keys, {
        algorithms: ['RS256'],
        issuer: APPLE_ISSUER,
        audience: audiences,
        requiredClaims: ['iat', 'events'],
        maxTokenAge: NOTIFICATION_MAX_AGE_S,
        clockTolerance: CLOCK_TOLERANCE_S,
        currentDate: new Date(now()),
      }));
    } catch (err) {
      // Apple's keys out of reach, or a key this server has not fetched yet:
      // worth another delivery. Anything else is no notification from Apple.
      const later = KEYS_UNAVAILABLE.has(err?.code) || err?.name === 'TypeError' || err?.name === 'AbortError' || err?.name === 'TimeoutError';
      throw notificationError(later ? 503 : 400, later ? "Apple's keys cannot be fetched" : `the signature or claims do not check out (${err?.code || 'invalid'})`);
    }
    let events = payload.events;
    if (typeof events === 'string') {
      try {
        events = JSON.parse(events);
      } catch {
        throw notificationError(400, 'the events claim is no JSON');
      }
    }
    if (!events || typeof events !== 'object' || typeof events.type !== 'string' || !events.type
      || typeof events.sub !== 'string' || !events.sub) {
      throw notificationError(400, 'the events claim has no type or subject');
    }
    // Apple gives the event time in milliseconds; seconds are taken too.
    let eventTime = Number(events.event_time);
    if (!Number.isFinite(eventTime) || eventTime <= 0) eventTime = payload.iat;
    else if (eventTime > 1e11) eventTime = Math.floor(eventTime / 1000);
    const email = typeof events.email === 'string' && events.email ? events.email : null;
    // Handled notifications are kept like used nonces, until they are too old
    // to pass anyway. Marked only once handled, so one that failed is taken
    // again when Apple sends it again.
    const id = typeof payload.jti === 'string' && payload.jti ? `jti:${payload.jti}` : `jws:${signed}`;
    const seenKey = sha256Hex(`notification:${id}`);
    return {
      type: events.type,
      sub: events.sub,
      email,
      isPrivateEmail: truthy(events.is_private_email) || (email !== null && email.toLowerCase().endsWith(RELAY_SUFFIX)),
      eventTime,
      duplicate: nonceSeen(seenKey),
      remember: () => rememberNonce(seenKey, payload.iat + NOTIFICATION_MAX_AGE_S),
    };
  }

  // The client secret Apple's token and revoke endpoints want: a JWT signed
  // with the Sign in with Apple key, valid for five minutes.
  async function clientSecret(clientId) {
    const { importPKCS8, SignJWT } = await loadJose();
    signingKey ??= await importPKCS8(keyPem, 'ES256');
    const issuedAt = Math.floor(now() / 1000);
    return new SignJWT({})
      .setProtectedHeader({ alg: 'ES256', kid: keyId })
      .setIssuer(teamId)
      .setIssuedAt(issuedAt)
      .setExpirationTime(issuedAt + 300)
      .setAudience(APPLE_ISSUER)
      .setSubject(clientId)
      .sign(signingKey);
  }

  async function post(url, fields) {
    return fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields).toString(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  }

  /**
   * Exchanges an authorization code for a refresh token; resolves with the
   * token encrypted for storage, or null when Apple gave none. `sub` must be
   * the account the code belongs to.
   */
  async function exchangeCode(code, clientId, sub) {
    if (!enabled) throw new Error('Sign in with Apple is off');
    const response = await post(urls.token, {
      client_id: clientId,
      client_secret: await clientSecret(clientId),
      code,
      grant_type: 'authorization_code',
    });
    if (!response.ok) throw new Error(`Apple's token endpoint answered ${response.status}`);
    const answer = await response.json();
    if (answer.id_token) {
      const { decodeJwt } = await loadJose();
      if (decodeJwt(answer.id_token).sub !== sub) throw new Error('The code belongs to another Apple account');
    }
    return typeof answer.refresh_token === 'string' && answer.refresh_token ? encrypt({ token: answer.refresh_token, clientId }) : null;
  }

  // Apple subjects whose authorization code is being redeemed right now, with
  // how many codes: their token is not stored yet (accountDeleted).
  const redeeming = new Map();

  /**
   * Redeems the authorization code of a sign-in and keeps Apple's refresh
   * token with the identity, so deleting the account can revoke it. Runs after
   * the sign-in has answered, so the account may be gone by the time Apple
   * does (deleted at once): then nothing else would revoke the token, and it
   * goes into the revocation queue, which is worked at once. Resolves with
   * 'stored', 'queued' or 'none' (Apple gave no refresh token).
   */
  async function redeemCode(code, clientId, sub) {
    redeeming.set(sub, (redeeming.get(sub) || 0) + 1);
    try {
      const encrypted = await exchangeCode(code, clientId, sub);
      if (!encrypted) return 'none';
      if (!db) {
        await revoke(decrypt(encrypted));
        return 'revoked';
      }
      if (db.setIdentityRefreshToken('apple', sub, encrypted) > 0) return 'stored';
      db.queueAppleRevocation(encrypted);
      await processRevocations();
      return 'queued';
    } finally {
      const left = redeeming.get(sub) - 1;
      if (left > 0) redeeming.set(sub, left);
      else redeeming.delete(sub);
    }
  }

  function encrypt(value) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', tokenKey, iv);
    const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
    return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), data.toString('base64url')].join('.');
  }

  function openWith(key, stored) {
    const [version, iv, tag, data] = String(stored).split('.');
    if (version !== 'v1' || !iv || !tag || !data) throw new Error('Unknown token format');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    const plain = Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
    return JSON.parse(plain);
  }

  // With the current key, else with the previous one after a key change.
  function decrypt(stored) {
    try {
      return openWith(tokenKey, stored);
    } catch (err) {
      if (!previousTokenKey) throw err;
      return openWith(previousTokenKey, stored);
    }
  }

  /**
   * At start: every stored token (identities and the revocation queue) that
   * the current key cannot open but the previous one can is encrypted again
   * under the current key, so the previous key file can go. Tokens neither
   * opens are counted: they were stored under yet another key. Logs counts
   * only; resolves with { reencrypted, unreadable }.
   */
  function reencryptStoredTokens() {
    const counts = { reencrypted: 0, unreadable: 0 };
    if (!enabled || !db) return counts;
    for (const row of db.listStoredAppleTokens()) {
      try {
        openWith(tokenKey, row.token);
        continue;
      } catch {
        // Not under the current key.
      }
      let value = null;
      if (previousTokenKey) {
        try {
          value = openWith(previousTokenKey, row.token);
        } catch {
          // Under neither.
        }
      }
      if (value === null) counts.unreadable++;
      else counts.reencrypted += db.replaceStoredAppleToken(row, encrypt(value));
    }
    if (counts.reencrypted) {
      logger?.info(`[Apple] Encrypted ${counts.reencrypted} stored Sign in with Apple token(s) again under the current key; the previous key file is no longer needed for them.`);
    }
    if (counts.unreadable) {
      logger?.warn(`[Apple] ${counts.unreadable} stored Sign in with Apple token(s) open with neither the current key nor APPLE_SIWA_PREVIOUS_KEY_PATH, so they cannot be revoked. Set APPLE_SIWA_PREVIOUS_KEY_PATH to the key they were stored under (DEPLOYMENT.md).`);
    }
    return counts;
  }

  /** Revokes one refresh token at Apple; resolves when Apple confirmed it. */
  async function revoke({ token, clientId }) {
    const response = await post(urls.revoke, {
      client_id: clientId,
      client_secret: await clientSecret(clientId),
      token,
      token_type_hint: 'refresh_token',
    });
    if (!response.ok) throw new Error(`Apple's revoke endpoint answered ${response.status}`);
  }

  // ---- The revocation queue (apple_revocations, migration 014)

  const seconds = () => Math.floor(now() / 1000);
  let revocationRun = null; // the run in progress
  let runAgain = false; // a run was asked for while one was going
  let revocationTimer = null;

  /**
   * Revokes the queued refresh tokens of deleted accounts that are due; with
   * `all`, every queued one (at start: a restart is often what fixed the
   * cause). A token Apple confirms leaves the queue. One that fails waits
   * REVOKE_RETRY_S, then a day, between tries, and is given up with an error
   * in the log REVOKE_GIVE_UP_S after its deletion. Never rejects; resolves
   * with { revoked, waiting, givenUp } and sets a timer for the next due entry.
   * While Sign in with Apple is off, nothing can be revoked: the queue is only
   * reported, and entries past REVOKE_GIVE_UP_S are given up.
   */
  function processRevocations({ all = false } = {}) {
    if (!db) return Promise.resolve({ revoked: 0, waiting: 0, givenUp: 0 });
    if (revocationRun) {
      runAgain = true;
      return revocationRun;
    }
    revocationRun = (async () => {
      const counts = { revoked: 0, waiting: 0, givenUp: 0 };
      let everything = all;
      try {
        do {
          runAgain = false;
          if (enabled) await revocationPass(everything, counts);
          else reportQueueWhileOff(counts);
          everything = false;
        } while (runAgain);
      } catch (err) {
        logger?.error(`[Apple] Working the revocation queue failed: ${err.message}`);
      }
      if (counts.revoked || counts.givenUp || (enabled && counts.waiting)) {
        logger?.info(`[Apple] Revoked ${counts.revoked} Sign in with Apple token(s) of deleted accounts; ${counts.waiting} wait for another try, ${counts.givenUp} given up.`);
      }
      return counts;
    })().finally(() => {
      revocationRun = null;
      scheduleRevocations();
    });
    return revocationRun;
  }

  async function revocationPass(all, counts) {
    let afterId = 0;
    for (;;) {
      const rows = db.listAppleRevocations({ dueBy: all ? Number.MAX_SAFE_INTEGER : seconds(), afterId, limit: REVOKE_BATCH });
      if (!rows.length) return;
      for (const row of rows) {
        afterId = row.id;
        let failure = null;
        let entry = null;
        try {
          entry = decrypt(row.token);
        } catch {
          failure = 'it cannot be decrypted with the Sign in with Apple key (see DEPLOYMENT.md)';
        }
        if (entry) {
          try {
            await revoke(entry);
          } catch (err) {
            failure = err.message;
          }
        }
        if (!failure) {
          db.deleteAppleRevocation(row.id);
          counts.revoked++;
          continue;
        }
        const nowS = seconds();
        if (nowS - row.created_at >= REVOKE_GIVE_UP_S) {
          db.deleteAppleRevocation(row.id);
          counts.givenUp++;
          logger?.error(`[Apple] Gave up revoking a Sign in with Apple token of a deleted account after ${row.attempts + 1} tries in ${Math.round((nowS - row.created_at) / DAY_S)} days: ${failure}.`);
          continue;
        }
        const attempts = row.attempts + 1;
        const pause = REVOKE_RETRY_S[attempts - 1] ?? DAY_S;
        db.postponeAppleRevocation(row.id, attempts, nowS + pause);
        counts.waiting++;
        logger?.warn(`[Apple] Revoking a Sign in with Apple token of a deleted account failed (try ${attempts}): ${failure}. Next try in ${Math.round(pause / 60)} min.`);
      }
    }
  }

  function reportQueueWhileOff(counts) {
    const givenUp = db.dropAppleRevocationsBefore(seconds() - REVOKE_GIVE_UP_S);
    if (givenUp) {
      counts.givenUp += givenUp;
      logger?.error(`[Apple] Gave up revoking ${givenUp} Sign in with Apple token(s) of accounts deleted over ${REVOKE_GIVE_UP_S / DAY_S} days ago: Sign in with Apple is off.`);
    }
    const { waiting } = db.appleRevocationQueue();
    counts.waiting += waiting;
    if (waiting) {
      logger?.warn(`[Apple] ${waiting} Sign in with Apple token(s) of deleted accounts wait to be revoked, but Sign in with Apple is off: set the APPLE_* values (DEPLOYMENT.md).`);
    }
  }

  // The next run, when the next queued entry is due: at least a second, at
  // most a day away (the daily cleanup in index.js runs the queue as well).
  function scheduleRevocations() {
    if (revocationTimer) clearTimer(revocationTimer);
    revocationTimer = null;
    if (!enabled) return;
    let nextAt;
    try {
      nextAt = db.appleRevocationQueue().nextAt;
    } catch (err) {
      logger?.error(`[Apple] Reading the revocation queue failed: ${err.message}`);
      return;
    }
    if (nextAt === null || nextAt === undefined) return;
    const delayMs = Math.min(DAY_S * 1000, Math.max(1000, nextAt * 1000 - now()));
    revocationTimer = setTimer(() => {
      revocationTimer = null;
      processRevocations();
    }, delayMs);
  }

  /**
   * After an account went (gdpr.eraseAccount), with what its Apple identities
   * held (db.appleIdentitiesOf, read before): their refresh tokens are in the
   * queue (migration 014's trigger) and are revoked now. An identity without
   * a token leaves nothing to revoke, which is logged, without any id, unless
   * its code is still being redeemed: redeemCode queues that token.
   */
  function accountDeleted(appleIdentities = []) {
    if (appleIdentities.some((identity) => !identity.hasToken && !redeeming.has(identity.subject))) {
      logger?.warn('[Apple] A deleted account signed in with Apple had no stored refresh token, so nothing was revoked at Apple: the app sent no sign-in code, Apple gave no token, or the person had stopped using Sign in with Apple with CueVote.');
    }
    return appleIdentities.some((identity) => identity.hasToken) ? processRevocations() : null;
  }

  return {
    enabled,
    verifyIdentityToken,
    verifyNotification,
    exchangeCode,
    redeemCode,
    processRevocations,
    accountDeleted,
    reencryptStoredTokens,
    encrypt,
    decrypt,
  };
}

module.exports = { setup, sha256Hex, APPLE_URLS, APPLE_ISSUER };
