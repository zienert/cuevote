// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Preloaded after server-probe.js by tests that sign in with Google: answers
// for the two addresses LOGIN asks instead of the network. The access token is
// the profile Google would report (googleToken in server.js). Anything else
// still fails, as in server-probe.js.

const noNetwork = globalThis.fetch;

globalThis.fetch = async (input, init = {}) => {
  const url = String(input);
  if (url.startsWith('https://oauth2.googleapis.com/tokeninfo?')) {
    return Response.json({ aud: process.env.GOOGLE_CLIENT_ID });
  }
  if (url === 'https://www.googleapis.com/oauth2/v3/userinfo') {
    const token = init.headers.Authorization.slice('Bearer '.length);
    return Response.json(JSON.parse(Buffer.from(token, 'base64url').toString('utf8')));
  }
  return noNetwork(input, init);
};
