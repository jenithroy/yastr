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

interface DormantCandidateRow {
  customer_id: string;
  customer_name: string;
  rep_code: string;
  rep_name: string | null;
  contact_person: string | null;
  contact_email: string | null;
  revenue_12m: number;
  order_gap_median: number;
  days_since_last_order: number;
  order_count_all: number;
}

interface RecentOrderRow {
  order_id: string;
  order_number: string;
  order_date: string;
  total_amount: number;
  source_system: string;
  source_id: string;
  synced_at: string;
}

interface TopSkuRow {
  sku: string;
  description: string;
  total_qty: number;
}

function formatGbp(amount: number): string {
  return `£${amount.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export async function runDormantAccountsPlaybook(
  conn: DuckDBConnection,
  companyId: string,
  runId: string,
): Promise<GeneratedActionDraft[]> {
  const candidates = await queryAll<DormantCandidateRow>(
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
      r.name AS rep_name,
      ct.person AS contact_person,
      ct.email AS contact_email,
      m.revenue_12m,
      COALESCE(m.order_gap_median, 30.0) AS order_gap_median,
      m.days_since_last_order,
      m.order_count_all
    FROM ont_customers c
    INNER JOIN ont_customer_metrics m ON c.id = m.customer_id
    LEFT JOIN ont_reps r ON c.rep_code = r.code
    LEFT JOIN primary_contact ct ON c.id = ct.customer_id AND ct.rn = 1
    WHERE m.revenue_12m >= 5000.0
      AND m.order_count_all >= 3
      AND m.days_since_last_order IS NOT NULL
      AND m.days_since_last_order > GREATEST(45.0, 2.0 * COALESCE(m.order_gap_median, 30.0))
    ORDER BY m.revenue_12m DESC, c.id
    `,
  );

  const drafts: GeneratedActionDraft[] = [];

  for (const cust of candidates) {
    if (!cust.contact_email || !cust.contact_person) {
      continue;
    }

    const escId = cust.customer_id.replace(/'/g, "''");

    const recentOrders = await queryAll<RecentOrderRow>(
      conn,
      `
      SELECT id AS order_id, order_number, order_date, total_amount, source_system, source_id, synced_at
      FROM ont_orders
      WHERE customer_id = '${escId}'
      ORDER BY CAST(order_date AS DATE) DESC
      LIMIT 3
      `,
    );

    const topSkus = await queryAll<TopSkuRow>(
      conn,
      `
      SELECT l.sku, COALESCE(p.description, l.sku) AS description, SUM(l.qty) AS total_qty
      FROM ont_order_lines l
      LEFT JOIN ont_products p ON l.product_id = p.id
      WHERE l.customer_id = '${escId}'
      GROUP BY l.sku, p.description
      ORDER BY total_qty DESC
      LIMIT 3
      `,
    );

    // Expected single-cycle order value derived strictly from revenue_12m and order_gap_median
    const cyclesPerYear = Math.max(365.0 / Math.max(cust.order_gap_median, 14.0), 1.0);
    const expectedOrderValue = Math.round((cust.revenue_12m / cyclesPerYear) * 100) / 100;

    let urgency: ActionUrgency = 'low';
    if (
      cust.revenue_12m >= 25000 ||
      cust.days_since_last_order >= 3 * cust.order_gap_median
    ) {
      urgency = 'high';
    } else if (cust.revenue_12m >= 10000) {
      urgency = 'medium';
    }

    const evidence: EvidenceRow[] = recentOrders.map((o) => ({
      label: `Historical order ${o.order_number}`,
      source_system: o.source_system,
      source_id: o.source_id,
      synced_at: o.synced_at,
      fields: {
        order_number: o.order_number,
        order_date: o.order_date,
        order_total: gbp(o.total_amount),
        revenue_12m: gbp(cust.revenue_12m),
        order_gap_median_days: cust.order_gap_median,
        days_since_last_order: cust.days_since_last_order,
      },
    }));

    const skuBullets = topSkus
      .map((s) => `- ${s.sku}: ${s.description}`)
      .join('\n');

    const actionId = await computeDeterministicActionId(
      companyId,
      'dormant_accounts',
      'send_email',
      cust.customer_id,
    );

    const senderSignoff = cust.rep_name ?? 'Account Management';

    drafts.push({
      id: actionId,
      company_id: companyId,
      playbook: 'dormant_accounts',
      action_type: 'send_email',
      subject_type: 'customer',
      subject_id: cust.customer_id,
      subject_name: cust.customer_name,
      rep_code: cust.rep_code,
      title: `Re-engage dormant account (${cust.days_since_last_order}d since order, est. ${formatGbp(expectedOrderValue)}) — ${cust.customer_name}`,
      impact_pence: gbpToPence(expectedOrderValue),
      urgency,
      evidence,
      draft: {
        to: cust.contact_email,
        contact_name: cust.contact_person,
        subject: `Checking in on upcoming stock requirements — ${cust.customer_name}`,
        body: [
          `Hi ${cust.contact_person},`,
          '',
          `We noticed it has been ${cust.days_since_last_order} days since your last order (you typically reorder roughly every ${Math.round(cust.order_gap_median)} days), so I wanted to check in on any upcoming site requirements.`,
          '',
          'We have strong availability across your regular lines:',
          skuBullets,
          '',
          'Reply here if you would like current lead times or a quick quote for your next delivery.',
          '',
          'Best regards,',
          senderSignoff,
        ].join('\n'),
      },
      run_id: runId,
    });
  }

  return drafts;
}
