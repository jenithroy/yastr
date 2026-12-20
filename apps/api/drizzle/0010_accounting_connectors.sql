-- Live Accounting/ERP OAuth connections (Xero, QuickBooks Online, Sage) and sync run history

CREATE TABLE IF NOT EXISTS accounting_connections (
  company_id TEXT NOT NULL REFERENCES companies(id),
  provider TEXT NOT NULL,
  tenant_id TEXT,
  tenant_name TEXT,
  encrypted_access_token TEXT,
  encrypted_refresh_token TEXT,
  token_expires_at TEXT,
  status TEXT NOT NULL DEFAULT 'connected',
  sync_enabled INTEGER NOT NULL DEFAULT 1,
  last_sync_at TEXT,
  last_sync_cursor TEXT,
  last_error TEXT,
  updated_by TEXT REFERENCES users(id),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (company_id, provider)
);

CREATE INDEX IF NOT EXISTS idx_accounting_conn_sync
  ON accounting_connections(status, sync_enabled);

CREATE TABLE IF NOT EXISTS accounting_sync_runs (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  provider TEXT NOT NULL,
  trigger TEXT NOT NULL DEFAULT 'manual',
  status TEXT NOT NULL,
  customers_synced INTEGER NOT NULL DEFAULT 0,
  invoices_synced INTEGER NOT NULL DEFAULT 0,
  payments_synced INTEGER NOT NULL DEFAULT 0,
  outcomes_recovered INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_accounting_runs_company
  ON accounting_sync_runs(company_id, started_at);
