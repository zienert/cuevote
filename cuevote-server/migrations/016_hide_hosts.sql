-- The lobby named the host of every channel to everybody, and nobody was asked.
-- A host now says so when they create a channel (index.js, hostLine). The
-- channels from before start without the name.
UPDATE rooms SET description = NULL WHERE description LIKE 'Hosted by %';
