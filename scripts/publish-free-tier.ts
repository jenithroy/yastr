import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { StorageConfig } from '../apps/engine/src/duckdb.js';
import { runPipeline } from '../apps/engine/src/pipeline.js';
import { getOntologyObjectProfile, listOntologyObjects } from '../apps/engine/src/query.js';
import {
  buildNorthSnapshot,
  buildThamesSnapshot,
  writeSnapshotToLocalDir,
} from '../apps/sync-agent/src/mock-generator.js';

function sqlLit(value: string | null | undefined): string {
  if (value === null || value === undefined) return 'NULL';
  return `'${String(value).replace(/'/g, "''")}'`;
}

async function generateCompanySql(
  storage: StorageConfig,
  companyId: string,
  runId: string,
  asOfDate: string,
): Promise<string[]> {
  const result = await runPipeline(storage, {
    company_id: companyId,
    run_id: runId,
    as_of_date: asOfDate,
    transform_version: '0.1.0',
    existing_crosswalk: [],
    crosswalk_redirects: [],
    trackable_actions: [],
  });

  if (result.status !== 'succeeded') {
    throw new Error(`Pipeline failed for ${companyId}/${runId}: ${result.error_message}`);
  }

  const now = new Date().toISOString();
  const lines: string[] = [];

  lines.push(
    `INSERT OR REPLACE INTO pipeline_runs (id, company_id, status, transform_version, raw_prefix, ont_prefix, row_counts_json, started_at, finished_at, error_message) VALUES (${sqlLit(result.run_id)}, ${sqlLit(companyId)}, 'succeeded', ${sqlLit(result.transform_version)}, ${sqlLit(result.raw_prefix)}, ${sqlLit(result.ont_prefix)}, ${sqlLit(JSON.stringify(result.row_counts))}, ${sqlLit(now)}, ${sqlLit(now)}, NULL);`,
  );

  for (let i = 0; i < result.checks.length; i++) {
    const chk = result.checks[i]!;
    const chkId = `chk_${runId}_${i + 1}`;
    lines.push(
      `INSERT OR REPLACE INTO data_checks (id, company_id, run_id, check_name, passed, actual_value, threshold, details_json, checked_at) VALUES (${sqlLit(chkId)}, ${sqlLit(companyId)}, ${sqlLit(runId)}, ${sqlLit(chk.check_name)}, ${chk.passed ? 1 : 0}, ${sqlLit(chk.actual_value)}, ${sqlLit(chk.threshold)}, '{}', ${sqlLit(now)});`,
    );
  }

  for (const entry of result.new_crosswalk_entries) {
    lines.push(
      `INSERT OR IGNORE INTO identity_crosswalk (company_id, source_system, entity_type, source_id, golden_id, match_key, first_seen_run_id, created_at) VALUES (${sqlLit(entry.company_id)}, ${sqlLit(entry.source_system)}, ${sqlLit(entry.entity_type)}, ${sqlLit(entry.source_id)}, ${sqlLit(entry.golden_id)}, ${sqlLit(entry.match_key)}, ${sqlLit(entry.first_seen_run_id)}, ${sqlLit(entry.created_at)});`,
    );
  }

  for (const act of result.generated_actions) {
    lines.push(
      `INSERT OR IGNORE INTO actions (id, company_id, playbook, action_type, subject_type, subject_id, subject_name, rep_code, title, impact_pence, urgency, status, evidence_json, draft_json, scheduled_for, run_id, created_at, updated_at) VALUES (${sqlLit(act.id)}, ${sqlLit(companyId)}, ${sqlLit(act.playbook)}, ${sqlLit(act.action_type)}, ${sqlLit(act.subject_type)}, ${sqlLit(act.subject_id)}, ${sqlLit(act.subject_name)}, ${sqlLit(act.rep_code)}, ${sqlLit(act.title)}, ${act.impact_pence}, ${sqlLit(act.urgency)}, 'open', ${sqlLit(JSON.stringify(act.evidence))}, ${sqlLit(JSON.stringify(act.draft))}, NULL, ${sqlLit(runId)}, ${sqlLit(now)}, ${sqlLit(now)});`,
    );
  }

  // Materialize Customer, Product, Invoice, and Order read snapshots for Free-Tier D1 serving
  const customers = await listOntologyObjects(storage, {
    company_id: companyId,
    run_id: runId,
    type: 'customer',
    limit: 200,
  });

  for (const cust of customers) {
    const id = String(cust.id);
    const profile = await getOntologyObjectProfile(storage, {
      company_id: companyId,
      run_id: runId,
      type: 'customer',
      id,
    });
    const searchText = `${String(cust.name ?? '')} ${String(cust.postcode ?? '')}`.toLowerCase();
    lines.push(
      `INSERT OR REPLACE INTO ont_object_snapshots (company_id, run_id, object_type, object_id, rep_code, search_text, summary_json, profile_json) VALUES (${sqlLit(companyId)}, ${sqlLit(runId)}, 'customer', ${sqlLit(id)}, ${sqlLit(String(cust.rep_code ?? ''))}, ${sqlLit(searchText)}, ${sqlLit(JSON.stringify(cust))}, ${sqlLit(JSON.stringify(profile))});`,
    );
  }

  const products = await listOntologyObjects(storage, {
    company_id: companyId,
    run_id: runId,
    type: 'product',
    limit: 200,
  });
  for (const prod of products) {
    const id = String(prod.id);
    const profile = await getOntologyObjectProfile(storage, {
      company_id: companyId,
      run_id: runId,
      type: 'product',
      id,
    });
    const searchText = `${String(prod.sku ?? '')} ${String(prod.description ?? '')}`.toLowerCase();
    lines.push(
      `INSERT OR REPLACE INTO ont_object_snapshots (company_id, run_id, object_type, object_id, rep_code, search_text, summary_json, profile_json) VALUES (${sqlLit(companyId)}, ${sqlLit(runId)}, 'product', ${sqlLit(id)}, NULL, ${sqlLit(searchText)}, ${sqlLit(JSON.stringify(prod))}, ${sqlLit(JSON.stringify(profile))});`,
    );
  }

  const invoices = await listOntologyObjects(storage, {
    company_id: companyId,
    run_id: runId,
    type: 'invoice',
    limit: 200,
  });
  for (const inv of invoices) {
    const id = String(inv.id);
    const searchText = `${String(inv.invoice_number ?? '')} ${String(inv.customer_name ?? '')}`.toLowerCase();
    lines.push(
      `INSERT OR REPLACE INTO ont_object_snapshots (company_id, run_id, object_type, object_id, rep_code, search_text, summary_json, profile_json) VALUES (${sqlLit(companyId)}, ${sqlLit(runId)}, 'invoice', ${sqlLit(id)}, ${sqlLit(String(inv.rep_code ?? ''))}, ${sqlLit(searchText)}, ${sqlLit(JSON.stringify(inv))}, NULL);`,
    );
  }

  const orders = await listOntologyObjects(storage, {
    company_id: companyId,
    run_id: runId,
    type: 'order',
    limit: 200,
  });
  for (const ord of orders) {
    const id = String(ord.id);
    const searchText = `${String(ord.order_number ?? '')} ${String(ord.customer_name ?? '')}`.toLowerCase();
    lines.push(
      `INSERT OR REPLACE INTO ont_object_snapshots (company_id, run_id, object_type, object_id, rep_code, search_text, summary_json, profile_json) VALUES (${sqlLit(companyId)}, ${sqlLit(runId)}, 'order', ${sqlLit(id)}, ${sqlLit(String(ord.rep_code ?? ''))}, ${sqlLit(searchText)}, ${sqlLit(JSON.stringify(ord))}, NULL);`,
    );
  }

  return lines;
}

const storageRoot = resolve(process.cwd(), '.local-r2');
const storage: StorageConfig = { mode: 'local', localRoot: storageRoot };

const thamesDay1 = buildThamesSnapshot('day_1');
writeSnapshotToLocalDir(storageRoot, 'comp_thames', 'run_thames_day1', thamesDay1.tables);

const northDay1 = buildNorthSnapshot();
writeSnapshotToLocalDir(storageRoot, 'comp_north', 'run_north_day1', northDay1.tables);

const sqlLines: string[] = [
  '-- Generated by native DuckDB (@yastr/engine) for Cloudflare Free-Tier D1 deployment',
  ...(await generateCompanySql(storage, 'comp_thames', 'run_thames_day1', thamesDay1.asOfDate)),
  ...(await generateCompanySql(storage, 'comp_north', 'run_north_day1', northDay1.asOfDate)),
];

const outDir = resolve(process.cwd(), 'apps/api/.tmp-sql');
mkdirSync(outDir, { recursive: true });
const outFile = resolve(outDir, 'free-tier-sync.local.sql');
writeFileSync(outFile, `${sqlLines.join('\n')}\n`, 'utf8');
console.log(`Generated ${sqlLines.length} SQL statements -> ${outFile}`);
