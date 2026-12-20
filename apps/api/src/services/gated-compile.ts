import { runNativeDqGates, type DqGateResult } from './dq-gates.js';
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
  };
}
