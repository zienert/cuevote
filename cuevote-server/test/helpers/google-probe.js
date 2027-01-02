// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Preloaded after server-probe.js by tests that sign in with Google: answers
// for the addresses LOGIN asks instead of the network. An access token is the
// profile Google would report (googleToken in server.js); the keys that ID
// tokens are checked against come from CUEVOTE_TEST_GOOGLE_JWKS. Anything else
// still fails, as in server-probe.js.

const noNetwork = globalThis.fetch;

globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === 'string' ? input : (input.href ?? input.url);
  if (url.startsWith('https://oauth2.googleapis.com/tokeninfo?')) {
    return Response.json({ aud: process.env.GOOGLE_CLIENT_ID });
  }
  if (url === 'https://www.googleapis.com/oauth2/v3/userinfo') {
    const token = init.headers.Authorization.slice('Bearer '.length);
    return Response.json(JSON.parse(Buffer.from(token, 'base64url').toString('utf8')));
  }
  if (url === 'https://www.googleapis.com/oauth2/v3/certs') {
    return new Response(process.env.CUEVOTE_TEST_GOOGLE_JWKS || '{"keys":[]}', { headers: { 'Content-Type': 'application/json' } });
  }
  return noNetwork(input, init);
};
