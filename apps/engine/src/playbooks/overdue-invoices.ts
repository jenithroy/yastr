import type { DuckDBConnection } from '@duckdb/node-api';
import {
  computeDeterministicActionId,
  gbp,
  gbpToPence,
  type ActionUrgency,
  type EvidenceRow,
} from '@yastr/ontology';
import { queryAll } from '../duckdb.js';
import type { GeneratedActionDraft } from '../types.js';

interface OverdueInvoiceRow {
  customer_id: string;
  customer_name: string;
  rep_code: string;
  contact_person: string | null;
  contact_email: string | null;
  days_late_avg: number;
  credit_used: number;
  invoice_id: string;
  invoice_number: string;
  invoice_date: string;
  due_date: string;
  days_overdue: number;
  amount: number;
  open_balance: number;
  source_system: string;
  source_id: string;
  synced_at: string;
}

function formatGbp(amount: number): string {
  return `£${amount.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export async function runOverdueInvoicesPlaybook(
  conn: DuckDBConnection,
  companyId: string,
  runId: string,
  asOfDate: string,
): Promise<GeneratedActionDraft[]> {
  const rows = await queryAll<OverdueInvoiceRow>(
    conn,
    `
    WITH primary_contact AS (
      SELECT
        customer_id,
        person,
        email,
        ROW_NUMBER() OVER (PARTITION BY customer_id ORDER BY is_primary DESC, id ASC) AS rn
      FROM ont_contacts
    )
    SELECT
      c.id AS customer_id,
      c.name AS customer_name,
      c.rep_code,
      ct.person AS contact_person,
      ct.email AS contact_email,
      COALESCE(m.days_late_avg, 0.0) AS days_late_avg,
      COALESCE(m.credit_used, 0.0) AS credit_used,
      i.id AS invoice_id,
      i.invoice_number,
      i.invoice_date,
      i.due_date,
      DATE_DIFF('day', CAST(i.due_date AS DATE), DATE '${asOfDate}') AS days_overdue,
      i.amount,
      i.open_balance,
      i.source_system,
      i.source_id,
      i.synced_at
    FROM ont_invoices i
    INNER JOIN ont_customers c ON i.customer_id = c.id
    LEFT JOIN ont_customer_metrics m ON c.id = m.customer_id
    LEFT JOIN primary_contact ct ON c.id = ct.customer_id AND ct.rn = 1
    WHERE i.open_balance > 0
      AND DATE_DIFF('day', CAST(i.due_date AS DATE), DATE '${asOfDate}') >= 7
    ORDER BY c.id, days_overdue DESC, i.invoice_number
    `,
  );

  const grouped = new Map<string, OverdueInvoiceRow[]>();
  for (const row of rows) {
    const list = grouped.get(row.customer_id) ?? [];
    list.push(row);
    grouped.set(row.customer_id, list);
  }

  const drafts: GeneratedActionDraft[] = [];

  for (const [customerId, invs] of grouped.entries()) {
    const first = invs[0]!;
    if (!first.contact_email || !first.contact_person) {
      continue;
    }

    const totalOverdue = Math.round(invs.reduce((acc, r) => acc + r.open_balance, 0) * 100) / 100;
    const maxDaysOverdue = Math.max(...invs.map((r) => r.days_overdue));

    let urgency: ActionUrgency = 'low';
    if (maxDaysOverdue >= 30 || totalOverdue >= 5000) {
      urgency = 'high';
    } else if (maxDaysOverdue >= 14 || totalOverdue >= 1000) {
      urgency = 'medium';
    }

    const evidence: EvidenceRow[] = invs.map((r) => ({
      label: `Overdue invoice ${r.invoice_number}`,
      source_system: r.source_system,
      source_id: r.source_id,
      synced_at: r.synced_at,
      fields: {
        invoice_id: r.invoice_id,
        invoice_number: r.invoice_number,
        invoice_date: r.invoice_date,
        due_date: r.due_date,
        days_overdue: r.days_overdue,
        invoice_amount: gbp(r.amount),
        open_balance: gbp(r.open_balance),
        customer_days_late_avg: r.days_late_avg,
      },
    }));

    const invoiceLines = invs
      .map(
        (r) =>
          `- ${r.invoice_number} (due ${r.due_date}, ${r.days_overdue} days overdue): ${formatGbp(r.open_balance)}`,
      )
      .join('\n');

    const actionId = await computeDeterministicActionId(
      companyId,
      'overdue_invoices',
      'send_email',
      customerId,
    );

    drafts.push({
      id: actionId,
      company_id: companyId,
      playbook: 'overdue_invoices',
      action_type: 'send_email',
      subject_type: 'customer',
      subject_id: customerId,
      subject_name: first.customer_name,
      rep_code: first.rep_code,
      title: `Chase ${invs.length} overdue invoice${invs.length > 1 ? 's' : ''} (${formatGbp(totalOverdue)}) — ${first.customer_name}`,
      impact_pence: gbpToPence(totalOverdue),
      urgency,
      evidence,
      draft: {
        to: first.contact_email,
        contact_name: first.contact_person,
        subject: `Payment reminder: ${formatGbp(totalOverdue)} overdue on account (${first.customer_name})`,
        body: [
          `Hi ${first.contact_person},`,
          '',
          `Our records show ${invs.length === 1 ? 'an overdue invoice' : `${invs.length} overdue invoices`} totalling ${formatGbp(totalOverdue)} on the ${first.customer_name} account:`,
          '',
          invoiceLines,
          '',
          'Could you confirm when payment is scheduled, or let us know if you need copy invoices resent?',
          '',
          'Kind regards,',
          'Accounts Receivable',
        ].join('\n'),
      },
      run_id: runId,
    });
  }

  return drafts;
}
