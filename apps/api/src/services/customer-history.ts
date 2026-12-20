import {
  addDaysIso,
  assessPaymentDrift,
  computeCustomerMetrics,
  type CustomerLedgerInput,
  type CustomerMetricValues,
} from '@yastr/ontology';
import { getLedgerChangedAt } from './gated-compile.js';

/** Weekly points rebuilt from the dated ledger for each customer (about six months). */
export const DEFAULT_BACKFILL_WEEKS = 26;
/** Daily snapshots older than this are pruned; weekly backfill rows are kept. */
export const DAILY_RETENTION_DAYS = 400;
const BATCH_SIZE = 50;

export interface CustomerLedger extends CustomerLedgerInput {
  customer_id: string;
  name: string;
  rep_code: string;
  /** Latest write to any of this customer's ledger rows. */
  changed_at: string;
}

interface CustomerRow {
  id: string;
  name: string;
  rep_code: string;
  updated_at: string;
}
interface InvoiceRow {
  id: string;
  customer_id: string;
  invoice_date: string;
  due_date: string;
  amount_pence: number;
  open_balance_pence: number;
  status: string;
  updated_at: string;
}
interface PaymentRow {
  invoice_id: string;
  customer_id: string;
  payment_date: string;
  amount_pence: number;
  created_at: string;
}
interface OrderRow {
  customer_id: string;
  order_date: string;
  total_pence: number;
  created_at: string;
}

/** Loads the native ledger grouped by customer, optionally for a single customer. */
export async function loadCustomerLedgers(
  d1: D1Database,
  companyId: string,
  customerId?: string,
): Promise<Map<string, CustomerLedger>> {
  const filter = customerId ? ' AND customer_id = ?2' : '';
  const custFilter = customerId ? ' AND id = ?2' : '';
  const bind = (stmt: D1PreparedStatement) => (customerId ? stmt.bind(companyId, customerId) : stmt.bind(companyId));

  const [customers, invoices, payments, orders] = await Promise.all([
    bind(
      d1.prepare(`SELECT id, name, rep_code, updated_at FROM crm_customers WHERE company_id = ?1${custFilter}`),
    ).all<CustomerRow>(),
    bind(
      d1.prepare(
        `SELECT id, customer_id, invoice_date, due_date, amount_pence, open_balance_pence, status, updated_at
         FROM crm_invoices WHERE company_id = ?1${filter}`,
      ),
    ).all<InvoiceRow>(),
    bind(
      d1.prepare(
        `SELECT invoice_id, customer_id, payment_date, amount_pence, created_at
         FROM crm_payments WHERE company_id = ?1${filter}`,
      ),
    ).all<PaymentRow>(),
    bind(
      d1.prepare(
        `SELECT customer_id, order_date, total_pence, created_at
         FROM crm_orders WHERE company_id = ?1 AND status != 'cancelled'${filter}`,
      ),
    ).all<OrderRow>(),
  ]);

  const ledgers = new Map<string, CustomerLedger>();
  for (const c of customers.results ?? []) {
    ledgers.set(c.id, {
      customer_id: c.id,
      name: c.name,
      rep_code: c.rep_code,
      changed_at: c.updated_at,
      invoices: [],
      payments: [],
      orders: [],
    });
  }
  const touch = (l: CustomerLedger, ts: string) => {
    if (ts > l.changed_at) l.changed_at = ts;
  };
  for (const i of invoices.results ?? []) {
    const l = ledgers.get(i.customer_id);
    if (!l) continue;
    (l.invoices as CustomerLedger['invoices'][number][]).push(i);
    touch(l, i.updated_at);
  }
  for (const p of payments.results ?? []) {
    const l = ledgers.get(p.customer_id);
    if (!l) continue;
    (l.payments as CustomerLedger['payments'][number][]).push(p);
    touch(l, p.created_at);
  }
  for (const o of orders.results ?? []) {
    const l = ledgers.get(o.customer_id);
    if (!l) continue;
    (l.orders as CustomerLedger['orders'][number][]).push(o);
    touch(l, o.created_at);
  }
  return ledgers;
}

export function hasActivity(m: CustomerMetricValues): boolean {
  return m.purchase_source !== 'none' || m.credit_used_pence > 0 || m.late_sample > 0;
}

const SNAPSHOT_COLUMNS = `(company_id, customer_id, snapshot_date, source, rep_code, revenue_12m_pence, credit_used_pence,
  overdue_balance_pence, open_invoices, overdue_invoices, days_late_avg, late_sample, days_late_recent, recent_sample,
  days_late_baseline, baseline_sample, order_gap_median, days_since_last_order, payment_drift, computed_at)
  VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20)`;

const UPDATE_SET = `source = excluded.source, rep_code = excluded.rep_code,
  revenue_12m_pence = excluded.revenue_12m_pence, credit_used_pence = excluded.credit_used_pence,
  overdue_balance_pence = excluded.overdue_balance_pence, open_invoices = excluded.open_invoices,
  overdue_invoices = excluded.overdue_invoices, days_late_avg = excluded.days_late_avg,
  late_sample = excluded.late_sample, days_late_recent = excluded.days_late_recent,
  recent_sample = excluded.recent_sample, days_late_baseline = excluded.days_late_baseline,
  baseline_sample = excluded.baseline_sample, order_gap_median = excluded.order_gap_median,
  days_since_last_order = excluded.days_since_last_order, payment_drift = excluded.payment_drift,
  computed_at = excluded.computed_at`;

function snapshotStatement(
  d1: D1Database,
  sql: string,
  companyId: string,
  ledger: CustomerLedger,
  date: string,
  source: 'daily' | 'backfill',
  m: CustomerMetricValues,
  nowIso: string,
): D1PreparedStatement {
  const drift = assessPaymentDrift(m).drifting;
  return d1
    .prepare(sql)
    .bind(
      companyId,
      ledger.customer_id,
      date,
      source,
      ledger.rep_code,
      m.revenue_12m_pence,
      m.credit_used_pence,
      m.overdue_balance_pence,
      m.open_invoices,
      m.overdue_invoices,
      m.days_late_avg,
      m.late_sample,
      m.days_late_recent,
      m.recent_sample,
      m.days_late_baseline,
      m.baseline_sample,
      m.order_gap_median,
      m.days_since_last_order,
      drift ? 1 : 0,
      nowIso,
    );
}

async function runBatched(d1: D1Database, stmts: D1PreparedStatement[]): Promise<void> {
  for (let i = 0; i < stmts.length; i += BATCH_SIZE) {
    await d1.batch(stmts.slice(i, i + BATCH_SIZE));
  }
}

export interface CompanySnapshotSummary {
  company_id: string;
  customers: number;
  daily_rows: number;
  backfilled_customers: number;
  backfill_rows: number;
  drifting: number;
}

/**
 * Writes today's snapshot for every customer, and rebuilds weekly backfill rows for customers that
 * have none yet or whose ledger rows changed since they were last computed (or for all, on rebuild).
 * Backfill never overwrites a daily row for the same date.
 */
export async function writeCompanySnapshots(
  d1: D1Database,
  companyId: string,
  options: { asOfDate?: string; nowIso?: string; backfillWeeks?: number; rebuildBackfill?: boolean } = {},
): Promise<CompanySnapshotSummary> {
  const nowIso = options.nowIso ?? new Date().toISOString();
  const asOfDate = options.asOfDate ?? nowIso.slice(0, 10);
  const weeks = options.backfillWeeks ?? DEFAULT_BACKFILL_WEEKS;

  const [ledgers, computedRows] = await Promise.all([
    loadCustomerLedgers(d1, companyId),
    d1
      .prepare(
        `SELECT customer_id, MAX(computed_at) AS computed_at,
                SUM(CASE WHEN source = 'backfill' THEN 1 ELSE 0 END) AS backfill_rows
         FROM customer_metric_snapshots WHERE company_id = ?1 GROUP BY customer_id`,
      )
      .bind(companyId)
      .all<{ customer_id: string; computed_at: string; backfill_rows: number }>(),
  ]);
  const lastComputed = new Map((computedRows.results ?? []).map((r) => [r.customer_id, r]));

  const dailySql = `INSERT INTO customer_metric_snapshots ${SNAPSHOT_COLUMNS}
    ON CONFLICT(company_id, customer_id, snapshot_date) DO UPDATE SET ${UPDATE_SET}`;
  const backfillSql = `INSERT INTO customer_metric_snapshots ${SNAPSHOT_COLUMNS}
    ON CONFLICT(company_id, customer_id, snapshot_date) DO UPDATE SET ${UPDATE_SET}
    WHERE customer_metric_snapshots.source = 'backfill'`;

  const stmts: D1PreparedStatement[] = [];
  const summary: CompanySnapshotSummary = {
    company_id: companyId,
    customers: ledgers.size,
    daily_rows: 0,
    backfilled_customers: 0,
    backfill_rows: 0,
    drifting: 0,
  };

  for (const ledger of ledgers.values()) {
    const today = computeCustomerMetrics(ledger, asOfDate, { mode: 'current' });
    if (assessPaymentDrift(today).drifting) summary.drifting++;
    stmts.push(snapshotStatement(d1, dailySql, companyId, ledger, asOfDate, 'daily', today, nowIso));
    summary.daily_rows++;

    const prev = lastComputed.get(ledger.customer_id);
    const needsBackfill =
      weeks > 0 &&
      (options.rebuildBackfill || !prev || Number(prev.backfill_rows) === 0 || ledger.changed_at > prev.computed_at);
    if (!needsBackfill) continue;

    let wrote = 0;
    for (let k = 1; k <= weeks; k++) {
      const date = addDaysIso(asOfDate, -7 * k);
      const m = computeCustomerMetrics(ledger, date, { mode: 'reconstruct' });
      if (!hasActivity(m)) continue;
      stmts.push(snapshotStatement(d1, backfillSql, companyId, ledger, date, 'backfill', m, nowIso));
      wrote++;
    }
    if (wrote > 0) summary.backfilled_customers++;
    summary.backfill_rows += wrote;
  }

  await runBatched(d1, stmts);
  return summary;
}

export interface SnapshotCronSummary {
  companies_checked: number;
  companies_snapshotted: number;
  daily_rows: number;
  backfill_rows: number;
  drifting: number;
  pruned_rows: number;
}

/**
 * Cron: snapshot a company when it has no snapshot for today yet, or its ledger changed since
 * today's snapshot was computed. Prunes old daily rows and rows for customers that no longer exist
 * (merged away).
 */
export async function snapshotAllCompanies(
  d1: D1Database,
  nowIso: string = new Date().toISOString(),
): Promise<SnapshotCronSummary> {
  const today = nowIso.slice(0, 10);
  const companies = await d1.prepare(`SELECT id FROM companies`).all<{ id: string }>();
  const summary: SnapshotCronSummary = {
    companies_checked: 0,
    companies_snapshotted: 0,
    daily_rows: 0,
    backfill_rows: 0,
    drifting: 0,
    pruned_rows: 0,
  };

  for (const comp of companies.results ?? []) {
    summary.companies_checked++;
    const [todayRow, changedAt] = await Promise.all([
      d1
        .prepare(
          `SELECT MAX(computed_at) AS computed_at FROM customer_metric_snapshots
           WHERE company_id = ?1 AND snapshot_date = ?2 AND source = 'daily'`,
        )
        .bind(comp.id, today)
        .first<{ computed_at: string | null }>(),
      getLedgerChangedAt(d1, comp.id),
    ]);
    if (!changedAt) continue; // no native ledger yet
    const computedAt = todayRow?.computed_at ?? null;
    if (computedAt && changedAt <= computedAt) continue;

    const res = await writeCompanySnapshots(d1, comp.id, { asOfDate: today, nowIso });
    summary.companies_snapshotted++;
    summary.daily_rows += res.daily_rows;
    summary.backfill_rows += res.backfill_rows;
    summary.drifting += res.drifting;
  }

  const cutoff = addDaysIso(today, -DAILY_RETENTION_DAYS);
  const [oldRows, orphanRows] = await d1.batch([
    d1.prepare(`DELETE FROM customer_metric_snapshots WHERE source = 'daily' AND snapshot_date < ?1`).bind(cutoff),
    d1.prepare(
      `DELETE FROM customer_metric_snapshots
       WHERE NOT EXISTS (
         SELECT 1 FROM crm_customers c
         WHERE c.company_id = customer_metric_snapshots.company_id AND c.id = customer_metric_snapshots.customer_id
       )`,
    ),
  ]);
  summary.pruned_rows = Number(oldRows?.meta?.changes ?? 0) + Number(orphanRows?.meta?.changes ?? 0);
  return summary;
}

// ---------------------------------------------------------------------------------------------
// Read models
// ---------------------------------------------------------------------------------------------

export interface CompanyTrendPoint {
  date: string;
  customers: number;
  revenue_12m_pence: number;
  credit_used_pence: number;
  overdue_balance_pence: number;
  days_late_avg: number | null;
  drifting: number;
}

/**
 * Company (or rep) totals per snapshot date. Scoped by the customer's *current* rep so a sales rep
 * sees the history of the accounts they own today. Rows for merged-away customers drop out via the
 * join.
 */
export async function loadCompanyTrend(
  d1: D1Database,
  companyId: string,
  options: { repCode?: string; days?: number; asOfDate?: string } = {},
): Promise<CompanyTrendPoint[]> {
  const asOf = options.asOfDate ?? new Date().toISOString().slice(0, 10);
  const since = addDaysIso(asOf, -(options.days ?? 182));
  const repClause = options.repCode ? ' AND c.rep_code = ?3' : '';
  const stmt = d1.prepare(
    `SELECT s.snapshot_date AS date, COUNT(*) AS customers,
            SUM(s.revenue_12m_pence) AS revenue_12m_pence,
            SUM(s.credit_used_pence) AS credit_used_pence,
            SUM(s.overdue_balance_pence) AS overdue_balance_pence,
            SUM(COALESCE(s.days_late_avg, 0) * s.late_sample) AS late_weighted,
            SUM(s.late_sample) AS late_sample,
            SUM(s.payment_drift) AS drifting
     FROM customer_metric_snapshots s
     JOIN crm_customers c ON c.company_id = s.company_id AND c.id = s.customer_id
     WHERE s.company_id = ?1 AND s.snapshot_date >= ?2${repClause}
     GROUP BY s.snapshot_date
     ORDER BY s.snapshot_date`,
  );
  const rows = await (options.repCode ? stmt.bind(companyId, since, options.repCode) : stmt.bind(companyId, since)).all<{
    date: string;
    customers: number;
    revenue_12m_pence: number;
    credit_used_pence: number;
    overdue_balance_pence: number;
    late_weighted: number;
    late_sample: number;
    drifting: number;
  }>();
  return (rows.results ?? []).map((r) => ({
    date: r.date,
    customers: Number(r.customers),
    revenue_12m_pence: Number(r.revenue_12m_pence),
    credit_used_pence: Number(r.credit_used_pence),
    overdue_balance_pence: Number(r.overdue_balance_pence),
    days_late_avg: Number(r.late_sample) > 0 ? Math.round((Number(r.late_weighted) / Number(r.late_sample)) * 10) / 10 : null,
    drifting: Number(r.drifting),
  }));
}

/** The point at or before `days` before the latest point, for "change over N days" deltas. */
export function pointDaysBefore<T extends { date: string }>(points: readonly T[], days: number): T | null {
  const latest = points[points.length - 1];
  if (!latest) return null;
  const target = addDaysIso(latest.date, -days);
  let found: T | null = null;
  for (const p of points) {
    if (p.date <= target) found = p;
    else break;
  }
  return found;
}

export interface DriftingCustomerRow {
  customer_id: string;
  customer_name: string;
  rep_code: string;
  snapshot_date: string;
  days_late_baseline: number;
  days_late_recent: number;
  recent_sample: number;
  baseline_sample: number;
  credit_used_pence: number;
  overdue_balance_pence: number;
}

/** Customers flagged for payment drift on their latest daily snapshot, largest exposure first. */
export async function loadDriftingCustomers(
  d1: D1Database,
  companyId: string,
  options: { repCode?: string; limit?: number } = {},
): Promise<{ total: number; credit_used_pence: number; items: DriftingCustomerRow[] }> {
  const repClause = options.repCode ? ' AND c.rep_code = ?2' : '';
  const sql = `
    WITH latest AS (
      SELECT customer_id, MAX(snapshot_date) AS snapshot_date
      FROM customer_metric_snapshots
      WHERE company_id = ?1 AND source = 'daily'
      GROUP BY customer_id
    )
    SELECT s.customer_id, c.name AS customer_name, c.rep_code, s.snapshot_date,
           s.days_late_baseline, s.days_late_recent, s.recent_sample, s.baseline_sample,
           s.credit_used_pence, s.overdue_balance_pence
    FROM customer_metric_snapshots s
    JOIN latest l ON l.customer_id = s.customer_id AND l.snapshot_date = s.snapshot_date
    JOIN crm_customers c ON c.company_id = s.company_id AND c.id = s.customer_id
    WHERE s.company_id = ?1 AND s.payment_drift = 1${repClause}
    ORDER BY s.credit_used_pence DESC, (s.days_late_recent - s.days_late_baseline) DESC`;
  const stmt = d1.prepare(sql);
  const rows = await (options.repCode ? stmt.bind(companyId, options.repCode) : stmt.bind(companyId)).all<DriftingCustomerRow>();
  const all = rows.results ?? [];
  return {
    total: all.length,
    credit_used_pence: all.reduce((sum, r) => sum + Number(r.credit_used_pence), 0),
    items: all.slice(0, options.limit ?? 8),
  };
}
