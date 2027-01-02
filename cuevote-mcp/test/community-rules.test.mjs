// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// The AI DJ and the community rules: its socket tells the server that it can
// pass the rules on, and a refusal says what the person has to do. A small
// stand-in answers like cuevote-server; the refusal itself is tested there
// (moderation-server.test.js). Runs against the compiled build.
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { WebSocketServer } from "ws";

const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
await once(wss, "listening");
// Before the import: config is read once, at load.
process.env.CUEVOTE_WS_URL = `ws://127.0.0.1:${wss.address().port}`;
process.env.CUEVOTE_WS_ORIGIN = "https://cuevote.com";
const { CueVoteBridge } = await import("../dist/wsClient.js");

describe("the AI DJ and the community rules", () => {
  let agreed = false;
  let caps = null;
  let bridge;

  before(async () => {
    wss.on("connection", (ws, req) => {
      caps = new URL(req.url, "ws://localhost").searchParams.get("caps");
      ws.on("message", (data) => {
        const m = JSON.parse(data.toString());
        const send = (reply) => ws.send(JSON.stringify(reply));
        if (m.type === "RESUME_SESSION") send({ type: "LOGIN_SUCCESS", payload: { user: { id: "u1", name: "U" } } });
        else if (m.type === "JOIN_ROOM") send({ type: "state", payload: { queue: [] } });
        else if (m.type === "SUGGEST_SONG" && !agreed) {
          send({ type: "error", code: "TERMS_REQUIRED", message: "Please accept the community rules first." });
        } else if (m.type === "SUGGEST_SONG") send({ type: "ACK", msgId: m.msgId });
      });
    });
    bridge = new CueVoteBridge("session-token");
    await bridge.joinRoom("room-1");
  });

  after(() => {
    for (const ws of wss.clients) ws.terminate();
    wss.close();
  });

  it("tells the server that it can pass the rules on", () => {
    assert.equal(caps, "rules");
  });

  it("says what the person has to do when the account has not agreed", async () => {
    const refused = await bridge.suggest("a song");
    assert.equal(refused.ok, false);
    assert.match(refused.error, /has not agreed to the current community rules/);
    assert.match(refused.error, /https:\/\/cuevote\.com/);
  });

  it("suggests once the account has agreed", async () => {
    agreed = true;
    assert.equal((await bridge.suggest("a song")).ok, true);
  });
});
