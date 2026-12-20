/**
 * Temporal customer metrics (Phase B3).
 *
 * One pure function computes a customer's derived metrics as of any date from the native ledger, so
 * the API's daily snapshots, the historical backfill and live "current" reads all share one rule.
 * Field names follow ALL_DERIVED_FUNCTIONS (revenue_12m, days_late_avg, credit_used, ...) so the
 * role policy's hidden-field stripping applies to history exactly as it does to live objects.
 */

const DAY_MS = 86_400_000;

export interface LedgerInvoiceInput {
  id: string;
  invoice_date: string; // YYYY-MM-DD
  due_date: string; // YYYY-MM-DD
  amount_pence: number;
  open_balance_pence: number;
  status: string; // open | partial | paid | void
}

export interface LedgerPaymentInput {
  invoice_id: string;
  payment_date: string; // YYYY-MM-DD
  amount_pence: number;
}

export interface LedgerOrderInput {
  order_date: string; // YYYY-MM-DD
  total_pence: number;
}

export interface CustomerLedgerInput {
  invoices: readonly LedgerInvoiceInput[];
  payments: readonly LedgerPaymentInput[];
  orders: readonly LedgerOrderInput[];
}

export interface CustomerMetricValues {
  /** Invoiced revenue (non-void) dated within the trailing 365 days. */
  revenue_12m_pence: number;
  /** Total open balance (the ontology's credit_used). */
  credit_used_pence: number;
  /** Open balance on invoices already past their due date. */
  overdue_balance_pence: number;
  open_invoices: number;
  overdue_invoices: number;
  /** Mean days late over invoices paid in the last 180 days plus currently overdue invoices. */
  days_late_avg: number | null;
  late_sample: number;
  /** Mean days late over invoices paid in the last 30 days plus currently overdue invoices. */
  days_late_recent: number | null;
  recent_sample: number;
  /** Mean days late over invoices paid 31-180 days ago: the customer's usual pattern. */
  days_late_baseline: number | null;
  baseline_sample: number;
  /** Median days between purchases (orders, or invoices when the customer has no orders). */
  order_gap_median: number | null;
  days_since_last_order: number | null;
  purchase_source: 'orders' | 'invoices' | 'none';
}

export interface ComputeMetricsOptions {
  /**
   * current: balances are the ledger's open_balance (truth today).
   * reconstruct: balances are rebuilt from amounts minus payments dated on or before asOfDate, for
   * historical backfill. Invoices that are settled today but have no payment rows (e.g. marked paid
   * in the ERP before payments were synced) are left out of reconstructed balances rather than
   * shown as phantom debt.
   */
  mode?: 'current' | 'reconstruct';
}

function toDayNumber(isoDate: string): number {
  return Math.floor(Date.parse(`${isoDate.slice(0, 10)}T00:00:00Z`) / DAY_MS);
}

export function addDaysIso(isoDate: string, days: number): string {
  return new Date((toDayNumber(isoDate) + days) * DAY_MS).toISOString().slice(0, 10);
}

function mean(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  return Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 10) / 10;
}

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const value = sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  return Math.round(value * 10) / 10;
}

export function computeCustomerMetrics(
  ledger: CustomerLedgerInput,
  asOfDate: string,
  options: ComputeMetricsOptions = {},
): CustomerMetricValues {
  const mode = options.mode ?? 'current';
  const asOf = toDayNumber(asOfDate);

  const paymentsByInvoice = new Map<string, LedgerPaymentInput[]>();
  for (const p of ledger.payments) {
    if (toDayNumber(p.payment_date) > asOf) continue;
    const list = paymentsByInvoice.get(p.invoice_id) ?? [];
    list.push(p);
    paymentsByInvoice.set(p.invoice_id, list);
  }
  const hasAnyPaymentRow = new Set(ledger.payments.map((p) => p.invoice_id));

  let revenue = 0;
  let creditUsed = 0;
  let overdueBalance = 0;
  let openInvoices = 0;
  let overdueInvoices = 0;
  const lateAll: number[] = [];
  const lateRecent: number[] = [];
  const lateBaseline: number[] = [];

  for (const inv of ledger.invoices) {
    if (inv.status === 'void') continue;
    const issued = toDayNumber(inv.invoice_date);
    if (issued > asOf) continue;
    const due = toDayNumber(inv.due_date);
    if (asOf - issued < 365) revenue += inv.amount_pence;

    const pays = paymentsByInvoice.get(inv.id) ?? [];
    let openPence: number;
    if (mode === 'current') {
      openPence = Math.max(0, inv.open_balance_pence);
    } else if (inv.open_balance_pence <= 0 && !hasAnyPaymentRow.has(inv.id)) {
      continue; // settled with unknown date: excluded from reconstruction
    } else {
      const paid = pays.reduce((sum, p) => sum + p.amount_pence, 0);
      openPence = Math.max(0, inv.amount_pence - paid);
    }

    if (openPence > 0) {
      openInvoices++;
      creditUsed += openPence;
      if (due < asOf) {
        overdueInvoices++;
        overdueBalance += openPence;
        const lateSoFar = asOf - due;
        lateAll.push(lateSoFar);
        lateRecent.push(lateSoFar);
      }
      continue;
    }

    // Settled: days late is measured at the final payment, when we know it
    if (pays.length === 0) continue;
    const paidOn = Math.max(...pays.map((p) => toDayNumber(p.payment_date)));
    const daysLate = Math.max(0, paidOn - due);
    const age = asOf - paidOn;
    if (age < 180) lateAll.push(daysLate);
    if (age < 30) lateRecent.push(daysLate);
    else if (age < 180) lateBaseline.push(daysLate);
  }

  const orderDays = ledger.orders.map((o) => toDayNumber(o.order_date)).filter((d) => d <= asOf);
  const invoiceDays = ledger.invoices
    .filter((i) => i.status !== 'void')
    .map((i) => toDayNumber(i.invoice_date))
    .filter((d) => d <= asOf);
  const purchaseSource: CustomerMetricValues['purchase_source'] =
    orderDays.length > 0 ? 'orders' : invoiceDays.length > 0 ? 'invoices' : 'none';
  const purchases = [...new Set(purchaseSource === 'orders' ? orderDays : invoiceDays)].sort((a, b) => a - b);
  const gaps: number[] = [];
  for (let i = 1; i < purchases.length; i++) gaps.push(purchases[i]! - purchases[i - 1]!);

  return {
    revenue_12m_pence: revenue,
    credit_used_pence: creditUsed,
    overdue_balance_pence: overdueBalance,
    open_invoices: openInvoices,
    overdue_invoices: overdueInvoices,
    days_late_avg: mean(lateAll),
    late_sample: lateAll.length,
    days_late_recent: mean(lateRecent),
    recent_sample: lateRecent.length,
    days_late_baseline: mean(lateBaseline),
    baseline_sample: lateBaseline.length,
    order_gap_median: median(gaps),
    days_since_last_order: purchases.length > 0 ? asOf - purchases[purchases.length - 1]! : null,
    purchase_source: purchaseSource,
  };
}

export interface PaymentDriftThresholds {
  /** Minimum recent observations (paid in last 30 days or currently overdue). */
  min_recent_sample: number;
  /** Minimum baseline observations (paid 31-180 days ago). */
  min_baseline_sample: number;
  /** Recent lateness must exceed the baseline by at least this many days... */
  min_increase_days: number;
  /** ...and by at least this multiple of the baseline. */
  min_ratio: number;
}

export const PAYMENT_DRIFT_DEFAULTS: PaymentDriftThresholds = {
  min_recent_sample: 2,
  min_baseline_sample: 3,
  min_increase_days: 10,
  min_ratio: 1.5,
};

export interface PaymentDriftAssessment {
  drifting: boolean;
  days_late_baseline: number | null;
  days_late_recent: number | null;
  increase_days: number | null;
  /** Plain-English reason, also for "not enough history". */
  reason: string;
}

/**
 * Payment drift: a customer whose recent lateness is clearly worse than their own usual pattern.
 * It fires before the overdue playbook would, because it compares the customer with themselves.
 */
export function assessPaymentDrift(
  m: Pick<
    CustomerMetricValues,
    'days_late_recent' | 'recent_sample' | 'days_late_baseline' | 'baseline_sample'
  >,
  thresholds: PaymentDriftThresholds = PAYMENT_DRIFT_DEFAULTS,
): PaymentDriftAssessment {
  const base = m.days_late_baseline;
  const recent = m.days_late_recent;
  if (base === null || m.baseline_sample < thresholds.min_baseline_sample) {
    return {
      drifting: false,
      days_late_baseline: base,
      days_late_recent: recent,
      increase_days: null,
      reason: `Not enough payment history yet (${m.baseline_sample}/${thresholds.min_baseline_sample} invoices paid 31-180 days ago)`,
    };
  }
  if (recent === null || m.recent_sample < thresholds.min_recent_sample) {
    return {
      drifting: false,
      days_late_baseline: base,
      days_late_recent: recent,
      increase_days: null,
      reason: `Not enough recent activity (${m.recent_sample}/${thresholds.min_recent_sample} invoices paid or overdue in the last 30 days)`,
    };
  }
  const increase = Math.round((recent - base) * 10) / 10;
  const drifting = increase >= thresholds.min_increase_days && recent >= base * thresholds.min_ratio;
  return {
    drifting,
    days_late_baseline: base,
    days_late_recent: recent,
    increase_days: increase,
    reason: drifting
      ? `Usually pays ${base} days late; recently ${recent} days late (+${increase} days)`
      : `Recent lateness (${recent} days) is in line with the usual ${base} days`,
  };
}
