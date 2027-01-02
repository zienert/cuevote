// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Append-only audit log for every write action issued through the MCP server,
// and for the OAuth events that decide who gets to issue one.
//
// Accounts appear only as a keyed hash ("acct:" + 16 hex characters): every
// entry passes through pseudonymize() here, so a caller can hand in a userId
// as it is. The key comes from CUEVOTE_AUDIT_KEY, or is made once and kept
// next to the log (<log>.key, mode 0600). With the key, the operator can work
// out the reference of a known account to find its entries (see README); the
// log alone does not say who an account is. The key is never logged.
//
// Entries are kept for at most a year: the log starts a new file each month
// (and at CUEVOTE_AUDIT_MAX_BYTES), and a rotated file goes once its first
// entry is a year old.
import { createHmac, randomBytes } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  closeSync,
  linkSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { config } from "./config.js";

// Nothing else rotates this file — pm2-logrotate only handles PM2's own stdout
// and stderr, and this is written directly with appendFileSync. It is
// operational telemetry, not the GDPR Art. 33(5) incident record (that is kept
// separately, outside the repo), so a bounded window is the right trade.
const MAX_BYTES = Number(process.env.CUEVOTE_AUDIT_MAX_BYTES || 10 * 1024 * 1024);
// Enough files for a year of monthly rotation; the age limit below applies
// whatever this is set to.
const KEEP = Number(process.env.CUEVOTE_AUDIT_KEEP || 13);
const MAX_AGE_MS = 365 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
// An entry says what an account did: only the service itself may read the log.
const OWNER_ONLY = 0o600;

// Keys whose value names an account (or a guest), at any depth of an entry.
const ACCOUNT_KEYS = new Set([
  "userId",
  "user_id",
  "ownerId",
  "owner_id",
  "targetUser",
  "target_user",
  "suggestedBy",
  "blockerId",
  "blockedId",
]);
const REFERENCE = /^acct:[0-9a-f]{16}$/;

let key: Buffer | null = null;

// The key from the environment, else the one kept next to the log, made on
// first use. Written to a temporary file and linked into place, so a second
// process never reads a half-written key.
function auditKey(): Buffer {
  if (key) return key;
  const fromEnv = process.env.CUEVOTE_AUDIT_KEY;
  if (fromEnv) return (key = Buffer.from(fromEnv, "utf8"));
  const file = `${config.auditLog}.key`;
  try {
    const text = readFileSync(file, "utf8").trim();
    if (text.length >= 32) return (key = Buffer.from(text, "utf8"));
  } catch {
    /* not made yet */
  }
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, `${randomBytes(32).toString("hex")}\n`, { mode: OWNER_ONLY, flag: "wx" });
    try {
      linkSync(tmp, file);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
    const text = readFileSync(file, "utf8").trim();
    if (text.length >= 32) return (key = Buffer.from(text, "utf8"));
  } catch (err) {
    console.error("[audit] cannot keep a key next to the log:", (err as Error).message);
  } finally {
    try { unlinkSync(tmp); } catch { /* gone already */ }
  }
  // Still never a raw id: references just stop matching across restarts.
  console.error("[audit] account references are stable for this process only.");
  return (key = randomBytes(32));
}

/** The reference an account has in the audit log. */
export function accountRef(id: string): string {
  return `acct:${createHmac("sha256", auditKey()).update(`account:${id}`).digest("hex").slice(0, 16)}`;
}

function pseudonymize(value: unknown, depth = 0): unknown {
  if (value === null || typeof value !== "object" || depth > 8) return value;
  if (Array.isArray(value)) return value.map((v) => pseudonymize(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (ACCOUNT_KEYS.has(k) && (typeof v === "string" || typeof v === "number") && v !== "") {
      out[k] = typeof v === "string" && REFERENCE.test(v) ? v : accountRef(String(v));
    } else if (k === "email" && v) {
      out[k] = "[removed]";
    } else {
      out[k] = pseudonymize(v, depth + 1);
    }
  }
  return out;
}

// When a file's first entry was written, from its leading {"ts":"…"}.
function firstEntryTime(file: string): number | null {
  let fd: number;
  try {
    fd = openSync(file, "r");
  } catch {
    return null;
  }
  try {
    const buf = Buffer.alloc(48);
    const n = readSync(fd, buf, 0, buf.length, 0);
    const m = /^\{"ts":"([^"]+)"/.exec(buf.subarray(0, n).toString("utf8"));
    const t = m ? Date.parse(m[1]) : NaN;
    return Number.isFinite(t) ? t : null;
  } finally {
    closeSync(fd);
  }
}

const month = (t: number): string => new Date(t).toISOString().slice(0, 7);

function rotate(): void {
  const log = config.auditLog;
  try { unlinkSync(`${log}.${KEEP}`); } catch { /* may not exist */ }
  for (let i = KEEP - 1; i >= 1; i--) {
    try { renameSync(`${log}.${i}`, `${log}.${i + 1}`); } catch { /* may not exist */ }
  }
  try { renameSync(log, `${log}.1`); } catch { /* raced with another writer */ }
  dropExpired(Date.now());
}

// A new file at the size limit, and for each new month.
function rotateIfNeeded(now: number): void {
  let size: number;
  try {
    size = statSync(config.auditLog).size;
  } catch {
    return; // no log yet
  }
  if (size === 0) return;
  const started = firstEntryTime(config.auditLog);
  if (size >= MAX_BYTES || (started !== null && month(started) !== month(now))) rotate();
}

// The rotated files: <log>.1, <log>.2, …, whatever KEEP was when they were made.
function rotatedFiles(): string[] {
  const dir = dirname(config.auditLog);
  const prefix = `${basename(config.auditLog)}.`;
  try {
    return readdirSync(dir)
      .filter((name) => name.startsWith(prefix) && /^\d+$/.test(name.slice(prefix.length)))
      .map((name) => join(dir, name));
  } catch {
    return [];
  }
}

// Files made before the log was closed to others keep their old permissions,
// the rotated ones too, so they are set once at start.
function closeToOthers(): void {
  for (const file of [config.auditLog, ...rotatedFiles()]) {
    try { chmodSync(file, OWNER_ONLY); } catch { /* not there */ }
  }
}

// Drops every rotated file whose first entry is a year old.
function dropExpired(now: number): void {
  for (const file of rotatedFiles()) {
    let started = firstEntryTime(file);
    if (started === null) {
      try { started = statSync(file).mtimeMs; } catch { continue; }
    }
    if (now - started >= MAX_AGE_MS) {
      try { unlinkSync(file); } catch { /* gone already */ }
    }
  }
}

// A value under an account key, or an email, that is not a reference yet:
// a quick look before parsing a whole file.
const RAW = new RegExp(
  `"(?:${[...ACCOUNT_KEYS, "email"].join("|")})":(?!null|"acct:[0-9a-f]{16}"|"\\[removed\\]"|"")`,
);

// The file with every entry pseudonymized, or null when nothing changes.
function scrubbed(text: string): string | null {
  if (!RAW.test(text)) return null;
  let changed = false;
  const lines = text.split("\n").map((line) => {
    if (!line) return line;
    try {
      const entry = JSON.stringify(pseudonymize(JSON.parse(line)));
      if (entry !== line) changed = true;
      return entry;
    } catch {
      return line;
    }
  });
  return changed ? lines.join("\n") : null;
}

// Entries written before account ids were pseudonymized: the current file
// moves aside first (nobody appends to a rotated file), then each rotated
// file is rewritten in place.
function scrubOldEntries(): void {
  try {
    if (scrubbed(readFileSync(config.auditLog, "utf8")) !== null) rotate();
  } catch {
    /* no log yet */
  }
  for (const file of rotatedFiles()) {
    try {
      const next = scrubbed(readFileSync(file, "utf8"));
      if (next === null) continue;
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, next, { mode: OWNER_ONLY });
      renameSync(tmp, file);
    } catch (err) {
      console.error("[audit] could not pseudonymize", basename(file), (err as Error).message);
    }
  }
}

function maintain(): void {
  try {
    const now = Date.now();
    rotateIfNeeded(now);
    dropExpired(now);
  } catch (err) {
    console.error("[audit] maintenance failed:", (err as Error).message);
  }
}

// At start, and daily for a process that runs for months without a write.
closeToOthers();
try {
  scrubOldEntries();
} catch (err) {
  console.error("[audit] could not check old entries:", (err as Error).message);
}
maintain();
setInterval(maintain, DAY_MS).unref();

export function audit(action: string, detail: Record<string, unknown> = {}): void {
  try {
    const now = Date.now();
    rotateIfNeeded(now);
    const entry = pseudonymize({ ts: new Date(now).toISOString(), action, ...detail });
    appendFileSync(config.auditLog, JSON.stringify(entry) + "\n", { mode: OWNER_ONLY });
  } catch (err) {
    // Never let auditing break a tool call; surface on stderr only.
    console.error("[audit] failed to write:", err);
  }
}
