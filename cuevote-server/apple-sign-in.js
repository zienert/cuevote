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
//   Review Guideline 5.1.1(v)).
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
const REVOKE_DELAYS_MS = [0, 5_000, 60_000];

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

/**
 * @param {object} options
 * @param {object} [options.env] where the APPLE_* settings come from
 * @param {object} options.logger
 * @param {object} [options.db] takeAppleNonce, setIdentityRefreshToken and
 *   listIdentityRefreshTokens; without it, used nonces are kept in memory
 * @param {object} [options.urls] Apple's endpoints, for tests
 * @param {Function} [options.fetchImpl] fetch, for tests
 */
function setup({ env = process.env, logger, db = null, urls = APPLE_URLS, fetchImpl = (...args) => globalThis.fetch(...args), now = () => Date.now() } = {}) {
  const teamId = env.APPLE_TEAM_ID;
  const keyId = env.APPLE_SIWA_KEY_ID;
  const keyPath = env.APPLE_SIWA_PRIVATE_KEY_PATH;
  const bundleId = env.APPLE_BUNDLE_ID;
  const servicesId = env.APPLE_SERVICES_ID;
  const audiences = [bundleId, servicesId].filter(Boolean);

  let keyPem = null;
  if (teamId && keyId && keyPath && bundleId) {
    try {
      keyPem = fs.readFileSync(keyPath, 'utf8');
    } catch (err) {
      logger?.error(`[Apple] Cannot read the Sign in with Apple key: ${err.code || err.message}. Sign in with Apple stays off.`);
    }
  } else if (teamId || keyId || keyPath || bundleId) {
    logger?.warn('[Apple] Sign in with Apple needs APPLE_TEAM_ID, APPLE_SIWA_KEY_ID, APPLE_SIWA_PRIVATE_KEY_PATH and APPLE_BUNDLE_ID; it stays off.');
  }
  const enabled = keyPem !== null;

  // The refresh tokens are encrypted with a key derived from the Sign in with
  // Apple key, which lives outside the database: a copy of the database or a
  // backup alone cannot revoke or use them.
  const tokenKey = enabled
    ? Buffer.from(crypto.hkdfSync('sha256', Buffer.from(keyPem, 'utf8'), Buffer.from('cuevote'), Buffer.from('apple-refresh-token'), 32))
    : null;

  let keys = null;
  let signingKey = null;
  // Nonces seen, by hash, until their token can no longer pass (its expiry
  // plus the clock tolerance): a token works once. In the database, so a
  // restart does not forget them; in memory only without one (tests).
  const usedNonces = new Map();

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

  /**
   * Redeems the authorization code of a sign-in and keeps Apple's refresh
   * token with the identity, so deleting the account can revoke it. Runs after
   * the sign-in has answered, so the account may be gone by the time Apple
   * does (deleted at once): then nothing would ever revoke the token, and it is
   * revoked right away. Resolves with 'stored', 'revoked' or 'none' (Apple
   * gave no refresh token).
   */
  async function redeemCode(code, clientId, sub) {
    const encrypted = await exchangeCode(code, clientId, sub);
    if (!encrypted) return 'none';
    if (db && db.setIdentityRefreshToken('apple', sub, encrypted) > 0) return 'stored';
    await revokeAll([decrypt(encrypted)]);
    return 'revoked';
  }

  function encrypt(value) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', tokenKey, iv);
    const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
    return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), data.toString('base64url')].join('.');
  }

  function decrypt(stored) {
    const [version, iv, tag, data] = String(stored).split('.');
    if (version !== 'v1' || !iv || !tag || !data) throw new Error('Unknown token format');
    const decipher = crypto.createDecipheriv('aes-256-gcm', tokenKey, Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    const plain = Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
    return JSON.parse(plain);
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

  /**
   * The Apple tokens of an account, decrypted. Read them before the account's
   * rows are deleted, revoke them after (revokeAll).
   */
  function tokensForUser(userId) {
    if (!enabled || !db) return [];
    const tokens = [];
    for (const stored of db.listIdentityRefreshTokens(userId, 'apple')) {
      try {
        tokens.push(decrypt(stored));
      } catch {
        // Encrypted with an earlier Sign in with Apple key (see DEPLOYMENT.md).
        logger?.warn('[Apple] A stored refresh token cannot be decrypted with the current key; it was not revoked.');
      }
    }
    return tokens;
  }

  /** Revokes tokens in the background, retrying a few times. Resolves with how many went through. */
  async function revokeAll(tokens, { delays = REVOKE_DELAYS_MS } = {}) {
    let revoked = 0;
    for (const entry of tokens) {
      for (const delay of delays) {
        if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
        try {
          await revoke(entry);
          revoked++;
          break;
        } catch (err) {
          logger?.warn(`[Apple] Revoking a Sign in with Apple token failed: ${err.message}`);
        }
      }
    }
    if (tokens.length) logger?.info(`[Apple] Revoked ${revoked} of ${tokens.length} Sign in with Apple token(s) of a deleted account.`);
    return revoked;
  }

  return { enabled, verifyIdentityToken, exchangeCode, redeemCode, tokensForUser, revokeAll, encrypt, decrypt };
}

module.exports = { setup, sha256Hex, APPLE_URLS, APPLE_ISSUER };
