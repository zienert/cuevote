// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// mintSessionToken() sends the time of the approval along, also after
// renewals, and drops the approval's keys when the server has no account for
// it. The tools hand its error to the AI client (guard in util.ts), so the
// message must not carry the account's id. Runs against the compiled build
// (npm test builds first).
import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const KNOWN = "known-account-sub";
const DELETED = "deleted-account-sub";
const BANNED = "banned-account-sub";
const SECRET = "mint-secret-for-the-minter-test";

// What cuevote-server's internal API answers (admin.js).
const asked = [];
let off = false; // no MCP_SESSION_SECRET on the server
const server = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  asked.push(JSON.parse(body));
  const [status, answer] = off ? [404, { error: "not_found" }]
    : req.headers.authorization !== `Bearer ${SECRET}` ? [401, { error: "unauthorized" }]
      : { [KNOWN]: [200, { ok: true, token: "minted-token", expiresAt: 0 }], [BANNED]: [403, { error: "user_banned" }] }[asked.at(-1).userId]
        ?? [404, { error: "user_not_found" }];
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(answer));
});
server.listen(0, "127.0.0.1");
await once(server, "listening");

// Before the imports: config reads the environment once.
process.env.CUEVOTE_INTERNAL_URL = `http://127.0.0.1:${server.address().port}`;
process.env.CUEVOTE_MINT_SECRET = SECRET;
process.env.CUEVOTE_OAUTH_DEV_USER = "";
process.env.CUEVOTE_OAUTH_CONSENT_URL = "https://cuevote.test/connect-ai";
const auditDir = mkdtempSync(join(tmpdir(), "cuevote-mcp-test-"));
process.env.CUEVOTE_AUDIT_LOG = join(auditDir, "audit.log");
const { mintSessionToken } = await import("../dist/minter.js");
const { provider, finalizeAuthorization } = await import("../dist/oauth/provider.js");

after(() => {
  server.closeAllConnections();
  server.close();
  rmSync(auditDir, { recursive: true, force: true });
});

// `userId` approves a new client: the client, its keys, and what an access key
// says about the approval.
async function approve(userId) {
  const redirectUri = "https://ai.example/cb";
  const client = await provider.clientsStore.registerClient({ redirect_uris: [redirectUri], token_endpoint_auth_method: "none" });
  let location = "";
  await provider.authorize(client, { redirectUri, codeChallenge: "c".repeat(43), scopes: ["dj"] }, { redirect: (url) => { location = url; } });
  const handle = new URL(location).searchParams.get("auth");
  const code = new URL(finalizeAuthorization(handle, userId, { client: "", host: "ai.example" })).searchParams.get("code");
  return { client, keys: await provider.exchangeAuthorizationCode(client, code) };
}
const approvalOf = async (keys) => (await provider.verifyAccessToken(keys.access_token)).extra;

describe("mintSessionToken", () => {
  it("fails for a deleted account without naming it", async () => {
    await assert.rejects(mintSessionToken({ userId: DELETED, grantId: "g", approvedAt: 1 }), (err) => {
      assert.equal(err.message.includes(DELETED), false, "the account's id");
      assert.equal(err.message, "mint-session failed (404)");
      return true;
    });
  });

  it("returns the session's token for an account that exists, and tells the time of the approval", async () => {
    assert.equal(await mintSessionToken({ userId: KNOWN, grantId: "g", approvedAt: 1234567890 }), "minted-token");
    assert.deepEqual(asked.at(-1), { userId: KNOWN, approvedAt: 1234567890 });
  });

  it("keeps the time of the approval through renewals", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 0, 1) });
    const { client, keys } = await approve(KNOWN);
    const approval = await approvalOf(keys);
    assert.equal(approval.approvedAt, Date.UTC(2026, 0, 1) / 1000);
    let renewed = keys;
    for (let day = 0; day < 3; day++) {
      t.mock.timers.tick(20 * 86400_000);
      renewed = await provider.exchangeRefreshToken(client, renewed.refresh_token);
    }
    assert.deepEqual(await approvalOf(renewed), approval);
  });

  it("drops every key of the approval when the server has no account for it, and no other", async () => {
    const [gone, other] = [await approve(DELETED), await approve(DELETED)];
    const renewed = await provider.exchangeRefreshToken(gone.client, gone.keys.refresh_token);
    await assert.rejects(mintSessionToken(await approvalOf(renewed)), /404/);
    await assert.rejects(provider.verifyAccessToken(gone.keys.access_token), /Invalid or expired access token/);
    await assert.rejects(provider.verifyAccessToken(renewed.access_token), /Invalid or expired access token/);
    await assert.rejects(provider.exchangeRefreshToken(gone.client, renewed.refresh_token), /Invalid or expired authorization grant/);
    assert.ok(await approvalOf(other.keys), "another approval ends when it is used");
  });

  it("keeps the keys of a banned account, and those of a server that is not set up", async () => {
    const banned = await approve(BANNED);
    await assert.rejects(mintSessionToken(await approvalOf(banned.keys)), /mint-session failed \(403\)/);
    assert.ok(await approvalOf(banned.keys));

    const known = await approve(KNOWN);
    off = true;
    await assert.rejects(mintSessionToken(await approvalOf(known.keys)), /mint-session failed \(404\)/);
    off = false;
    assert.ok(await approvalOf(known.keys));
  });
});
