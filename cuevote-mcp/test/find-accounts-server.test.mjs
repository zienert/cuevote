// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// find_accounts_by_email against the real server: cuevote-server's index.js
// runs in a child process with a throwaway database and admin token
// (cuevote-server/test/helpers/server.js), and the tool talks to its admin API
// on localhost through this package's admin client. The accounts are made
// with the server's own sign-in code before it starts, so the Apple account
// holds a placeholder and only its sign-in hash knows the address. Runs
// against the compiled build (npm test builds first).
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const serverDir = resolve(here, "..", "..", "cuevote-server");
// The server runs on its own dependencies; a checkout that installed only
// this package cannot start it.
const serverInstalled = existsSync(join(serverDir, "node_modules", "better-sqlite3"));
const require = createRequire(import.meta.url);

function freePort() {
  return new Promise((done, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });
}

// Before the imports: config is read once, at load.
const adminPort = await freePort();
const adminToken = randomBytes(24).toString("hex");
const auditDir = mkdtempSync(join(tmpdir(), "cuevote-mcp-find-"));
const auditLog = join(auditDir, "audit.log");
process.env.CUEVOTE_ADMIN_URL = `http://127.0.0.1:${adminPort}`;
process.env.CUEVOTE_ADMIN_TOKEN = adminToken;
process.env.CUEVOTE_AUDIT_LOG = auditLog;

const { McpServer } = await import("@modelcontextprotocol/sdk/server/mcp.js");
const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
const { registerAccountTools } = await import("../dist/tools/accounts.js");

const skip = serverInstalled ? false : "cuevote-server has no node_modules (run npm ci there)";
const ADDRESS = "same.person@example.test";

describe("find_accounts_by_email against the real server", { skip }, () => {
  let dir;
  let server;
  let client;

  before(async () => {
    const { makeWorkDir, startServer } = require("../../cuevote-server/test/helpers/server.js");
    dir = makeWorkDir();
    // The server's own database code, on the throwaway database, before the
    // server starts: a Google account with the address, then an Apple sign-in
    // with the same address, which gets a placeholder.
    const cwd = process.cwd();
    process.chdir(dir);
    let db;
    try {
      db = require("../../cuevote-server/db.js");
    } finally {
      process.chdir(cwd);
    }
    const session = () => randomBytes(32).toString("hex");
    const expires = Math.floor(Date.now() / 1000) + 3600;
    db.signInWithIdentity({ provider: "google", subject: "google-77", email: ADDRESS, emailVerified: true, name: "G", picture: "", newUserId: "google-77" }, session(), expires);
    const apple = db.signInWithIdentity({ provider: "apple", subject: "000077.apple", email: ADDRESS, emailVerified: true, name: null, picture: "", newUserId: "apple:000077.apple" }, session(), expires);
    assert.ok(db.isPlaceholderEmail(apple.user.email));

    server = await startServer({ cwd: dir, env: { ADMIN_TOKEN: adminToken, ADMIN_PORT: String(adminPort) } });
    const mcp = new McpServer({ name: "test", version: "0" });
    registerAccountTools(mcp);
    const [a, b] = InMemoryTransport.createLinkedPair();
    await mcp.connect(a);
    client = new Client({ name: "test-client", version: "0" });
    await client.connect(b);
  });

  after(async () => {
    await client?.close();
    await server?.stop();
    if (dir) rmSync(dir, { recursive: true, force: true });
    rmSync(auditDir, { recursive: true, force: true });
  });

  const text = (result) => result.content.map((c) => c.text).join("\n");
  const audited = () => (existsSync(auditLog) ? readFileSync(auditLog, "utf8") : "");

  it("prints both accounts of the address, with providers and what matched, and never the address", async () => {
    const result = await client.callTool({ name: "find_accounts_by_email", arguments: { email: "  Same.Person@EXAMPLE.test " } });
    assert.ok(!result.isError, text(result));
    const out = text(result);
    assert.match(out, /^2 account\(s\) with this address/);
    assert.match(out, /apple:000077\.apple\s+apple\s+sign-in/);
    assert.match(out, /google-77\s+google\s+account \+ sign-in/);
    assert.ok(!/same\.person/i.test(out), "no address in the output");
    assert.ok(!/same\.person/i.test(server.output()), "no address in the server log");
    assert.ok(!/same\.person/i.test(audited()), "no address in the audit log");
  });

  it("says when no account has the address", async () => {
    const result = await client.callTool({ name: "find_accounts_by_email", arguments: { email: "nobody@example.test" } });
    assert.ok(!result.isError);
    assert.equal(text(result), "No account has this address.");
  });

  it("refuses something that is no address before asking the server", async () => {
    const searches = () => server.logLines().filter((line) => String(line.msg).includes("Address search:")).length;
    const before = searches();
    let refused;
    try {
      const result = await client.callTool({ name: "find_accounts_by_email", arguments: { email: "no-at-sign" } });
      refused = result.isError === true && /email address|invalid/i.test(text(result));
    } catch (err) {
      refused = /email address|invalid/i.test(String(err?.message));
    }
    assert.ok(refused);
    assert.equal(searches(), before, "the server was not asked");
  });
});
