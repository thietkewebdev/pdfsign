-- Signature templates per account (look of the visible signature) + per-job snapshot.

CREATE TABLE IF NOT EXISTS signature_templates (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name           TEXT NOT NULL,
  config_json    TEXT NOT NULL,
  seal_key       TEXT,
  signature_key  TEXT,
  is_default     BOOLEAN NOT NULL DEFAULT FALSE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_signature_templates_user ON signature_templates(user_id);

-- Template + boxes frozen at job creation so later edits do not change a pending job.
ALTER TABLE signing_jobs
  ADD COLUMN IF NOT EXISTS template_json TEXT,
  ADD COLUMN IF NOT EXISTS signature_image_key TEXT,
  ADD COLUMN IF NOT EXISTS signatures_json TEXT,
  ADD COLUMN IF NOT EXISTS initials_json TEXT,
  -- Why the desktop app was refused (e.g. APP_OUTDATED), shown by the waiting web page.
  ADD COLUMN IF NOT EXISTS last_error_code TEXT;
