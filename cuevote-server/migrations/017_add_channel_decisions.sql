-- What the operator decided about one channel: out of the lobby, or closed for
-- everybody. Each with one of the reasons for a report (moderation.js
-- REPORT_REASONS), which the owner is told, and since when it holds (unix
-- seconds). Without a date there is no such decision. No CHECK on the reason:
-- the list may grow, and one could not be changed later without building the
-- table anew. The server checks it.
ALTER TABLE rooms ADD COLUMN unlisted_reason TEXT;
ALTER TABLE rooms ADD COLUMN unlisted_at INTEGER;
ALTER TABLE rooms ADD COLUMN closed_reason TEXT;
ALTER TABLE rooms ADD COLUMN closed_at INTEGER;

-- When reports last took a channel out of the lobby by themselves, and until
-- when (unix seconds): for at most 72 hours, and then not again before 30 days
-- have passed since they did (moderation.js LOBBY_HIDE_AGAIN_S). Reports older
-- than reports_count_from did not count: they were from before the 30 days of
-- the time before that were over.
ALTER TABLE rooms ADD COLUMN reports_hid_at INTEGER;
ALTER TABLE rooms ADD COLUMN reports_hid_until INTEGER;
ALTER TABLE rooms ADD COLUMN reports_count_from INTEGER;
