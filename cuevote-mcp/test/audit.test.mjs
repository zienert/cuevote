// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// The audit log names accounts only by a keyed reference, also in entries the
// code before it wrote, and keeps nothing older than a year. Runs against the
// compiled build (npm test builds first).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHmac } from "node:crypto";
import { execFileSync } from "node:child_process";

const DAY = 24 * 60 * 60 * 1000;
const dir = mkdtempSync(join(tmpdir(), "cuevote-audit-test-"));
const log = join(dir, "audit.log");
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const entry = (ts, detail) => JSON.stringify({ ts, action: "cv_vote", ...detail }) + "\n";
const now = new Date();
const lastMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15)).toISOString();

// What the code before pseudonymization left: raw ids, an email, old files.
writeFileSync(log, entry(lastMonth, { userId: "google-sub-123", roomId: "r1" }));
writeFileSync(`${log}.1`, entry(ago(200 * DAY), { userId: "google-sub-123", nested: { owner_id: "owner-9" }, email: "someone@example.test" }));
writeFileSync(`${log}.2`, entry(ago(400 * DAY), { userId: "google-sub-456" }));
writeFileSync(`${log}.20`, entry(ago(370 * DAY), { roomId: "r2" }));

// Before the import: config is read once, at load, and the log is checked then.
process.env.CUEVOTE_AUDIT_LOG = log;
delete process.env.CUEVOTE_AUDIT_KEY;
const auditModule = new URL("../dist/audit.js", import.meta.url);
const { audit, accountRef } = await import(auditModule.href);

const files = () => readdirSync(dir).filter((f) => f.startsWith("audit.log") && !f.endsWith(".key"));
const everything = () => files().map((f) => readFileSync(join(dir, f), "utf8")).join("");
const firstTs = (f) => Date.parse(JSON.parse(readFileSync(join(dir, f), "utf8").split("\n")[0]).ts);

describe("audit log", () => {
  it("rewrites the old entries with references, and drops what is a year old", () => {
    const text = everything();
    for (const raw of ["google-sub-123", "google-sub-456", "owner-9", "someone@example.test"]) {
      assert.ok(!text.includes(raw), raw);
    }
    assert.ok(text.includes(`"userId":"${accountRef("google-sub-123")}"`));
    assert.ok(text.includes(`"owner_id":"${accountRef("owner-9")}"`));
    assert.ok(text.includes('"email":"[removed]"'));
    for (const f of files()) assert.ok(Date.now() - firstTs(f) < 365 * DAY, `${f} is younger than a year`);
    assert.equal(files().length, 2, "last month's and the 200-day-old file");
    assert.ok(!existsSync(log), "last month's file moved aside");
  });

  it("keeps its key next to the log, readable by the owner only, and never in it", () => {
    const keyFile = `${log}.key`;
    assert.equal(statSync(keyFile).mode & 0o777, 0o600);
    const key = readFileSync(keyFile, "utf8").trim();
    assert.ok(key.length >= 32);
    const expected = `acct:${createHmac("sha256", key).update("account:google-sub-123").digest("hex").slice(0, 16)}`;
    assert.equal(accountRef("google-sub-123"), expected);
    assert.ok(!everything().includes(key));
  });

  it("writes every account id as its reference, at any depth", () => {
    audit("ban_user", { userId: "google-sub-123", detail: { target_user: "guest:x" }, email: "a@b.example.test", reportId: 4 });
    const [line] = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(line.action, "ban_user");
    assert.equal(line.userId, accountRef("google-sub-123"));
    assert.equal(line.detail.target_user, accountRef("guest:x"));
    assert.equal(line.email, "[removed]");
    assert.equal(line.reportId, 4);
    audit("cv_vote", { userId: undefined, roomId: "r1" });
    assert.ok(!readFileSync(log, "utf8").includes("google-sub-123"));
  });

  it("starts a new file when the month changes", () => {
    writeFileSync(log, entry(lastMonth, { userId: accountRef("google-sub-123") }));
    audit("cv_skip", { roomId: "r1" });
    const current = readFileSync(log, "utf8").trim().split("\n");
    assert.equal(current.length, 1);
    assert.equal(JSON.parse(current[0]).action, "cv_skip");
    assert.ok(readFileSync(`${log}.1`, "utf8").startsWith(`{"ts":"${lastMonth}"`));
  });

  it("takes the key from CUEVOTE_AUDIT_KEY when set, and then keeps no file", () => {
    const other = mkdtempSync(join(tmpdir(), "cuevote-audit-env-"));
    const key = "test-only-audit-key-0123456789abcdef";
    const out = execFileSync(
      process.execPath,
      ["--input-type=module", "-e", "const m = await import(process.argv[1]); process.stdout.write(m.accountRef('abc'));", auditModule.href],
      { env: { ...process.env, CUEVOTE_AUDIT_LOG: join(other, "a.log"), CUEVOTE_AUDIT_KEY: key }, encoding: "utf8" },
    );
    assert.equal(out, `acct:${createHmac("sha256", key).update("account:abc").digest("hex").slice(0, 16)}`);
    assert.deepEqual(readdirSync(other), []);
  });
});
