// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Sign in with Apple (apple-sign-in.js) against keys made here: a local
// stand-in for Apple's JWKS endpoint, and stubbed token and revoke endpoints.
// Nothing here talks to Apple.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { setup, sha256Hex } = require('../apple-sign-in');

const BUNDLE_ID = 'com.cuevote.app';
const SERVICES_ID = 'com.cuevote.web';
const TEAM_ID = 'TEAM123456';
const KEY_ID = 'KEY1234567';
const KID = 'apple-test-key';

let jose;
let appleKey;
let otherKey;
let siwaPublicKey;
let keyPath;
let otherKeyPath;
let server;
let jwksUrl;
const calls = [];

const silent = { info() {}, warn() {}, error() {} };

/** An identity token as Apple issues it. */
async function token({ claims = {}, nonce = 'n'.repeat(43), key = appleKey } = {}) {
  const now = Math.floor(Date.now() / 1000);
  return new jose.SignJWT({
    iss: 'https://appleid.apple.com',
    aud: BUNDLE_ID,
    sub: '001234.abcdef0123456789.1234',
    email: 'person@example.test',
    email_verified: 'true',
    is_private_email: 'false',
    nonce: sha256Hex(nonce),
    nonce_supported: true,
    iat: now,
    exp: now + 600,
    ...claims,
  }).setProtectedHeader({ alg: 'RS256', kid: KID }).sign(key);
}

function fakeApple(url, init) {
  const body = new URLSearchParams(init.body);
  calls.push({ url, body });
  if (url.endsWith('/token')) {
    return Response.json({ refresh_token: `refresh-${body.get('code')}`, id_token: body.get('code') === 'foreign' ? unsignedToken({ sub: 'someone-else' }) : undefined });
  }
  return new Response('', { status: body.get('token') === 'fails' ? 500 : 200 });
}

function unsignedToken(claims) {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'none' })}.${part(claims)}.`;
}

function apple(env = {}, options = {}) {
  return setup({
    env: { APPLE_TEAM_ID: TEAM_ID, APPLE_SIWA_KEY_ID: KEY_ID, APPLE_SIWA_PRIVATE_KEY_PATH: keyPath, APPLE_BUNDLE_ID: BUNDLE_ID, ...env },
    logger: silent,
    urls: { jwks: jwksUrl, token: 'https://apple.test/auth/token', revoke: 'https://apple.test/auth/revoke' },
    fetchImpl: fakeApple,
    ...options,
  });
}

before(async () => {
  jose = await import('jose');
  const pair = await jose.generateKeyPair('RS256');
  appleKey = pair.privateKey;
  otherKey = (await jose.generateKeyPair('RS256')).privateKey;
  const publicJwk = { ...(await jose.exportJWK(pair.publicKey)), kid: KID, alg: 'RS256', use: 'sig' };
  server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ keys: [publicJwk] }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  jwksUrl = `http://127.0.0.1:${server.address().port}/auth/keys`;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cuevote-apple-'));
  const siwa = await jose.generateKeyPair('ES256', { extractable: true });
  siwaPublicKey = siwa.publicKey;
  keyPath = path.join(dir, 'AuthKey.p8');
  fs.writeFileSync(keyPath, await jose.exportPKCS8(siwa.privateKey));
  otherKeyPath = path.join(dir, 'Other.p8');
  fs.writeFileSync(otherKeyPath, await jose.exportPKCS8((await jose.generateKeyPair('ES256', { extractable: true })).privateKey));
});

after(() => new Promise((resolve) => server.close(resolve)));

describe('Sign in with Apple: configuration', () => {
  it('stays off without the full configuration', () => {
    assert.equal(setup({ env: {}, logger: silent }).enabled, false);
    assert.equal(setup({ env: { APPLE_TEAM_ID: TEAM_ID, APPLE_BUNDLE_ID: BUNDLE_ID }, logger: silent }).enabled, false);
    assert.equal(apple({ APPLE_SIWA_PRIVATE_KEY_PATH: '/nonexistent/key.p8' }).enabled, false);
    assert.equal(apple().enabled, true);
  });
});

describe('Sign in with Apple: identity tokens', () => {
  it('accepts a valid token and reports the account', async () => {
    const nonce = 'a'.repeat(43);
    const account = await apple().verifyIdentityToken(await token({ nonce }), nonce);
    assert.deepEqual(account, {
      sub: '001234.abcdef0123456789.1234',
      email: 'person@example.test',
      emailVerified: true,
      isPrivateEmail: false,
      clientId: BUNDLE_ID,
    });
  });

  it('accepts the Services ID as audience when it is configured', async () => {
    const nonce = 'b'.repeat(43);
    const signed = await token({ nonce, claims: { aud: SERVICES_ID } });
    await assert.rejects(apple().verifyIdentityToken(signed, nonce));
    const account = await apple({ APPLE_SERVICES_ID: SERVICES_ID }).verifyIdentityToken(signed, nonce);
    assert.equal(account.clientId, SERVICES_ID);
  });

  it('takes a nonce once', async () => {
    const instance = apple();
    const nonce = 'c'.repeat(43);
    const signed = await token({ nonce });
    await instance.verifyIdentityToken(signed, nonce);
    await assert.rejects(instance.verifyIdentityToken(signed, nonce), /used before/);
  });

  it('takes a nonce once also across a restart, and until the token can no longer pass', async () => {
    const cwd = process.cwd();
    process.chdir(fs.mkdtempSync(path.join(os.tmpdir(), 'cuevote-apple-nonces-')));
    try {
      const db = require('../db');
      const nonce = 'r'.repeat(43);
      const signed = await token({ nonce });
      await apple({}, { db }).verifyIdentityToken(signed, nonce);
      // A new instance on the same database, as after a restart.
      await assert.rejects(apple({}, { db }).verifyIdentityToken(signed, nonce), /used before/);

      // Kept past the token's expiry while the clock tolerance still lets it pass.
      const exp = Math.floor(Date.now() / 1000) + 600;
      assert.equal(db.takeAppleNonce('h1', exp + 30, exp - 10), true);
      assert.equal(db.takeAppleNonce('h1', exp + 30, exp + 20), false);
      // Gone once no token with it can pass any more.
      assert.equal(db.takeAppleNonce('h1', exp + 90, exp + 31), true);
    } finally {
      process.chdir(cwd);
    }
  });

  it('refuses a wrong nonce, a foreign key, issuer, audience or an expired token', async () => {
    const instance = apple();
    const nonce = 'd'.repeat(43);
    const now = Math.floor(Date.now() / 1000);
    await assert.rejects(instance.verifyIdentityToken(await token({ nonce }), 'e'.repeat(43)), /Nonce/);
    await assert.rejects(instance.verifyIdentityToken(await token({ nonce }), 'short'));
    await assert.rejects(instance.verifyIdentityToken(await token({ nonce, key: otherKey }), nonce));
    await assert.rejects(instance.verifyIdentityToken(await token({ nonce, claims: { iss: 'https://evil.example' } }), nonce));
    await assert.rejects(instance.verifyIdentityToken(await token({ nonce, claims: { aud: 'com.example.other' } }), nonce));
    await assert.rejects(instance.verifyIdentityToken(await token({ nonce, claims: { iat: now - 7200, exp: now - 3600 } }), nonce));
    await assert.rejects(instance.verifyIdentityToken(await token({ nonce, claims: { nonce: undefined } }), nonce));
  });

  it('marks relay addresses as private, also without the claim', async () => {
    const nonce = 'f'.repeat(43);
    const account = await apple().verifyIdentityToken(await token({ nonce, claims: { email: 'x1y2z3@privaterelay.appleid.com', is_private_email: undefined } }), nonce);
    assert.equal(account.isPrivateEmail, true);
  });
});

describe('Sign in with Apple: refresh tokens', () => {
  it('exchanges the code with a client secret signed by the key, and stores the token encrypted', async () => {
    const instance = apple();
    calls.length = 0;
    const stored = await instance.exchangeCode('code-1', BUNDLE_ID, '001234.abcdef0123456789.1234');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://apple.test/auth/token');
    assert.equal(calls[0].body.get('grant_type'), 'authorization_code');
    assert.equal(calls[0].body.get('client_id'), BUNDLE_ID);
    const secret = await jose.jwtVerify(calls[0].body.get('client_secret'), siwaPublicKey, { issuer: TEAM_ID, audience: 'https://appleid.apple.com', subject: BUNDLE_ID });
    assert.equal(secret.protectedHeader.kid, KEY_ID);
    assert.ok(secret.payload.exp - secret.payload.iat <= 300);
    assert.ok(!stored.includes('refresh-code-1'), 'the stored form is not the token');
    assert.deepEqual(instance.decrypt(stored), { token: 'refresh-code-1', clientId: BUNDLE_ID });
  });

  it('refuses a code of another Apple account', async () => {
    await assert.rejects(apple().exchangeCode('foreign', BUNDLE_ID, 'me'), /another Apple account/);
  });

  it('cannot read tokens encrypted with another key', async () => {
    const stored = apple().encrypt({ token: 't', clientId: BUNDLE_ID });
    assert.throws(() => apple({ APPLE_SIWA_PRIVATE_KEY_PATH: otherKeyPath }).decrypt(stored));
  });

  it('keeps the token of a redeemed code, or revokes it when the account is already gone', async () => {
    const kept = [];
    let identityExists = true;
    const db = { setIdentityRefreshToken: (provider, sub, encrypted) => (identityExists ? kept.push({ provider, sub, encrypted }) && 1 : 0) };
    const instance = apple({}, { db });
    calls.length = 0;
    assert.equal(await instance.redeemCode('code-2', BUNDLE_ID, 'sub-2'), 'stored');
    assert.equal(kept.length, 1);
    assert.deepEqual(instance.decrypt(kept[0].encrypted), { token: 'refresh-code-2', clientId: BUNDLE_ID });
    assert.equal(calls.filter((c) => c.url.endsWith('/revoke')).length, 0);

    identityExists = false;
    calls.length = 0;
    assert.equal(await instance.redeemCode('code-3', BUNDLE_ID, 'sub-3'), 'revoked');
    const revokes = calls.filter((c) => c.url.endsWith('/revoke'));
    assert.deepEqual(revokes.map((c) => c.body.get('token')), ['refresh-code-3']);
  });

  it('revokes the tokens of a deleted account, retrying a failed one', async () => {
    const stored = [];
    const db = { listIdentityRefreshTokens: (userId, provider) => (userId === 'apple:1' && provider === 'apple' ? stored : []) };
    const instance = apple({}, { db });
    stored.push(instance.encrypt({ token: 'refresh-a', clientId: BUNDLE_ID }), instance.encrypt({ token: 'fails', clientId: BUNDLE_ID }), 'v1.broken');
    const tokens = instance.tokensForUser('apple:1');
    assert.deepEqual(tokens.map((t) => t.token), ['refresh-a', 'fails']);
    calls.length = 0;
    const revoked = await instance.revokeAll(tokens, { delays: [0, 1] });
    assert.equal(revoked, 1);
    const revokes = calls.filter((c) => c.url === 'https://apple.test/auth/revoke');
    assert.deepEqual(revokes.map((c) => c.body.get('token')), ['refresh-a', 'fails', 'fails']);
    assert.ok(revokes.every((c) => c.body.get('token_type_hint') === 'refresh_token' && c.body.get('client_id') === BUNDLE_ID));
  });
});
