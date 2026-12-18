import { and, desc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { EmailDraftSchema } from '@yastr/ontology';
import { actionDecisions, actions } from '../db/schema.js';
import type { Env } from '../env.js';
import { randomId } from '../lib/crypto.js';
import { writeAuditEvent } from '../middleware/audit.js';
import { DailySendLimitError, sendApprovedEmail } from './mailer.js';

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
): Promise<void> {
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
}

/**
 * Cron Trigger worker routine: finds due 'scheduled' actions across tenants,
 * atomically claims each one, dispatches via sendApprovedEmail, and records decisions + audit logs.
 */
export async function dispatchDueScheduledActions(
  env: Env,
  nowIso: string = new Date().toISOString(),
): Promise<ScheduledDispatchSummary> {
  const dueResult = await env.DB.prepare(
    `SELECT id, company_id, playbook, draft_json, scheduled_for
     FROM actions
     WHERE status = 'scheduled'
       AND scheduled_for IS NOT NULL
       AND scheduled_for <= ?1
     ORDER BY scheduled_for ASC
     LIMIT 25`,
  )
    .bind(nowIso)
    .all<{
      id: string;
      company_id: string;
      playbook: string;
      draft_json: string;
      scheduled_for: string;
    }>();

  const dueRows = dueResult.results ?? [];
  const db = drizzle(env.DB);
  let sent = 0;
  let skipped = 0;
  let failed = 0;

  for (const row of dueRows) {
    const claimed = await claimActionForSend(env.DB, row.company_id, row.id, ['scheduled'], nowIso);
    if (!claimed) {
      skipped++;
      continue;
    }

    try {
      const draft = EmailDraftSchema.parse(JSON.parse(row.draft_json));
      const delivery = await sendApprovedEmail(env, row.company_id, draft);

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

      const decisionId = randomId('dec');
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
        .set({ status: 'done', updatedAt: nowIso })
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
        },
      });

      sent++;
    } catch (err) {
      await releaseClaimedAction(env.DB, row.company_id, row.id, 'scheduled', new Date().toISOString());
      if (err instanceof DailySendLimitError) {
        skipped++;
      } else {
        console.error(`Failed to dispatch scheduled action ${row.id}:`, err);
        failed++;
      }
    }
  }

  return {
    checked: dueRows.length,
    sent,
    skipped,
    failed,
  };
}
