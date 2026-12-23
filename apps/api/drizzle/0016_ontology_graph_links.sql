-- Ontology Property-Graph Layer: explicit typed links between ontology objects
-- Indexed for fast 1-4 hop traversals in D1 with strict company_id tenant isolation.

CREATE TABLE IF NOT EXISTS ontology_links (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  from_type TEXT NOT NULL,
  from_id TEXT NOT NULL,
  link_type TEXT NOT NULL,
  to_type TEXT NOT NULL,
  to_id TEXT NOT NULL,
  metadata_json TEXT,
  created_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_ontology_links_unique
  ON ontology_links(company_id, from_type, from_id, link_type, to_type, to_id);

CREATE INDEX IF NOT EXISTS idx_ontology_links_from
  ON ontology_links(company_id, from_type, from_id);

CREATE INDEX IF NOT EXISTS idx_ontology_links_to
  ON ontology_links(company_id, to_type, to_id);
