// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Preloaded after server-probe.js by tests of Sign in with Apple: answers for
// Apple's endpoints instead of the network. The keys come from
// CUEVOTE_TEST_APPLE_JWKS; each token exchange and revocation is written as a
// line to CUEVOTE_TEST_APPLE_LOG ("token:<client>:<code>",
// "revoke:<client>:<token>"). A code starting with "slow-" is answered after
// half a second, as a slow Apple would. With CUEVOTE_TEST_APPLE_REVOKE_STATUS
// set, the revoke endpoint answers with that status instead of 200, and the
// line reads "revoke-refused:<client>:<token>". Anything else still fails like
// server-probe.js.

const fs = require('node:fs');

const jwks = process.env.CUEVOTE_TEST_APPLE_JWKS || '{"keys":[]}';
const logFile = process.env.CUEVOTE_TEST_APPLE_LOG;
const revokeStatus = Number(process.env.CUEVOTE_TEST_APPLE_REVOKE_STATUS || 200);
const record = (line) => {
  if (logFile) fs.appendFileSync(logFile, `${line}\n`);
};
const noNetwork = globalThis.fetch;

globalThis.fetch = async (input, init = {}) => {
  const href = typeof input === 'string' ? input : (input.href ?? input.url);
  const form = () => new URLSearchParams(String(init.body ?? ''));
  if (href === 'https://appleid.apple.com/auth/keys') {
    return new Response(jwks, { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  if (href === 'https://appleid.apple.com/auth/token') {
    const body = form();
    if (String(body.get('code')).startsWith('slow-')) await new Promise((resolve) => setTimeout(resolve, 500));
    record(`token:${body.get('client_id')}:${body.get('code')}`);
    return Response.json({ access_token: 'access', token_type: 'Bearer', expires_in: 3600, refresh_token: `refresh-${body.get('code')}` });
  }
  if (href === 'https://appleid.apple.com/auth/revoke') {
    const body = form();
    if (revokeStatus !== 200) {
      record(`revoke-refused:${body.get('client_id')}:${body.get('token')}`);
      return new Response('', { status: revokeStatus });
    }
    record(`revoke:${body.get('client_id')}:${body.get('token')}`);
    return new Response('', { status: 200 });
  }
  return noNetwork(input, init);
};
