-- Pillar 5: Company-Defined Ontology Derived Functions (Safe Deterministic Formulas)

CREATE TABLE IF NOT EXISTS ontology_derived_functions (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  object_type TEXT NOT NULL CHECK (object_type IN ('customer', 'product', 'supplier')),
  key TEXT NOT NULL,
  label TEXT NOT NULL,
  expression TEXT NOT NULL,
  output_unit TEXT NOT NULL DEFAULT 'number' CHECK (output_unit IN ('number', 'gbp', 'pct', 'days', 'ratio')),
  hidden_roles_json TEXT NOT NULL DEFAULT '[]',
  description TEXT,
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_ont_derived_fn_key
  ON ontology_derived_functions (company_id, object_type, key);

CREATE INDEX IF NOT EXISTS idx_ont_derived_fn_company_type
  ON ontology_derived_functions (company_id, object_type);
