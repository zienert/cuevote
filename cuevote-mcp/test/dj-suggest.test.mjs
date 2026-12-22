// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// cv_suggest says when a suggestion waits for the owner's approval: to the
// owner with how many do, to anybody else without, as the server sends the
// list of them to the owner alone. Runs against the compiled build (npm test
// builds first) and a stand-in for the server.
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
    const { type, msgId } = JSON.parse(data);
    if (type === "RESUME_SESSION") send({ type: "LOGIN_SUCCESS", payload: { user: { id: "u-1", name: "Someone" } } });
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

describe("cv_suggest", () => {
  const bridge = new CueVoteBridge("session-token");
  const tools = {};
  registerDjTools({ registerTool: (name, _definition, handler) => { tools[name] = handler; } }, bridge);

  after(() => {
    bridge.close();
    cuevote.close();
  });

  // What the tool says about approval when the server answers with `replies`.
  const suggest = async (...replies) => {
    answers = replies;
    await bridge.joinRoom("room-1");
    const { content, isError } = await tools.cv_suggest({ query: "dQw4w9WgXcQ" });
    assert.equal(isError, undefined, content[0].text);
    return content[0].text.split("\n").filter((line) => line.includes("approval"));
  };

  it("tells anybody else that theirs waits", async () => {
    assert.deepEqual(await suggest(SUBMITTED, ACK), ["It's awaiting owner approval."]);
  });

  it("tells the owner how many wait", async () => {
    assert.deepEqual(await suggest(SUBMITTED, ACK, waiting(2)), ["It's awaiting owner approval (2 pending)."]);
  });

  it("says nothing of it when the song went into the queue", async () => {
    assert.deepEqual(await suggest({ type: "success", message: "Added" }, ACK), []);
  });
});
