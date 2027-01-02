-- A room's programme: one list block at a fixed time, in a private YouTube
-- room (Room.programmeAvailable). The row keeps what the host decided: which
-- video plays from which second to which second, in which order, and when the
-- block begins. What YouTube says about the videos (titles, lengths, whether
-- one may play) comes from the check each time the room loads and stays in
-- memory.
--
-- lengths_json: how long each entry runs, fixed when the block starts, so a
-- restart lands on the same spot. An entry without an end runs as long as
-- YouTube says the video is, so the daily cleanup clears these some time after
-- the start (YouTube API data, see cleanupPastProgrammes).
CREATE TABLE room_programmes (
    room_id TEXT PRIMARY KEY,
    id TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    starts_at INTEGER NOT NULL,   -- ms since the epoch
    items_json TEXT NOT NULL,     -- [{ "videoId", "start", "end" }], seconds
    lengths_json TEXT,            -- [seconds] once the block has started
    ended_at INTEGER,             -- ms since the epoch: the host stopped it;
                                  -- before starts_at: a list not planned yet
    region TEXT,                  -- two-letter country the check uses
    updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
    FOREIGN KEY(room_id) REFERENCES rooms(id) ON DELETE CASCADE
);
CREATE INDEX idx_room_programmes_starts_at ON room_programmes(starts_at);
