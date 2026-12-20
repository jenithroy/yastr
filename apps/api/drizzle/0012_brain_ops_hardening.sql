-- Phase B2.2: generation provenance, per-company DQ thresholds, audited DQ overrides, owner alerts.

-- Provenance: which rule version and which DQ run produced each action
ALTER TABLE actions ADD COLUMN rule_version INTEGER;
ALTER TABLE actions ADD COLUMN dq_run_id TEXT;

-- Per-company DQ circuit-breaker thresholds (JSON; NULL = built-in defaults)
ALTER TABLE companies ADD COLUMN dq_config_json TEXT;

-- Owner-acknowledged DQ overrides: accept a tripped run's failing values until expiry or a clean run
CREATE TABLE IF NOT EXISTS dq_overrides (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  run_id TEXT NOT NULL REFERENCES pipeline_runs(id),
  accepted_json TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  cleared_at TEXT,
  cleared_reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_dq_overrides_company ON dq_overrides(company_id, created_at);
CREATE INDEX IF NOT EXISTS idx_dq_overrides_run ON dq_overrides(company_id, run_id);

-- Operational alerts (deduplicated per company + dedupe_key; emailed to owners by cron)
CREATE TABLE IF NOT EXISTS alerts (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  kind TEXT NOT NULL,
  severity TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  title TEXT NOT NULL,
  detail TEXT NOT NULL,
  resource_type TEXT,
  resource_id TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  occurrences INTEGER NOT NULL DEFAULT 1,
  email_status TEXT NOT NULL DEFAULT 'pending',
  email_error TEXT,
  emailed_at TEXT,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  acknowledged_by TEXT REFERENCES users(id),
  acknowledged_at TEXT,
  resolved_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_alerts_dedupe ON alerts(company_id, dedupe_key);
CREATE INDEX IF NOT EXISTS idx_alerts_company_status ON alerts(company_id, status, last_seen_at);
