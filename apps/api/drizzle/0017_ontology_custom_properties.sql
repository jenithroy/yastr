-- Pillar 2: Extensible Company Ontology Schema (Custom Typed Properties + Per-Role Visibility)

CREATE TABLE IF NOT EXISTS ontology_property_defs (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  object_type TEXT NOT NULL CHECK (object_type IN ('customer', 'product', 'supplier')),
  key TEXT NOT NULL,
  label TEXT NOT NULL,
  value_type TEXT NOT NULL CHECK (value_type IN ('string', 'number', 'boolean', 'enum', 'date')),
  enum_options_json TEXT,
  hidden_roles_json TEXT NOT NULL DEFAULT '[]',
  description TEXT,
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_ont_prop_defs_unique
  ON ontology_property_defs(company_id, object_type, key);

CREATE TABLE IF NOT EXISTS ontology_property_values (
  company_id TEXT NOT NULL REFERENCES companies(id),
  object_type TEXT NOT NULL CHECK (object_type IN ('customer', 'product', 'supplier')),
  object_id TEXT NOT NULL,
  property_key TEXT NOT NULL,
  value_json TEXT NOT NULL,
  updated_by TEXT REFERENCES users(id),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (company_id, object_type, object_id, property_key)
);

CREATE INDEX IF NOT EXISTS idx_ont_prop_vals_entity
  ON ontology_property_values(company_id, object_type, object_id);
