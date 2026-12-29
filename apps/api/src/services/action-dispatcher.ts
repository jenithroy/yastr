import { and, desc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { EmailDraftSchema } from '@yastr/ontology';
import { actionDecisions, actions, crmCustomers } from '../db/schema.js';
import type { Env } from '../env.js';
import { randomId } from '../lib/crypto.js';
import { writeAuditEvent } from '../middleware/audit.js';
import { raiseAlert } from './alerts.js';
import { getNativeDqFreezeState } from './dq-gates.js';
import { DailySendLimitError, sendApprovedEmail } from './mailer.js';

export const MAX_SCHEDULED_RETRIES = 3;
const RETRY_BACKOFF_MINUTES = [5, 15, 60] as const;

/**
 * Atomically claims an action by transitioning status to 'approved' only if it is
 * still in one of the allowed source statuses. Prevents concurrent double-sends.
 */
export async function claimActionForSend(
  db: D1Database,
  companyId: string,
  actionId: string,
  allowedStatuses: readonly ('open' | 'scheduled')[],
  nowIso: string,
): Promise<boolean> {
  if (allowedStatuses.length === 0) return false;
  const placeholders = allowedStatuses.map((_, i) => `?${i + 4}`).join(', ');
  const result = await db
    .prepare(
      `UPDATE actions
       SET status = 'approved', updated_at = ?1
       WHERE company_id = ?2 AND id = ?3 AND status IN (${placeholders})`,
    )
    .bind(nowIso, companyId, actionId, ...allowedStatuses)
    .run();

  return Number(result.meta?.changes ?? 0) === 1;
}

/**
 * Rolls back a claimed action if external delivery fails before completion.
 */
export async function releaseClaimedAction(
  db: D1Database,
  companyId: string,
  actionId: string,
  restoreStatus: 'open' | 'scheduled',
  nowIso: string,
  retryUpdate?: { retryCount: number; nextRetryAt: string | null; lastError: string | null },
): Promise<void> {
  if (retryUpdate) {
    await db
      .prepare(
        `UPDATE actions
         SET status = ?1, retry_count = ?2, next_retry_at = ?3, last_error = ?4, updated_at = ?5
         WHERE company_id = ?6 AND id = ?7 AND status = 'approved'`,
      )
      .bind(
        restoreStatus,
        retryUpdate.retryCount,
        retryUpdate.nextRetryAt,
        retryUpdate.lastError ? retryUpdate.lastError.slice(0, 500) : null,
        nowIso,
        companyId,
        actionId,
      )
      .run();
    return;
  }

  await db
    .prepare(
      `UPDATE actions
       SET status = ?1, updated_at = ?2
       WHERE company_id = ?3 AND id = ?4 AND status = 'approved'`,
    )
    .bind(restoreStatus, nowIso, companyId, actionId)
    .run();
}

export interface ScheduledDispatchSummary {
  checked: number;
  sent: number;
  skipped: number;
  failed: number;
  exhausted: number;
}

/**
 * Cron Trigger worker routine: finds due 'scheduled' actions across tenants
 * that have not exhausted retries and are past any backoff window,
 * atomically claims each one, dispatches via sendApprovedEmail, and records decisions + audit logs.
 */
export async function dispatchDueScheduledActions(
  env: Env,
  nowIso: string = new Date().toISOString(),
): Promise<ScheduledDispatchSummary> {
  const dueResult = await env.DB.prepare(
    `SELECT id, company_id, playbook, subject_type, subject_id, title, subject_name, draft_json, scheduled_for, retry_count
     FROM actions
     WHERE status = 'scheduled'
       AND scheduled_for IS NOT NULL
       AND scheduled_for <= ?1
       AND retry_count < ?2
       AND (next_retry_at IS NULL OR next_retry_at <= ?1)
     ORDER BY scheduled_for ASC
     LIMIT 25`,
  )
    .bind(nowIso, MAX_SCHEDULED_RETRIES)
    .all<{
      id: string;
      company_id: string;
      playbook: string;
      subject_type: string;
      subject_id: string;
      title: string;
      subject_name: string;
      draft_json: string;
      scheduled_for: string;
      retry_count: number;
    }>();

  const dueRows = dueResult.results ?? [];
  const db = drizzle(env.DB);
  const dqFrozenCache = new Map<string, boolean>();
  let sent = 0;
  let skipped = 0;
  let failed = 0;
  let exhausted = 0;

  for (const row of dueRows) {
    // P0 Safety Guardrail 1: Respect SPEC 03 DQ circuit breaker before sending any scheduled outreach
    let isDqFrozen = dqFrozenCache.get(row.company_id);
    if (isDqFrozen === undefined) {
      const freeze = await getNativeDqFreezeState(env.DB, row.company_id, nowIso);
      isDqFrozen = freeze.frozen;
      dqFrozenCache.set(row.company_id, isDqFrozen);
    }
    if (isDqFrozen) {
      const nowMs = Date.parse(nowIso) || Date.now();
      const deferUntil = new Date(nowMs + 15 * 60_000).toISOString();
      await env.DB.prepare(
        `UPDATE actions
         SET next_retry_at = ?1, last_error = 'Deferred: DQ circuit breaker is frozen', updated_at = ?2
         WHERE company_id = ?3 AND id = ?4 AND status = 'scheduled'`,
      )
        .bind(deferUntil, nowIso, row.company_id, row.id)
        .run();
      skipped++;
      continue;
    }

    // P0 Safety Guardrail 2: Never send a scheduled chase to a customer currently on dispute pause
    if (row.subject_type === 'customer') {
      const [cust] = await db
        .select({ disputePaused: crmCustomers.disputePaused, disputeReason: crmCustomers.disputeReason })
        .from(crmCustomers)
        .where(and(eq(crmCustomers.companyId, row.company_id), eq(crmCustomers.id, row.subject_id)))
        .limit(1);
      if (cust?.disputePaused) {
        const cancelRes = await env.DB.prepare(
          `UPDATE actions
           SET status = 'dismissed', last_error = 'Cancelled: customer is dispute-paused', updated_at = ?1
           WHERE company_id = ?2 AND id = ?3 AND status = 'scheduled'`,
        )
          .bind(nowIso, row.company_id, row.id)
          .run();
        if (Number(cancelRes.meta?.changes ?? 0) === 1) {
          await writeAuditEvent(env.DB, {
            companyId: row.company_id,
            userId: null,
            role: 'system',
            eventType: 'scheduled_action_cancelled_dispute',
            resourceType: 'action',
            resourceId: row.id,
            metadata: {
              customer_id: row.subject_id,
              dispute_reason: cust.disputeReason ?? null,
            },
          });
        }
        skipped++;
        continue;
      }
    }

    const claimed = await claimActionForSend(env.DB, row.company_id, row.id, ['scheduled'], nowIso);
    if (!claimed) {
      skipped++;
      continue;
    }

    const attemptNumber = Number(row.retry_count ?? 0) + 1;
    const decisionId = randomId('dec');

    try {
      const draft = EmailDraftSchema.parse(JSON.parse(row.draft_json));
      const delivery = await sendApprovedEmail(env, row.company_id, draft, {
        actionId: row.id,
        decisionId,
        attemptNumber,
      });

      // Attribute scheduled send to the user who originally scheduled the action
      const [schedDecision] = await db
        .select({ userId: actionDecisions.userId })
        .from(actionDecisions)
        .where(
          and(
            eq(actionDecisions.companyId, row.company_id),
            eq(actionDecisions.actionId, row.id),
            eq(actionDecisions.decision, 'schedule'),
          ),
        )
        .orderBy(desc(actionDecisions.createdAt))
        .limit(1);

      if (schedDecision?.userId) {
        await db.insert(actionDecisions).values({
          id: decisionId,
          companyId: row.company_id,
          actionId: row.id,
          userId: schedDecision.userId,
          decision: 'approve',
          editedDraftJson: row.draft_json,
          note: `Auto-dispatched scheduled action (${row.scheduled_for})`,
          emailMessageId: delivery.message_id,
          deliveryMode: delivery.delivery_mode,
          createdAt: nowIso,
        });
      }

      await db
        .update(actions)
        .set({
          status: 'done',
          nextRetryAt: null,
          lastError: null,
          updatedAt: nowIso,
        })
        .where(and(eq(actions.companyId, row.company_id), eq(actions.id, row.id)));

      await writeAuditEvent(env.DB, {
        companyId: row.company_id,
        userId: schedDecision?.userId ?? null,
        role: 'system',
        eventType: 'send_email',
        resourceType: 'action',
        resourceId: row.id,
        metadata: {
          trigger: 'cron_scheduled',
          to: draft.to,
          delivery_mode: delivery.delivery_mode,
          message_id: delivery.message_id,
          decision_id: decisionId,
          attempt_number: attemptNumber,
        },
      });

      sent++;
    } catch (err) {
      const nowMs = Date.parse(nowIso) || Date.now();
      const errMsg = err instanceof Error ? err.message : String(err);

      if (err instanceof DailySendLimitError) {
        // Rate limit is transient — defer 60m without consuming retry budget
        const deferUntil = new Date(nowMs + 60 * 60_000).toISOString();
        await releaseClaimedAction(env.DB, row.company_id, row.id, 'scheduled', nowIso, {
          retryCount: Number(row.retry_count ?? 0),
          nextRetryAt: deferUntil,
          lastError: errMsg,
        });
        skipped++;
      } else {
        const nextRetryCount = Number(row.retry_count ?? 0) + 1;
        const isExhausted = nextRetryCount >= MAX_SCHEDULED_RETRIES;
        const backoffMin = RETRY_BACKOFF_MINUTES[Math.min(nextRetryCount - 1, RETRY_BACKOFF_MINUTES.length - 1)] ?? 60;
        const nextRetryAt = isExhausted ? null : new Date(nowMs + backoffMin * 60_000).toISOString();

        await releaseClaimedAction(env.DB, row.company_id, row.id, 'scheduled', nowIso, {
          retryCount: nextRetryCount,
          nextRetryAt,
          lastError: errMsg,
        });

        if (isExhausted) {
          exhausted++;
          await writeAuditEvent(env.DB, {
            companyId: row.company_id,
            userId: null,
            role: 'system',
            eventType: 'email_delivery_exhausted',
            resourceType: 'action',
            resourceId: row.id,
            metadata: {
              retry_count: nextRetryCount,
              last_error: errMsg.slice(0, 300),
            },
          });
          await raiseAlert(env.DB, {
            companyId: row.company_id,
            kind: 'scheduled_action_exhausted',
            severity: 'warning',
            dedupeKey: `action_exhausted:${row.id}`,
            title: `Scheduled email gave up after ${nextRetryCount} attempts: ${row.subject_name}`,
            detail: `"${row.title}" could not be delivered (${errMsg.slice(0, 300)}). Check the email connection, then reschedule or approve the action from the Inbox.`,
            resourceType: 'action',
            resourceId: row.id,
            nowIso,
          });
        } else {
          failed++;
        }
      }
    }
  }

  return {
    checked: dueRows.length,
    sent,
    skipped,
    failed,
    exhausted,
  };
}
