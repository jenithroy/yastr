import { gbp, type OntologyObjectType } from '@yastr/ontology';
import {
  assertSafeIdentifier,
  getZonePath,
  openDuckDB,
  queryAll,
  type StorageConfig,
} from './duckdb.js';

export interface ListObjectsParams {
  company_id: string;
  run_id: string;
  type: OntologyObjectType;
  rep_code?: string;
  search?: string;
  limit?: number;
}

export interface GetObjectProfileParams {
  company_id: string;
  run_id: string;
  type: OntologyObjectType;
  id: string;
  rep_code?: string;
}

function sqlLit(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

export async function listOntologyObjects(
  storage: StorageConfig,
  params: ListObjectsParams,
): Promise<Record<string, unknown>[]> {
  const companyId = assertSafeIdentifier('company_id', params.company_id);
  const runId = assertSafeIdentifier('run_id', params.run_id);
  const ontDir = getZonePath(storage, companyId, 'ont', runId);
  const limit = Math.min(Math.max(params.limit ?? 50, 1), 200);
  const repFilter = params.rep_code ? sqlLit(params.rep_code) : null;
  const searchPattern = params.search ? sqlLit(`%${params.search.trim().toLowerCase()}%`) : null;

  const db = await openDuckDB(storage);
  try {
    const { conn } = db;

    if (params.type === 'customer') {
      const clauses = [`c.company_id = ${sqlLit(companyId)}`];
      if (repFilter) clauses.push(`c.rep_code = ${repFilter}`);
      if (searchPattern) {
        clauses.push(`(LOWER(c.name) LIKE ${searchPattern} OR LOWER(c.postcode) LIKE ${searchPattern})`);
      }

      const rows = await queryAll<Record<string, unknown>>(
        conn,
        `
        SELECT
          c.id, c.company_id, c.name, c.postcode, c.terms_days, c.credit_limit, c.max_discount, c.rep_code, c.sources_json,
          m.revenue_12m, m.gross_margin_12m, m.days_late_avg, m.order_gap_median, m.days_since_last_order, m.credit_used
        FROM read_parquet('${ontDir}/customers.parquet') c
        LEFT JOIN read_parquet('${ontDir}/customer_metrics.parquet') m ON c.id = m.customer_id
        WHERE ${clauses.join(' AND ')}
        ORDER BY COALESCE(m.revenue_12m, 0) DESC, c.name ASC
        LIMIT ${limit}
        `,
      );

      return rows.map((r) => ({
        id: r.id,
        company_id: r.company_id,
        name: r.name,
        postcode: r.postcode,
        terms_days: r.terms_days,
        credit_limit: gbp(Number(r.credit_limit ?? 0)),
        max_discount: r.max_discount,
        rep_code: r.rep_code,
        sources: typeof r.sources_json === 'string' ? JSON.parse(r.sources_json) : [],
        metrics: {
          revenue_12m: gbp(Number(r.revenue_12m ?? 0)),
          gross_margin_12m: gbp(Number(r.gross_margin_12m ?? 0)),
          days_late_avg: Number(r.days_late_avg ?? 0),
          order_gap_median: r.order_gap_median === null ? null : Number(r.order_gap_median),
          days_since_last_order: r.days_since_last_order === null ? null : Number(r.days_since_last_order),
          credit_used: gbp(Number(r.credit_used ?? 0)),
        },
      }));
    }

    if (params.type === 'product') {
      const clauses = [`p.company_id = ${sqlLit(companyId)}`];
      if (searchPattern) {
        clauses.push(`(LOWER(p.sku) LIKE ${searchPattern} OR LOWER(p.description) LIKE ${searchPattern})`);
      }
      const rows = await queryAll<Record<string, unknown>>(
        conn,
        `
        SELECT
          p.*, m.units_per_day_90d, m.days_cover, m.stock_value
        FROM read_parquet('${ontDir}/products.parquet') p
        LEFT JOIN read_parquet('${ontDir}/product_metrics.parquet') m ON p.id = m.product_id
        WHERE ${clauses.join(' AND ')}
        ORDER BY p.sku ASC
        LIMIT ${limit}
        `,
      );
      return rows.map((r) => ({
        id: r.id,
        company_id: r.company_id,
        sku: r.sku,
        description: r.description,
        category: r.category,
        sell_price: gbp(Number(r.sell_price ?? 0)),
        cost: gbp(Number(r.cost ?? 0)),
        stock_qty: Number(r.stock_qty ?? 0),
        supplier_id: r.supplier_id,
        source: {
          source_system: r.source_system,
          source_id: r.source_id,
          synced_at: r.synced_at,
        },
        metrics: {
          units_per_day_90d: Number(r.units_per_day_90d ?? 0),
          days_cover: r.days_cover === null ? null : Number(r.days_cover),
          stock_value: gbp(Number(r.stock_value ?? 0)),
        },
      }));
    }

    if (params.type === 'invoice') {
      const clauses = [`i.company_id = ${sqlLit(companyId)}`];
      if (repFilter) clauses.push(`c.rep_code = ${repFilter}`);
      if (searchPattern) {
        clauses.push(`(LOWER(i.invoice_number) LIKE ${searchPattern} OR LOWER(c.name) LIKE ${searchPattern})`);
      }
      const rows = await queryAll<Record<string, unknown>>(
        conn,
        `
        SELECT i.*, c.name AS customer_name, c.rep_code
        FROM read_parquet('${ontDir}/invoices.parquet') i
        INNER JOIN read_parquet('${ontDir}/customers.parquet') c ON i.customer_id = c.id
        WHERE ${clauses.join(' AND ')}
        ORDER BY i.due_date ASC
        LIMIT ${limit}
        `,
      );
      return rows.map((r) => ({
        id: r.id,
        company_id: r.company_id,
        customer_id: r.customer_id,
        customer_name: r.customer_name,
        rep_code: r.rep_code,
        invoice_number: r.invoice_number,
        invoice_date: r.invoice_date,
        due_date: r.due_date,
        amount: gbp(Number(r.amount ?? 0)),
        open_balance: gbp(Number(r.open_balance ?? 0)),
        source: { source_system: r.source_system, source_id: r.source_id, synced_at: r.synced_at },
      }));
    }

    if (params.type === 'order') {
      const clauses = [`o.company_id = ${sqlLit(companyId)}`];
      if (repFilter) clauses.push(`c.rep_code = ${repFilter}`);
      if (searchPattern) {
        clauses.push(`(LOWER(o.order_number) LIKE ${searchPattern} OR LOWER(c.name) LIKE ${searchPattern})`);
      }
      const rows = await queryAll<Record<string, unknown>>(
        conn,
        `
        SELECT o.*, c.name AS customer_name, c.rep_code
        FROM read_parquet('${ontDir}/orders.parquet') o
        INNER JOIN read_parquet('${ontDir}/customers.parquet') c ON o.customer_id = c.id
        WHERE ${clauses.join(' AND ')}
        ORDER BY o.order_date DESC
        LIMIT ${limit}
        `,
      );
      return rows.map((r) => ({
        id: r.id,
        company_id: r.company_id,
        customer_id: r.customer_id,
        customer_name: r.customer_name,
        rep_code: r.rep_code,
        order_number: r.order_number,
        order_date: r.order_date,
        total_amount: gbp(Number(r.total_amount ?? 0)),
        source: { source_system: r.source_system, source_id: r.source_id, synced_at: r.synced_at },
      }));
    }

    // Generic fallback for remaining ontology objects (account, contact, rep, supplier, order_line, payment)
    const tableMap: Record<OntologyObjectType, string> = {
      customer: 'customers',
      account: 'accounts',
      contact: 'contacts',
      rep: 'reps',
      product: 'products',
      supplier: 'suppliers',
      order: 'orders',
      order_line: 'order_lines',
      invoice: 'invoices',
      payment: 'payments',
    };
    const file = tableMap[params.type];
    const customerScoped = ['account', 'contact', 'order_line', 'payment'].includes(params.type);

    if (customerScoped && repFilter) {
      return await queryAll<Record<string, unknown>>(
        conn,
        `
        SELECT t.*
        FROM read_parquet('${ontDir}/${file}.parquet') t
        INNER JOIN read_parquet('${ontDir}/customers.parquet') c ON t.customer_id = c.id
        WHERE t.company_id = ${sqlLit(companyId)} AND c.rep_code = ${repFilter}
        LIMIT ${limit}
        `,
      );
    }

    return await queryAll<Record<string, unknown>>(
      conn,
      `
      SELECT *
      FROM read_parquet('${ontDir}/${file}.parquet')
      WHERE company_id = ${sqlLit(companyId)}
      LIMIT ${limit}
      `,
    );
  } finally {
    db.close();
  }
}

export async function getOntologyObjectProfile(
  storage: StorageConfig,
  params: GetObjectProfileParams,
): Promise<Record<string, unknown> | null> {
  const companyId = assertSafeIdentifier('company_id', params.company_id);
  const runId = assertSafeIdentifier('run_id', params.run_id);
  const ontDir = getZonePath(storage, companyId, 'ont', runId);
  const repFilter = params.rep_code ? sqlLit(params.rep_code) : null;
  const idLit = sqlLit(params.id);

  const db = await openDuckDB(storage);
  try {
    const { conn } = db;

    if (params.type === 'customer') {
      const clauses = [`c.company_id = ${sqlLit(companyId)}`, `c.id = ${idLit}`];
      if (repFilter) clauses.push(`c.rep_code = ${repFilter}`);

      const [cust] = await queryAll<Record<string, unknown>>(
        conn,
        `
        SELECT
          c.*, m.revenue_12m, m.gross_margin_12m, m.days_late_avg, m.order_gap_median, m.days_since_last_order, m.credit_used
        FROM read_parquet('${ontDir}/customers.parquet') c
        LEFT JOIN read_parquet('${ontDir}/customer_metrics.parquet') m ON c.id = m.customer_id
        WHERE ${clauses.join(' AND ')}
        LIMIT 1
        `,
      );
      if (!cust) return null;

      const [accounts, contacts, reps, orders, invoices, payments] = await Promise.all([
        queryAll<Record<string, unknown>>(
          conn,
          `SELECT * FROM read_parquet('${ontDir}/accounts.parquet') WHERE company_id = ${sqlLit(companyId)} AND customer_id = ${idLit}`,
        ),
        queryAll<Record<string, unknown>>(
          conn,
          `SELECT * FROM read_parquet('${ontDir}/contacts.parquet') WHERE company_id = ${sqlLit(companyId)} AND customer_id = ${idLit} ORDER BY is_primary DESC`,
        ),
        queryAll<Record<string, unknown>>(
          conn,
          `SELECT * FROM read_parquet('${ontDir}/reps.parquet') WHERE company_id = ${sqlLit(companyId)} AND code = ${sqlLit(String(cust.rep_code))}`,
        ),
        queryAll<Record<string, unknown>>(
          conn,
          `SELECT * FROM read_parquet('${ontDir}/orders.parquet') WHERE company_id = ${sqlLit(companyId)} AND customer_id = ${idLit} ORDER BY order_date DESC LIMIT 20`,
        ),
        queryAll<Record<string, unknown>>(
          conn,
          `SELECT * FROM read_parquet('${ontDir}/invoices.parquet') WHERE company_id = ${sqlLit(companyId)} AND customer_id = ${idLit} ORDER BY due_date DESC LIMIT 20`,
        ),
        queryAll<Record<string, unknown>>(
          conn,
          `SELECT * FROM read_parquet('${ontDir}/payments.parquet') WHERE company_id = ${sqlLit(companyId)} AND customer_id = ${idLit} ORDER BY payment_date DESC LIMIT 20`,
        ),
      ]);

      return {
        object_type: 'customer',
        object: {
          id: cust.id,
          company_id: cust.company_id,
          name: cust.name,
          postcode: cust.postcode,
          terms_days: cust.terms_days,
          credit_limit: gbp(Number(cust.credit_limit ?? 0)),
          max_discount: cust.max_discount,
          rep_code: cust.rep_code,
          sources: typeof cust.sources_json === 'string' ? JSON.parse(cust.sources_json) : [],
        },
        metrics: {
          revenue_12m: gbp(Number(cust.revenue_12m ?? 0)),
          gross_margin_12m: gbp(Number(cust.gross_margin_12m ?? 0)),
          days_late_avg: Number(cust.days_late_avg ?? 0),
          order_gap_median: cust.order_gap_median === null ? null : Number(cust.order_gap_median),
          days_since_last_order: cust.days_since_last_order === null ? null : Number(cust.days_since_last_order),
          credit_used: gbp(Number(cust.credit_used ?? 0)),
        },
        linked: {
          rep: reps[0] ?? null,
          accounts: accounts.map((a) => ({
            id: a.id,
            erp_account_no: a.erp_account_no,
            source_system: a.source_system,
            source: { source_system: a.source_system, source_id: a.source_id, synced_at: a.synced_at },
          })),
          contacts: contacts.map((ct) => ({
            id: ct.id,
            person: ct.person,
            email: ct.email,
            phone: ct.phone,
            notes: ct.notes,
            is_primary: Boolean(ct.is_primary),
            source: { source_system: ct.source_system, source_id: ct.source_id, synced_at: ct.synced_at },
          })),
          orders: orders.map((o) => ({
            id: o.id,
            order_number: o.order_number,
            order_date: o.order_date,
            total_amount: gbp(Number(o.total_amount ?? 0)),
            source: { source_system: o.source_system, source_id: o.source_id, synced_at: o.synced_at },
          })),
          invoices: invoices.map((i) => ({
            id: i.id,
            invoice_number: i.invoice_number,
            invoice_date: i.invoice_date,
            due_date: i.due_date,
            amount: gbp(Number(i.amount ?? 0)),
            open_balance: gbp(Number(i.open_balance ?? 0)),
            source: { source_system: i.source_system, source_id: i.source_id, synced_at: i.synced_at },
          })),
          payments: payments.map((p) => ({
            id: p.id,
            invoice_id: p.invoice_id,
            payment_date: p.payment_date,
            amount: gbp(Number(p.amount ?? 0)),
            source: { source_system: p.source_system, source_id: p.source_id, synced_at: p.synced_at },
          })),
        },
      };
    }

    if (params.type === 'product') {
      const [prod] = await queryAll<Record<string, unknown>>(
        conn,
        `
        SELECT p.*, m.units_per_day_90d, m.days_cover, m.stock_value
        FROM read_parquet('${ontDir}/products.parquet') p
        LEFT JOIN read_parquet('${ontDir}/product_metrics.parquet') m ON p.id = m.product_id
        WHERE p.company_id = ${sqlLit(companyId)} AND p.id = ${idLit}
        LIMIT 1
        `,
      );
      if (!prod) return null;

      const [supplier] = await queryAll<Record<string, unknown>>(
        conn,
        `SELECT * FROM read_parquet('${ontDir}/suppliers.parquet') WHERE company_id = ${sqlLit(companyId)} AND id = ${sqlLit(String(prod.supplier_id))}`,
      );

      return {
        object_type: 'product',
        object: {
          id: prod.id,
          sku: prod.sku,
          description: prod.description,
          category: prod.category,
          sell_price: gbp(Number(prod.sell_price ?? 0)),
          cost: gbp(Number(prod.cost ?? 0)),
          stock_qty: Number(prod.stock_qty ?? 0),
          supplier_id: prod.supplier_id,
          source: { source_system: prod.source_system, source_id: prod.source_id, synced_at: prod.synced_at },
        },
        metrics: {
          units_per_day_90d: Number(prod.units_per_day_90d ?? 0),
          days_cover: prod.days_cover === null ? null : Number(prod.days_cover),
          stock_value: gbp(Number(prod.stock_value ?? 0)),
        },
        linked: {
          supplier: supplier ?? null,
        },
      };
    }

    return null;
  } finally {
    db.close();
  }
}
