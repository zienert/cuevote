// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// The public AI DJ serves only with CUEVOTE_PUBLIC_DJ=on. Without it, only
// /health answers. Runs dist/http.js in a process of its own, as in production
// (npm test builds first).
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const entry = resolve(dirname(fileURLToPath(import.meta.url)), "..", "dist", "http.js");
const dir = mkdtempSync(join(tmpdir(), "cuevote-mcp-test-"));
const running = [];

const freePort = () =>
  new Promise((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });

async function startService(env) {
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  running.push(
    spawn(process.execPath, [entry], {
      cwd: dir,
      env: {
        PATH: process.env.PATH,
        CUEVOTE_HTTP_PORT: String(port),
        CUEVOTE_PUBLIC_URL: url,
        CUEVOTE_OAUTH_CONSENT_URL: "https://cuevote.test/connect-ai",
        CUEVOTE_OAUTH_FINALIZE_SECRET: "finalize-secret",
        CUEVOTE_AUDIT_LOG: join(dir, "audit.log"),
        // Before the package's own .env, which a developer may have.
        CUEVOTE_PUBLIC_DJ: "",
        ...env,
      },
      stdio: "ignore",
    }),
  );
  for (let tries = 0; tries < 100; tries++) {
    const res = await fetch(`${url}/health`).catch(() => null);
    if (res?.ok) return { url, health: await res.json() };
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error("the service did not start");
}

const post = (url, body, headers = {}) =>
  fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });

after(() => {
  for (const service of running) service.kill();
  rmSync(dir, { recursive: true, force: true });
});

describe("the public AI DJ", () => {
  it("is off by default: only /health answers", async () => {
    const { url, health } = await startService({});
    assert.equal(health.status, "ok");
    assert.equal(health.public, false);
    const answers = {
      metadata: await fetch(`${url}/.well-known/oauth-authorization-server`),
      register: await post(`${url}/register`, { redirect_uris: ["https://ai.example/cb"] }),
      authorize: await fetch(`${url}/authorize?client_id=x`, { redirect: "manual" }),
      token: await post(`${url}/token`, { grant_type: "refresh_token", refresh_token: "x" }),
      finalize: await post(`${url}/oauth/finalize`, { handle: "h", userId: "u" }, { Authorization: "Bearer finalize-secret" }),
      mcp: await post(`${url}/mcp`, { jsonrpc: "2.0", id: 1, method: "tools/list" }, { Authorization: "Bearer x" }),
    };
    for (const [name, res] of Object.entries(answers)) {
      assert.equal(res.status, 503, name);
      assert.equal((await res.json()).error, "service_off", name);
    }
  });

  it("stays off for any other value than on", async () => {
    const { url, health } = await startService({ CUEVOTE_PUBLIC_DJ: "false" });
    assert.equal(health.public, false);
    assert.equal((await fetch(`${url}/.well-known/oauth-authorization-server`)).status, 503);
  });

  it("serves once it is switched on", async () => {
    const { url, health } = await startService({ CUEVOTE_PUBLIC_DJ: "on" });
    assert.equal(health.public, true);
    assert.equal((await fetch(`${url}/.well-known/oauth-authorization-server`)).status, 200);
    assert.equal((await post(`${url}/mcp`, { jsonrpc: "2.0", id: 1, method: "tools/list" })).status, 401);
  });
});
