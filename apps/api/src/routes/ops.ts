import { and, count, desc, eq, gte, inArray, lt, lte } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { z } from 'zod';
import { apiEnvelope, canAccessOps, getRowFilter, IsoDateSchema, penceToGbp } from '@yastr/ontology';
import {
  actionDecisions,
  actionOutcomes,
  actions,
  auditEvents,
  dataChecks,
  pipelineRuns,
  sessions,
  users,
} from '../db/schema.js';
import type { AppContextEnv } from '../env.js';
import { sha256Hex } from '../lib/crypto.js';
import { requireAuth, SESSION_COOKIE_NAME } from '../middleware/auth.js';
import { getPrincipal, sendGovernedJson } from '../middleware/policy.js';
import { MAX_SCHEDULED_RETRIES } from '../services/action-dispatcher.js';
import { executeAndPersistPipelineRun } from '../services/pipeline-sync.js';

const TriggerRunSchema = z.object({
  run_id: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
  as_of_date: IsoDateSchema,
});

export const opsRoutes = new Hono<AppContextEnv>();

/**
 * GET /api/v1/health
 * Reports release version always; when authenticated, includes company-scoped
 * last pipeline run status, failed checks count, and unsent action queue count.
 */
opsRoutes.get('/health', async (c) => {
  const version = c.env.APP_VERSION ?? '0.1.0';
  const rawToken = getCookie(c, SESSION_COOKIE_NAME);

  if (!rawToken) {
    return c.json(
      apiEnvelope(
        {
          status: 'ok',
          version,
        },
        null,
      ),
    );
  }

  const db = drizzle(c.env.DB);
  const tokenHash = await sha256Hex(rawToken);
  const now = new Date().toISOString();

  const sessionRows = await db
    .select({
      companyId: users.companyId,
      role: users.role,
      expiresAt: sessions.expiresAt,
      active: users.active,
    })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(eq(sessions.id, tokenHash))
    .limit(1);

  const session = sessionRows[0];
  if (!session || !session.active || session.expiresAt <= now) {
    return c.json(apiEnvelope({ status: 'ok', version }, null));
  }

  const [lastRun] = await db
    .select()
    .from(pipelineRuns)
    .where(eq(pipelineRuns.companyId, session.companyId))
    .orderBy(desc(pipelineRuns.startedAt))
    .limit(1);

  let failedChecks = 0;
  if (lastRun) {
    const [failedRow] = await db
      .select({ value: count() })
      .from(dataChecks)
      .where(
        and(
          eq(dataChecks.companyId, session.companyId),
          eq(dataChecks.runId, lastRun.id),
          eq(dataChecks.passed, false),
        ),
      );
    failedChecks = failedRow?.value ?? 0;
  }

  const [unsentRow, exhaustedRow] = await Promise.all([
    db
      .select({ value: count() })
      .from(actions)
      .where(
        and(
          eq(actions.companyId, session.companyId),
          inArray(actions.status, ['open', 'approved', 'scheduled']),
        ),
      ),
    db
      .select({ value: count() })
      .from(actions)
      .where(
        and(
          eq(actions.companyId, session.companyId),
          eq(actions.status, 'scheduled'),
          gte(actions.retryCount, MAX_SCHEDULED_RETRIES),
        ),
      ),
  ]);

  const failedScheduledActions = exhaustedRow[0]?.value ?? 0;

  return c.json(
    apiEnvelope(
      {
        status:
          lastRun?.status === 'failed' ||
          lastRun?.status === 'failed_checks' ||
          failedScheduledActions > 0
            ? 'degraded'
            : 'ok',
        version,
        last_pipeline_run: lastRun
          ? {
              run_id: lastRun.id,
              status: lastRun.status,
              started_at: lastRun.startedAt,
              finished_at: lastRun.finishedAt,
              transform_version: lastRun.transformVersion,
            }
          : null,
        failed_checks: failedChecks,
        unsent_action_queue: unsentRow[0]?.value ?? 0,
        failed_scheduled_actions: failedScheduledActions,
      },
      lastRun?.id ?? null,
    ),
  );
});

opsRoutes.get('/runs', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAccessOps(principal.role)) {
    return c.json({ error: 'Forbidden: ops access requires owner or admin role' }, 403);
  }

  const db = drizzle(c.env.DB);
  const runs = await db
    .select()
    .from(pipelineRuns)
    .where(eq(pipelineRuns.companyId, principal.company_id))
    .orderBy(desc(pipelineRuns.startedAt))
    .limit(25);

  return sendGovernedJson(
    c,
    runs.map((r) => ({
      run_id: r.id,
      status: r.status,
      transform_version: r.transformVersion,
      raw_prefix: r.rawPrefix,
      ont_prefix: r.ontPrefix,
      row_counts: r.rowCountsJson ? JSON.parse(r.rowCountsJson) : null,
      started_at: r.startedAt,
      finished_at: r.finishedAt,
      error_message: r.errorMessage,
    })),
  );
});

opsRoutes.get('/checks', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAccessOps(principal.role)) {
    return c.json({ error: 'Forbidden: ops access requires owner or admin role' }, 403);
  }

  const runIdParam = c.req.query('run_id');
  const db = drizzle(c.env.DB);

  let targetRunId = runIdParam ?? null;
  if (!targetRunId) {
    const [latest] = await db
      .select({ id: pipelineRuns.id })
      .from(pipelineRuns)
      .where(eq(pipelineRuns.companyId, principal.company_id))
      .orderBy(desc(pipelineRuns.startedAt))
      .limit(1);
    targetRunId = latest?.id ?? null;
  }

  if (!targetRunId) {
    return sendGovernedJson(c, []);
  }

  const checks = await db
    .select()
    .from(dataChecks)
    .where(and(eq(dataChecks.companyId, principal.company_id), eq(dataChecks.runId, targetRunId)))
    .orderBy(desc(dataChecks.checkedAt));

  return sendGovernedJson(
    c,
    checks.map((chk) => ({
      id: chk.id,
      run_id: chk.runId,
      check_name: chk.checkName,
      passed: chk.passed,
      actual_value: chk.actualValue,
      threshold: chk.threshold,
      details: chk.detailsJson ? JSON.parse(chk.detailsJson) : null,
      checked_at: chk.checkedAt,
    })),
  );
});

opsRoutes.post('/runs/trigger', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAccessOps(principal.role)) {
    return c.json({ error: 'Forbidden: pipeline trigger requires owner or admin role' }, 403);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = TriggerRunSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid run trigger payload', details: parsed.error.flatten() }, 400);
  }

  const result = await executeAndPersistPipelineRun(c.env, {
    companyId: principal.company_id,
    runId: parsed.data.run_id,
    asOfDate: parsed.data.as_of_date,
    triggeredByUserId: principal.user_id,
    triggeredByRole: principal.role,
  });

  return sendGovernedJson(c, {
    run_id: result.run_id,
    status: result.status,
    checks_passed: result.checks.filter((ch) => ch.passed).length,
    checks_total: result.checks.length,
    row_counts: result.row_counts,
    actions_generated: result.generated_actions.length,
    outcomes_detected: result.detected_outcomes.length,
    resolved_action_ids: result.resolved_action_ids,
    error_message: result.error_message,
  });
});

/**
 * GET /api/v1/audit
 * Cursor-paginated, filterable append-only audit trail (owner/admin only).
 */
opsRoutes.get('/audit', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAccessOps(principal.role)) {
    return c.json({ error: 'Forbidden: audit trail access requires owner or admin role' }, 403);
  }

  const eventType = c.req.query('event_type')?.trim();
  const userId = c.req.query('user_id')?.trim();
  const from = c.req.query('from')?.trim();
  const to = c.req.query('to')?.trim();
  const cursor = c.req.query('cursor')?.trim();
  const rawLimit = Number.parseInt(c.req.query('limit') ?? '50', 10);
  const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, rawLimit)) : 50;

  const conditions = [eq(auditEvents.companyId, principal.company_id)];
  if (eventType) conditions.push(eq(auditEvents.eventType, eventType));
  if (userId) conditions.push(eq(auditEvents.userId, userId));
  if (from) conditions.push(gte(auditEvents.createdAt, from));
  if (to) conditions.push(lte(auditEvents.createdAt, to));
  if (cursor) conditions.push(lt(auditEvents.createdAt, cursor));

  const db = drizzle(c.env.DB);
  const rows = await db
    .select()
    .from(auditEvents)
    .where(and(...conditions))
    .orderBy(desc(auditEvents.createdAt), desc(auditEvents.id))
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const nextCursor = hasMore ? (pageRows[pageRows.length - 1]?.createdAt ?? null) : null;

  return sendGovernedJson(c, {
    items: pageRows.map((ev) => ({
      id: ev.id,
      user_id: ev.userId,
      role: ev.role,
      event_type: ev.eventType,
      resource_type: ev.resourceType,
      resource_id: ev.resourceId,
      metadata: ev.metadataJson ? JSON.parse(ev.metadataJson) : null,
      created_at: ev.createdAt,
    })),
    next_cursor: nextCursor,
  });
});

function isoWeekMonday(isoTimestamp: string): string {
  const datePart = isoTimestamp.slice(0, 10);
  const d = new Date(`${datePart}T00:00:00Z`);
  if (!Number.isFinite(d.getTime())) return datePart;
  const day = d.getUTCDay();
  const diff = day === 0 ? -6 : 1 - day;
  d.setUTCDate(d.getUTCDate() + diff);
  return d.toISOString().slice(0, 10);
}

/**
 * GET /api/v1/analytics/recovery
 * Aggregates verified £ recovered, open impact, approval rate, and weekly recovery trends
 * strictly scoped by company_id (and rep_code for sales_rep).
 */
opsRoutes.get('/analytics/recovery', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  const rowFilter = getRowFilter(principal);
  const db = drizzle(c.env.DB);

  const actionConditions = [eq(actions.companyId, rowFilter.company_id)];
  if (rowFilter.rep_code) {
    actionConditions.push(eq(actions.repCode, rowFilter.rep_code));
  }

  const scopedActions = await db
    .select()
    .from(actions)
    .where(and(...actionConditions));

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
            ),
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

  const recoveredByAction = new Map<string, number>();
  const weekBuckets = new Map<string, { recoveredPence: number; outcomesCount: number }>();

  for (const out of outcomes) {
    recoveredByAction.set(out.actionId, (recoveredByAction.get(out.actionId) ?? 0) + out.recoveredPence);
    const week = isoWeekMonday(out.detectedAt);
    const prev = weekBuckets.get(week) ?? { recoveredPence: 0, outcomesCount: 0 };
    prev.recoveredPence += out.recoveredPence;
    prev.outcomesCount += 1;
    weekBuckets.set(week, prev);
  }

  let openImpactPence = 0;
  let totalRecoveredPence = 0;
  let resolvedCount = 0;

  const byPlaybookMap = new Map<
    string,
    { openImpactPence: number; recoveredPence: number; actionsTotal: number; resolvedCount: number }
  >();
  const byRepMap = new Map<
    string,
    { openImpactPence: number; recoveredPence: number; actionsTotal: number; resolvedCount: number }
  >();

  for (const act of scopedActions) {
    const isOpen = act.status === 'open' || act.status === 'scheduled';
    const isResolved = act.status === 'resolved';
    const actRecovered = recoveredByAction.get(act.id) ?? 0;

    if (isOpen) openImpactPence += act.impactPence;
    if (isResolved) resolvedCount += 1;
    totalRecoveredPence += actRecovered;

    const pbStats = byPlaybookMap.get(act.playbook) ?? {
      openImpactPence: 0,
      recoveredPence: 0,
      actionsTotal: 0,
      resolvedCount: 0,
    };
    if (isOpen) pbStats.openImpactPence += act.impactPence;
    if (isResolved) pbStats.resolvedCount += 1;
    pbStats.recoveredPence += actRecovered;
    pbStats.actionsTotal += 1;
    byPlaybookMap.set(act.playbook, pbStats);

    const repStats = byRepMap.get(act.repCode) ?? {
      openImpactPence: 0,
      recoveredPence: 0,
      actionsTotal: 0,
      resolvedCount: 0,
    };
    if (isOpen) repStats.openImpactPence += act.impactPence;
    if (isResolved) repStats.resolvedCount += 1;
    repStats.recoveredPence += actRecovered;
    repStats.actionsTotal += 1;
    byRepMap.set(act.repCode, repStats);
  }

  const approvedCount = decisions.filter((d) => d.decision === 'approve').length;
  const dismissedCount = decisions.filter((d) => d.decision === 'dismiss').length;
  const decidedTotal = approvedCount + dismissedCount;
  const approvalRate = decidedTotal > 0 ? Math.round((approvedCount / decidedTotal) * 1000) / 1000 : 0;

  return sendGovernedJson(c, {
    totals: {
      open_impact: penceToGbp(openImpactPence),
      total_recovered: penceToGbp(totalRecoveredPence),
      actions_total: scopedActions.length,
      approved_count: approvedCount,
      dismissed_count: dismissedCount,
      resolved_count: resolvedCount,
      approval_rate: approvalRate,
    },
    by_playbook: [...byPlaybookMap.entries()].map(([playbook, s]) => ({
      playbook,
      open_impact: penceToGbp(s.openImpactPence),
      recovered: penceToGbp(s.recoveredPence),
      actions_total: s.actionsTotal,
      resolved_count: s.resolvedCount,
    })),
    by_rep: [...byRepMap.entries()]
      .sort((a, b) => b[1].recoveredPence - a[1].recoveredPence)
      .map(([rep_code, s]) => ({
        rep_code,
        open_impact: penceToGbp(s.openImpactPence),
        recovered: penceToGbp(s.recoveredPence),
        actions_total: s.actionsTotal,
        resolved_count: s.resolvedCount,
      })),
    by_week: [...weekBuckets.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([week_start, s]) => ({
        week_start,
        recovered: penceToGbp(s.recoveredPence),
        outcomes_count: s.outcomesCount,
      })),
  });
});
