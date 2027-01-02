// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// gdpr_delete_user against the real server: cuevote-server's index.js runs in a
// child process with a throwaway database and admin token
// (cuevote-server/test/helpers/server.js), and this package's admin client
// talks to its admin API on localhost. An account id with a colon (Apple
// accounts are 'apple:<sub>', guests 'guest:…') travels encoded in the path.
// Runs against the compiled build (npm test builds first).
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";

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
const auditDir = mkdtempSync(join(tmpdir(), "cuevote-mcp-gdpr-"));
const auditLog = join(auditDir, "audit.log");
process.env.CUEVOTE_ADMIN_URL = `http://127.0.0.1:${adminPort}`;
process.env.CUEVOTE_ADMIN_TOKEN = adminToken;
process.env.CUEVOTE_AUDIT_LOG = auditLog;

const { adminClient } = await import("../dist/adminClient.js");
const { McpServer } = await import("@modelcontextprotocol/sdk/server/mcp.js");
const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
const { registerAdminTools } = await import("../dist/tools/admin.js");

const skip = serverInstalled ? false : "cuevote-server has no node_modules (run npm ci there)";

describe("gdpr_delete_user against the real server", { skip }, () => {
  let dir;
  let server;
  let raw;
  let client;

  before(async () => {
    const { makeWorkDir, startServer } = require("../../cuevote-server/test/helpers/server.js");
    dir = makeWorkDir();
    server = await startServer({ cwd: dir, env: { ADMIN_TOKEN: adminToken, ADMIN_PORT: String(adminPort) } });
    raw = new Database(join(dir, "cuevote.db"));
    raw.pragma("busy_timeout = 5000");

    const mcp = new McpServer({ name: "test", version: "0" });
    registerAdminTools(mcp);
    const [a, b] = InMemoryTransport.createLinkedPair();
    await mcp.connect(a);
    client = new Client({ name: "test-client", version: "0" });
    await client.connect(b);
  });

  after(async () => {
    await client?.close();
    raw?.close();
    await server?.stop();
    if (dir) rmSync(dir, { recursive: true, force: true });
    rmSync(auditDir, { recursive: true, force: true });
  });

  const account = (id) => {
    raw.prepare("INSERT INTO users (id, email, name, picture) VALUES (?, ?, ?, '')").run(id, `${randomBytes(4).toString("hex")}@example.test`, "Test Person");
    raw.prepare("INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, unixepoch() + 3600)").run(randomBytes(32).toString("hex"), id);
  };
  // What the operator's command on the server prints for an address.
  const tag = (id) => {
    const secret = raw.prepare("SELECT value FROM server_config WHERE key = 'report_key_secret'").pluck().get();
    return require("../../cuevote-server/pseudonyms.js").pseudonym(secret, "P", id);
  };
  const rows = (id) => raw.prepare("SELECT COUNT(*) AS n FROM users WHERE id = ?").get(id).n;
  const audited = () => (existsSync(auditLog) ? readFileSync(auditLog, "utf8") : "");

  it("erases an account whose id has a colon, and says what went", async () => {
    const id = "apple:001234.0a1b2c3d4e5f60718293a4b5c6d7e8f9.0123";
    account(id);
    assert.equal(rows(id), 1);
    const r = await adminClient.gdprDelete(id);
    assert.equal(r.status, 200);
    assert.equal(r.json.dbDeleted, true);
    assert.equal(r.json.deleted.user, true);
    assert.equal(r.json.deleted.sessions, 1);
    assert.equal(typeof r.json.destroyedRooms, "number");
    assert.equal(typeof r.json.scrubbedRooms, "number");
    assert.equal(rows(id), 0);
  });

  it("answers 404 for an id with nothing stored", async () => {
    const r = await adminClient.gdprDelete("apple:never-signed-in");
    assert.equal(r.status, 404);
    assert.deepEqual(r.json, { error: "user_not_found" });
  });

  it("lets the operator tool fail on a missing account and log no deletion", async () => {
    const result = await client.callTool({ name: "gdpr_delete_user", arguments: { person: "P-00000000", confirm: true } });
    const text = result.content.map((c) => c.text).join("\n");
    assert.equal(result.isError, true);
    assert.match(text, /404: unknown_person/);
    assert.ok(!audited().includes("gdpr_delete_user"));

    const id = "apple:000777.ffeeddccbbaa99887766554433221100.0777";
    account(id);
    assert.equal((await client.callTool({ name: "gdpr_delete_user", arguments: { person: id, confirm: true } })).isError, true, "no id");
    assert.equal(rows(id), 1);
    const done = await client.callTool({ name: "gdpr_delete_user", arguments: { person: tag(id), confirm: true } });
    assert.ok(!done.isError, done.content[0].text);
    assert.equal(rows(id), 0);
    assert.match(done.content[0].text, /GDPR-deleted P-[0-9a-f]{8}\. .* No reports about them are stored\./);
    assert.ok(!done.content[0].text.includes(id));
    // The log can still tell whose deletion it was, with its key.
    const entry = JSON.parse(audited().trim().split("\n").at(-1));
    assert.equal(entry.action, "gdpr_delete_user");
    assert.match(entry.userId, /^acct:[0-9a-f]{16}$/);
  });

  it("erases an account signed in with Apple and queues its Apple token for revocation", async () => {
    const subject = "000888.aabbccddeeff00112233445566778899.0888";
    const id = `apple:${subject}`;
    account(id);
    // The token as the server stores it: encrypted (here only a stand-in).
    const stored = `v1.${randomBytes(12).toString("base64url")}.${randomBytes(16).toString("base64url")}.${randomBytes(24).toString("base64url")}`;
    raw.prepare("INSERT INTO user_identities (provider, subject, user_id, refresh_token) VALUES ('apple', ?, ?, ?)").run(subject, id, stored);

    const done = await client.callTool({ name: "gdpr_delete_user", arguments: { person: tag(id), confirm: true } });
    assert.ok(!done.isError, done.content.map((c) => c.text).join("\n"));
    assert.equal(rows(id), 0);
    assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM user_identities WHERE subject = ?").get(subject).n, 0);
    // Waiting to be revoked at Apple: this server has Sign in with Apple off.
    assert.deepEqual(raw.prepare("SELECT token FROM apple_revocations").all().map((r) => r.token), [stored]);
    assert.ok(!server.output().includes(subject), "no Apple ID in the server log");
  });

  it("names the open reports that outlast the deletion, also when asked again, until they are decided", async () => {
    const id = "apple:000888.00112233445566778899aabbccddeeff.0888";
    account(id);
    raw.prepare(`INSERT INTO reports (kind, reason, target_key, target_user, target_name, reporter)
                 VALUES ('person', 'spam', ?, ?, 'Test Person', 'some-hash')`).run(`person:${id}`, id);
    const erase = async () => (await client.callTool({ name: "gdpr_delete_user", arguments: { person: tag(id), confirm: true } }));
    const until = new Date(Date.now() + 29 * 86400_000).toISOString().slice(0, 10);
    const first = (await erase()).content[0].text;
    assert.match(first, /^✓ GDPR-deleted P-/);
    assert.ok(first.includes(`still stored: 1, until ${until} at the latest`), first);
    const second = (await erase()).content[0].text;
    assert.match(second, /was deleted before; nothing else was stored/);
    assert.ok(second.includes(`still stored: 1, until ${until} at the latest`), second);

    const { id: report } = raw.prepare("SELECT id FROM reports WHERE target_user = ?").get(id);
    assert.equal((await adminClient.resolveReport(report, { status: "dismissed" })).json.changed, 1);
    assert.equal((await erase()).isError, true, "nothing is stored about them any more");
    assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM reports WHERE target_user = ?").get(id).n, 0);
    assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM report_dismissals WHERE target_key LIKE '%' || ? || '%'").get(id).n, 0);
  });
});
