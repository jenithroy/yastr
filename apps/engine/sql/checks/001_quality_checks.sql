-- Versioned Data Quality Checks (v0.1.0)
-- Every check must pass before ontology build or playbook generation proceeds.

SELECT
  'accounts_non_empty' AS check_name,
  (COUNT(*) >= 1) AS passed,
  CAST(COUNT(*) AS VARCHAR) AS actual_value,
  '>= 1' AS threshold
FROM stg_accounts

UNION ALL

SELECT
  'orders_non_empty' AS check_name,
  (COUNT(*) >= 1) AS passed,
  CAST(COUNT(*) AS VARCHAR) AS actual_value,
  '>= 1' AS threshold
FROM stg_orders

UNION ALL

SELECT
  'invoices_non_empty' AS check_name,
  (COUNT(*) >= 1) AS passed,
  CAST(COUNT(*) AS VARCHAR) AS actual_value,
  '>= 1' AS threshold
FROM stg_invoices

UNION ALL

SELECT
  'no_null_account_keys' AS check_name,
  (COUNT(*) = 0) AS passed,
  CAST(COUNT(*) AS VARCHAR) AS actual_value,
  '= 0' AS threshold
FROM stg_accounts
WHERE source_id IS NULL OR source_id = '' OR customer_name IS NULL OR customer_name = '' OR rep_code IS NULL OR rep_code = ''

UNION ALL

SELECT
  'invoice_account_referential_integrity' AS check_name,
  (COALESCE(AVG(CASE WHEN a.source_id IS NOT NULL THEN 1.0 ELSE 0.0 END), 1.0) >= 0.99) AS passed,
  CAST(ROUND(COALESCE(AVG(CASE WHEN a.source_id IS NOT NULL THEN 100.0 ELSE 0.0 END), 100.0), 2) AS VARCHAR) || '%' AS actual_value,
  '>= 99%' AS threshold
FROM stg_invoices i
LEFT JOIN stg_accounts a
  ON i.source_system = a.source_system AND i.account_source_id = a.source_id

UNION ALL

SELECT
  'order_account_referential_integrity' AS check_name,
  (COALESCE(AVG(CASE WHEN a.source_id IS NOT NULL THEN 1.0 ELSE 0.0 END), 1.0) >= 0.99) AS passed,
  CAST(ROUND(COALESCE(AVG(CASE WHEN a.source_id IS NOT NULL THEN 100.0 ELSE 0.0 END), 100.0), 2) AS VARCHAR) || '%' AS actual_value,
  '>= 99%' AS threshold
FROM stg_orders o
LEFT JOIN stg_accounts a
  ON o.source_system = a.source_system AND o.account_source_id = a.source_id

UNION ALL

SELECT
  'positive_order_line_qty' AS check_name,
  (COUNT(*) = 0) AS passed,
  CAST(COUNT(*) AS VARCHAR) AS actual_value,
  '= 0' AS threshold
FROM stg_order_lines
WHERE qty IS NULL OR qty <= 0

UNION ALL

SELECT
  'non_negative_invoice_open_balance' AS check_name,
  (COUNT(*) = 0) AS passed,
  CAST(COUNT(*) AS VARCHAR) AS actual_value,
  '= 0' AS threshold
FROM stg_invoices
WHERE open_balance IS NULL OR open_balance < 0;
