import { and, count, desc, eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { z } from 'zod';
import { apiEnvelope, canAccessOps, IsoDateSchema } from '@yastr/ontology';
import { actions, dataChecks, pipelineRuns, sessions, users } from '../db/schema.js';
import type { AppContextEnv } from '../env.js';
import { sha256Hex } from '../lib/crypto.js';
import { requireAuth, SESSION_COOKIE_NAME } from '../middleware/auth.js';
import { getPrincipal, sendGovernedJson } from '../middleware/policy.js';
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

  const [unsentRow] = await db
    .select({ value: count() })
    .from(actions)
    .where(
      and(
        eq(actions.companyId, session.companyId),
        inArray(actions.status, ['open', 'approved', 'scheduled']),
      ),
    );

  return c.json(
    apiEnvelope(
      {
        status: lastRun?.status === 'failed' || lastRun?.status === 'failed_checks' ? 'degraded' : 'ok',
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
        unsent_action_queue: unsentRow?.value ?? 0,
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
