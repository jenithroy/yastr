import { and, asc, eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { alerts, companies, users } from '../db/schema.js';
import type { Env } from '../env.js';
import { randomId } from '../lib/crypto.js';
import { sendSystemNotificationEmail } from './mailer.js';

export type AlertKind = 'dq_breaker_tripped' | 'scheduled_action_exhausted' | 'accounting_sync_failed';
export type AlertSeverity = 'critical' | 'warning';

export function utcDay(iso: string = new Date().toISOString()): string {
  return iso.slice(0, 10);
}

export interface RaiseAlertInput {
  companyId: string;
  kind: AlertKind;
  severity: AlertSeverity;
  /** Alerts sharing (company, dedupe_key) collapse into one row; include the UTC day to cap at one per day. */
  dedupeKey: string;
  title: string;
  detail: string;
  resourceType?: string;
  resourceId?: string;
  nowIso?: string;
}

/**
 * Raises (or re-raises) an operational alert. Duplicates within the same dedupe_key bump
 * `occurrences` instead of creating noise. A resolved alert that fires again is reopened, but an
 * already-emailed alert is never emailed twice for the same key.
 * Alerting must never break the operation that raised it, so failures are logged and swallowed.
 */
export async function raiseAlert(d1: D1Database, input: RaiseAlertInput): Promise<void> {
  const nowIso = input.nowIso ?? new Date().toISOString();
  try {
    await d1
      .prepare(
        `INSERT INTO alerts
           (id, company_id, kind, severity, dedupe_key, title, detail, resource_type, resource_id,
            status, occurrences, email_status, first_seen_at, last_seen_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'open', 1, 'pending', ?10, ?10)
         ON CONFLICT(company_id, dedupe_key) DO UPDATE SET
           occurrences = alerts.occurrences + 1,
           title = excluded.title,
           detail = excluded.detail,
           resource_type = excluded.resource_type,
           resource_id = excluded.resource_id,
           last_seen_at = excluded.last_seen_at,
           status = CASE WHEN alerts.status = 'resolved' THEN 'open' ELSE alerts.status END,
           resolved_at = CASE WHEN alerts.status = 'resolved' THEN NULL ELSE alerts.resolved_at END`,
      )
      .bind(
        randomId('alert'),
        input.companyId,
        input.kind,
        input.severity,
        input.dedupeKey,
        input.title.slice(0, 200),
        input.detail.slice(0, 1000),
        input.resourceType ?? null,
        input.resourceId ?? null,
        nowIso,
      )
      .run();
  } catch (err) {
    console.error('Failed to raise alert', input.kind, err);
  }
}

/** Auto-resolves open/acknowledged alerts of a kind, optionally limited to a dedupe_key prefix. */
export async function resolveAlerts(
  d1: D1Database,
  companyId: string,
  kind: AlertKind,
  options: { dedupePrefix?: string; nowIso?: string } = {},
): Promise<number> {
  const nowIso = options.nowIso ?? new Date().toISOString();
  try {
    const res = await d1
      .prepare(
        `UPDATE alerts SET status = 'resolved', resolved_at = ?1
         WHERE company_id = ?2 AND kind = ?3 AND status != 'resolved' AND dedupe_key LIKE ?4`,
      )
      .bind(nowIso, companyId, kind, `${options.dedupePrefix ?? ''}%`)
      .run();
    return Number(res.meta?.changes ?? 0);
  } catch (err) {
    console.error('Failed to resolve alerts', kind, err);
    return 0;
  }
}

/**
 * Cron: resolves "scheduled action exhausted" alerts once the action is no longer stuck
 * (rescheduled, approved, dismissed, or resolved by the compiler).
 */
export async function reconcileActionAlerts(
  d1: D1Database,
  maxRetries: number,
  nowIso: string = new Date().toISOString(),
): Promise<number> {
  const res = await d1
    .prepare(
      `UPDATE alerts SET status = 'resolved', resolved_at = ?1
       WHERE kind = 'scheduled_action_exhausted' AND status != 'resolved'
         AND NOT EXISTS (
           SELECT 1 FROM actions a
           WHERE a.company_id = alerts.company_id AND a.id = alerts.resource_id
             AND a.status = 'scheduled' AND a.retry_count >= ?2
         )`,
    )
    .bind(nowIso, maxRetries)
    .run();
  return Number(res.meta?.changes ?? 0);
}

export interface AlertEmailSummary {
  checked: number;
  sent: number;
  skipped: number;
  failed: number;
}

/**
 * Cron: emails each pending alert once to the company's active owners through the tenant's
 * connected mailbox. Without a mailbox (dry-run) the alert stays in-app only and is marked skipped.
 */
export async function deliverPendingAlertEmails(
  env: Env,
  nowIso: string = new Date().toISOString(),
): Promise<AlertEmailSummary> {
  const db = drizzle(env.DB);
  const pending = await db
    .select()
    .from(alerts)
    .where(eq(alerts.emailStatus, 'pending'))
    .orderBy(asc(alerts.firstSeenAt))
    .limit(50);

  const summary: AlertEmailSummary = { checked: pending.length, sent: 0, skipped: 0, failed: 0 };
  if (pending.length === 0) return summary;

  const companyIds = [...new Set(pending.map((a) => a.companyId))];
  const [owners, companyRows] = await Promise.all([
    db
      .select({ companyId: users.companyId, email: users.email, name: users.name })
      .from(users)
      .where(and(inArray(users.companyId, companyIds), eq(users.role, 'owner'), eq(users.active, true))),
    db.select({ id: companies.id, name: companies.name }).from(companies).where(inArray(companies.id, companyIds)),
  ]);
  const companyName = new Map(companyRows.map((c) => [c.id, c.name]));

  const mark = async (id: string, status: 'sent' | 'skipped' | 'failed', error: string | null) => {
    await db
      .update(alerts)
      .set({ emailStatus: status, emailError: error, emailedAt: status === 'sent' ? nowIso : null })
      .where(eq(alerts.id, id));
    summary[status]++;
  };

  for (const alert of pending) {
    if (alert.status === 'resolved') {
      await mark(alert.id, 'skipped', 'Resolved before delivery');
      continue;
    }
    const recipients = owners.filter((o) => o.companyId === alert.companyId);
    if (recipients.length === 0) {
      await mark(alert.id, 'skipped', 'No active owner to notify');
      continue;
    }

    const subject = `[yastr] ${alert.severity === 'critical' ? 'Action needed' : 'Heads up'}: ${alert.title}`;
    const body = [
      `${alert.title}`,
      '',
      alert.detail,
      '',
      `Workspace: ${companyName.get(alert.companyId) ?? alert.companyId}`,
      `First seen: ${alert.firstSeenAt}${alert.occurrences > 1 ? ` (seen ${alert.occurrences} times)` : ''}`,
      '',
      'Open the Company Brain dashboard to review and acknowledge this alert.',
    ].join('\n');

    let delivered = 0;
    let lastError: string | null = null;
    for (const owner of recipients) {
      const res = await sendSystemNotificationEmail(env, alert.companyId, {
        to: owner.email,
        toName: owner.name,
        subject,
        body,
      });
      if (res.delivered) delivered++;
      else lastError = res.error ?? 'Delivery failed';
      if (res.mode === 'dry_run') break; // no mailbox: nothing will be delivered to anyone
    }

    if (delivered > 0) await mark(alert.id, 'sent', null);
    else if (lastError?.includes('dry-run')) await mark(alert.id, 'skipped', lastError);
    else await mark(alert.id, 'failed', lastError);
  }

  return summary;
}
