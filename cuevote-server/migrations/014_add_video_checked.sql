-- Whether YouTube was asked if the video may play in CueVote (video-rules.js):
-- 1 since the title of the row came with that answer. 0 for the rows from
-- before, and for a track that was played and never looked at. A suggestion
-- takes nothing from such a row; it asks YouTube. The clean-up that clears a
-- title after 28 days sets it back to 0, as the answer is as old as the title.
ALTER TABLE videos ADD COLUMN checked INTEGER NOT NULL DEFAULT 0;
