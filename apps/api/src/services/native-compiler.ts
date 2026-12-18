import { and, desc, eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { penceToGbp } from '@yastr/ontology';
import { actions, crmContacts, crmCustomers, crmInvoices, crmOrders } from '../db/schema.js';
import { sha256Hex } from '../lib/crypto.js';

export interface NativeCompileSummary {
  overdue_actions_upserted: number;
  dormant_actions_upserted: number;
  skipped_disputed: number;
}

function daysBetweenIso(earlierIso: string, laterIso: string): number {
  const t1 = Date.parse(`${earlierIso}T00:00:00Z`);
  const t2 = Date.parse(`${laterIso}T00:00:00Z`);
  if (!Number.isFinite(t1) || !Number.isFinite(t2)) return 0;
  return Math.floor((t2 - t1) / 86_400_000);
}

function formatGbp(pence: number): string {
  return `£${(pence / 100).toLocaleString('en-GB', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

/**
 * Compiles native D1 CRM/ledger records (crm_customers, crm_invoices, crm_orders)
 * into deterministic overdue_invoices and dormant_accounts Inbox actions.
 * Idempotent: preserves existing approved/done/dismissed/resolved actions.
 */
export async function compileNativePlaybooks(
  d1: D1Database,
  companyId: string,
  asOfDate: string = new Date().toISOString().slice(0, 10),
): Promise<NativeCompileSummary> {
  const db = drizzle(d1);
  const now = new Date().toISOString();

  const [customers, contacts, openInvoices, orders] = await Promise.all([
    db.select().from(crmCustomers).where(eq(crmCustomers.companyId, companyId)),
    db
      .select()
      .from(crmContacts)
      .where(eq(crmContacts.companyId, companyId))
      .orderBy(desc(crmContacts.isPrimary), desc(crmContacts.createdAt)),
    db
      .select()
      .from(crmInvoices)
      .where(and(eq(crmInvoices.companyId, companyId), inArray(crmInvoices.status, ['open', 'partial']))),
    db.select().from(crmOrders).where(eq(crmOrders.companyId, companyId)),
  ]);

  const customerMap = new Map(customers.map((c) => [c.id, c]));
  const primaryContactMap = new Map<string, { person: string; email: string }>();
  for (const ct of contacts) {
    if (!primaryContactMap.has(ct.customerId)) {
      primaryContactMap.set(ct.customerId, { person: ct.person, email: ct.email });
    }
  }

  let overdueUpserted = 0;
  let dormantUpserted = 0;
  let skippedDisputed = 0;

  // 1. Overdue Invoices Playbook
  for (const inv of openInvoices) {
    if (inv.openBalancePence <= 0 || inv.dueDate >= asOfDate) continue;
    const cust = customerMap.get(inv.customerId);
    if (cust?.disputePaused) {
      skippedDisputed++;
      continue;
    }

    const actionId = (await sha256Hex(`${companyId}:native_overdue:${inv.id}`)).slice(0, 32);
    const daysOverdue = Math.max(1, daysBetweenIso(inv.dueDate, asOfDate));
    const customerName = cust?.name ?? inv.customerId;
    const gbpFormatted = formatGbp(inv.openBalancePence);
    const contact = primaryContactMap.get(inv.customerId);
    const recipientEmail = contact?.email ?? 'accounts@customer.example';
    const contactName = contact?.person ?? 'Accounts Payable';

    const insertRes = await d1
      .prepare(
        `INSERT OR IGNORE INTO actions
         (id, company_id, playbook, action_type, subject_type, subject_id, subject_name, rep_code, title, impact_pence, urgency, status, evidence_json, draft_json, scheduled_for, run_id, created_at, updated_at)
         VALUES (?1, ?2, 'overdue_invoices', 'send_email', 'customer', ?3, ?4, ?5, ?6, ?7, ?8, 'open', ?9, ?10, NULL, 'native_ledger', ?11, ?11)`,
      )
      .bind(
        actionId,
        companyId,
        inv.customerId,
        customerName,
        cust?.repCode ?? 'HOUSE',
        `Chase overdue invoice ${inv.invoiceNumber} (${gbpFormatted})`,
        inv.openBalancePence,
        inv.openBalancePence >= 200_000 || daysOverdue >= 14 ? 'high' : 'medium',
        JSON.stringify([
          { label: 'Invoice', value: inv.invoiceNumber },
          { label: 'Due date', value: inv.dueDate },
          { label: 'Days overdue', value: daysOverdue },
          { label: 'Open balance', value: penceToGbp(inv.openBalancePence) },
          { label: 'Source', value: 'yastr native ledger' },
        ]),
        JSON.stringify({
          to: recipientEmail,
          contact_name: contactName,
          subject: `Overdue invoice ${inv.invoiceNumber} — ${gbpFormatted}`,
          body: `Hi ${contactName},\n\nQuick reminder that invoice ${inv.invoiceNumber} for ${gbpFormatted} was due on ${inv.dueDate} (${daysOverdue} days ago).\n\nPlease let us know when payment is scheduled or if there are any queries.\n\nBest regards,\nAccounts Team`,
        }),
        now,
      )
      .run();

    if (Number(insertRes.meta?.changes ?? 0) === 1) {
      overdueUpserted++;
    }
  }

  // 2. Dormant Accounts Playbook (customers with past orders, silent >= 45 days)
  const latestOrderByCust = new Map<string, { lastDate: string; totalPence: number; count: number }>();
  for (const ord of orders) {
    if (ord.status === 'cancelled') continue;
    const prev = latestOrderByCust.get(ord.customerId);
    if (!prev) {
      latestOrderByCust.set(ord.customerId, {
        lastDate: ord.orderDate,
        totalPence: ord.totalPence,
        count: 1,
      });
    } else {
      if (ord.orderDate > prev.lastDate) prev.lastDate = ord.orderDate;
      prev.totalPence += ord.totalPence;
      prev.count += 1;
    }
  }

  for (const [customerId, stats] of latestOrderByCust.entries()) {
    const daysSilent = daysBetweenIso(stats.lastDate, asOfDate);
    if (daysSilent < 45) continue;

    const cust = customerMap.get(customerId);
    if (cust?.disputePaused) {
      skippedDisputed++;
      continue;
    }

    const avgOrderPence = Math.max(10_000, Math.round(stats.totalPence / stats.count));
    const actionId = (await sha256Hex(`${companyId}:native_dormant:${customerId}`)).slice(0, 32);
    const customerName = cust?.name ?? customerId;
    const gbpFormatted = formatGbp(avgOrderPence);
    const contact = primaryContactMap.get(customerId);
    const recipientEmail = contact?.email ?? 'buyer@customer.example';
    const contactName = contact?.person ?? 'Purchasing Team';

    const insertRes = await d1
      .prepare(
        `INSERT OR IGNORE INTO actions
         (id, company_id, playbook, action_type, subject_type, subject_id, subject_name, rep_code, title, impact_pence, urgency, status, evidence_json, draft_json, scheduled_for, run_id, created_at, updated_at)
         VALUES (?1, ?2, 'dormant_accounts', 'send_email', 'customer', ?3, ?4, ?5, ?6, ?7, ?8, 'open', ?9, ?10, NULL, 'native_ledger', ?11, ?11)`,
      )
      .bind(
        actionId,
        companyId,
        customerId,
        customerName,
        cust?.repCode ?? 'HOUSE',
        `Reactivate dormant account ${customerName} (${daysSilent}d silent)`,
        avgOrderPence,
        daysSilent >= 75 ? 'high' : 'medium',
        JSON.stringify([
          { label: 'Last order date', value: stats.lastDate },
          { label: 'Days silent', value: daysSilent },
          { label: 'Avg order value', value: penceToGbp(avgOrderPence) },
          { label: 'Source', value: 'yastr native ledger' },
        ]),
        JSON.stringify({
          to: recipientEmail,
          contact_name: contactName,
          subject: `Checking in — ${customerName}`,
          body: `Hi ${contactName},\n\nIt has been ${daysSilent} days since your last order on ${stats.lastDate} (typical order ~${gbpFormatted}).\n\nJust checking if you need any stock replenished this week or if we can help with pricing.\n\nBest regards,\nAccount Management`,
        }),
        now,
      )
      .run();

    if (Number(insertRes.meta?.changes ?? 0) === 1) {
      dormantUpserted++;
    }
  }

  return {
    overdue_actions_upserted: overdueUpserted,
    dormant_actions_upserted: dormantUpserted,
    skipped_disputed: skippedDisputed,
  };
}
