import { and, desc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { Hono } from 'hono';
import { z } from 'zod';
import {
  canAccessOps,
  canAuthorOntology,
  findDuplicateCandidates,
  getOntologyMetadataForRole,
} from '@yastr/ontology';
import {
  actions,
  crmContacts,
  crmCustomers,
  dataChecks,
  identityCrosswalk,
  identityRedirects,
  pipelineRuns,
} from '../db/schema.js';
import type { AppContextEnv } from '../env.js';
import { randomId } from '../lib/crypto.js';
import { writeAuditEvent } from '../middleware/audit.js';
import { requireAuth, requireSessionOrApiKey } from '../middleware/auth.js';
import { getPrincipal, sendGovernedJson } from '../middleware/policy.js';
import {
  applyDqOverride,
  DqOverrideError,
  followIdentityRedirects,
  getDqThresholds,
  getNativeDqFreezeState,
  revokeDqOverride,
  runNativeDqGates,
} from '../services/dq-gates.js';
import { rekeyLegacyCrosswalk } from '../services/identity-maintenance.js';
import {
  createOntologyGraphStore,
  GraphStoreError,
  type TraversableEntityType,
} from '../services/ontology-graph.js';
import {
  createPropertyDef,
  CreatePropertyDefInputSchema,
  deletePropertyDef,
  getEntityCustomProperties,
  listPropertyDefs,
  setEntityCustomProperty,
  type ExtensibleObjectType,
} from '../services/ontology-properties.js';
import {
  ALLOWED_FORMULA_FIELDS,
  createDerivedFunction,
  CreateDerivedFunctionInputSchema,
  deleteDerivedFunction,
  listDerivedFunctions,
} from '../services/ontology-functions.js';
import {
  buildOntologyManifest,
  executeGovernedOntologyAction,
  ExecuteOntologyActionSchema,
  OntologyQueryInputSchema,
  runGovernedOntologyQuery,
} from '../services/ontology-query.js';
import {
  createOntologyTrigger,
  CreateOntologyTriggerSchema,
  deleteOntologyTrigger,
  listOntologyTriggers,
  resetOntologyTriggerHistory,
  runOntologyTrigger,
  updateOntologyTrigger,
  UpdateOntologyTriggerSchema,
} from '../services/ontology-triggers.js';

const TraversableTypeSchema = z.enum(['customer', 'product', 'supplier']);

const CreateCustomLinkSchema = z
  .object({
    from_type: TraversableTypeSchema,
    from_id: z.string().trim().min(1).max(80),
    link_type: z
      .string()
      .trim()
      .min(2)
      .max(48)
      .regex(/^[a-zA-Z0-9_\s-]+$/),
    to_type: TraversableTypeSchema,
    to_id: z.string().trim().min(1).max(80),
    metadata: z.record(z.unknown()).optional(),
  })
  .refine((d) => !(d.from_type === d.to_type && d.from_id === d.to_id), {
    message: 'Self-referential links are not allowed',
  });

const DqOverrideSchema = z.object({
  reason: z.string().trim().min(10).max(500),
});

const RekeySchema = z.object({
  dry_run: z.boolean().optional().default(true),
});

const MergeEntitiesSchema = z
  .object({
    from_golden_id: z.string().trim().min(1).max(80),
    to_golden_id: z.string().trim().min(1).max(80),
    reason: z.string().trim().min(3).max(300),
  })
  .refine((d) => d.from_golden_id !== d.to_golden_id, {
    message: 'from_golden_id and to_golden_id must be different',
  });

const ShortestPathSchema = z.object({
  from_id: z.string().trim().min(1).max(120),
  to_id: z.string().trim().min(1).max(120),
  max_hops: z.number().int().min(1).max(6).optional().default(4),
});

const CypherQuerySchema = z.object({
  cypher: z.string().trim().min(1).max(4000),
  limit: z.number().int().min(1).max(200).optional().default(50),
});

export const ontologyRoutes = new Hono<AppContextEnv>();

ontologyRoutes.get('/ontology', requireAuth, (c) => {
  const principal = getPrincipal(c);
  return sendGovernedJson(c, getOntologyMetadataForRole(principal.role));
});

/**
 * GET /api/v1/ontology/crosswalk
 * Returns minted golden_id mappings, explicit identity_redirects, potential duplicate
 * customers, and the latest DQ circuit-breaker run status (SPEC 03).
 */
ontologyRoutes.get('/ontology/crosswalk', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAccessOps(principal.role)) {
    return c.json({ error: 'Forbidden: crosswalk inspection requires owner or admin role' }, 403);
  }

  const db = drizzle(c.env.DB);
  const [mappings, redirects, customers, latestRuns] = await Promise.all([
    db
      .select()
      .from(identityCrosswalk)
      .where(eq(identityCrosswalk.companyId, principal.company_id))
      .orderBy(desc(identityCrosswalk.createdAt))
      .limit(100),
    db
      .select()
      .from(identityRedirects)
      .where(eq(identityRedirects.companyId, principal.company_id))
      .orderBy(desc(identityRedirects.createdAt))
      .limit(50),
    db
      .select({
        id: crmCustomers.id,
        name: crmCustomers.name,
        postcode: crmCustomers.postcode,
        sourceSystem: crmCustomers.sourceSystem,
        repCode: crmCustomers.repCode,
        createdAt: crmCustomers.createdAt,
      })
      .from(crmCustomers)
      .where(eq(crmCustomers.companyId, principal.company_id)),
    db
      .select()
      .from(pipelineRuns)
      .where(eq(pipelineRuns.companyId, principal.company_id))
      .orderBy(desc(pipelineRuns.startedAt))
      .limit(1),
  ]);

  const latestRun = latestRuns[0] ?? null;
  const [freeze, thresholds] = await Promise.all([
    getNativeDqFreezeState(c.env.DB, principal.company_id),
    getDqThresholds(c.env.DB, principal.company_id),
  ]);
  let latestChecks: Array<{
    check_name: string;
    passed: boolean;
    waived: boolean;
    actual_value: string;
    threshold: string;
    checked_at: string;
  }> = [];

  if (latestRun) {
    const checkRows = await db
      .select()
      .from(dataChecks)
      .where(and(eq(dataChecks.companyId, principal.company_id), eq(dataChecks.runId, latestRun.id)));
    latestChecks = checkRows.map((ch) => ({
      check_name: ch.checkName,
      passed: ch.passed,
      waived: (() => {
        try {
          return (JSON.parse(ch.detailsJson ?? '{}') as { waived?: boolean }).waived === true;
        } catch {
          return false;
        }
      })(),
      actual_value: ch.actualValue,
      threshold: ch.threshold,
      checked_at: ch.checkedAt,
    }));
  }

  // Fuzzy duplicate detection (abbreviations, typos, spacing, postcode agreement). Advisory only:
  // an owner/admin confirms every merge.
  const duplicateCandidates = findDuplicateCandidates(
    customers.map((cust) => ({
      id: cust.id,
      name: cust.name,
      postcode: cust.postcode,
      source_system: cust.sourceSystem,
      created_at: cust.createdAt,
    })),
  );

  return sendGovernedJson(c, {
    mappings: mappings.map((m) => ({
      source_system: m.sourceSystem,
      entity_type: m.entityType,
      source_id: m.sourceId,
      golden_id: m.goldenId,
      match_key: m.matchKey,
      first_seen_run_id: m.firstSeenRunId,
      created_at: m.createdAt,
    })),
    redirects: redirects.map((r) => ({
      id: r.id,
      from_golden_id: r.fromGoldenId,
      to_golden_id: r.toGoldenId,
      reason: r.reason,
      merged_by: r.mergedBy,
      created_at: r.createdAt,
    })),
    duplicate_candidates: duplicateCandidates,
    dq_status: {
      latest_run_id: latestRun?.id ?? null,
      status: latestRun?.status ?? 'idle',
      error_message: latestRun?.errorMessage ?? null,
      checked_at: latestRun?.finishedAt ?? latestRun?.startedAt ?? null,
      checks: latestChecks,
      frozen: freeze.frozen,
      override: freeze.override,
      thresholds,
    },
  });
});

/**
 * POST /api/v1/ontology/dq-check
 * Runs native D1 Data-Quality Circuit Breakers on demand and records pipeline_runs + data_checks.
 */
ontologyRoutes.post('/ontology/dq-check', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAccessOps(principal.role)) {
    return c.json({ error: 'Forbidden: running DQ checks requires owner or admin role' }, 403);
  }

  const result = await runNativeDqGates(c.env.DB, {
    companyId: principal.company_id,
    sourceLabel: 'manual_dq_check',
  });

  await writeAuditEvent(c.env.DB, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: result.passed ? 'dq_gates_passed' : 'dq_gates_tripped',
    resourceType: 'pipeline_run',
    resourceId: result.run_id,
    metadata: { failed_gates: result.failed_gates, waived_gates: result.waived_gates },
  });

  return sendGovernedJson(c, result);
});

/**
 * POST /api/v1/ontology/dq-override
 * Owner-only: accepts the latest tripped DQ run's failing values and unfreezes action generation.
 * Expires per the company's override_ttl_days, is cleared by the first fully clean run, and is
 * fully audited.
 */
ontologyRoutes.post('/ontology/dq-override', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (principal.role !== 'owner') {
    return c.json({ error: 'Forbidden: only an owner can override data-quality gates' }, 403);
  }
  const parsed = DqOverrideSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: 'A reason of at least 10 characters is required', details: parsed.error.flatten() }, 400);
  }

  try {
    const override = await applyDqOverride(c.env.DB, {
      companyId: principal.company_id,
      userId: principal.user_id,
      reason: parsed.data.reason,
    });
    await writeAuditEvent(c.env.DB, {
      companyId: principal.company_id,
      userId: principal.user_id,
      role: principal.role,
      eventType: 'dq_override_applied',
      resourceType: 'dq_override',
      resourceId: override.id,
      metadata: {
        run_id: override.run_id,
        accepted: override.accepted,
        reason: override.reason,
        expires_at: override.expires_at,
      },
    });
    return sendGovernedJson(c, override, 201);
  } catch (err) {
    if (err instanceof DqOverrideError) {
      return c.json({ error: err.message, code: err.code }, 409);
    }
    throw err;
  }
});

/**
 * POST /api/v1/ontology/dq-override/:id/revoke
 * Owner-only: withdraws an override; if the latest run had tripped, generation freezes again.
 */
ontologyRoutes.post('/ontology/dq-override/:id/revoke', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (principal.role !== 'owner') {
    return c.json({ error: 'Forbidden: only an owner can revoke data-quality overrides' }, 403);
  }
  const overrideId = c.req.param('id');
  const revoked = await revokeDqOverride(c.env.DB, principal.company_id, overrideId);
  if (!revoked) {
    return c.json({ error: 'Override not found or already cleared' }, 404);
  }
  await writeAuditEvent(c.env.DB, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'dq_override_revoked',
    resourceType: 'dq_override',
    resourceId: overrideId,
  });
  const freeze = await getNativeDqFreezeState(c.env.DB, principal.company_id);
  return sendGovernedJson(c, { override_id: overrideId, revoked: true, frozen: freeze.frozen });
});

/**
 * POST /api/v1/ontology/crosswalk/rekey
 * Owner/admin: recomputes legacy (pre-B2.1) engine match keys with the shared identity rule.
 * Defaults to a dry run; pass { "dry_run": false } to apply. golden_ids are never changed.
 */
ontologyRoutes.post('/ontology/crosswalk/rekey', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAccessOps(principal.role)) {
    return c.json({ error: 'Forbidden: crosswalk maintenance requires owner or admin role' }, 403);
  }
  const parsed = RekeySchema.safeParse((await c.req.json().catch(() => ({}))) ?? {});
  if (!parsed.success) {
    return c.json({ error: 'Invalid rekey payload', details: parsed.error.flatten() }, 400);
  }

  const summary = await rekeyLegacyCrosswalk(c.env.DB, principal.company_id, { dryRun: parsed.data.dry_run });
  if (!summary.dry_run && summary.rekeyed > 0) {
    await writeAuditEvent(c.env.DB, {
      companyId: principal.company_id,
      userId: principal.user_id,
      role: principal.role,
      eventType: 'crosswalk_rekeyed',
      resourceType: 'identity_crosswalk',
      metadata: { rekeyed: summary.rekeyed, legacy_rows: summary.legacy_rows, unresolved: summary.unresolved.length },
    });
  }
  return sendGovernedJson(c, summary);
});

/**
 * POST /api/v1/ontology/merge
 * Explicitly merges a duplicate customer golden_id into a canonical target golden_id.
 *
 * Runs as ONE atomic D1 batch (all-or-nothing):
 * - Writes an immutable identity_redirects row
 * - Repoints identity_crosswalk, crm_contacts/orders/invoices/payments/tasks, notes and actions
 * - Survivorship: the target keeps its values; empty fields are filled from the duplicate and a
 *   dispute pause on either record is preserved
 * - Supersedes the duplicate's open dormant actions (the compiler re-derives them from the merged
 *   order history) so a customer never carries two live dormant actions
 * - Never touches action_outcomes, so verified £ history is preserved
 */
ontologyRoutes.post('/ontology/merge', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAccessOps(principal.role)) {
    return c.json({ error: 'Forbidden: merging entities requires owner or admin role' }, 403);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = MergeEntitiesSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid merge payload', details: parsed.error.flatten() }, 400);
  }

  const { from_golden_id: fromId, to_golden_id: toId, reason } = parsed.data;
  const companyId = principal.company_id;
  const db = drizzle(c.env.DB);
  const nowIso = new Date().toISOString();

  // Redirect graph must stay a forest: only canonical (un-redirected) IDs can take part.
  const [fromCanonical, toCanonical] = await Promise.all([
    followIdentityRedirects(c.env.DB, companyId, fromId),
    followIdentityRedirects(c.env.DB, companyId, toId),
  ]);
  if (fromCanonical !== fromId) {
    return c.json(
      { error: `"${fromId}" was already merged into "${fromCanonical}"`, canonical_id: fromCanonical },
      409,
    );
  }
  if (toCanonical !== toId) {
    return c.json(
      {
        error: `Target "${toId}" was merged into "${toCanonical}"; merge into that record instead`,
        canonical_id: toCanonical,
      },
      409,
    );
  }

  const [[targetCustomer], [fromCustomer], [fromMapping], [targetPrimaryContact], liveFromDormant] =
    await Promise.all([
      db
        .select()
        .from(crmCustomers)
        .where(and(eq(crmCustomers.companyId, companyId), eq(crmCustomers.id, toId)))
        .limit(1),
      db
        .select()
        .from(crmCustomers)
        .where(and(eq(crmCustomers.companyId, companyId), eq(crmCustomers.id, fromId)))
        .limit(1),
      db
        .select({ goldenId: identityCrosswalk.goldenId })
        .from(identityCrosswalk)
        .where(and(eq(identityCrosswalk.companyId, companyId), eq(identityCrosswalk.goldenId, fromId)))
        .limit(1),
      db
        .select({ id: crmContacts.id })
        .from(crmContacts)
        .where(
          and(
            eq(crmContacts.companyId, companyId),
            eq(crmContacts.customerId, toId),
            eq(crmContacts.isPrimary, true),
          ),
        )
        .limit(1),
      db
        .select({ id: actions.id })
        .from(actions)
        .where(
          and(
            eq(actions.companyId, companyId),
            eq(actions.subjectId, fromId),
            eq(actions.playbook, 'dormant_accounts'),
            eq(actions.status, 'open'),
          ),
        ),
    ]);

  if (!targetCustomer) {
    return c.json({ error: `Target golden_id "${toId}" not found in this company` }, 404);
  }
  if (!fromCustomer && !fromMapping) {
    return c.json({ error: `Duplicate golden_id "${fromId}" not found in this company` }, 404);
  }

  // Survivorship: target wins, gaps are filled from the duplicate, dispute pauses are sticky.
  const survivor = {
    postcode: targetCustomer.postcode || fromCustomer?.postcode || '',
    creditLimitPence: targetCustomer.creditLimitPence || fromCustomer?.creditLimitPence || 0,
    repCode:
      targetCustomer.repCode === 'HOUSE' && fromCustomer && fromCustomer.repCode !== 'HOUSE'
        ? fromCustomer.repCode
        : targetCustomer.repCode,
    disputePaused: targetCustomer.disputePaused || Boolean(fromCustomer?.disputePaused),
    disputeReason: targetCustomer.disputePaused
      ? targetCustomer.disputeReason
      : fromCustomer?.disputePaused
        ? fromCustomer.disputeReason
        : targetCustomer.disputeReason,
  };

  const redirectId = randomId('red');
  const DB = c.env.DB;
  const statements: Record<string, D1PreparedStatement> = {
    redirect: DB.prepare(
      `INSERT INTO identity_redirects (id, company_id, from_golden_id, to_golden_id, reason, merged_by, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
    ).bind(redirectId, companyId, fromId, toId, reason, principal.user_id, nowIso),
    crosswalk_rows: DB.prepare(
      `UPDATE identity_crosswalk SET golden_id = ?1 WHERE company_id = ?2 AND golden_id = ?3`,
    ).bind(toId, companyId, fromId),
    invoices: DB.prepare(
      `UPDATE crm_invoices SET customer_id = ?1, updated_at = ?2 WHERE company_id = ?3 AND customer_id = ?4`,
    ).bind(toId, nowIso, companyId, fromId),
    orders: DB.prepare(
      `UPDATE crm_orders SET customer_id = ?1 WHERE company_id = ?2 AND customer_id = ?3`,
    ).bind(toId, companyId, fromId),
    // Keep exactly one primary contact: the target's wins if it has one
    contacts_demoted: DB.prepare(
      `UPDATE crm_contacts SET is_primary = 0 WHERE company_id = ?1 AND customer_id = ?2 AND ?3 = 1`,
    ).bind(companyId, fromId, targetPrimaryContact ? 1 : 0),
    contacts: DB.prepare(
      `UPDATE crm_contacts SET customer_id = ?1 WHERE company_id = ?2 AND customer_id = ?3`,
    ).bind(toId, companyId, fromId),
    payments: DB.prepare(
      `UPDATE crm_payments SET customer_id = ?1 WHERE company_id = ?2 AND customer_id = ?3`,
    ).bind(toId, companyId, fromId),
    tasks: DB.prepare(
      `UPDATE crm_tasks SET customer_id = ?1, customer_name = ?2 WHERE company_id = ?3 AND customer_id = ?4`,
    ).bind(toId, targetCustomer.name, companyId, fromId),
    notes: DB.prepare(
      `UPDATE notes SET object_id = ?1 WHERE company_id = ?2 AND object_type = 'customer' AND object_id = ?3`,
    ).bind(toId, companyId, fromId),
    superseded_dormant_actions: DB.prepare(
      `UPDATE actions SET status = 'dismissed', updated_at = ?1
       WHERE company_id = ?2 AND subject_id = ?3 AND playbook = 'dormant_accounts' AND status = 'open'`,
    ).bind(nowIso, companyId, fromId),
    actions: DB.prepare(
      `UPDATE actions SET subject_id = ?1, subject_name = ?2, rep_code = ?3, updated_at = ?4
       WHERE company_id = ?5 AND subject_id = ?6`,
    ).bind(toId, targetCustomer.name, survivor.repCode, nowIso, companyId, fromId),
    survivor: DB.prepare(
      `UPDATE crm_customers
       SET postcode = ?1, credit_limit_pence = ?2, rep_code = ?3, dispute_paused = ?4, dispute_reason = ?5, updated_at = ?6
       WHERE company_id = ?7 AND id = ?8`,
    ).bind(
      survivor.postcode,
      survivor.creditLimitPence,
      survivor.repCode,
      survivor.disputePaused ? 1 : 0,
      survivor.disputeReason ?? null,
      nowIso,
      companyId,
      toId,
    ),
    // Pillar 1, 2, 6 ontology-layer survivorship & relinking (atomic inside the same merge batch)
    ontology_property_values_merged: DB.prepare(
      `INSERT OR IGNORE INTO ontology_property_values
       (company_id, object_type, object_id, property_key, value_json, updated_by, updated_at)
       SELECT company_id, object_type, ?1, property_key, value_json, updated_by, ?2
       FROM ontology_property_values
       WHERE company_id = ?3 AND object_type = 'customer' AND object_id = ?4`,
    ).bind(toId, nowIso, companyId, fromId),
    ontology_property_values_cleanup: DB.prepare(
      `DELETE FROM ontology_property_values
       WHERE company_id = ?1 AND object_type = 'customer' AND object_id = ?2`,
    ).bind(companyId, fromId),
    ontology_links_self_drop: DB.prepare(
      `DELETE FROM ontology_links
       WHERE company_id = ?1 AND (
         (from_type = 'customer' AND from_id = ?2 AND to_type = 'customer' AND to_id = ?3)
         OR (from_type = 'customer' AND from_id = ?3 AND to_type = 'customer' AND to_id = ?2)
       )`,
    ).bind(companyId, fromId, toId),
    ontology_links_relink_from: DB.prepare(
      `INSERT OR IGNORE INTO ontology_links
       (id, company_id, from_type, from_id, link_type, to_type, to_id, metadata_json, created_by, created_at)
       SELECT id || '_m', company_id, from_type, ?1, link_type, to_type, to_id, metadata_json, created_by, created_at
       FROM ontology_links
       WHERE company_id = ?2 AND from_type = 'customer' AND from_id = ?3`,
    ).bind(toId, companyId, fromId),
    ontology_links_relink_to: DB.prepare(
      `INSERT OR IGNORE INTO ontology_links
       (id, company_id, from_type, from_id, link_type, to_type, to_id, metadata_json, created_by, created_at)
       SELECT id || '_m', company_id, from_type, from_id, link_type, to_type, ?1, metadata_json, created_by, created_at
       FROM ontology_links
       WHERE company_id = ?2 AND to_type = 'customer' AND to_id = ?3`,
    ).bind(toId, companyId, fromId),
    ontology_links_cleanup: DB.prepare(
      `DELETE FROM ontology_links
       WHERE company_id = ?1 AND (
         (from_type = 'customer' AND from_id = ?2)
         OR (to_type = 'customer' AND to_id = ?2)
       )`,
    ).bind(companyId, fromId),
    ontology_trigger_runs_relink: DB.prepare(
      `INSERT OR IGNORE INTO ontology_trigger_runs
       (id, company_id, trigger_id, object_type, object_id, object_label, effect_type, effect_result_json, executed_at)
       SELECT id || '_m', company_id, trigger_id, object_type, ?1, ?2, effect_type, effect_result_json, executed_at
       FROM ontology_trigger_runs
       WHERE company_id = ?3 AND object_type = 'customer' AND object_id = ?4`,
    ).bind(toId, targetCustomer.name, companyId, fromId),
    ontology_trigger_runs_cleanup: DB.prepare(
      `DELETE FROM ontology_trigger_runs
       WHERE company_id = ?1 AND object_type = 'customer' AND object_id = ?2`,
    ).bind(companyId, fromId),
    // The redirect row keeps full lineage for the removed duplicate
    removed_duplicate: DB.prepare(`DELETE FROM crm_customers WHERE company_id = ?1 AND id = ?2`).bind(
      companyId,
      fromId,
    ),
  };

  const keys = Object.keys(statements);
  let results: D1Result[];
  try {
    results = await DB.batch(keys.map((k) => statements[k]!));
  } catch (err) {
    console.error('Identity merge batch failed; no changes applied', err);
    return c.json({ error: 'Merge failed and was rolled back; no records were changed' }, 500);
  }
  const changes = (key: string) => Number(results[keys.indexOf(key)]?.meta?.changes ?? 0);

  const relinked = {
    crosswalk_rows: changes('crosswalk_rows'),
    invoices: changes('invoices'),
    orders: changes('orders'),
    contacts: changes('contacts'),
    payments: changes('payments'),
    tasks: changes('tasks'),
    notes: changes('notes'),
    actions: changes('actions'),
    superseded_dormant_actions: changes('superseded_dormant_actions'),
    ontology_property_values: changes('ontology_property_values_merged'),
    ontology_links: changes('ontology_links_relink_from') + changes('ontology_links_relink_to'),
    ontology_trigger_runs: changes('ontology_trigger_runs_relink'),
  };

  await writeAuditEvent(DB, {
    companyId,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'ontology_entity_merged',
    resourceType: 'identity_redirect',
    resourceId: redirectId,
    metadata: {
      from_golden_id: fromId,
      to_golden_id: toId,
      reason,
      relinked,
      superseded_action_ids: liveFromDormant.map((a) => a.id),
      survivor,
    },
  });

  return sendGovernedJson(
    c,
    {
      redirect_id: redirectId,
      from_golden_id: fromId,
      to_golden_id: toId,
      reason,
      relinked,
    },
    201,
  );
});

/**
 * GET /api/v1/ontology/graph
 * Role-scoped Ontology Schema Graph with live counts, derived functions,
 * RBAC field-stripping telemetry, graph engine capabilities, and typed directional edges.
 */
ontologyRoutes.get('/ontology/graph', requireSessionOrApiKey('ontology:read'), async (c) => {
  const principal = getPrincipal(c);
  const store = createOntologyGraphStore(c.env);
  const graph = await store.getSchemaGraph(principal);
  return sendGovernedJson(c, graph);
});

/**
 * GET /api/v1/ontology/entities/:type
 * Lists selectable live entities (customer | product | supplier) scoped to the caller's role & rep_code.
 */
ontologyRoutes.get('/ontology/entities/:type', requireSessionOrApiKey('ontology:read'), async (c) => {
  const principal = getPrincipal(c);
  const parsedType = TraversableTypeSchema.safeParse(c.req.param('type'));
  if (!parsedType.success) {
    return c.json({ error: 'Invalid entity type; expected customer, product, or supplier' }, 400);
  }
  const search = c.req.query('search') ?? '';
  const store = createOntologyGraphStore(c.env);
  const items = await store.listSelectableEntities(
    principal,
    parsedType.data as TraversableEntityType,
    search,
  );
  return sendGovernedJson(c, { type: parsedType.data, items });
});

/**
 * GET /api/v1/ontology/traverse/:type/:id
 * Traverses compiled relations + explicit custom ontology_links up to `?hops=1..4` around an entity.
 * Routes to embedded LadybugDB (`@ladybugdb/core`) when the live engine is attached, with
 * transparent D1 property-graph BFS fallback on Free Tier.
 */
ontologyRoutes.get('/ontology/traverse/:type/:id', requireSessionOrApiKey('ontology:read'), async (c) => {
  const principal = getPrincipal(c);
  const parsedType = TraversableTypeSchema.safeParse(c.req.param('type'));
  if (!parsedType.success) {
    return c.json({ error: 'Invalid entity type; expected customer, product, or supplier' }, 400);
  }
  const entityId = c.req.param('id');
  const hopsRaw = c.req.query('hops');
  const hops = hopsRaw ? Number.parseInt(hopsRaw, 10) : 1;
  if (!Number.isFinite(hops) || hops < 1 || hops > 4) {
    return c.json({ error: 'Invalid hops parameter; expected an integer between 1 and 4' }, 400);
  }
  const store = createOntologyGraphStore(c.env);
  const result = await store.traverseEntity(
    principal,
    parsedType.data as TraversableEntityType,
    entityId,
    hops,
  );
  if (!result) {
    return c.json({ error: 'Entity not found or forbidden for your role' }, 404);
  }
  return sendGovernedJson(c, result);
});

/**
 * POST /api/v1/ontology/graph/path
 * Finds the shortest relationship path (1..6 hops) between any two visible ontology entities
 * using LadybugDB openCypher SHORTEST (or D1 BFS fallback on Free Tier).
 */
ontologyRoutes.post('/ontology/graph/path', requireSessionOrApiKey('ontology:read'), async (c) => {
  const principal = getPrincipal(c);
  const body = await c.req.json().catch(() => null);
  const parsed = ShortestPathSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid shortest-path payload', details: parsed.error.flatten() }, 400);
  }
  const store = createOntologyGraphStore(c.env);
  const result = await store.findShortestPath(principal, parsed.data);
  return sendGovernedJson(c, result);
});

/**
 * POST /api/v1/ontology/graph/cypher
 * Owner-only, strictly read-only openCypher query execution against the tenant's isolated
 * LadybugDB graph instance. Audited to `audit_events`.
 */
ontologyRoutes.post('/ontology/graph/cypher', requireSessionOrApiKey('ontology:read'), async (c) => {
  const principal = getPrincipal(c);
  if (!canAuthorOntology(principal.role)) {
    return c.json({ error: 'Forbidden: executing Cypher queries requires owner role' }, 403);
  }
  const body = await c.req.json().catch(() => null);
  const parsed = CypherQuerySchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid Cypher query payload', details: parsed.error.flatten() }, 400);
  }
  const store = createOntologyGraphStore(c.env);
  try {
    const result = await store.runCypherQuery(principal, parsed.data.cypher, parsed.data.limit);
    await writeAuditEvent(c.env.DB, {
      companyId: principal.company_id,
      userId: principal.user_id,
      role: principal.role,
      eventType: 'ontology_cypher_query',
      resourceType: 'ladybugdb',
      metadata: {
        row_count: result.row_count,
        query_ms: result.query_ms,
        cypher_preview: parsed.data.cypher.slice(0, 160),
      },
    });
    return sendGovernedJson(c, result);
  } catch (err) {
    if (err instanceof GraphStoreError) {
      return c.json({ error: err.message }, err.status as 400 | 403 | 404 | 409 | 503);
    }
    throw err;
  }
});

/**
 * POST /api/v1/ontology/links
 * Creates an explicit custom property-graph edge between two ontology objects (owner only).
 */
ontologyRoutes.post('/ontology/links', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAuthorOntology(principal.role)) {
    return c.json({ error: 'Forbidden: creating custom ontology links requires owner role' }, 403);
  }
  const body = await c.req.json().catch(() => null);
  const parsed = CreateCustomLinkSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid ontology link payload', details: parsed.error.flatten() }, 400);
  }

  const store = createOntologyGraphStore(c.env);
  try {
    const created = await store.createCustomLink(principal, parsed.data);
    await writeAuditEvent(c.env.DB, {
      companyId: principal.company_id,
      userId: principal.user_id,
      role: principal.role,
      eventType: 'ontology_link_created',
      resourceType: 'ontology_link',
      resourceId: created.id,
      metadata: parsed.data,
    });
    return sendGovernedJson(c, { ...created, ...parsed.data }, 201);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('UNIQUE')) {
      return c.json({ error: 'That ontology link already exists' }, 409);
    }
    throw err;
  }
});

/**
 * DELETE /api/v1/ontology/links/:id
 * Removes an explicit custom ontology link (owner only).
 */
ontologyRoutes.delete('/ontology/links/:id', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAuthorOntology(principal.role)) {
    return c.json({ error: 'Forbidden: deleting custom ontology links requires owner role' }, 403);
  }
  const linkId = c.req.param('id');
  const store = createOntologyGraphStore(c.env);
  const deleted = await store.deleteCustomLink(principal, linkId);
  if (!deleted) {
    return c.json({ error: 'Ontology link not found' }, 404);
  }
  await writeAuditEvent(c.env.DB, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'ontology_link_deleted',
    resourceType: 'ontology_link',
    resourceId: linkId,
  });
  return sendGovernedJson(c, { id: linkId, deleted: true });
});

// ============================================================================
// PILLAR 2: EXTENSIBLE COMPANY ONTOLOGY SCHEMA (CUSTOM TYPED PROPERTIES)
// ============================================================================

/**
 * GET /api/v1/ontology/properties
 * Lists custom property definitions visible to the caller's role (optional ?object_type=customer|product|supplier).
 */
ontologyRoutes.get('/ontology/properties', requireSessionOrApiKey('ontology:read'), async (c) => {
  const principal = getPrincipal(c);
  const typeParam = c.req.query('object_type');
  let objectType: ExtensibleObjectType | undefined;
  if (typeParam) {
    const parsed = TraversableTypeSchema.safeParse(typeParam);
    if (!parsed.success) {
      return c.json({ error: 'Invalid object_type; expected customer, product, or supplier' }, 400);
    }
    objectType = parsed.data;
  }
  const res = await listPropertyDefs(c.env.DB, principal.company_id, principal.role, objectType);
  return sendGovernedJson(c, {
    items: res.visible,
    hidden_count_by_type: res.hiddenCountByType,
  });
});

/**
 * POST /api/v1/ontology/properties
 * Defines a new typed custom property on customer, product, or supplier (owner/admin only).
 */
ontologyRoutes.post('/ontology/properties', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAuthorOntology(principal.role)) {
    return c.json({ error: 'Forbidden: defining ontology properties requires owner role' }, 403);
  }
  const body = await c.req.json().catch(() => null);
  const parsed = CreatePropertyDefInputSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid property definition', details: parsed.error.flatten() }, 400);
  }

  try {
    const created = await createPropertyDef(c.env.DB, principal, parsed.data);
    return sendGovernedJson(c, created, 201);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('UNIQUE')) {
      return c.json({ error: `Property "${parsed.data.key}" already exists on ${parsed.data.object_type}` }, 409);
    }
    throw err;
  }
});

/**
 * DELETE /api/v1/ontology/properties/:id
 * Removes a custom property definition and its stored values (owner/admin only).
 */
ontologyRoutes.delete('/ontology/properties/:id', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAuthorOntology(principal.role)) {
    return c.json({ error: 'Forbidden: deleting ontology properties requires owner role' }, 403);
  }
  const deleted = await deletePropertyDef(c.env.DB, principal, c.req.param('id'));
  if (!deleted) {
    return c.json({ error: 'Property definition not found' }, 404);
  }
  return sendGovernedJson(c, { id: c.req.param('id'), deleted: true });
});

/**
 * GET /api/v1/ontology/entities/:type/:id/properties
 * Lists visible custom properties and current values for a specific entity.
 */
ontologyRoutes.get('/ontology/entities/:type/:id/properties', requireSessionOrApiKey('ontology:read'), async (c) => {
  const principal = getPrincipal(c);
  const parsedType = TraversableTypeSchema.safeParse(c.req.param('type'));
  if (!parsedType.success) {
    return c.json({ error: 'Invalid entity type' }, 400);
  }
  const items = await getEntityCustomProperties(
    c.env.DB,
    principal,
    parsedType.data,
    c.req.param('id'),
  );
  return sendGovernedJson(c, { items });
});

/**
 * PUT /api/v1/ontology/entities/:type/:id/properties/:key
 * Sets (or clears with null/empty) a strictly type-validated custom property value on an entity.
 */
ontologyRoutes.put('/ontology/entities/:type/:id/properties/:key', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  const parsedType = TraversableTypeSchema.safeParse(c.req.param('type'));
  if (!parsedType.success) {
    return c.json({ error: 'Invalid entity type' }, 400);
  }
  const body = (await c.req.json().catch(() => null)) as { value?: unknown } | null;
  if (!body || !Object.prototype.hasOwnProperty.call(body, 'value')) {
    return c.json({ error: 'Missing { value } payload' }, 400);
  }

  const res = await setEntityCustomProperty(
    c.env.DB,
    principal,
    parsedType.data,
    c.req.param('id'),
    c.req.param('key'),
    body.value,
  );
  if (!res.ok) {
    return c.json({ error: res.error }, res.status);
  }
  return sendGovernedJson(c, { key: res.key, value: res.value, updated_at: res.updated_at });
});

// ============================================================================
// PILLAR 3: GOVERNED ONTOLOGY QUERY, MANIFEST & ACTION EXECUTION API
// ============================================================================

/**
 * GET /api/v1/ontology/manifest
 * Machine-readable, role-scoped Ontology & Action descriptor for AI agents, MCP servers, and SDKs.
 */
ontologyRoutes.get('/ontology/manifest', requireSessionOrApiKey('ontology:read'), async (c) => {
  const principal = getPrincipal(c);
  const manifest = await buildOntologyManifest(c.env, principal);
  return sendGovernedJson(c, manifest);
});

/**
 * POST /api/v1/ontology/query
 * Structured governed query over compiled ontology objects + custom properties + 1-hop links.
 * Accepts session cookie or Bearer yst_... key with `ontology:read` scope.
 */
ontologyRoutes.post('/ontology/query', requireSessionOrApiKey('ontology:read'), async (c) => {
  const principal = getPrincipal(c);
  const body = await c.req.json().catch(() => null);
  const parsed = OntologyQueryInputSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid ontology query payload', details: parsed.error.flatten() }, 400);
  }

  const res = await runGovernedOntologyQuery(c.env.DB, principal, parsed.data, {
    apiKeyId: c.get('apiKeyId'),
    apiKeyName: c.get('apiKeyName'),
  });
  if (!res.ok) {
    return c.json({ error: res.error }, res.status);
  }
  return sendGovernedJson(c, res.data);
});

/**
 * POST /api/v1/ontology/actions/execute
 * Deterministic, policy-gated action execution endpoint for humans, AI agents, and MCP tools.
 * Accepts session cookie or Bearer yst_... key with `ontology:execute` scope.
 */
ontologyRoutes.post(
  '/ontology/actions/execute',
  requireSessionOrApiKey('ontology:execute'),
  async (c) => {
    const principal = getPrincipal(c);
    const body = await c.req.json().catch(() => null);
    const parsed = ExecuteOntologyActionSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { error: 'Invalid ontology action execution payload', details: parsed.error.flatten() },
        400,
      );
    }

    const res = await executeGovernedOntologyAction(c.env, principal, parsed.data, {
      apiKeyId: c.get('apiKeyId'),
      apiKeyName: c.get('apiKeyName'),
    });
    if (!res.ok) {
      return c.json({ error: res.error }, res.status);
    }
    return sendGovernedJson(c, res.data, res.status ?? 200);
  },
);

// ============================================================================
// PILLAR 5: COMPANY-DEFINED ONTOLOGY DERIVED FUNCTIONS (FORMULA ENGINE)
// ============================================================================

/**
 * GET /api/v1/ontology/functions
 * Lists company-defined derived functions visible to the caller's role (automatically
 * masking any formula that references a role-hidden field or custom property).
 */
ontologyRoutes.get('/ontology/functions', requireSessionOrApiKey('ontology:read'), async (c) => {
  const principal = getPrincipal(c);
  const typeParam = c.req.query('object_type');
  let objectType: ExtensibleObjectType | undefined;
  if (typeParam) {
    const parsed = TraversableTypeSchema.safeParse(typeParam);
    if (!parsed.success) {
      return c.json({ error: 'Invalid object_type; expected customer, product, or supplier' }, 400);
    }
    objectType = parsed.data;
  }
  const res = await listDerivedFunctions(c.env.DB, principal.company_id, principal.role, objectType);
  return sendGovernedJson(c, {
    items: res.visible,
    hidden_count_by_type: res.hiddenCountByType,
    allowed_fields: ALLOWED_FORMULA_FIELDS,
  });
});

/**
 * POST /api/v1/ontology/functions
 * Defines a deterministic derived formula function on customer, product, or supplier (owner/admin only).
 */
ontologyRoutes.post('/ontology/functions', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAuthorOntology(principal.role)) {
    return c.json({ error: 'Forbidden: defining derived functions requires owner role' }, 403);
  }
  const body = await c.req.json().catch(() => null);
  const parsed = CreateDerivedFunctionInputSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid derived function payload', details: parsed.error.flatten() }, 400);
  }
  const res = await createDerivedFunction(c.env.DB, principal, parsed.data);
  if (!res.ok) {
    return c.json({ error: res.error }, res.status);
  }
  return sendGovernedJson(c, res.record, 201);
});

/**
 * DELETE /api/v1/ontology/functions/:id
 * Removes a custom derived function definition (owner/admin only).
 */
ontologyRoutes.delete('/ontology/functions/:id', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAuthorOntology(principal.role)) {
    return c.json({ error: 'Forbidden: deleting derived functions requires owner role' }, 403);
  }
  const deleted = await deleteDerivedFunction(c.env.DB, principal, c.req.param('id'));
  if (!deleted) {
    return c.json({ error: 'Derived function not found' }, 404);
  }
  return sendGovernedJson(c, { id: c.req.param('id'), deleted: true });
});

// ============================================================================
// PILLAR 6: DECLARATIVE CUSTOM PLAYBOOK TRIGGERS (BUSINESS-AS-CODE)
// ============================================================================

/**
 * GET /api/v1/ontology/triggers
 * Lists company-defined declarative triggers (owner/admin only).
 */
ontologyRoutes.get('/ontology/triggers', requireSessionOrApiKey('ontology:read'), async (c) => {
  const principal = getPrincipal(c);
  if (!canAuthorOntology(principal.role)) {
    return c.json({ error: 'Forbidden: viewing declarative triggers requires owner role' }, 403);
  }
  const items = await listOntologyTriggers(c.env.DB, principal.company_id);
  return sendGovernedJson(c, { items });
});

/**
 * POST /api/v1/ontology/triggers
 * Creates a declarative operational rule bound to built-in, custom.<key>, or derived.<key> fields.
 */
ontologyRoutes.post('/ontology/triggers', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAuthorOntology(principal.role)) {
    return c.json({ error: 'Forbidden: creating declarative triggers requires owner role' }, 403);
  }
  const body = await c.req.json().catch(() => null);
  const parsed = CreateOntologyTriggerSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid trigger payload', details: parsed.error.flatten() }, 400);
  }
  const created = await createOntologyTrigger(c.env.DB, principal, parsed.data);
  return sendGovernedJson(c, created, 201);
});

/**
 * PATCH /api/v1/ontology/triggers/:id
 * Enables, pauses, or renames a declarative trigger.
 */
ontologyRoutes.patch('/ontology/triggers/:id', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAuthorOntology(principal.role)) {
    return c.json({ error: 'Forbidden: updating declarative triggers requires owner role' }, 403);
  }
  const body = await c.req.json().catch(() => null);
  const parsed = UpdateOntologyTriggerSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid trigger update payload', details: parsed.error.flatten() }, 400);
  }
  const updated = await updateOntologyTrigger(c.env.DB, principal, c.req.param('id'), parsed.data);
  if (!updated) return c.json({ error: 'Trigger not found' }, 404);
  return sendGovernedJson(c, updated);
});

/**
 * DELETE /api/v1/ontology/triggers/:id
 * Deletes a declarative trigger and its execution idempotency log.
 */
ontologyRoutes.delete('/ontology/triggers/:id', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAuthorOntology(principal.role)) {
    return c.json({ error: 'Forbidden: deleting declarative triggers requires owner role' }, 403);
  }
  const deleted = await deleteOntologyTrigger(c.env.DB, principal, c.req.param('id'));
  if (!deleted) return c.json({ error: 'Trigger not found' }, 404);
  return sendGovernedJson(c, { id: c.req.param('id'), deleted: true });
});

/**
 * POST /api/v1/ontology/triggers/:id/reset
 * Clears the idempotency execution history for a trigger so matched entities can fire again.
 */
ontologyRoutes.post('/ontology/triggers/:id/reset', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAuthorOntology(principal.role)) {
    return c.json({ error: 'Forbidden: resetting trigger history requires owner role' }, 403);
  }
  const res = await resetOntologyTriggerHistory(c.env.DB, principal, c.req.param('id'));
  if (!res) return c.json({ error: 'Trigger not found' }, 404);
  return sendGovernedJson(c, { id: c.req.param('id'), cleared: res.cleared });
});

/**
 * POST /api/v1/ontology/triggers/:id/run
 * Evaluates and executes (or dry-run previews) a declarative trigger idempotently.
 */
ontologyRoutes.post(
  '/ontology/triggers/:id/run',
  requireSessionOrApiKey('ontology:execute'),
  async (c) => {
    const principal = getPrincipal(c);
    if (!canAuthorOntology(principal.role)) {
      return c.json({ error: 'Forbidden: running declarative triggers requires owner role' }, 403);
    }
    const body = ((await c.req.json().catch(() => ({}))) ?? {}) as { dry_run?: boolean };
    const res = await runOntologyTrigger(c.env, principal, c.req.param('id'), {
      dry_run: body.dry_run === true,
      apiKeyId: c.get('apiKeyId'),
      apiKeyName: c.get('apiKeyName'),
    });
    if (!res.ok) return c.json({ error: res.error }, res.status);
    return sendGovernedJson(c, res.data);
  },
);
