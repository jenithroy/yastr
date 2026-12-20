import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveCustomerCrosswalk, toResolutionInputs, type StagedAccountRow } from './crosswalk.js';
import {
  assertSafeIdentifier,
  getZonePath,
  openDuckDB,
  queryAll,
  type StorageConfig,
} from './duckdb.js';
import { runDormantAccountsPlaybook } from './playbooks/dormant-accounts.js';
import { trackActionOutcomes } from './playbooks/outcomes.js';
import { runOverdueInvoicesPlaybook } from './playbooks/overdue-invoices.js';
import type { DataCheckResult, PipelineRunRequest, PipelineRunResult } from './types.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SQL_DIR = resolve(__dirname, '../sql');

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function loadSql(relPath: string, vars: Record<string, string>): string {
  let sql = readFileSync(resolve(SQL_DIR, relPath), 'utf8');
  for (const [key, val] of Object.entries(vars)) {
    sql = sql.replaceAll(`{{${key}}}`, val);
  }
  return sql;
}

function sqlLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

export async function runPipeline(
  storage: StorageConfig,
  req: PipelineRunRequest,
): Promise<PipelineRunResult> {
  const companyId = assertSafeIdentifier('company_id', req.company_id);
  const runId = assertSafeIdentifier('run_id', req.run_id);
  if (!ISO_DATE_RE.test(req.as_of_date)) {
    throw new Error(`Invalid as_of_date: "${req.as_of_date}"`);
  }
  const transformVersion = req.transform_version ?? '0.1.0';

  const rawDir = getZonePath(storage, companyId, 'raw', runId);
  const stagingDir = getZonePath(storage, companyId, 'staging', runId);
  const ontDir = getZonePath(storage, companyId, 'ont', runId);

  const db = await openDuckDB(storage);
  try {
    const { conn } = db;

    // 1. raw -> staging
    const stagingSql = loadSql('staging/001_staging.sql', {
      RAW_DIR: rawDir,
      STAGING_DIR: stagingDir,
    });
    await conn.run(stagingSql);

    // 2. Data quality checks (halt before ontology / playbooks if any fail)
    const checksSql = loadSql('checks/001_quality_checks.sql', {});
    const rawChecks = await queryAll<{
      check_name: string;
      passed: boolean;
      actual_value: string;
      threshold: string;
    }>(conn, checksSql);

    const checks: DataCheckResult[] = rawChecks.map((c) => ({
      check_name: c.check_name,
      passed: Boolean(c.passed),
      actual_value: String(c.actual_value),
      threshold: String(c.threshold),
      details: {},
    }));

    const failedChecks = checks.filter((c) => !c.passed);
    if (failedChecks.length > 0) {
      return {
        run_id: runId,
        company_id: companyId,
        status: 'failed_checks',
        transform_version: transformVersion,
        raw_prefix: `${companyId}/raw/${runId}`,
        ont_prefix: null,
        as_of_date: req.as_of_date,
        checks,
        new_crosswalk_entries: [],
        row_counts: {},
        generated_actions: [],
        detected_outcomes: [],
        resolved_action_ids: [],
        error_message: `Data quality check(s) failed: ${failedChecks.map((c) => c.check_name).join(', ')}`,
      };
    }

    // 3. Resolve deterministic identity crosswalk against immutable D1 crosswalk
    // match_key is computed with the shared @yastr/ontology rule (not SQL) so the engine and the
    // Worker API (accounting sync, CSV) converge on the same golden_id for the same customer.
    const stagedAccounts = toResolutionInputs(
      await queryAll<StagedAccountRow>(
        conn,
        'SELECT source_system, source_id, customer_name, postcode FROM stg_accounts',
      ),
    );

    const resolution = await resolveCustomerCrosswalk(
      companyId,
      runId,
      stagedAccounts,
      req.existing_crosswalk,
      req.crosswalk_redirects,
    );

    await conn.run(`
      CREATE OR REPLACE TEMP TABLE crosswalk_resolved (
        source_system VARCHAR,
        source_id VARCHAR,
        golden_id VARCHAR,
        match_key VARCHAR
      );
    `);

    if (resolution.resolvedRows.length > 0) {
      const valuesSql = resolution.resolvedRows
        .map(
          (r) =>
            `(${sqlLiteral(r.source_system)}, ${sqlLiteral(r.source_id)}, ${sqlLiteral(r.golden_id)}, ${sqlLiteral(r.match_key)})`,
        )
        .join(',\n');
      await conn.run(`INSERT INTO crosswalk_resolved VALUES ${valuesSql};`);
    }

    // 4. staging + crosswalk_resolved -> ont (objects & all 9 derived functions)
    const ontSql = loadSql('ont/001_ontology.sql', {
      COMPANY_ID: companyId,
      AS_OF_DATE: req.as_of_date,
      ONT_DIR: ontDir,
    });
    await conn.run(ontSql);

    // Collect row counts for pipeline observability
    const countTables = [
      'ont_customers',
      'ont_accounts',
      'ont_contacts',
      'ont_reps',
      'ont_products',
      'ont_suppliers',
      'ont_orders',
      'ont_order_lines',
      'ont_invoices',
      'ont_payments',
    ];
    const rowCounts: Record<string, number> = {};
    for (const tbl of countTables) {
      const [row] = await queryAll<{ cnt: number }>(conn, `SELECT COUNT(*) AS cnt FROM ${tbl}`);
      rowCounts[tbl.replace('ont_', '')] = row?.cnt ?? 0;
    }

    // 5. Run deterministic playbooks
    const overdueActions = await runOverdueInvoicesPlaybook(conn, companyId, runId, req.as_of_date);
    const dormantActions = await runDormantAccountsPlaybook(conn, companyId, runId);
    const generatedActions = [...overdueActions, ...dormantActions];

    // 6. Track post-action outcomes (paid invoices, reorders -> £ recovered)
    const { outcomes, resolvedActionIds } = await trackActionOutcomes(
      conn,
      runId,
      req.trackable_actions,
    );

    return {
      run_id: runId,
      company_id: companyId,
      status: 'succeeded',
      transform_version: transformVersion,
      raw_prefix: `${companyId}/raw/${runId}`,
      ont_prefix: `${companyId}/ont/${runId}`,
      as_of_date: req.as_of_date,
      checks,
      new_crosswalk_entries: resolution.newEntries,
      row_counts: rowCounts,
      generated_actions: generatedActions,
      detected_outcomes: outcomes,
      resolved_action_ids: resolvedActionIds,
      error_message: null,
    };
  } catch (err) {
    return {
      run_id: runId,
      company_id: companyId,
      status: 'failed',
      transform_version: transformVersion,
      raw_prefix: `${companyId}/raw/${runId}`,
      ont_prefix: null,
      as_of_date: req.as_of_date,
      checks: [],
      new_crosswalk_entries: [],
      row_counts: {},
      generated_actions: [],
      detected_outcomes: [],
      resolved_action_ids: [],
      error_message: err instanceof Error ? err.message : String(err),
    };
  } finally {
    db.close();
  }
}
