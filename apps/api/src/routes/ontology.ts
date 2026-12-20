import { and, desc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { Hono } from 'hono';
import { z } from 'zod';
import { canAccessOps, getOntologyMetadataForRole } from '@yastr/ontology';
import {
  crmCustomers,
  dataChecks,
  identityCrosswalk,
  identityRedirects,
  pipelineRuns,
} from '../db/schema.js';
import type { AppContextEnv } from '../env.js';
import { randomId } from '../lib/crypto.js';
import { writeAuditEvent } from '../middleware/audit.js';
import { requireAuth } from '../middleware/auth.js';
import { getPrincipal, sendGovernedJson } from '../middleware/policy.js';
import {
  buildCustomerMatchKey,
  normalizeEntityName,
  runNativeDqGates,
} from '../services/dq-gates.js';

const MergeEntitiesSchema = z
  .object({
    from_golden_id: z.string().trim().min(1).max(80),
    to_golden_id: z.string().trim().min(1).max(80),
    reason: z.string().trim().min(3).max(300),
  })
  .refine((d) => d.from_golden_id !== d.to_golden_id, {
    message: 'from_golden_id and to_golden_id must be different',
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
  let latestChecks: Array<{
    check_name: string;
    passed: boolean;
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
      actual_value: ch.actualValue,
      threshold: ch.threshold,
      checked_at: ch.checkedAt,
    }));
  }

  // Detect potential duplicate customer pairs using normalized name (or match key)
  const buckets = new Map<string, typeof customers>();
  for (const cust of customers) {
    const key = normalizeEntityName(cust.name);
    if (!key) continue;
    const list = buckets.get(key) ?? [];
    list.push(cust);
    buckets.set(key, list);
  }

  const duplicateCandidates: Array<{
    match_key: string;
    customers: Array<{ id: string; name: string; postcode: string; source_system: string }>;
  }> = [];
  for (const [, group] of buckets.entries()) {
    if (group.length > 1) {
      duplicateCandidates.push({
        match_key: buildCustomerMatchKey(group[0]!.name, group[0]!.postcode),
        customers: group.map((g) => ({
          id: g.id,
          name: g.name,
          postcode: g.postcode,
          source_system: g.sourceSystem,
        })),
      });
    }
  }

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
    metadata: { failed_gates: result.failed_gates },
  });

  return sendGovernedJson(c, result);
});

/**
 * POST /api/v1/ontology/merge
 * Explicitly merges a duplicate customer golden_id into a canonical target golden_id:
 * - Writes an immutable identity_redirects row
 * - Updates identity_crosswalk pointers
 * - Re-links crm_contacts, crm_orders, crm_invoices, crm_payments, crm_tasks, and actions
 *   while preserving all historical action_outcomes untouched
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
  const db = drizzle(c.env.DB);
  const nowIso = new Date().toISOString();

  const [targetCustomer] = await db
    .select({ id: crmCustomers.id, name: crmCustomers.name })
    .from(crmCustomers)
    .where(and(eq(crmCustomers.companyId, principal.company_id), eq(crmCustomers.id, toId)))
    .limit(1);

  if (!targetCustomer) {
    return c.json({ error: `Target golden_id "${toId}" not found in this company` }, 404);
  }

  const redirectId = randomId('red');
  await db.insert(identityRedirects).values({
    id: redirectId,
    companyId: principal.company_id,
    fromGoldenId: fromId,
    toGoldenId: toId,
    reason,
    mergedBy: principal.user_id,
    createdAt: nowIso,
  });

  // Re-link crosswalk, native CRM entities, and actions to canonical target
  const [
    crosswalkRes,
    invRes,
    ordRes,
    ctRes,
    payRes,
    taskRes,
    actRes,
  ] = await Promise.all([
    c.env.DB.prepare(
      `UPDATE identity_crosswalk SET golden_id = ?1 WHERE company_id = ?2 AND golden_id = ?3`,
    )
      .bind(toId, principal.company_id, fromId)
      .run(),
    c.env.DB.prepare(
      `UPDATE crm_invoices SET customer_id = ?1, updated_at = ?2 WHERE company_id = ?3 AND customer_id = ?4`,
    )
      .bind(toId, nowIso, principal.company_id, fromId)
      .run(),
    c.env.DB.prepare(
      `UPDATE crm_orders SET customer_id = ?1 WHERE company_id = ?2 AND customer_id = ?3`,
    )
      .bind(toId, principal.company_id, fromId)
      .run(),
    c.env.DB.prepare(
      `UPDATE crm_contacts SET customer_id = ?1 WHERE company_id = ?2 AND customer_id = ?3`,
    )
      .bind(toId, principal.company_id, fromId)
      .run(),
    c.env.DB.prepare(
      `UPDATE crm_payments SET customer_id = ?1 WHERE company_id = ?2 AND customer_id = ?3`,
    )
      .bind(toId, principal.company_id, fromId)
      .run(),
    c.env.DB.prepare(
      `UPDATE crm_tasks SET customer_id = ?1, customer_name = ?2 WHERE company_id = ?3 AND customer_id = ?4`,
    )
      .bind(toId, targetCustomer.name, principal.company_id, fromId)
      .run(),
    c.env.DB.prepare(
      `UPDATE actions SET subject_id = ?1, subject_name = ?2, updated_at = ?3 WHERE company_id = ?4 AND subject_id = ?5`,
    )
      .bind(toId, targetCustomer.name, nowIso, principal.company_id, fromId)
      .run(),
  ]);

  // Remove merged duplicate row from crm_customers (its redirect keeps full lineage)
  await c.env.DB.prepare(`DELETE FROM crm_customers WHERE company_id = ?1 AND id = ?2`)
    .bind(principal.company_id, fromId)
    .run();

  const relinked = {
    crosswalk_rows: Number(crosswalkRes.meta?.changes ?? 0),
    invoices: Number(invRes.meta?.changes ?? 0),
    orders: Number(ordRes.meta?.changes ?? 0),
    contacts: Number(ctRes.meta?.changes ?? 0),
    payments: Number(payRes.meta?.changes ?? 0),
    tasks: Number(taskRes.meta?.changes ?? 0),
    actions: Number(actRes.meta?.changes ?? 0),
  };

  await writeAuditEvent(c.env.DB, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'ontology_entity_merged',
    resourceType: 'identity_redirect',
    resourceId: redirectId,
    metadata: { from_golden_id: fromId, to_golden_id: toId, reason, relinked },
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
