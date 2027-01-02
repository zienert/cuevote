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
  -- A keyed hash (db.emailHash) of the confirmed address this identity's
  -- provider reported last, so the operator can find every account of an
  -- address (scripts/operator.js account), also when the account itself holds a
  -- placeholder because another one has signed in with the address since.
  email_hash TEXT,
  -- Apple only: whether Apple forwards mail to the private relay address the
  -- identity signed in with ('enabled' or 'disabled', from Apple's
  -- email-enabled and email-disabled notifications); NULL without a relay
  -- address.
  relay_email TEXT CHECK (relay_email IN ('enabled', 'disabled')),
  -- The last sign-in, so a late consent-revoked notification from Apple does
  -- not end the sessions of a sign-in that came after it.
  signed_in_at INTEGER,
  -- Apple only: when Apple last said that the person stopped using Sign in with
  -- Apple with CueVote (consent-revoked). An AI assistant they connected before
  -- that gets no session any more (admin.js mintSession).
  consent_ended_at INTEGER,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (provider, subject)
);
CREATE INDEX idx_user_identities_user ON user_identities(user_id);
CREATE INDEX idx_user_identities_email_hash ON user_identities(email_hash);

-- Every account so far signed in with Google; its id is the Google subject.
-- Their email_hash comes from users.email at the next start
-- (db.fillIdentityEmailHashes): the key is not in SQL.
INSERT INTO user_identities (provider, subject, user_id)
  SELECT 'google', id, id FROM users WHERE id <> 'system';

-- Sign in with Apple: the hash of every nonce an identity token was taken
-- with, until the token can no longer be valid, so each token works once,
-- also across a restart (apple-sign-in.js, db.takeAppleNonce).
CREATE TABLE apple_nonces (
  hash TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);
CREATE INDEX idx_apple_nonces_expires ON apple_nonces(expires_at);

-- Sign in with Apple: refresh tokens of deleted accounts that still have to be
-- revoked at Apple (apple-sign-in.js, processRevocations). Encrypted as in
-- user_identities, and with no account id: the account is gone. Tried at once,
-- then again with growing pauses, also after a restart, until Apple confirms;
-- given up with an error in the log at most 30 days after the deletion.
CREATE TABLE apple_revocations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL DEFAULT (unixepoch()),
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX idx_apple_revocations_next ON apple_revocations(next_attempt_at);

-- An Apple identity that goes takes its refresh token into the queue above,
-- however it goes: an account deletion, the foreign key above when the users
-- row goes, or code from before this migration after a rollback.
CREATE TRIGGER user_identities_revoke_apple_token
AFTER DELETE ON user_identities
WHEN OLD.provider = 'apple' AND OLD.refresh_token IS NOT NULL
BEGIN
  INSERT INTO apple_revocations (token) VALUES (OLD.refresh_token);
END;
