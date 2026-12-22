// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// mintSessionToken() fails for an account the server no longer has. The tools
// hand its error to the AI client (guard in util.ts), so the message must not
// carry the account's id. Runs against the compiled build (npm test builds
// first).
import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";

const KNOWN = "known-account-sub";
const DELETED = "deleted-account-sub";
const SECRET = "mint-secret-for-the-minter-test";

// What cuevote-server's internal API answers (admin.js).
const server = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const known = req.headers.authorization === `Bearer ${SECRET}` && JSON.parse(body).userId === KNOWN;
  res.writeHead(known ? 200 : 404, { "content-type": "application/json" });
  res.end(JSON.stringify(known ? { ok: true, token: "minted-token", expiresAt: 0 } : { error: "user_not_found" }));
});
server.listen(0, "127.0.0.1");
await once(server, "listening");

// Before the import: config reads the environment once.
process.env.CUEVOTE_INTERNAL_URL = `http://127.0.0.1:${server.address().port}`;
process.env.CUEVOTE_MINT_SECRET = SECRET;
const { mintSessionToken } = await import("../dist/minter.js");

after(() => {
  server.closeAllConnections();
  server.close();
});

describe("mintSessionToken", () => {
  it("fails for a deleted account without naming it", async () => {
    await assert.rejects(mintSessionToken(DELETED), (err) => {
      assert.equal(err.message.includes(DELETED), false, "the account's id");
      assert.equal(err.message, "mint-session failed (404)");
      return true;
    });
  });

  it("returns the session's token for an account that exists", async () => {
    assert.equal(await mintSessionToken(KNOWN), "minted-token");
  });
});
