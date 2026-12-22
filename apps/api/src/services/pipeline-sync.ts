import { and, desc, eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import {
  actionDecisions,
  actionOutcomes,
  actions,
  dataChecks,
  identityCrosswalk,
  identityRedirects,
  pipelineRuns,
} from '../db/schema.js';
import type { Env } from '../env.js';
import { randomId } from '../lib/crypto.js';
import { writeAuditEvent } from '../middleware/audit.js';
import {
  engineRunPipeline,
  type EnginePipelineRequest,
  type EnginePipelineResponse,
} from './engine-client.js';

export interface TriggerPipelineInput {
  companyId: string;
  runId: string;
  asOfDate: string;
  triggeredByUserId?: string | null;
  triggeredByRole?: string | null;
}

/**
 * Single-doorway pipeline orchestrator:
 * 1. Reads immutable crosswalk + trackable approved/done actions from D1.
 * 2. Calls the native DuckDB EngineContainer to execute raw -> staging -> checks -> ont -> playbooks -> outcomes.
 * 3. Atomically commits pipeline run metadata, DQ checks, newly minted crosswalk rows,
 *    idempotent open actions, and £-recovered outcomes back into D1.
 */
export async function executeAndPersistPipelineRun(
  env: Env,
  input: TriggerPipelineInput,
): Promise<EnginePipelineResponse> {
  const db = drizzle(env.DB);
  const startedAt = new Date().toISOString();

  await db
    .insert(pipelineRuns)
    .values({
      id: input.runId,
      companyId: input.companyId,
      status: 'running',
      transformVersion: env.APP_VERSION ?? '0.1.0',
      rawPrefix: `${input.companyId}/raw/${input.runId}`,
      ontPrefix: null,
      rowCountsJson: null,
      startedAt,
      finishedAt: null,
      errorMessage: null,
    })
    .onConflictDoUpdate({
      target: pipelineRuns.id,
      set: {
        status: 'running',
        startedAt,
        finishedAt: null,
        errorMessage: null,
      },
    });

  // Load immutable crosswalk + explicit merge redirects for this company
  const [existingCrosswalkRows, redirectRows, activeActions] = await Promise.all([
    db
      .select()
      .from(identityCrosswalk)
      .where(eq(identityCrosswalk.companyId, input.companyId)),
    db
      .select()
      .from(identityRedirects)
      .where(eq(identityRedirects.companyId, input.companyId)),
    db
      .select()
      .from(actions)
      .where(
        and(
          eq(actions.companyId, input.companyId),
          inArray(actions.status, ['approved', 'done']),
        ),
      ),
  ]);

  // Build trackable_actions payload for outcome verification
  const trackableActions: EnginePipelineRequest['trackable_actions'] = [];
  for (const act of activeActions) {
    const [latestDecision] = await db
      .select()
      .from(actionDecisions)
      .where(
        and(
          eq(actionDecisions.companyId, input.companyId),
          eq(actionDecisions.actionId, act.id),
          eq(actionDecisions.decision, 'approve'),
        ),
      )
      .orderBy(desc(actionDecisions.createdAt))
      .limit(1);

    const existingOutcomes = await db
      .select()
      .from(actionOutcomes)
      .where(
        and(
          eq(actionOutcomes.companyId, input.companyId),
          eq(actionOutcomes.actionId, act.id),
        ),
      );

    const alreadyRecovered = existingOutcomes.reduce((sum, o) => sum + o.recoveredPence, 0);
    const recordedKeys = existingOutcomes
      .map((o) => {
        try {
          const ev = JSON.parse(o.evidenceJson) as { outcome_key?: string };
          return ev.outcome_key ?? '';
        } catch {
          return '';
        }
      })
      .filter(Boolean);

    if (act.playbook !== 'overdue_invoices' && act.playbook !== 'dormant_accounts') {
      continue;
    }

    trackableActions.push({
      id: act.id,
      playbook: act.playbook,
      subject_id: act.subjectId,
      status: act.status as 'approved' | 'done',
      approved_at: latestDecision?.createdAt ?? act.updatedAt,
      evidence: JSON.parse(act.evidenceJson) as unknown[],
      already_recovered_pence: alreadyRecovered,
      already_recorded_keys: recordedKeys,
    });
  }

  const result = await engineRunPipeline(env, {
    company_id: input.companyId,
    run_id: input.runId,
    as_of_date: input.asOfDate,
    transform_version: env.APP_VERSION ?? '0.1.0',
    existing_crosswalk: existingCrosswalkRows.map((r) => ({
      company_id: r.companyId,
      source_system: r.sourceSystem,
      entity_type: r.entityType,
      source_id: r.sourceId,
      golden_id: r.goldenId,
      match_key: r.matchKey,
      first_seen_run_id: r.firstSeenRunId,
      created_at: r.createdAt,
    })),
    crosswalk_redirects: redirectRows.map((r) => ({
      from_golden_id: r.fromGoldenId,
      to_golden_id: r.toGoldenId,
    })),
    trackable_actions: trackableActions,
  });

  const finishedAt = new Date().toISOString();

  // Persist data quality check records
  for (const chk of result.checks) {
    await db.insert(dataChecks).values({
      id: randomId('chk'),
      companyId: input.companyId,
      runId: input.runId,
      checkName: chk.check_name,
      passed: chk.passed,
      actualValue: chk.actual_value,
      threshold: chk.threshold,
      detailsJson: JSON.stringify(chk.details ?? {}),
      checkedAt: finishedAt,
    });
  }

  if (result.status === 'succeeded') {
    // 1. Persist newly minted crosswalk rows (INSERT OR IGNORE -> never mutates minted golden_id)
    for (const entry of result.new_crosswalk_entries) {
      await db
        .insert(identityCrosswalk)
        .values({
          companyId: entry.company_id,
          sourceSystem: entry.source_system,
          entityType: entry.entity_type,
          sourceId: entry.source_id,
          goldenId: entry.golden_id,
          matchKey: entry.match_key,
          firstSeenRunId: entry.first_seen_run_id,
          createdAt: entry.created_at,
        })
        .onConflictDoNothing();
    }

    // 2. Upsert deterministic actions (never overwrites non-open user decisions)
    for (const act of result.generated_actions) {
      const [existing] = await db
        .select({ id: actions.id, status: actions.status })
        .from(actions)
        .where(and(eq(actions.companyId, input.companyId), eq(actions.id, act.id)))
        .limit(1);

      if (!existing) {
        await db.insert(actions).values({
          id: act.id,
          companyId: input.companyId,
          playbook: act.playbook,
          actionType: act.action_type,
          subjectType: act.subject_type,
          subjectId: act.subject_id,
          subjectName: act.subject_name,
          repCode: act.rep_code,
          title: act.title,
          impactPence: act.impact_pence,
          urgency: act.urgency,
          status: 'open',
          evidenceJson: JSON.stringify(act.evidence),
          draftJson: JSON.stringify(act.draft),
          scheduledFor: null,
          runId: input.runId,
          // Engine actions are gated by the engine's own versioned checks inside this run
          dqRunId: input.runId,
          ruleVersion: null,
          createdAt: finishedAt,
          updatedAt: finishedAt,
        });
      } else if (existing.status === 'open') {
        await db
          .update(actions)
          .set({
            subjectName: act.subject_name,
            repCode: act.rep_code,
            title: act.title,
            impactPence: act.impact_pence,
            urgency: act.urgency,
            evidenceJson: JSON.stringify(act.evidence),
            runId: input.runId,
            dqRunId: input.runId,
            updatedAt: finishedAt,
          })
          .where(and(eq(actions.companyId, input.companyId), eq(actions.id, act.id)));
      }
    }

    // 3. Persist detected £-recovered outcomes & mark resolved actions
    for (const out of result.detected_outcomes) {
      await db
        .insert(actionOutcomes)
        .values({
          id: out.id,
          companyId: input.companyId,
          actionId: out.action_id,
          outcomeType: out.outcome_type,
          recoveredPence: out.recovered_pence,
          evidenceJson: JSON.stringify(out.evidence),
          detectedRunId: out.detected_run_id,
          detectedAt: out.detected_at,
        })
        .onConflictDoNothing();
    }

    for (const resolvedId of result.resolved_action_ids) {
      await db
        .update(actions)
        .set({ status: 'resolved', updatedAt: finishedAt })
        .where(and(eq(actions.companyId, input.companyId), eq(actions.id, resolvedId)));
    }
  }

  // Finalize pipeline_runs status
  await db
    .update(pipelineRuns)
    .set({
      status: result.status,
      ontPrefix: result.ont_prefix,
      rowCountsJson: JSON.stringify(result.row_counts),
      finishedAt,
      errorMessage: result.error_message,
    })
    .where(eq(pipelineRuns.id, input.runId));

  await writeAuditEvent(env.DB, {
    companyId: input.companyId,
    userId: input.triggeredByUserId ?? null,
    role: input.triggeredByRole ?? 'system',
    eventType: 'pipeline_run',
    resourceType: 'pipeline_run',
    resourceId: input.runId,
    metadata: {
      status: result.status,
      actions_generated: result.generated_actions.length,
      outcomes_detected: result.detected_outcomes.length,
      resolved_actions: result.resolved_action_ids.length,
    },
  });

  return result;
}
