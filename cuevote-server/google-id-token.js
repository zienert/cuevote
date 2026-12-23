// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Verifies the Google ID tokens of the Android app's native sign-in
// (Credential Manager, "Sign in with Google"). The web and iOS sign-in send an
// access token, which Google's tokeninfo endpoint checks. An ID token is a JWT
// signed by Google instead: its signature is checked against Google's
// published keys, and its claims against what this server expects. The
// account is the same either way: `sub` is the Google account ID that the
// userinfo endpoint reports for an access token.
//
// A token from an app must carry a one-time nonce this server issued
// (login-nonce.js), so a token that is captured on the way cannot be used
// again. The app is told apart by the token's authorized party: Credential
// Manager issues the token for the web client ID (`aud`) and names the
// Android client as `azp`.

const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const GOOGLE_ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];

// jose is an ES module and this server is CommonJS, so it is imported on
// first use.
let josePromise = null;
function loadJose() {
  josePromise ??= import('jose');
  return josePromise;
}

/**
 * Returns `verify(idToken)`, which resolves with { sub, email, email_verified,
 * name, picture }, as the userinfo endpoint names them, for a valid token and
 * rejects otherwise.
 *
 * - `audience`: the OAuth client ID the token must be issued for. The app asks
 *   Credential Manager for a token for the web client ID (serverClientId),
 *   the same GOOGLE_CLIENT_ID the access-token sign-in accepts.
 * - `jwksUrl`: where the signing keys come from; Google's by default. jose
 *   caches them and fetches again when a token names an unknown key.
 * - `nonces`: the store of nonces this server issued (login-nonce.js). A token
 *   with a `nonce` claim is accepted only if the store issued that nonce and
 *   it is still fresh; the nonce is used up then.
 * - `webClientId`: the web OAuth client ID. A token whose authorized party
 *   (`azp`, or `aud` without one) is any other client comes from an app and
 *   is refused without a nonce.
 * - `webNonceRequiredFrom`: when the web client's own tokens need a nonce too
 *   (ms since 1970). Before then they may come without one, so pages loaded
 *   before the change keep signing in. null: from now on.
 */
function createIdTokenVerifier({
  audience,
  jwksUrl = GOOGLE_JWKS_URL,
  nonces = null,
  webClientId = null,
  webNonceRequiredFrom = null,
  now = Date.now,
} = {}) {
  let keys = null;

  // Only the web client's own tokens, and only until webNonceRequiredFrom.
  function mayGoWithoutNonce(payload) {
    if (!webClientId || webNonceRequiredFrom === null) return false;
    const presenter = typeof payload.azp === 'string' && payload.azp
      ? payload.azp
      : (Array.isArray(payload.aud) ? payload.aud[0] : payload.aud);
    return presenter === webClientId && now() < webNonceRequiredFrom;
  }

  return async function verifyIdToken(idToken) {
    if (!audience) throw new Error('No Google client ID configured');
    const { createRemoteJWKSet, jwtVerify } = await loadJose();
    keys ??= createRemoteJWKSet(new URL(jwksUrl));
    const { payload } = await jwtVerify(idToken, keys, {
      algorithms: ['RS256'],
      issuer: GOOGLE_ISSUERS,
      audience,
      requiredClaims: ['sub', 'exp', 'iat'],
      // Room for a server clock a little behind Google's.
      clockTolerance: 30,
    });
    // An unverified address could belong to someone else.
    if (payload.email_verified !== true && payload.email_verified !== 'true') {
      throw new Error('Google account email is not verified');
    }
    if (typeof payload.sub !== 'string' || payload.sub.length === 0) {
      throw new Error('ID token has no subject');
    }
    if (payload.nonce === undefined) {
      if (!mayGoWithoutNonce(payload)) throw new Error('ID token has no nonce');
    } else if (!(nonces && nonces.consume(payload.nonce))) {
      throw new Error('ID token nonce is unknown, used or expired');
    }
    return {
      sub: payload.sub,
      email: payload.email,
      email_verified: payload.email_verified,
      name: payload.name,
      picture: payload.picture,
    };
  };
}

module.exports = { createIdTokenVerifier, GOOGLE_JWKS_URL };
