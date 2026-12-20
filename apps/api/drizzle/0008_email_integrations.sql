-- Per-tenant OAuth email connections, delivery logs, and scheduled action retry tracking

CREATE TABLE IF NOT EXISTS email_connections (
  company_id TEXT PRIMARY KEY REFERENCES companies(id),
  provider TEXT NOT NULL DEFAULT 'dry_run',
  from_email TEXT,
  account_label TEXT,
  encrypted_access_token TEXT,
  encrypted_refresh_token TEXT,
  token_expires_at TEXT,
  status TEXT NOT NULL DEFAULT 'connected',
  last_error TEXT,
  updated_by TEXT REFERENCES users(id),
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS email_deliveries (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  action_id TEXT REFERENCES actions(id),
  decision_id TEXT,
  provider TEXT NOT NULL,
  recipient TEXT NOT NULL,
  status TEXT NOT NULL,
  provider_message_id TEXT,
  error_message TEXT,
  attempt_number INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_email_deliveries_company_created
  ON email_deliveries(company_id, created_at);

CREATE INDEX IF NOT EXISTS idx_email_deliveries_action
  ON email_deliveries(company_id, action_id);

ALTER TABLE actions ADD COLUMN retry_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE actions ADD COLUMN next_retry_at TEXT;
ALTER TABLE actions ADD COLUMN last_error TEXT;
