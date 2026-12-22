-- Phase B4 (SPEC 01 & 04): Multi-Domain Compiled Playbooks & Bounded Auto-Pilot Guardrails
-- 1. Global company-level Bounded Auto-Pilot kill-switch (paused by default for safety)
ALTER TABLE companies ADD COLUMN autopilot_paused INTEGER NOT NULL DEFAULT 1;

-- 2. Per-rule autonomy tier & financial/volume guardrails on playbook_rules & rule_versions
-- autonomy_tier: 0 = Observe only, 1 = Draft & Approve (Human Inbox), 2 = Bounded Auto-Pilot
ALTER TABLE playbook_rules ADD COLUMN autonomy_tier INTEGER NOT NULL DEFAULT 1;
ALTER TABLE playbook_rules ADD COLUMN max_auto_impact_pence INTEGER NOT NULL DEFAULT 100000;
ALTER TABLE playbook_rules ADD COLUMN max_auto_daily INTEGER NOT NULL DEFAULT 10;

ALTER TABLE rule_versions ADD COLUMN autonomy_tier INTEGER NOT NULL DEFAULT 1;
ALTER TABLE rule_versions ADD COLUMN max_auto_impact_pence INTEGER NOT NULL DEFAULT 100000;
ALTER TABLE rule_versions ADD COLUMN max_auto_daily INTEGER NOT NULL DEFAULT 10;

-- 3. Native CRM Suppliers & Products for stockout_risk and margin_erosion playbooks
CREATE TABLE IF NOT EXISTS crm_suppliers (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT,
  lead_time_days INTEGER NOT NULL DEFAULT 7,
  source_system TEXT NOT NULL DEFAULT 'yastr',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_crm_suppliers_company_code
  ON crm_suppliers(company_id, code);

CREATE TABLE IF NOT EXISTS crm_products (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  sku TEXT NOT NULL,
  description TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '',
  sell_price_pence INTEGER NOT NULL,
  cost_pence INTEGER NOT NULL,
  stock_qty INTEGER NOT NULL DEFAULT 0,
  reorder_point INTEGER NOT NULL DEFAULT 10,
  supplier_id TEXT REFERENCES crm_suppliers(id),
  source_system TEXT NOT NULL DEFAULT 'yastr',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_crm_products_company_sku
  ON crm_products(company_id, sku);

CREATE INDEX IF NOT EXISTS idx_crm_products_company_supplier
  ON crm_products(company_id, supplier_id);

-- 4. Expand actions.playbook CHECK constraint to allow all 5 multi-domain playbooks
PRAGMA defer_foreign_keys = ON;

CREATE TABLE actions_v2 (
  id TEXT PRIMARY KEY NOT NULL,
  company_id TEXT NOT NULL REFERENCES companies(id),
  playbook TEXT NOT NULL CHECK (playbook IN ('overdue_invoices', 'dormant_accounts', 'credit_limit_breach', 'stockout_risk', 'margin_erosion')),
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
  updated_at TEXT NOT NULL,
  retry_count INTEGER NOT NULL DEFAULT 0,
  next_retry_at TEXT,
  last_error TEXT,
  rule_version INTEGER,
  dq_run_id TEXT
);

INSERT INTO actions_v2 (
  id, company_id, playbook, action_type, subject_type, subject_id, subject_name,
  rep_code, title, impact_pence, urgency, status, evidence_json, draft_json,
  scheduled_for, run_id, created_at, updated_at, retry_count, next_retry_at,
  last_error, rule_version, dq_run_id
)
SELECT
  id, company_id, playbook, action_type, subject_type, subject_id, subject_name,
  rep_code, title, impact_pence, urgency, status, evidence_json, draft_json,
  scheduled_for, run_id, created_at, updated_at, retry_count, next_retry_at,
  last_error, rule_version, dq_run_id
FROM actions;

DROP TABLE actions;
ALTER TABLE actions_v2 RENAME TO actions;

CREATE INDEX IF NOT EXISTS idx_actions_company_status ON actions(company_id, status);
CREATE INDEX IF NOT EXISTS idx_actions_company_rep ON actions(company_id, rep_code);
CREATE INDEX IF NOT EXISTS idx_actions_subject ON actions(company_id, subject_id);
