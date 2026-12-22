-- SPEC 02: Versioned rule releases, structured edit telemetry, and governed Rule Pull Requests

ALTER TABLE action_decisions ADD COLUMN edit_delta_json TEXT;

CREATE TABLE IF NOT EXISTS rule_versions (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  playbook TEXT NOT NULL,
  version INTEGER NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  config_json TEXT NOT NULL,
  subject_template TEXT NOT NULL,
  body_template TEXT NOT NULL,
  change_source TEXT NOT NULL DEFAULT 'manual_edit',
  pr_id TEXT,
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_rule_versions_company_playbook_ver
  ON rule_versions(company_id, playbook, version);

CREATE TABLE IF NOT EXISTS rule_pull_requests (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  playbook TEXT NOT NULL,
  base_version INTEGER NOT NULL,
  proposed_version INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  title TEXT NOT NULL,
  rationale TEXT NOT NULL,
  diff_json TEXT NOT NULL,
  proposed_config_json TEXT NOT NULL,
  proposed_subject_template TEXT,
  proposed_body_template TEXT,
  evidence_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  decided_by TEXT REFERENCES users(id),
  decided_at TEXT,
  decision_note TEXT
);

CREATE INDEX IF NOT EXISTS idx_rule_prs_company_status
  ON rule_pull_requests(company_id, status, created_at);
