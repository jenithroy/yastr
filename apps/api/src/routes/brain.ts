import { and, count, desc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { Hono } from 'hono';
import { z } from 'zod';
import {
  canAccessOps,
  canApprovePlaybook,
  canReadObjectType,
  findDuplicateCandidates,
  getRowFilter,
  penceToGbp,
  ROLE_POLICIES,
  type PlaybookName,
} from '@yastr/ontology';
import {
  accountingConnections,
  accountingSyncRuns,
  companies,
  crmCustomers,
  crmTasks,
  dataChecks,
  emailDeliveries,
  identityCrosswalk,
  identityRedirects,
  pipelineRuns,
} from '../db/schema.js';
import type { AppContextEnv } from '../env.js';
import { requireAuth } from '../middleware/auth.js';
import { writeAuditEvent } from '../middleware/audit.js';
import { getPrincipal, sendGovernedJson } from '../middleware/policy.js';
import { MAX_SCHEDULED_RETRIES } from '../services/action-dispatcher.js';
import {
  DEFAULT_BACKFILL_WEEKS,
  loadCompanyTrend,
  loadDriftingCustomers,
  pointDaysBefore,
  writeCompanySnapshots,
  type CompanyTrendPoint,
} from '../services/customer-history.js';
import { getNativeDqFreezeState } from '../services/dq-gates.js';
import { buildProvenance, loadDqRuns } from '../services/provenance.js';
import {
  formatGbp,
  formatRuleVersion,
  getEffectivePlaybookRules,
} from '../services/native-compiler.js';

export const brainRoutes = new Hono<AppContextEnv>();

function isWaivedCheck(detailsJson: string | null): boolean {
  if (!detailsJson) return false;
  try {
    return (JSON.parse(detailsJson) as { waived?: boolean }).waived === true;
  } catch {
    return false;
  }
}

interface StatusAggRow {
  playbook: PlaybookName;
  status: string;
  n: number;
  impact: number;
  failed: number;
}

interface OutcomeAggRow {
  playbook: PlaybookName;
  n: number;
  total: number;
  recent: number;
}

interface DecisionAggRow {
  playbook: PlaybookName;
  decision: string;
  n: number;
}

interface PriorityRow {
  id: string;
  playbook: PlaybookName;
  subject_id: string;
  subject_name: string;
  rep_code: string;
  title: string;
  impact_pence: number;
  urgency: 'high' | 'medium' | 'low';
  status: 'open' | 'approved' | 'scheduled' | 'done' | 'dismissed' | 'resolved';
  evidence_json: string;
  run_id: string;
  rule_version: number | null;
  dq_run_id: string | null;
  updated_at: string;
}

interface RecentOutcomeRow {
  id: string;
  action_id: string;
  outcome_type: string;
  recovered_pence: number;
  detected_at: string;
  subject_name: string | null;
}

interface AllOutcomeRow {
  playbook: PlaybookName;
  recovered_pence: number;
  detected_at: string;
}

function isoWeekMonday(isoTimestamp: string): string {
  const datePart = isoTimestamp.slice(0, 10);
  const d = new Date(`${datePart}T00:00:00Z`);
  if (!Number.isFinite(d.getTime())) return datePart;
  const day = d.getUTCDay();
  const diff = day === 0 ? -6 : 1 - day;
  d.setUTCDate(d.getUTCDate() + diff);
  return d.toISOString().slice(0, 10);
}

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
  const companyId = rowFilter.company_id;
  const db = drizzle(c.env.DB);
  const d1 = c.env.DB;

  // Role/rep/playbook scope applied to every action-derived aggregate (alias `a` = actions)
  const scopeClauses = ['a.company_id = ?'];
  const scopeParams: Array<string | number> = [companyId];
  if (rowFilter.rep_code) {
    scopeClauses.push('a.rep_code = ?');
    scopeParams.push(rowFilter.rep_code);
  }
  scopeClauses.push(`a.playbook IN (${allowedPlaybooks.map(() => '?').join(', ') || "''"})`);
  scopeParams.push(...allowedPlaybooks);
  const scope = scopeClauses.join(' AND ');
  const hasScope = allowedPlaybooks.length > 0;
  const thirtyDaysAgoIso = new Date(Date.now() - 30 * 86_400_000).toISOString();

  const all = async <T>(sql: string, params: Array<string | number>): Promise<T[]> =>
    hasScope ? ((await d1.prepare(sql).bind(...params).all<T>()).results ?? []) : [];

  // Phase B3 history: trends and payment drift, for roles that may read customers
  const canSeeCustomers = canReadObjectType(principal.role, 'customer');
  const historyPromise = canSeeCustomers
    ? Promise.all([
        loadCompanyTrend(d1, companyId, { repCode: rowFilter.rep_code, days: 182 }),
        loadDriftingCustomers(d1, companyId, { repCode: rowFilter.rep_code, limit: 8 }),
      ])
    : Promise.resolve(null);

  const taskConditions = [eq(crmTasks.companyId, companyId), eq(crmTasks.status, 'open')];
  if (rowFilter.rep_code) {
    taskConditions.push(eq(crmTasks.assignedRepCode, rowFilter.rep_code));
  }

  const [
    companyRow,
    statusAgg,
    outcomeAgg,
    allOutcomesForSeries,
    decisionAgg,
    priorityRows,
    recentOutcomes,
    openTasksCountRow,
    effectiveRules,
    latestPipelineRuns,
    accountingConns,
    recentSyncRuns,
    recentDeliveries,
    crosswalkCountRow,
    redirectCountRow,
    customersForIdentity,
    freeze,
  ] = await Promise.all([
    db
      .select({ autopilotPaused: companies.autopilotPaused })
      .from(companies)
      .where(eq(companies.id, companyId))
      .limit(1),
    all<StatusAggRow>(
      `SELECT a.playbook AS playbook, a.status AS status, COUNT(*) AS n,
              COALESCE(SUM(a.impact_pence), 0) AS impact,
              COALESCE(SUM(CASE WHEN a.status = 'scheduled' AND a.retry_count >= ? THEN 1 ELSE 0 END), 0) AS failed
       FROM actions a WHERE ${scope}
       GROUP BY a.playbook, a.status`,
      [MAX_SCHEDULED_RETRIES, ...scopeParams],
    ),
    all<OutcomeAggRow>(
      `SELECT a.playbook AS playbook, COUNT(*) AS n,
              COALESCE(SUM(o.recovered_pence), 0) AS total,
              COALESCE(SUM(CASE WHEN o.detected_at >= ? THEN o.recovered_pence ELSE 0 END), 0) AS recent
       FROM action_outcomes o JOIN actions a ON a.id = o.action_id
       WHERE o.company_id = ? AND ${scope}
       GROUP BY a.playbook`,
      [thirtyDaysAgoIso, companyId, ...scopeParams],
    ),
    all<AllOutcomeRow>(
      `SELECT a.playbook AS playbook, o.recovered_pence AS recovered_pence, o.detected_at AS detected_at
       FROM action_outcomes o JOIN actions a ON a.id = o.action_id
       WHERE o.company_id = ? AND ${scope}
       ORDER BY o.detected_at ASC`,
      [companyId, ...scopeParams],
    ),
    all<DecisionAggRow>(
      `SELECT a.playbook AS playbook, d.decision AS decision, COUNT(*) AS n
       FROM action_decisions d JOIN actions a ON a.id = d.action_id
       WHERE d.company_id = ? AND ${scope}
       GROUP BY a.playbook, d.decision`,
      [companyId, ...scopeParams],
    ),
    all<PriorityRow>(
      `SELECT a.id, a.playbook, a.subject_id, a.subject_name, a.rep_code, a.title, a.impact_pence,
              a.urgency, a.status, a.evidence_json, a.run_id, a.rule_version, a.dq_run_id, a.updated_at
       FROM actions a WHERE ${scope} AND a.status IN ('open', 'scheduled')
       ORDER BY a.impact_pence DESC, a.updated_at DESC
       LIMIT 8`,
      scopeParams,
    ),
    all<RecentOutcomeRow>(
      `SELECT o.id, o.action_id, o.outcome_type, o.recovered_pence, o.detected_at, a.subject_name
       FROM action_outcomes o JOIN actions a ON a.id = o.action_id
       WHERE o.company_id = ? AND ${scope}
       ORDER BY o.detected_at DESC
       LIMIT 6`,
      [companyId, ...scopeParams],
    ),
    db.select({ value: count() }).from(crmTasks).where(and(...taskConditions)),
    getEffectivePlaybookRules(d1, companyId),
    db
      .select()
      .from(pipelineRuns)
      .where(eq(pipelineRuns.companyId, companyId))
      .orderBy(desc(pipelineRuns.startedAt))
      .limit(1),
    db
      .select({
        provider: accountingConnections.provider,
        status: accountingConnections.status,
        lastSyncAt: accountingConnections.lastSyncAt,
      })
      .from(accountingConnections)
      .where(eq(accountingConnections.companyId, companyId)),
    db
      .select()
      .from(accountingSyncRuns)
      .where(eq(accountingSyncRuns.companyId, companyId))
      .orderBy(desc(accountingSyncRuns.startedAt))
      .limit(6),
    db
      .select()
      .from(emailDeliveries)
      .where(eq(emailDeliveries.companyId, companyId))
      .orderBy(desc(emailDeliveries.createdAt))
      .limit(6),
    db
      .select({ value: count() })
      .from(identityCrosswalk)
      .where(eq(identityCrosswalk.companyId, companyId)),
    db
      .select({ value: count() })
      .from(identityRedirects)
      .where(eq(identityRedirects.companyId, companyId)),
    db
      .select({
        id: crmCustomers.id,
        name: crmCustomers.name,
        postcode: crmCustomers.postcode,
        sourceSystem: crmCustomers.sourceSystem,
        createdAt: crmCustomers.createdAt,
      })
      .from(crmCustomers)
      .where(eq(crmCustomers.companyId, companyId)),
    getNativeDqFreezeState(d1, companyId),
  ]);

  // Latest DQ check status
  const latestRun = latestPipelineRuns[0] ?? null;
  let dqTotal = 0;
  let dqFailed = 0;
  let dqWaived = 0;
  if (latestRun) {
    const checks = await db
      .select({ passed: dataChecks.passed, detailsJson: dataChecks.detailsJson })
      .from(dataChecks)
      .where(and(eq(dataChecks.companyId, companyId), eq(dataChecks.runId, latestRun.id)));
    dqTotal = checks.length;
    for (const ch of checks) {
      if (ch.passed) continue;
      if (isWaivedCheck(ch.detailsJson)) dqWaived++;
      else dqFailed++;
    }
  }

  // Open operational alerts (owner/admin only — reps and credit control don't see ops alerts)
  const openAlertsCount = canAccessOps(principal.role)
    ? Number(
        (
          await d1
            .prepare(`SELECT COUNT(*) AS n FROM alerts WHERE company_id = ?1 AND status = 'open'`)
            .bind(companyId)
            .first<{ n: number }>()
        )?.n ?? 0,
      )
    : 0;

  // £ pulse metrics from real aggregates across ALL allowed playbooks
  const isLive = (status: string) => status === 'open' || status === 'scheduled';
  let cashAtRiskPence = 0;
  let dormantAtRiskPence = 0;
  let creditBreachAtRiskPence = 0;
  let stockoutAtRiskPence = 0;
  let marginAtRiskPence = 0;
  let totalOpenImpactPence = 0;
  let openActionsCount = 0;
  let failedScheduledActions = 0;
  const countsByStatus: Record<string, number> = {
    open: 0,
    approved: 0,
    scheduled: 0,
    done: 0,
    dismissed: 0,
    resolved: 0,
  };
  for (const row of statusAgg) {
    failedScheduledActions += Number(row.failed);
    countsByStatus[row.status] = (countsByStatus[row.status] ?? 0) + Number(row.n);
    if (!isLive(row.status)) continue;
    openActionsCount += Number(row.n);
    const impact = Number(row.impact);
    totalOpenImpactPence += impact;
    if (row.playbook === 'overdue_invoices') cashAtRiskPence += impact;
    if (row.playbook === 'dormant_accounts') dormantAtRiskPence += impact;
    if (row.playbook === 'credit_limit_breach') creditBreachAtRiskPence += impact;
    if (row.playbook === 'stockout_risk') stockoutAtRiskPence += impact;
    if (row.playbook === 'margin_erosion') marginAtRiskPence += impact;
  }

  let verifiedRecoveredTotalPence = 0;
  let verifiedRecovered30dPence = 0;
  let outcomesCount = 0;
  for (const row of outcomeAgg) {
    verifiedRecoveredTotalPence += Number(row.total);
    verifiedRecovered30dPence += Number(row.recent);
    outcomesCount += Number(row.n);
  }

  let totalApprovedCount = 0;
  let totalDismissedCount = 0;
  for (const d of decisionAgg) {
    if (d.decision === 'approve') totalApprovedCount += Number(d.n);
    if (d.decision === 'dismiss') totalDismissedCount += Number(d.n);
  }
  const totalDecidedCount = totalApprovedCount + totalDismissedCount;
  const overallApprovalRate =
    totalDecidedCount > 0 ? Math.round((totalApprovedCount / totalDecidedCount) * 1000) / 1000 : null;

  // Real weekly verified £ recovery series (from action_outcomes)
  const recoveryByWeekMap = new Map<
    string,
    { totalPence: number; outcomesCount: number; byPlaybook: Partial<Record<PlaybookName, number>> }
  >();
  for (const out of allOutcomesForSeries) {
    const wk = isoWeekMonday(out.detected_at);
    const entry = recoveryByWeekMap.get(wk) ?? { totalPence: 0, outcomesCount: 0, byPlaybook: {} };
    const amt = Number(out.recovered_pence);
    entry.totalPence += amt;
    entry.outcomesCount += 1;
    entry.byPlaybook[out.playbook] = (entry.byPlaybook[out.playbook] ?? 0) + amt;
    recoveryByWeekMap.set(wk, entry);
  }
  const recoveryByWeek = Array.from(recoveryByWeekMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-12)
    .map(([weekStart, val]) => ({
      week_start: weekStart,
      recovered: penceToGbp(val.totalPence),
      outcomes_count: val.outcomesCount,
      by_playbook: Object.fromEntries(
        Object.entries(val.byPlaybook).map(([pb, p]) => [pb, penceToGbp(p ?? 0)]),
      ),
    }));

  // Per-playbook feedback loop telemetry (all 5 compiled playbooks)
  const PLAYBOOK_META: Record<
    PlaybookName,
    { name: string; short_label: string; trigger: string }
  > = {
    overdue_invoices: {
      name: 'Overdue Invoice Recovery',
      short_label: 'Overdue',
      trigger: `open_balance >= ${formatGbp(effectiveRules.overdue_invoices.config.min_balance_pence)} AND days_overdue >= ${effectiveRules.overdue_invoices.config.min_days_overdue}`,
    },
    dormant_accounts: {
      name: 'Dormant Account Reactivation',
      short_label: 'Dormant',
      trigger: `days_silent >= ${effectiveRules.dormant_accounts.config.min_days_silent} AND avg_order >= ${formatGbp(effectiveRules.dormant_accounts.config.min_avg_order_pence)}`,
    },
    credit_limit_breach: {
      name: 'Credit Limit Breach',
      short_label: 'Credit',
      trigger: `credit_utilisation >= ${effectiveRules.credit_limit_breach.config.min_utilization_pct}% AND exposure >= ${formatGbp(effectiveRules.credit_limit_breach.config.min_exposure_pence)}`,
    },
    stockout_risk: {
      name: 'Stockout & Reorder Risk',
      short_label: 'Stockout',
      trigger: `reorder_point - stock_qty >= ${effectiveRules.stockout_risk.config.min_reorder_gap} (PO ${effectiveRules.stockout_risk.config.reorder_multiplier}x)`,
    },
    margin_erosion: {
      name: 'Margin Erosion Alert',
      short_label: 'Margin',
      trigger: `gross_margin_pct < ${effectiveRules.margin_erosion.config.min_margin_pct}% AND sell_price >= ${formatGbp(effectiveRules.margin_erosion.config.min_sell_price_pence)}`,
    },
  };

  const buildLoop = (pb: PlaybookName) => {
    const rows = statusAgg.filter((r) => r.playbook === pb);
    const sumWhere = (pred: (status: string) => boolean, field: 'n' | 'impact') =>
      rows.filter((r) => pred(r.status)).reduce((sum, r) => sum + Number(r[field]), 0);

    const decisions = decisionAgg.filter((d) => d.playbook === pb);
    const approved = decisions.filter((d) => d.decision === 'approve').reduce((s2, d) => s2 + Number(d.n), 0);
    const dismissed = decisions.filter((d) => d.decision === 'dismiss').reduce((s2, d) => s2 + Number(d.n), 0);
    const decided = approved + dismissed;
    const verifiedPence = Number(outcomeAgg.find((o) => o.playbook === pb)?.total ?? 0);

    const ruleCfg = effectiveRules[pb];
    const meta = PLAYBOOK_META[pb];

    return {
      id: pb,
      name: meta.name,
      short_label: meta.short_label,
      version: formatRuleVersion(ruleCfg),
      enabled: ruleCfg.enabled,
      autonomy_tier: ruleCfg.autonomy_tier,
      max_auto_impact_pence: ruleCfg.max_auto_impact_pence,
      max_auto_daily: ruleCfg.max_auto_daily,
      trigger: meta.trigger,
      open_count: sumWhere(isLive, 'n'),
      executed_count: sumWhere((st) => st === 'done' || st === 'resolved', 'n'),
      resolved_count: sumWhere((st) => st === 'resolved', 'n'),
      approved_count: approved,
      dismissed_count: dismissed,
      approval_rate: decided > 0 ? Math.round((approved / decided) * 1000) / 1000 : 0,
      dismiss_rate: decided > 0 ? Math.round((dismissed / decided) * 1000) / 1000 : 0,
      open_impact: penceToGbp(sumWhere(isLive, 'impact')),
      verified_recovered: penceToGbp(verifiedPence),
    };
  };

  const loops = allowedPlaybooks.map((pb) => buildLoop(pb));

  // Top 8 £-ranked open/scheduled priority decisions, each with "why was this generated?"
  const priorityDqRuns = await loadDqRuns(d1, companyId, priorityRows.map((a) => a.dq_run_id));
  const priorityDecisions = priorityRows.map((a) => ({
    id: a.id,
    playbook: a.playbook,
    subject_id: a.subject_id,
    subject_name: a.subject_name,
    rep_code: a.rep_code,
    title: a.title,
    impact: penceToGbp(Number(a.impact_pence)),
    urgency: a.urgency,
    status: a.status,
    can_approve: canApprovePlaybook(principal.role, a.playbook),
    evidence: JSON.parse(a.evidence_json) as Array<{ label: string; value: string | number }>,
    run_id: a.run_id,
    provenance: buildProvenance(
      { playbook: a.playbook, runId: a.run_id, ruleVersion: a.rule_version, dqRunId: a.dq_run_id },
      priorityDqRuns,
    ),
    updated_at: a.updated_at,
  }));

  // Build unified operational lineage feed
  const feed: FeedItem[] = [];
  for (const out of recentOutcomes) {
    feed.push({
      id: out.id,
      kind: 'outcome',
      title: `Verified ${formatGbp(Number(out.recovered_pence))} recovered`,
      detail: `${out.subject_name ?? out.action_id} · ${out.outcome_type}`,
      status: 'success',
      timestamp: out.detected_at,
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

  // Identity resolution health: canonical golden records, merges, and open duplicate reviews
  const goldenCount = customersForIdentity.length;
  const sourceMappings = crosswalkCountRow[0]?.value ?? 0;
  const mergesCount = redirectCountRow[0]?.value ?? 0;
  const duplicateReviews = findDuplicateCandidates(
    customersForIdentity.map((cust) => ({
      id: cust.id,
      name: cust.name,
      postcode: cust.postcode,
      source_system: cust.sourceSystem,
      created_at: cust.createdAt,
    })),
    { limit: 1000 },
  ).length;

  // Compiler pipeline 5-stage status
  const connectedAccounting = accountingConns.filter((conn) => conn.status === 'connected');
  const latestSyncFailed = recentSyncRuns[0]?.status === 'failed';
  const pipelineDegraded =
    latestRun?.status === 'failed' ||
    (latestRun?.status === 'failed_checks' && freeze.frozen) ||
    dqFailed > 0 ||
    freeze.frozen ||
    failedScheduledActions > 0 ||
    latestSyncFailed;

  const history = await historyPromise;
  const trendPoints: CompanyTrendPoint[] = history?.[0] ?? [];
  const latestTrend = trendPoints[trendPoints.length - 1] ?? null;
  const trend30 = pointDaysBefore(trendPoints, 30);
  const delta = (cur: number, prev: number | undefined) => ({
    current: penceToGbp(cur),
    previous: prev === undefined ? null : penceToGbp(prev),
  });
  const trends = history
    ? {
        latest_date: latestTrend?.date ?? null,
        compared_to: trend30?.date ?? null,
        points: trendPoints.map((p) => ({
          date: p.date,
          customers: p.customers,
          revenue_12m: penceToGbp(p.revenue_12m_pence),
          credit_used: penceToGbp(p.credit_used_pence),
          overdue_balance: penceToGbp(p.overdue_balance_pence),
          days_late_avg: p.days_late_avg,
          drifting: p.drifting,
        })),
        change_30d: latestTrend
          ? {
              revenue_12m: delta(latestTrend.revenue_12m_pence, trend30?.revenue_12m_pence),
              credit_used: delta(latestTrend.credit_used_pence, trend30?.credit_used_pence),
              overdue_balance: delta(latestTrend.overdue_balance_pence, trend30?.overdue_balance_pence),
              days_late_avg: {
                current: latestTrend.days_late_avg,
                previous: trend30 ? trend30.days_late_avg : null,
              },
            }
          : null,
      }
    : null;
  const drift = history?.[1] ?? null;
  const paymentDrift = drift
    ? {
        total: drift.total,
        credit_used: penceToGbp(drift.credit_used_pence),
        items: drift.items.map((d) => ({
          customer_id: d.customer_id,
          customer_name: d.customer_name,
          rep_code: d.rep_code,
          snapshot_date: d.snapshot_date,
          days_late_baseline: d.days_late_baseline,
          days_late_recent: d.days_late_recent,
          increase_days: Math.round((d.days_late_recent - d.days_late_baseline) * 10) / 10,
          recent_sample: d.recent_sample,
          baseline_sample: d.baseline_sample,
          credit_used: penceToGbp(d.credit_used_pence),
          overdue_balance: penceToGbp(d.overdue_balance_pence),
        })),
      }
    : null;

  const enabledRulesCount = allowedPlaybooks.filter((pb) => effectiveRules[pb].enabled).length;
  const tier2PlaybooksCount = allowedPlaybooks.filter(
    (pb) => effectiveRules[pb].enabled && effectiveRules[pb].autonomy_tier === 2,
  ).length;
  const autopilotPaused = companyRow[0]?.autopilotPaused ?? true;

  return sendGovernedJson(c, {
    autopilot: {
      paused: autopilotPaused,
      tier2_playbooks: tier2PlaybooksCount,
    },
    compiler_pipeline: {
      status: pipelineDegraded ? 'degraded' : 'healthy',
      frozen: freeze.frozen,
      frozen_reason: freeze.reason,
      dq_override: freeze.override
        ? {
            id: freeze.override.id,
            run_id: freeze.override.run_id,
            reason: freeze.override.reason,
            expires_at: freeze.override.expires_at,
          }
        : null,
      open_alerts_count: openAlertsCount,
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
          status:
            dqFailed > 0 || freeze.frozen
              ? 'error'
              : freeze.override || dqWaived > 0
                ? 'warn'
                : dqTotal > 0
                  ? 'ok'
                  : 'idle',
          metric: freeze.frozen
            ? `Tripped: ${freeze.failed_gates.join(', ') || 'see crosswalk'}`
            : freeze.override
              ? `Overridden until ${freeze.override.expires_at.slice(0, 10)}`
              : dqTotal > 0
                ? `${dqTotal - dqFailed - dqWaived}/${dqTotal} passed${dqWaived > 0 ? ` · ${dqWaived} waived` : ''}`
                : 'Ready',
        },
        {
          id: 'crosswalk',
          code: '03',
          label: 'Crosswalk',
          status: goldenCount === 0 ? 'idle' : duplicateReviews > 0 ? 'warn' : 'ok',
          metric:
            goldenCount === 0
              ? 'No entities'
              : duplicateReviews > 0
                ? `${goldenCount} golden · ${duplicateReviews} to review`
                : `${goldenCount} golden · ${sourceMappings} sources · ${mergesCount} merged`,
        },
        {
          id: 'playbooks',
          code: '04',
          label: 'Playbooks',
          status: freeze.frozen || failedScheduledActions > 0 ? 'error' : enabledRulesCount > 0 ? 'ok' : 'idle',
          metric: freeze.frozen
            ? 'Frozen by DQ gates'
            : `${enabledRulesCount}/${allowedPlaybooks.length} active`,
        },
        {
          id: 'verify',
          code: '05',
          label: 'Verified £',
          status: outcomesCount > 0 ? 'ok' : 'idle',
          metric: formatGbp(verifiedRecoveredTotalPence),
        },
      ],
    },
    pulse: {
      customers_count: goldenCount,
      cash_at_risk: penceToGbp(cashAtRiskPence),
      dormant_at_risk: penceToGbp(dormantAtRiskPence),
      credit_breach_at_risk: penceToGbp(creditBreachAtRiskPence),
      stockout_at_risk: penceToGbp(stockoutAtRiskPence),
      margin_at_risk: penceToGbp(marginAtRiskPence),
      total_open_impact: penceToGbp(totalOpenImpactPence),
      verified_recovered_total: penceToGbp(verifiedRecoveredTotalPence),
      verified_recovered_30d: penceToGbp(verifiedRecovered30dPence),
      open_actions_count: openActionsCount,
      open_tasks_count: openTasksCountRow[0]?.value ?? 0,
      failed_scheduled_actions: failedScheduledActions,
      counts_by_status: countsByStatus,
      decided_count: totalDecidedCount,
      approved_count: totalApprovedCount,
      dismissed_count: totalDismissedCount,
      overall_approval_rate: overallApprovalRate,
    },
    recovery_by_week: recoveryByWeek,
    loops,
    trends,
    payment_drift: paymentDrift,
    priority_decisions: priorityDecisions,
    operational_feed: feed.slice(0, 12),
  });
});

const RebuildHistorySchema = z
  .object({ backfill_weeks: z.number().int().min(0).max(52).default(DEFAULT_BACKFILL_WEEKS) })
  .strict();

/**
 * POST /api/v1/brain/history/rebuild
 * Owner/admin: recompute today's customer snapshots and rebuild every customer's weekly backfill
 * from the dated ledger (e.g. after a historical import). Daily rows are never overwritten by backfill.
 */
brainRoutes.post('/brain/history/rebuild', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (principal.role !== 'owner' && principal.role !== 'admin') {
    return c.json({ error: 'Forbidden: only owners and admins can rebuild customer history' }, 403);
  }
  const parsed = RebuildHistorySchema.safeParse((await c.req.json().catch(() => ({}))) ?? {});
  if (!parsed.success) {
    return c.json({ error: 'Invalid rebuild payload', details: parsed.error.flatten() }, 400);
  }
  const summary = await writeCompanySnapshots(c.env.DB, principal.company_id, {
    backfillWeeks: parsed.data.backfill_weeks,
    rebuildBackfill: true,
  });
  await writeAuditEvent(c.env.DB, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'customer_history_rebuilt',
    resourceType: 'customer_metric_snapshots',
    metadata: { ...summary, backfill_weeks: parsed.data.backfill_weeks },
  });
  return sendGovernedJson(c, summary);
});
