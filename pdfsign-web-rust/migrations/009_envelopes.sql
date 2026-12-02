-- Signing requests ("yêu cầu ký"): a sender asks several people, in order, to
-- sign one PDF. Each signer gets an emailed link; they sign with a USB token
-- (digital) or electronically after an email OTP. Every step is logged.

CREATE TABLE IF NOT EXISTS envelopes (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  document_id   TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  title         TEXT NOT NULL,
  message       TEXT,
  -- in_progress | completed | declined | cancelled | expired
  status        TEXT NOT NULL DEFAULT 'in_progress',
  current_order INT NOT NULL DEFAULT 1,
  -- SHA-256 of the PDF as sent and as finished (shown on the audit trail).
  original_sha256 TEXT,
  final_sha256  TEXT,
  expires_at    TIMESTAMPTZ NOT NULL,
  completed_at  TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_envelopes_user ON envelopes (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_envelopes_open ON envelopes (expires_at) WHERE status = 'in_progress';

CREATE TABLE IF NOT EXISTS envelope_signers (
  id             TEXT PRIMARY KEY,
  envelope_id    TEXT NOT NULL REFERENCES envelopes(id) ON DELETE CASCADE,
  order_index    INT NOT NULL,
  name           TEXT NOT NULL,
  email          TEXT NOT NULL,
  -- digital (USB token via the PDFSign app) | electronic (email OTP + drawn signature)
  method         TEXT NOT NULL,
  boxes_json     TEXT NOT NULL,
  -- waiting | pending (their turn, invited) | signed | declined
  status         TEXT NOT NULL DEFAULT 'waiting',
  -- Rotating part of the signing link (link = id + HMAC(id, nonce)).
  link_nonce     TEXT NOT NULL,
  invited_at     TIMESTAMPTZ,
  viewed_at      TIMESTAMPTZ,
  signed_at      TIMESTAMPTZ,
  declined_at    TIMESTAMPTZ,
  decline_reason TEXT,
  reminder_count INT NOT NULL DEFAULT 0,
  last_reminded_at TIMESTAMPTZ,
  otp_hash       TEXT,
  otp_expires_at TIMESTAMPTZ,
  otp_attempts   INT NOT NULL DEFAULT 0,
  otp_sent_count INT NOT NULL DEFAULT 0,
  otp_last_sent_at TIMESTAMPTZ,
  otp_verified_at TIMESTAMPTZ,
  sign_ip        TEXT,
  sign_user_agent TEXT,
  -- Digital: certificate summary from the verified signature.
  cert_json      TEXT,
  version_id     TEXT,
  UNIQUE (envelope_id, order_index)
);
CREATE INDEX IF NOT EXISTS idx_envelope_signers_env ON envelope_signers (envelope_id, order_index);
CREATE INDEX IF NOT EXISTS idx_envelope_signers_email ON envelope_signers (lower(email));

CREATE TABLE IF NOT EXISTS envelope_events (
  id          BIGSERIAL PRIMARY KEY,
  envelope_id TEXT NOT NULL REFERENCES envelopes(id) ON DELETE CASCADE,
  signer_id   TEXT,
  -- created | invited | reminded | viewed | otp_sent | otp_verified | otp_failed | signed | declined
  -- | completed | cancelled | expired | link_reset
  event       TEXT NOT NULL,
  detail      TEXT,
  ip          TEXT,
  user_agent  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_envelope_events_env ON envelope_events (envelope_id, id);

-- A desktop signing job started from a signing request.
ALTER TABLE signing_jobs ADD COLUMN IF NOT EXISTS envelope_signer_id TEXT;
