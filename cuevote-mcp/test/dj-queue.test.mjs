// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// cv_get_queue lists the tracks still to come. Runs against the compiled
// build (npm test builds first).
import { describe, it } from "node:test";
import assert from "node:assert/strict";

const { queueTable } = await import("../dist/tools/dj.js");

const track = (id, title) => ({ id, videoId: `${id}-video`, title, artist: "Someone", score: 0 });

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
