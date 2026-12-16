-- Versioned Staging Transform (v0.1.0): raw -> staging
-- Reads typed raw CSV snapshots, normalizes text/dates/amounts, deduplicates by (source_system, source_id),
-- and writes clean Parquet tables to {{STAGING_DIR}}.

CREATE OR REPLACE TABLE stg_reps AS
WITH raw_rows AS (
  SELECT * FROM read_csv('{{RAW_DIR}}/reps.csv', header=true, columns={
    'source_system': 'VARCHAR',
    'source_id': 'VARCHAR',
    'code': 'VARCHAR',
    'name': 'VARCHAR',
    'user_id': 'VARCHAR',
    'synced_at': 'VARCHAR'
  })
),
dedup AS (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY source_system, source_id ORDER BY synced_at DESC) AS rn
  FROM raw_rows
)
SELECT
  TRIM(source_system) AS source_system,
  TRIM(source_id) AS source_id,
  TRIM(code) AS code,
  TRIM(name) AS name,
  NULLIF(TRIM(user_id), '') AS user_id,
  TRIM(synced_at) AS synced_at
FROM dedup
WHERE rn = 1;

CREATE OR REPLACE TABLE stg_suppliers AS
WITH raw_rows AS (
  SELECT * FROM read_csv('{{RAW_DIR}}/suppliers.csv', header=true, columns={
    'source_system': 'VARCHAR',
    'source_id': 'VARCHAR',
    'code': 'VARCHAR',
    'name': 'VARCHAR',
    'lead_time_days': 'INTEGER',
    'synced_at': 'VARCHAR'
  })
),
dedup AS (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY source_system, source_id ORDER BY synced_at DESC) AS rn
  FROM raw_rows
)
SELECT
  TRIM(source_system) AS source_system,
  TRIM(source_id) AS source_id,
  TRIM(code) AS code,
  TRIM(name) AS name,
  CAST(lead_time_days AS INTEGER) AS lead_time_days,
  TRIM(synced_at) AS synced_at
FROM dedup
WHERE rn = 1;

CREATE OR REPLACE TABLE stg_products AS
WITH raw_rows AS (
  SELECT * FROM read_csv('{{RAW_DIR}}/products.csv', header=true, columns={
    'source_system': 'VARCHAR',
    'source_id': 'VARCHAR',
    'sku': 'VARCHAR',
    'description': 'VARCHAR',
    'category': 'VARCHAR',
    'sell_price': 'DOUBLE',
    'cost': 'DOUBLE',
    'stock_qty': 'DOUBLE',
    'supplier_source_id': 'VARCHAR',
    'synced_at': 'VARCHAR'
  })
),
dedup AS (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY source_system, source_id ORDER BY synced_at DESC) AS rn
  FROM raw_rows
)
SELECT
  TRIM(source_system) AS source_system,
  TRIM(source_id) AS source_id,
  UPPER(TRIM(sku)) AS sku,
  TRIM(description) AS description,
  TRIM(category) AS category,
  ROUND(CAST(sell_price AS DOUBLE), 2) AS sell_price,
  ROUND(CAST(cost AS DOUBLE), 2) AS cost,
  CAST(stock_qty AS DOUBLE) AS stock_qty,
  TRIM(supplier_source_id) AS supplier_source_id,
  TRIM(synced_at) AS synced_at
FROM dedup
WHERE rn = 1;

CREATE OR REPLACE TABLE stg_accounts AS
WITH raw_rows AS (
  SELECT * FROM read_csv('{{RAW_DIR}}/accounts.csv', header=true, columns={
    'source_system': 'VARCHAR',
    'source_id': 'VARCHAR',
    'erp_account_no': 'VARCHAR',
    'customer_name': 'VARCHAR',
    'postcode': 'VARCHAR',
    'terms_days': 'INTEGER',
    'credit_limit': 'DOUBLE',
    'max_discount': 'DOUBLE',
    'rep_code': 'VARCHAR',
    'synced_at': 'VARCHAR'
  })
),
dedup AS (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY source_system, source_id ORDER BY synced_at DESC) AS rn
  FROM raw_rows
)
SELECT
  TRIM(source_system) AS source_system,
  TRIM(source_id) AS source_id,
  TRIM(erp_account_no) AS erp_account_no,
  TRIM(customer_name) AS customer_name,
  UPPER(TRIM(postcode)) AS postcode,
  CAST(terms_days AS INTEGER) AS terms_days,
  ROUND(CAST(credit_limit AS DOUBLE), 2) AS credit_limit,
  ROUND(CAST(max_discount AS DOUBLE), 2) AS max_discount,
  UPPER(TRIM(rep_code)) AS rep_code,
  LOWER(REGEXP_REPLACE(COALESCE(customer_name, ''), '[^a-zA-Z0-9]', '', 'g'))
    || '|' ||
    UPPER(REGEXP_REPLACE(COALESCE(postcode, ''), '\s+', '', 'g')) AS match_key,
  TRIM(synced_at) AS synced_at
FROM dedup
WHERE rn = 1;

CREATE OR REPLACE TABLE stg_contacts AS
WITH raw_rows AS (
  SELECT * FROM read_csv('{{RAW_DIR}}/contacts.csv', header=true, columns={
    'source_system': 'VARCHAR',
    'source_id': 'VARCHAR',
    'account_source_id': 'VARCHAR',
    'person': 'VARCHAR',
    'email': 'VARCHAR',
    'phone': 'VARCHAR',
    'notes': 'VARCHAR',
    'is_primary': 'BOOLEAN',
    'synced_at': 'VARCHAR'
  })
),
dedup AS (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY source_system, source_id ORDER BY synced_at DESC) AS rn
  FROM raw_rows
)
SELECT
  TRIM(source_system) AS source_system,
  TRIM(source_id) AS source_id,
  TRIM(account_source_id) AS account_source_id,
  TRIM(person) AS person,
  LOWER(TRIM(email)) AS email,
  NULLIF(TRIM(phone), '') AS phone,
  NULLIF(TRIM(notes), '') AS notes,
  COALESCE(is_primary, FALSE) AS is_primary,
  TRIM(synced_at) AS synced_at
FROM dedup
WHERE rn = 1;

CREATE OR REPLACE TABLE stg_orders AS
WITH raw_rows AS (
  SELECT * FROM read_csv('{{RAW_DIR}}/orders.csv', header=true, columns={
    'source_system': 'VARCHAR',
    'source_id': 'VARCHAR',
    'account_source_id': 'VARCHAR',
    'order_number': 'VARCHAR',
    'order_date': 'DATE',
    'total_amount': 'DOUBLE',
    'synced_at': 'VARCHAR'
  })
),
dedup AS (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY source_system, source_id ORDER BY synced_at DESC) AS rn
  FROM raw_rows
)
SELECT
  TRIM(source_system) AS source_system,
  TRIM(source_id) AS source_id,
  TRIM(account_source_id) AS account_source_id,
  TRIM(order_number) AS order_number,
  CAST(order_date AS DATE) AS order_date,
  ROUND(CAST(total_amount AS DOUBLE), 2) AS total_amount,
  TRIM(synced_at) AS synced_at
FROM dedup
WHERE rn = 1;

CREATE OR REPLACE TABLE stg_order_lines AS
WITH raw_rows AS (
  SELECT * FROM read_csv('{{RAW_DIR}}/order_lines.csv', header=true, columns={
    'source_system': 'VARCHAR',
    'source_id': 'VARCHAR',
    'order_source_id': 'VARCHAR',
    'account_source_id': 'VARCHAR',
    'product_source_id': 'VARCHAR',
    'sku': 'VARCHAR',
    'qty': 'DOUBLE',
    'unit_price': 'DOUBLE',
    'discount_pct': 'DOUBLE',
    'cost_at_sale': 'DOUBLE',
    'line_total': 'DOUBLE',
    'synced_at': 'VARCHAR'
  })
),
dedup AS (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY source_system, source_id ORDER BY synced_at DESC) AS rn
  FROM raw_rows
)
SELECT
  TRIM(source_system) AS source_system,
  TRIM(source_id) AS source_id,
  TRIM(order_source_id) AS order_source_id,
  TRIM(account_source_id) AS account_source_id,
  TRIM(product_source_id) AS product_source_id,
  UPPER(TRIM(sku)) AS sku,
  CAST(qty AS DOUBLE) AS qty,
  ROUND(CAST(unit_price AS DOUBLE), 2) AS unit_price,
  ROUND(CAST(discount_pct AS DOUBLE), 2) AS discount_pct,
  ROUND(CAST(cost_at_sale AS DOUBLE), 2) AS cost_at_sale,
  ROUND(CAST(line_total AS DOUBLE), 2) AS line_total,
  TRIM(synced_at) AS synced_at
FROM dedup
WHERE rn = 1;

CREATE OR REPLACE TABLE stg_invoices AS
WITH raw_rows AS (
  SELECT * FROM read_csv('{{RAW_DIR}}/invoices.csv', header=true, columns={
    'source_system': 'VARCHAR',
    'source_id': 'VARCHAR',
    'account_source_id': 'VARCHAR',
    'invoice_number': 'VARCHAR',
    'invoice_date': 'DATE',
    'due_date': 'DATE',
    'amount': 'DOUBLE',
    'open_balance': 'DOUBLE',
    'synced_at': 'VARCHAR'
  })
),
dedup AS (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY source_system, source_id ORDER BY synced_at DESC) AS rn
  FROM raw_rows
)
SELECT
  TRIM(source_system) AS source_system,
  TRIM(source_id) AS source_id,
  TRIM(account_source_id) AS account_source_id,
  TRIM(invoice_number) AS invoice_number,
  CAST(invoice_date AS DATE) AS invoice_date,
  CAST(due_date AS DATE) AS due_date,
  ROUND(CAST(amount AS DOUBLE), 2) AS amount,
  ROUND(CAST(open_balance AS DOUBLE), 2) AS open_balance,
  TRIM(synced_at) AS synced_at
FROM dedup
WHERE rn = 1;

CREATE OR REPLACE TABLE stg_payments AS
WITH raw_rows AS (
  SELECT * FROM read_csv('{{RAW_DIR}}/payments.csv', header=true, columns={
    'source_system': 'VARCHAR',
    'source_id': 'VARCHAR',
    'invoice_source_id': 'VARCHAR',
    'account_source_id': 'VARCHAR',
    'payment_date': 'DATE',
    'amount': 'DOUBLE',
    'synced_at': 'VARCHAR'
  })
),
dedup AS (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY source_system, source_id ORDER BY synced_at DESC) AS rn
  FROM raw_rows
)
SELECT
  TRIM(source_system) AS source_system,
  TRIM(source_id) AS source_id,
  TRIM(invoice_source_id) AS invoice_source_id,
  TRIM(account_source_id) AS account_source_id,
  CAST(payment_date AS DATE) AS payment_date,
  ROUND(CAST(amount AS DOUBLE), 2) AS amount,
  TRIM(synced_at) AS synced_at
FROM dedup
WHERE rn = 1;

COPY stg_reps TO '{{STAGING_DIR}}/stg_reps.parquet' (FORMAT PARQUET);
COPY stg_suppliers TO '{{STAGING_DIR}}/stg_suppliers.parquet' (FORMAT PARQUET);
COPY stg_products TO '{{STAGING_DIR}}/stg_products.parquet' (FORMAT PARQUET);
COPY stg_accounts TO '{{STAGING_DIR}}/stg_accounts.parquet' (FORMAT PARQUET);
COPY stg_contacts TO '{{STAGING_DIR}}/stg_contacts.parquet' (FORMAT PARQUET);
COPY stg_orders TO '{{STAGING_DIR}}/stg_orders.parquet' (FORMAT PARQUET);
COPY stg_order_lines TO '{{STAGING_DIR}}/stg_order_lines.parquet' (FORMAT PARQUET);
COPY stg_invoices TO '{{STAGING_DIR}}/stg_invoices.parquet' (FORMAT PARQUET);
COPY stg_payments TO '{{STAGING_DIR}}/stg_payments.parquet' (FORMAT PARQUET);
