import { and, desc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { z } from 'zod';
import { canAuthorOntology, formatDerivedValue, PrincipalSchema, type Principal } from '@yastr/ontology';
import {
  companies,
  crmCustomers,
  crmTasks,
  ontologyTriggerRuns,
  ontologyTriggers,
  users,
} from '../db/schema.js';
import type { Env } from '../env.js';
import { randomId } from '../lib/crypto.js';
import { writeAuditEvent } from '../middleware/audit.js';
import { getNativeDqFreezeState } from './dq-gates.js';
import { listDerivedFunctions } from './ontology-functions.js';
import { setEntityCustomProperty, type ExtensibleObjectType } from './ontology-properties.js';
import { QueryFilterSchema, runGovernedOntologyQuery } from './ontology-query.js';

export const TriggerEffectConfigSchema = z.discriminatedUnion('effect_type', [
  z.object({
    effect_type: z.literal('create_task'),
    title_template: z.string().trim().min(3).max(200),
    due_in_days: z.number().int().min(0).max(90).optional().default(3),
  }),
  z.object({
    effect_type: z.literal('set_dispute_pause'),
    dispute_paused: z.boolean(),
    reason_template: z.string().trim().max(240).optional().default('Triggered by declarative ontology rule'),
  }),
  z.object({
    effect_type: z.literal('set_custom_property'),
    property_key: z.string().trim().min(2).max(48),
    value: z.union([z.string(), z.number(), z.boolean(), z.null()]),
  }),
]);

export const CreateOntologyTriggerSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    object_type: z.enum(['customer', 'product', 'supplier']),
    enabled: z.boolean().optional().default(true),
    cooldown_days: z.number().int().min(1).max(365).nullable().optional().default(null),
    conditions: z.array(QueryFilterSchema).min(1).max(8),
    effect: TriggerEffectConfigSchema,
  })
  .refine(
    (d) => d.effect.effect_type !== 'set_dispute_pause' || d.object_type === 'customer',
    { message: 'set_dispute_pause effect can only target customer objects' },
  );

export const UpdateOntologyTriggerSchema = z.object({
  enabled: z.boolean().optional(),
  name: z.string().trim().min(2).max(120).optional(),
  cooldown_days: z.number().int().min(1).max(365).nullable().optional(),
});

export interface OntologyTriggerRecord {
  id: string;
  name: string;
  object_type: ExtensibleObjectType;
  enabled: boolean;
  cooldown_days: number | null;
  conditions: Array<z.infer<typeof QueryFilterSchema>>;
  effect_type: 'create_task' | 'set_dispute_pause' | 'set_custom_property';
  effect_config: Record<string, unknown>;
  last_run_at: string | null;
  last_matched_count: number;
  fired_count: number;
  created_at: string;
  updated_at: string;
}

function renderTriggerTemplate(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_m, key: string) => {
    const val = vars[key];
    return val !== undefined && val !== null ? String(val) : '';
  });
}

function addDaysIso(days: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export async function listOntologyTriggers(
  d1: D1Database,
  companyId: string,
): Promise<OntologyTriggerRecord[]> {
  const db = drizzle(d1);
  const [rows, runs] = await Promise.all([
    db
      .select()
      .from(ontologyTriggers)
      .where(eq(ontologyTriggers.companyId, companyId))
      .orderBy(desc(ontologyTriggers.createdAt)),
    db
      .select({ triggerId: ontologyTriggerRuns.triggerId })
      .from(ontologyTriggerRuns)
      .where(eq(ontologyTriggerRuns.companyId, companyId)),
  ]);

  const firedMap = new Map<string, number>();
  for (const r of runs) {
    firedMap.set(r.triggerId, (firedMap.get(r.triggerId) ?? 0) + 1);
  }

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    object_type: r.objectType,
    enabled: r.enabled,
    cooldown_days: r.cooldownDays ?? null,
    conditions: JSON.parse(r.conditionsJson) as Array<z.infer<typeof QueryFilterSchema>>,
    effect_type: r.effectType,
    effect_config: JSON.parse(r.effectConfigJson) as Record<string, unknown>,
    last_run_at: r.lastRunAt,
    last_matched_count: r.lastMatchedCount,
    fired_count: firedMap.get(r.id) ?? 0,
    created_at: r.createdAt,
    updated_at: r.updatedAt,
  }));
}

export async function createOntologyTrigger(
  d1: D1Database,
  principal: Principal,
  input: z.infer<typeof CreateOntologyTriggerSchema>,
): Promise<OntologyTriggerRecord> {
  const id = randomId('trg');
  const now = new Date().toISOString();
  const cooldownDays = input.cooldown_days ?? null;

  await d1
    .prepare(
      `INSERT INTO ontology_triggers
       (id, company_id, name, object_type, enabled, conditions_json, effect_type, effect_config_json, cooldown_days, last_run_at, last_matched_count, created_by, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, NULL, 0, ?10, ?11, ?11)`,
    )
    .bind(
      id,
      principal.company_id,
      input.name,
      input.object_type,
      input.enabled ? 1 : 0,
      JSON.stringify(input.conditions),
      input.effect.effect_type,
      JSON.stringify(input.effect),
      cooldownDays,
      principal.user_id,
      now,
    )
    .run();

  await writeAuditEvent(d1, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'ontology_trigger_created',
    resourceType: 'ontology_trigger',
    resourceId: id,
    metadata: {
      name: input.name,
      object_type: input.object_type,
      effect_type: input.effect.effect_type,
      cooldown_days: cooldownDays,
      conditions_count: input.conditions.length,
    },
  });

  return {
    id,
    name: input.name,
    object_type: input.object_type,
    enabled: input.enabled,
    cooldown_days: cooldownDays,
    conditions: input.conditions,
    effect_type: input.effect.effect_type,
    effect_config: input.effect,
    last_run_at: null,
    last_matched_count: 0,
    fired_count: 0,
    created_at: now,
    updated_at: now,
  };
}

export async function updateOntologyTrigger(
  d1: D1Database,
  principal: Principal,
  triggerId: string,
  patch: z.infer<typeof UpdateOntologyTriggerSchema>,
): Promise<OntologyTriggerRecord | null> {
  const db = drizzle(d1);
  const [existing] = await db
    .select()
    .from(ontologyTriggers)
    .where(and(eq(ontologyTriggers.companyId, principal.company_id), eq(ontologyTriggers.id, triggerId)))
    .limit(1);
  if (!existing) return null;

  const now = new Date().toISOString();
  const nextName = patch.name ?? existing.name;
  const nextEnabled = patch.enabled !== undefined ? patch.enabled : existing.enabled;
  const nextCooldown = patch.cooldown_days !== undefined ? patch.cooldown_days : existing.cooldownDays;

  await db
    .update(ontologyTriggers)
    .set({ name: nextName, enabled: nextEnabled, cooldownDays: nextCooldown, updatedAt: now })
    .where(and(eq(ontologyTriggers.companyId, principal.company_id), eq(ontologyTriggers.id, triggerId)));

  const list = await listOntologyTriggers(d1, principal.company_id);
  return list.find((t) => t.id === triggerId) ?? null;
}

export async function resetOntologyTriggerHistory(
  d1: D1Database,
  principal: Principal,
  triggerId: string,
): Promise<{ cleared: number } | null> {
  const db = drizzle(d1);
  const [existing] = await db
    .select({ id: ontologyTriggers.id, name: ontologyTriggers.name })
    .from(ontologyTriggers)
    .where(and(eq(ontologyTriggers.companyId, principal.company_id), eq(ontologyTriggers.id, triggerId)))
    .limit(1);
  if (!existing) return null;

  const res = await d1
    .prepare(`DELETE FROM ontology_trigger_runs WHERE company_id = ?1 AND trigger_id = ?2`)
    .bind(principal.company_id, triggerId)
    .run();
  const cleared = Number(res.meta?.changes ?? 0);

  await writeAuditEvent(d1, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'ontology_trigger_history_reset',
    resourceType: 'ontology_trigger',
    resourceId: triggerId,
    metadata: { name: existing.name, cleared },
  });

  return { cleared };
}

export async function deleteOntologyTrigger(
  d1: D1Database,
  principal: Principal,
  triggerId: string,
): Promise<boolean> {
  const db = drizzle(d1);
  const [existing] = await db
    .select()
    .from(ontologyTriggers)
    .where(and(eq(ontologyTriggers.companyId, principal.company_id), eq(ontologyTriggers.id, triggerId)))
    .limit(1);
  if (!existing) return false;

  await d1
    .prepare(`DELETE FROM ontology_trigger_runs WHERE company_id = ?1 AND trigger_id = ?2`)
    .bind(principal.company_id, triggerId)
    .run();
  await d1
    .prepare(`DELETE FROM ontology_triggers WHERE company_id = ?1 AND id = ?2`)
    .bind(principal.company_id, triggerId)
    .run();

  await writeAuditEvent(d1, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'ontology_trigger_deleted',
    resourceType: 'ontology_trigger',
    resourceId: triggerId,
    metadata: { name: existing.name },
  });
  return true;
}

export async function runOntologyTrigger(
  env: Env,
  principal: Principal,
  triggerId: string,
  options?: { dry_run?: boolean; apiKeyId?: string; apiKeyName?: string; nowIso?: string },
): Promise<
  | {
      ok: true;
      data: {
        trigger_id: string;
        trigger_name: string;
        object_type: ExtensibleObjectType;
        effect_type: string;
        dry_run: boolean;
        matched_count: number;
        fired_count: number;
        skipped_already_fired: number;
        results: Array<{
          object_id: string;
          object_label: string;
          status: 'would_fire' | 'fired' | 'skipped_already_fired' | 'error';
          detail: string;
        }>;
      };
    }
  | { ok: false; status: 400 | 403 | 404 | 409; error: string }
> {
  const dryRun = options?.dry_run === true;
  const db = drizzle(env.DB);
  const [trg] = await db
    .select()
    .from(ontologyTriggers)
    .where(and(eq(ontologyTriggers.companyId, principal.company_id), eq(ontologyTriggers.id, triggerId)))
    .limit(1);

  if (!trg) {
    return { ok: false, status: 404, error: 'Declarative trigger not found' };
  }
  if (!dryRun && !trg.enabled) {
    return { ok: false, status: 409, error: 'Trigger is paused; enable it or use dry_run: true' };
  }
  if (!dryRun) {
    const freeze = await getNativeDqFreezeState(env.DB, principal.company_id);
    if (freeze.frozen) {
      return {
        ok: false,
        status: 409,
        error: 'Declarative trigger execution blocked: DQ circuit breaker is frozen',
      };
    }
  }

  const conditions = JSON.parse(trg.conditionsJson) as Array<z.infer<typeof QueryFilterSchema>>;
  const effectConfig = TriggerEffectConfigSchema.parse(JSON.parse(trg.effectConfigJson));

  // Reuse our governed Ontology Query engine (evaluates built-in, custom.<key>, AND derived.<key>)
  const queryRes = await runGovernedOntologyQuery(
    env.DB,
    principal,
    {
      object_type: trg.objectType,
      filters: conditions,
      include_links: false,
      include_custom_properties: true,
      limit: 100,
    },
    options?.apiKeyId ? { apiKeyId: options.apiKeyId, apiKeyName: options.apiKeyName } : undefined,
  );
  if (!queryRes.ok) {
    return queryRes;
  }

  const [priorRuns, derivedDefsRes] = await Promise.all([
    db
      .select({ objectId: ontologyTriggerRuns.objectId, executedAt: ontologyTriggerRuns.executedAt })
      .from(ontologyTriggerRuns)
      .where(
        and(
          eq(ontologyTriggerRuns.companyId, principal.company_id),
          eq(ontologyTriggerRuns.triggerId, trg.id),
        ),
      ),
    listDerivedFunctions(env.DB, principal.company_id, principal.role, trg.objectType),
  ]);
  const priorRunByObject = new Map(priorRuns.map((r) => [r.objectId, r.executedAt]));
  const derivedUnitByKey = new Map(derivedDefsRes.visible.map((d) => [d.key, d.output_unit]));

  const results: Array<{
    object_id: string;
    object_label: string;
    status: 'would_fire' | 'fired' | 'skipped_already_fired' | 'error';
    detail: string;
  }> = [];
  let firedCount = 0;
  let skippedCount = 0;
  const now = options?.nowIso ?? new Date().toISOString();
  const nowMs = Date.parse(now) || Date.now();
  const cooldownMs =
    trg.cooldownDays && trg.cooldownDays > 0 ? trg.cooldownDays * 86_400_000 : null;

  const recordRunUpsert = (
    itemId: string,
    label: string,
    effectType: string,
    resultObj: Record<string, unknown>,
  ) =>
    env.DB.prepare(
      `INSERT INTO ontology_trigger_runs
       (id, company_id, trigger_id, object_type, object_id, object_label, effect_type, effect_result_json, executed_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
       ON CONFLICT(company_id, trigger_id, object_id) DO UPDATE SET
         object_label = excluded.object_label,
         effect_result_json = excluded.effect_result_json,
         executed_at = excluded.executed_at`,
    )
      .bind(
        randomId('trun'),
        principal.company_id,
        trg.id,
        trg.objectType,
        itemId,
        label,
        effectType,
        JSON.stringify(resultObj),
        now,
      )
      .run();

  for (const item of queryRes.data.items) {
    const label = String(item.properties.name ?? item.properties.sku ?? item.id);

    const lastExecutedAt = priorRunByObject.get(item.id);
    if (lastExecutedAt) {
      if (cooldownMs === null) {
        skippedCount += 1;
        results.push({
          object_id: item.id,
          object_label: label,
          status: 'skipped_already_fired',
          detail: 'Already executed for this entity (once-only rule)',
        });
        continue;
      }
      const elapsedMs = nowMs - (Date.parse(lastExecutedAt) || 0);
      if (elapsedMs < cooldownMs) {
        skippedCount += 1;
        results.push({
          object_id: item.id,
          object_label: label,
          status: 'skipped_already_fired',
          detail: `Within ${trg.cooldownDays}d cooldown window`,
        });
        continue;
      }
    }

    // Build deterministic template variables for {{name}}, {{custom_<key>}}, {{derived_<key>}}
    const vars: Record<string, string | number> = { id: item.id, name: label };
    for (const [k, v] of Object.entries(item.properties)) {
      if (typeof v === 'string' || typeof v === 'number') vars[k] = v;
    }
    for (const [ck, cv] of Object.entries(item.custom_properties ?? {})) {
      if (cv !== null && cv !== undefined) {
        vars[`custom_${ck}`] = typeof cv === 'boolean' ? (cv ? 'Yes' : 'No') : cv;
      }
    }
    for (const [dk, dv] of Object.entries(item.derived_values ?? {})) {
      if (dv !== null && dv !== undefined) {
        const unit = derivedUnitByKey.get(dk) ?? 'number';
        vars[`derived_${dk}`] = formatDerivedValue(dv, unit);
      }
    }

    if (effectConfig.effect_type === 'create_task') {
      const renderedTitle = renderTriggerTemplate(effectConfig.title_template, vars).trim() || `${trg.name}: ${label}`;
      const dueDate = addDaysIso(effectConfig.due_in_days);
      if (dryRun) {
        results.push({
          object_id: item.id,
          object_label: label,
          status: 'would_fire',
          detail: `Create task "${renderedTitle}" (due ${dueDate})`,
        });
        continue;
      }

      const taskId = randomId('tsk');
      const repCode = typeof item.properties.rep_code === 'string' ? item.properties.rep_code : 'HOUSE';
      await db.insert(crmTasks).values({
        id: taskId,
        companyId: principal.company_id,
        customerId: trg.objectType === 'customer' ? item.id : null,
        customerName: trg.objectType === 'customer' ? label : null,
        assignedRepCode: repCode,
        title: renderedTitle,
        dueDate,
        status: 'open',
        createdBy: principal.user_id,
        createdAt: now,
        completedAt: null,
      });

      await recordRunUpsert(item.id, label, effectConfig.effect_type, {
        task_id: taskId,
        title: renderedTitle,
        due_date: dueDate,
      });

      firedCount += 1;
      results.push({
        object_id: item.id,
        object_label: label,
        status: 'fired',
        detail: `Created task ${taskId}: "${renderedTitle}"`,
      });
    } else if (effectConfig.effect_type === 'set_dispute_pause') {
      const reason = renderTriggerTemplate(effectConfig.reason_template, vars).trim();
      if (dryRun) {
        results.push({
          object_id: item.id,
          object_label: label,
          status: 'would_fire',
          detail: `Set dispute_paused=${String(effectConfig.dispute_paused)} (${reason})`,
        });
        continue;
      }

      await db
        .update(crmCustomers)
        .set({
          disputePaused: effectConfig.dispute_paused,
          disputeReason: effectConfig.dispute_paused ? reason : null,
          updatedAt: now,
        })
        .where(and(eq(crmCustomers.companyId, principal.company_id), eq(crmCustomers.id, item.id)));

      await recordRunUpsert(item.id, label, effectConfig.effect_type, {
        dispute_paused: effectConfig.dispute_paused,
        reason,
      });

      firedCount += 1;
      results.push({
        object_id: item.id,
        object_label: label,
        status: 'fired',
        detail: `Set dispute_paused=${String(effectConfig.dispute_paused)}`,
      });
    } else {
      // set_custom_property
      if (dryRun) {
        results.push({
          object_id: item.id,
          object_label: label,
          status: 'would_fire',
          detail: `Set custom.${effectConfig.property_key} = ${String(effectConfig.value)}`,
        });
        continue;
      }

      const setRes = await setEntityCustomProperty(
        env.DB,
        principal,
        trg.objectType,
        item.id,
        effectConfig.property_key,
        effectConfig.value,
      );
      if (!setRes.ok) {
        results.push({
          object_id: item.id,
          object_label: label,
          status: 'error',
          detail: setRes.error,
        });
        continue;
      }

      await recordRunUpsert(item.id, label, effectConfig.effect_type, {
        key: setRes.key,
        value: setRes.value,
      });

      firedCount += 1;
      results.push({
        object_id: item.id,
        object_label: label,
        status: 'fired',
        detail: `Set custom.${setRes.key} = ${String(setRes.value)}`,
      });
    }
  }

  if (!dryRun) {
    await db
      .update(ontologyTriggers)
      .set({ lastRunAt: now, lastMatchedCount: queryRes.data.total_matched, updatedAt: now })
      .where(and(eq(ontologyTriggers.companyId, principal.company_id), eq(ontologyTriggers.id, trg.id)));

    await writeAuditEvent(env.DB, {
      companyId: principal.company_id,
      userId: principal.user_id,
      role: principal.role,
      eventType: 'ontology_trigger_executed',
      resourceType: 'ontology_trigger',
      resourceId: trg.id,
      metadata: {
        name: trg.name,
        matched_count: queryRes.data.total_matched,
        fired_count: firedCount,
        skipped_already_fired: skippedCount,
        ...(options?.apiKeyId ? { via_api_key_id: options.apiKeyId, via_api_key_name: options.apiKeyName } : {}),
      },
    });
  }

  return {
    ok: true,
    data: {
      trigger_id: trg.id,
      trigger_name: trg.name,
      object_type: trg.objectType,
      effect_type: trg.effectType,
      dry_run: dryRun,
      matched_count: queryRes.data.total_matched,
      fired_count: firedCount,
      skipped_already_fired: skippedCount,
      results,
    },
  };
}

export interface ScheduledTriggersAllSummary {
  companies_checked: number;
  companies_frozen: string[];
  triggers_checked: number;
  total_fired: number;
  total_skipped: number;
}

/**
 * Cron helper: runs all enabled declarative ontology triggers for every company whose
 * global kill-switch is armed (`companies.autopilot_paused === false`) and whose DQ
 * circuit breaker is not frozen. Each trigger fires strictly once per (trigger_id, object_id).
 */
export async function runDeclarativeTriggersAllCompanies(
  env: Env,
): Promise<ScheduledTriggersAllSummary> {
  const db = drizzle(env.DB);
  const armedCompanies = await db
    .select({ id: companies.id })
    .from(companies)
    .where(eq(companies.autopilotPaused, false));

  const summary: ScheduledTriggersAllSummary = {
    companies_checked: armedCompanies.length,
    companies_frozen: [],
    triggers_checked: 0,
    total_fired: 0,
    total_skipped: 0,
  };

  for (const comp of armedCompanies) {
    const freeze = await getNativeDqFreezeState(env.DB, comp.id);
    if (freeze.frozen) {
      summary.companies_frozen.push(comp.id);
      continue;
    }

    const enabledTriggers = await db
      .select()
      .from(ontologyTriggers)
      .where(and(eq(ontologyTriggers.companyId, comp.id), eq(ontologyTriggers.enabled, true)));

    if (enabledTriggers.length === 0) continue;

    // Resolve active ontology-authoring users (owner) for this company so cron never runs as a role without object read rights
    const activeUsers = await db
      .select()
      .from(users)
      .where(and(eq(users.companyId, comp.id), eq(users.active, true)));
    const userById = new Map(activeUsers.map((u) => [u.id, u]));
    const fallbackOwner = activeUsers.find((u) => canAuthorOntology(u.role)) ?? null;

    for (const trg of enabledTriggers) {
      const creator = trg.createdBy ? userById.get(trg.createdBy) : null;
      const actor = creator && canAuthorOntology(creator.role) ? creator : fallbackOwner;
      if (!actor) {
        continue;
      }

      const principal = PrincipalSchema.parse({
        user_id: actor.id,
        company_id: actor.companyId,
        email: actor.email,
        name: actor.name,
        role: actor.role,
        rep_code: actor.repCode,
      });

      summary.triggers_checked += 1;
      const res = await runOntologyTrigger(env, principal, trg.id, { dry_run: false });
      if (res.ok) {
        summary.total_fired += res.data.fired_count;
        summary.total_skipped += res.data.skipped_already_fired;
      }
    }
  }

  return summary;
}
