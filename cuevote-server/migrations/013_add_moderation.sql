-- User-content safety: reports, operator bans, blocks, removals from a channel,
-- and which version of the terms a signed-in person accepted. moderation.js
-- holds the rules; retention is in cleanup-helpers.js (purgeModerationData).

-- A report about a channel, a queue entry or a person. The snapshot columns keep
-- what was reported as it was, for the operator's decision. The reporter is kept
-- only as a keyed hash (db.reporterKey): enough to count a repeat once and to
-- count distinct reporters, not enough to say who reported.
CREATE TABLE reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('room', 'track', 'person')),
  -- 'mature' (a channel that should carry an 18+ mark) is not in use yet:
  -- server and app neither take nor show it. The list cannot grow later
  -- without building the table anew.
  reason TEXT NOT NULL CHECK (reason IN ('illegal', 'hateful', 'sexual', 'violent', 'harassment', 'spam', 'other', 'mature')),
  note TEXT,
  target_key TEXT NOT NULL,
  room_id TEXT,
  room_name TEXT,
  video_id TEXT,
  -- The title, and when YouTube or Apple gave it (as videos.fetched_at). It goes
  -- when it is too old to keep, whatever the report's status; the id stays.
  video_title TEXT,
  video_title_at INTEGER,
  target_user TEXT,
  target_name TEXT,
  reporter TEXT NOT NULL,
  reporter_is_guest INTEGER NOT NULL DEFAULT 0,
  -- 1 when a signed-in account at least 7 days old filed it. Only these count
  -- toward taking a channel out of the lobby.
  reporter_established INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'dismissed')),
  resolution TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  resolved_at INTEGER,
  -- Set on an open report when the reported account is deleted: the report goes
  -- when the operator decides it, or at this time (at most 30 days later).
  expires_at INTEGER
);
-- One open report per reporter and target: a repeat counts once. A report about
-- a deleted account does not stand in the way of one about its next account.
CREATE UNIQUE INDEX idx_reports_open_once ON reports(reporter, target_key)
  WHERE status = 'open' AND expires_at IS NULL;
CREATE INDEX idx_reports_status_created ON reports(status, created_at);
CREATE INDEX idx_reports_target_key ON reports(target_key, status);
CREATE INDEX idx_reports_target_user ON reports(target_user);
CREATE INDEX idx_reports_reporter ON reports(reporter);
CREATE INDEX idx_reports_room ON reports(room_id);

-- After the operator dismisses reports, their reporters cannot raise the same
-- target for the same reason again at once: such a report of theirs is
-- taken like a repeat and not counted until `until` (30 days). A report with
-- another reason goes through, but takes no channel out of the lobby until
-- then (db.openLobbyReports). Keyed like reports.reporter; kept apart from
-- reports, whose retention is separate.
CREATE TABLE report_dismissals (
  reporter TEXT NOT NULL,
  target_key TEXT NOT NULL,
  reason TEXT NOT NULL,
  until INTEGER NOT NULL,
  PRIMARY KEY (reporter, target_key, reason)
);
CREATE INDEX idx_report_dismissals_until ON report_dismissals(until);
CREATE INDEX idx_report_dismissals_target ON report_dismissals(target_key);

-- People the operator has shut out of taking part: an account id (Google
-- subject) or a guest id ('guest:…').
CREATE TABLE user_bans (
  user_id TEXT PRIMARY KEY,
  reason TEXT,
  report_id INTEGER,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

-- A ban that outlives the deletion of the banned account. Only a keyed hash of
-- the sign-in identity (db.banMarkerKey) is kept, so a new account of the same
-- identity is banned again at sign-in. The operator can lift it; it expires two
-- years after the account was deleted.
CREATE TABLE ban_markers (
  identity_hash TEXT PRIMARY KEY,
  reason TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  expires_at INTEGER NOT NULL
);

-- Whom a signed-in person has blocked. Guests keep their blocks on their own
-- device. The name is the one the blocker saw, for their own list; '' for
-- somebody who deleted their account since and came back (block_markers).
CREATE TABLE user_blocks (
  blocker_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_id TEXT NOT NULL,
  blocked_name TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (blocker_id, blocked_id)
);
CREATE INDEX idx_user_blocks_blocked ON user_blocks(blocked_id);

-- People a channel's owner has removed and keeps out. Gone with the channel.
-- The label is the name as in user_blocks.
CREATE TABLE room_removals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  label TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE (room_id, user_id)
);
CREATE INDEX idx_room_removals_user ON room_removals(user_id);

-- Blocks and removals others set against a person who deleted their account.
-- Kept like ban_markers, as a keyed hash of the sign-in identity
-- (db.banMarkerKey) and no name, so the next account of that identity is
-- blocked or kept out again at sign-in. They go with the blocker's account or
-- the channel, when they apply again, and two years after the deletion.
-- created_at is when the person was blocked or removed.
CREATE TABLE block_markers (
  identity_hash TEXT NOT NULL,
  blocker_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (identity_hash, blocker_id)
);
CREATE INDEX idx_block_markers_blocker ON block_markers(blocker_id);
CREATE INDEX idx_block_markers_expires ON block_markers(expires_at);

CREATE TABLE removal_markers (
  identity_hash TEXT NOT NULL,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (identity_hash, room_id)
);
CREATE INDEX idx_removal_markers_room ON removal_markers(room_id);
CREATE INDEX idx_removal_markers_expires ON removal_markers(expires_at);

ALTER TABLE users ADD COLUMN terms_version INTEGER;
ALTER TABLE users ADD COLUMN terms_accepted_at INTEGER;
