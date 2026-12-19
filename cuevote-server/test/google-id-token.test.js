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
const { makeWorkDir, startServer, connect, waitFor } = require('./helpers/server');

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
  const NONCE = /^[A-Za-z0-9_-]{56}$/;

  it('issues distinct, URL-safe nonces', () => {
    const nonces = createNonceStore();
    const a = nonces.issue().nonce;
    const b = nonces.issue().nonce;
    assert.notEqual(a, b);
    assert.match(a, NONCE);
  });

  it('stores nothing for an issued nonce, so many networks cannot shut out another', () => {
    const nonces = createNonceStore();
    // More than the old shared store held (10,000), from 1,000 networks.
    for (let net = 0; net < 1000; net++) {
      for (let i = 0; i < 12; i++) assert.ok(nonces.issue(`2001:db8:0:${net.toString(16)}::/64`).nonce);
    }
    assert.equal(nonces.size, 0);
    assert.match(nonces.issue('198.51.100.7').nonce, NONCE);
  });

  it('gives one network many nonces, then a few at a time', () => {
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

  it('leaves room for a party behind one address', () => {
    const nonces = createNonceStore();
    for (let i = 0; i < BUDGETS.loginNoncePerNet.capacity; i++) assert.ok(nonces.issue('203.0.113.9').nonce);
    assert.ok(BUDGETS.loginNoncePerNet.capacity >= 100);
  });

  it('takes a nonce once, and remembers it only until it expires', () => {
    let clock = 1_000_000;
    const nonces = createNonceStore({ ttlMs: 1000, now: () => clock });
    const { nonce } = nonces.issue();
    assert.equal(nonces.size, 0, 'issuing stores nothing');
    assert.equal(nonces.consume(nonce), true);
    assert.equal(nonces.size, 1);
    assert.equal(nonces.consume(nonce), false, 'used');
    clock += 1000;
    assert.equal(nonces.consume(nonce), false, 'expired');
    assert.equal(nonces.size, 0);
  });

  it('refuses a nonce that expired before its first use', () => {
    let clock = 1_000_000;
    const nonces = createNonceStore({ ttlMs: 1000, now: () => clock });
    const { nonce } = nonces.issue();
    clock += 1000;
    assert.equal(nonces.consume(nonce), false);
    assert.equal(nonces.size, 0);
  });

  it('refuses a nonce from another key, a restarted server among them', () => {
    const before = createNonceStore();
    const after = createNonceStore();
    assert.equal(after.consume(before.issue().nonce), false);
  });

  it('refuses a nonce that was changed, in its expiry or anywhere else', () => {
    let clock = 1_000_000;
    const nonces = createNonceStore({ now: () => clock });
    const raw = Buffer.from(nonces.issue().nonce, 'base64url');
    for (const at of [0, 15, 16, 21, 22, 41]) {
      const changed = Buffer.from(raw);
      changed[at] ^= 1;
      assert.equal(nonces.consume(changed.toString('base64url')), false, `byte ${at}`);
    }
    // A later expiry without the key to sign it.
    const later = Buffer.from(raw);
    later.writeUIntBE(clock + 60 * 60 * 1000, 16, 6);
    assert.equal(nonces.consume(later.toString('base64url')), false);
    assert.equal(nonces.consume(raw.toString('base64url')), true);
  });

  it('does not let a clock that stepped back make a nonce live longer', () => {
    let clock = 10_000_000;
    const nonces = createNonceStore({ ttlMs: 1000, now: () => clock });
    const { nonce } = nonces.issue();
    clock -= 5000;
    assert.equal(nonces.consume(nonce), false);
  });

  it('refuses further sign-ins while the list of used nonces is full, instead of forgetting one', () => {
    let clock = 1_000_000;
    const nonces = createNonceStore({ ttlMs: 1000, maxUsed: 2, now: () => clock });
    const [a, b, c] = [nonces.issue().nonce, nonces.issue().nonce, nonces.issue().nonce];
    assert.equal(nonces.consume(a), true);
    assert.equal(nonces.consume(b), true);
    assert.equal(nonces.consume(c), false, 'full');
    assert.equal(nonces.consume(a), false, 'a stays used');
    clock += 1000;
    const d = nonces.issue().nonce;
    assert.equal(nonces.consume(d), true, 'expired uses make room');
  });

  it('ignores anything that is not a nonce of its own', () => {
    const nonces = createNonceStore();
    for (const value of [undefined, null, 42, '', 'made-up', 'A'.repeat(56), `${nonces.issue().nonce}=`]) {
      assert.equal(nonces.consume(value), false, String(value));
    }
  });
});

describe('GET_LOGIN_NONCE on the server', () => {
  let dir;
  let server;
  const sockets = [];
  // Sends `count` requests at once and collects the answers in order.
  const askMany = (ws, count) => new Promise((resolve, reject) => {
    const replies = [];
    const timer = setTimeout(() => reject(new Error('no answer')), 10_000);
    const onMessage = (raw) => {
      const message = JSON.parse(raw);
      if (message.type !== 'LOGIN_NONCE') return;
      replies.push(message.payload);
      if (replies.length === count) {
        clearTimeout(timer);
        ws.off('message', onMessage);
        resolve(replies);
      }
    };
    ws.on('message', onMessage);
    for (let i = 0; i < count; i++) ws.send(JSON.stringify({ type: 'GET_LOGIN_NONCE' }));
  });
  const ask = async (ws) => (await askMany(ws, 1))[0];
  const open = async (ip) => {
    const ws = await connect(server.port, { ip });
    sockets.push(ws);
    return ws;
  };

  before(async () => {
    dir = makeWorkDir();
    server = await startServer({ cwd: dir });
  });

  after(async () => {
    for (const ws of sockets) ws.close();
    await server?.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('answers nonces to a party behind one address, and refuses a network that asked too often', async () => {
    const { capacity } = BUDGETS.loginNoncePerNet;
    // Several guests behind one address; each socket stays under the
    // server's message rate (60 in 10 seconds).
    const perGuest = 40;
    let issued = 0;
    for (let left = capacity; left > 0; left -= perGuest) {
      const guest = await open('198.51.100.7');
      for (const reply of await askMany(guest, Math.min(perGuest, left))) {
        assert.match(reply.nonce, /^[A-Za-z0-9_-]{56}$/);
        issued++;
      }
    }
    assert.equal(issued, capacity);
    assert.deepEqual(await ask(await open('198.51.100.7')), { nonce: null, reason: 'limited' });

    assert.match((await ask(await open('198.51.100.8'))).nonce, /^[A-Za-z0-9_-]{56}$/);
    // The refusal reaches the log through the server's output, which can arrive after the replies.
    await waitFor(() => server.logLines().some((line) => line.event === 'login_nonce_refused'), { what: 'the refusal in the log' });
    assert.equal(server.logLines().filter((line) => line.event === 'login_nonce_refused').length, 1);
  });

  it('keeps answering other networks while many networks ask at once', async () => {
    // The attack of the third review: many /64s of one /55 asking at once.
    const askers = await Promise.all(Array.from({ length: 32 }, (_, i) => open(`2001:db8:0:${(0x1000 + i).toString(16)}::7`)));
    const replies = (await Promise.all(askers.map((ws) => askMany(ws, 21)))).flat();
    assert.equal(replies.filter((reply) => reply.nonce).length, 32 * 21);
    assert.match((await ask(await open('192.0.2.44'))).nonce, /^[A-Za-z0-9_-]{56}$/);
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
