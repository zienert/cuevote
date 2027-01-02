// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// cv_suggest says when a suggestion waits for the owner's approval: to the
// owner with how many do, to anybody else without, as the server sends the
// list of them to the owner alone. And it says why the server added another
// version than the music video. cv_join_room leaves the last channel, also
// when the next one refuses. Runs against the compiled build (npm test builds
// first) and a stand-in for the server.
import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { WebSocketServer } from "ws";

let answers = []; // to a suggestion, before and after its ACK
const cuevote = new WebSocketServer({ host: "127.0.0.1", port: 0 });
cuevote.on("connection", (ws) => {
  const send = (message) => ws.send(JSON.stringify(message));
  ws.on("message", (data) => {
    const { type, msgId, payload } = JSON.parse(data);
    if (type === "RESUME_SESSION") send({ type: "LOGIN_SUCCESS", payload: { user: { id: "u-1", name: "Someone" } } });
    else if (type === "JOIN_ROOM" && payload.roomId === "locked") send({ type: "error", code: "PASSWORD_REQUIRED", message: "Password required" });
    else if (type === "JOIN_ROOM") send({ type: "state", payload: { roomId: "room-1", queue: [] } });
    else if (type === "SUGGEST_SONG") for (const answer of answers) send({ msgId, ...answer });
  });
});
await once(cuevote, "listening");

// Before the imports: config reads these once.
process.env.CUEVOTE_AUDIT_LOG = join(mkdtempSync(join(tmpdir(), "cuevote-mcp-test-")), "audit.log");
process.env.CUEVOTE_WS_URL = `ws://127.0.0.1:${cuevote.address().port}`;

const { CueVoteBridge } = await import("../dist/wsClient.js");
const { registerDjTools } = await import("../dist/tools/dj.js");

const ACK = { type: "ACK" };
const SUBMITTED = { type: "info", message: "Submitted" };
const waiting = (n) => ({ type: "state_delta", payload: { pendingSuggestions: Array.from({ length: n }, (_, i) => ({ id: `s-${i}` })) } });

const bridge = new CueVoteBridge("session-token");
const tools = {};
registerDjTools({ registerTool: (name, _definition, handler) => { tools[name] = handler; } }, bridge);

after(() => {
  bridge.close();
  cuevote.close();
});

describe("cv_suggest", () => {

  // The lines of the tool's answer with this word in them when the server
  // answers with `replies`.
  const linesWith = async (word, ...replies) => {
    answers = replies;
    await bridge.joinRoom("room-1");
    const { content, isError } = await tools.cv_suggest({ query: "dQw4w9WgXcQ" });
    assert.equal(isError, undefined, content[0].text);
    return content[0].text.split("\n").filter((line) => line.includes(word));
  };
  const suggest = (...replies) => linesWith("approval", ...replies);

  it("tells anybody else that theirs waits", async () => {
    assert.deepEqual(await suggest(SUBMITTED, ACK), ["It's awaiting owner approval."]);
  });

  it("tells the owner how many wait", async () => {
    assert.deepEqual(await suggest(SUBMITTED, ACK, waiting(2)), ["It's awaiting owner approval (2 pending)."]);
  });

  it("says nothing of it when the song went into the queue", async () => {
    assert.deepEqual(await suggest({ type: "success", message: "Added" }, ACK), []);
  });

  it("says why another version than the music video was added", async () => {
    const versionOf = (code) => ({ videoId: "aaaaaaaaaaa", code });
    const age = "The music video has an age limit on YouTube, so this is another version of the song.";
    const embedding = "The music video plays only on YouTube itself, so this is another version of the song.";
    assert.deepEqual(await linesWith("version", { type: "success", message: "Added", versionOf: versionOf("AGE_RESTRICTED") }, ACK), [age]);
    assert.deepEqual(await linesWith("version", { ...SUBMITTED, versionOf: versionOf("NOT_EMBEDDABLE") }, ACK), [embedding]);
    // Not carried over to the next suggestion, and no line for a code it does not know.
    assert.deepEqual(await linesWith("version", { type: "success", message: "Added" }, ACK), []);
    assert.deepEqual(await linesWith("version", { type: "success", message: "Added", versionOf: versionOf("SOMETHING_NEW") }, ACK), []);
  });
});

describe("cv_join_room", () => {
  it("is in no channel after one refused", async () => {
    await tools.cv_join_room({ roomId: "room-1" });
    const refused = await tools.cv_join_room({ roomId: "locked" });
    assert.match(refused.content[0].text, /Password required/);
    for (const [name, args] of [["cv_get_queue", {}], ["cv_skip", {}], ["cv_vote", { trackId: "t-1", vote: "up" }]]) {
      const { content, isError } = await tools[name](args);
      assert.equal(isError, true, name);
      assert.match(content[0].text, /Not in a room/, name);
    }
    await tools.cv_join_room({ roomId: "room-1" });
    assert.equal((await tools.cv_get_queue({})).isError, undefined, "and gets into the next one");
  });
});
