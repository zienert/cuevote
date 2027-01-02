// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// The keys of a connected AI assistant end with the account that approved it,
// also when the same person signs in again. The whole chain as it runs live:
// cuevote-server's index.js and this package's dist/http.js, each in a process
// of its own, and an assistant that registers, is approved over the person's
// own connection and renews its keys. Only Google is made up
// (cuevote-server/test/helpers/google-probe.js). Runs against the compiled
// build (npm test builds first).
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const here = dirname(fileURLToPath(import.meta.url));
const serverDir = resolve(here, "..", "..", "cuevote-server");
// The server runs on its own dependencies; a checkout that installed only
// this package cannot start it.
const serverInstalled = existsSync(join(serverDir, "node_modules", "better-sqlite3"));
const skip = serverInstalled ? false : "cuevote-server has no node_modules (run npm ci there)";
const require = createRequire(import.meta.url);

const PERSON = { sub: "assistant-owner-sub", email: "owner@example.test", email_verified: true, name: "Assistant Owner", picture: "" };
const seconds = () => Math.floor(Date.now() / 1000);
const secret = () => randomBytes(24).toString("hex");

describe("an AI assistant's keys", { skip }, () => {
  let t; // the server's test helpers
  let dir;
  let server;
  let mcp;
  let mcpUrl;
  let auditLog;
  const sockets = [];
  const clients = [];

  before(async () => {
    t = require("../../cuevote-server/test/helpers/server.js");
    dir = t.makeWorkDir();
    auditLog = join(dir, "audit.log");
    const [adminPort, mcpPort] = [await t.freePort(), await t.freePort()];
    mcpUrl = `http://127.0.0.1:${mcpPort}`;
    const [mint, finalize] = [secret(), secret()];
    server = await t.startServer({
      cwd: dir,
      preload: [join(serverDir, "test", "helpers", "google-probe.js")],
      env: {
        GOOGLE_CLIENT_ID: "test-client-id",
        ADMIN_PORT: String(adminPort),
        MCP_SESSION_SECRET: mint,
        MCP_INTERNAL_URL: mcpUrl,
        CUEVOTE_OAUTH_FINALIZE_SECRET: finalize,
      },
    });
    mcp = spawn(process.execPath, [resolve(here, "..", "dist", "http.js")], {
      cwd: dir,
      env: {
        PATH: process.env.PATH,
        CUEVOTE_PUBLIC_DJ: "on",
        CUEVOTE_HTTP_HOST: "127.0.0.1",
        CUEVOTE_HTTP_PORT: String(mcpPort),
        CUEVOTE_PUBLIC_URL: mcpUrl,
        CUEVOTE_INTERNAL_URL: `http://127.0.0.1:${adminPort}`,
        CUEVOTE_MINT_SECRET: mint,
        CUEVOTE_OAUTH_FINALIZE_SECRET: finalize,
        CUEVOTE_OAUTH_CONSENT_URL: "https://cuevote.test/connect-ai",
        CUEVOTE_WS_URL: `ws://127.0.0.1:${server.port}`,
        CUEVOTE_WS_ORIGIN: t.ORIGIN,
        CUEVOTE_AUDIT_LOG: auditLog,
      },
      stdio: "ignore",
    });
    await t.waitFor(async () => (await fetch(`${mcpUrl}/health`).catch(() => ({}))).ok, { what: "the DJ server" });
  });

  after(async () => {
    for (const client of clients) await client.close().catch(() => {});
    for (const ws of sockets) ws.terminate();
    if (mcp && mcp.exitCode === null) {
      const gone = new Promise((done) => mcp.once("exit", done));
      mcp.kill();
      await gone;
    }
    await server?.stop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  // The person's own device, signed in with Google, with the rules accepted.
  async function signIn() {
    const ws = await t.connect(server.port, { caps: "rules" });
    sockets.push(ws);
    assert.equal((await t.signInWithGoogle(ws, PERSON)).type, "LOGIN_SUCCESS");
    await t.request(ws, { type: "ACCEPT_TERMS", payload: { version: 1 } }, (m) => m.type === "TERMS_ACCEPTED");
    return ws;
  }

  const deleteAccount = (ws) => t.request(ws, { type: "DELETE_ACCOUNT" }, (m) => m.type === "DELETE_ACCOUNT_SUCCESS" || m.type === "error");

  // An assistant registers, and the person approves it on the consent page.
  // Resolves with its client id and its first keys.
  async function approve(ws) {
    const redirectUri = "https://assistant.example/callback";
    const registered = await (await fetch(`${mcpUrl}/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client_name: "Assistant", redirect_uris: [redirectUri], token_endpoint_auth_method: "none" }),
    })).json();
    const verifier = randomBytes(32).toString("base64url");
    const ask = new URLSearchParams({
      response_type: "code",
      client_id: registered.client_id,
      redirect_uri: redirectUri,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
    });
    const consent = new URL((await fetch(`${mcpUrl}/authorize?${ask}`, { redirect: "manual" })).headers.get("location"));
    const approved = await t.request(
      ws,
      { type: "MCP_AUTHORIZE", payload: { handle: consent.searchParams.get("auth"), shownClient: "Assistant", shownHost: "assistant.example" } },
      (m) => m.type === "MCP_AUTHORIZE_RESULT" || m.type === "error",
    );
    assert.equal(approved.type, "MCP_AUTHORIZE_RESULT", approved.message);
    const code = new URL(approved.payload.redirectTo).searchParams.get("code");
    const keys = await token({ grant_type: "authorization_code", client_id: registered.client_id, code, code_verifier: verifier, redirect_uri: redirectUri });
    assert.equal(keys.status, 200);
    return { clientId: registered.client_id, ...keys };
  }

  async function token(form) {
    const res = await fetch(`${mcpUrl}/token`, { method: "POST", body: new URLSearchParams(form) });
    const body = await res.json();
    return { status: res.status, error: body.error, access: body.access_token, refresh: body.refresh_token };
  }
  const renew = ({ clientId, refresh }) => token({ grant_type: "refresh_token", client_id: clientId, refresh_token: refresh });

  // The assistant opens a session with its access key and looks at the lobby.
  async function connect(access) {
    const client = new Client({ name: "assistant", version: "0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${mcpUrl}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${access}` } },
    }));
    clients.push(client);
    return client;
  }
  const look = async (client) => {
    const { content, isError } = await client.callTool({ name: "cv_list_rooms", arguments: {} });
    return { text: content[0].text, isError: !!isError };
  };
  const statusOf = async (access) => (await fetch(`${mcpUrl}/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${access}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: "{}",
  })).status;

  it("work while the account is there, also after a renewal", { timeout: 60_000 }, async () => {
    const first = await approve(await signIn());
    const assistant = await connect(first.access);
    assert.equal((await look(assistant)).isError, false);
    const renewed = await renew(first);
    assert.equal(renewed.status, 200);
    assert.equal((await look(await connect(renewed.access))).isError, false);
  });

  it("end with the account, although the assistant renewed them and the person came back", { timeout: 60_000 }, async () => {
    const first = await approve(await signIn());
    const approvedBy = seconds();
    assert.equal((await deleteAccount(await signIn())).type, "DELETE_ACCOUNT_SUCCESS");
    // The assistant renews while there is no account, and does nothing else.
    const renewed = await renew(first);
    assert.equal(renewed.status, 200);

    // The same person signs in again, in a later second.
    await t.waitFor(() => seconds() > approvedBy, { what: "the next second" });
    const back = await signIn();
    const refused = await look(await connect(renewed.access));
    assert.deepEqual(refused, { text: "Error: mint-session failed (404)", isError: true });

    assert.equal((await renew({ ...first, refresh: renewed.refresh })).error, "invalid_grant", "the renewal key is dead");
    assert.equal(await statusOf(renewed.access), 401, "so is the access key");
    assert.equal(await statusOf(first.access), 401, "and the one from before the renewal");
    const ended = readFileSync(auditLog, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)).filter((e) => e.action === "oauth_grant_ended");
    assert.deepEqual(ended.map((e) => [e.clientId, e.reason, e.keys]), [[first.clientId, "no_account", 3]]);

    // A new approval is for the new account.
    const again = await approve(back);
    assert.equal((await look(await connect(again.access))).isError, false);
  });

  it("open a session for their own approval only", { timeout: 60_000 }, async () => {
    const ws = await signIn();
    const [one, other] = [await approve(ws), await approve(ws)];
    const init = await fetch(`${mcpUrl}/mcp`, {
      method: "POST",
      headers: { Authorization: `Bearer ${one.access}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "assistant", version: "0" } } }),
    });
    const list = (access) => fetch(`${mcpUrl}/mcp`, {
      method: "POST",
      headers: { Authorization: `Bearer ${access}`, "Mcp-Session-Id": init.headers.get("mcp-session-id"), "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });
    assert.equal((await list(one.access)).status, 200);
    assert.equal((await list(other.access)).status, 404, "the assistant starts a session of its own");
  });
});
