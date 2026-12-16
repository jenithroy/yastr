import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildNorthSnapshot,
  buildThamesSnapshot,
  writeSnapshotToLocalDir,
} from '../../sync-agent/src/mock-generator.js';
import type { StorageConfig } from '../src/duckdb.js';
import { runPipeline } from '../src/pipeline.js';
import { getOntologyObjectProfile, listOntologyObjects } from '../src/query.js';
import type { CrosswalkEntry, TrackableAction } from '../src/types.js';

describe('Milestone 2: DuckDB Engine, Crosswalk, Playbooks & Outcome Tracking', () => {
  let tempRoot: string;
  let storage: StorageConfig;
  let day1Crosswalk: CrosswalkEntry[] = [];
  let oakwoodGoldenId = '';
  let berkshireGoldenId = '';
  let windsorGoldenId = '';
  let oakwoodOverdueActionId = '';
  let windsorDormantActionId = '';
  let oakwoodEvidence: TrackableAction['evidence'] = [];
  let windsorEvidence: TrackableAction['evidence'] = [];

  beforeAll(() => {
    tempRoot = mkdtempSync(join(tmpdir(), 'yastr-m2-'));
    storage = { mode: 'local', localRoot: tempRoot };
  });

  afterAll(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });

  it('runs day_1 raw -> staging -> checks -> crosswalk -> ont -> playbooks end-to-end', async () => {
    const snap = buildThamesSnapshot('day_1');
    writeSnapshotToLocalDir(tempRoot, 'comp_thames', 'run_day1', snap.tables);

    const result = await runPipeline(storage, {
      company_id: 'comp_thames',
      run_id: 'run_day1',
      as_of_date: snap.asOfDate,
      existing_crosswalk: [],
      crosswalk_redirects: [],
      trackable_actions: [],
    });

    expect(result.status).toBe('succeeded');
    expect(result.error_message).toBeNull();
    expect(result.checks.length).toBe(8);
    expect(result.checks.every((c) => c.passed)).toBe(true);

    // 14 raw accounts collapse deterministically into 12 golden customers
    expect(result.row_counts.accounts).toBe(14);
    expect(result.row_counts.customers).toBe(12);
    expect(result.new_crosswalk_entries.length).toBe(14);

    day1Crosswalk = result.new_crosswalk_entries;

    // Verify duplicate accounts share the exact same golden_id
    const sageOak = day1Crosswalk.find((e) => e.source_id === 'SAGE-1042');
    const csvOak = day1Crosswalk.find((e) => e.source_id === 'CSV-OAK01');
    expect(sageOak?.golden_id).toBeDefined();
    expect(sageOak?.golden_id).toBe(csvOak?.golden_id);
    oakwoodGoldenId = sageOak!.golden_id;

    const sageBerk = day1Crosswalk.find((e) => e.source_id === 'SAGE-2019');
    const csvBerk = day1Crosswalk.find((e) => e.source_id === 'CSV-BERK02');
    expect(sageBerk?.golden_id).toBe(csvBerk?.golden_id);
    berkshireGoldenId = sageBerk!.golden_id;

    const sageWindsor = day1Crosswalk.find((e) => e.source_id === 'SAGE-1044');
    windsorGoldenId = sageWindsor!.golden_id;

    // Playbook 1: Overdue invoices (4 customers)
    const overdue = result.generated_actions.filter((a) => a.playbook === 'overdue_invoices');
    expect(overdue).toHaveLength(4);
    const oakwoodAction = overdue.find((a) => a.subject_id === oakwoodGoldenId);
    expect(oakwoodAction).toBeDefined();
    // Combines £2,850 (sage50) + £1,400 (legacy_csv) = £4,250.00
    expect(oakwoodAction!.impact_pence).toBe(425000);
    expect(oakwoodAction!.urgency).toBe('high');
    expect(oakwoodAction!.evidence).toHaveLength(2);
    expect(oakwoodAction!.draft.to).toBe('accounts@oakwoodbuilders.example');
    oakwoodOverdueActionId = oakwoodAction!.id;
    oakwoodEvidence = oakwoodAction!.evidence;

    // Playbook 2: Dormant accounts (3 customers)
    const dormant = result.generated_actions.filter((a) => a.playbook === 'dormant_accounts');
    expect(dormant).toHaveLength(3);
    const windsorAction = dormant.find((a) => a.subject_id === windsorGoldenId);
    expect(windsorAction).toBeDefined();
    expect(windsorAction!.urgency).toBe('high');
    expect(windsorAction!.impact_pence).toBeGreaterThan(150000);
    expect(windsorAction!.draft.to).toBe('purchasing@windsorconstruction.example');
    windsorDormantActionId = windsorAction!.id;
    windsorEvidence = windsorAction!.evidence;
  });

  it('is idempotent on re-run and keeps minted golden_ids immutable', async () => {
    const snap = buildThamesSnapshot('day_1');
    writeSnapshotToLocalDir(tempRoot, 'comp_thames', 'run_day1_retry', snap.tables);

    const rerun = await runPipeline(storage, {
      company_id: 'comp_thames',
      run_id: 'run_day1_retry',
      as_of_date: snap.asOfDate,
      existing_crosswalk: day1Crosswalk,
      crosswalk_redirects: [],
      trackable_actions: [],
    });

    expect(rerun.status).toBe('succeeded');
    expect(rerun.new_crosswalk_entries).toHaveLength(0);
    expect(rerun.generated_actions.find((a) => a.subject_id === oakwoodGoldenId)?.id).toBe(
      oakwoodOverdueActionId,
    );
  });

  it('halts pipeline before generating actions if a data quality check fails', async () => {
    const badSnap = buildThamesSnapshot('day_1');
    // Corrupt one invoice with a negative open_balance
    badSnap.tables.invoices[0]!.open_balance = -500;
    writeSnapshotToLocalDir(tempRoot, 'comp_thames', 'run_bad_dq', badSnap.tables);

    const failed = await runPipeline(storage, {
      company_id: 'comp_thames',
      run_id: 'run_bad_dq',
      as_of_date: badSnap.asOfDate,
      existing_crosswalk: day1Crosswalk,
      crosswalk_redirects: [],
      trackable_actions: [],
    });

    expect(failed.status).toBe('failed_checks');
    expect(failed.ont_prefix).toBeNull();
    expect(failed.generated_actions).toHaveLength(0);
    const openBalCheck = failed.checks.find((c) => c.check_name === 'non_negative_invoice_open_balance');
    expect(openBalCheck?.passed).toBe(false);
  });

  it('enforces rep_code row filtering and company isolation in OLAP Parquet queries', async () => {
    const repACustomers = await listOntologyObjects(storage, {
      company_id: 'comp_thames',
      run_id: 'run_day1',
      type: 'customer',
      rep_code: 'REP_A',
    });
    expect(repACustomers).toHaveLength(6);
    expect(repACustomers.every((c) => c.rep_code === 'REP_A')).toBe(true);

    // REP_A cannot read REP_B customer profile (Berkshire Electrical)
    const blockedProfile = await getOntologyObjectProfile(storage, {
      company_id: 'comp_thames',
      run_id: 'run_day1',
      type: 'customer',
      id: berkshireGoldenId,
      rep_code: 'REP_A',
    });
    expect(blockedProfile).toBeNull();

    // REP_A CAN read Oakwood profile and sees both contributing ERP sources
    const oakProfile = await getOntologyObjectProfile(storage, {
      company_id: 'comp_thames',
      run_id: 'run_day1',
      type: 'customer',
      id: oakwoodGoldenId,
      rep_code: 'REP_A',
    });
    expect(oakProfile).not.toBeNull();
    const linked = oakProfile!.linked as { accounts: unknown[]; invoices: unknown[] };
    expect(linked.accounts).toHaveLength(2);
    expect(linked.invoices).toHaveLength(2);

    // Secondary tenant (comp_north) builds independently with zero overlap
    const northSnap = buildNorthSnapshot();
    writeSnapshotToLocalDir(tempRoot, 'comp_north', 'run_north_day1', northSnap.tables);
    const northResult = await runPipeline(storage, {
      company_id: 'comp_north',
      run_id: 'run_north_day1',
      as_of_date: northSnap.asOfDate,
      existing_crosswalk: [],
      crosswalk_redirects: [],
      trackable_actions: [],
    });
    expect(northResult.status).toBe('succeeded');
    expect(northResult.row_counts.customers).toBe(2);
  });

  it('tracks £ recovered on day_2 sync when chased invoice is paid and dormant customer reorders', async () => {
    const day2Snap = buildThamesSnapshot('day_2');
    writeSnapshotToLocalDir(tempRoot, 'comp_thames', 'run_day2', day2Snap.tables);

    const trackable: TrackableAction[] = [
      {
        id: oakwoodOverdueActionId,
        playbook: 'overdue_invoices',
        subject_id: oakwoodGoldenId,
        status: 'done',
        approved_at: '2026-12-16T10:00:00.000Z',
        evidence: oakwoodEvidence,
        already_recovered_pence: 0,
        already_recorded_keys: [],
      },
      {
        id: windsorDormantActionId,
        playbook: 'dormant_accounts',
        subject_id: windsorGoldenId,
        status: 'done',
        approved_at: '2026-12-16T10:30:00.000Z',
        evidence: windsorEvidence,
        already_recovered_pence: 0,
        already_recorded_keys: [],
      },
    ];

    const day2 = await runPipeline(storage, {
      company_id: 'comp_thames',
      run_id: 'run_day2',
      as_of_date: day2Snap.asOfDate,
      existing_crosswalk: day1Crosswalk,
      crosswalk_redirects: [],
      trackable_actions: trackable,
    });

    expect(day2.status).toBe('succeeded');
    expect(day2.detected_outcomes).toHaveLength(2);

    const paidOutcome = day2.detected_outcomes.find((o) => o.outcome_type === 'invoice_paid');
    expect(paidOutcome?.action_id).toBe(oakwoodOverdueActionId);
    expect(paidOutcome?.recovered_pence).toBe(425000); // £4,250.00 recovered!

    const reorderOutcome = day2.detected_outcomes.find((o) => o.outcome_type === 'customer_reordered');
    expect(reorderOutcome?.action_id).toBe(windsorDormantActionId);
    expect(reorderOutcome?.recovered_pence).toBe(310000); // £3,100.00 recovered!

    expect(day2.resolved_action_ids).toContain(oakwoodOverdueActionId);
    expect(day2.resolved_action_ids).toContain(windsorDormantActionId);
  });
});
