import { and, count, desc, eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { Hono } from 'hono';
import {
  canApprovePlaybook,
  getRowFilter,
  penceToGbp,
  ROLE_POLICIES,
} from '@yastr/ontology';
import {
  accountingConnections,
  accountingSyncRuns,
  actionDecisions,
  actionOutcomes,
  actions,
  crmCustomers,
  crmTasks,
  dataChecks,
  emailDeliveries,
  identityCrosswalk,
  pipelineRuns,
} from '../db/schema.js';
import type { AppContextEnv } from '../env.js';
import { requireAuth } from '../middleware/auth.js';
import { getPrincipal, sendGovernedJson } from '../middleware/policy.js';
import { MAX_SCHEDULED_RETRIES } from '../services/action-dispatcher.js';
import { formatGbp, getEffectivePlaybookRules } from '../services/native-compiler.js';

export const brainRoutes = new Hono<AppContextEnv>();

interface FeedItem {
  id: string;
  kind: 'outcome' | 'delivery' | 'sync';
  title: string;
  detail: string;
  status: 'success' | 'info' | 'error';
  timestamp: string;
}

/**
 * GET /api/v1/brain/pulse
 * Unified Company Brain command surface payload:
 * - 5-stage compiler pipeline health (Ingest -> DQ Gates -> Crosswalk -> Playbooks -> Verified £)
 * - Role & rep_code scoped £ pulse KPIs
 * - Per-playbook feedback loop telemetry
 * - Top £-ranked priority decisions
 * - Live operational lineage feed
 */
brainRoutes.get('/brain/pulse', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  const allowedPlaybooks = [...ROLE_POLICIES[principal.role].allowedPlaybooksRead];
  const rowFilter = getRowFilter(principal);
  const db = drizzle(c.env.DB);

  const actionConditions = [eq(actions.companyId, rowFilter.company_id)];
  if (rowFilter.rep_code) {
    actionConditions.push(eq(actions.repCode, rowFilter.rep_code));
  }
  if (allowedPlaybooks.length > 0) {
    actionConditions.push(inArray(actions.playbook, allowedPlaybooks));
  }

  const taskConditions = [eq(crmTasks.companyId, rowFilter.company_id), eq(crmTasks.status, 'open')];
  if (rowFilter.rep_code) {
    taskConditions.push(eq(crmTasks.assignedRepCode, rowFilter.rep_code));
  }

  const [
    scopedActions,
    openTasksCountRow,
    effectiveRules,
    latestPipelineRuns,
    accountingConns,
    recentSyncRuns,
    recentDeliveries,
    crosswalkCountRow,
    crmCustomerCountRow,
  ] = await Promise.all([
    allowedPlaybooks.length > 0
      ? db
          .select()
          .from(actions)
          .where(and(...actionConditions))
          .orderBy(desc(actions.impactPence), desc(actions.updatedAt))
      : Promise.resolve([]),
    db.select({ value: count() }).from(crmTasks).where(and(...taskConditions)),
    getEffectivePlaybookRules(c.env.DB, principal.company_id),
    db
      .select()
      .from(pipelineRuns)
      .where(eq(pipelineRuns.companyId, principal.company_id))
      .orderBy(desc(pipelineRuns.startedAt))
      .limit(1),
    db
      .select({
        provider: accountingConnections.provider,
        status: accountingConnections.status,
        lastSyncAt: accountingConnections.lastSyncAt,
      })
      .from(accountingConnections)
      .where(eq(accountingConnections.companyId, principal.company_id)),
    db
      .select()
      .from(accountingSyncRuns)
      .where(eq(accountingSyncRuns.companyId, principal.company_id))
      .orderBy(desc(accountingSyncRuns.startedAt))
      .limit(6),
    db
      .select()
      .from(emailDeliveries)
      .where(eq(emailDeliveries.companyId, principal.company_id))
      .orderBy(desc(emailDeliveries.createdAt))
      .limit(6),
    db
      .select({ value: count() })
      .from(identityCrosswalk)
      .where(eq(identityCrosswalk.companyId, principal.company_id)),
    db
      .select({ value: count() })
      .from(crmCustomers)
      .where(eq(crmCustomers.companyId, principal.company_id)),
  ]);

  const actionIds = scopedActions.map((a) => a.id);
  const [outcomes, decisions] =
    actionIds.length > 0
      ? await Promise.all([
          db
            .select()
            .from(actionOutcomes)
            .where(
              and(
                eq(actionOutcomes.companyId, principal.company_id),
                inArray(actionOutcomes.actionId, actionIds),
              ),
            )
            .orderBy(desc(actionOutcomes.detectedAt)),
          db
            .select()
            .from(actionDecisions)
            .where(
              and(
                eq(actionDecisions.companyId, principal.company_id),
                inArray(actionDecisions.actionId, actionIds),
              ),
            ),
        ])
      : [[], []];

  // Latest DQ check status
  const latestRun = latestPipelineRuns[0] ?? null;
  let dqTotal = 0;
  let dqFailed = 0;
  if (latestRun) {
    const checks = await db
      .select({ passed: dataChecks.passed })
      .from(dataChecks)
      .where(and(eq(dataChecks.companyId, principal.company_id), eq(dataChecks.runId, latestRun.id)));
    dqTotal = checks.length;
    dqFailed = checks.filter((ch) => !ch.passed).length;
  }

  // Compute £ pulse metrics
  const thirtyDaysAgoIso = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const recoveredByAction = new Map<string, number>();
  let verifiedRecoveredTotalPence = 0;
  let verifiedRecovered30dPence = 0;

  for (const out of outcomes) {
    recoveredByAction.set(out.actionId, (recoveredByAction.get(out.actionId) ?? 0) + out.recoveredPence);
    verifiedRecoveredTotalPence += out.recoveredPence;
    if (out.detectedAt >= thirtyDaysAgoIso) {
      verifiedRecovered30dPence += out.recoveredPence;
    }
  }

  let cashAtRiskPence = 0;
  let dormantAtRiskPence = 0;
  let openActionsCount = 0;
  let failedScheduledActions = 0;

  for (const act of scopedActions) {
    if (act.status === 'open' || act.status === 'scheduled') {
      openActionsCount++;
      if (act.playbook === 'overdue_invoices') {
        cashAtRiskPence += act.impactPence;
      } else if (act.playbook === 'dormant_accounts') {
        dormantAtRiskPence += act.impactPence;
      }
    }
    if (act.status === 'scheduled' && Number(act.retryCount ?? 0) >= MAX_SCHEDULED_RETRIES) {
      failedScheduledActions++;
    }
  }

  // Per-playbook feedback loop telemetry
  const decisionsByAction = new Map<string, typeof decisions>();
  for (const d of decisions) {
    const list = decisionsByAction.get(d.actionId) ?? [];
    list.push(d);
    decisionsByAction.set(d.actionId, list);
  }

  const buildLoop = (pb: 'overdue_invoices' | 'dormant_accounts') => {
    const items = scopedActions.filter((a) => a.playbook === pb);
    const openCount = items.filter((a) => a.status === 'open' || a.status === 'scheduled').length;
    const executedCount = items.filter((a) => a.status === 'done' || a.status === 'resolved').length;
    const resolvedCount = items.filter((a) => a.status === 'resolved').length;
    const openImpactPence = items
      .filter((a) => a.status === 'open' || a.status === 'scheduled')
      .reduce((sum, a) => sum + a.impactPence, 0);
    const verifiedPence = items.reduce((sum, a) => sum + (recoveredByAction.get(a.id) ?? 0), 0);

    let approved = 0;
    let dismissed = 0;
    for (const a of items) {
      for (const d of decisionsByAction.get(a.id) ?? []) {
        if (d.decision === 'approve') approved++;
        if (d.decision === 'dismiss') dismissed++;
      }
    }
    const decided = approved + dismissed;
    const approvalRate = decided > 0 ? Math.round((approved / decided) * 1000) / 1000 : 0;
    const dismissRate = decided > 0 ? Math.round((dismissed / decided) * 1000) / 1000 : 0;

    const ruleCfg = pb === 'overdue_invoices' ? effectiveRules.overdue_invoices : effectiveRules.dormant_accounts;
    const triggerText =
      pb === 'overdue_invoices'
        ? `open_balance >= ${formatGbp(effectiveRules.overdue_invoices.config.min_balance_pence)} AND days_overdue >= ${effectiveRules.overdue_invoices.config.min_days_overdue}`
        : `days_silent >= ${effectiveRules.dormant_accounts.config.min_days_silent} AND avg_order >= ${formatGbp(effectiveRules.dormant_accounts.config.min_avg_order_pence)}`;

    return {
      id: pb,
      name: pb === 'overdue_invoices' ? 'Overdue Invoice Recovery' : 'Dormant Account Reactivation',
      version: 'v1.5',
      enabled: ruleCfg.enabled,
      trigger: triggerText,
      open_count: openCount,
      executed_count: executedCount,
      resolved_count: resolvedCount,
      approval_rate: approvalRate,
      dismiss_rate: dismissRate,
      open_impact: penceToGbp(openImpactPence),
      verified_recovered: penceToGbp(verifiedPence),
    };
  };

  const loops = allowedPlaybooks.map((pb) => buildLoop(pb));

  // Top 8 £-ranked open/scheduled priority decisions
  const priorityDecisions = scopedActions
    .filter((a) => a.status === 'open' || a.status === 'scheduled')
    .slice(0, 8)
    .map((a) => ({
      id: a.id,
      playbook: a.playbook,
      subject_id: a.subjectId,
      subject_name: a.subjectName,
      rep_code: a.repCode,
      title: a.title,
      impact: penceToGbp(a.impactPence),
      urgency: a.urgency,
      status: a.status,
      can_approve: canApprovePlaybook(principal.role, a.playbook),
      evidence: JSON.parse(a.evidenceJson) as Array<{ label: string; value: string | number }>,
      run_id: a.runId,
      updated_at: a.updatedAt,
    }));

  // Build unified operational lineage feed
  const feed: FeedItem[] = [];
  for (const out of outcomes.slice(0, 6)) {
    const act = scopedActions.find((a) => a.id === out.actionId);
    feed.push({
      id: out.id,
      kind: 'outcome',
      title: `Verified ${formatGbp(out.recoveredPence)} recovered`,
      detail: `${act?.subjectName ?? out.actionId} · ${out.outcomeType}`,
      status: 'success',
      timestamp: out.detectedAt,
    });
  }
  if (!rowFilter.rep_code) {
    for (const del of recentDeliveries) {
      feed.push({
        id: del.id,
        kind: 'delivery',
        title: del.status === 'sent' ? `Email sent (${del.provider})` : `Email ${del.status} (${del.provider})`,
        detail: del.errorMessage ? `${del.recipient} · ${del.errorMessage}` : del.recipient,
        status: del.status === 'sent' ? 'info' : 'error',
        timestamp: del.createdAt,
      });
    }
    for (const sr of recentSyncRuns) {
      feed.push({
        id: sr.id,
        kind: 'sync',
        title: `${sr.provider} ${sr.trigger} sync ${sr.status}`,
        detail:
          sr.status === 'succeeded'
            ? `${sr.customersSynced} customers · ${sr.invoicesSynced} invoices · ${sr.paymentsSynced} payments`
            : sr.errorMessage ?? 'Sync failed',
        status: sr.status === 'succeeded' ? 'info' : 'error',
        timestamp: sr.finishedAt ?? sr.startedAt,
      });
    }
  }
  feed.sort((a, b) => b.timestamp.localeCompare(a.timestamp));

  // Compiler pipeline 5-stage status
  const connectedAccounting = accountingConns.filter((c) => c.status === 'connected');
  const latestSyncFailed = recentSyncRuns[0]?.status === 'failed';
  const pipelineDegraded =
    latestRun?.status === 'failed' ||
    latestRun?.status === 'failed_checks' ||
    dqFailed > 0 ||
    failedScheduledActions > 0 ||
    latestSyncFailed;

  const enabledRulesCount =
    (effectiveRules.overdue_invoices.enabled ? 1 : 0) +
    (effectiveRules.dormant_accounts.enabled ? 1 : 0);

  const crosswalkEntities =
    (crosswalkCountRow[0]?.value ?? 0) + (crmCustomerCountRow[0]?.value ?? 0);

  return sendGovernedJson(c, {
    compiler_pipeline: {
      status: pipelineDegraded ? 'degraded' : 'healthy',
      stages: [
        {
          id: 'ingest',
          code: '01',
          label: 'Ingest',
          status: latestSyncFailed ? 'error' : connectedAccounting.length > 0 || latestRun ? 'ok' : 'idle',
          metric:
            connectedAccounting.length > 0
              ? `${connectedAccounting.length} live ERP`
              : latestRun
                ? latestRun.id
                : 'CSV / Native',
        },
        {
          id: 'dq_gates',
          code: '02',
          label: 'DQ Gates',
          status: dqFailed > 0 ? 'error' : dqTotal > 0 ? 'ok' : 'idle',
          metric: dqTotal > 0 ? `${dqTotal - dqFailed}/${dqTotal} passed` : 'Ready',
        },
        {
          id: 'crosswalk',
          code: '03',
          label: 'Crosswalk',
          status: 'ok',
          metric: `${crosswalkEntities} entities`,
        },
        {
          id: 'playbooks',
          code: '04',
          label: 'Playbooks',
          status: failedScheduledActions > 0 ? 'error' : enabledRulesCount > 0 ? 'ok' : 'idle',
          metric: `${enabledRulesCount}/2 active`,
        },
        {
          id: 'verify',
          code: '05',
          label: 'Verified £',
          status: outcomes.length > 0 ? 'ok' : 'idle',
          metric: formatGbp(verifiedRecoveredTotalPence),
        },
      ],
    },
    pulse: {
      cash_at_risk: penceToGbp(cashAtRiskPence),
      dormant_at_risk: penceToGbp(dormantAtRiskPence),
      total_open_impact: penceToGbp(cashAtRiskPence + dormantAtRiskPence),
      verified_recovered_total: penceToGbp(verifiedRecoveredTotalPence),
      verified_recovered_30d: penceToGbp(verifiedRecovered30dPence),
      open_actions_count: openActionsCount,
      open_tasks_count: openTasksCountRow[0]?.value ?? 0,
      failed_scheduled_actions: failedScheduledActions,
    },
    loops,
    priority_decisions: priorityDecisions,
    operational_feed: feed.slice(0, 12),
  });
});
