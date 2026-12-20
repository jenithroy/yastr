import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import type { DatabaseSync } from 'node:sqlite';
import { buildCustomerMatchKey, mintGoldenCustomerId } from '@yastr/ontology';
import { createApp } from '../src/app.js';
import { generateSeedSql } from '../src/db/seed.js';
import type { Env } from '../src/env.js';
import { resolveGoldenCustomerId } from '../src/services/dq-gates.js';
import { compileAllCompaniesNativePlaybooks } from '../src/services/native-compiler.js';
import { createSqliteD1Shim, loadDrizzleMigrationsSql } from './d1-shim.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const migrationSql = loadDrizzleMigrationsSql(resolve(__dirname, '../drizzle'));
const app = createApp();

interface Harness {
  env: Env;
  raw: DatabaseSync;
  ownerCookie: string;
}

let ipCounter = 10;

async function setupHarness(): Promise<Harness> {
  const seedSql = await generateSeedSql();
  const shim = createSqliteD1Shim(migrationSql);
  shim.raw.exec(seedSql);
  const env: Env = {
    DB: shim.db,
    APP_VERSION: '0.1.0-test',
    EMAIL_MODE: 'dry_run',
    DAILY_EMAIL_LIMIT: '50',
    SESSION_COOKIE_SECURE: 'false',
  };
  const res = await app.request(
    '/api/v1/auth/login',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': `198.51.100.${ipCounter++}` },
      body: JSON.stringify({ email: 'owner@thames.test', password: 'yastr-dev-password' }),
    },
    env,
  );
  if (res.status !== 200) throw new Error(`Login failed: ${res.status} ${await res.text()}`);
  return { env, raw: shim.raw, ownerCookie: res.headers.get('set-cookie')!.split(';')[0]! };
}

async function call<T = Record<string, unknown>>(
  h: Harness,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<{ status: number; data: T }> {
  const res = await app.request(
    `/api/v1${path}`,
    {
      method: init.method ?? 'GET',
      headers: { 'content-type': 'application/json', cookie: h.ownerCookie },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    },
    h.env,
  );
  const json = (await res.json()) as { data?: T } & T;
  return { status: res.status, data: (json.data ?? json) as T };
}

async function createAccount(h: Harness, body: Record<string, unknown>): Promise<string> {
  const res = await call<{ id: string }>(h, '/crm/accounts', { method: 'POST', body });
  expect(res.status).toBe(201);
  return res.data.id;
}

function countActions(h: Harness): number {
  return Number((h.raw.prepare('SELECT COUNT(*) AS n FROM actions').get() as { n: number }).n);
}

describe('DQ circuit breaker is enforced on every compile path', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await setupHarness();
  });

  it('freezes invoice-create, manual compile, CSV import and cron, then unfreezes on a clean re-check', async () => {
    const custId = await createAccount(h, { name: 'Freeze Test Ltd', postcode: 'RG1 1AA' });

    // Corrupt the ledger: orphan invoice with a negative balance
    h.raw.exec(
      `INSERT INTO crm_invoices (id, company_id, customer_id, order_id, invoice_number, invoice_date, due_date, amount_pence, open_balance_pence, status, created_at, updated_at)
       VALUES ('inv_corrupt', 'comp_thames', 'ghost_customer', NULL, 'BAD-1', '2026-10-01', '2026-10-15', 10000, -500, 'open', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z')`,
    );
    const tripped = await call<{ passed: boolean }>(h, '/ontology/dq-check', { method: 'POST' });
    expect(tripped.data.passed).toBe(false);
    const actionsBefore = countActions(h);

    // 1. Single invoice create: stored, but no action generated while frozen
    const inv = await call<{ generated_action_id: string | null }>(h, `/crm/accounts/${custId}/invoices`, {
      method: 'POST',
      body: { invoice_number: 'FRZ-1', invoice_date: '2026-10-01', due_date: '2026-11-01', amount_gbp: 1200 },
    });
    expect(inv.status).toBe(201);
    expect(inv.data.generated_action_id).toBeNull();

    // 2. Manual compile re-runs the gates and stays frozen
    const compile = await call<{ frozen: boolean; overdue_actions_upserted: number; dq_gates: { passed: boolean } }>(
      h,
      '/crm/compile',
      { method: 'POST', body: {} },
    );
    expect(compile.data.frozen).toBe(true);
    expect(compile.data.dq_gates.passed).toBe(false);
    expect(compile.data.overdue_actions_upserted).toBe(0);

    // Dry run still previews what would be generated, flagged as frozen
    const preview = await call<{ frozen: boolean; overdue_actions_upserted: number }>(h, '/crm/compile', {
      method: 'POST',
      body: { dry_run: true },
    });
    expect(preview.data.frozen).toBe(true);
    expect(preview.data.overdue_actions_upserted).toBeGreaterThanOrEqual(1);

    // 3. CSV import gates before compiling
    const csv = await call<{ compile: { frozen: boolean }; dq_gates: { passed: boolean } }>(h, '/crm/imports/invoices', {
      method: 'POST',
      body: {
        rows: [
          { customer_name: 'Freeze Test Ltd', invoice_number: 'FRZ-CSV-1', invoice_date: '2026-10-01', due_date: '2026-11-01', amount_gbp: 800 },
        ],
      },
    });
    expect(csv.status).toBe(201);
    expect(csv.data.dq_gates.passed).toBe(false);
    expect(csv.data.compile.frozen).toBe(true);

    // 4. Cron compile honours the freeze
    const cron = await compileAllCompaniesNativePlaybooks(h.env.DB);
    expect(cron.companies_frozen).toContain('comp_thames');

    expect(countActions(h)).toBe(actionsBefore);

    // Pulse surfaces the freeze on the pipeline
    const pulse = await call<{
      compiler_pipeline: { frozen: boolean; stages: Array<{ id: string; status: string; metric: string }> };
    }>(h, '/brain/pulse');
    expect(pulse.data.compiler_pipeline.frozen).toBe(true);
    const playbookStage = pulse.data.compiler_pipeline.stages.find((s) => s.id === 'playbooks')!;
    expect(playbookStage.status).toBe('error');
    expect(playbookStage.metric).toContain('Frozen');

    // Fix the data and recompile: gates pass, freeze lifts, the held-back actions appear
    h.raw.exec(`DELETE FROM crm_invoices WHERE id = 'inv_corrupt'`);
    const unfrozen = await call<{ frozen: boolean; overdue_actions_upserted: number; dq_gates: { passed: boolean } }>(
      h,
      '/crm/compile',
      { method: 'POST', body: {} },
    );
    expect(unfrozen.data.dq_gates.passed).toBe(true);
    expect(unfrozen.data.frozen).toBe(false);
    expect(unfrozen.data.overdue_actions_upserted).toBeGreaterThanOrEqual(2);
  });

  it('rejects invoices for customers that do not exist (no new orphans)', async () => {
    const res = await call(h, '/crm/accounts/ghost_customer/invoices', {
      method: 'POST',
      body: { invoice_date: '2026-10-01', due_date: '2026-11-01', amount_gbp: 100 },
    });
    expect(res.status).toBe(404);
  });
});

describe('identity merge is atomic, safe, and keeps one live dormant action', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await setupHarness();
  });

  it('merges with survivorship, supersedes duplicate dormant actions, and stays idempotent', async () => {
    const target = await createAccount(h, { name: 'Kennet Fixings Ltd' });
    const dup = await createAccount(h, { name: 'Kennet Fixngs', postcode: 'RG7 4AB', credit_limit_gbp: 5000 });

    // Duplicate has an old order -> dormant action under the duplicate's id
    const order = await call(h, `/crm/accounts/${dup}/orders`, {
      method: 'POST',
      body: { order_date: '2026-06-01', total_gbp: 900 },
    });
    expect(order.status).toBe(201);
    await call(h, '/crm/compile', { method: 'POST', body: {} });
    const dupDormant = h.raw
      .prepare(`SELECT id FROM actions WHERE subject_id = ? AND playbook = 'dormant_accounts' AND status = 'open'`)
      .all(dup) as Array<{ id: string }>;
    expect(dupDormant).toHaveLength(1);

    // Fuzzy detection catches the typo
    const cw = await call<{ duplicate_candidates: Array<{ score: number; customers: Array<{ id: string }> }> }>(
      h,
      '/ontology/crosswalk',
    );
    const pair = cw.data.duplicate_candidates.find((p) => p.customers.some((c) => c.id === dup));
    expect(pair).toBeDefined();
    expect(pair!.score).toBeGreaterThanOrEqual(0.75);
    expect(pair!.customers[0]!.id).toBe(target);

    const merge = await call<{ relinked: { orders: number; superseded_dormant_actions: number } }>(h, '/ontology/merge', {
      method: 'POST',
      body: { from_golden_id: dup, to_golden_id: target, reason: 'Typo duplicate' },
    });
    expect(merge.status).toBe(201);
    expect(merge.data.relinked.orders).toBe(1);
    expect(merge.data.relinked.superseded_dormant_actions).toBe(1);

    // Survivorship: target kept, gaps filled from the duplicate
    const survivor = h.raw
      .prepare(`SELECT postcode, credit_limit_pence FROM crm_customers WHERE id = ?`)
      .get(target) as { postcode: string; credit_limit_pence: number };
    expect(survivor.postcode).toBe('RG7 4AB');
    expect(survivor.credit_limit_pence).toBe(500000);
    expect(h.raw.prepare(`SELECT id FROM crm_customers WHERE id = ?`).get(dup)).toBeUndefined();

    // Recompile twice: exactly one live dormant action for the merged customer
    await call(h, '/crm/compile', { method: 'POST', body: {} });
    await call(h, '/crm/compile', { method: 'POST', body: {} });
    const live = h.raw
      .prepare(
        `SELECT id FROM actions WHERE subject_id = ? AND playbook = 'dormant_accounts' AND status IN ('open', 'scheduled', 'approved')`,
      )
      .all(target) as Array<{ id: string }>;
    expect(live).toHaveLength(1);

    // Redirect graph stays a forest
    const again = await call<{ error: string }>(h, '/ontology/merge', {
      method: 'POST',
      body: { from_golden_id: dup, to_golden_id: target, reason: 'Repeat' },
    });
    expect(again.status).toBe(409);

    const other = await createAccount(h, { name: 'Unrelated Co' });
    const intoMerged = await call<{ canonical_id: string }>(h, '/ontology/merge', {
      method: 'POST',
      body: { from_golden_id: other, to_golden_id: dup, reason: 'Into a merged id' },
    });
    expect(intoMerged.status).toBe(409);
    expect(intoMerged.data.canonical_id).toBe(target);

    const unknown = await call(h, '/ontology/merge', {
      method: 'POST',
      body: { from_golden_id: 'cust_does_not_exist', to_golden_id: target, reason: 'Nope' },
    });
    expect(unknown.status).toBe(404);
  });

  it('keeps a dispute pause from either record', async () => {
    const target = await createAccount(h, { name: 'Loddon Plumbing' });
    const dup = await createAccount(h, { name: 'Loddon Plumbing Ltd' });
    await call(h, `/crm/accounts/${dup}/dispute`, {
      method: 'PATCH',
      body: { dispute_paused: true, dispute_reason: 'Short delivery' },
    });
    const merge = await call(h, '/ontology/merge', {
      method: 'POST',
      body: { from_golden_id: dup, to_golden_id: target, reason: 'Duplicate' },
    });
    expect(merge.status).toBe(201);
    const row = h.raw
      .prepare(`SELECT dispute_paused, dispute_reason FROM crm_customers WHERE id = ?`)
      .get(target) as { dispute_paused: number; dispute_reason: string };
    expect(row.dispute_paused).toBe(1);
    expect(row.dispute_reason).toBe('Short delivery');
  });

  it('rolls back every change when any statement in the merge fails', async () => {
    const target = await createAccount(h, { name: 'Pang Valley Supplies' });
    const dup = await createAccount(h, { name: 'Pang Valley Supplies Ltd' });
    const inv = await call<{ id: string }>(h, `/crm/accounts/${dup}/invoices`, {
      method: 'POST',
      body: { invoice_date: '2026-12-01', due_date: '2027-01-01', amount_gbp: 300 },
    });

    // Force a mid-batch failure (notes relink) after earlier statements have run
    h.raw.exec('ALTER TABLE notes RENAME TO notes_hidden');
    const failed = await call(h, '/ontology/merge', {
      method: 'POST',
      body: { from_golden_id: dup, to_golden_id: target, reason: 'Should roll back' },
    });
    h.raw.exec('ALTER TABLE notes_hidden RENAME TO notes');

    expect(failed.status).toBe(500);
    expect(h.raw.prepare(`SELECT id FROM identity_redirects WHERE from_golden_id = ?`).get(dup)).toBeUndefined();
    expect(h.raw.prepare(`SELECT id FROM crm_customers WHERE id = ?`).get(dup)).toBeDefined();
    const invRow = h.raw.prepare(`SELECT customer_id FROM crm_invoices WHERE id = ?`).get(inv.data.id) as {
      customer_id: string;
    };
    expect(invRow.customer_id).toBe(dup);

    const retry = await call(h, '/ontology/merge', {
      method: 'POST',
      body: { from_golden_id: dup, to_golden_id: target, reason: 'Retry succeeds' },
    });
    expect(retry.status).toBe(201);
  });
});

describe('pulse metrics and shared golden-ID rule', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await setupHarness();
  });

  it('reports real rule versions that bump on every rule change', async () => {
    type Loops = { loops: Array<{ id: string; version: string }> };
    const before = await call<Loops>(h, '/brain/pulse');
    expect(before.data.loops.find((l) => l.id === 'overdue_invoices')!.version).toBe('v0 (defaults)');

    await call(h, '/crm/rules/overdue_invoices', { method: 'PATCH', body: { config: { min_days_overdue: 3 } } });
    const v1 = await call<Loops>(h, '/brain/pulse');
    expect(v1.data.loops.find((l) => l.id === 'overdue_invoices')!.version).toBe('v1');

    await call(h, '/crm/rules/overdue_invoices', { method: 'PATCH', body: { config: { min_days_overdue: 5 } } });
    const v2 = await call<Loops>(h, '/brain/pulse');
    expect(v2.data.loops.find((l) => l.id === 'overdue_invoices')!.version).toBe('v2');
    expect(v2.data.loops.find((l) => l.id === 'dormant_accounts')!.version).toBe('v0 (defaults)');
  });

  it('counts golden customers once and flags open duplicate reviews on the crosswalk stage', async () => {
    type Stages = { compiler_pipeline: { stages: Array<{ id: string; status: string; metric: string }> } };
    const golden = () =>
      Number((h.raw.prepare(`SELECT COUNT(*) AS n FROM crm_customers WHERE company_id = 'comp_thames'`).get() as { n: number }).n);

    await createAccount(h, { name: 'Abbey Timber Ltd', postcode: 'RG1 3EH' });
    await createAccount(h, { name: 'Abbey Timbr', postcode: 'RG1 3EH' });

    const pulse = await call<Stages>(h, '/brain/pulse');
    const stage = pulse.data.compiler_pipeline.stages.find((s) => s.id === 'crosswalk')!;
    expect(stage.status).toBe('warn');
    expect(stage.metric.startsWith(`${golden()} golden`)).toBe(true);
    expect(stage.metric).toContain('to review');
  });

  it('API minting matches the shared ontology rule used by the engine', async () => {
    const resolved = await resolveGoldenCustomerId(h.env.DB, {
      companyId: 'comp_thames',
      sourceSystem: 'quickbooks',
      sourceId: 'qb_42',
      name: 'Whitchurch Joinery Ltd',
      postcode: 'RG8 7AA',
      runId: 'run_x',
      nowIso: new Date().toISOString(),
    });
    expect(resolved.reused).toBe(false);
    const expected = await mintGoldenCustomerId(
      'comp_thames',
      buildCustomerMatchKey('Whitchurch Joinery Ltd', 'RG8 7AA'),
      { sourceSystem: 'quickbooks', sourceId: 'qb_42' },
    );
    expect(resolved.goldenId).toBe(expected);
  });
});
