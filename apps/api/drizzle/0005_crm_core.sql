-- Native Operational CRM & Ledger tables (source_system = 'yastr' + overlays on synced ERP golden_ids)

CREATE TABLE IF NOT EXISTS crm_customers (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  name TEXT NOT NULL,
  postcode TEXT NOT NULL DEFAULT '',
  terms_days INTEGER NOT NULL DEFAULT 30,
  credit_limit_pence INTEGER NOT NULL DEFAULT 0,
  max_discount INTEGER NOT NULL DEFAULT 0,
  rep_code TEXT NOT NULL DEFAULT 'HOUSE',
  source_system TEXT NOT NULL DEFAULT 'yastr',
  dispute_paused INTEGER NOT NULL DEFAULT 0,
  dispute_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_crm_customers_company_rep
  ON crm_customers(company_id, rep_code);

CREATE TABLE IF NOT EXISTS crm_contacts (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  customer_id TEXT NOT NULL,
  person TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT,
  notes TEXT,
  is_primary INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_crm_contacts_customer
  ON crm_contacts(company_id, customer_id);

CREATE TABLE IF NOT EXISTS crm_orders (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  customer_id TEXT NOT NULL,
  order_number TEXT NOT NULL,
  order_date TEXT NOT NULL,
  total_pence INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'confirmed',
  notes TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_crm_orders_customer
  ON crm_orders(company_id, customer_id, order_date);

CREATE TABLE IF NOT EXISTS crm_invoices (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  customer_id TEXT NOT NULL,
  order_id TEXT,
  invoice_number TEXT NOT NULL,
  invoice_date TEXT NOT NULL,
  due_date TEXT NOT NULL,
  amount_pence INTEGER NOT NULL,
  open_balance_pence INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_crm_invoices_customer
  ON crm_invoices(company_id, customer_id, due_date);

CREATE TABLE IF NOT EXISTS crm_payments (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  customer_id TEXT NOT NULL,
  invoice_id TEXT NOT NULL REFERENCES crm_invoices(id),
  payment_date TEXT NOT NULL,
  amount_pence INTEGER NOT NULL,
  reference TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_crm_payments_invoice
  ON crm_payments(company_id, invoice_id);

CREATE TABLE IF NOT EXISTS crm_tasks (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  customer_id TEXT,
  customer_name TEXT,
  assigned_rep_code TEXT NOT NULL DEFAULT 'HOUSE',
  title TEXT NOT NULL,
  due_date TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  completed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_crm_tasks_company_status
  ON crm_tasks(company_id, status, assigned_rep_code);
