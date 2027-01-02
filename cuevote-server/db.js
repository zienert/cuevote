// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
const crypto = require('crypto');
const fs = require('fs');
const Database = require('better-sqlite3');
const logger = require('./logger');
const {
  METADATA_DAYS, MAX_METADATA_AGE_S,
  tracksOf, fetchedAt, withoutTitle, cleanState, cleanRoomStates, storePlayedVideo, scrubUserFromState, purgeParticipantsFromState,
  videosInState, takeVideosOutOfState,
  forgetRoomInModeration, deleteRooms, deleteEmptyRooms, CLEAR_PAST_PROGRAMME_DATA_SQL, purgeModerationData, MODERATION_RETENTION_DAYS, purgeConsents,
} = require('./cleanup-helpers');
const { keptSettings } = require('./room-settings');
const { KEY_NAME: REPORT_KEY, pseudonym, addressHash } = require('./pseudonyms');
const db = new Database('cuevote.db'); // Creates the file if missing

// Enable WAL mode for better concurrency
db.pragma('journal_mode = WAL');

// Names, e-mail addresses and session tokens are in here: only the account the
// server runs as may read them. SQLite gives new files beside it the same mode.
for (const file of ['cuevote.db', 'cuevote.db-wal', 'cuevote.db-shm']) {
  try {
    if (fs.existsSync(file)) fs.chmodSync(file, 0o600);
  } catch (err) {
    logger.warn(`[DB] Could not limit ${file} to its owner: ${err.message}`);
  }
}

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

// What the operator blocked everywhere, for every look at a video.
const { blocked } = require('./video-rules');
for (const id of db.prepare('SELECT id FROM blocked_videos').pluck().all()) blocked.add(id);

// These channels have just lost videos that are gone or may not play here. One
// that has none left notes why its library is empty (migrations/019).
function noteLostLibraries(roomIds) {
  const note = db.prepare(`
    UPDATE rooms SET library_lost = 1
    WHERE id = ? AND NOT EXISTS (SELECT 1 FROM room_history WHERE room_id = rooms.id)
  `);
  for (const roomId of roomIds) note.run(roomId);
}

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
  db.prepare('INSERT OR IGNORE INTO server_config (key, value) VALUES (?, ?)').run(REPORT_KEY, generated);
  reportKeySecret = db.prepare('SELECT value FROM server_config WHERE key = ?').get(REPORT_KEY).value;
  return reportKeySecret;
}

// An account without a usable email address (see signInWithIdentity) gets one
// under a reserved name that no mail can reach (RFC 2606).
const PLACEHOLDER_EMAIL_DOMAIN = '@no-email.cuevote.invalid';
function placeholderEmail(provider, subject) {
  return `${provider}-${crypto.createHash('sha256').update(String(subject)).digest('hex').slice(0, 32)}${PLACEHOLDER_EMAIL_DOMAIN}`;
}

const REPORT_COLUMNS = `id, kind, reason, note, target_key, room_id, room_name, video_id, video_title,
  target_user, target_name, reporter, reporter_is_guest, status, resolution, created_at, resolved_at, expires_at`;

const tag = (prefix, value) => pseudonym(getReportKeySecret(), prefix, value);

// A report as the operator sees it: the reporter as a pseudonym (R-…) that
// stays the same across reports, never their hash; the person it is about
// also as a pseudonym (P-…), for tools that do not show ids.
function reportView(row) {
  if (!row) return row;
  const { reporter, ...rest } = row;
  return {
    ...rest,
    reporter_tag: tag('R', reporter),
    target_tag: row.target_user ? tag('P', row.target_user) : null,
  };
}

module.exports = {
  getUser: (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id),
  getUserByEmail: (email) => db.prepare('SELECT * FROM users WHERE email = ?').get(email),
  // We write to the address of an account, and at Google or Apple it can change
  // or pass on to somebody else. It belongs to the one who signed in with it
  // last: an account that had it before gets its own when its owner signs in
  // again. Without an `email` the account gets the `placeholder`: the column is
  // required. An `unconfirmed` address is one the provider does not vouch for.
  // It is not stored, takes nothing from another account, and an account that
  // still holds it from before loses it.
  upsertUser: db.transaction(({ email, unconfirmed = null, placeholder, ...user }) => {
    if (email) {
      db.prepare(`
        UPDATE users SET email = id || '@moved.invalid'
        WHERE lower(email) = lower(@email) AND id <> @id
      `).run({ email, id: user.id });
    }
    db.prepare(`
      INSERT INTO users (id, email, name, picture)
      VALUES (@id, @email, @name, @picture)
      ON CONFLICT(id) DO UPDATE SET
        name = @name,
        picture = @picture,
        email = CASE WHEN @confirmed = 1 OR lower(email) = lower(@unconfirmed) THEN @email ELSE email END
    `).run({ ...user, email: email || placeholder || placeholderEmail('google', user.id), unconfirmed, confirmed: email ? 1 : 0 });
    return db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
  }),
  // An address the server made up, because the account has none of its own (no
  // confirmed one, or its last one belongs to another account by now). `.invalid`
  // is reserved (RFC 2606): no mail can reach it, and nobody may write to one.
  isPlaceholderEmail: (email) => typeof email === 'string' && email.endsWith('.invalid'),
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

  // Sign-in through a provider identity (migration 014): the account the
  // identity opens, created on first use, plus a new session, in one
  // transaction. Every identity has an account of its own: an address never
  // joins an identity to an existing account, because an address can change
  // hands (a recycled mailbox, an expired domain) and would then open someone
  // else's account. `identity`:
  //   provider, subject: 'google' or 'apple' and the provider's account id
  //   email: the address the provider reports, if any
  //   emailVerified: the provider vouches for the address. Without that it
  //     could be somebody else's: it is not stored, not looked up, and an
  //     account that still holds it from before loses it
  //   name, picture: shown in channels; Apple sends a name only once
  //   newUserId: the id of an account created for this identity
  // Returns the user row and how it was found: 'identity', 'legacy' (a Google
  // account from before migration 014, whose id is the Google subject) or
  // 'created'.
  signInWithIdentity: (identity, sessionToken, expiresAt) => {
    const transaction = db.transaction(() => {
      const { provider, subject } = identity;
      const name = typeof identity.name === 'string' && identity.name.trim() ? identity.name.trim().slice(0, 100) : null;
      const picture = typeof identity.picture === 'string' ? identity.picture : null;
      const reported = typeof identity.email === 'string' && identity.email.trim() ? identity.email.trim() : null;
      const email = identity.emailVerified ? reported : null;
      const link = (userId) => db.prepare('INSERT INTO user_identities (provider, subject, user_id) VALUES (?, ?, ?)').run(provider, subject, userId);

      let how = 'identity';
      let userId = db.prepare('SELECT user_id FROM user_identities WHERE provider = ? AND subject = ?').get(provider, subject)?.user_id;
      if (userId && !module.exports.getUser(userId)) {
        // The account went without its identity (a users row deleted with
        // foreign keys off): the row goes, its Apple token into the revocation
        // queue (trigger), and the sign-in opens an account as if new.
        db.prepare('DELETE FROM user_identities WHERE provider = ? AND subject = ?').run(provider, subject);
        userId = undefined;
      }
      if (!userId && provider === 'google' && module.exports.getUser(subject)) {
        how = 'legacy';
        userId = subject;
        link(userId);
      }
      if (!userId) {
        how = 'created';
        userId = identity.newUserId;
      }
      // Google's name and picture follow the account. Apple sends a name only
      // the first time, and no picture.
      const held = module.exports.getUser(userId);
      const fromGoogle = provider === 'google';
      module.exports.upsertUser({
        id: userId,
        email,
        unconfirmed: email ? null : reported,
        placeholder: placeholderEmail(provider, subject),
        name: (fromGoogle ? name ?? held?.name : held?.name || name) ?? null,
        picture: (fromGoogle ? picture ?? held?.picture : held?.picture) ?? '',
      });
      if (how === 'created') link(userId);
      // The address the provider reports now, as a keyed hash: it finds this
      // account also when another one has signed in with the address since
      // (scripts/operator.js account).
      if (email) {
        db.prepare('UPDATE user_identities SET email_hash = ? WHERE provider = ? AND subject = ?')
          .run(module.exports.emailHash(email), provider, subject);
      } else if (reported) {
        db.prepare('UPDATE user_identities SET email_hash = NULL WHERE provider = ? AND subject = ? AND email_hash = ?')
          .run(provider, subject, module.exports.emailHash(reported));
      }
      // Apple: a private relay address forwards mail until Apple says it does
      // not (email-disabled); another address has no relay state.
      if (provider === 'apple' && email) {
        db.prepare(`UPDATE user_identities SET relay_email = CASE WHEN ? THEN COALESCE(relay_email, 'enabled') ELSE NULL END
          WHERE provider = 'apple' AND subject = ?`).run(identity.isPrivateEmail ? 1 : 0, subject);
      }
      db.prepare('UPDATE user_identities SET signed_in_at = unixepoch() WHERE provider = ? AND subject = ?').run(provider, subject);
      module.exports.createSession(sessionToken, userId, expiresAt);
      return { user: module.exports.getUser(userId), how };
    });
    return transaction.immediate();
  },

  // One sign-in identity: { user_id, created_at, signed_in_at, relay_email },
  // or undefined.
  getIdentity: (provider, subject) => db.prepare(
    'SELECT user_id, created_at, signed_in_at, relay_email FROM user_identities WHERE provider = ? AND subject = ?',
  ).get(provider, subject),

  // Apple's consent-revoked: the person stopped using Sign in with Apple with
  // CueVote. Every session of the account ends and the refresh token goes
  // (Apple ended it; nothing to revoke); the account stays. An AI assistant
  // connected before gets no session any more either (consentEndedAt).
  // Returns how many sessions ended.
  endAppleConsent: (subject, userId) => db.transaction(() => {
    db.prepare("UPDATE user_identities SET refresh_token = NULL, consent_ended_at = unixepoch() WHERE provider = 'apple' AND subject = ?").run(subject);
    return db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId).changes;
  })(),

  // When that last happened to an account (seconds), or null.
  consentEndedAt: (userId) => db.prepare(
    'SELECT MAX(consent_ended_at) FROM user_identities WHERE user_id = ?',
  ).pluck().get(userId),

  // Apple's email-enabled and email-disabled: 'enabled' or 'disabled'.
  setAppleRelayEmail: (subject, state) => db.prepare(
    "UPDATE user_identities SET relay_email = ? WHERE provider = 'apple' AND subject = ?",
  ).run(state, subject).changes,

  // A keyed hash of an address, trimmed and in lower case (migration 014,
  // user_identities.email_hash). Keyed like the reporter keys. The key sits in
  // the same database (server_config), so whoever has a full copy of the
  // database can still test addresses against it; the hash only keeps the
  // address itself out of this table.
  emailHash: (email) => addressHash(getReportKeySecret(), email),

  // At start: identities without an address hash get the one of their
  // account's own address, never of a placeholder. Covers identities from
  // before the hash (the Google accounts migration 014 found). Logs counts only.
  fillIdentityEmailHashes: () => {
    const rows = db.prepare(`
      SELECT i.provider, i.subject, u.email FROM user_identities i JOIN users u ON u.id = i.user_id
      WHERE i.email_hash IS NULL AND u.email IS NOT NULL AND trim(u.email) <> ''
    `).all().filter((row) => !module.exports.isPlaceholderEmail(row.email));
    const update = db.prepare('UPDATE user_identities SET email_hash = ? WHERE provider = ? AND subject = ? AND email_hash IS NULL');
    const filled = db.transaction(() => rows.reduce(
      (n, row) => n + update.run(module.exports.emailHash(row.email), row.provider, row.subject).changes, 0,
    ))();
    if (filled) logger.info(`[Accounts] Stored the address hash of ${filled} sign-in identit${filled === 1 ? 'y' : 'ies'} from their account.`);
    return filled;
  },

  // Sign in with Apple takes each nonce once, until its token can no longer be
  // valid (apple-sign-in.js). On disk, so a restart does not let the same
  // token in again. False when the nonce was taken before.
  takeAppleNonce: (hash, expiresAt, now = Math.floor(Date.now() / 1000)) => db.transaction(() => {
    db.prepare('DELETE FROM apple_nonces WHERE expires_at <= ?').run(now);
    return db.prepare('INSERT OR IGNORE INTO apple_nonces (hash, expires_at) VALUES (?, ?)').run(hash, expiresAt).changes === 1;
  })(),

  // Whether a nonce hash is taken and still counts (takeAppleNonce).
  appleNonceTaken: (hash, now = Math.floor(Date.now() / 1000)) => !!db.prepare(
    'SELECT 1 FROM apple_nonces WHERE hash = ? AND expires_at > ?',
  ).get(hash, now),

  // Returns how many identities took it: 0 when the identity is gone.
  setIdentityRefreshToken: (provider, subject, encrypted) => db.prepare(
    'UPDATE user_identities SET refresh_token = ? WHERE provider = ? AND subject = ?',
  ).run(encrypted, provider, subject).changes,

  // The Apple identities of an account, as { subject, hasToken }: whether a
  // refresh token is stored to revoke when the account goes. An 'apple:'
  // account without identity rows names its subject in its id (identitiesOf).
  appleIdentitiesOf: (userId) => {
    const rows = db.prepare(
      "SELECT subject, refresh_token IS NOT NULL AS stored FROM user_identities WHERE user_id = ? AND provider = 'apple'",
    ).all(userId);
    if (rows.length) return rows.map((row) => ({ subject: row.subject, hasToken: row.stored === 1 }));
    return module.exports.identitiesOf(userId)
      .filter((identity) => identity.provider === 'apple')
      .map((identity) => ({ subject: identity.subject, hasToken: false }));
  },

  // Refresh tokens of deleted accounts waiting to be revoked at Apple
  // (apple_revocations, migration 014; apple-sign-in.js processRevocations).
  // An identity row that goes queues its token by itself (trigger); this is
  // for a token that arrives after its identity went.
  queueAppleRevocation: (encrypted) => db.prepare('INSERT INTO apple_revocations (token) VALUES (?)').run(encrypted).changes,
  // Queued entries due by `dueBy` (seconds), oldest first, after `afterId`.
  listAppleRevocations: ({ dueBy, afterId = 0, limit = 20 }) => db.prepare(
    'SELECT id, token, attempts, created_at FROM apple_revocations WHERE id > ? AND next_attempt_at <= ? ORDER BY id LIMIT ?',
  ).all(afterId, dueBy, limit),
  deleteAppleRevocation: (id) => db.prepare('DELETE FROM apple_revocations WHERE id = ?').run(id).changes,
  postponeAppleRevocation: (id, attempts, nextAttemptAt) => db.prepare(
    'UPDATE apple_revocations SET attempts = ?, next_attempt_at = ? WHERE id = ?',
  ).run(attempts, nextAttemptAt, id).changes,
  // How many wait, and when the next one is due (seconds), or null.
  appleRevocationQueue: () => db.prepare(
    'SELECT COUNT(*) AS waiting, MIN(next_attempt_at) AS nextAt FROM apple_revocations',
  ).get(),
  // Gives up on entries queued before `cutoff` (seconds); returns how many.
  dropAppleRevocationsBefore: (cutoff) => db.prepare('DELETE FROM apple_revocations WHERE created_at < ?').run(cutoff).changes,

  // Every stored Apple refresh token, encrypted, for a key change
  // (apple-sign-in.js reencryptStoredTokens): { kind, id, token }, where kind
  // 'identity' has id = the identity's subject and 'queue' the queue entry's id.
  listStoredAppleTokens: () => [
    ...db.prepare(
      "SELECT 'identity' AS kind, subject AS id, refresh_token AS token FROM user_identities WHERE provider = 'apple' AND refresh_token IS NOT NULL",
    ).all(),
    ...db.prepare("SELECT 'queue' AS kind, id, token FROM apple_revocations").all(),
  ],
  // Puts `next` in the place of a token listStoredAppleTokens gave, if it is
  // still there unchanged; returns 1 when it was replaced.
  replaceStoredAppleToken: ({ kind, id, token }, next) => (kind === 'identity'
    ? db.prepare("UPDATE user_identities SET refresh_token = ? WHERE provider = 'apple' AND subject = ? AND refresh_token = ?").run(next, id, token).changes
    : db.prepare('UPDATE apple_revocations SET token = ? WHERE id = ? AND token = ?').run(next, id, token).changes),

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
  // older goes in with its date (storePlayedVideo). What the operator blocked
  // gets none: the daily renewal still asks about it where a library has it.
  upsertVideo: (video) => {
    const stmt = db.prepare(`
      INSERT INTO videos (id, title, artist, thumbnail, duration, category_id, language, fetched_at, checked)
      VALUES (@id, @title, @artist, @thumbnail, @duration, @category_id, @language, unixepoch(), 1)
      ON CONFLICT(id) DO UPDATE SET
        title = @title,
        artist = @artist,
        thumbnail = @thumbnail,
        duration = @duration,
        category_id = @category_id,
        language = @language,
        fetched_at = unixepoch(),
        checked = 1,
        unavailable_since = NULL
    `);
    stmt.run(blocked.has(video.id) ? withoutTitle(video) : video);
  },
  upsertVideos: (videos) => {
    db.transaction(() => videos.forEach(module.exports.upsertVideo))();
  },
  getVideo: (id) => {
    return db.prepare('SELECT * FROM videos WHERE id = ?').get(id);
  },
  // The operator blocks a video or song everywhere (video-rules.js). Again, for
  // another reason: the date stays. The lobby forgets it as the last track of
  // a channel that sleeps; the channels leave it out themselves (Room.js). Its
  // title waits for the clean-up: the mail about the block names it
  // (operator.js).
  blockVideo: (id, reason) => {
    db.transaction(() => {
      db.prepare('INSERT INTO blocked_videos (id, reason) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET reason = excluded.reason').run(id, reason);
      db.prepare(`
        UPDATE rooms SET lobby_preview = NULL
        WHERE lobby_preview IS NOT NULL
          AND id IN (SELECT room_id FROM room_state
                     WHERE CASE WHEN json_valid(state_json) THEN json_extract(state_json, '$.currentTrack.videoId') END = ?)
      `).run(id);
    })();
    blocked.add(id);
  },
  // Whether it was blocked. Of some song the search cache may say that there is
  // no other version (Room.findOtherVersion) only because this one was blocked:
  // those are looked for again.
  unblockVideo: (id) => {
    const lifted = db.prepare('DELETE FROM blocked_videos WHERE id = ?').run(id).changes > 0;
    blocked.delete(id);
    if (lifted) db.prepare("DELETE FROM search_cache WHERE term = 'https://www.youtube.com/watch?v=' || video_id").run();
    return lifted;
  },
  listBlockedVideos: () => db.prepare('SELECT id, reason, created_at FROM blocked_videos ORDER BY created_at DESC, id').all(),
  // YouTube just said that the video may not play here (video-rules.js) or is
  // gone: whoever suggests it next asks again.
  refuseVideo: (id) => {
    db.prepare('UPDATE videos SET checked = 0 WHERE id = ?').run(id);
  },
  // Those of `ids` that nobody asked YouTube about lately (MAX_METADATA_AGE_S)
  // with its rules in mind (migrations/015).
  uncheckedVideos: (ids) => {
    const checked = db.prepare('SELECT 1 FROM videos WHERE id = ? AND checked = 1').pluck();
    return ids.filter((id) => !checked.get(id));
  },
  // The videos that YouTube confirmed last, at most `count` and none of `ids`:
  // a question about `ids` names them as well (youtube-witnesses.js).
  lastConfirmedVideos: (ids, count) => db.prepare(`
    SELECT id FROM videos
    WHERE checked = 1 AND id NOT LIKE 'am:%' AND id NOT IN (SELECT value FROM json_each(?))
    ORDER BY fetched_at DESC LIMIT ?
  `).pluck().all(JSON.stringify(ids), count),
  // The first hit for these words, kept as long as anything from YouTube, or
  // for fewer days: the cleanup goes by its age. It has a row in the videos
  // table from now on, without a title until YouTube was asked about it.
  cacheSearchTerm: (term, videoId, days = METADATA_DAYS) => {
    db.prepare('INSERT OR IGNORE INTO videos (id) VALUES (?)').run(videoId);
    db.prepare(`
      INSERT INTO search_cache (term, video_id, created_at)
      VALUES (?, ?, unixepoch() - ?)
      ON CONFLICT(term) DO UPDATE SET
        video_id = excluded.video_id,
        created_at = excluded.created_at
    `).run(term, videoId, (METADATA_DAYS - days) * 24 * 60 * 60);
  },
  forgetSearchTerm: (term) => {
    db.prepare('DELETE FROM search_cache WHERE term = ?').run(term);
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
  // The list without some of its videos. It is no younger for that.
  trimRelatedVideos: (sourceVideoId, relatedVideos) => {
    db.prepare('UPDATE related_videos_cache SET data = ? WHERE source_video_id = ?').run(JSON.stringify(relatedVideos), sourceVideoId);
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

  // ---- The daily renewal of the stored videos (youtube-renewal.js) ----

  // Every video and song that may play again: in a library, as what a search
  // found, or in a saved channel (videosInState). Channel by channel, so that
  // no more than one state is in memory.
  storedVideoIds: () => {
    const ids = new Set(db.prepare('SELECT video_id FROM room_history UNION SELECT video_id FROM search_cache').pluck().all());
    const state = db.prepare('SELECT state_json FROM room_state WHERE room_id = ?').pluck();
    for (const roomId of db.prepare('SELECT room_id FROM room_state').pluck().all()) {
      for (const id of videosInState(state.get(roomId))) ids.add(id);
    }
    return [...ids];
  },
  // Deletes the rows of the videos table that are not among `ids` and too old
  // to keep. The worker may add a song to a library in between: the first two
  // conditions see it, and the foreign keys hold.
  deleteUnusedVideos: (ids) => db.prepare(`
    DELETE FROM videos
    WHERE fetched_at < ?
      AND NOT EXISTS (SELECT 1 FROM room_history WHERE video_id = videos.id)
      AND NOT EXISTS (SELECT 1 FROM search_cache WHERE video_id = videos.id)
      AND id NOT IN (SELECT value FROM json_each(?))
  `).run(Math.floor(Date.now() / 1000) - MAX_METADATA_AGE_S, JSON.stringify(ids)).changes,
  // Those of `ids` that YouTube has to be asked about, the oldest first: it
  // last told about them before `before` (unix seconds), or never, or not
  // whether they may play here. Also those with a picture from before CueVote
  // took the one in the shape of the video (thumbnailOf): it is 4:3.
  videosToRenew: (ids, before) => db.prepare(`
    SELECT stored.value FROM json_each(?) AS stored LEFT JOIN videos AS v ON v.id = stored.value
    WHERE v.id IS NULL OR v.checked = 0 OR v.fetched_at < ?
      OR v.thumbnail LIKE '%/hqdefault%' OR v.thumbnail LIKE '%/default%'
    ORDER BY COALESCE(v.fetched_at, 0)
  `).pluck().all(JSON.stringify(ids), before),
  // YouTube does not have these videos today, or they may not play here. From
  // now on nobody plays them without asking it again. Returns those of which it
  // said so at `before` (unix seconds) or earlier as well.
  noteUnavailable: (ids, before) => {
    const note = db.prepare(`
      INSERT INTO videos (id, checked, unavailable_since) VALUES (?, 0, unixepoch())
      ON CONFLICT(id) DO UPDATE SET checked = 0, unavailable_since = COALESCE(unavailable_since, unixepoch())
      RETURNING unavailable_since
    `).pluck();
    return db.transaction(() => ids.filter((id) => note.get(id) <= before))();
  },
  // Videos leave the libraries and the saved channels: the `gone` ones, which
  // leave the searches and the videos table as well, and the `refused` ones,
  // which may not play here any more (refuseVideo). Not the saved states of the
  // channels in `loadedRoomIds`: what these have in memory counts, and they get
  // the same news (Room.takeRenewal). The lobby forgets a video as the last
  // track of a channel that sleeps.
  removeVideos: ({ gone, refused }, loadedRoomIds) => {
    const leaving = new Set([...gone, ...refused]);
    if (leaving.size === 0) return;
    db.transaction(() => {
      const fromLibraries = db.prepare('DELETE FROM room_history WHERE video_id = ? RETURNING room_id').pluck();
      const fromSearches = db.prepare('DELETE FROM search_cache WHERE video_id = ?');
      const fromVideos = db.prepare('DELETE FROM videos WHERE id = ?');
      noteLostLibraries(new Set([...leaving].flatMap((id) => fromLibraries.all(id))));
      for (const id of refused) module.exports.refuseVideo(id);
      for (const id of gone) {
        fromSearches.run(id);
        fromVideos.run(id);
      }
      const state = db.prepare('SELECT state_json FROM room_state WHERE room_id = ?').pluck();
      const update = db.prepare('UPDATE room_state SET state_json = ? WHERE room_id = ?');
      for (const roomId of db.prepare('SELECT room_id FROM room_state').pluck().all()) {
        if (loadedRoomIds.has(roomId)) continue;
        const { json, changed, trackLeft } = takeVideosOutOfState(state.get(roomId), leaving);
        if (changed) update.run(json, roomId);
        if (trackLeft) module.exports.updateLobbyPreview(roomId, null);
      }
    }).immediate();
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

      // Sign-in identities (migration 014). An Apple refresh token goes into
      // apple_revocations with its row (trigger), and apple-sign-in.js
      // revokes it at Apple.
      const appleTokens = db.prepare(
        "SELECT COUNT(*) AS n FROM user_identities WHERE user_id = ? AND provider = 'apple' AND refresh_token IS NOT NULL",
      ).get(userId).n;
      db.prepare('DELETE FROM user_identities WHERE user_id = ?').run(userId);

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

      logger.info(`[DB DELETE] Result - Sessions: ${s1.changes}, Rooms: ${own.rooms}, Users(ID): ${u1.changes}, Users(Email cleanup): ${u2.changes}, Room states scrubbed: ${st}, Reports: ${mod.reports}, Decided reports about them: ${mod.reportsDecided}, Open reports kept until decided: ${mod.reportsKept}, Blocks: ${mod.blocks}, Bans: ${mod.bans}, Ban markers: ${mod.banMarkers}, Removals: ${mod.removals}, Dismissal quiet times: ${mod.dismissals}, Block markers kept: ${mod.blockMarkers}, Removal markers kept: ${mod.removalMarkers}, Own block markers: ${mod.ownBlockMarkers}, Apple tokens queued for revocation: ${appleTokens}`);
      deleted = {
        user: u1.changes > 0,
        users: u1.changes + u2.changes,
        sessions: s1.changes,
        rooms: own.rooms,
        roomStates: st,
        ...mod,
        appleTokens,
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

  // The saved states and the programmes that name a video.
  savedStatesWith: (videoId) => db.prepare(
    'SELECT room_id, state_json FROM room_state WHERE instr(state_json, ?) > 0 AND json_valid(state_json)',
  ).all(videoId).map((row) => ({ roomId: row.room_id, state: JSON.parse(row.state_json) })),
  savedProgrammesWith: (videoId) => db.prepare(`
    SELECT p.*, r.owner_id FROM room_programmes p JOIN rooms r ON r.id = p.room_id WHERE instr(p.items_json, ?) > 0
  `).all(videoId),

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
        SELECT v.id, v.title, v.artist, v.thumbnail, v.duration, v.category_id, v.language, v.fetched_at, h.played_at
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

  // The owner takes a video out of the library by hand.
  removeFromRoomHistory: (roomId, videoId) => {
    db.prepare('DELETE FROM room_history WHERE room_id = ? AND video_id = ?').run(roomId, videoId);
  },

  // The library loses videos that are gone or may not play here. A channel that
  // has none left for that reason is no empty one (noteLostLibraries).
  loseFromRoomHistory: (roomId, videoIds) => {
    db.transaction(() => {
      const remove = db.prepare('DELETE FROM room_history WHERE room_id = ? AND video_id = ?');
      const lost = videoIds.filter((id) => remove.run(roomId, id).changes > 0);
      if (lost.length > 0) noteLostLibraries([roomId]);
    })();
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
      nextTrackWaits: state.nextTrackWaits || false,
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

  // A room's programme (migrations/012): one list block, or undefined.
  getRoomProgramme: (roomId) => db.prepare('SELECT * FROM room_programmes WHERE room_id = ?').get(roomId),

  saveRoomProgramme: (row) => {
    db.prepare(`
      INSERT INTO room_programmes (room_id, id, title, starts_at, items_json, lengths_json, ended_at, region, updated_at)
      VALUES (@room_id, @id, @title, @starts_at, @items_json, @lengths_json, @ended_at, @region, unixepoch())
      ON CONFLICT(room_id) DO UPDATE SET
        id = excluded.id,
        title = excluded.title,
        starts_at = excluded.starts_at,
        items_json = excluded.items_json,
        lengths_json = excluded.lengths_json,
        ended_at = excluded.ended_at,
        region = excluded.region,
        updated_at = unixepoch()
    `).run(row);
  },

  deleteRoomProgramme: (roomId) => db.prepare('DELETE FROM room_programmes WHERE room_id = ?').run(roomId),

  // A block's lengths are fixed when it starts, and an entry without an end
  // runs as long as YouTube says the video is (YouTube API TOS); the region
  // is the country of the host's connection. Both go MAX_METADATA_AGE_S after
  // the start; the block is long over by then.
  cleanupPastProgrammes: () => {
    const threshold = Date.now() - MAX_METADATA_AGE_S * 1000;
    const result = db.prepare(CLEAR_PAST_PROGRAMME_DATA_SQL).run(threshold);
    if (result.changes > 0) {
      logger.info(`[DB Cleanup] Cleared the lengths and countries of ${result.changes} past programme(s).`);
    }
    return result.changes;
  },

  cleanupRoomHistory: () => {
    // No-op: room_history stores room-video associations (application data),
    // not cached YouTube metadata. TOS compliance is handled by
    // cleanupStaleVideoMetadata which clears the videos table fields, and by
    // the daily renewal (youtube-renewal.js), which takes out what is gone.
    // CASCADE deletion handles cleanup when rooms are deleted.
    return 0;
  },

  // YouTube API TOS: clear stale metadata. The video IDs stay for the
  // libraries that name them, and YouTube is asked about them again
  // (youtube-renewal.js).
  cleanupStaleVideoMetadata: () => {
    const threshold = Math.floor(Date.now() / 1000) - MAX_METADATA_AGE_S;
    const result = db.prepare(`
      UPDATE videos
      SET title = NULL, artist = NULL, thumbnail = NULL,
          duration = NULL, category_id = NULL, language = NULL, checked = 0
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
    const threshold = Math.floor(Date.now() / 1000) - MAX_METADATA_AGE_S;
    const result = db.prepare('DELETE FROM search_cache WHERE created_at < ?').run(threshold);
    logger.info(`[DB Cleanup] Removed ${result.changes} stale search cache entries.`);
    return result.changes;
  },

  cleanupRelatedVideosCache: () => {
    const threshold = Math.floor(Date.now() / 1000) - MAX_METADATA_AGE_S;
    const result = db.prepare('DELETE FROM related_videos_cache WHERE fetched_at < ?').run(threshold);
    logger.info(`[DB Cleanup] Removed ${result.changes} stale related videos cache entries.`);
    return result.changes;
  },

  // YouTube API TOS: lobby_preview embeds cached metadata (title/artist/
  // thumbnail) for the lobby cards. LIST_ROOMS already stops *showing* those of
  // rooms dormant for MAX_METADATA_AGE_S — delete them too, so the cached data
  // doesn't outlive its display window in rooms that are never reloaded.
  // The title may be older than that: a preview tells when it was fetched.
  // A room with a password shows none (Room.hidesTrackInLobby), so one from
  // before that rule goes at once.
  cleanupStaleLobbyPreviews: () => {
    const threshold = Math.floor(Date.now() / 1000) - MAX_METADATA_AGE_S;
    const result = db.prepare(`
      UPDATE rooms SET lobby_preview = NULL
      WHERE lobby_preview IS NOT NULL
        AND (password <> '' OR COALESCE(json_extract(lobby_preview, '$.fetched_at'), last_active_at, 0) < ?)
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
  personTag: (userId) => tag('P', userId),

  // The ids behind a person's pseudonym: accounts, and whom a report or a ban
  // is about (a guest, or an account that was deleted since). A pseudonym is
  // short, so there could be two: act only when there is one.
  idsByPersonTag: (personTag) => db.prepare(`
    SELECT id FROM users UNION SELECT user_id FROM user_bans
    UNION SELECT target_user FROM reports WHERE target_user IS NOT NULL
  `).pluck().all().filter((id) => tag('P', id) === personTag),

  // Files a report, or finds the open one this reporter already filed about
  // the same target. Within 30 days after the operator dismissed this
  // reporter's report about the same target, a new one for the same reason is
  // taken like a repeat and not stored (quiet); another reason goes through.
  // With the reason `replacing`, a new report takes the place of the open one
  // that has another: the row gets what was reported now and keeps its time,
  // so that the 72 hours of a channel out of the lobby do not start again, and
  // its note when there is no new one.
  // An open report from before `countsFrom` (unix seconds) counts no more
  // toward the lobby. A new one takes its place, too, and that counts from now.
  // The reason `replacing` stays.
  // Returns { id, duplicate, quiet, replaced, full }; `replaced` is the reason
  // the row had. The caps (moderation.js REPORT_CAPS) bound what stays open;
  // `full` names the one that kept the report out: 'reporter' (this person's
  // open reports) or 'unverified' (those of all guests and new accounts).
  insertReport: (report, { perReporter = Infinity, unverified = Infinity, replacing = null, countsFrom = 0 } = {}) => {
    const count = (where, ...args) => db.prepare(`SELECT COUNT(*) AS n FROM reports WHERE status = 'open' AND ${where}`).get(...args).n;
    const answer = (over) => ({ id: null, duplicate: false, quiet: false, replaced: null, full: null, ...over });
    const row = {
      note: null, room_id: null, room_name: null, video_id: null, video_title: null, video_title_at: null,
      target_user: null, target_name: null, reporter_is_guest: 0, reporter_established: 0, ...report,
    };
    const tx = db.transaction(() => {
      const existing = db.prepare(
        "SELECT id, reason, created_at FROM reports WHERE reporter = ? AND target_key = ? AND status = 'open' AND expires_at IS NULL",
      ).get(row.reporter, row.target_key);
      const countsNoMore = !!existing && existing.created_at < countsFrom;
      if (existing && !countsNoMore && (row.reason !== replacing || existing.reason === replacing)) return answer({ id: existing.id, duplicate: true });
      const quiet = db.prepare(
        'SELECT 1 FROM report_dismissals WHERE reporter = ? AND target_key = ? AND reason = ? AND until > unixepoch()',
      ).get(row.reporter, row.target_key, row.reason);
      if (quiet) return answer({ duplicate: true, quiet: true });
      if (existing) {
        const reason = existing.reason === replacing ? replacing : row.reason;
        db.prepare(`
          UPDATE reports SET reason = @reason, note = COALESCE(@note, note), room_id = @room_id, room_name = @room_name,
            video_id = @video_id, video_title = @video_title, video_title_at = @video_title_at,
            target_user = @target_user, target_name = @target_name, reporter_established = @reporter_established,
            created_at = CASE WHEN @countsNoMore THEN unixepoch() ELSE created_at END
          WHERE reporter = @reporter AND target_key = @target_key AND status = 'open' AND expires_at IS NULL
        `).run({ ...row, reason, countsNoMore: countsNoMore ? 1 : 0 });
        return answer({ id: existing.id, replaced: existing.reason === reason ? null : existing.reason });
      }
      if (count('reporter = ?', row.reporter) >= perReporter) return answer({ full: 'reporter' });
      if (!row.reporter_established && count('reporter_established = 0') >= unverified) return answer({ full: 'unverified' });
      const info = db.prepare(`
        INSERT INTO reports (kind, reason, note, target_key, room_id, room_name, video_id, video_title, video_title_at,
          target_user, target_name, reporter, reporter_is_guest, reporter_established)
        VALUES (@kind, @reason, @note, @target_key, @room_id, @room_name, @video_id, @video_title, @video_title_at,
          @target_user, @target_name, @reporter, @reporter_is_guest, @reporter_established)
      `).run(row);
      return answer({ id: Number(info.lastInsertRowid) });
    });
    return tx.immediate();
  },

  // Open reports about one target, and how many different people filed them.
  openReportCount: (targetKey) => db.prepare(`
    SELECT COUNT(*) AS reports, COUNT(DISTINCT reporter) AS reporters
    FROM reports WHERE target_key = ? AND status = 'open'
  `).get(targetKey),

  // Open channel reports that can take a channel out of the lobby: those of
  // accounts that were at least 7 days old when they reported, and of whose
  // reports in the last 30 days none about the same channel was dismissed,
  // whatever the reason, and fewer than `maxDismissed` about any channel.
  // Oldest first.
  openLobbyReports: (maxDismissed = Infinity) => db.prepare(`
    SELECT r.room_id, r.reporter, r.reason, r.created_at FROM reports r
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

  // The accounts that a report names as having added a video.
  accountsReportedWith: (videoId) => db.prepare(
    'SELECT DISTINCT target_user FROM reports WHERE video_id = ? AND target_user IN (SELECT id FROM users)',
  ).pluck().all(videoId),

  // The pseudonyms of the people with an open report on a target.
  openReporterTags: (targetKey) => db.prepare(
    "SELECT DISTINCT reporter FROM reports WHERE target_key = ? AND status = 'open' ORDER BY reporter",
  ).all(targetKey).map((r) => tag('R', r.reporter)),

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

  // The sign-in identities of an account, as { provider, subject } (migration
  // 014). Every lookup of who an account is at sign-in goes through here (ban
  // markers, and the block and removal markers). An account that has not
  // signed in since 014 has no rows yet; its id names the identity: the Google
  // subject, or 'apple:' plus Apple's. A guest ('guest:…') and the system user
  // have none.
  identitiesOf: (userId) => {
    const rows = db.prepare('SELECT provider, subject FROM user_identities WHERE user_id = ?').all(userId);
    if (rows.length) return rows;
    const id = String(userId || '');
    if (!id || id.startsWith('guest:') || id === 'system') return [];
    if (id.startsWith('apple:')) return [{ provider: 'apple', subject: id.slice('apple:'.length) }];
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

  // At start, after purgeOrphanedModeration (whose markers still read these
  // rows): sign-in identities whose account is gone, as a users row deleted
  // with foreign keys off leaves them. Their Apple refresh tokens go into the
  // revocation queue first (trigger, migration 014). Also the used Apple
  // nonces that can no longer matter. Logs counts only.
  purgeOrphanedIdentities: () => {
    const tx = db.transaction(() => {
      const orphaned = "user_id NOT IN (SELECT id FROM users)";
      const appleTokens = db.prepare(
        `SELECT COUNT(*) AS n FROM user_identities WHERE ${orphaned} AND provider = 'apple' AND refresh_token IS NOT NULL`,
      ).get().n;
      const identities = db.prepare(`DELETE FROM user_identities WHERE ${orphaned}`).run().changes;
      const nonces = db.prepare('DELETE FROM apple_nonces WHERE expires_at <= unixepoch()').run().changes;
      return { identities, appleTokens, nonces };
    });
    const counts = tx.immediate();
    if (counts.identities) {
      logger.info(`[Accounts] Removed ${counts.identities} sign-in identit${counts.identities === 1 ? 'y' : 'ies'} of deleted accounts; Apple tokens queued for revocation: ${counts.appleTokens}.`);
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
  roomIdsOfOwner: (userId) => db.prepare('SELECT id FROM rooms WHERE owner_id = ?').all(userId).map(r => r.id),
  // Channels whose owner is banned: they leave the lobby with their owner.
  roomsOfBannedOwners: () => db.prepare(
    'SELECT id FROM rooms WHERE owner_id IN (SELECT user_id FROM user_bans)',
  ).all().map(r => r.id),

  // The operator's decision about one channel (migration 017): out of the
  // lobby, or closed for everybody. Without a reason it is taken back. Made a
  // second time, it takes the new reason and keeps the date, since when it
  // holds. Returns what holds now, or null when there is no such channel.
  setRoomUnlisted: (roomId, reason = null) => db.prepare(`
    UPDATE rooms SET unlisted_reason = @reason,
      unlisted_at = CASE WHEN @reason IS NULL THEN NULL ELSE COALESCE(unlisted_at, unixepoch()) END
    WHERE id = @roomId RETURNING unlisted_reason AS reason, unlisted_at AS at
  `).get({ roomId, reason }) || null,
  setRoomClosed: (roomId, reason = null) => db.prepare(`
    UPDATE rooms SET closed_reason = @reason,
      closed_at = CASE WHEN @reason IS NULL THEN NULL ELSE COALESCE(closed_at, unixepoch()) END
    WHERE id = @roomId RETURNING closed_reason AS reason, closed_at AS at
  `).get({ roomId, reason }) || null,
  isRoomClosed: (roomId) => !!db.prepare('SELECT 1 FROM rooms WHERE id = ? AND closed_at IS NOT NULL').get(roomId),
  roomsTakenOut: () => db.prepare(
    'SELECT id FROM rooms WHERE unlisted_at IS NOT NULL OR closed_at IS NOT NULL',
  ).all().map(r => r.id),
  // When reports last took a channel out of the lobby, until when, and since
  // when they counted (roomId -> { since, until, from }, in seconds).
  roomsHidByReports: () => new Map(db.prepare(
    'SELECT id, reports_hid_at AS since, reports_hid_until AS until, reports_count_from AS "from" FROM rooms WHERE reports_hid_at IS NOT NULL',
  ).all().map(({ id, since, until, from }) => [id, { since, until, from }])),
  noteHidByReports: (roomId, { since, until, from }) => db.prepare(
    'UPDATE rooms SET reports_hid_at = ?, reports_hid_until = ?, reports_count_from = ? WHERE id = ?',
  ).run(since, until, from, roomId).changes,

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

  // Proof that a browser allowed YouTube or Apple, and withdrew that again
  // (migration 020). How long ago is what the browser says, and its clock may
  // have jumped in between, as a TV's does once it is online: nobody agreed
  // before these texts were there, or withdrew before they agreed.
  keepConsent: ({ id, to, version, givenAgo, withdrawnAgo }) => {
    const now = Math.floor(Date.now() / 1000);
    const givenAt = now - givenAgo >= Date.parse(version) / 1000 - DAY_S ? now - givenAgo : now;
    db.prepare('INSERT INTO consents (id, given_to, texts_version, given_at) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO NOTHING')
      .run(id, to, version, givenAt);
    if (withdrawnAgo === undefined) return;
    db.prepare('UPDATE consents SET withdrawn_at = MAX(given_at, ?) WHERE id = ? AND withdrawn_at IS NULL').run(now - withdrawnAgo, id);
  },

  cleanupConsents: () => {
    logger.info(`[DB Cleanup] Removed ${purgeConsents(db)} old proofs of a consent.`);
  },

  cleanupModerationData: () => {
    const removed = purgeModerationData(db);
    logger.info(`[DB Cleanup] Moderation retention - decided reports: ${removed.decided}, stale open reports: ${removed.open}, reports about deleted accounts: ${removed.deletedTargets}, guest bans: ${removed.guestBans}, expired ban markers: ${removed.banMarkers}, expired block markers: ${removed.blockMarkers}, expired removal markers: ${removed.removalMarkers}, ended dismissal quiet times: ${removed.dismissals}, old video titles in reports: ${removed.titles}.`);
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
      module.exports.cleanupPastProgrammes();
      module.exports.cleanupEmptyRooms();
      module.exports.cleanupModerationData();
      module.exports.cleanupConsents();
    });
    transaction();
    module.exports.cleanupRoomStates();
  }
};
