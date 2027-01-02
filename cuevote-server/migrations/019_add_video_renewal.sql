-- The daily renewal (youtube-renewal.js) deletes rows of `videos`. For each of
-- them SQLite looks whether a library or a search still names it, and without
-- these it reads both tables from end to end every time.
CREATE INDEX idx_room_history_video_id ON room_history(video_id);
CREATE INDEX idx_search_cache_video_id ON search_cache(video_id);

-- 1: the library of the channel is empty because its last videos are gone or
-- may not play here any more. The owner did not clear it, so the clean-up does
-- not take the channel for an empty one (deleteEmptyRooms).
ALTER TABLE rooms ADD COLUMN library_lost INTEGER NOT NULL DEFAULT 0;

-- When the daily renewal first heard that YouTube does not have the video or
-- that it may not play here (unix seconds). It goes for good once that is so
-- on another day as well. NULL: YouTube has confirmed it since.
ALTER TABLE videos ADD COLUMN unavailable_since INTEGER;
