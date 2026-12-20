import { describe, expect, it } from 'vitest';
import {
  addDaysIso,
  assessPaymentDrift,
  computeCustomerMetrics,
  type CustomerLedgerInput,
  type LedgerInvoiceInput,
  type LedgerPaymentInput,
} from '../src/temporal.js';

const AS_OF = '2026-12-20';

/** Invoice due `dueAgo` days before AS_OF, paid `late` days after due (null = still open). */
function inv(id: string, dueAgo: number, late: number | null, amount = 10_000) {
  const due = addDaysIso(AS_OF, -dueAgo);
  const invoice: LedgerInvoiceInput = {
    id,
    invoice_date: addDaysIso(due, -30),
    due_date: due,
    amount_pence: amount,
    open_balance_pence: late === null ? amount : 0,
    status: late === null ? 'open' : 'paid',
  };
  const payments: LedgerPaymentInput[] =
    late === null ? [] : [{ invoice_id: id, payment_date: addDaysIso(due, late), amount_pence: amount }];
  return { invoice, payments };
}

function ledger(rows: Array<ReturnType<typeof inv>>, orders: CustomerLedgerInput['orders'] = []): CustomerLedgerInput {
  return { invoices: rows.map((r) => r.invoice), payments: rows.flatMap((r) => r.payments), orders };
}

describe('computeCustomerMetrics', () => {
  it('splits lateness into recent and baseline windows and counts open overdue as recent', () => {
    const m = computeCustomerMetrics(
      ledger([
        inv('b1', 160, 5), // paid 155 days ago, 5 late  -> baseline
        inv('b2', 120, 3), // baseline
        inv('b3', 80, 4), // baseline
        inv('r1', 40, 25), // paid 15 days ago, 25 late -> recent
        inv('o1', 30, null), // open, 30 days overdue -> recent
        inv('f1', -10, null), // open, not yet due
      ]),
      AS_OF,
    );
    expect(m.baseline_sample).toBe(3);
    expect(m.days_late_baseline).toBe(4);
    expect(m.recent_sample).toBe(2);
    expect(m.days_late_recent).toBe(27.5);
    expect(m.open_invoices).toBe(2);
    expect(m.overdue_invoices).toBe(1);
    expect(m.credit_used_pence).toBe(20_000);
    expect(m.overdue_balance_pence).toBe(10_000);
    expect(m.late_sample).toBe(5);
  });

  it('reconstructs past balances from payments and ignores settled invoices with unknown dates', () => {
    const rows = [inv('a', 60, 20), inv('b', 10, null)];
    const unknown: LedgerInvoiceInput = {
      id: 'c',
      invoice_date: addDaysIso(AS_OF, -100),
      due_date: addDaysIso(AS_OF, -70),
      amount_pence: 99_999,
      open_balance_pence: 0,
      status: 'paid',
    };
    const input = ledger(rows);
    const full = { ...input, invoices: [...input.invoices, unknown] };

    // 50 days ago: invoice a was overdue by 10 days and unpaid; b not yet issued
    const past = computeCustomerMetrics(full, addDaysIso(AS_OF, -50), { mode: 'reconstruct' });
    expect(past.credit_used_pence).toBe(10_000);
    expect(past.overdue_invoices).toBe(1);
    expect(past.days_late_recent).toBe(10);

    const now = computeCustomerMetrics(full, AS_OF);
    expect(now.credit_used_pence).toBe(10_000); // only b
  });

  it('uses orders for purchase cadence, falling back to invoices', () => {
    const orders = [
      { order_date: '2026-09-01', total_pence: 1 },
      { order_date: '2026-10-01', total_pence: 1 },
      { order_date: '2026-11-10', total_pence: 1 },
    ];
    const withOrders = computeCustomerMetrics(ledger([inv('x', 10, null)], orders), AS_OF);
    expect(withOrders.purchase_source).toBe('orders');
    expect(withOrders.order_gap_median).toBe(35);
    expect(withOrders.days_since_last_order).toBe(40);

    const fromInvoices = computeCustomerMetrics(ledger([inv('x', 70, 0), inv('y', 10, null)]), AS_OF);
    expect(fromInvoices.purchase_source).toBe('invoices');
    expect(fromInvoices.order_gap_median).toBe(60);
  });

  it('excludes void invoices and invoices issued after the as-of date', () => {
    const v = inv('v', 20, null);
    v.invoice.status = 'void';
    const m = computeCustomerMetrics(ledger([v, inv('later', -40, null)]), AS_OF);
    expect(m.credit_used_pence).toBe(0);
    expect(m.revenue_12m_pence).toBe(0);
  });
});

describe('assessPaymentDrift', () => {
  it('flags a clear worsening against the customer own baseline', () => {
    const a = assessPaymentDrift({ days_late_baseline: 4, baseline_sample: 3, days_late_recent: 27.5, recent_sample: 2 });
    expect(a.drifting).toBe(true);
    expect(a.increase_days).toBe(23.5);
    expect(a.reason).toContain('Usually pays 4 days late');
  });

  it('does not flag consistent late payers, small changes, or thin history', () => {
    expect(assessPaymentDrift({ days_late_baseline: 30, baseline_sample: 5, days_late_recent: 38, recent_sample: 3 }).drifting).toBe(false);
    expect(assessPaymentDrift({ days_late_baseline: 2, baseline_sample: 5, days_late_recent: 9, recent_sample: 3 }).drifting).toBe(false);
    const thin = assessPaymentDrift({ days_late_baseline: 1, baseline_sample: 2, days_late_recent: 40, recent_sample: 3 });
    expect(thin.drifting).toBe(false);
    expect(thin.reason).toContain('Not enough payment history');
  });
});
