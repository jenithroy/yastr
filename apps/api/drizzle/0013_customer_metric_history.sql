-- Phase B3: point-in-time customer metrics. One row per customer per day (source 'daily', written by
-- cron when the ledger changed or the date rolled over) plus weekly rows rebuilt from the dated
-- ledger (source 'backfill') so trends and payment drift work before daily history accumulates.
CREATE TABLE IF NOT EXISTS customer_metric_snapshots (
  company_id TEXT NOT NULL REFERENCES companies(id),
  customer_id TEXT NOT NULL,
  snapshot_date TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'daily',
  rep_code TEXT NOT NULL DEFAULT 'HOUSE',
  revenue_12m_pence INTEGER NOT NULL DEFAULT 0,
  credit_used_pence INTEGER NOT NULL DEFAULT 0,
  overdue_balance_pence INTEGER NOT NULL DEFAULT 0,
  open_invoices INTEGER NOT NULL DEFAULT 0,
  overdue_invoices INTEGER NOT NULL DEFAULT 0,
  days_late_avg REAL,
  late_sample INTEGER NOT NULL DEFAULT 0,
  days_late_recent REAL,
  recent_sample INTEGER NOT NULL DEFAULT 0,
  days_late_baseline REAL,
  baseline_sample INTEGER NOT NULL DEFAULT 0,
  order_gap_median REAL,
  days_since_last_order INTEGER,
  payment_drift INTEGER NOT NULL DEFAULT 0,
  computed_at TEXT NOT NULL,
  PRIMARY KEY (company_id, customer_id, snapshot_date)
);

CREATE INDEX IF NOT EXISTS idx_customer_metric_snapshots_date
  ON customer_metric_snapshots(company_id, snapshot_date);
