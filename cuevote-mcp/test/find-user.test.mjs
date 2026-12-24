// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// The operator's lookup of an account, against a database the server made: an
// account without a confirmed address holds a placeholder, which nobody may
// take for an address. Runs against the compiled build (npm test builds first).
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const serverDir = new URL("../../cuevote-server/", import.meta.url);
const serverInstalled = existsSync(new URL("node_modules/better-sqlite3", serverDir));
const skip = serverInstalled ? false : "cuevote-server has no node_modules (run npm ci there)";

describe("find_user", { skip }, () => {
  let dir;
  let client;

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), "cuevote-mcp-test-"));
    const cwd = process.cwd();
    process.chdir(dir); // the server's db.js opens ./cuevote.db
    const db = createRequire(import.meta.url)("../../cuevote-server/db.js");
    process.chdir(cwd);
    process.env.CUEVOTE_DB_PATH = join(dir, "cuevote.db");
    db.upsertUser({ id: "with", email: "with@example.test", name: "With", picture: "" });
    const without = { provider: "google", subject: "without", email: null, name: "Without", picture: "", newUserId: "without" };
    db.signInWithIdentity(without, "a session", Math.floor(Date.now() / 1000) + 3600);

    const { McpServer } = await import("@modelcontextprotocol/sdk/server/mcp.js");
    const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
    const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
    const { registerReadonlyTools } = await import("../dist/tools/readonly.js");
    const server = new McpServer({ name: "test", version: "0" });
    registerReadonlyTools(server);
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    client = new Client({ name: "test-client", version: "0" });
    await client.connect(b);
  });

  after(async () => {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("shows the address of an account, and none where there is only the placeholder", async () => {
    const emailOf = async (query) => {
      const { content } = await client.callTool({ name: "find_user", arguments: { query } });
      return content[0].text.match(/^Email:\s+(.*)$/m)[1];
    };
    assert.equal(await emailOf("with"), "with@example.test");
    assert.equal(await emailOf("without"), "none");
  });
});
