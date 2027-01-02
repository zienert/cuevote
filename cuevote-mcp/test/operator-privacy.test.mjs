// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// What the operator's tools print goes to the provider of the AI that runs
// them. So every one of them runs here against the real server, with names,
// account ids, mail addresses and text people wrote in every place the
// database and a running channel have for them, and none may come out.
// A new tool fails here until it is listed.
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const serverInstalled = existsSync(new URL("../../cuevote-server/node_modules/better-sqlite3", import.meta.url));
const skip = serverInstalled ? false : "cuevote-server has no node_modules (run npm ci there)";

// People and what they wrote. Each is unlike anything a tool says by itself.
const SECRETS = {
  ids: ["100000000000000000011", "100000000000000000022", "guest:0a0a0a0a-1111-4222-8333-444455556666"],
  names: ["Ottilie", "Bartholomäus", "Quendelbaum"],
  mails: ["ottilie@example.test", "bartho@example.test"],
  texts: ["Kellerparty bei Ottilie", "Gastgeberin ist", "Er wohnt in der Lindenallee"],
};
const [OWNER, MEMBER, GUEST] = SECRETS.ids;
const LIVE = "kanal-live";
const ASLEEP = "kanal-schlaf";

describe("the operator's tools name nobody", { skip }, () => {
  let dir;
  let server;
  let client;
  let raw;
  const printed = new Map(); // tool -> everything it printed

  const call = async (name, args = {}) => {
    const { content, isError } = await client.callTool({ name, arguments: args });
    const text = content.map((part) => part.text).join("\n");
    printed.set(name, `${printed.get(name) ?? ""}\n${text}`);
    return { text, isError: !!isError };
  };

  before(async () => {
    const { makeWorkDir, freePort, startServer, connect, joinRoom, request } = require("../../cuevote-server/test/helpers/server.js");
    const Database = require("../../cuevote-server/node_modules/better-sqlite3");
    dir = makeWorkDir();
    const cwd = process.cwd();
    process.chdir(dir); // the server's db.js opens ./cuevote.db
    const db = require("../../cuevote-server/db.js");
    process.chdir(cwd);
    const adminPort = await freePort();
    const adminToken = randomBytes(24).toString("hex");
    // Before the import of the tools: config is read once, at load.
    Object.assign(process.env, {
      CUEVOTE_DB_PATH: join(dir, "cuevote.db"),
      CUEVOTE_ADMIN_URL: `http://127.0.0.1:${adminPort}`,
      CUEVOTE_ADMIN_TOKEN: adminToken,
      CUEVOTE_AUDIT_LOG: join(mkdtempSync(join(tmpdir(), "cuevote-mcp-privacy-")), "audit.log"),
    });

    db.upsertUser({ id: OWNER, email: SECRETS.mails[0], name: "Ottilie Quendelbaum", picture: "" });
    db.upsertUser({ id: MEMBER, email: SECRETS.mails[1], name: "Bartholomäus", picture: "" });
    db.createSession("s".repeat(64), OWNER, Math.floor(Date.now() / 1000) + 3600);
    const entry = (id, by, name) => ({
      id, videoId: id.padStart(11, "v"), title: `Lied ${id}`, artist: "Band", thumbnail: "", duration: 200, score: 1,
      voters: { [MEMBER]: "up", [GUEST]: "up" }, suggestedBy: by, suggestedByUsername: name, suggestedAt: Date.now(), fetched_at: Math.floor(Date.now() / 1000),
    });
    for (const id of [LIVE, ASLEEP]) {
      // Only private channels have a programme while they are in use.
      db.createRoom({ id, name: "Kellerparty bei Ottilie", description: "Gastgeberin ist Ottilie Quendelbaum", owner_id: OWNER, color: "x", is_public: id === LIVE ? 0 : 1, password: null });
      db.saveRoomProgramme({
        room_id: id, id: `programme-${id}`, title: "Kellerparty bei Ottilie", starts_at: Date.now() + 3600e3,
        items_json: JSON.stringify([{ videoId: "vvvvvvvvvc1", start: 0, end: null }, { videoId: "vvvvvvvvvc2", start: 30, end: 90 }]),
        lengths_json: null, ended_at: null, region: "nl",
      });
      const queue = [entry("a1", OWNER, "Ottilie Quendelbaum"), entry("a2", MEMBER, "Bartholomäus"), entry("a3", GUEST, "Quendelbaum")];
      db.saveRoomState(id, {
        queue, currentTrack: queue[0], progress: 0, isPlaying: false, suggestionMode: "manual",
        pendingSuggestions: [entry("p1", MEMBER, "Bartholomäus"), entry("p2", MEMBER, "Bartholomäus"), entry("p3", GUEST, "Quendelbaum")],
        bannedVideos: [{ videoId: "vvvvvvvvvb1", title: "Lied b1", artist: "Band", suggestedByUsername: "Bartholomäus" }],
      });
      for (const video of ["a1", "a2"]) db.addToRoomHistory(id, entry(video, OWNER, "Ottilie Quendelbaum"));
    }
    raw = new Database(join(dir, "cuevote.db"));
    raw.pragma("busy_timeout = 5000");
    const report = (over) => db.insertReport({
      kind: "track", reason: "harassment", note: "Er wohnt in der Lindenallee, bartho@example.test", target_key: `track:${LIVE}:${over.reporter}`,
      room_id: LIVE, room_name: "Kellerparty bei Ottilie", video_id: "vvvvvvvvva2", video_title: "Bartholomäus singt", video_title_at: Math.floor(Date.now() / 1000),
      target_user: MEMBER, target_name: "Bartholomäus", ...over, reporter: db.reporterKey(over.reporter),
    }).id;
    for (const [reporter, over] of [
      ["one", {}],
      ["two", { kind: "person", target_key: `person:${GUEST}`, target_user: GUEST, target_name: "Quendelbaum", reporter_is_guest: 1 }],
      ["three", { kind: "room", target_key: `room:${LIVE}`, target_user: OWNER, target_name: "Ottilie Quendelbaum", video_id: null, video_title: null, reporter_established: 1 }],
      ["four", { target_key: `track:${ASLEEP}:x`, room_id: ASLEEP }],
    ]) report({ reporter, ...over });
    db.addBan(GUEST, { reason: "The operator's own note, bartho@example.test" });
    db.personTag(OWNER); // the key of the pseudonyms is there from now on

    server = await startServer({ cwd: dir, env: { ADMIN_TOKEN: adminToken, ADMIN_PORT: String(adminPort) } });
    // One channel in use, by its owner.
    const ws = await connect(server.port, { ip: "192.0.2.7" });
    await request(ws, { type: "RESUME_SESSION", payload: { token: "s".repeat(64) } }, (m) => m.type === "LOGIN_SUCCESS");
    assert.equal((await joinRoom(ws, LIVE)).type, "state");

    const { McpServer } = await import("@modelcontextprotocol/sdk/server/mcp.js");
    const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
    const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
    const mcp = new McpServer({ name: "test", version: "0" });
    for (const [file, register] of [["readonly", "registerReadonlyTools"], ["admin", "registerAdminTools"], ["moderation", "registerModerationTools"]]) {
      (await import(`../dist/tools/${file}.js`))[register](mcp);
    }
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
    if (process.env.CUEVOTE_AUDIT_LOG) rmSync(join(process.env.CUEVOTE_AUDIT_LOG, ".."), { recursive: true, force: true });
  });

  it("whatever they are asked", async () => {
    const live = { roomId: LIVE };
    const works = async (name, args) => {
      const { text, isError } = await call(name, args);
      assert.equal(isError, false, `${name}: ${text}`);
      return text;
    };
    const tagOf = (id) => {
      const { pseudonym } = require("../../cuevote-server/pseudonyms.js");
      return pseudonym(raw.prepare("SELECT value FROM server_config WHERE key = 'report_key_secret'").pluck().get(), "P", id);
    };

    for (const filter of ["active", "public", "private", "all"]) await works("list_rooms", { filter });
    for (const roomId of [LIVE, ASLEEP]) {
      await works("get_room", { roomId });
      const shown = await works("get_live_room", { roomId });
      if (roomId === LIVE) assert.match(shown, /Pending approval \(2\):/, "without the banned guest's");
      assert.match(shown, /Programme \(upcoming, start 20\d\d-\d\d-\d\d \d\d:\d\d UTC, 2 video\(s\)\):/);
      assert.match(shown, /vvvvvvvvvc1 +start +end *\n.*vvvvvvvvvc2 +0:30 +1:30/);
      assert.match(await works("get_room_history", { roomId }), /Lied a1/);
    }
    for (const name of ["platform_stats", "db_health", "list_active_rooms", "list_ban_markers"]) await works(name);
    assert.match(await works("list_bans"), /"The operator's own note, \[email removed\]"/);

    const list = await works("list_reports", { status: "all" });
    assert.match(list, new RegExp(tagOf(MEMBER)), "a pseudonym in place of the name");
    const ids = raw.prepare("SELECT id FROM reports ORDER BY id").pluck().all();
    for (const reportId of ids) await works("get_report", { reportId });

    await works("skip_track", live);
    await works("pause_room", { ...live, playing: true });
    await works("approve_suggestion", { ...live, trackId: "p1" });
    await works("reject_suggestion", { ...live, trackId: "p2" });
    await works("ban_video", { ...live, trackId: "p3" });
    await works("unban_video", { ...live, videoId: "vvvvvvvvvb1" });
    await works("remove_from_queue", { ...live, trackId: "a3" });
    await works("broadcast_notice", { ...live, message: "Hello" });
    for (const roomId of [LIVE, ASLEEP]) {
      assert.match(await works("stop_programme", { roomId, confirm: true }), /is stopped/);
      assert.match(await works("get_live_room", { roomId }), /Programme \(ended, /);
    }

    await works("unlist_channel", { ...live, reason: "spam" });
    await works("close_channel", { roomId: ASLEEP, reason: "illegal", confirm: true });
    assert.match(await works("list_rooms", { filter: "all" }), /kanal-schlaf +public +closed/);
    assert.match(await works("get_room", { roomId: ASLEEP }), /Closed: .* reason illegal/);
    await works("relist_channel", live);
    await works("reopen_channel", { roomId: ASLEEP });

    assert.match(await works("block_video", { video: "https://youtu.be/vvvvvvvvva1", reason: "illegal", confirm: true }), new RegExp(`vvvvvvvvva1 is blocked in every channel, reason: illegal\\. It left 1 channel\\(s\\).* video vvvvvvvvva1 ${tagOf(OWNER)} prints`));
    assert.match(await works("list_blocked_videos"), /vvvvvvvvva1 +20\d\d-.* +illegal/);
    await works("unblock_video", { video: "vvvvvvvvva1" });

    await works("resolve_report", { reportId: ids[3], decision: "resolved", resolution: "removed", scope: "report" });
    await works("ban_user", { reportId: ids[0], confirm: true });
    await works("unban_user", { person: tagOf(MEMBER) });
    await works("ban_user", { person: tagOf(MEMBER), confirm: true });
    await works("list_bans");
    await works("dismiss_unverified_reports", { confirm: true });
    await works("gdpr_delete_user", { person: tagOf(MEMBER), confirm: true });
    const [marker] = raw.prepare("SELECT identity_hash FROM ban_markers").pluck().all();
    await works("list_ban_markers");
    await works("lift_ban_marker", { marker, confirm: true });
    await works("run_maintenance", { task: "cleanup" });
    await works("delete_room", { roomId: ASLEEP, confirm: true });

    // What a refusal says counts too.
    for (const [name, args] of [
      ["get_room", { roomId: "nowhere" }], ["get_live_room", { roomId: "nowhere" }], ["skip_track", { roomId: "nowhere" }],
      ["stop_programme", { roomId: "nowhere", confirm: true }], ["block_video", { video: "Lied a1", reason: "illegal", confirm: true }],
      ["gdpr_delete_user", { person: tagOf(MEMBER), confirm: true }], ["ban_user", { person: "P-00000000", confirm: true }],
    ]) assert.equal((await call(name, args)).isError, true, name);

    const { tools } = await client.listTools();
    assert.deepEqual([...printed.keys()].sort(), tools.map((tool) => tool.name).sort(), "every tool ran");
    for (const [name, text] of printed) {
      for (const secret of Object.values(SECRETS).flat()) {
        assert.ok(!text.toLowerCase().includes(secret.toLowerCase()), `${name} prints "${secret}"`);
      }
    }
  });

  it("nor takes a mail address or an account id as a question", async () => {
    const { tools } = await client.listTools();
    assert.ok(!tools.some((tool) => tool.name === "find_user"));
    for (const tool of tools) {
      for (const input of Object.keys(tool.inputSchema.properties ?? {})) {
        assert.ok(!/^(user|email|query|owner)/i.test(input), `${tool.name} asks for ${input}`);
      }
    }
  });
});
