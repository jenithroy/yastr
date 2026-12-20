import { and, desc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import {
  crmCustomers,
  crmInvoices,
  dataChecks,
  identityCrosswalk,
  identityRedirects,
  pipelineRuns,
} from '../db/schema.js';
import {
  buildCustomerMatchKey,
  mintGoldenCustomerId,
  normalizeEntityName,
  normalizePostcode,
} from '@yastr/ontology';
import { randomId } from '../lib/crypto.js';

export interface DqCheckOutcome {
  check_name: string;
  passed: boolean;
  actual_value: string;
  threshold: string;
  details: Record<string, unknown>;
}

export interface DqGateResult {
  run_id: string;
  passed: boolean;
  status: 'succeeded' | 'failed_checks';
  failed_gates: string[];
  checks: DqCheckOutcome[];
}

// Identity rules live in @yastr/ontology so the engine and the API mint identical golden_ids.
export { buildCustomerMatchKey, normalizeEntityName, normalizePostcode };

/** transform_version tag on pipeline_runs rows written by the native D1 circuit breakers. */
export const NATIVE_DQ_TRANSFORM_VERSION = 'dq-v1';

export interface DqFreezeState {
  frozen: boolean;
  run_id: string | null;
  failed_gates: string[];
  reason: string | null;
  checked_at: string | null;
}

/**
 * Returns whether native action generation is frozen: the most recent native DQ run tripped a
 * circuit breaker. Re-running the gates on a clean ledger (POST /ontology/dq-check, a CSV import,
 * an accounting sync, or POST /crm/compile) lifts the freeze.
 */
export async function getNativeDqFreezeState(d1: D1Database, companyId: string): Promise<DqFreezeState> {
  const db = drizzle(d1);
  const [latest] = await db
    .select()
    .from(pipelineRuns)
    .where(
      and(
        eq(pipelineRuns.companyId, companyId),
        eq(pipelineRuns.transformVersion, NATIVE_DQ_TRANSFORM_VERSION),
      ),
    )
    .orderBy(desc(pipelineRuns.startedAt))
    .limit(1);

  if (!latest || latest.status !== 'failed_checks') {
    return {
      frozen: false,
      run_id: latest?.id ?? null,
      failed_gates: [],
      reason: null,
      checked_at: latest?.finishedAt ?? latest?.startedAt ?? null,
    };
  }

  const failed = await db
    .select({ checkName: dataChecks.checkName })
    .from(dataChecks)
    .where(
      and(
        eq(dataChecks.companyId, companyId),
        eq(dataChecks.runId, latest.id),
        eq(dataChecks.passed, false),
      ),
    );

  return {
    frozen: true,
    run_id: latest.id,
    failed_gates: failed.map((f) => f.checkName),
    reason: latest.errorMessage ?? 'DQ circuit breaker tripped',
    checked_at: latest.finishedAt ?? latest.startedAt,
  };
}

const MAX_REDIRECT_HOPS = 20;

/**
 * Follows identity_redirects chain to resolve any merged golden_id to its canonical target.
 */
export async function followIdentityRedirects(
  d1: D1Database,
  companyId: string,
  goldenId: string,
): Promise<string> {
  const db = drizzle(d1);
  let current = goldenId;
  const visited = new Set<string>([goldenId]);
  for (let hop = 0; hop < MAX_REDIRECT_HOPS; hop++) {
    const [redirect] = await db
      .select({ toGoldenId: identityRedirects.toGoldenId })
      .from(identityRedirects)
      .where(and(eq(identityRedirects.companyId, companyId), eq(identityRedirects.fromGoldenId, current)))
      .orderBy(desc(identityRedirects.createdAt))
      .limit(1);
    if (!redirect || visited.has(redirect.toGoldenId)) break;
    visited.add(redirect.toGoldenId);
    current = redirect.toGoldenId;
  }
  return current;
}

/**
 * Resolves a source customer record to an immutable golden_id in identity_crosswalk:
 * 1. Exact (company_id, source_system, 'customer', source_id) lookup
 * 2. Cross-system match_key lookup in identity_crosswalk
 * 3. Mints a new deterministic golden_id (shared @yastr/ontology rule) if unseen
 * Always follows identity_redirects so merged IDs stay canonical.
 */
export async function resolveGoldenCustomerId(
  d1: D1Database,
  params: {
    companyId: string;
    sourceSystem: string;
    sourceId: string;
    name: string;
    postcode: string;
    runId: string;
    nowIso: string;
  },
): Promise<{ goldenId: string; reused: boolean }> {
  const db = drizzle(d1);
  const matchKey = buildCustomerMatchKey(params.name, params.postcode);

  // 1. Exact source mapping
  const [exact] = await db
    .select({ goldenId: identityCrosswalk.goldenId })
    .from(identityCrosswalk)
    .where(
      and(
        eq(identityCrosswalk.companyId, params.companyId),
        eq(identityCrosswalk.sourceSystem, params.sourceSystem),
        eq(identityCrosswalk.entityType, 'customer'),
        eq(identityCrosswalk.sourceId, params.sourceId),
      ),
    )
    .limit(1);

  if (exact) {
    const canonical = await followIdentityRedirects(d1, params.companyId, exact.goldenId);
    return { goldenId: canonical, reused: true };
  }

  // 2. Cross-system match_key lookup
  let goldenId: string | null = null;
  let reused = false;

  if (matchKey) {
    const [byKey] = await db
      .select({ goldenId: identityCrosswalk.goldenId })
      .from(identityCrosswalk)
      .where(
        and(
          eq(identityCrosswalk.companyId, params.companyId),
          eq(identityCrosswalk.entityType, 'customer'),
          eq(identityCrosswalk.matchKey, matchKey),
        ),
      )
      .limit(1);
    if (byKey) {
      goldenId = await followIdentityRedirects(d1, params.companyId, byKey.goldenId);
      reused = true;
    }
  }

  // 3. Mint new immutable golden_id if unseen
  if (!goldenId) {
    goldenId = await mintGoldenCustomerId(params.companyId, matchKey, {
      sourceSystem: params.sourceSystem,
      sourceId: params.sourceId,
    });
    goldenId = await followIdentityRedirects(d1, params.companyId, goldenId);
  }

  await d1
    .prepare(
      `INSERT OR IGNORE INTO identity_crosswalk
       (company_id, source_system, entity_type, source_id, golden_id, match_key, first_seen_run_id, created_at)
       VALUES (?1, ?2, 'customer', ?3, ?4, ?5, ?6, ?7)`,
    )
    .bind(
      params.companyId,
      params.sourceSystem,
      params.sourceId,
      goldenId,
      matchKey,
      params.runId,
      params.nowIso,
    )
    .run();

  return { goldenId, reused };
}

/**
 * Evaluates native D1 Data-Quality Circuit Breakers (SPEC 03):
 * 1. no_orphan_invoices — every open/partial invoice maps to a real crm_customers row
 * 2. no_negative_balances — open_balance_pence >= 0 and <= amount_pence
 * 3. no_catastrophic_drop — customer/invoice counts do not drop >50% vs prior succeeded run
 *
 * Writes pipeline_runs + data_checks rows. If any critical gate fails, returns
 * `passed: false` and `status: 'failed_checks'` so callers freeze action generation.
 */
export async function runNativeDqGates(
  d1: D1Database,
  params: {
    companyId: string;
    runId?: string;
    sourceLabel?: string;
    customersCount?: number;
    invoicesCount?: number;
  },
): Promise<DqGateResult> {
  const db = drizzle(d1);
  const nowIso = new Date().toISOString();
  const runId = params.runId ?? randomId('dqrun');
  const sourceLabel = params.sourceLabel ?? 'native_ledger';

  const [customers, invoices, priorRuns] = await Promise.all([
    db
      .select({ id: crmCustomers.id })
      .from(crmCustomers)
      .where(eq(crmCustomers.companyId, params.companyId)),
    db
      .select({
        id: crmInvoices.id,
        invoiceNumber: crmInvoices.invoiceNumber,
        customerId: crmInvoices.customerId,
        amountPence: crmInvoices.amountPence,
        openBalancePence: crmInvoices.openBalancePence,
        status: crmInvoices.status,
      })
      .from(crmInvoices)
      .where(eq(crmInvoices.companyId, params.companyId)),
    db
      .select({
        id: pipelineRuns.id,
        rowCountsJson: pipelineRuns.rowCountsJson,
      })
      .from(pipelineRuns)
      .where(
        and(
          eq(pipelineRuns.companyId, params.companyId),
          eq(pipelineRuns.status, 'succeeded'),
          // Compare like with like: engine runs count staged snapshot rows, not the native ledger
          eq(pipelineRuns.transformVersion, NATIVE_DQ_TRANSFORM_VERSION),
        ),
      )
      .orderBy(desc(pipelineRuns.startedAt))
      .limit(1),
  ]);

  const customerIds = new Set(customers.map((c) => c.id));
  const currentCustomersCount = params.customersCount ?? customers.length;
  const currentInvoicesCount = params.invoicesCount ?? invoices.length;

  // Gate 1: no_orphan_invoices
  const orphanInvoices = invoices.filter(
    (inv) => (inv.status === 'open' || inv.status === 'partial') && !customerIds.has(inv.customerId),
  );
  const orphanCheck: DqCheckOutcome = {
    check_name: 'no_orphan_invoices',
    passed: orphanInvoices.length === 0,
    actual_value: String(orphanInvoices.length),
    threshold: '== 0',
    details: {
      sample_invoice_ids: orphanInvoices.slice(0, 5).map((i) => i.invoiceNumber),
    },
  };

  // Gate 2: no_negative_balances
  const badBalanceInvoices = invoices.filter(
    (inv) =>
      inv.openBalancePence < 0 ||
      inv.amountPence < 0 ||
      (inv.status !== 'void' && inv.openBalancePence > inv.amountPence),
  );
  const balanceCheck: DqCheckOutcome = {
    check_name: 'no_negative_balances',
    passed: badBalanceInvoices.length === 0,
    actual_value: String(badBalanceInvoices.length),
    threshold: '== 0',
    details: {
      sample_invoice_ids: badBalanceInvoices.slice(0, 5).map((i) => i.invoiceNumber),
    },
  };

  // Gate 3: no_catastrophic_drop (only triggers when prior succeeded run had >= 4 rows)
  let priorCustomers = 0;
  let priorInvoices = 0;
  if (priorRuns[0]?.rowCountsJson) {
    try {
      const parsed = JSON.parse(priorRuns[0].rowCountsJson) as Record<string, unknown>;
      priorCustomers = Number(parsed.customers ?? parsed.accounts ?? 0) || 0;
      priorInvoices = Number(parsed.invoices ?? 0) || 0;
    } catch {
      // ignore malformed JSON
    }
  }

  const customerDropRatio =
    priorCustomers >= 4 ? (priorCustomers - currentCustomersCount) / priorCustomers : 0;
  const invoiceDropRatio =
    priorInvoices >= 4 ? (priorInvoices - currentInvoicesCount) / priorInvoices : 0;
  const maxDropPct = Math.round(Math.max(0, customerDropRatio, invoiceDropRatio) * 100);
  const dropPassed = maxDropPct <= 50;

  const dropCheck: DqCheckOutcome = {
    check_name: 'no_catastrophic_drop',
    passed: dropPassed,
    actual_value: `${maxDropPct}%`,
    threshold: '<= 50%',
    details: {
      prior_customers: priorCustomers,
      current_customers: currentCustomersCount,
      prior_invoices: priorInvoices,
      current_invoices: currentInvoicesCount,
    },
  };

  const checks = [orphanCheck, balanceCheck, dropCheck];
  const failedGates = checks.filter((ch) => !ch.passed).map((ch) => ch.check_name);
  const passed = failedGates.length === 0;
  const status: 'succeeded' | 'failed_checks' = passed ? 'succeeded' : 'failed_checks';

  await db.insert(pipelineRuns).values({
    id: runId,
    companyId: params.companyId,
    status,
    transformVersion: NATIVE_DQ_TRANSFORM_VERSION,
    rawPrefix: sourceLabel,
    ontPrefix: passed ? `${sourceLabel}:compiled` : null,
    rowCountsJson: JSON.stringify({
      customers: currentCustomersCount,
      invoices: currentInvoicesCount,
    }),
    startedAt: nowIso,
    finishedAt: nowIso,
    errorMessage: passed
      ? null
      : `DQ circuit breaker tripped: ${failedGates.join(', ')} — action generation frozen`,
  });

  for (const ch of checks) {
    await db.insert(dataChecks).values({
      id: randomId('chk'),
      companyId: params.companyId,
      runId,
      checkName: ch.check_name,
      passed: ch.passed,
      actualValue: ch.actual_value,
      threshold: ch.threshold,
      detailsJson: JSON.stringify(ch.details),
      checkedAt: nowIso,
    });
  }

  return {
    run_id: runId,
    passed,
    status,
    failed_gates: failedGates,
    checks,
  };
}
