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
 * Returns `verify(idToken)`, which resolves with { sub, email, name, picture }
 * for a valid token and rejects otherwise.
 *
 * - `audience`: the OAuth client ID(s) the token may be issued for. The
 *   Android app asks Credential Manager for a token for the web client ID
 *   (serverClientId); the iOS app signs in with its own client ID.
 * - `jwksUrl`: where the signing keys come from; Google's by default. jose
 *   caches them and fetches again when a token names an unknown key.
 * - `nonces`: the store of nonces this server issued (login-nonce.js). A token
 *   with a `nonce` claim is accepted only if the store issued that nonce and
 *   it is still fresh; the nonce is used up then. A token without one is
 *   accepted as before (the web sign-in, older app versions).
 */
function createIdTokenVerifier({ audience, jwksUrl = GOOGLE_JWKS_URL, nonces = null } = {}) {
  let keys = null;
  return async function verifyIdToken(idToken) {
    if (!audience || (Array.isArray(audience) && audience.length === 0)) throw new Error('No Google client ID configured');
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
    if (payload.nonce !== undefined && !(nonces && nonces.consume(payload.nonce))) {
      throw new Error('ID token nonce is unknown, used or expired');
    }
    return {
      sub: payload.sub,
      email: payload.email,
      email_verified: true,
      name: payload.name,
      picture: payload.picture,
    };
  };
}

module.exports = { createIdTokenVerifier, GOOGLE_JWKS_URL };
