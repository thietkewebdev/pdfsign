-- Signing requests become signed documents ("văn bản ký"): contracts and
-- minutes (biên bản) with a type, number, counterparty, dates, a parent
-- contract (bộ hồ sơ), a public verification code printed as a QR, several
-- PDFs per request, signers acting for an organisation (MST checked against
-- the token certificate), copy recipients and the sender's company branding.

ALTER TABLE envelopes
  ADD COLUMN IF NOT EXISTS doc_type TEXT NOT NULL DEFAULT 'khac',
  ADD COLUMN IF NOT EXISTS doc_number TEXT,
  ADD COLUMN IF NOT EXISTS counterparty TEXT,
  ADD COLUMN IF NOT EXISTS value_vnd BIGINT,
  ADD COLUMN IF NOT EXISTS effective_date DATE,
  ADD COLUMN IF NOT EXISTS expiry_date DATE,
  ADD COLUMN IF NOT EXISTS parent_id TEXT REFERENCES envelopes(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS verify_code TEXT,
  -- Which expiry reminder went out: NULL → '30' → '7'.
  ADD COLUMN IF NOT EXISTS expiry_notice_stage TEXT;

UPDATE envelopes SET verify_code = upper(substr(md5(id), 1, 8)) WHERE verify_code IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_envelopes_verify_code ON envelopes (verify_code);
CREATE INDEX IF NOT EXISTS idx_envelopes_parent ON envelopes (parent_id) WHERE parent_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_envelopes_expiry ON envelopes (expiry_date) WHERE expiry_date IS NOT NULL AND status = 'completed';

-- The PDFs of a request, in order (position 0 = envelopes.document_id).
CREATE TABLE IF NOT EXISTS envelope_documents (
  envelope_id     TEXT NOT NULL REFERENCES envelopes(id) ON DELETE CASCADE,
  position        INT NOT NULL,
  document_id     TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  title           TEXT,
  stamped         BOOLEAN NOT NULL DEFAULT FALSE,
  original_sha256 TEXT,
  final_sha256    TEXT,
  PRIMARY KEY (envelope_id, position)
);
INSERT INTO envelope_documents (envelope_id, position, document_id, title, original_sha256, final_sha256)
  SELECT e.id, 0, e.document_id, d.title, e.original_sha256, e.final_sha256
  FROM envelopes e JOIN documents d ON d.id = e.document_id
  ON CONFLICT DO NOTHING;

-- Signer acting for an organisation; 'cc' method = copy recipient (no signing).
ALTER TABLE envelope_signers
  ADD COLUMN IF NOT EXISTS org TEXT,
  ADD COLUMN IF NOT EXISTS tax_code TEXT,
  ADD COLUMN IF NOT EXISTS job_title TEXT;

-- Which of the request's files each signer has signed.
CREATE TABLE IF NOT EXISTS envelope_signer_docs (
  signer_id  TEXT NOT NULL REFERENCES envelope_signers(id) ON DELETE CASCADE,
  position   INT NOT NULL,
  version_id TEXT,
  signed_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (signer_id, position)
);
INSERT INTO envelope_signer_docs (signer_id, position, version_id, signed_at)
  SELECT id, 0, version_id, COALESCE(signed_at, NOW()) FROM envelope_signers WHERE status = 'signed'
  ON CONFLICT DO NOTHING;

ALTER TABLE signing_jobs ADD COLUMN IF NOT EXISTS envelope_doc_position INT;

-- Automatic document numbers per sender, type prefix and year.
CREATE TABLE IF NOT EXISTS doc_counters (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  prefix  TEXT NOT NULL,
  year    INT NOT NULL,
  last    INT NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, prefix, year)
);

-- Sender branding on the signing and verification pages.
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS company_name TEXT,
  ADD COLUMN IF NOT EXISTS company_logo_key TEXT;
