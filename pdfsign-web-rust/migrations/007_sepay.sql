-- Automatic payments: a checkout creates an order with a unique payment code
-- (put in the bank-transfer content); SePay's webhook reports incoming
-- transfers, which are matched to orders and activate the plan.

CREATE TABLE IF NOT EXISTS payment_orders (
  id           TEXT PRIMARY KEY,
  code         TEXT NOT NULL UNIQUE,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan         TEXT NOT NULL,
  plan_period  TEXT NOT NULL,
  months       INT NOT NULL CHECK (months > 0),
  amount_vnd   BIGINT NOT NULL CHECK (amount_vnd > 0),
  status       TEXT NOT NULL DEFAULT 'pending', -- pending | paid | expired | cancelled
  payment_id   TEXT REFERENCES payments(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at   TIMESTAMPTZ NOT NULL,
  paid_at      TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_payment_orders_user ON payment_orders (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payment_orders_pending ON payment_orders (expires_at) WHERE status = 'pending';

-- Every incoming transfer reported by the bank-hook provider, kept raw for
-- reconciliation. provider_tx_id is unique so a retried webhook is a no-op.
CREATE TABLE IF NOT EXISTS bank_transactions (
  id                BIGSERIAL PRIMARY KEY,
  provider          TEXT NOT NULL DEFAULT 'sepay',
  provider_tx_id    TEXT NOT NULL,
  gateway           TEXT,
  account_number    TEXT,
  transfer_type     TEXT,
  amount_vnd        BIGINT NOT NULL DEFAULT 0,
  content           TEXT,
  code              TEXT,
  reference_code    TEXT,
  transaction_date  TEXT,
  raw               TEXT NOT NULL,
  -- matched | unmatched | underpaid | duplicate_order | ignored | resolved | wrong_account | outgoing
  status            TEXT NOT NULL,
  order_id          TEXT REFERENCES payment_orders(id) ON DELETE SET NULL,
  payment_id        TEXT REFERENCES payments(id) ON DELETE SET NULL,
  note              TEXT,
  handled_by        TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (provider, provider_tx_id)
);
CREATE INDEX IF NOT EXISTS idx_bank_tx_created ON bank_transactions (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bank_tx_attention
  ON bank_transactions (created_at DESC) WHERE status IN ('unmatched', 'underpaid', 'duplicate_order');
