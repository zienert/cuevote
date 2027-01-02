-- Proof that somebody allowed YouTube or Apple to load (GDPR Art. 7(1);
-- Google's EU User Consent Policy, which YouTube's API terms require). The id is
-- a random number the browser made and keeps next to the consent. Nothing here
-- says who it was: no account, no guest ID, no address. Kept for
-- CONSENT_KEEP_DAYS (cleanup-helpers.js).
CREATE TABLE consents (
  id TEXT PRIMARY KEY,
  given_to TEXT NOT NULL CHECK (given_to IN ('youtube', 'apple')),
  -- The version of our texts the person was shown (legalDates.js of the client).
  texts_version TEXT NOT NULL,
  -- Both counted back from the browser's message (db.keepConsent).
  given_at INTEGER NOT NULL,
  withdrawn_at INTEGER
);
CREATE INDEX idx_consents_given_at ON consents (given_at);
