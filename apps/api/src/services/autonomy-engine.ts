import { and, asc, eq, gte, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { EmailDraftSchema, type PlaybookName } from '@yastr/ontology';
import { actions, auditEvents, companies, crmCustomers } from '../db/schema.js';
import type { Env } from '../env.js';
import { randomId } from '../lib/crypto.js';
import { writeAuditEvent } from '../middleware/audit.js';
import { claimActionForSend, releaseClaimedAction } from './action-dispatcher.js';
import { getNativeDqFreezeState } from './dq-gates.js';
import { DailySendLimitError, sendApprovedEmail } from './mailer.js';
import { getEffectivePlaybookRules } from './native-compiler.js';

export interface AutopilotRunSummary {
  company_id: string;
  paused: boolean;
  dq_frozen: boolean;
  checked: number;
  executed: number;
  escalated_impact_cap: number;
  escalated_daily_cap: number;
  skipped_disputed: number;
  skipped_claimed: number;
  failed: number;
  executed_action_ids: string[];
}

export interface AutopilotAllSummary {
  companies_checked: number;
  total_executed: number;
  total_escalated: number;
}

/**
 * Bounded Auto-Pilot Gatekeeper (SPEC 04).
 *
 * Executes open actions ONLY when ALL five deterministic guardrails hold:
 *   1. Company global kill-switch is armed (`companies.autopilot_paused === false`).
 *   2. SPEC 03 Data Quality circuit breaker is not frozen (`!freeze.frozen`).
 *   3. Playbook rule is enabled AND explicitly set to `autonomy_tier === 2` (Bounded Auto-Pilot).
 *   4. Customer is not dispute-paused (`crm_customers.dispute_paused === false`).
 *   5. Action financial impact <= `rule.max_auto_impact_pence` AND today's auto-pilot sends
 *      for that playbook < `rule.max_auto_daily`.
 *
 * Anything exceeding the £ or daily guardrail stays untouched as `status = 'open'` in the
 * Human Inbox for manual approval.
 */
export async function runBoundedAutopilot(
  env: Env,
  companyId: string,
  nowIso: string = new Date().toISOString(),
): Promise<AutopilotRunSummary> {
  const db = drizzle(env.DB);
  const summary: AutopilotRunSummary = {
    company_id: companyId,
    paused: false,
    dq_frozen: false,
    checked: 0,
    executed: 0,
    escalated_impact_cap: 0,
    escalated_daily_cap: 0,
    skipped_disputed: 0,
    skipped_claimed: 0,
    failed: 0,
    executed_action_ids: [],
  };

  // Guardrail 1: Global kill-switch
  const [comp] = await db
    .select({ id: companies.id, autopilotPaused: companies.autopilotPaused })
    .from(companies)
    .where(eq(companies.id, companyId))
    .limit(1);

  if (!comp || comp.autopilotPaused) {
    summary.paused = true;
    return summary;
  }

  // Guardrail 2: DQ circuit breaker
  const freeze = await getNativeDqFreezeState(env.DB, companyId);
  if (freeze.frozen) {
    summary.dq_frozen = true;
    return summary;
  }

  // Guardrail 3: Only playbooks explicitly enabled at autonomy_tier === 2
  const rules = await getEffectivePlaybookRules(env.DB, companyId);
  const eligiblePlaybooks = (Object.keys(rules) as PlaybookName[]).filter(
    (pb) => rules[pb].enabled && rules[pb].autonomy_tier === 2,
  );
  if (eligiblePlaybooks.length === 0) {
    return summary;
  }

  // Count today's auto-pilot sends per playbook for Guardrail 5
  const todayStart = `${nowIso.slice(0, 10)}T00:00:00.000Z`;
  const todaysAutoAudits = await db
    .select({ metadataJson: auditEvents.metadataJson })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.companyId, companyId),
        eq(auditEvents.eventType, 'autopilot_send_email'),
        gte(auditEvents.createdAt, todayStart),
      ),
    );

  const dailyCountByPlaybook = new Map<PlaybookName, number>();
  for (const row of todaysAutoAudits) {
    if (!row.metadataJson) continue;
    try {
      const meta = JSON.parse(row.metadataJson) as { playbook?: PlaybookName };
      if (meta.playbook) {
        dailyCountByPlaybook.set(meta.playbook, (dailyCountByPlaybook.get(meta.playbook) ?? 0) + 1);
      }
    } catch {
      // Ignore malformed metadata
    }
  }

  // Load candidate open actions (lowest financial impact first) and customer dispute states
  const [openCandidates, disputedCustomers] = await Promise.all([
    db
      .select()
      .from(actions)
      .where(
        and(
          eq(actions.companyId, companyId),
          eq(actions.status, 'open'),
          inArray(actions.playbook, eligiblePlaybooks),
        ),
      )
      .orderBy(asc(actions.impactPence), asc(actions.createdAt)),
    db
      .select({ id: crmCustomers.id })
      .from(crmCustomers)
      .where(and(eq(crmCustomers.companyId, companyId), eq(crmCustomers.disputePaused, true))),
  ]);

  const disputedSet = new Set(disputedCustomers.map((c) => c.id));
  summary.checked = openCandidates.length;

  for (const act of openCandidates) {
    const rule = rules[act.playbook];

    // Guardrail 4: Dispute pause check
    if (act.subjectType === 'customer' && disputedSet.has(act.subjectId)) {
      summary.skipped_disputed++;
      continue;
    }

    // Guardrail 5a: £ impact cap — escalate to Human Inbox (leave status = 'open')
    if (act.impactPence > rule.max_auto_impact_pence) {
      summary.escalated_impact_cap++;
      continue;
    }

    // Guardrail 5b: Daily per-playbook volume cap — escalate to Human Inbox
    const sentToday = dailyCountByPlaybook.get(act.playbook) ?? 0;
    if (sentToday >= rule.max_auto_daily) {
      summary.escalated_daily_cap++;
      continue;
    }

    // Atomic claim to prevent concurrent double-send
    const claimed = await claimActionForSend(env.DB, companyId, act.id, ['open'], nowIso);
    if (!claimed) {
      summary.skipped_claimed++;
      continue;
    }

    const decisionId = randomId('dec');
    try {
      const draft = EmailDraftSchema.parse(JSON.parse(act.draftJson));
      const delivery = await sendApprovedEmail(env, companyId, draft, {
        actionId: act.id,
        decisionId,
        attemptNumber: 1,
      });

      await db
        .update(actions)
        .set({
          status: 'done',
          nextRetryAt: null,
          lastError: null,
          updatedAt: nowIso,
        })
        .where(and(eq(actions.companyId, companyId), eq(actions.id, act.id)));

      await writeAuditEvent(env.DB, {
        companyId,
        userId: null,
        role: 'system',
        eventType: 'autopilot_send_email',
        resourceType: 'action',
        resourceId: act.id,
        metadata: {
          trigger: 'bounded_autopilot',
          playbook: act.playbook,
          impact_pence: act.impactPence,
          max_auto_impact_pence: rule.max_auto_impact_pence,
          rule_version: rule.version,
          to: draft.to,
          delivery_mode: delivery.delivery_mode,
          message_id: delivery.message_id,
          decision_id: decisionId,
        },
      });

      dailyCountByPlaybook.set(act.playbook, sentToday + 1);
      summary.executed++;
      summary.executed_action_ids.push(act.id);
    } catch (err) {
      await releaseClaimedAction(env.DB, companyId, act.id, 'open', nowIso);
      if (err instanceof DailySendLimitError) {
        summary.escalated_daily_cap++;
      } else {
        summary.failed++;
      }
    }
  }

  return summary;
}

/**
 * Cron helper: runs Bounded Auto-Pilot for every company whose global kill-switch is armed.
 */
export async function runBoundedAutopilotAllCompanies(
  env: Env,
  nowIso: string = new Date().toISOString(),
): Promise<AutopilotAllSummary> {
  const db = drizzle(env.DB);
  const armedCompanies = await db
    .select({ id: companies.id })
    .from(companies)
    .where(eq(companies.autopilotPaused, false));

  let totalExecuted = 0;
  let totalEscalated = 0;

  for (const comp of armedCompanies) {
    const res = await runBoundedAutopilot(env, comp.id, nowIso);
    totalExecuted += res.executed;
    totalEscalated += res.escalated_impact_cap + res.escalated_daily_cap;
  }

  return {
    companies_checked: armedCompanies.length,
    total_executed: totalExecuted,
    total_escalated: totalEscalated,
  };
}
