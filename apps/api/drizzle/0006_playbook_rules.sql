-- Configurable per-company playbook rules and email templates

CREATE TABLE IF NOT EXISTS playbook_rules (
  company_id TEXT NOT NULL REFERENCES companies(id),
  playbook TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  config_json TEXT NOT NULL,
  subject_template TEXT NOT NULL,
  body_template TEXT NOT NULL,
  updated_by TEXT REFERENCES users(id),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (company_id, playbook)
);
