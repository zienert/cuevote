-- The lobby named the host of every channel, also of one with a password, and
-- nobody was asked. A host decides that now when they create a channel, and for
-- a private one the name stays out unless they say so (index.js, hostLine).
-- Private channels from before start without it.
UPDATE rooms SET description = NULL WHERE is_public = 0 AND description LIKE 'Hosted by %';
