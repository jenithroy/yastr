-- Pillar 6: Declarative Custom Playbook Triggers (Business-as-Code Rule Compiler)

CREATE TABLE IF NOT EXISTS ontology_triggers (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  name TEXT NOT NULL,
  object_type TEXT NOT NULL CHECK (object_type IN ('customer', 'product', 'supplier')),
  enabled INTEGER NOT NULL DEFAULT 1,
  conditions_json TEXT NOT NULL,
  effect_type TEXT NOT NULL CHECK (effect_type IN ('create_task', 'set_dispute_pause', 'set_custom_property')),
  effect_config_json TEXT NOT NULL,
  last_run_at TEXT,
  last_matched_count INTEGER NOT NULL DEFAULT 0,
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ont_triggers_company
  ON ontology_triggers (company_id, object_type);

CREATE TABLE IF NOT EXISTS ontology_trigger_runs (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  trigger_id TEXT NOT NULL REFERENCES ontology_triggers(id) ON DELETE CASCADE,
  object_type TEXT NOT NULL,
  object_id TEXT NOT NULL,
  object_label TEXT NOT NULL,
  effect_type TEXT NOT NULL,
  effect_result_json TEXT NOT NULL,
  executed_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_ont_trigger_subject
  ON ontology_trigger_runs (company_id, trigger_id, object_id);

CREATE INDEX IF NOT EXISTS idx_ont_trigger_runs_trigger
  ON ontology_trigger_runs (company_id, trigger_id);
