-- Versioned Ontology Transform (v0.1.0): staging + crosswalk_resolved -> ont
-- Materializes all 10 ontology objects and all 9 derived functions into {{ONT_DIR}}/*.parquet.

CREATE OR REPLACE TABLE ont_reps AS
SELECT
  'rep_' || LOWER(code) AS id,
  '{{COMPANY_ID}}' AS company_id,
  code,
  name,
  user_id
FROM stg_reps;

CREATE OR REPLACE TABLE ont_suppliers AS
SELECT
  'sup_' || source_id AS id,
  '{{COMPANY_ID}}' AS company_id,
  code,
  name,
  lead_time_days,
  source_system,
  source_id,
  synced_at
FROM stg_suppliers;

CREATE OR REPLACE TABLE ont_products AS
SELECT
  'prd_' || source_id AS id,
  '{{COMPANY_ID}}' AS company_id,
  sku,
  description,
  category,
  sell_price,
  cost,
  stock_qty,
  'sup_' || supplier_source_id AS supplier_id,
  source_system,
  source_id,
  synced_at
FROM stg_products;

-- Golden Customer records collapsed by immutable crosswalk golden_id
CREATE OR REPLACE TABLE ont_customers AS
WITH joined AS (
  SELECT
    c.golden_id AS id,
    '{{COMPANY_ID}}' AS company_id,
    a.customer_name AS name,
    a.postcode,
    a.terms_days,
    a.credit_limit,
    a.max_discount,
    a.rep_code,
    a.source_system,
    a.source_id,
    a.synced_at,
    ROW_NUMBER() OVER (
      PARTITION BY c.golden_id
      ORDER BY CASE WHEN a.source_system = 'sage50' THEN 0 ELSE 1 END, a.source_id
    ) AS rn
  FROM stg_accounts a
  INNER JOIN crosswalk_resolved c
    ON a.source_system = c.source_system AND a.source_id = c.source_id
),
sources_agg AS (
  SELECT
    id,
    TO_JSON(LIST({'source_system': source_system, 'source_id': source_id, 'synced_at': synced_at})) AS sources_json
  FROM joined
  GROUP BY id
)
SELECT
  j.id,
  j.company_id,
  j.name,
  j.postcode,
  j.terms_days,
  j.credit_limit,
  j.max_discount,
  j.rep_code,
  s.sources_json
FROM joined j
INNER JOIN sources_agg s ON j.id = s.id
WHERE j.rn = 1;

CREATE OR REPLACE TABLE ont_accounts AS
SELECT
  'acc_' || a.source_system || '_' || a.source_id AS id,
  '{{COMPANY_ID}}' AS company_id,
  c.golden_id AS customer_id,
  a.erp_account_no,
  a.source_system,
  a.source_id,
  a.synced_at
FROM stg_accounts a
INNER JOIN crosswalk_resolved c
  ON a.source_system = c.source_system AND a.source_id = c.source_id;

CREATE OR REPLACE TABLE ont_contacts AS
SELECT
  'cnt_' || ct.source_system || '_' || ct.source_id AS id,
  '{{COMPANY_ID}}' AS company_id,
  c.golden_id AS customer_id,
  ct.person,
  ct.email,
  ct.phone,
  ct.notes,
  ct.is_primary,
  ct.source_system,
  ct.source_id,
  ct.synced_at
FROM stg_contacts ct
INNER JOIN crosswalk_resolved c
  ON ct.source_system = c.source_system AND ct.account_source_id = c.source_id;

CREATE OR REPLACE TABLE ont_orders AS
SELECT
  'ord_' || o.source_system || '_' || o.source_id AS id,
  '{{COMPANY_ID}}' AS company_id,
  c.golden_id AS customer_id,
  o.order_number,
  CAST(o.order_date AS VARCHAR) AS order_date,
  o.total_amount,
  o.source_system,
  o.source_id,
  o.synced_at
FROM stg_orders o
INNER JOIN crosswalk_resolved c
  ON o.source_system = c.source_system AND o.account_source_id = c.source_id;

CREATE OR REPLACE TABLE ont_order_lines AS
SELECT
  'oln_' || l.source_system || '_' || l.source_id AS id,
  '{{COMPANY_ID}}' AS company_id,
  'ord_' || l.source_system || '_' || l.order_source_id AS order_id,
  c.golden_id AS customer_id,
  'prd_' || l.product_source_id AS product_id,
  l.sku,
  l.qty,
  l.unit_price,
  l.discount_pct,
  l.cost_at_sale,
  l.line_total,
  l.source_system,
  l.source_id,
  l.synced_at
FROM stg_order_lines l
INNER JOIN crosswalk_resolved c
  ON l.source_system = c.source_system AND l.account_source_id = c.source_id;

CREATE OR REPLACE TABLE ont_invoices AS
SELECT
  'inv_' || i.source_system || '_' || i.source_id AS id,
  '{{COMPANY_ID}}' AS company_id,
  c.golden_id AS customer_id,
  i.invoice_number,
  CAST(i.invoice_date AS VARCHAR) AS invoice_date,
  CAST(i.due_date AS VARCHAR) AS due_date,
  i.amount,
  i.open_balance,
  i.source_system,
  i.source_id,
  i.synced_at
FROM stg_invoices i
INNER JOIN crosswalk_resolved c
  ON i.source_system = c.source_system AND i.account_source_id = c.source_id;

CREATE OR REPLACE TABLE ont_payments AS
SELECT
  'pay_' || p.source_system || '_' || p.source_id AS id,
  '{{COMPANY_ID}}' AS company_id,
  'inv_' || p.source_system || '_' || p.invoice_source_id AS invoice_id,
  c.golden_id AS customer_id,
  CAST(p.payment_date AS VARCHAR) AS payment_date,
  p.amount,
  p.source_system,
  p.source_id,
  p.synced_at
FROM stg_payments p
INNER JOIN crosswalk_resolved c
  ON p.source_system = c.source_system AND p.account_source_id = c.source_id;

-- Derived Functions (Customer): revenue_12m, gross_margin_12m, days_late_avg, order_gap_median, days_since_last_order, credit_used
CREATE OR REPLACE TABLE ont_customer_metrics AS
WITH sales_12m AS (
  SELECT
    l.customer_id,
    ROUND(COALESCE(SUM(l.line_total), 0.0), 2) AS revenue_12m,
    ROUND(COALESCE(SUM((l.unit_price * (1.0 - l.discount_pct / 100.0) - l.cost_at_sale) * l.qty), 0.0), 2) AS gross_margin_12m
  FROM ont_order_lines l
  INNER JOIN ont_orders o ON l.order_id = o.id
  WHERE CAST(o.order_date AS DATE) > DATE '{{AS_OF_DATE}}' - INTERVAL 365 DAY
    AND CAST(o.order_date AS DATE) <= DATE '{{AS_OF_DATE}}'
  GROUP BY l.customer_id
),
order_gaps AS (
  SELECT
    customer_id,
    DATE_DIFF(
      'day',
      LAG(CAST(order_date AS DATE)) OVER (PARTITION BY customer_id ORDER BY CAST(order_date AS DATE), id),
      CAST(order_date AS DATE)
    ) AS gap_days
  FROM ont_orders
),
order_cadence AS (
  SELECT
    o.customer_id,
    COUNT(*) AS order_count_all,
    DATE_DIFF('day', MAX(CAST(o.order_date AS DATE)), DATE '{{AS_OF_DATE}}') AS days_since_last_order,
    (SELECT ROUND(MEDIAN(g.gap_days), 1) FROM order_gaps g WHERE g.customer_id = o.customer_id AND g.gap_days IS NOT NULL AND g.gap_days >= 0) AS order_gap_median
  FROM ont_orders o
  GROUP BY o.customer_id
),
invoice_lateness AS (
  SELECT
    i.customer_id,
    ROUND(COALESCE(SUM(i.open_balance), 0.0), 2) AS credit_used,
    ROUND(
      COALESCE(
        AVG(
          GREATEST(
            0,
            DATE_DIFF(
              'day',
              CAST(i.due_date AS DATE),
              COALESCE(p.last_payment_date, DATE '{{AS_OF_DATE}}')
            )
          )
        ),
        0.0
      ),
      1
    ) AS days_late_avg
  FROM ont_invoices i
  LEFT JOIN (
    SELECT invoice_id, MAX(CAST(payment_date AS DATE)) AS last_payment_date
    FROM ont_payments
    GROUP BY invoice_id
  ) p ON i.id = p.invoice_id
  GROUP BY i.customer_id
)
SELECT
  c.id AS customer_id,
  c.company_id,
  c.rep_code,
  COALESCE(s.revenue_12m, 0.0) AS revenue_12m,
  COALESCE(s.gross_margin_12m, 0.0) AS gross_margin_12m,
  COALESCE(il.days_late_avg, 0.0) AS days_late_avg,
  oc.order_gap_median,
  oc.days_since_last_order,
  COALESCE(oc.order_count_all, 0) AS order_count_all,
  COALESCE(il.credit_used, 0.0) AS credit_used
FROM ont_customers c
LEFT JOIN sales_12m s ON c.id = s.customer_id
LEFT JOIN order_cadence oc ON c.id = oc.customer_id
LEFT JOIN invoice_lateness il ON c.id = il.customer_id;

-- Derived Functions (Product): units_per_day_90d, days_cover, stock_value
CREATE OR REPLACE TABLE ont_product_metrics AS
WITH sales_90d AS (
  SELECT
    l.product_id,
    COALESCE(SUM(l.qty), 0.0) / 90.0 AS units_per_day_90d
  FROM ont_order_lines l
  INNER JOIN ont_orders o ON l.order_id = o.id
  WHERE CAST(o.order_date AS DATE) > DATE '{{AS_OF_DATE}}' - INTERVAL 90 DAY
    AND CAST(o.order_date AS DATE) <= DATE '{{AS_OF_DATE}}'
  GROUP BY l.product_id
)
SELECT
  p.id AS product_id,
  p.company_id,
  ROUND(COALESCE(s.units_per_day_90d, 0.0), 2) AS units_per_day_90d,
  CASE
    WHEN COALESCE(s.units_per_day_90d, 0.0) > 0 THEN ROUND(p.stock_qty / s.units_per_day_90d, 1)
    ELSE NULL
  END AS days_cover,
  ROUND(p.stock_qty * p.cost, 2) AS stock_value
FROM ont_products p
LEFT JOIN sales_90d s ON p.id = s.product_id;

COPY ont_customers TO '{{ONT_DIR}}/customers.parquet' (FORMAT PARQUET);
COPY ont_accounts TO '{{ONT_DIR}}/accounts.parquet' (FORMAT PARQUET);
COPY ont_contacts TO '{{ONT_DIR}}/contacts.parquet' (FORMAT PARQUET);
COPY ont_reps TO '{{ONT_DIR}}/reps.parquet' (FORMAT PARQUET);
COPY ont_products TO '{{ONT_DIR}}/products.parquet' (FORMAT PARQUET);
COPY ont_suppliers TO '{{ONT_DIR}}/suppliers.parquet' (FORMAT PARQUET);
COPY ont_orders TO '{{ONT_DIR}}/orders.parquet' (FORMAT PARQUET);
COPY ont_order_lines TO '{{ONT_DIR}}/order_lines.parquet' (FORMAT PARQUET);
COPY ont_invoices TO '{{ONT_DIR}}/invoices.parquet' (FORMAT PARQUET);
COPY ont_payments TO '{{ONT_DIR}}/payments.parquet' (FORMAT PARQUET);
COPY ont_customer_metrics TO '{{ONT_DIR}}/customer_metrics.parquet' (FORMAT PARQUET);
COPY ont_product_metrics TO '{{ONT_DIR}}/product_metrics.parquet' (FORMAT PARQUET);
