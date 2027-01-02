// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
//
// Phase 1a: read-only ops tools backed directly by the SQLite file.
//
// What they print goes to the provider of the AI that runs them, so it names
// nobody: no names, no Google ids, no mail addresses, no text people wrote.
// scripts/operator.js in cuevote-server shows those, on the server.
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  listRooms,
  getRoom,
  getRoomHistory,
  platformStats,
  dbHealth,
  RETENTION_DAYS,
} from "../db.js";
import type { RoomListItem } from "../db.js";
import { ok, fail, guard, table, tsAgo, bytes, duration } from "../util.js";

// What the operator decided about a channel (close_channel, unlist_channel).
const decision = (r: RoomListItem): string =>
  r.closed_at ? "closed" : r.unlisted_at ? "not listed" : "";

export function registerReadonlyTools(server: McpServer): void {
  server.registerTool(
    "list_rooms",
    {
      title: "List CueVote rooms",
      description:
        "List rooms from the database by id. filter: active (default, recently used), " +
        "public, private, or all. Says which the operator closed or took out of the lobby. " +
        "Owners and names are not shown: on the server, node scripts/operator.js channel <id> does.",
      inputSchema: {
        filter: z.enum(["active", "public", "private", "all"]).default("active"),
        limit: z.number().int().min(1).max(200).default(25),
      },
    },
    ({ filter, limit }) =>
      guard(() => {
        const rooms = listRooms(filter, limit);
        if (rooms.length === 0) return ok(`No rooms matched filter="${filter}".`);
        const rows = rooms.map((r) => [
          r.id,
          r.is_public ? "public" : "private",
          r.is_protected ? "🔒" : "",
          decision(r),
          tsAgo(r.last_active_at),
        ]);
        return ok(
          `${rooms.length} room(s), filter="${filter}":\n\n` +
            table(["id", "visibility", "pw", "decision", "last active"], rows),
        );
      })(),
  );

  server.registerTool(
    "get_room",
    {
      title: "Get room detail",
      description:
        "Room settings, what the operator decided about it, persisted playback snapshot " +
        "(from room_state) and history size. NOTE: the snapshot is a periodic checkpoint and " +
        "may be up to ~30s stale; for the true live state use get_live_room (needs the admin " +
        "API). Its name, description and owner are not shown: on the server, " +
        "node scripts/operator.js channel <id> does.",
      inputSchema: { roomId: z.string().min(1).max(200) },
    },
    ({ roomId }) =>
      guard(() => {
        const d = getRoom(roomId);
        if (!d) return fail(`Room not found: ${roomId}`);
        const r = d.room;
        const lines: string[] = [
          `Room:        ${r.id}`,
          `Visibility:  ${r.is_public ? "public" : "private"}${r.is_protected ? " · password-protected" : ""}`,
          `Language:    ${r.language_flag ?? "international"}`,
          `Created:     ${tsAgo(Number(r.created_at))}`,
          `Last active: ${tsAgo(Number(r.last_active_at))}`,
          `History:     ${d.historyCount} track(s) in library`,
        ];
        if (r.unlisted_at) lines.push(`Not listed:  ${tsAgo(r.unlisted_at)}, reason ${r.unlisted_reason}`);
        if (r.closed_at) lines.push(`Closed:      ${tsAgo(r.closed_at)}, reason ${r.closed_reason}`);
        if (d.snapshot && typeof d.snapshot === "object") {
          const s = d.snapshot as {
            queue?: unknown[];
            currentTrack?: { title?: string; artist?: string } | null;
            isPlaying?: boolean;
            progress?: number;
          };
          lines.push("");
          lines.push(`Snapshot (${d.snapshotAgeS}s old, may be stale):`);
          lines.push(`  Now playing: ${s.currentTrack?.title ?? "—"}${s.currentTrack?.artist ? " — " + s.currentTrack.artist : ""}`);
          lines.push(`  Playing:     ${s.isPlaying ? "yes" : "no"} @ ${duration(s.progress)}`);
          lines.push(`  Queue:       ${Array.isArray(s.queue) ? s.queue.length : 0} track(s)`);
        } else {
          lines.push("");
          lines.push("Snapshot:    none persisted (room never checkpointed).");
        }
        return ok(lines.join("\n"));
      })(),
  );

  server.registerTool(
    "get_room_history",
    {
      title: "Get room play history",
      description:
        "Recently played tracks for a room (the Auto-DJ / library pool), newest first. " +
        `Titles may be blank for entries older than ${RETENTION_DAYS} days (YouTube's limit for stored data).`,
      inputSchema: {
        roomId: z.string().min(1).max(200),
        limit: z.number().int().min(1).max(200).default(20),
      },
    },
    ({ roomId, limit }) =>
      guard(() => {
        const items = getRoomHistory(roomId, limit);
        if (items.length === 0) return ok(`No history for room ${roomId}.`);
        const rows = items.map((h) => [
          h.title ?? "(metadata cleared)",
          h.artist ?? "—",
          duration(h.duration),
          tsAgo(h.played_at),
        ]);
        return ok(
          `${items.length} track(s) for ${roomId}:\n\n` +
            table(["title", "artist", "len", "played"], rows),
        );
      })(),
  );

  server.registerTool(
    "platform_stats",
    {
      title: "Platform statistics",
      description: "Aggregate counts across users, rooms, videos and sessions.",
      inputSchema: {},
    },
    () =>
      guard(() => {
        const s = platformStats();
        return ok(
          [
            `Users:             ${s.users}`,
            `Rooms (total):     ${s.rooms_total}  (public ${s.rooms_public}, private ${s.rooms_private}, protected ${s.rooms_protected})`,
            `Rooms (active):    ${s.rooms_active}`,
            `Videos cached:     ${s.videos_cached}`,
            `Active sessions:   ${s.sessions_active}`,
            `Persisted states:  ${s.room_states}`,
            `DB file size:      ${bytes(s.db_size_bytes)}`,
          ].join("\n"),
        );
      })(),
  );

  server.registerTool(
    "db_health",
    {
      title: "Database / retention health",
      description:
        `Read-only view of cache sizes and of YouTube data older than ${RETENTION_DAYS} days ` +
        "(mirrors the server's daily cleanup, without mutating anything).",
      inputSchema: {},
    },
    () =>
      guard(() => {
        const h = dbHealth();
        return ok(
          [
            `Stale video metadata (>${RETENTION_DAYS}d, not yet cleared): ${h.stale_video_metadata}`,
            `Search cache:        ${h.search_cache_total} (stale ${h.search_cache_stale})`,
            `Related-video cache: ${h.related_cache_total} (stale ${h.related_cache_stale})`,
            `Room-state snapshots stale (>${RETENTION_DAYS}d):            ${h.room_state_stale}`,
            `Expired sessions awaiting cleanup:            ${h.expired_sessions}`,
            `WAL file size:       ${bytes(h.wal_size_bytes)}`,
          ].join("\n"),
        );
      })(),
  );
}
