// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
// Worker thread for non-blocking DB write operations.
// Owns a separate SQLite connection (WAL mode supports concurrent readers/writers).
// Receives fire-and-forget messages from the main thread for heavy or periodic writes.
const { parentPort } = require('worker_threads');
const Database = require('better-sqlite3');
const logger = require('./logger');
const { cleanRoomStates, storePlayedVideo, deleteEmptyRooms, purgeModerationData } = require('./cleanup-helpers');

const db = new Database('cuevote.db');
db.pragma('journal_mode = WAL');
db.pragma('busy_timeout = 5000');
db.pragma('foreign_keys = ON');
db.pragma('secure_delete = ON'); // see db.js

// Pre-compiled prepared statements for hot-path operations
const insertHistoryStmt = db.prepare(`
  INSERT INTO room_history (room_id, video_id, played_at)
  VALUES (?, ?, ?)
  ON CONFLICT(room_id, video_id) DO UPDATE SET
    played_at = excluded.played_at
`);

// Transactions
const addToRoomHistoryTx = db.transaction((roomId, track) => {
  storePlayedVideo(db, track);
  const playedAt = track.playedAt
    ? Math.floor(track.playedAt / 1000)
    : Math.floor(Date.now() / 1000);
  insertHistoryStmt.run(roomId, track.videoId, playedAt);
});

const runDailyCleanupTx = db.transaction(() => {
  const now = Math.floor(Date.now() / 1000);
  const twentyEightDays = now - (28 * 24 * 60 * 60);

  const s1 = db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
  logger.info(`[DB Worker Cleanup] Removed ${s1.changes} expired sessions.`);

  const s2 = db.prepare(`
    UPDATE videos SET title = NULL, artist = NULL, thumbnail = NULL,
      duration = NULL, category_id = NULL, language = NULL
    WHERE fetched_at < ? AND title IS NOT NULL
  `).run(twentyEightDays);
  logger.info(`[DB Worker Cleanup] Cleared metadata from ${s2.changes} stale video entries.`);

  const s3 = db.prepare('DELETE FROM search_cache WHERE created_at < ?').run(twentyEightDays);
  logger.info(`[DB Worker Cleanup] Removed ${s3.changes} stale search cache entries.`);

  const s4 = db.prepare('DELETE FROM related_videos_cache WHERE fetched_at < ?').run(twentyEightDays);
  logger.info(`[DB Worker Cleanup] Removed ${s4.changes} stale related videos cache entries.`);

  // lobby_preview embeds cached YouTube metadata for the lobby cards; the
  // lobby stops showing previews of rooms dormant 28+ days — delete them too,
  // and those with an older title (db.js cleanupStaleLobbyPreviews).
  const s6 = db.prepare(`
    UPDATE rooms SET lobby_preview = NULL
    WHERE lobby_preview IS NOT NULL
      AND COALESCE(json_extract(lobby_preview, '$.fetched_at'), last_active_at, 0) < ?
  `).run(twentyEightDays);
  if (s6.changes > 0) {
    logger.info(`[DB Worker Cleanup] Cleared ${s6.changes} stale lobby preview(s).`);
  }

  const emptyRooms = deleteEmptyRooms(db, now);
  if (emptyRooms > 0) {
    logger.info(`[DB Worker Cleanup] Deleted ${emptyRooms} empty channels older than 7 days.`);
  }

  // Reports, guest bans: same retention as db.js runDailyCleanup.
  const m = purgeModerationData(db, now);
  logger.info(`[DB Worker Cleanup] Moderation retention - decided reports: ${m.decided}, stale open reports: ${m.open}, reports about deleted accounts: ${m.deletedTargets}, guest bans: ${m.guestBans}, expired ban markers: ${m.banMarkers}, expired block markers: ${m.blockMarkers}, expired removal markers: ${m.removalMarkers}, ended dismissal quiet times: ${m.dismissals}.`);
});

// Message handler — all operations are fire-and-forget
parentPort.on('message', (msg) => {
  try {
    switch (msg.op) {
      case 'addToRoomHistory':
        if (msg.track && msg.track.videoId) {
          addToRoomHistoryTx(msg.roomId, msg.track);
        }
        break;
      case 'runDailyCleanup': {
        runDailyCleanupTx();
        const cleaned = cleanRoomStates(db);
        if (cleaned > 0) logger.info(`[DB Worker Cleanup] Cleaned up ${cleaned} room state(s).`);
        break;
      }
      case 'shutdown':
        db.close();
        process.exit(0);
        break;
    }
  } catch (err) {
    logger.error(`[DB Worker] ${msg.op} failed:`, err.message);
  }
});

logger.info('[DB Worker] Ready.');
