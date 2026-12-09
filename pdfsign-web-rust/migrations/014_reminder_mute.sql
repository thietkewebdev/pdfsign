-- Contract expiry reminders can be switched off per document.
-- NULL = still reminded; a time = muted since then.
ALTER TABLE envelopes ADD COLUMN IF NOT EXISTS reminder_muted_at TIMESTAMPTZ;

-- One-time links in reminder emails ("Tắt nhắc", "Bật lại"): a nonce is
-- recorded when its link is used, so the same link cannot be used again.
CREATE TABLE IF NOT EXISTS reminder_link_uses (
  nonce    TEXT PRIMARY KEY,
  used_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
