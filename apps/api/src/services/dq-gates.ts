import { and, desc, eq, gt, isNull } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { z } from 'zod';
import {
  companies,
  crmCustomers,
  crmInvoices,
  dataChecks,
  dqOverrides,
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
import { raiseAlert, resolveAlerts, utcDay } from './alerts.js';

export interface DqCheckOutcome {
  check_name: string;
  /** Raw result of the check against the company's thresholds. */
  passed: boolean;
  /** A failing check accepted by an active owner override (does not freeze generation). */
  waived: boolean;
  actual_value: string;
  threshold: string;
  details: Record<string, unknown>;
}

export interface DqGateResult {
  run_id: string;
  /** True when no un-waived check failed. */
  passed: boolean;
  status: 'succeeded' | 'failed_checks';
  failed_gates: string[];
  waived_gates: string[];
  override_id: string | null;
  checks: DqCheckOutcome[];
}

// Identity rules live in @yastr/ontology so the engine and the API mint identical golden_ids.
export { buildCustomerMatchKey, normalizeEntityName, normalizePostcode };

/** transform_version tag on pipeline_runs rows written by the native D1 circuit breakers. */
export const NATIVE_DQ_TRANSFORM_VERSION = 'dq-v1';

// ============================================================================
// Per-company thresholds
// ============================================================================

export const DqThresholdsSchema = z.object({
  /** Max % drop in customer/invoice counts vs the last accepted run before the breaker trips. */
  max_drop_pct: z.number().int().min(5).max(95).default(50),
  /** The drop gate only applies once the prior run had at least this many rows. */
  drop_min_prior_rows: z.number().int().min(1).max(1_000_000).default(4),
  /** Open/partial invoices allowed without a matching customer. */
  max_orphan_invoices: z.number().int().min(0).max(1_000_000).default(0),
  /** Invoices allowed with negative or over-amount balances. */
  max_bad_balances: z.number().int().min(0).max(1_000_000).default(0),
  /** How long an owner override stays active (cleared early by a fully clean run). */
  override_ttl_days: z.number().int().min(1).max(30).default(7),
});
export type DqThresholds = z.infer<typeof DqThresholdsSchema>;
export const DEFAULT_DQ_THRESHOLDS: DqThresholds = DqThresholdsSchema.parse({});

export async function getDqThresholds(d1: D1Database, companyId: string): Promise<DqThresholds> {
  const db = drizzle(d1);
  const [row] = await db
    .select({ dqConfigJson: companies.dqConfigJson })
    .from(companies)
    .where(eq(companies.id, companyId))
    .limit(1);
  if (!row?.dqConfigJson) return { ...DEFAULT_DQ_THRESHOLDS };
  try {
    const parsed = DqThresholdsSchema.safeParse(JSON.parse(row.dqConfigJson));
    return parsed.success ? parsed.data : { ...DEFAULT_DQ_THRESHOLDS };
  } catch {
    return { ...DEFAULT_DQ_THRESHOLDS };
  }
}

// ============================================================================
// Owner overrides
// ============================================================================

export interface DqOverrideInfo {
  id: string;
  run_id: string;
  reason: string;
  created_by: string;
  created_at: string;
  expires_at: string;
  accepted: Record<string, number>;
}

function parseNumericActual(actual: string): number {
  const n = Number.parseFloat(actual.replace('%', ''));
  return Number.isFinite(n) ? n : Number.POSITIVE_INFINITY;
}

function toOverrideInfo(row: typeof dqOverrides.$inferSelect): DqOverrideInfo {
  let accepted: Record<string, number> = {};
  try {
    accepted = JSON.parse(row.acceptedJson) as Record<string, number>;
  } catch {
    accepted = {};
  }
  return {
    id: row.id,
    run_id: row.runId,
    reason: row.reason,
    created_by: row.createdBy,
    created_at: row.createdAt,
    expires_at: row.expiresAt,
    accepted,
  };
}

export async function getActiveDqOverride(
  d1: D1Database,
  companyId: string,
  nowIso: string = new Date().toISOString(),
): Promise<DqOverrideInfo | null> {
  const db = drizzle(d1);
  const [row] = await db
    .select()
    .from(dqOverrides)
    .where(
      and(
        eq(dqOverrides.companyId, companyId),
        isNull(dqOverrides.clearedAt),
        gt(dqOverrides.expiresAt, nowIso),
      ),
    )
    .orderBy(desc(dqOverrides.createdAt))
    .limit(1);
  return row ? toOverrideInfo(row) : null;
}

export class DqOverrideError extends Error {
  constructor(
    public readonly code: 'NOT_FROZEN' | 'ALREADY_OVERRIDDEN',
    message: string,
  ) {
    super(message);
    this.name = 'DqOverrideError';
  }
}

/**
 * Owner acknowledges the latest tripped DQ run: its failing values are accepted, generation is
 * unfrozen, and later runs that are no worse are recorded as waived instead of freezing again.
 * Expires after `override_ttl_days`, is cleared by the first fully clean run, and can be revoked.
 */
export async function applyDqOverride(
  d1: D1Database,
  params: { companyId: string; userId: string; reason: string; nowIso?: string },
): Promise<DqOverrideInfo> {
  const nowIso = params.nowIso ?? new Date().toISOString();
  const db = drizzle(d1);
  const freeze = await getNativeDqFreezeState(d1, params.companyId, nowIso);
  if (!freeze.frozen || !freeze.run_id) {
    if (freeze.override && freeze.override.run_id === freeze.run_id) {
      throw new DqOverrideError('ALREADY_OVERRIDDEN', 'The latest DQ run is already overridden');
    }
    throw new DqOverrideError('NOT_FROZEN', 'Action generation is not frozen; there is nothing to override');
  }

  const failedChecks = await db
    .select({ checkName: dataChecks.checkName, actualValue: dataChecks.actualValue })
    .from(dataChecks)
    .where(
      and(
        eq(dataChecks.companyId, params.companyId),
        eq(dataChecks.runId, freeze.run_id),
        eq(dataChecks.passed, false),
      ),
    );
  const accepted: Record<string, number> = {};
  for (const ch of failedChecks) accepted[ch.checkName] = parseNumericActual(ch.actualValue);

  const thresholds = await getDqThresholds(d1, params.companyId);
  const expiresAt = new Date(Date.parse(nowIso) + thresholds.override_ttl_days * 86_400_000).toISOString();
  const row = {
    id: randomId('dqo'),
    companyId: params.companyId,
    runId: freeze.run_id,
    acceptedJson: JSON.stringify(accepted),
    reason: params.reason,
    createdBy: params.userId,
    createdAt: nowIso,
    expiresAt,
    clearedAt: null,
    clearedReason: null,
  };
  await db.insert(dqOverrides).values(row);
  await resolveAlerts(d1, params.companyId, 'dq_breaker_tripped', { nowIso });
  return toOverrideInfo(row);
}

export async function revokeDqOverride(
  d1: D1Database,
  companyId: string,
  overrideId: string,
  nowIso: string = new Date().toISOString(),
): Promise<boolean> {
  const res = await d1
    .prepare(
      `UPDATE dq_overrides SET cleared_at = ?1, cleared_reason = 'revoked'
       WHERE company_id = ?2 AND id = ?3 AND cleared_at IS NULL`,
    )
    .bind(nowIso, companyId, overrideId)
    .run();
  return Number(res.meta?.changes ?? 0) === 1;
}

// ============================================================================
// Freeze state
// ============================================================================

export interface DqFreezeState {
  frozen: boolean;
  run_id: string | null;
  failed_gates: string[];
  reason: string | null;
  checked_at: string | null;
  /** Active owner override, if any (covers the latest run when `frozen` is false despite a trip). */
  override: DqOverrideInfo | null;
}

/**
 * Returns whether native action generation is frozen: the most recent native DQ run tripped a
 * circuit breaker and no active owner override covers it. Re-running the gates on a clean ledger
 * (POST /ontology/dq-check, a CSV import, an accounting sync, POST /crm/compile, or the cron when
 * the ledger changed) lifts the freeze.
 */
export async function getNativeDqFreezeState(
  d1: D1Database,
  companyId: string,
  nowIso: string = new Date().toISOString(),
): Promise<DqFreezeState> {
  const db = drizzle(d1);
  const [[latest], override] = await Promise.all([
    db
      .select()
      .from(pipelineRuns)
      .where(
        and(
          eq(pipelineRuns.companyId, companyId),
          eq(pipelineRuns.transformVersion, NATIVE_DQ_TRANSFORM_VERSION),
        ),
      )
      .orderBy(desc(pipelineRuns.startedAt))
      .limit(1),
    getActiveDqOverride(d1, companyId, nowIso),
  ]);

  const checkedAt = latest?.finishedAt ?? latest?.startedAt ?? null;
  if (!latest || latest.status !== 'failed_checks') {
    return { frozen: false, run_id: latest?.id ?? null, failed_gates: [], reason: null, checked_at: checkedAt, override };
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

  const coveredByOverride = override?.run_id === latest.id;
  return {
    frozen: !coveredByOverride,
    run_id: latest.id,
    failed_gates: failed.map((f) => f.checkName),
    reason: coveredByOverride
      ? `Overridden by owner until ${override!.expires_at}: ${override!.reason}`
      : latest.errorMessage ?? 'DQ circuit breaker tripped',
    checked_at: checkedAt,
    override,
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
 * Evaluates native D1 Data-Quality Circuit Breakers (SPEC 03) against per-company thresholds:
 * 1. no_orphan_invoices — open/partial invoices without a real crm_customers row
 * 2. no_negative_balances — open_balance_pence < 0 or > amount_pence
 * 3. no_catastrophic_drop — customer/invoice counts vs the last accepted native run
 *
 * A failing check is *waived* when an active owner override accepted that check at an equal or
 * worse value. Writes pipeline_runs + data_checks rows, raises/resolves the owner alert, and
 * returns `passed: false` / `status: 'failed_checks'` when any un-waived gate fails so callers
 * freeze action generation.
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

  const [customers, invoices, priorRuns, thresholds, override] = await Promise.all([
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
    getDqThresholds(d1, params.companyId),
    getActiveDqOverride(d1, params.companyId, nowIso),
  ]);

  const customerIds = new Set(customers.map((c) => c.id));
  const currentCustomersCount = params.customersCount ?? customers.length;
  const currentInvoicesCount = params.invoicesCount ?? invoices.length;

  // Gate 1: no_orphan_invoices
  const orphanInvoices = invoices.filter(
    (inv) => (inv.status === 'open' || inv.status === 'partial') && !customerIds.has(inv.customerId),
  );
  const orphanCheck = {
    check_name: 'no_orphan_invoices',
    passed: orphanInvoices.length <= thresholds.max_orphan_invoices,
    actual_value: String(orphanInvoices.length),
    threshold: `<= ${thresholds.max_orphan_invoices}`,
    details: { sample_invoice_ids: orphanInvoices.slice(0, 5).map((i) => i.invoiceNumber) } as Record<string, unknown>,
  };

  // Gate 2: no_negative_balances
  const badBalanceInvoices = invoices.filter(
    (inv) =>
      inv.openBalancePence < 0 ||
      inv.amountPence < 0 ||
      (inv.status !== 'void' && inv.openBalancePence > inv.amountPence),
  );
  const balanceCheck = {
    check_name: 'no_negative_balances',
    passed: badBalanceInvoices.length <= thresholds.max_bad_balances,
    actual_value: String(badBalanceInvoices.length),
    threshold: `<= ${thresholds.max_bad_balances}`,
    details: { sample_invoice_ids: badBalanceInvoices.slice(0, 5).map((i) => i.invoiceNumber) } as Record<string, unknown>,
  };

  // Gate 3: no_catastrophic_drop (only once the prior accepted run was big enough to compare)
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

  const minRows = thresholds.drop_min_prior_rows;
  const customerDropRatio =
    priorCustomers >= minRows ? (priorCustomers - currentCustomersCount) / priorCustomers : 0;
  const invoiceDropRatio =
    priorInvoices >= minRows ? (priorInvoices - currentInvoicesCount) / priorInvoices : 0;
  const maxDropPct = Math.round(Math.max(0, customerDropRatio, invoiceDropRatio) * 100);

  const dropCheck = {
    check_name: 'no_catastrophic_drop',
    passed: maxDropPct <= thresholds.max_drop_pct,
    actual_value: `${maxDropPct}%`,
    threshold: `<= ${thresholds.max_drop_pct}%`,
    details: {
      prior_customers: priorCustomers,
      current_customers: currentCustomersCount,
      prior_invoices: priorInvoices,
      current_invoices: currentInvoicesCount,
    } as Record<string, unknown>,
  };

  const checks: DqCheckOutcome[] = [orphanCheck, balanceCheck, dropCheck].map((ch) => {
    const acceptedValue = override?.accepted[ch.check_name];
    const waived =
      !ch.passed && acceptedValue !== undefined && parseNumericActual(ch.actual_value) <= acceptedValue;
    return {
      ...ch,
      waived,
      details: waived ? { ...ch.details, waived_by_override: override!.id, accepted_value: acceptedValue } : ch.details,
    };
  });

  const failedGates = checks.filter((ch) => !ch.passed && !ch.waived).map((ch) => ch.check_name);
  const waivedGates = checks.filter((ch) => ch.waived).map((ch) => ch.check_name);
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
    errorMessage: !passed
      ? `DQ circuit breaker tripped: ${failedGates.join(', ')} — action generation frozen`
      : waivedGates.length > 0
        ? `Passed with owner override ${override!.id}: ${waivedGates.join(', ')} waived`
        : null,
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
      detailsJson: JSON.stringify({ ...ch.details, waived: ch.waived }),
      checkedAt: nowIso,
    });
  }

  if (passed) {
    await resolveAlerts(d1, params.companyId, 'dq_breaker_tripped', { nowIso });
    // A fully clean run (nothing even waived) means the override has done its job
    if (override && waivedGates.length === 0) {
      await d1
        .prepare(
          `UPDATE dq_overrides SET cleared_at = ?1, cleared_reason = 'clean_run'
           WHERE company_id = ?2 AND cleared_at IS NULL`,
        )
        .bind(nowIso, params.companyId)
        .run();
    }
  } else {
    const failedDetail = checks
      .filter((ch) => failedGates.includes(ch.check_name))
      .map((ch) => `${ch.check_name}: ${ch.actual_value} (limit ${ch.threshold})`)
      .join('; ');
    await raiseAlert(d1, {
      companyId: params.companyId,
      kind: 'dq_breaker_tripped',
      severity: 'critical',
      dedupeKey: `dq_breaker:${utcDay(nowIso)}`,
      title: 'Data-quality circuit breaker tripped — action generation frozen',
      detail: `Run ${runId} (${sourceLabel}) failed: ${failedDetail}. No new actions will be generated until the data is fixed and the checks re-run, or an owner overrides.`,
      resourceType: 'pipeline_run',
      resourceId: runId,
      nowIso,
    });
  }

  return {
    run_id: runId,
    passed,
    status,
    failed_gates: failedGates,
    waived_gates: waivedGates,
    override_id: waivedGates.length > 0 ? override!.id : null,
    checks,
  };
}
