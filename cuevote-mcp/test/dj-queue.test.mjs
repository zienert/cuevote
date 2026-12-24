// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// cv_get_queue, cv_join_room and get_live_room show the tracks still to come.
// Runs against the compiled build (npm test builds first).
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";

// A stand-in for the server's admin API, answering with liveRoom.
let liveRoom = null;
const adminApi = createServer((_req, res) => {
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(liveRoom));
});
adminApi.listen(0, "127.0.0.1");
await once(adminApi, "listening");

// Before the imports: config reads these once.
process.env.CUEVOTE_AUDIT_LOG = join(mkdtempSync(join(tmpdir(), "cuevote-mcp-test-")), "audit.log");
process.env.CUEVOTE_ADMIN_URL = `http://127.0.0.1:${adminApi.address().port}`;
process.env.CUEVOTE_ADMIN_TOKEN = "test-token";

const { queueTable, registerDjTools } = await import("../dist/tools/dj.js");
const { registerAdminTools } = await import("../dist/tools/admin.js");

const track = (id, title) => ({ id, videoId: `${id}-video`, title, artist: "Someone", score: 0 });
const entry = { id: "programme-entry", videoId: "aaaaaaaaaaa", title: "Wannabe", programmeId: "p-1" };

// The handlers a register function hands to the MCP server, by tool name.
function tools(register, ...args) {
  const handlers = {};
  register({ registerTool: (name, _definition, handler) => { handlers[name] = handler; } }, ...args);
  return handlers;
}

after(() => adminApi.close());

describe("queueTable", () => {
  it("leaves out the head of the queue while it plays", () => {
    const playing = track("q1", "Torn");
    const table = queueTable([playing, track("q2", "Macarena")], playing);
    assert.ok(!table.includes("Torn"));
    assert.ok(table.includes("Macarena"));
  });

  it("lists the head of the queue while a programme entry plays", () => {
    const entry = { id: "programme-entry", videoId: "aaaaaaaaaaa", title: "Wannabe", programmeId: "p-1" };
    const table = queueTable([track("q1", "Torn"), track("q2", "Macarena")], entry);
    assert.ok(table.includes("Torn"), "the track the block interrupted waits at the head");
    assert.ok(table.includes("Macarena"));
  });
});

describe("cv_join_room", () => {
  const join = async (state) => {
    const bridge = { user: { id: "u-1", name: "Host" }, joinRoom: async () => state };
    const result = await tools(registerDjTools, bridge).cv_join_room({ roomId: "room-1" });
    return result.content[0].text;
  };

  it("counts the tracks after the one that plays", async () => {
    const playing = track("q1", "Torn");
    const text = await join({ currentTrack: playing, isPlaying: true, progress: 10, queue: [playing, track("q2", "Macarena")] });
    assert.match(text, /Upcoming in queue: 1$/);
  });

  it("counts the track that waits for the block", async () => {
    const text = await join({ currentTrack: entry, isPlaying: true, progress: 10, queue: [track("q1", "Torn"), track("q2", "Macarena")] });
    assert.match(text, /Upcoming in queue: 2$/);
  });
});

describe("get_live_room", () => {
  const live = async (state) => {
    liveRoom = { active: true, listeners: 1, metadata: { name: "Room" }, state };
    const result = await tools(registerAdminTools).get_live_room({ roomId: "room-1" });
    return result.content[0].text;
  };

  it("leaves out the head of the queue while it plays", async () => {
    const playing = track("q1", "Torn");
    const text = await live({ currentTrack: playing, isPlaying: true, progress: 10, queue: [playing, track("q2", "Macarena")] });
    assert.match(text, /Queue \(1 upcoming\)/);
    assert.ok(text.includes("Macarena"));
  });

  it("lists the track that waits for the block", async () => {
    const text = await live({ currentTrack: entry, isPlaying: true, progress: 10, queue: [track("q1", "Torn"), track("q2", "Macarena")] });
    assert.match(text, /Queue \(2 upcoming\)/);
    assert.match(text, /\n1 +Torn/, "the interrupted track is listed first");
  });
});
