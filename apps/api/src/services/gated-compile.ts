import { and, desc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { companies, pipelineRuns } from '../db/schema.js';
import { NATIVE_DQ_TRANSFORM_VERSION, runNativeDqGates, type DqGateResult } from './dq-gates.js';
import { compileNativePlaybooks, type NativeCompileSummary } from './native-compiler.js';

/**
 * Runs the SPEC 03 DQ circuit breakers against the native ledger, then compiles playbooks.
 * Use after any bulk data change (CSV import, manual recompile). If a gate trips, the compiler
 * sees the freshly written failed_checks run and returns a frozen summary without writing actions.
 */
export async function runGatedNativeCompile(
  d1: D1Database,
  companyId: string,
  asOfDate: string,
  options: { sourceLabel: string },
): Promise<{ dq: DqGateResult; compile: NativeCompileSummary }> {
  const dq = await runNativeDqGates(d1, { companyId, sourceLabel: options.sourceLabel });
  const compile = await compileNativePlaybooks(d1, companyId, asOfDate);
  return { dq, compile };
}

export function summarizeDqGates(dq: DqGateResult) {
  return {
    run_id: dq.run_id,
    passed: dq.passed,
    status: dq.status,
    failed_gates: dq.failed_gates,
    waived_gates: dq.waived_gates,
  };
}

/**
 * Latest write to the native ledger (customers, invoices, payments, orders) for a company.
 * Hard deletes are not visible here; the only native hard delete (identity merge) also bumps the
 * surviving customer's updated_at.
 */
export async function getLedgerChangedAt(d1: D1Database, companyId: string): Promise<string | null> {
  const row = await d1
    .prepare(
      `SELECT MAX(ts) AS changed_at FROM (
         SELECT MAX(updated_at) AS ts FROM crm_invoices WHERE company_id = ?1
         UNION ALL SELECT MAX(updated_at) FROM crm_customers WHERE company_id = ?1
         UNION ALL SELECT MAX(created_at) FROM crm_payments WHERE company_id = ?1
         UNION ALL SELECT MAX(created_at) FROM crm_orders WHERE company_id = ?1
         UNION ALL SELECT MAX(updated_at) FROM crm_products WHERE company_id = ?1
         UNION ALL SELECT MAX(updated_at) FROM crm_suppliers WHERE company_id = ?1
       )`,
    )
    .bind(companyId)
    .first<{ changed_at: string | null }>();
  return row?.changed_at ?? null;
}

export interface CronCompileSummary {
  companies_compiled: number;
  gates_run: number;
  companies_frozen: string[];
  overdue_actions_upserted: number;
  overdue_actions_updated: number;
  dormant_actions_upserted: number;
  dormant_actions_updated: number;
  resolved_actions: number;
}

/**
 * Cron: for each company, re-runs the DQ gates only when the ledger changed since the last native
 * DQ run (so one-off writes such as a single invoice or payment are still gated, without writing a
 * pipeline run every 15 minutes), then compiles. The compiler enforces the freeze either way.
 */
export async function compileAllCompaniesWithLedgerGates(
  d1: D1Database,
  asOfDate: string = new Date().toISOString().slice(0, 10),
): Promise<CronCompileSummary> {
  const db = drizzle(d1);
  const allCompanies = await db.select({ id: companies.id }).from(companies);
  const summary: CronCompileSummary = {
    companies_compiled: 0,
    gates_run: 0,
    companies_frozen: [],
    overdue_actions_upserted: 0,
    overdue_actions_updated: 0,
    dormant_actions_upserted: 0,
    dormant_actions_updated: 0,
    resolved_actions: 0,
  };

  for (const comp of allCompanies) {
    const [[lastGate], changedAt] = await Promise.all([
      db
        .select({ startedAt: pipelineRuns.startedAt })
        .from(pipelineRuns)
        .where(
          and(eq(pipelineRuns.companyId, comp.id), eq(pipelineRuns.transformVersion, NATIVE_DQ_TRANSFORM_VERSION)),
        )
        .orderBy(desc(pipelineRuns.startedAt))
        .limit(1),
      getLedgerChangedAt(d1, comp.id),
    ]);

    if (changedAt && (!lastGate || changedAt > lastGate.startedAt)) {
      await runNativeDqGates(d1, { companyId: comp.id, sourceLabel: 'cron_ledger_change' });
      summary.gates_run++;
    }

    const res = await compileNativePlaybooks(d1, comp.id, asOfDate);
    summary.companies_compiled++;
    if (res.frozen) summary.companies_frozen.push(comp.id);
    summary.overdue_actions_upserted += res.overdue_actions_upserted;
    summary.overdue_actions_updated += res.overdue_actions_updated;
    summary.dormant_actions_upserted += res.dormant_actions_upserted;
    summary.dormant_actions_updated += res.dormant_actions_updated;
    summary.resolved_actions += res.resolved_actions;
  }

  return summary;
}
