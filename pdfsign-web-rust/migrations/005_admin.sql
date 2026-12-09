-- System administration: account lock reason, plan expiry, payments, admin audit log.

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS plan_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS disabled_reason TEXT,
  ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_users_plan_expires
  ON users (plan_expires_at) WHERE plan <> 'free' AND plan_expires_at IS NOT NULL;

-- Payments recorded by an admin (bank transfer, cash…). Amounts in VND.
CREATE TABLE IF NOT EXISTS payments (
  id           TEXT PRIMARY KEY,
  user_id      TEXT REFERENCES users(id) ON DELETE SET NULL,
  user_email   TEXT NOT NULL,
  amount_vnd   BIGINT NOT NULL CHECK (amount_vnd >= 0),
  plan         TEXT NOT NULL,
  plan_period  TEXT NOT NULL,
  months       INT NOT NULL CHECK (months > 0),
  method       TEXT NOT NULL DEFAULT 'bank_transfer',
  reference    TEXT,
  note         TEXT,
  paid_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by   TEXT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_payments_paid_at ON payments (paid_at DESC);
CREATE INDEX IF NOT EXISTS idx_payments_user ON payments (user_id);

-- Every admin change is recorded (who, what, on whom, when). detail = JSON text.
CREATE TABLE IF NOT EXISTS admin_audit (
  id            BIGSERIAL PRIMARY KEY,
  actor_id      TEXT,
  actor_email   TEXT NOT NULL,
  action        TEXT NOT NULL,
  target_type   TEXT,
  target_id     TEXT,
  target_label  TEXT,
  detail        TEXT,
  ip            TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_admin_audit_created ON admin_audit (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_documents_created ON documents (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_jobs_completed ON signing_jobs (completed_at) WHERE status = 'COMPLETED';
CREATE INDEX IF NOT EXISTS idx_users_created ON users (created_at DESC);
