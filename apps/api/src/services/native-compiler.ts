import { and, desc, eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { z } from 'zod';
import { penceToGbp } from '@yastr/ontology';
import {
  actionOutcomes,
  actions,
  companies,
  crmContacts,
  crmCustomers,
  crmInvoices,
  crmOrders,
  playbookRules,
} from '../db/schema.js';
import { randomId, sha256Hex } from '../lib/crypto.js';
import { getNativeDqFreezeState } from './dq-gates.js';

export type PlaybookKey = 'overdue_invoices' | 'dormant_accounts';

export const OverdueRuleConfigSchema = z.object({
  min_days_overdue: z.number().int().min(1).max(365).default(1),
  high_urgency_days: z.number().int().min(1).max(365).default(14),
  min_balance_pence: z.number().int().min(1).max(100_000_000).default(1),
  high_urgency_pence: z.number().int().min(1).max(100_000_000).default(200_000),
});

export const DormantRuleConfigSchema = z.object({
  min_days_silent: z.number().int().min(7).max(365).default(45),
  high_urgency_days: z.number().int().min(7).max(365).default(75),
  min_avg_order_pence: z.number().int().min(0).max(100_000_000).default(0),
});

export type OverdueRuleConfig = z.infer<typeof OverdueRuleConfigSchema>;
export type DormantRuleConfig = z.infer<typeof DormantRuleConfigSchema>;

export interface EffectiveOverdueRule {
  playbook: 'overdue_invoices';
  enabled: boolean;
  config: OverdueRuleConfig;
  subject_template: string;
  body_template: string;
  updated_at: string | null;
  /** Monotonic per-company rule version; 0 means the built-in defaults are in effect. */
  version: number;
}

export interface EffectiveDormantRule {
  playbook: 'dormant_accounts';
  enabled: boolean;
  config: DormantRuleConfig;
  subject_template: string;
  body_template: string;
  updated_at: string | null;
  /** Monotonic per-company rule version; 0 means the built-in defaults are in effect. */
  version: number;
}

export interface EffectivePlaybookRules {
  overdue_invoices: EffectiveOverdueRule;
  dormant_accounts: EffectiveDormantRule;
}

export const DEFAULT_OVERDUE_CONFIG: OverdueRuleConfig = {
  min_days_overdue: 1,
  high_urgency_days: 14,
  min_balance_pence: 1,
  high_urgency_pence: 200_000,
};

export const DEFAULT_DORMANT_CONFIG: DormantRuleConfig = {
  min_days_silent: 45,
  high_urgency_days: 75,
  min_avg_order_pence: 0,
};

export const DEFAULT_OVERDUE_SUBJECT = 'Overdue invoice {{invoice_number}} — {{amount_gbp}}';
export const DEFAULT_OVERDUE_BODY =
  'Hi {{contact_name}},\n\nQuick reminder that invoice {{invoice_number}} for {{amount_gbp}} was due on {{due_date}} ({{days_overdue}} days ago).\n\nPlease let us know when payment is scheduled or if there are any queries.\n\nBest regards,\nAccounts Team';

export const DEFAULT_DORMANT_SUBJECT = 'Checking in — {{customer_name}}';
export const DEFAULT_DORMANT_BODY =
  'Hi {{contact_name}},\n\nIt has been {{days_silent}} days since your last order on {{last_order_date}} (typical order ~{{avg_order_gbp}}).\n\nJust checking if you need any stock replenished this week or if we can help with pricing.\n\nBest regards,\nAccount Management';

export interface NativeCompilePreviewItem {
  action_id: string;
  playbook: PlaybookKey;
  operation: 'insert' | 'update';
  subject_id: string;
  subject_name: string;
  title: string;
  impact_pence: number;
  urgency: 'high' | 'medium' | 'low';
  draft: {
    to: string;
    contact_name: string;
    subject: string;
    body: string;
  };
}

export interface NativeCompileSummary {
  dry_run: boolean;
  overdue_actions_upserted: number;
  overdue_actions_updated: number;
  dormant_actions_upserted: number;
  dormant_actions_updated: number;
  skipped_disputed: number;
  skipped_duplicate_subject: number;
  resolved_actions: number;
  /** True when the latest native DQ run tripped a circuit breaker; no actions were written. */
  frozen: boolean;
  frozen_reason: string | null;
  failed_gates: string[];
  dq_run_id: string | null;
  preview?: NativeCompilePreviewItem[];
}

export interface NativeCompileOptions {
  dryRun?: boolean;
}

function daysBetweenIso(earlierIso: string, laterIso: string): number {
  const t1 = Date.parse(`${earlierIso}T00:00:00Z`);
  const t2 = Date.parse(`${laterIso}T00:00:00Z`);
  if (!Number.isFinite(t1) || !Number.isFinite(t2)) return 0;
  return Math.floor((t2 - t1) / 86_400_000);
}

export function formatGbp(pence: number): string {
  return `£${(pence / 100).toLocaleString('en-GB', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

/**
 * Safe placeholder interpolation for email templates.
 * Replaces `{{key}}` tokens from the allowlisted vars map without eval.
 */
export function renderTemplate(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (match, key: string) => {
    if (Object.prototype.hasOwnProperty.call(vars, key)) {
      return String(vars[key]);
    }
    return match;
  });
}

export async function nativeOverdueActionId(companyId: string, invoiceId: string): Promise<string> {
  return (await sha256Hex(`${companyId}:native_overdue:${invoiceId}`)).slice(0, 32);
}

export async function nativeDormantActionId(companyId: string, customerId: string): Promise<string> {
  return (await sha256Hex(`${companyId}:native_dormant:${customerId}`)).slice(0, 32);
}

/**
 * Loads effective playbook rules for a company, merging stored overrides with defaults.
 */
export async function getEffectivePlaybookRules(
  d1: D1Database,
  companyId: string,
): Promise<EffectivePlaybookRules> {
  const db = drizzle(d1);
  const rows = await db
    .select()
    .from(playbookRules)
    .where(eq(playbookRules.companyId, companyId));

  const overdueRow = rows.find((r) => r.playbook === 'overdue_invoices');
  const dormantRow = rows.find((r) => r.playbook === 'dormant_accounts');

  const parsedOverdue = overdueRow
    ? OverdueRuleConfigSchema.safeParse(safeJsonParse(overdueRow.configJson))
    : null;
  const parsedDormant = dormantRow
    ? DormantRuleConfigSchema.safeParse(safeJsonParse(dormantRow.configJson))
    : null;

  return {
    overdue_invoices: {
      playbook: 'overdue_invoices',
      enabled: overdueRow ? overdueRow.enabled : true,
      config: parsedOverdue?.success ? parsedOverdue.data : { ...DEFAULT_OVERDUE_CONFIG },
      subject_template: overdueRow?.subjectTemplate ?? DEFAULT_OVERDUE_SUBJECT,
      body_template: overdueRow?.bodyTemplate ?? DEFAULT_OVERDUE_BODY,
      updated_at: overdueRow?.updatedAt ?? null,
      version: overdueRow?.version ?? 0,
    },
    dormant_accounts: {
      playbook: 'dormant_accounts',
      enabled: dormantRow ? dormantRow.enabled : true,
      config: parsedDormant?.success ? parsedDormant.data : { ...DEFAULT_DORMANT_CONFIG },
      subject_template: dormantRow?.subjectTemplate ?? DEFAULT_DORMANT_SUBJECT,
      body_template: dormantRow?.bodyTemplate ?? DEFAULT_DORMANT_BODY,
      updated_at: dormantRow?.updatedAt ?? null,
      version: dormantRow?.version ?? 0,
    },
  };
}

export function formatRuleVersion(rule: { version: number }): string {
  return rule.version > 0 ? `v${rule.version}` : 'v0 (defaults)';
}

function safeJsonParse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

export async function upsertPlaybookRule(
  d1: D1Database,
  companyId: string,
  playbook: PlaybookKey,
  patch: {
    enabled?: boolean;
    config?: Record<string, unknown>;
    subject_template?: string;
    body_template?: string;
  },
  userId: string,
  meta?: {
    changeSource?: 'manual_edit' | 'rule_pr_promoted' | 'rollback';
    prId?: string | null;
  },
): Promise<EffectiveOverdueRule | EffectiveDormantRule> {
  const current = await getEffectivePlaybookRules(d1, companyId);
  const existing = current[playbook];
  const now = new Date().toISOString();

  const mergedConfig =
    playbook === 'overdue_invoices'
      ? OverdueRuleConfigSchema.parse({ ...existing.config, ...(patch.config ?? {}) })
      : DormantRuleConfigSchema.parse({ ...existing.config, ...(patch.config ?? {}) });

  const enabled = patch.enabled ?? existing.enabled;
  const subjectTemplate = patch.subject_template ?? existing.subject_template;
  const bodyTemplate = patch.body_template ?? existing.body_template;

  await d1
    .prepare(
      `INSERT INTO playbook_rules
       (company_id, playbook, enabled, config_json, subject_template, body_template, updated_by, updated_at, version)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 1)
       ON CONFLICT(company_id, playbook) DO UPDATE SET
         version = playbook_rules.version + 1,
         enabled = excluded.enabled,
         config_json = excluded.config_json,
         subject_template = excluded.subject_template,
         body_template = excluded.body_template,
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at`,
    )
    .bind(
      companyId,
      playbook,
      enabled ? 1 : 0,
      JSON.stringify(mergedConfig),
      subjectTemplate,
      bodyTemplate,
      userId,
      now,
    )
    .run();

  const nextVersion = existing.version + 1;
  await d1
    .prepare(
      `INSERT OR REPLACE INTO rule_versions
       (id, company_id, playbook, version, enabled, config_json, subject_template, body_template, change_source, pr_id, created_by, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)`,
    )
    .bind(
      randomId('rv'),
      companyId,
      playbook,
      nextVersion,
      enabled ? 1 : 0,
      JSON.stringify(mergedConfig),
      subjectTemplate,
      bodyTemplate,
      meta?.changeSource ?? 'manual_edit',
      meta?.prId ?? null,
      userId,
      now,
    )
    .run();

  if (playbook === 'overdue_invoices') {
    return {
      playbook: 'overdue_invoices',
      enabled,
      config: mergedConfig as OverdueRuleConfig,
      subject_template: subjectTemplate,
      body_template: bodyTemplate,
      updated_at: now,
      version: nextVersion,
    };
  }
  return {
    playbook: 'dormant_accounts',
    enabled,
    config: mergedConfig as DormantRuleConfig,
    subject_template: subjectTemplate,
    body_template: bodyTemplate,
    updated_at: now,
    version: nextVersion,
  };
}

/**
 * Compiles native D1 CRM/ledger records (crm_customers, crm_invoices, crm_orders)
 * into deterministic overdue_invoices and dormant_accounts Inbox actions using
 * per-company playbook_rules.
 *
 * - Idempotent: never overwrites approved/scheduled/done/dismissed/resolved actions.
 * - Refreshes open actions if balances, thresholds, or templates changed.
 * - Resolves stale open/scheduled native actions whose invoice is paid or customer reordered.
 */
export async function compileNativePlaybooks(
  d1: D1Database,
  companyId: string,
  asOfDate: string = new Date().toISOString().slice(0, 10),
  options: NativeCompileOptions = {},
): Promise<NativeCompileSummary> {
  const dryRun = Boolean(options.dryRun);
  const db = drizzle(d1);
  const now = new Date().toISOString();

  // SPEC 03 circuit breaker: every compile path (CSV import, manual compile, invoice create,
  // accounting sync, cron) passes through here, so the freeze is enforced in one place.
  // Dry runs still compute a preview so operators can see what would happen once unfrozen.
  const freeze = await getNativeDqFreezeState(d1, companyId);
  const freezeFields = {
    frozen: freeze.frozen,
    frozen_reason: freeze.reason,
    failed_gates: freeze.failed_gates,
    dq_run_id: freeze.run_id,
  };
  if (freeze.frozen && !dryRun) {
    return {
      dry_run: false,
      overdue_actions_upserted: 0,
      overdue_actions_updated: 0,
      dormant_actions_upserted: 0,
      dormant_actions_updated: 0,
      skipped_disputed: 0,
      skipped_duplicate_subject: 0,
      resolved_actions: 0,
      ...freezeFields,
    };
  }

  const [rules, customers, contacts, allInvoices, orders, existingActions] = await Promise.all([
    getEffectivePlaybookRules(d1, companyId),
    db.select().from(crmCustomers).where(eq(crmCustomers.companyId, companyId)),
    db
      .select()
      .from(crmContacts)
      .where(eq(crmContacts.companyId, companyId))
      .orderBy(desc(crmContacts.isPrimary), desc(crmContacts.createdAt)),
    db.select().from(crmInvoices).where(eq(crmInvoices.companyId, companyId)),
    db.select().from(crmOrders).where(eq(crmOrders.companyId, companyId)),
    db.select().from(actions).where(eq(actions.companyId, companyId)),
  ]);

  const customerMap = new Map(customers.map((c) => [c.id, c]));
  const primaryContactMap = new Map<string, { person: string; email: string }>();
  for (const ct of contacts) {
    if (!primaryContactMap.has(ct.customerId)) {
      primaryContactMap.set(ct.customerId, { person: ct.person, email: ct.email });
    }
  }
  const existingActionMap = new Map(existingActions.map((a) => [a.id, a]));

  // Live dormant actions per customer, regardless of action id. After an identity merge a
  // customer can hold a dormant action minted under the duplicate's id; never add a second one.
  const liveDormantBySubject = new Map<string, typeof existingActions>();
  for (const a of existingActions) {
    if (
      a.playbook === 'dormant_accounts' &&
      (a.status === 'open' || a.status === 'scheduled' || a.status === 'approved')
    ) {
      const list = liveDormantBySubject.get(a.subjectId) ?? [];
      list.push(a);
      liveDormantBySubject.set(a.subjectId, list);
    }
  }

  let overdueUpserted = 0;
  let overdueUpdated = 0;
  let dormantUpserted = 0;
  let dormantUpdated = 0;
  let skippedDisputed = 0;
  let skippedDuplicateSubject = 0;
  let resolvedActions = 0;
  const preview: NativeCompilePreviewItem[] = [];

  // 1. Overdue Invoices Playbook
  const overdueRule = rules.overdue_invoices;
  const openInvoices = allInvoices.filter((inv) => inv.status === 'open' || inv.status === 'partial');
  const activeOverdueActionIds = new Set<string>();

  if (overdueRule.enabled) {
    for (const inv of openInvoices) {
      const daysOverdue = daysBetweenIso(inv.dueDate, asOfDate);
      if (
        inv.openBalancePence < overdueRule.config.min_balance_pence ||
        daysOverdue < overdueRule.config.min_days_overdue
      ) {
        continue;
      }

      const cust = customerMap.get(inv.customerId);
      if (cust?.disputePaused) {
        skippedDisputed++;
        continue;
      }

      const actionId = await nativeOverdueActionId(companyId, inv.id);
      activeOverdueActionIds.add(actionId);

      const customerName = cust?.name ?? inv.customerId;
      const gbpFormatted = formatGbp(inv.openBalancePence);
      const contact = primaryContactMap.get(inv.customerId);
      const recipientEmail = contact?.email ?? 'accounts@customer.example';
      const contactName = contact?.person ?? 'Accounts Payable';

      const urgency: 'high' | 'medium' =
        inv.openBalancePence >= overdueRule.config.high_urgency_pence ||
        daysOverdue >= overdueRule.config.high_urgency_days
          ? 'high'
          : 'medium';

      const title = `Chase overdue invoice ${inv.invoiceNumber} (${gbpFormatted})`;
      const evidenceJson = JSON.stringify([
        { label: 'Invoice', value: inv.invoiceNumber },
        { label: 'Due date', value: inv.dueDate },
        { label: 'Days overdue', value: daysOverdue },
        { label: 'Open balance', value: penceToGbp(inv.openBalancePence) },
        { label: 'Source', value: 'yastr native ledger' },
      ]);

      const templateVars = {
        contact_name: contactName,
        customer_name: customerName,
        invoice_number: inv.invoiceNumber,
        due_date: inv.dueDate,
        days_overdue: daysOverdue,
        amount_gbp: gbpFormatted,
      };
      const draftObj = {
        to: recipientEmail,
        contact_name: contactName,
        subject: renderTemplate(overdueRule.subject_template, templateVars),
        body: renderTemplate(overdueRule.body_template, templateVars),
      };
      const draftJson = JSON.stringify(draftObj);

      const existing = existingActionMap.get(actionId);
      if (!existing) {
        if (dryRun) {
          overdueUpserted++;
          preview.push({
            action_id: actionId,
            playbook: 'overdue_invoices',
            operation: 'insert',
            subject_id: inv.customerId,
            subject_name: customerName,
            title,
            impact_pence: inv.openBalancePence,
            urgency,
            draft: draftObj,
          });
        } else {
          const insertRes = await d1
            .prepare(
              `INSERT OR IGNORE INTO actions
               (id, company_id, playbook, action_type, subject_type, subject_id, subject_name, rep_code, title, impact_pence, urgency, status, evidence_json, draft_json, scheduled_for, run_id, created_at, updated_at, rule_version, dq_run_id)
               VALUES (?1, ?2, 'overdue_invoices', 'send_email', 'customer', ?3, ?4, ?5, ?6, ?7, ?8, 'open', ?9, ?10, NULL, 'native_ledger', ?11, ?11, ?12, ?13)`,
            )
            .bind(
              actionId,
              companyId,
              inv.customerId,
              customerName,
              cust?.repCode ?? 'HOUSE',
              title,
              inv.openBalancePence,
              urgency,
              evidenceJson,
              draftJson,
              now,
              overdueRule.version,
              freeze.run_id,
            )
            .run();
          if (Number(insertRes.meta?.changes ?? 0) === 1) {
            overdueUpserted++;
          }
        }
      } else if (existing.status === 'open') {
        const changed =
          existing.impactPence !== inv.openBalancePence ||
          existing.urgency !== urgency ||
          existing.title !== title ||
          existing.draftJson !== draftJson ||
          existing.evidenceJson !== evidenceJson;
        if (changed) {
          if (dryRun) {
            overdueUpdated++;
            preview.push({
              action_id: actionId,
              playbook: 'overdue_invoices',
              operation: 'update',
              subject_id: inv.customerId,
              subject_name: customerName,
              title,
              impact_pence: inv.openBalancePence,
              urgency,
              draft: draftObj,
            });
          } else {
            const updateRes = await d1
              .prepare(
                `UPDATE actions
                 SET title = ?1, impact_pence = ?2, urgency = ?3, evidence_json = ?4, draft_json = ?5, updated_at = ?6,
                     rule_version = ?9, dq_run_id = ?10
                 WHERE company_id = ?7 AND id = ?8 AND status = 'open'`,
              )
              .bind(title, inv.openBalancePence, urgency, evidenceJson, draftJson, now, companyId, actionId, overdueRule.version, freeze.run_id)
              .run();
            if (Number(updateRes.meta?.changes ?? 0) === 1) {
              overdueUpdated++;
            }
          }
        }
      }
    }
  }

  // Resolve stale native overdue actions whose underlying invoice is now paid or void
  for (const inv of allInvoices) {
    if (inv.status === 'paid' || inv.status === 'void' || inv.openBalancePence <= 0) {
      const actionId = await nativeOverdueActionId(companyId, inv.id);
      const existing = existingActionMap.get(actionId);
      if (existing && (existing.status === 'open' || existing.status === 'scheduled')) {
        if (dryRun) {
          resolvedActions++;
        } else {
          const res = await d1
            .prepare(
              `UPDATE actions SET status = 'resolved', updated_at = ?1
               WHERE company_id = ?2 AND id = ?3 AND status IN ('open', 'scheduled')`,
            )
            .bind(now, companyId, actionId)
            .run();
          if (Number(res.meta?.changes ?? 0) === 1) {
            resolvedActions++;
          }
        }
      }
    }
  }

  // 2. Dormant Accounts Playbook (customers with past orders, silent >= min_days_silent)
  const dormantRule = rules.dormant_accounts;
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
    const actionId = await nativeDormantActionId(companyId, customerId);
    const existing = existingActionMap.get(actionId);

    // If customer placed a recent order within threshold, resolve any open/scheduled dormant action
    if (daysSilent < dormantRule.config.min_days_silent) {
      const toResolve = (liveDormantBySubject.get(customerId) ?? []).filter(
        (a) => a.status === 'open' || a.status === 'scheduled',
      );
      for (const act of toResolve) {
        if (dryRun) {
          resolvedActions++;
        } else {
          const res = await d1
            .prepare(
              `UPDATE actions SET status = 'resolved', updated_at = ?1
               WHERE company_id = ?2 AND id = ?3 AND status IN ('open', 'scheduled')`,
            )
            .bind(now, companyId, act.id)
            .run();
          if (Number(res.meta?.changes ?? 0) === 1) {
            resolvedActions++;
          }
        }
      }
      continue;
    }

    if (!dormantRule.enabled) continue;

    const cust = customerMap.get(customerId);
    if (cust?.disputePaused) {
      skippedDisputed++;
      continue;
    }

    const rawAvgPence = Math.round(stats.totalPence / stats.count);
    if (rawAvgPence < dormantRule.config.min_avg_order_pence) continue;

    const avgOrderPence = Math.max(10_000, rawAvgPence);
    const customerName = cust?.name ?? customerId;
    const gbpFormatted = formatGbp(avgOrderPence);
    const contact = primaryContactMap.get(customerId);
    const recipientEmail = contact?.email ?? 'buyer@customer.example';
    const contactName = contact?.person ?? 'Purchasing Team';
    const urgency: 'high' | 'medium' =
      daysSilent >= dormantRule.config.high_urgency_days ? 'high' : 'medium';

    const title = `Reactivate dormant account ${customerName} (${daysSilent}d silent)`;
    const evidenceJson = JSON.stringify([
      { label: 'Last order date', value: stats.lastDate },
      { label: 'Days silent', value: daysSilent },
      { label: 'Avg order value', value: penceToGbp(avgOrderPence) },
      { label: 'Source', value: 'yastr native ledger' },
    ]);

    const templateVars = {
      contact_name: contactName,
      customer_name: customerName,
      last_order_date: stats.lastDate,
      days_silent: daysSilent,
      avg_order_gbp: gbpFormatted,
    };
    const draftObj = {
      to: recipientEmail,
      contact_name: contactName,
      subject: renderTemplate(dormantRule.subject_template, templateVars),
      body: renderTemplate(dormantRule.body_template, templateVars),
    };
    const draftJson = JSON.stringify(draftObj);

    if (!existing && (liveDormantBySubject.get(customerId) ?? []).length > 0) {
      skippedDuplicateSubject++;
      continue;
    }

    if (!existing) {
      if (dryRun) {
        dormantUpserted++;
        preview.push({
          action_id: actionId,
          playbook: 'dormant_accounts',
          operation: 'insert',
          subject_id: customerId,
          subject_name: customerName,
          title,
          impact_pence: avgOrderPence,
          urgency,
          draft: draftObj,
        });
      } else {
        const insertRes = await d1
          .prepare(
            `INSERT OR IGNORE INTO actions
             (id, company_id, playbook, action_type, subject_type, subject_id, subject_name, rep_code, title, impact_pence, urgency, status, evidence_json, draft_json, scheduled_for, run_id, created_at, updated_at, rule_version, dq_run_id)
             VALUES (?1, ?2, 'dormant_accounts', 'send_email', 'customer', ?3, ?4, ?5, ?6, ?7, ?8, 'open', ?9, ?10, NULL, 'native_ledger', ?11, ?11, ?12, ?13)`,
          )
          .bind(
            actionId,
            companyId,
            customerId,
            customerName,
            cust?.repCode ?? 'HOUSE',
            title,
            avgOrderPence,
            urgency,
            evidenceJson,
            draftJson,
            now,
            dormantRule.version,
            freeze.run_id,
          )
          .run();
        if (Number(insertRes.meta?.changes ?? 0) === 1) {
          dormantUpserted++;
        }
      }
    } else if (existing.status === 'open') {
      const changed =
        existing.impactPence !== avgOrderPence ||
        existing.urgency !== urgency ||
        existing.title !== title ||
        existing.draftJson !== draftJson ||
        existing.evidenceJson !== evidenceJson;
      if (changed) {
        if (dryRun) {
          dormantUpdated++;
          preview.push({
            action_id: actionId,
            playbook: 'dormant_accounts',
            operation: 'update',
            subject_id: customerId,
            subject_name: customerName,
            title,
            impact_pence: avgOrderPence,
            urgency,
            draft: draftObj,
          });
        } else {
          const updateRes = await d1
            .prepare(
              `UPDATE actions
               SET title = ?1, impact_pence = ?2, urgency = ?3, evidence_json = ?4, draft_json = ?5, updated_at = ?6,
                   rule_version = ?9, dq_run_id = ?10
               WHERE company_id = ?7 AND id = ?8 AND status = 'open'`,
            )
            .bind(title, avgOrderPence, urgency, evidenceJson, draftJson, now, companyId, actionId, dormantRule.version, freeze.run_id)
            .run();
          if (Number(updateRes.meta?.changes ?? 0) === 1) {
            dormantUpdated++;
          }
        }
      }
    }
  }

  return {
    dry_run: dryRun,
    overdue_actions_upserted: overdueUpserted,
    overdue_actions_updated: overdueUpdated,
    dormant_actions_upserted: dormantUpserted,
    dormant_actions_updated: dormantUpdated,
    skipped_disputed: skippedDisputed,
    skipped_duplicate_subject: skippedDuplicateSubject,
    resolved_actions: resolvedActions,
    ...freezeFields,
    ...(dryRun ? { preview } : {}),
  };
}

/**
 * Closed-loop outcome resolution when a native CRM payment is recorded:
 * - Logs verified £ recovered (`invoice_paid`) for approved/done overdue actions
 * - Marks action `resolved` when invoice is fully paid (including open/scheduled pre-outreach)
 * - Refreshes open action balance/draft on partial payment
 */
export async function resolveNativePaymentOutcome(
  d1: D1Database,
  params: {
    companyId: string;
    invoiceId: string;
    invoiceNumber: string;
    customerId: string;
    paymentId: string;
    paymentDate: string;
    appliedPence: number;
    newStatus: 'open' | 'partial' | 'paid';
    nowIso: string;
  },
): Promise<{ recoveredActionId: string | null; resolvedActionId: string | null }> {
  const db = drizzle(d1);
  const exactActionId = await nativeOverdueActionId(params.companyId, params.invoiceId);

  const [exactAction] = await db
    .select()
    .from(actions)
    .where(and(eq(actions.companyId, params.companyId), eq(actions.id, exactActionId)))
    .limit(1);

  let targetAction = exactAction ?? null;
  if (!targetAction) {
    const [fallbackAction] = await db
      .select()
      .from(actions)
      .where(
        and(
          eq(actions.companyId, params.companyId),
          eq(actions.subjectId, params.customerId),
          eq(actions.playbook, 'overdue_invoices'),
          inArray(actions.status, ['approved', 'done']),
        ),
      )
      .orderBy(desc(actions.updatedAt))
      .limit(1);
    targetAction = fallbackAction ?? null;
  }

  let recoveredActionId: string | null = null;
  let resolvedActionId: string | null = null;

  if (targetAction) {
    if (
      params.appliedPence > 0 &&
      (targetAction.status === 'approved' || targetAction.status === 'done')
    ) {
      await db.insert(actionOutcomes).values({
        id: randomId('out'),
        companyId: params.companyId,
        actionId: targetAction.id,
        outcomeType: 'invoice_paid',
        recoveredPence: params.appliedPence,
        evidenceJson: JSON.stringify({
          invoice_number: params.invoiceNumber,
          payment_id: params.paymentId,
          payment_date: params.paymentDate,
          source: 'yastr_native_payment',
        }),
        detectedRunId: 'native_ledger',
        detectedAt: params.nowIso,
      });
      recoveredActionId = targetAction.id;

      if (params.newStatus === 'paid') {
        await db
          .update(actions)
          .set({ status: 'resolved', updatedAt: params.nowIso })
          .where(and(eq(actions.companyId, params.companyId), eq(actions.id, targetAction.id)));
        resolvedActionId = targetAction.id;
      }
    } else if (
      params.newStatus === 'paid' &&
      (targetAction.status === 'open' || targetAction.status === 'scheduled')
    ) {
      await db
        .update(actions)
        .set({ status: 'resolved', updatedAt: params.nowIso })
        .where(and(eq(actions.companyId, params.companyId), eq(actions.id, targetAction.id)));
      resolvedActionId = targetAction.id;
    } else if (params.newStatus === 'partial' && targetAction.status === 'open') {
      await compileNativePlaybooks(d1, params.companyId);
    }
  }

  return { recoveredActionId, resolvedActionId };
}

/**
 * Closed-loop outcome resolution when a native CRM order is recorded:
 * - Logs verified £ recovered (`customer_reordered`) for approved/done dormant actions
 * - Marks dormant action `resolved` (including open/scheduled if customer reordered organically)
 */
export async function resolveNativeOrderOutcome(
  d1: D1Database,
  params: {
    companyId: string;
    customerId: string;
    orderId: string;
    orderNumber: string;
    orderDate: string;
    totalPence: number;
    status: 'draft' | 'confirmed' | 'fulfilled' | 'cancelled';
    nowIso: string;
  },
): Promise<{ recoveredActionId: string | null; resolvedActionId: string | null }> {
  if (params.status === 'cancelled') {
    return { recoveredActionId: null, resolvedActionId: null };
  }

  const db = drizzle(d1);
  const exactActionId = await nativeDormantActionId(params.companyId, params.customerId);

  const [exactAction] = await db
    .select()
    .from(actions)
    .where(and(eq(actions.companyId, params.companyId), eq(actions.id, exactActionId)))
    .limit(1);

  let targetAction = exactAction ?? null;
  if (!targetAction) {
    const [fallbackAction] = await db
      .select()
      .from(actions)
      .where(
        and(
          eq(actions.companyId, params.companyId),
          eq(actions.subjectId, params.customerId),
          eq(actions.playbook, 'dormant_accounts'),
          inArray(actions.status, ['approved', 'done', 'open', 'scheduled']),
        ),
      )
      .orderBy(desc(actions.updatedAt))
      .limit(1);
    targetAction = fallbackAction ?? null;
  }

  let recoveredActionId: string | null = null;
  let resolvedActionId: string | null = null;

  if (targetAction) {
    if (
      params.totalPence > 0 &&
      (targetAction.status === 'approved' || targetAction.status === 'done')
    ) {
      await db.insert(actionOutcomes).values({
        id: randomId('out'),
        companyId: params.companyId,
        actionId: targetAction.id,
        outcomeType: 'customer_reordered',
        recoveredPence: params.totalPence,
        evidenceJson: JSON.stringify({
          order_id: params.orderId,
          order_number: params.orderNumber,
          order_date: params.orderDate,
          source: 'yastr_native_order',
        }),
        detectedRunId: 'native_ledger',
        detectedAt: params.nowIso,
      });
      recoveredActionId = targetAction.id;

      await db
        .update(actions)
        .set({ status: 'resolved', updatedAt: params.nowIso })
        .where(and(eq(actions.companyId, params.companyId), eq(actions.id, targetAction.id)));
      resolvedActionId = targetAction.id;
    } else if (targetAction.status === 'open' || targetAction.status === 'scheduled') {
      await db
        .update(actions)
        .set({ status: 'resolved', updatedAt: params.nowIso })
        .where(and(eq(actions.companyId, params.companyId), eq(actions.id, targetAction.id)));
      resolvedActionId = targetAction.id;
    }
  }

  return { recoveredActionId, resolvedActionId };
}

/**
 * Cron helper: compiles native CRM playbooks across all companies in D1.
 */
export async function compileAllCompaniesNativePlaybooks(
  d1: D1Database,
  asOfDate: string = new Date().toISOString().slice(0, 10),
): Promise<{
  companies_compiled: number;
  overdue_actions_upserted: number;
  overdue_actions_updated: number;
  dormant_actions_upserted: number;
  dormant_actions_updated: number;
  resolved_actions: number;
  companies_frozen: string[];
}> {
  const db = drizzle(d1);
  const allCompanies = await db.select({ id: companies.id }).from(companies);

  let overdueUpserted = 0;
  let overdueUpdated = 0;
  let dormantUpserted = 0;
  let dormantUpdated = 0;
  let resolvedActions = 0;
  const companiesFrozen: string[] = [];

  for (const comp of allCompanies) {
    const res = await compileNativePlaybooks(d1, comp.id, asOfDate);
    if (res.frozen) companiesFrozen.push(comp.id);
    overdueUpserted += res.overdue_actions_upserted;
    overdueUpdated += res.overdue_actions_updated;
    dormantUpserted += res.dormant_actions_upserted;
    dormantUpdated += res.dormant_actions_updated;
    resolvedActions += res.resolved_actions;
  }

  return {
    companies_compiled: allCompanies.length,
    overdue_actions_upserted: overdueUpserted,
    overdue_actions_updated: overdueUpdated,
    dormant_actions_upserted: dormantUpserted,
    dormant_actions_updated: dormantUpdated,
    resolved_actions: resolvedActions,
    companies_frozen: companiesFrozen,
  };
}
