-- Which sign-in identity (Google or Apple) opens which account. users.id stays
-- the key everywhere (rooms, votes, blocks): Google accounts keep their Google
-- subject as id, accounts made with Sign in with Apple get 'apple:' plus
-- Apple's subject. Every identity opens an account of its own; no address
-- ever joins one to another account (db.signInWithIdentity).
CREATE TABLE user_identities (
  provider TEXT NOT NULL CHECK (provider IN ('google', 'apple')),
  subject TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- Apple only: the refresh token Apple gave for the sign-in, encrypted
  -- (apple-sign-in.js), so deleting the account can revoke it at Apple.
  refresh_token TEXT,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (provider, subject)
);
CREATE INDEX idx_user_identities_user ON user_identities(user_id);

-- Every account so far signed in with Google; its id is the Google subject.
INSERT INTO user_identities (provider, subject, user_id)
  SELECT 'google', id, id FROM users WHERE id <> 'system';
