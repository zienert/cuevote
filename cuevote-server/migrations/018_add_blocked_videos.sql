-- Videos and songs that play in no channel because the operator blocked them:
-- an authority ordered it, or a notice showed that the upload breaks the law or
-- the rules for content. `id` is the track key (track-keys.js), `reason` one of
-- the reasons for a report (moderation.js REPORT_REASONS, checked there). No
-- names: who told us stands in the mail or the report.
CREATE TABLE blocked_videos (
  id TEXT PRIMARY KEY,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
