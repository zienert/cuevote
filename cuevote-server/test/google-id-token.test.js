// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// The ID-token check of the Android app's sign-in, against a key generated
// here and a local stand-in for Google's JWKS endpoint, and the nonces it
// needs (login-nonce.js), also through the running server.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const { createIdTokenVerifier } = require('../google-id-token');
const { createNonceStore } = require('../login-nonce');
const { BUDGETS } = require('../limits');
const schemas = require('../schemas');
const { makeWorkDir, startServer, connect, request } = require('./helpers/server');

const AUDIENCE = '123-web.apps.googleusercontent.com';
const ANDROID_CLIENT = '123-android.apps.googleusercontent.com';
const IOS_CLIENT = '123-ios.apps.googleusercontent.com';
const KID = 'test-key-1';

let jose;
let signingKey;
let otherKey;
let server;
let jwksUrl;
let jwksRequests = 0;

/** A token as Google issues it, with `claims` and `header` overriding the defaults. */
async function makeToken({ claims = {}, header = {}, key = signingKey } = {}) {
  const now = Math.floor(Date.now() / 1000);
  return new jose.SignJWT({
    iss: 'https://accounts.google.com',
    aud: AUDIENCE,
    azp: ANDROID_CLIENT,
    sub: '110169484474386276334',
    email: 'guest@example.com',
    email_verified: true,
    name: 'Test User',
    picture: 'https://lh3.googleusercontent.com/a/test',
    iat: now,
    exp: now + 3600,
    ...claims,
  })
    .setProtectedHeader({ alg: 'RS256', kid: KID, typ: 'JWT', ...header })
    .sign(key);
}

function verifier(options = {}) {
  return createIdTokenVerifier({ audience: AUDIENCE, jwksUrl, ...options });
}

// A verifier with a nonce store of its own, and a token carrying a nonce
// from it, as the app brings one.
async function signedInWithNonce(claims = {}) {
  const nonces = createNonceStore();
  const verify = verifier({ nonces });
  const token = await makeToken({ claims: { nonce: nonces.issue().nonce, ...claims } });
  return { verify, token, nonces };
}

before(async () => {
  jose = await import('jose');
  const pair = await jose.generateKeyPair('RS256');
  signingKey = pair.privateKey;
  otherKey = (await jose.generateKeyPair('RS256')).privateKey;
  const publicJwk = { ...(await jose.exportJWK(pair.publicKey)), kid: KID, alg: 'RS256', use: 'sig' };

  server = http.createServer((req, res) => {
    if (req.url !== '/oauth2/v3/certs') {
      res.writeHead(404).end();
      return;
    }
    jwksRequests++;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ keys: [publicJwk] }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  jwksUrl = `http://127.0.0.1:${server.address().port}/oauth2/v3/certs`;
});

after(() => new Promise((resolve) => server.close(resolve)));

describe('Google ID token verification', () => {
  it('accepts a valid token and returns the account', async () => {
    const before = jwksRequests;
    const { verify, token } = await signedInWithNonce();
    const account = await verify(token);
    assert.deepEqual(account, {
      sub: '110169484474386276334',
      email: 'guest@example.com',
      email_verified: true,
      name: 'Test User',
      picture: 'https://lh3.googleusercontent.com/a/test',
    });
    assert.ok(jwksRequests > before, 'the keys came from the JWKS endpoint');
  });

  it('accepts the issuer without scheme, which Google also uses', async () => {
    const { verify, token } = await signedInWithNonce({ iss: 'accounts.google.com' });
    assert.equal((await verify(token)).sub, '110169484474386276334');
  });

  it('rejects a token for another client ID', async () => {
    const token = await makeToken({ claims: { aud: 'someone-else.apps.googleusercontent.com' } });
    await assert.rejects(verifier()(token), { code: 'ERR_JWT_CLAIM_VALIDATION_FAILED', claim: 'aud' });
  });

  it('rejects an expired token', async () => {
    const now = Math.floor(Date.now() / 1000);
    const token = await makeToken({ claims: { iat: now - 7200, exp: now - 3600 } });
    await assert.rejects(verifier()(token), { code: 'ERR_JWT_EXPIRED' });
  });

  it('rejects a token signed with another key', async () => {
    const token = await makeToken({ key: otherKey });
    await assert.rejects(verifier()(token), { code: 'ERR_JWS_SIGNATURE_VERIFICATION_FAILED' });
  });

  it('rejects a token whose claims were changed after signing', async () => {
    const [header, , signature] = (await makeToken()).split('.');
    const forged = Buffer.from(JSON.stringify({
      iss: 'https://accounts.google.com',
      aud: AUDIENCE,
      sub: 'someone-else',
      email_verified: true,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 3600,
    })).toString('base64url');
    await assert.rejects(verifier()(`${header}.${forged}.${signature}`), { code: 'ERR_JWS_SIGNATURE_VERIFICATION_FAILED' });
  });

  it('rejects a token from another issuer', async () => {
    const token = await makeToken({ claims: { iss: 'https://evil.example' } });
    await assert.rejects(verifier()(token), { code: 'ERR_JWT_CLAIM_VALIDATION_FAILED', claim: 'iss' });
  });

  it('rejects an account whose email is not verified', async () => {
    const { verify, token } = await signedInWithNonce({ email_verified: false });
    await assert.rejects(verify(token), /email is not verified/);
  });

  it('rejects a token signed with a shared secret instead of Google\'s key', async () => {
    const secret = new TextEncoder().encode('a-secret-anyone-could-pick-0123456789');
    const token = await new jose.SignJWT({ sub: 'x', aud: AUDIENCE, iss: 'https://accounts.google.com', email_verified: true })
      .setProtectedHeader({ alg: 'HS256', kid: KID })
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(secret);
    await assert.rejects(verifier()(token), { code: 'ERR_JOSE_ALG_NOT_ALLOWED' });
  });

  it('rejects a token naming a key Google does not publish', async () => {
    const token = await makeToken({ header: { kid: 'unknown-key' } });
    await assert.rejects(verifier()(token), { code: 'ERR_JWKS_NO_MATCHING_KEY' });
  });

  it('rejects anything that is not a JWT', async () => {
    await assert.rejects(verifier()('ya29.an-access-token'), { code: 'ERR_JWS_INVALID' });
  });

  it('rejects every token while no client ID is configured', async () => {
    const verify = createIdTokenVerifier({ audience: undefined, jwksUrl });
    await assert.rejects(verify(await makeToken()), /No Google client ID configured/);
  });
});

describe('Google ID token nonce', () => {
  it('accepts a token with a nonce this server issued, once', async () => {
    const { verify, token } = await signedInWithNonce();
    assert.equal((await verify(token)).sub, '110169484474386276334');
    await assert.rejects(verify(token), /nonce is unknown, used or expired/);
  });

  it('accepts a token the iOS app got for its own client ID, with a nonce, once', async () => {
    const IOS_AUDIENCE = '123-ios.apps.googleusercontent.com';
    const nonces = createNonceStore();
    const verify = createIdTokenVerifier({ audience: [AUDIENCE, IOS_AUDIENCE], jwksUrl, nonces, webClientId: AUDIENCE });
    const { nonce } = nonces.issue();
    const token = await makeToken({ claims: { aud: IOS_AUDIENCE, azp: IOS_AUDIENCE, nonce } });
    assert.equal((await verify(token)).sub, '110169484474386276334');
    await assert.rejects(verify(token), /nonce/);
    await assert.rejects(verify(await makeToken({ claims: { aud: '123-other.apps.googleusercontent.com' } })));
  });

  it('rejects a token with a nonce this server never issued', async () => {
    const verify = verifier({ nonces: createNonceStore() });
    await assert.rejects(verify(await makeToken({ claims: { nonce: 'made-up' } })), /nonce/);
  });

  it('rejects a token whose nonce expired', async () => {
    let clock = 1_000_000;
    const nonces = createNonceStore({ ttlMs: 1000, now: () => clock });
    const verify = verifier({ nonces });
    const { nonce } = nonces.issue();
    clock += 1001;
    await assert.rejects(verify(await makeToken({ claims: { nonce } })), /nonce/);
  });

  it('rejects an Android token without a nonce', async () => {
    const verify = verifier({ nonces: createNonceStore(), webClientId: AUDIENCE });
    await assert.rejects(verify(await makeToken()), /has no nonce/);
  });

  it('rejects an iOS token without a nonce', async () => {
    const verify = verifier({ audience: [AUDIENCE, IOS_CLIENT], nonces: createNonceStore(), webClientId: AUDIENCE });
    await assert.rejects(verify(await makeToken({ claims: { aud: IOS_CLIENT, azp: IOS_CLIENT } })), /has no nonce/);
  });

  it('rejects the web client\'s own token without a nonce unless a later date is set', async () => {
    const web = { claims: { azp: AUDIENCE } };
    const now = () => Date.parse('2027-01-15T00:00:00Z');
    const noDate = verifier({ nonces: createNonceStore(), webClientId: AUDIENCE, now });
    await assert.rejects(noDate(await makeToken(web)), /has no nonce/);
    const datePassed = verifier({ nonces: createNonceStore(), webClientId: AUDIENCE, now, webNonceRequiredFrom: Date.parse('2027-01-01') });
    await assert.rejects(datePassed(await makeToken(web)), /has no nonce/);
    const beforeDate = verifier({ nonces: createNonceStore(), webClientId: AUDIENCE, now, webNonceRequiredFrom: Date.parse('2027-02-01') });
    assert.equal((await beforeDate(await makeToken(web))).sub, '110169484474386276334');
    // A token without azp names its client in aud (undefined leaves the claim out).
    assert.equal((await beforeDate(await makeToken({ claims: { azp: undefined } }))).sub, '110169484474386276334');
  });

  it('still requires a nonce from the apps before that date', async () => {
    const verify = verifier({
      nonces: createNonceStore(),
      webClientId: AUDIENCE,
      now: () => Date.parse('2027-01-15T00:00:00Z'),
      webNonceRequiredFrom: Date.parse('2027-02-01'),
    });
    await assert.rejects(verify(await makeToken()), /has no nonce/);
  });

  it('rejects a token with a nonce when no store is configured', async () => {
    await assert.rejects(verifier()(await makeToken({ claims: { nonce: 'n' } })), /nonce/);
  });
});

describe('Login nonce store', () => {
  it('issues distinct, URL-safe nonces', () => {
    const nonces = createNonceStore();
    const a = nonces.issue().nonce;
    const b = nonces.issue().nonce;
    assert.notEqual(a, b);
    assert.match(a, /^[A-Za-z0-9_-]{32}$/);
  });

  it('refuses new nonces when full instead of dropping live ones', () => {
    const nonces = createNonceStore({ max: 2 });
    const first = nonces.issue('net-a').nonce;
    nonces.issue('net-b');
    assert.deepEqual(nonces.issue('net-c'), { nonce: null, reason: 'full', inARow: 1 });
    assert.equal(nonces.issue('net-c').inARow, 2);
    assert.equal(nonces.consume(first), true);
    assert.ok(nonces.issue('net-c').nonce);
  });

  it('gives one network a few nonces at a time, others theirs', () => {
    let clock = 0;
    const nonces = createNonceStore({ perNet: { capacity: 2, windowMs: 60_000 }, now: () => clock });
    assert.ok(nonces.issue('net-a').nonce);
    assert.ok(nonces.issue('net-a').nonce);
    assert.deepEqual(nonces.issue('net-a'), { nonce: null, reason: 'limited', inARow: 1 });
    assert.equal(nonces.issue('net-a').inARow, 2);
    assert.ok(nonces.issue('net-b').nonce);
    clock += 30_000;
    assert.ok(nonces.issue('net-a').nonce, 'the budget refills');
  });

  it('frees expired nonces', () => {
    let clock = 0;
    const nonces = createNonceStore({ ttlMs: 10, max: 1, now: () => clock });
    nonces.issue();
    clock = 11;
    assert.equal(nonces.size, 0);
    assert.ok(nonces.issue().nonce);
  });

  it('ignores anything that is not a string', () => {
    assert.equal(createNonceStore().consume(undefined), false);
    assert.equal(createNonceStore().consume(42), false);
  });
});

describe('GET_LOGIN_NONCE on the server', () => {
  let dir;
  let server;
  const sockets = [];
  const ask = (ws) => request(ws, { type: 'GET_LOGIN_NONCE' }, (m) => m.type === 'LOGIN_NONCE');

  before(async () => {
    dir = makeWorkDir();
    server = await startServer({ cwd: dir });
  });

  after(async () => {
    for (const ws of sockets) ws.close();
    await server?.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('answers a nonce, and refuses a network that asked too often', async () => {
    const ws = await connect(server.port, { ip: '198.51.100.7' });
    sockets.push(ws);
    const { capacity } = BUDGETS.loginNoncePerNet;
    for (let i = 0; i < capacity; i++) {
      const reply = await ask(ws);
      assert.match(reply.payload.nonce, /^[A-Za-z0-9_-]{32}$/);
    }
    assert.deepEqual((await ask(ws)).payload, { nonce: null, reason: 'limited' });

    const other = await connect(server.port, { ip: '198.51.100.8' });
    sockets.push(other);
    assert.match((await ask(other)).payload.nonce, /^[A-Za-z0-9_-]{32}$/);
    assert.equal(server.logLines().filter((line) => line.event === 'login_nonce_refused').length, 1);
  });
});

describe('LoginPayload with an ID token', () => {
  it('accepts { idToken }', () => {
    const result = schemas.LoginPayload.safeParse({ idToken: 'eyJhbGciOiJSUzI1NiJ9.e30.sig' });
    assert.ok(result.success);
    assert.deepEqual(result.data, { idToken: 'eyJhbGciOiJSUzI1NiJ9.e30.sig' });
  });

  it('still accepts { token }', () => {
    const result = schemas.LoginPayload.safeParse({ token: 'ya29.abcdef' });
    assert.ok(result.success);
    assert.deepEqual(result.data, { token: 'ya29.abcdef' });
  });

  it('rejects an empty or oversized ID token', () => {
    assert.ok(!schemas.LoginPayload.safeParse({ idToken: '' }).success);
    assert.ok(!schemas.LoginPayload.safeParse({ idToken: 'x'.repeat(4097) }).success);
  });
});
