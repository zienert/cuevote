// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
const crypto = require('crypto');
const Database = require('better-sqlite3');
const logger = require('./logger');
const {
  tracksOf, fetchedAt, cleanState, cleanRoomStates, storePlayedVideo, scrubUserFromState, purgeParticipantsFromState,
  forgetRoomInModeration, deleteRooms, deleteEmptyRooms, purgeModerationData, MODERATION_RETENTION_DAYS,
} = require('./cleanup-helpers');
const { keptSettings } = require('./room-settings');
const db = new Database('cuevote.db'); // Creates the file if missing

// Enable WAL mode for better concurrency
db.pragma('journal_mode = WAL');

// Wait up to 5s for write locks instead of failing immediately with SQLITE_BUSY.
// A transaction that reads before it writes needs .immediate() for that: after
// its first read SQLite no longer waits for db-worker.js, but fails at once.
db.pragma('busy_timeout = 5000');

// Enforce Foreign Key constraints for cascading deletions
db.pragma('foreign_keys = ON');

// Overwrite what is deleted. Otherwise a deleted name stays readable in unused
// parts of the file, and in every backup made from it, until they are used
// again. It goes by connection: each one that writes has to ask for it.
db.pragma('secure_delete = ON');

// Initialize Schema
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, -- Google 'sub' ID
    email TEXT UNIQUE NOT NULL,
    name TEXT,
    picture TEXT,
    role TEXT DEFAULT 'user', -- 'admin', 'mod', 'user'
    created_at INTEGER DEFAULT (unixepoch())
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    FOREIGN KEY(user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS rooms (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT,
    owner_id TEXT NOT NULL,
    is_public INTEGER DEFAULT 1,
    password TEXT, -- Optional password
    last_active_at INTEGER DEFAULT (unixepoch()),
    created_at INTEGER DEFAULT (unixepoch()),
    color TEXT DEFAULT 'from-gray-700 to-black',
    captions_enabled INTEGER DEFAULT 0,
    FOREIGN KEY(owner_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS videos (
    id TEXT PRIMARY KEY,
    title TEXT,
    artist TEXT,
    thumbnail TEXT,
    duration INTEGER,
    category_id TEXT,
    language TEXT,
    fetched_at INTEGER DEFAULT (unixepoch())
  );

  CREATE TABLE IF NOT EXISTS search_cache (
    term TEXT PRIMARY KEY,
    video_id TEXT NOT NULL,
    created_at INTEGER DEFAULT (unixepoch()),
    FOREIGN KEY(video_id) REFERENCES videos(id)
  );

  CREATE TABLE IF NOT EXISTS related_videos_cache (
    source_video_id TEXT PRIMARY KEY,
    data TEXT, -- JSON Array of video objects
    fetched_at INTEGER DEFAULT (unixepoch())
  );

  CREATE TABLE IF NOT EXISTS room_history (
    room_id TEXT NOT NULL,
    video_id TEXT NOT NULL,
    played_at INTEGER DEFAULT (unixepoch()),
    PRIMARY KEY (room_id, video_id),
    FOREIGN KEY(room_id) REFERENCES rooms(id) ON DELETE CASCADE,
    FOREIGN KEY(video_id) REFERENCES videos(id)
  );
`);

// Room state persistence for crash recovery
db.exec(`
  CREATE TABLE IF NOT EXISTS room_state (
    room_id TEXT PRIMARY KEY,
    state_json TEXT NOT NULL,
    saved_at INTEGER DEFAULT (unixepoch()),
    FOREIGN KEY(room_id) REFERENCES rooms(id) ON DELETE CASCADE
  );
`);

// Migration: Add captions_enabled if missing
try {
  db.prepare("ALTER TABLE rooms ADD COLUMN captions_enabled INTEGER DEFAULT 0").run();
} catch (e) {
  // Ignore duplicate column error
}

// Migration: Add language if missing
try {
  db.prepare("ALTER TABLE videos ADD COLUMN language TEXT").run();
} catch (e) {
  // Ignore duplicate column error
}

// Migration: Add auto_refill if missing (default ON for TV station mode)
try {
  db.prepare("ALTER TABLE rooms ADD COLUMN auto_refill INTEGER DEFAULT 1").run();
} catch (e) {
  // Ignore duplicate column error
}

// Migration: Add language_flag if missing (default 'international')
try {
  db.prepare("ALTER TABLE rooms ADD COLUMN language_flag TEXT DEFAULT 'international'").run();
} catch (e) {
  // Ignore duplicate column error
}

// Migration: Add lobby_preview for persistent thumbnails when rooms are unloaded
try {
  db.prepare("ALTER TABLE rooms ADD COLUMN lobby_preview TEXT DEFAULT NULL").run();
} catch (e) {
  // Ignore duplicate column error
}

// Indexes for common query patterns (IF NOT EXISTS makes these idempotent)
db.exec(`
  CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
  CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);
  CREATE INDEX IF NOT EXISTS idx_rooms_owner_last_active ON rooms(owner_id, last_active_at DESC);
  CREATE INDEX IF NOT EXISTS idx_rooms_public_last_active ON rooms(is_public, last_active_at DESC);
  CREATE INDEX IF NOT EXISTS idx_videos_fetched_at ON videos(fetched_at);
  CREATE INDEX IF NOT EXISTS idx_search_cache_created_at ON search_cache(created_at);
  CREATE INDEX IF NOT EXISTS idx_related_videos_fetched_at ON related_videos_cache(fetched_at);
`);

// Run versioned migrations (new migrations go in migrations/ directory)
const { runMigrations } = require('./migrator');
runMigrations(db);

// How long a ban, a block or a channel removal outlives the deleted account at
// most, as a marker. The policy says two years; the cleanup runs once a day.
const BAN_MARKER_DAYS = 729;

const DAY_S = 24 * 60 * 60;

// The key that turns a reporter's id into the hash a report keeps (see
// reporterKey). Stored, not configured: it has to outlive a restart, or a
// person could report the same thing again after every deploy, and it is
// never needed anywhere else.
let reportKeySecret = null;
function getReportKeySecret() {
  if (reportKeySecret) return reportKeySecret;
  const generated = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT OR IGNORE INTO server_config (key, value) VALUES (?, ?)').run('report_key_secret', generated);
  reportKeySecret = db.prepare('SELECT value FROM server_config WHERE key = ?').get('report_key_secret').value;
  return reportKeySecret;
}

// An account without a confirmed email address (see upsertUser) gets one
// under a reserved name that no mail can reach (RFC 2606).
const PLACEHOLDER_EMAIL_DOMAIN = '@no-email.cuevote.invalid';
function placeholderEmail(provider, subject) {
  return `${provider}-${crypto.createHash('sha256').update(String(subject)).digest('hex').slice(0, 32)}${PLACEHOLDER_EMAIL_DOMAIN}`;
}

const REPORT_COLUMNS = `id, kind, reason, note, target_key, room_id, room_name, video_id, video_title,
  target_user, target_name, reporter, reporter_is_guest, status, resolution, created_at, resolved_at, expires_at`;

// A short stable label from a keyed hash: 8 hex characters after a prefix.
function tag(prefix, label, value) {
  return `${prefix}-${crypto.createHmac('sha256', getReportKeySecret()).update(`${label}:${value}`).digest('hex').slice(0, 8)}`;
}

// A report as the operator sees it: the reporter as a pseudonym (R-…) that
// stays the same across reports, never their hash; the person it is about
// also as a pseudonym (P-…), for tools that do not show ids.
function reportView(row) {
  if (!row) return row;
  const { reporter, ...rest } = row;
  return {
    ...rest,
    reporter_tag: tag('R', 'reporter-tag', reporter),
    target_tag: row.target_user ? tag('P', 'person-tag', row.target_user) : null,
  };
}

module.exports = {
  getUser: (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id),
  getUserByEmail: (email) => db.prepare('SELECT * FROM users WHERE email = ?').get(email),
  // Without an `email` the account gets a placeholder: the column is required.
  // An `unconfirmed` address is one Google does not vouch for. It is not
  // stored, and an account that still holds it from before loses it.
  upsertUser: ({ email, unconfirmed = null, ...user }) => {
    const stmt = db.prepare(`
      INSERT INTO users (id, email, name, picture)
      VALUES (@id, @email, @name, @picture)
      ON CONFLICT(id) DO UPDATE SET
        name = @name,
        picture = @picture,
        email = CASE WHEN email = @unconfirmed THEN @email ELSE email END
    `);
    stmt.run({ ...user, email: email || placeholderEmail('google', user.id), unconfirmed });
    return db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
  },
  isPlaceholderEmail: (email) => typeof email === 'string' && email.endsWith(PLACEHOLDER_EMAIL_DOMAIN),
  createSession: (token, userId, expiresAt) => {
    db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(token, userId, expiresAt);
  },
  getSession: (token) => {
    return db.prepare(`
        SELECT s.*, u.name, u.email, u.picture, u.role 
        FROM sessions s
        JOIN users u ON s.user_id = u.id
        WHERE s.token = ? AND s.expires_at > ?
    `).get(token, Math.floor(Date.now() / 1000));
  },
  deleteSession: (token) => {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  },

  // Atomic login: upsert user + create session in one transaction
  loginUser: (user, sessionToken, expiresAt) => {
    const transaction = db.transaction(() => {
      module.exports.upsertUser(user);
      module.exports.createSession(sessionToken, user.id, expiresAt);
    });
    transaction();
    return db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
  },

  // Room Management
  createRoom: (room) => {
    const stmt = db.prepare(`
        INSERT INTO rooms (id, name, description, owner_id, color, is_public, password, captions_enabled, language_flag, provider)
        VALUES (@id, @name, @description, @owner_id, @color, @is_public, @password, @captions_enabled, @language_flag, @provider)
    `);
    if (room.captions_enabled === undefined) room.captions_enabled = 0;
    if (room.language_flag === undefined) room.language_flag = 'international';
    if (room.provider === undefined) room.provider = 'youtube';

    stmt.run(room);
    return db.prepare('SELECT * FROM rooms WHERE id = ?').get(room.id);
  },
  deleteRoom: (id) => ({ changes: db.transaction(() => deleteRooms(db, [id]).rooms)() }),
  getRoom: (id) => db.prepare('SELECT * FROM rooms WHERE id = ?').get(id),
  // 'youtube' | 'apple', or null for no such room. Same id spellings as JOIN_ROOM.
  getRoomProvider: (id) => {
    const select = db.prepare('SELECT provider FROM rooms WHERE id = ?');
    const row = select.get(id) || select.get(id.toLowerCase()) || select.get(id.toUpperCase());
    return row ? (row.provider || 'youtube') : null;
  },
  listPublicRooms: (limit = 50, offset = 0) => {
    const activeDays = parseInt(process.env.ACTIVE_CHANNEL_DAYS || '60', 10);
    const threshold = Math.floor(Date.now() / 1000) - (activeDays * 24 * 60 * 60);
    return db.prepare('SELECT * FROM rooms WHERE is_public = 1 AND last_active_at > ? ORDER BY last_active_at DESC LIMIT ? OFFSET ?').all(threshold, limit, offset);
  },
  listPrivateRooms: (limit = 50, offset = 0) => {
    const activeDays = parseInt(process.env.ACTIVE_CHANNEL_DAYS || '60', 10);
    const threshold = Math.floor(Date.now() / 1000) - (activeDays * 24 * 60 * 60);
    return db.prepare('SELECT * FROM rooms WHERE is_public = 0 AND last_active_at > ? ORDER BY last_active_at DESC LIMIT ? OFFSET ?').all(threshold, limit, offset);
  },
  listUserRooms: (userId, limit = 50, offset = 0) => {
    return db.prepare('SELECT * FROM rooms WHERE owner_id = ? ORDER BY last_active_at DESC LIMIT ? OFFSET ?').all(userId, limit, offset);
  },
  countPublicRooms: () => {
    const activeDays = parseInt(process.env.ACTIVE_CHANNEL_DAYS || '60', 10);
    const threshold = Math.floor(Date.now() / 1000) - (activeDays * 24 * 60 * 60);
    return db.prepare('SELECT COUNT(*) as count FROM rooms WHERE is_public = 1 AND last_active_at > ?').get(threshold).count;
  },
  countPrivateRooms: () => {
    const activeDays = parseInt(process.env.ACTIVE_CHANNEL_DAYS || '60', 10);
    const threshold = Math.floor(Date.now() / 1000) - (activeDays * 24 * 60 * 60);
    return db.prepare('SELECT COUNT(*) as count FROM rooms WHERE is_public = 0 AND last_active_at > ?').get(threshold).count;
  },
  countUserRooms: (userId) => {
    return db.prepare('SELECT COUNT(*) as count FROM rooms WHERE owner_id = ?').get(userId).count;
  },
  updateRoomActivity: (id) => {
    db.prepare('UPDATE rooms SET last_active_at = unixepoch() WHERE id = ?').run(id);
  },
  updateRoomAppleStorefront: (id, storefront) => {
    db.prepare('UPDATE rooms SET apple_storefront = ? WHERE id = ?').run(storefront, id);
  },
  updateLobbyPreview: (roomId, preview) => {
    const json = preview ? JSON.stringify(preview) : null;
    db.prepare('UPDATE rooms SET lobby_preview = ? WHERE id = ?').run(json, roomId);
  },
  updateRoomSettings: (id, settings) => {
    const updates = [];
    const values = [];

    if (settings.captions_enabled !== undefined) {
      updates.push("captions_enabled = ?");
      values.push(settings.captions_enabled ? 1 : 0);
    }

    if (settings.auto_refill !== undefined) {
      updates.push("auto_refill = ?");
      values.push(settings.auto_refill ? 1 : 0);
    }

    if (settings.language_flag !== undefined) {
      updates.push("language_flag = ?");
      values.push(settings.language_flag);
    }

    if (settings.require_login !== undefined) {
      updates.push("require_login = ?");
      values.push(settings.require_login ? 1 : 0);
    }

    if (updates.length > 0) {
      values.push(id);
      db.prepare(`UPDATE rooms SET ${updates.join(', ')} WHERE id = ?`).run(...values);
    }
  },

  // Server config (key/value, migration 009). Used for values that must be
  // stable across restarts but are not deployment configuration — see guest.js.
  getConfig: (key) => {
    const row = db.prepare('SELECT value FROM server_config WHERE key = ?').get(key);
    return row ? row.value : null;
  },

  // Insert-if-absent, so two processes racing on first start cannot end up with
  // different values: the loser's insert is ignored and it reads the winner's.
  setConfigIfAbsent: (key, value) => {
    db.prepare('INSERT OR IGNORE INTO server_config (key, value) VALUES (?, ?)').run(key, value);
    return module.exports.getConfig(key);
  },

  // Insert or replace, for a value that changes while the server runs (the
  // day's YouTube searches and units, see youtube-quota.js).
  setConfig: (key, value) => {
    db.prepare('INSERT INTO server_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  },

  // Video Caching, with what YouTube or Apple has just told. A title that is
  // older goes in with its date (storePlayedVideo).
  upsertVideo: (video) => {
    const stmt = db.prepare(`
      INSERT INTO videos (id, title, artist, thumbnail, duration, category_id, language, fetched_at)
      VALUES (@id, @title, @artist, @thumbnail, @duration, @category_id, @language, unixepoch())
      ON CONFLICT(id) DO UPDATE SET
        title = @title,
        artist = @artist,
        thumbnail = @thumbnail,
        duration = @duration,
        category_id = @category_id,
        language = @language,
        fetched_at = unixepoch()
    `);
    stmt.run(video);
  },
  getVideo: (id) => {
    return db.prepare('SELECT * FROM videos WHERE id = ?').get(id);
  },
  cacheSearchTerm: (term, videoId) => {
    const stmt = db.prepare(`
      INSERT INTO search_cache (term, video_id, created_at)
      VALUES (?, ?, unixepoch())
      ON CONFLICT(term) DO UPDATE SET
        video_id = excluded.video_id,
        created_at = unixepoch()
    `);
    try {
      stmt.run(term, videoId);
    } catch (err) {
      if (err.code !== 'SQLITE_CONSTRAINT_FOREIGNKEY') throw err;
    }
  },
  getSearchTermVideo: (term) => {
    const row = db.prepare('SELECT video_id FROM search_cache WHERE term = ?').get(term);
    return row ? row.video_id : null;
  },
  // Related Videos Caching
  saveRelatedVideos: (sourceVideoId, relatedVideos) => {
    const data = JSON.stringify(relatedVideos);
    const stmt = db.prepare(`
      INSERT INTO related_videos_cache (source_video_id, data, fetched_at)
      VALUES (?, ?, unixepoch())
      ON CONFLICT(source_video_id) DO UPDATE SET
        data = excluded.data,
        fetched_at = unixepoch()
    `);
    stmt.run(sourceVideoId, data);
  },
  getRelatedVideos: (sourceVideoId) => {
    const row = db.prepare('SELECT data, fetched_at FROM related_videos_cache WHERE source_video_id = ?').get(sourceVideoId);
    if (!row) return null;
    try {
      return {
        data: JSON.parse(row.data),
        fetched_at: row.fetched_at
      };
    } catch (e) {
      logger.error("Failed to parse related videos cache:", e);
      return null;
    }
  },
  // Erases an account and what is about it or written by it. Returns what went,
  // per kind, and whether the account's row existed (`user`), so a caller can
  // tell an id that was never there from a deletion (admin.js answers 404).
  deleteUser: (userId) => {
    // 1. Get User Email for double-tap deletion (prevents email unique constraint zombies)
    const user = db.prepare('SELECT email FROM users WHERE id = ?').get(userId);
    const userEmail = user ? user.email : null;

    // Do not log email or stable user identifiers (PII); GDPR-compliant logging
    logger.info('[DB DELETE] Starting cleanup for user (ID redacted).');

    let deleted = null;
    const transaction = db.transaction(() => {
      // The person's own channels, with their saved state and the removals
      // from them (CASCADE). Reports filed there stay with the operator, but
      // no longer name the channel (deleteRooms).
      const own = deleteRooms(db, db.prepare('SELECT id FROM rooms WHERE owner_id = ?').all(userId).map(r => r.id));

      // Moderation data about the person, or written by them (migration 013):
      // the reports they filed, their blocks both ways, a ban, removals from
      // other people's channels. Open reports about them stay until they are
      // decided, at most 30 days (keepOpenReportsAbout).
      const ban = module.exports.getBan(userId);
      // Blocks and removals others set against the person stay as keyed
      // hashes of each sign-in identity (keepMarkersOf), before the rows go.
      const kept = module.exports.keepMarkersOf(userId);
      const filed = db.prepare('DELETE FROM reports WHERE reporter = ?').run(module.exports.reporterKey(userId)).changes;
      const about = module.exports.keepOpenReportsAbout(userId);
      const mod = {
        ...kept,
        reports: filed,
        reportsDecided: about.decided,
        reportsKept: about.kept,
        reportsKeptUntil: about.until,
        dismissals: own.dismissals + db.prepare('DELETE FROM report_dismissals WHERE reporter = ? OR target_key = ?').run(module.exports.reporterKey(userId), `person:${userId}`).changes,
        blocks: db.prepare('DELETE FROM user_blocks WHERE blocker_id = ? OR blocked_id = ?').run(userId, userId).changes,
        // Markers the person's own blocks left on others who deleted earlier.
        ownBlockMarkers: db.prepare('DELETE FROM block_markers WHERE blocker_id = ?').run(userId).changes,
        // A ban leaves only a keyed hash of each sign-in identity behind, so
        // the next account of that identity is banned again (ban_markers).
        // A guest id has no sign-in identity and leaves none.
        banMarkers: ban
          ? module.exports.identitiesOf(userId)
            .reduce((n, { provider, subject }) => n + module.exports.addBanMarker(provider, subject, ban.reason), 0)
          : 0,
        bans: db.prepare('DELETE FROM user_bans WHERE user_id = ?').run(userId).changes,
        removals: db.prepare('DELETE FROM room_removals WHERE user_id = ?').run(userId).changes,
      };

      // Sessions
      const s1 = db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);

      // Users (Primary ID)
      const u1 = db.prepare('DELETE FROM users WHERE id = ?').run(userId);

      // Users (Email cleanup explanation: If ID somehow changed or we have a zombie row with same email)
      let u2 = { changes: 0 };
      if (userEmail) {
        u2 = db.prepare('DELETE FROM users WHERE email = ? AND id != ?').run(userEmail, userId);
      }

      // Snapshots of rooms the user participated in but doesn't own (owned
      // rooms were just deleted above, CASCADE removes their snapshots)
      // still embed their votes and suggestions — scrub those too, or the
      // user's id and display name resurface when such a room is reloaded.
      const st = module.exports.scrubUserFromRoomStates(userId);

      logger.info(`[DB DELETE] Result - Sessions: ${s1.changes}, Rooms: ${own.rooms}, Users(ID): ${u1.changes}, Users(Email cleanup): ${u2.changes}, Room states scrubbed: ${st}, Reports: ${mod.reports}, Decided reports about them: ${mod.reportsDecided}, Open reports kept until decided: ${mod.reportsKept}, Blocks: ${mod.blocks}, Bans: ${mod.bans}, Ban markers: ${mod.banMarkers}, Removals: ${mod.removals}, Dismissal quiet times: ${mod.dismissals}, Block markers kept: ${mod.blockMarkers}, Removal markers kept: ${mod.removalMarkers}, Own block markers: ${mod.ownBlockMarkers}`);
      deleted = {
        user: u1.changes > 0,
        users: u1.changes + u2.changes,
        sessions: s1.changes,
        rooms: own.rooms,
        roomStates: st,
        ...mod,
      };
    });

    try {
      transaction.immediate();
      // FORCE synchronous write to disk and clear WAL
      db.pragma('wal_checkpoint(TRUNCATE)');
      return deleted;
    } catch (err) {
      logger.error("[DB] deleteUser Transaction Failed:", err);
      throw err;
    }
  },

  // GDPR: scrub a deleted user's voters/suggestedBy entries from ALL
  // room_state snapshots. Room.scrubDeletedUser covers rooms loaded in
  // memory; this covers the unloaded ones. Called inside deleteUser's
  // transaction so erasure is atomic.
  scrubUserFromRoomStates: (userId) => {
    // Here and not at the top: guest.js itself loads this module.
    const guestTag = require('./guest').tagOf(userId);
    const rows = db.prepare('SELECT room_id, state_json FROM room_state').all();
    const update = db.prepare('UPDATE room_state SET state_json = ? WHERE room_id = ?');
    let scrubbed = 0;
    for (const row of rows) {
      const { json, changed } = scrubUserFromState(row.state_json, userId, guestTag);
      if (changed) {
        update.run(json, row.room_id);
        scrubbed++;
      }
    }
    return scrubbed;
  },

  // A ban reaches the rooms that sleep: the banned people leave what is still
  // to come in every stored room state, except those of `skipRoomIds` (loaded
  // rooms, whose state in memory is the one that counts). Returns how many
  // entries left.
  purgeParticipantsFromRoomStates: (isGone, skipRoomIds = new Set()) => {
    const update = db.prepare('UPDATE room_state SET state_json = ? WHERE room_id = ?');
    let removed = 0;
    const tx = db.transaction(() => {
      for (const row of db.prepare('SELECT room_id, state_json FROM room_state').all()) {
        if (skipRoomIds.has(row.room_id)) continue;
        const result = purgeParticipantsFromState(row.state_json, isGone);
        if (!result.changed) continue;
        update.run(result.json, row.room_id);
        removed += result.removed;
      }
    });
    tx.immediate();
    return removed;
  },

  backup: (destination) => {
    return db.backup(destination);
  },

  // Room History
  addToRoomHistory: (roomId, track) => {
    if (!track.videoId) return;

    const transaction = db.transaction(() => {
      // 1. Ensure the video exists in the videos table first
      storePlayedVideo(db, track);

      // 2. Insert or update the history record
      const playedAt = track.playedAt ? Math.floor(track.playedAt / 1000) : Math.floor(Date.now() / 1000);
      db.prepare(`
        INSERT INTO room_history (room_id, video_id, played_at)
        VALUES (?, ?, ?)
        ON CONFLICT(room_id, video_id) DO UPDATE SET
          played_at = excluded.played_at
      `).run(roomId, track.videoId, playedAt);
    });

    transaction();
  },

  getRoomHistory: (roomId) => {
    const rows = db.prepare(`
        SELECT v.*, h.played_at 
        FROM room_history h
        JOIN videos v ON h.video_id = v.id
        WHERE h.room_id = ?
        ORDER BY h.played_at ASC
    `).all(roomId);

    // Map DB rows back to the track object format expected by the frontend/Room.js
    return rows.map(row => ({
      ...row, // Contains title, artist, duration etc from videos table
      videoId: row.id,
      playedAt: row.played_at * 1000 // Convert back to milliseconds
    }));
  },

  removeFromRoomHistory: (roomId, videoId) => {
    db.prepare('DELETE FROM room_history WHERE room_id = ? AND video_id = ?').run(roomId, videoId);
  },

  // Sessions cleanup
  cleanupExpiredSessions: () => {
    const now = Math.floor(Date.now() / 1000);
    const result = db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
    logger.info(`[DB Cleanup] Removed ${result.changes} expired sessions.`);
    return result.changes;
  },

  // `knownVideos`: the ids of the videos approved in the room, newest last.
  // Writes only what has changed since the last save, and returns whether it did.
  saveRoomState: (roomId, state, knownVideos = []) => {
    const minimal = {
      queue: state.queue || [],
      currentTrack: state.currentTrack || null,
      progress: state.progress || 0,
      isPlaying: state.isPlaying || false,
      ...keptSettings(state),
      pendingSuggestions: state.pendingSuggestions || [],
      knownVideos: [...knownVideos].slice(-500), // The room itself holds more.
      bannedVideos: state.bannedVideos || [],
    };
    const json = JSON.stringify(cleanState(minimal, Math.floor(Date.now() / 1000)));
    const { changes } = db.prepare(`
      INSERT INTO room_state (room_id, state_json, saved_at)
      VALUES (?, ?, unixepoch())
      ON CONFLICT(room_id) DO UPDATE SET
        state_json = excluded.state_json,
        saved_at = unixepoch()
      WHERE state_json <> excluded.state_json
    `).run(roomId, json);
    return changes > 0;
  },

  loadRoomState: (roomId) => {
    const row = db.prepare('SELECT state_json, saved_at FROM room_state WHERE room_id = ?').get(roomId);
    if (!row) return null;
    try {
      const state = JSON.parse(row.state_json);
      // The next save must not make a title younger than it is.
      for (const track of tracksOf(state)) track.fetched_at = fetchedAt(track, row.saved_at);
      return state;
    } catch (e) {
      return null;
    }
  },

  deleteRoomState: (roomId) => {
    db.prepare('DELETE FROM room_state WHERE room_id = ?').run(roomId);
  },

  // Atomic room checkpoint: save state + update activity in one transaction
  saveRoomStateAndActivity: (roomId, state, knownVideos) => {
    const transaction = db.transaction(() => {
      const changed = module.exports.saveRoomState(roomId, state, knownVideos);
      // Paused with songs in the queue, a room is in use as well.
      if (changed || state.queue?.length > 0) module.exports.updateRoomActivity(roomId);
    });
    transaction();
  },

  cleanupRoomHistory: () => {
    // No-op: room_history stores room-video associations (application data),
    // not cached YouTube metadata. TOS compliance is handled by
    // cleanupStaleVideoMetadata which clears the videos table fields.
    // CASCADE deletion handles cleanup when rooms are deleted.
    return 0;
  },

  // YouTube API TOS: clear stale metadata but preserve video IDs for Auto-DJ history references
  cleanupStaleVideoMetadata: () => {
    const threshold = Math.floor(Date.now() / 1000) - (28 * 24 * 60 * 60);
    const result = db.prepare(`
      UPDATE videos
      SET title = NULL, artist = NULL, thumbnail = NULL,
          duration = NULL, category_id = NULL, language = NULL
      WHERE fetched_at < ? AND title IS NOT NULL
    `).run(threshold);
    logger.info(`[DB Cleanup] Cleared metadata from ${result.changes} stale video entries.`);
    return result.changes;
  },

  // The saved states of the rooms: their titles (YouTube API TOS) and the
  // suggestions that waited too long (GDPR). See cleanup-helpers.js.
  cleanupRoomStates: () => {
    const cleaned = cleanRoomStates(db);
    if (cleaned > 0) {
      logger.info(`[DB Cleanup] Cleaned up ${cleaned} room state(s).`);
    }
    return cleaned;
  },

  cleanupSearchCache: () => {
    const threshold = Math.floor(Date.now() / 1000) - (28 * 24 * 60 * 60);
    const result = db.prepare('DELETE FROM search_cache WHERE created_at < ?').run(threshold);
    logger.info(`[DB Cleanup] Removed ${result.changes} stale search cache entries.`);
    return result.changes;
  },

  cleanupRelatedVideosCache: () => {
    const threshold = Math.floor(Date.now() / 1000) - (28 * 24 * 60 * 60);
    const result = db.prepare('DELETE FROM related_videos_cache WHERE fetched_at < ?').run(threshold);
    logger.info(`[DB Cleanup] Removed ${result.changes} stale related videos cache entries.`);
    return result.changes;
  },

  // YouTube API TOS: lobby_preview embeds cached metadata (title/artist/
  // thumbnail) for the lobby cards. LIST_ROOMS already stops *showing*
  // previews of rooms dormant for 28+ days — delete them too, so the cached
  // data doesn't outlive its display window in rooms that are never reloaded.
  // The title may be older than that: a preview tells when it was fetched.
  cleanupStaleLobbyPreviews: () => {
    const threshold = Math.floor(Date.now() / 1000) - (28 * 24 * 60 * 60);
    const result = db.prepare(`
      UPDATE rooms SET lobby_preview = NULL
      WHERE lobby_preview IS NOT NULL
        AND COALESCE(json_extract(lobby_preview, '$.fetched_at'), last_active_at, 0) < ?
    `).run(threshold);
    if (result.changes > 0) {
      logger.info(`[DB Cleanup] Cleared ${result.changes} stale lobby preview(s).`);
    }
    return result.changes;
  },

  cleanupEmptyRooms: () => {
    const deleted = db.transaction(() => deleteEmptyRooms(db, Math.floor(Date.now() / 1000))).immediate();
    if (deleted > 0) {
      logger.info(`[DB Cleanup] Deleted ${deleted} empty channels older than 7 days.`);
    }
    return deleted;
  },

  // ---- Moderation (migration 013, rules in moderation.js) ----

  // A report keeps the reporter only as this hash: the same person gives the
  // same value, so a repeat counts once and distinct reporters can be counted,
  // and account deletion can find their reports. It does not say who it is.
  reporterKey: (id) => crypto.createHmac('sha256', getReportKeySecret()).update(String(id)).digest('base64url'),

  // The pseudonym of a person (P-…) in what the operator sees, the same in
  // reports and bans; not the id, and not linkable to a reporter's R-….
  personTag: (userId) => tag('P', 'person-tag', userId),

  // Files a report, or finds the open one this reporter already filed about
  // the same target. Within 30 days after the operator dismissed this
  // reporter's report about the same target, a new one for the same reason is
  // taken like a repeat and not stored (quiet); another reason goes through.
  // Returns { id, duplicate, quiet, full }.
  // The caps (moderation.js REPORT_CAPS) bound what stays open; `full` names
  // the one that kept the report out: 'reporter' (this person's open reports),
  // and for guests and new accounts 'target' (enough of them name this target
  // for this reason, whoever sent them) or 'unverified' (all their open
  // reports together). The cap per target leaves out reports about a deleted
  // account (expires_at): they do not count against its next account.
  insertReport: (report, { perReporter = Infinity, perTargetAndReason = Infinity, unverified = Infinity } = {}) => {
    const count = (where, ...args) => db.prepare(`SELECT COUNT(*) AS n FROM reports WHERE status = 'open' AND ${where}`).get(...args).n;
    const refused = (full) => ({ id: null, duplicate: false, quiet: false, full });
    const tx = db.transaction(() => {
      const existing = db.prepare(
        "SELECT id FROM reports WHERE reporter = ? AND target_key = ? AND status = 'open' AND expires_at IS NULL",
      ).get(report.reporter, report.target_key);
      if (existing) return { id: existing.id, duplicate: true, quiet: false, full: null };
      const quiet = db.prepare(
        'SELECT 1 FROM report_dismissals WHERE reporter = ? AND target_key = ? AND reason = ? AND until > unixepoch()',
      ).get(report.reporter, report.target_key, report.reason);
      if (quiet) return { id: null, duplicate: true, quiet: true, full: null };
      if (count('reporter = ?', report.reporter) >= perReporter) return refused('reporter');
      if (!report.reporter_established) {
        if (count('target_key = ? AND reason = ? AND expires_at IS NULL', report.target_key, report.reason) >= perTargetAndReason) return refused('target');
        if (count('reporter_established = 0') >= unverified) return refused('unverified');
      }
      const info = db.prepare(`
        INSERT INTO reports (kind, reason, note, target_key, room_id, room_name, video_id, video_title,
          target_user, target_name, reporter, reporter_is_guest, reporter_established)
        VALUES (@kind, @reason, @note, @target_key, @room_id, @room_name, @video_id, @video_title,
          @target_user, @target_name, @reporter, @reporter_is_guest, @reporter_established)
      `).run({
        note: null, room_id: null, room_name: null, video_id: null, video_title: null,
        target_user: null, target_name: null, reporter_is_guest: 0, reporter_established: 0, ...report,
      });
      return { id: Number(info.lastInsertRowid), duplicate: false, quiet: false, full: null };
    });
    return tx.immediate();
  },

  // Open reports about one target, and how many different people filed them.
  openReportCount: (targetKey) => db.prepare(`
    SELECT COUNT(*) AS reports, COUNT(DISTINCT reporter) AS reporters
    FROM reports WHERE target_key = ? AND status = 'open'
  `).get(targetKey),

  // Open channel reports that can take a channel out of the lobby: those of
  // accounts that were at least 7 days old when they reported. Not those of an
  // account whose report about the same channel, whatever the reason, or whose
  // reports about `maxDismissed` channels were dismissed in the last 30 days.
  // Oldest first.
  openLobbyReports: (maxDismissed = Infinity) => db.prepare(`
    SELECT r.room_id, r.reporter, r.created_at FROM reports r
    WHERE r.status = 'open' AND r.kind = 'room' AND r.room_id IS NOT NULL AND r.reporter_established = 1
      AND NOT EXISTS (
        SELECT 1 FROM report_dismissals d
        WHERE d.reporter = r.reporter AND d.target_key = r.target_key AND d.until > unixepoch()
      )
      AND (
        SELECT COUNT(*) FROM report_dismissals d
        WHERE d.reporter = r.reporter AND substr(d.target_key, 1, 5) = 'room:' AND d.until > unixepoch()
      ) < ?
    ORDER BY r.created_at ASC, r.id ASC
  `).all(maxDismissed),

  // A page of reports. Open ones: first those of accounts at least a week old,
  // which a flood of guests cannot push out of sight, then the others, each
  // oldest first.
  listReports: ({ status = 'open', limit = 50, offset = 0 } = {}) => {
    const cap = Math.max(1, Math.min(200, limit | 0 || 50));
    const skip = Math.max(0, offset | 0);
    if (status === 'all') {
      return db.prepare(`SELECT ${REPORT_COLUMNS} FROM reports ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`).all(cap, skip).map(reportView);
    }
    const order = status === 'open' ? 'reporter_established DESC, created_at ASC, id ASC' : 'created_at ASC, id ASC';
    return db.prepare(`SELECT ${REPORT_COLUMNS} FROM reports WHERE status = ? ORDER BY ${order} LIMIT ? OFFSET ?`).all(status, cap, skip).map(reportView);
  },

  // How many reports there are in a status (or 'all'), and how many of those
  // came from guests and accounts younger than a week.
  countReports: (status = 'open') => db.prepare(`
    SELECT COUNT(*) AS total, COALESCE(SUM(reporter_established = 0), 0) AS unverified
    FROM reports WHERE @status = 'all' OR status = @status
  `).get({ status }),

  getReport: (id) => reportView(db.prepare(`SELECT ${REPORT_COLUMNS} FROM reports WHERE id = ?`).get(id)),

  // The reported account is deleted. Decided reports about it go at once. The
  // open ones wait for the operator, who can still ban the identity behind the
  // account, and go when they are decided (resolveReports) or at their date.
  // Returns { decided, kept, until }: how many went, how many are still there
  // (also from an earlier deletion), and when the last of them goes.
  keepOpenReportsAbout: (userId) => {
    const decided = db.prepare("DELETE FROM reports WHERE target_user = ? AND status != 'open'").run(userId).changes;
    db.prepare('UPDATE reports SET expires_at = unixepoch() + ? WHERE target_user = ? AND expires_at IS NULL')
      .run(MODERATION_RETENTION_DAYS.deletedTarget * DAY_S, userId);
    const { kept, until } = db.prepare('SELECT COUNT(*) AS kept, MAX(expires_at) AS until FROM reports WHERE target_user = ?').get(userId);
    return { decided, kept, until };
  },

  // The pseudonyms of the people with an open report on a target.
  openReporterTags: (targetKey) => db.prepare(
    "SELECT DISTINCT reporter FROM reports WHERE target_key = ? AND status = 'open' ORDER BY reporter",
  ).all(targetKey).map((r) => tag('R', 'reporter-tag', r.reporter)),

  // Decides one report, or with scope 'target' every open report about the
  // same target at once. Returns how many reports it closed. A report about a
  // deleted account goes with its decision: the review it waited for is over,
  // and nothing about the account stays.
  resolveReports: ({ id, status, resolution = null, scope = 'target' }) => {
    const report = db.prepare(`
      SELECT target_key, kind != 'person' AND NOT EXISTS (SELECT 1 FROM rooms WHERE rooms.id = room_id) AS channel_gone
      FROM reports WHERE id = ?
    `).get(id);
    if (!report) return 0;
    const now = Math.floor(Date.now() / 1000);
    const tx = db.transaction(() => {
      const gone = scope === 'target'
        ? db.prepare("DELETE FROM reports WHERE expires_at IS NOT NULL AND target_key = ? AND (status = 'open' OR id = ?)").run(report.target_key, id).changes
        : db.prepare('DELETE FROM reports WHERE expires_at IS NOT NULL AND id = ?').run(id).changes;
      // A dismissal keeps its reporters from raising the same target for the
      // same reason again for a while (insertReport). In a channel that is
      // gone nobody can, and its id, which has its name in it, stays out.
      if (status === 'dismissed' && !report.channel_gone) {
        const dismissed = scope === 'target'
          ? db.prepare("SELECT DISTINCT reporter, reason FROM reports WHERE target_key = ? AND (status = 'open' OR id = ?)").all(report.target_key, id)
          : db.prepare('SELECT reporter, reason FROM reports WHERE id = ?').all(id);
        const quiet = db.prepare(`
          INSERT INTO report_dismissals (reporter, target_key, reason, until) VALUES (?, ?, ?, ?)
          ON CONFLICT(reporter, target_key, reason) DO UPDATE SET until = MAX(until, excluded.until)
        `);
        for (const { reporter, reason } of dismissed) quiet.run(reporter, report.target_key, reason, now + MODERATION_RETENTION_DAYS.dismissal * DAY_S);
      }
      let changes = gone;
      if (scope === 'target') {
        changes += db.prepare(`
          UPDATE reports SET status = ?, resolution = ?, resolved_at = ?
          WHERE target_key = ? AND status = 'open' AND id != ?
        `).run(status, resolution, now, report.target_key, id).changes;
      }
      changes += db.prepare('UPDATE reports SET status = ?, resolution = ?, resolved_at = ? WHERE id = ?')
        .run(status, resolution, now, id).changes;
      return changes;
    });
    return tx();
  },

  // Closes every open report of guests and accounts younger than a week at
  // once, for after a flood. No quiet times: they would keep honest reporters
  // among them from raising the same thing again. Returns how many it closed.
  dismissUnverifiedReports: (resolution = null) => {
    const tx = db.transaction(() => {
      const gone = db.prepare("DELETE FROM reports WHERE status = 'open' AND reporter_established = 0 AND expires_at IS NOT NULL").run().changes;
      return gone + db.prepare(`
        UPDATE reports SET status = 'dismissed', resolution = ?, resolved_at = unixepoch()
        WHERE status = 'open' AND reporter_established = 0
      `).run(resolution).changes;
    });
    return tx();
  },

  listBans: () => db.prepare('SELECT user_id, reason, report_id, created_at FROM user_bans ORDER BY created_at DESC').all(),
  getBan: (userId) => db.prepare('SELECT user_id, reason, report_id, created_at FROM user_bans WHERE user_id = ?').get(userId),
  addBan: (userId, { reason = null, reportId = null } = {}) => db.prepare(`
    INSERT INTO user_bans (user_id, reason, report_id) VALUES (?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET reason = excluded.reason, report_id = excluded.report_id
  `).run(userId, reason, reportId).changes,
  // Lifting a ban also lifts the marker a deleted account of the same
  // identity left behind; otherwise the next sign-in would ban again.
  removeBan: (userId) => {
    const tx = db.transaction(() => {
      const lifted = db.prepare('DELETE FROM user_bans WHERE user_id = ?').run(userId).changes;
      const dropMarker = db.prepare('DELETE FROM ban_markers WHERE identity_hash = ?');
      const markers = module.exports.identitiesOf(userId)
        .reduce((n, { provider, subject }) => n + dropMarker.run(module.exports.banMarkerKey(provider, subject)).changes, 0);
      return lifted + markers;
    });
    return tx();
  },

  // The sign-in identities of an account, as { provider, subject }. Every
  // lookup of who an account is at sign-in goes through here (ban markers,
  // and the block and removal markers). On this branch an account's id is its
  // Google subject; a guest ('guest:…') and the system user have none.
  identitiesOf: (userId) => {
    const id = String(userId || '');
    if (!id || id.startsWith('guest:') || id === 'system') return [];
    return [{ provider: 'google', subject: id }];
  },

  // Ban markers (migration 013): a ban that outlives account deletion, kept as
  // a keyed hash of provider and account subject. Kept until the operator
  // lifts it, at most BAN_MARKER_DAYS after the deletion (deletedAt, seconds).
  banMarkerKey: (provider, subject) => module.exports.reporterKey(`ban:${provider}:${subject}`),
  addBanMarker: (provider, subject, reason = null, deletedAt = Math.floor(Date.now() / 1000)) => db.prepare(`
    INSERT INTO ban_markers (identity_hash, reason, expires_at) VALUES (?, ?, ?)
    ON CONFLICT(identity_hash) DO UPDATE SET
      reason = COALESCE(excluded.reason, reason), expires_at = MAX(expires_at, excluded.expires_at)
  `).run(module.exports.banMarkerKey(provider, subject), reason, deletedAt + BAN_MARKER_DAYS * DAY_S).changes,
  // Whether a ban waits for the next account of this one's sign-in identity.
  hasBanMarker: (userId) => {
    const live = db.prepare('SELECT 1 FROM ban_markers WHERE identity_hash = ? AND expires_at > unixepoch()');
    return module.exports.identitiesOf(userId)
      .some(({ provider, subject }) => !!live.get(module.exports.banMarkerKey(provider, subject)));
  },
  // Bans a person whose account is gone, from an open report about them: with
  // the marker a ban would have left at the deletion, so that the account id
  // is not stored again. It ends two years after the deletion, whose time the
  // date of those reports tells. Returns when, or null when no open report is
  // about a deleted account with this id.
  banDeletedAccount: (userId, reason = null) => {
    const identities = module.exports.identitiesOf(userId);
    const { until } = db.prepare('SELECT MAX(expires_at) AS until FROM reports WHERE target_user = ?').get(userId);
    if (!identities.length || !until) return null;
    const deletedAt = Math.min(Math.floor(Date.now() / 1000), until - MODERATION_RETENTION_DAYS.deletedTarget * DAY_S);
    for (const { provider, subject } of identities) module.exports.addBanMarker(provider, subject, reason, deletedAt);
    return deletedAt + BAN_MARKER_DAYS * DAY_S;
  },
  // Bans the account again when its sign-in identity left a live marker.
  // Returns true when it did.
  applyBanMarker: (provider, subject, userId) => {
    const marker = db.prepare('SELECT reason FROM ban_markers WHERE identity_hash = ? AND expires_at > unixepoch()')
      .get(module.exports.banMarkerKey(provider, subject));
    if (!marker) return false;
    db.prepare(`
      INSERT INTO user_bans (user_id, reason, report_id) VALUES (?, ?, NULL)
      ON CONFLICT(user_id) DO NOTHING
    `).run(userId, marker.reason);
    return true;
  },
  listBanMarkers: () => db.prepare('SELECT identity_hash, reason, created_at, expires_at FROM ban_markers ORDER BY created_at DESC').all(),
  removeBanMarker: (identityHash) => db.prepare('DELETE FROM ban_markers WHERE identity_hash = ?').run(identityHash).changes,

  // Blocks and removals others set against a person whose account goes, kept
  // as a keyed hash of each of its sign-in identities and no name, for at most
  // BAN_MARKER_DAYS. A guest id has no sign-in identity and leaves none.
  // Returns { blockMarkers, removalMarkers }.
  keepMarkersOf: (userId) => {
    const kept = { blockMarkers: 0, removalMarkers: 0 };
    const identities = module.exports.identitiesOf(userId);
    if (!identities.length) return kept;
    // Only blockers and channels that still exist: a marker goes with them. It
    // takes over the time of the block or removal, which is what they see in
    // their list if the person comes back, not the time of the deletion.
    const blockers = db.prepare(
      'SELECT b.blocker_id, b.created_at FROM user_blocks b JOIN users u ON u.id = b.blocker_id WHERE b.blocked_id = ?',
    ).all(userId);
    const rooms = db.prepare(
      'SELECT m.room_id, m.created_at FROM room_removals m JOIN rooms r ON r.id = m.room_id WHERE m.user_id = ?',
    ).all(userId);
    const ttl = BAN_MARKER_DAYS * DAY_S;
    const addBlock = db.prepare(`
      INSERT INTO block_markers (identity_hash, blocker_id, created_at, expires_at) VALUES (?, ?, ?, unixepoch() + ?)
      ON CONFLICT(identity_hash, blocker_id) DO UPDATE SET expires_at = MAX(expires_at, excluded.expires_at)
    `);
    const addRemoval = db.prepare(`
      INSERT INTO removal_markers (identity_hash, room_id, created_at, expires_at) VALUES (?, ?, ?, unixepoch() + ?)
      ON CONFLICT(identity_hash, room_id) DO UPDATE SET expires_at = MAX(expires_at, excluded.expires_at)
    `);
    for (const { provider, subject } of identities) {
      const hash = module.exports.banMarkerKey(provider, subject);
      for (const b of blockers) kept.blockMarkers += addBlock.run(hash, b.blocker_id, b.created_at, ttl).changes;
      for (const r of rooms) kept.removalMarkers += addRemoval.run(hash, r.room_id, r.created_at, ttl).changes;
    }
    return kept;
  },

  // Moderation rows about accounts and channels that no longer exist: what
  // their deletion by a version without this code left behind (a rollback past
  // migration 013, see DEPLOYMENT.md). Run at start and daily. Guest ids and
  // the Auto-DJ never have a users row and are left alone. As at deletion, a
  // ban, and blocks and removals against the account, stay as markers first;
  // reports filed by it, decided ones about it, its blocks both ways, its
  // removals and quiet times go, and open reports about it wait until they are
  // decided, at most 30 days. Reports filed in a channel that is gone no
  // longer name it. Returns counts; logs counts only.
  purgeOrphanedModeration: () => {
    const tx = db.transaction(() => {
      const ids = db.prepare(`
        SELECT id FROM (
          SELECT target_user AS id FROM reports WHERE target_user IS NOT NULL AND expires_at IS NULL
          UNION SELECT user_id FROM user_bans
          UNION SELECT blocked_id FROM user_blocks
          UNION SELECT blocker_id FROM user_blocks
          UNION SELECT user_id FROM room_removals
          UNION SELECT substr(target_key, 8) FROM report_dismissals WHERE substr(target_key, 1, 7) = 'person:'
        )
        WHERE substr(id, 1, 6) != 'guest:' AND id != 'system' AND id NOT IN (SELECT id FROM users)
      `).all().map((r) => r.id);
      const rooms = db.prepare(`
        SELECT DISTINCT room_id AS id FROM reports
        WHERE room_id IS NOT NULL AND kind != 'room' AND room_id NOT IN (SELECT id FROM rooms)
      `).all().map((r) => r.id);
      const counts = {
        accounts: ids.length, rooms: rooms.length, reports: 0, reportsDecided: 0, reportsKept: 0, dismissals: 0, bans: 0, banMarkers: 0,
        blocks: 0, blockMarkers: 0, removals: 0, removalMarkers: 0,
      };
      for (const id of ids) {
        const ban = module.exports.getBan(id);
        if (ban) {
          for (const { provider, subject } of module.exports.identitiesOf(id)) {
            counts.banMarkers += module.exports.addBanMarker(provider, subject, ban.reason);
          }
        }
        const kept = module.exports.keepMarkersOf(id);
        counts.blockMarkers += kept.blockMarkers;
        counts.removalMarkers += kept.removalMarkers;
        const key = module.exports.reporterKey(id);
        counts.reports += db.prepare('DELETE FROM reports WHERE reporter = ?').run(key).changes;
        const about = module.exports.keepOpenReportsAbout(id);
        counts.reportsDecided += about.decided;
        counts.reportsKept += about.kept;
        counts.dismissals += db.prepare('DELETE FROM report_dismissals WHERE reporter = ? OR target_key = ?').run(key, `person:${id}`).changes;
        counts.bans += db.prepare('DELETE FROM user_bans WHERE user_id = ?').run(id).changes;
        counts.blocks += db.prepare('DELETE FROM user_blocks WHERE blocked_id = ? OR blocker_id = ?').run(id, id).changes;
        counts.removals += db.prepare('DELETE FROM room_removals WHERE user_id = ?').run(id).changes;
      }
      for (const id of rooms) counts.dismissals += forgetRoomInModeration(db, id);
      return counts;
    });
    const counts = tx.immediate();
    if (counts.accounts || counts.rooms) {
      logger.info(`[Moderation] Cleared what ${counts.accounts} deleted account(s) left behind, and the names of ${counts.rooms} deleted channel(s) - reports by them: ${counts.reports}, decided reports about them: ${counts.reportsDecided}, open reports kept until decided: ${counts.reportsKept}, bans: ${counts.bans} (markers: ${counts.banMarkers}), blocks: ${counts.blocks} (markers: ${counts.blockMarkers}), removals: ${counts.removals} (markers: ${counts.removalMarkers}), quiet times: ${counts.dismissals}.`);
    }
    return counts;
  },

  // At sign-in: the blocks and removals the identity's earlier account was
  // under apply to this account too. The markers turn back into rows and go.
  // A row keeps the time of its marker and has '' for the name (null is an
  // account that shows none): the blocker and the owner hear neither the
  // person's new name nor when they came back. Returns { blockers, rooms }
  // (ids).
  applyIdentityMarkers: (provider, subject, userId) => {
    const hash = module.exports.banMarkerKey(provider, subject);
    const tx = db.transaction(() => {
      const blocks = db.prepare(
        'SELECT blocker_id, created_at FROM block_markers WHERE identity_hash = ? AND expires_at > unixepoch() AND blocker_id != ?',
      ).all(hash, userId);
      const removals = db.prepare(`
        SELECT m.room_id, m.created_at FROM removal_markers m JOIN rooms r ON r.id = m.room_id
        WHERE m.identity_hash = ? AND m.expires_at > unixepoch() AND r.owner_id IS NOT ?
      `).all(hash, userId);
      const block = db.prepare(`
        INSERT INTO user_blocks (blocker_id, blocked_id, blocked_name, created_at) VALUES (?, ?, '', ?)
        ON CONFLICT(blocker_id, blocked_id) DO NOTHING
      `);
      for (const b of blocks) block.run(b.blocker_id, userId, b.created_at);
      const remove = db.prepare(`
        INSERT INTO room_removals (room_id, user_id, label, created_at) VALUES (?, ?, '', ?)
        ON CONFLICT(room_id, user_id) DO NOTHING
      `);
      for (const r of removals) remove.run(r.room_id, userId, r.created_at);
      db.prepare('DELETE FROM block_markers WHERE identity_hash = ?').run(hash);
      db.prepare('DELETE FROM removal_markers WHERE identity_hash = ?').run(hash);
      return { blockers: blocks.map((b) => b.blocker_id), rooms: removals.map((r) => r.room_id) };
    });
    return tx.immediate();
  },
  // Channels whose owner is banned: they leave the lobby with their owner.
  roomsOfBannedOwners: () => db.prepare(
    'SELECT id FROM rooms WHERE owner_id IN (SELECT user_id FROM user_bans)',
  ).all().map(r => r.id),

  listBlocks: (blockerId) => db.prepare(
    'SELECT blocked_id, blocked_name, created_at FROM user_blocks WHERE blocker_id = ? ORDER BY created_at DESC',
  ).all(blockerId),
  addBlock: (blockerId, blockedId, name = null) => db.prepare(`
    INSERT INTO user_blocks (blocker_id, blocked_id, blocked_name) VALUES (?, ?, ?)
    ON CONFLICT(blocker_id, blocked_id) DO UPDATE SET blocked_name = excluded.blocked_name
  `).run(blockerId, blockedId, name).changes,
  // A block a device brings along at sign-in (moderation.syncBlocks). An
  // account that is gone leaves neither its id nor a name here: the block
  // becomes a marker of its sign-in identities at once, as the deletion made
  // of the blocks stored then (keepMarkersOf). Returns { blocks, markers }.
  importBlock: (blockerId, blockedId, name = null) => {
    const id = String(blockedId || '');
    if (!id) return { blocks: 0, markers: 0 };
    if (id.startsWith('guest:') || db.prepare('SELECT 1 FROM users WHERE id = ?').get(id)) {
      return { blocks: module.exports.addBlock(blockerId, id, name), markers: 0 };
    }
    const addMarker = db.prepare(`
      INSERT INTO block_markers (identity_hash, blocker_id, expires_at) VALUES (?, ?, unixepoch() + ?)
      ON CONFLICT(identity_hash, blocker_id) DO UPDATE SET expires_at = MAX(expires_at, excluded.expires_at)
    `);
    let markers = 0;
    for (const { provider, subject } of module.exports.identitiesOf(id)) {
      markers += addMarker.run(module.exports.banMarkerKey(provider, subject), blockerId, BAN_MARKER_DAYS * DAY_S).changes;
    }
    return { blocks: 0, markers };
  },
  removeBlock: (blockerId, blockedId) => db.prepare(
    'DELETE FROM user_blocks WHERE blocker_id = ? AND blocked_id = ?',
  ).run(blockerId, blockedId).changes,

  addRoomRemoval: (roomId, userId, label = null) => db.prepare(`
    INSERT INTO room_removals (room_id, user_id, label) VALUES (?, ?, ?)
    ON CONFLICT(room_id, user_id) DO UPDATE SET label = excluded.label
  `).run(roomId, userId, label).changes,
  isRemovedFromRoom: (roomId, userId) => !!db.prepare(
    'SELECT 1 FROM room_removals WHERE room_id = ? AND user_id = ?',
  ).get(roomId, userId),
  // user_id is for the server, to tell a guest from an account; the owner's
  // list shows names only.
  listRoomRemovals: (roomId) => db.prepare(
    'SELECT id, user_id, label, created_at FROM room_removals WHERE room_id = ? ORDER BY created_at DESC, id DESC',
  ).all(roomId),
  deleteRoomRemoval: (roomId, removalId) => db.prepare(
    'DELETE FROM room_removals WHERE room_id = ? AND id = ?',
  ).run(roomId, removalId).changes,

  acceptTerms: (userId, version) => {
    db.prepare('UPDATE users SET terms_version = ?, terms_accepted_at = unixepoch() WHERE id = ?').run(version, userId);
    return module.exports.getUser(userId);
  },

  cleanupModerationData: () => {
    const removed = purgeModerationData(db);
    logger.info(`[DB Cleanup] Moderation retention - decided reports: ${removed.decided}, stale open reports: ${removed.open}, reports about deleted accounts: ${removed.deletedTargets}, guest bans: ${removed.guestBans}, expired ban markers: ${removed.banMarkers}, expired block markers: ${removed.blockMarkers}, expired removal markers: ${removed.removalMarkers}, ended dismissal quiet times: ${removed.dismissals}.`);
    return removed;
  },

  // Atomic daily cleanup: batch the cleanup operations in one transaction. Not
  // the room states, which take long (cleanup-helpers.js).
  runDailyCleanup: () => {
    const transaction = db.transaction(() => {
      module.exports.cleanupExpiredSessions();
      module.exports.cleanupStaleVideoMetadata();
      module.exports.cleanupSearchCache();
      module.exports.cleanupRelatedVideosCache();
      module.exports.cleanupStaleLobbyPreviews();
      module.exports.cleanupEmptyRooms();
      module.exports.cleanupModerationData();
    });
    transaction();
    module.exports.cleanupRoomStates();
  }
};
