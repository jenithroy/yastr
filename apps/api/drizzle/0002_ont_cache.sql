-- Free-Tier OLAP read-cache snapshot table (populated by DuckDB batch sync when Cloudflare Containers are not enabled)

CREATE TABLE IF NOT EXISTS ont_object_snapshots (
  company_id TEXT NOT NULL REFERENCES companies(id),
  run_id TEXT NOT NULL REFERENCES pipeline_runs(id),
  object_type TEXT NOT NULL,
  object_id TEXT NOT NULL,
  rep_code TEXT,
  search_text TEXT NOT NULL DEFAULT '',
  summary_json TEXT NOT NULL,
  profile_json TEXT,
  PRIMARY KEY (company_id, run_id, object_type, object_id)
);

CREATE INDEX IF NOT EXISTS idx_ont_snap_lookup
  ON ont_object_snapshots(company_id, run_id, object_type, rep_code);
