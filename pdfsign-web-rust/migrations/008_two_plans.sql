-- Two plans: Free (monthly files, PDFs auto-deleted) and Pro (paid, PDFs kept,
-- storage cap). Per-user overrides for customers who need more ("liên hệ").

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS custom_file_quota  INT CHECK (custom_file_quota IS NULL OR custom_file_quota >= 0),
  ADD COLUMN IF NOT EXISTS custom_storage_mb  INT CHECK (custom_storage_mb IS NULL OR custom_storage_mb >= 0),
  -- After a paid plan ends: kept files are deleted at this time unless renewed.
  ADD COLUMN IF NOT EXISTS files_delete_after TIMESTAMPTZ,
  -- Which grace-period email went out: NULL → 'ended' → 'final'.
  ADD COLUMN IF NOT EXISTS files_notice_stage TEXT;

-- Retired plans move to Pro, keeping what they had beyond Pro's defaults.
UPDATE users SET custom_file_quota = COALESCE(custom_file_quota, 500), custom_storage_mb = COALESCE(custom_storage_mb, 5120)
  WHERE plan = 'business';
UPDATE users SET custom_file_quota = COALESCE(custom_file_quota, 100000), custom_storage_mb = COALESCE(custom_storage_mb, 10240)
  WHERE plan = 'unlimited';
UPDATE users SET plan = 'pro' WHERE plan IN ('personal', 'business', 'unlimited');

-- Free now counts monthly signed files in quota_used (was a one-time trial).
UPDATE users SET quota_used = 0, quota_period_start = date_trunc('month', NOW()) WHERE plan = 'free';

-- Paid users' files are kept from now on.
UPDATE documents d SET expires_at = NULL
  FROM users u
  WHERE d.user_id = u.id AND u.plan <> 'free' AND d.purged_at IS NULL;

-- Open checkouts for retired plans can no longer be paid.
UPDATE payment_orders SET status = 'cancelled' WHERE status = 'pending' AND plan <> 'pro';

CREATE INDEX IF NOT EXISTS idx_users_files_delete_after ON users (files_delete_after) WHERE files_delete_after IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_documents_user_live ON documents (user_id) WHERE purged_at IS NULL;
