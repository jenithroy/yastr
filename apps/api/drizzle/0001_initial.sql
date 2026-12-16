-- yastr MVP initial D1 migration (app & meta zones)

CREATE TABLE IF NOT EXISTS companies (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  r2_prefix TEXT NOT NULL,
  daily_email_limit INTEGER NOT NULL DEFAULT 50,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY NOT NULL,
  company_id TEXT NOT NULL REFERENCES companies(id),
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'credit_control', 'sales_rep', 'admin')),
  rep_code TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_users_company ON users(company_id);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  company_id TEXT NOT NULL REFERENCES companies(id),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS identity_crosswalk (
  company_id TEXT NOT NULL REFERENCES companies(id),
  source_system TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  source_id TEXT NOT NULL,
  golden_id TEXT NOT NULL,
  match_key TEXT NOT NULL,
  first_seen_run_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (company_id, source_system, entity_type, source_id)
);
CREATE INDEX IF NOT EXISTS idx_crosswalk_match ON identity_crosswalk(company_id, entity_type, match_key);
CREATE INDEX IF NOT EXISTS idx_crosswalk_golden ON identity_crosswalk(company_id, golden_id);

CREATE TABLE IF NOT EXISTS identity_redirects (
  id TEXT PRIMARY KEY NOT NULL,
  company_id TEXT NOT NULL REFERENCES companies(id),
  from_golden_id TEXT NOT NULL,
  to_golden_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  merged_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_redirects_from ON identity_redirects(company_id, from_golden_id);

CREATE TABLE IF NOT EXISTS actions (
  id TEXT PRIMARY KEY NOT NULL,
  company_id TEXT NOT NULL REFERENCES companies(id),
  playbook TEXT NOT NULL CHECK (playbook IN ('overdue_invoices', 'dormant_accounts')),
  action_type TEXT NOT NULL CHECK (action_type IN ('send_email')),
  subject_type TEXT NOT NULL DEFAULT 'customer',
  subject_id TEXT NOT NULL,
  subject_name TEXT NOT NULL,
  rep_code TEXT NOT NULL,
  title TEXT NOT NULL,
  impact_pence INTEGER NOT NULL,
  urgency TEXT NOT NULL CHECK (urgency IN ('high', 'medium', 'low')),
  status TEXT NOT NULL CHECK (status IN ('open', 'approved', 'scheduled', 'done', 'dismissed', 'resolved')),
  evidence_json TEXT NOT NULL,
  draft_json TEXT NOT NULL,
  scheduled_for TEXT,
  run_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_actions_company_status ON actions(company_id, status);
CREATE INDEX IF NOT EXISTS idx_actions_company_rep ON actions(company_id, rep_code);
CREATE INDEX IF NOT EXISTS idx_actions_subject ON actions(company_id, subject_id);

CREATE TABLE IF NOT EXISTS action_decisions (
  id TEXT PRIMARY KEY NOT NULL,
  company_id TEXT NOT NULL REFERENCES companies(id),
  action_id TEXT NOT NULL REFERENCES actions(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  decision TEXT NOT NULL CHECK (decision IN ('approve', 'dismiss', 'schedule')),
  edited_draft_json TEXT,
  note TEXT,
  email_message_id TEXT,
  delivery_mode TEXT CHECK (delivery_mode IN ('dry_run', 'graph', 'gmail')),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_decisions_action ON action_decisions(company_id, action_id);
CREATE INDEX IF NOT EXISTS idx_decisions_created ON action_decisions(company_id, created_at);

CREATE TABLE IF NOT EXISTS action_outcomes (
  id TEXT PRIMARY KEY NOT NULL,
  company_id TEXT NOT NULL REFERENCES companies(id),
  action_id TEXT NOT NULL REFERENCES actions(id),
  outcome_type TEXT NOT NULL CHECK (outcome_type IN ('invoice_paid', 'customer_reordered')),
  recovered_pence INTEGER NOT NULL,
  evidence_json TEXT NOT NULL,
  detected_run_id TEXT NOT NULL,
  detected_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_outcomes_action ON action_outcomes(company_id, action_id);

CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY NOT NULL,
  company_id TEXT NOT NULL REFERENCES companies(id),
  object_type TEXT NOT NULL,
  object_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notes_object ON notes(company_id, object_type, object_id);

CREATE TABLE IF NOT EXISTS pipeline_runs (
  id TEXT PRIMARY KEY NOT NULL,
  company_id TEXT NOT NULL REFERENCES companies(id),
  status TEXT NOT NULL CHECK (status IN ('running', 'failed_checks', 'failed', 'succeeded')),
  transform_version TEXT NOT NULL,
  raw_prefix TEXT NOT NULL,
  ont_prefix TEXT,
  row_counts_json TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  error_message TEXT
);
CREATE INDEX IF NOT EXISTS idx_runs_company_started ON pipeline_runs(company_id, started_at);

CREATE TABLE IF NOT EXISTS data_checks (
  id TEXT PRIMARY KEY NOT NULL,
  company_id TEXT NOT NULL REFERENCES companies(id),
  run_id TEXT NOT NULL REFERENCES pipeline_runs(id),
  check_name TEXT NOT NULL,
  passed INTEGER NOT NULL,
  actual_value TEXT NOT NULL,
  threshold TEXT NOT NULL,
  details_json TEXT,
  checked_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_checks_run ON data_checks(company_id, run_id);

CREATE TABLE IF NOT EXISTS transform_versions (
  version TEXT PRIMARY KEY NOT NULL,
  git_sha TEXT NOT NULL,
  sql_hash TEXT NOT NULL,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_events (
  id TEXT PRIMARY KEY NOT NULL,
  company_id TEXT NOT NULL,
  user_id TEXT,
  role TEXT,
  event_type TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT,
  metadata_json TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_company_created ON audit_events(company_id, created_at);
CREATE INDEX IF NOT EXISTS idx_audit_event_type ON audit_events(company_id, event_type);
