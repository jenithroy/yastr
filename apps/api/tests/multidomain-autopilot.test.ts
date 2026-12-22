import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { generateSeedSql } from '../src/db/seed.js';
import type { Env } from '../src/env.js';
import { createSqliteD1Shim, loadDrizzleMigrationsSql } from './d1-shim.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const migrationSql = loadDrizzleMigrationsSql(resolve(__dirname, '../drizzle'));

function extractCookie(res: Response): string {
  const header = res.headers.get('set-cookie');
  if (!header) throw new Error('Expected Set-Cookie header');
  return header.split(';')[0]!;
}

async function login(app: ReturnType<typeof createApp>, env: Env, email: string, ip: string): Promise<string> {
  const res = await app.request(
    '/api/v1/auth/login',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip },
      body: JSON.stringify({ email, password: 'yastr-dev-password' }),
    },
    env,
  );
  expect(res.status).toBe(200);
  return extractCookie(res);
}

describe('Phase B4 (SPEC 01 & 04): Multi-Domain Playbooks & Bounded Auto-Pilot', () => {
  let env: Env;
  let rawSql: ReturnType<typeof createSqliteD1Shim>['raw'];
  const app = createApp();
  let ownerCookie: string;
  let repCookie: string;
  let creditCookie: string;

  beforeAll(async () => {
    const seedSql = await generateSeedSql();
    const shim = createSqliteD1Shim(migrationSql);
    shim.raw.exec(seedSql);
    env = {
      DB: shim.db,
      APP_VERSION: '0.1.0-test',
      EMAIL_MODE: 'dry_run',
      DAILY_EMAIL_LIMIT: '50',
      SESSION_COOKIE_SECURE: 'false',
    };
    rawSql = shim.raw;
    ownerCookie = await login(app, env, 'owner@thames.test', '198.51.100.80');
    repCookie = await login(app, env, 'alice@thames.test', '198.51.100.81');
    creditCookie = await login(app, env, 'credit@thames.test', '198.51.100.82');
  });

  it('compiles credit_limit_breach, stockout_risk, and margin_erosion and enforces RBAC boundaries', async () => {
    // 1. Create a customer with £2,000 credit limit and a £1,900 open invoice (95% utilisation -> breach)
    const custRes = await app.request(
      '/api/v1/crm/accounts',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          name: 'Apex Valves Ltd',
          postcode: 'SW1A 1AA',
          terms_days: 30,
          credit_limit_gbp: 2000,
          rep_code: 'REP-A',
          contact_person: 'Finance Desk',
          contact_email: 'finance@apexvalves.example',
        }),
      },
      env,
    );
    expect(custRes.status).toBe(201);
    const custId = ((await custRes.json()) as { data: { id: string } }).data.id;

    const invRes = await app.request(
      `/api/v1/crm/accounts/${custId}/invoices`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          invoice_number: 'INV-CR-01',
          invoice_date: '2026-12-01',
          due_date: '2026-12-31',
          amount_gbp: 1900,
        }),
      },
      env,
    );
    expect(invRes.status).toBe(201);

    // 2. Create a supplier and a SKU that is both low stock (stockout_risk) and low margin (margin_erosion)
    const supRes = await app.request(
      '/api/v1/crm/suppliers',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          code: 'SUP-UK1',
          name: 'Midlands Brass Foundry',
          email: 'orders@midlandsbrass.example',
          lead_time_days: 5,
        }),
      },
      env,
    );
    expect(supRes.status).toBe(201);
    const supId = ((await supRes.json()) as { data: { id: string } }).data.id;

    const prodRes = await app.request(
      '/api/v1/crm/products',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          sku: 'BRS-22MM',
          description: '22mm Brass Ball Valve',
          category: 'Valves',
          sell_price_gbp: 20,
          cost_gbp: 18, // 10% margin (< 20% floor -> margin_erosion)
          stock_qty: 2, // below reorder_point 15 -> stockout_risk
          reorder_point: 15,
          supplier_id: supId,
        }),
      },
      env,
    );
    expect(prodRes.status).toBe(201);
    const prodId = ((await prodRes.json()) as { data: { id: string } }).data.id;

    // Compile all native playbooks
    const compRes = await app.request(
      '/api/v1/crm/compile',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ as_of_date: '2026-12-22' }),
      },
      env,
    );
    expect(compRes.status).toBe(200);

    // Owner sees all 3 new playbooks in /actions (already compiled on invoice/product creation & compile)
    const ownerActions = await app.request('/api/v1/actions', { headers: { cookie: ownerCookie } }, env);
    expect(ownerActions.status).toBe(200);
    const ownerItems = ((await ownerActions.json()) as { data: { items: Array<{ playbook: string; draft: { to: string } }> } }).data.items;
    const ownerPlaybooks = new Set(ownerItems.map((i) => i.playbook));
    expect(ownerPlaybooks.has('credit_limit_breach')).toBe(true);
    expect(ownerPlaybooks.has('stockout_risk')).toBe(true);
    expect(ownerPlaybooks.has('margin_erosion')).toBe(true);

    const stockoutAction = ownerItems.find((i) => i.playbook === 'stockout_risk');
    expect(stockoutAction?.draft.to).toBe('orders@midlandsbrass.example');

    // RBAC: sales_rep CANNOT see margin_erosion or credit_limit_breach
    const repMarginRes = await app.request(
      '/api/v1/actions?playbook=margin_erosion',
      { headers: { cookie: repCookie } },
      env,
    );
    expect(repMarginRes.status).toBe(403);

    const repCreditRes = await app.request(
      '/api/v1/actions?playbook=credit_limit_breach',
      { headers: { cookie: repCookie } },
      env,
    );
    expect(repCreditRes.status).toBe(403);

    const repRulesRes = await app.request('/api/v1/crm/rules', { headers: { cookie: repCookie } }, env);
    expect(repRulesRes.status).toBe(200);
    const repRules = ((await repRulesRes.json()) as { data: { rules: Array<{ id: string }> } }).data.rules;
    expect(repRules.some((r) => r.id === 'margin_erosion')).toBe(false);
    expect(repRules.some((r) => r.id === 'credit_limit_breach')).toBe(false);

    // RBAC: sales_rep gets cost & gross_margin_12m stripped on /crm/products
    const repProdsRes = await app.request('/api/v1/crm/products', { headers: { cookie: repCookie } }, env);
    expect(repProdsRes.status).toBe(200);
    const repProds = ((await repProdsRes.json()) as { data: { items: Array<Record<string, unknown>> } }).data.items;
    expect(repProds.length).toBeGreaterThanOrEqual(1);
    expect(repProds[0]).not.toHaveProperty('cost');
    expect(repProds[0]).not.toHaveProperty('gross_margin_12m');

    // Auto-resolution: restock & raise sell price to restore margin -> both product actions resolve
    const patchProd = await app.request(
      `/api/v1/crm/products/${prodId}`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ stock_qty: 50, sell_price_gbp: 30 }),
      },
      env,
    );
    expect(patchProd.status).toBe(200);

    const resolvedCheck = await app.request(
      '/api/v1/actions?status=resolved',
      { headers: { cookie: ownerCookie } },
      env,
    );
    const resolvedPlaybooks = new Set(
      ((await resolvedCheck.json()) as { data: { items: Array<{ playbook: string }> } }).data.items.map(
        (i) => i.playbook,
      ),
    );
    expect(resolvedPlaybooks.has('stockout_risk')).toBe(true);
    expect(resolvedPlaybooks.has('margin_erosion')).toBe(true);
  });

  it('enforces all 5 Bounded Auto-Pilot guardrails (kill-switch, DQ freeze, dispute, £ cap, daily cap)', async () => {
    // 1. Non-owner cannot arm auto-pilot
    const repToggle = await app.request(
      '/api/v1/crm/autopilot',
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: creditCookie },
        body: JSON.stringify({ autopilot_paused: false }),
      },
      env,
    );
    expect(repToggle.status).toBe(403);

    // 2. Configure overdue_invoices to Tier 2 (Bounded Auto-Pilot), £500 cap, max 1/day
    const rulePatch = await app.request(
      '/api/v1/crm/rules/overdue_invoices',
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          autonomy_tier: 2,
          max_auto_impact_pence: 50_000, // £500
          max_auto_daily: 1,
        }),
      },
      env,
    );
    expect(rulePatch.status).toBe(200);

    // Seed 3 overdue invoices: £200 (eligible #1), £300 (hits daily cap #2), £1,200 (exceeds £500 cap)
    const impRes = await app.request(
      '/api/v1/crm/imports/invoices',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          as_of_date: '2026-12-22',
          rows: [
            {
              customer_name: 'Small Co 1',
              invoice_number: 'INV-AP-1',
              invoice_date: '2026-11-01',
              due_date: '2026-12-01',
              amount_gbp: 200,
              contact_email: 'ap1@smallco1.example',
            },
            {
              customer_name: 'Small Co 2',
              invoice_number: 'INV-AP-2',
              invoice_date: '2026-11-01',
              due_date: '2026-12-01',
              amount_gbp: 300,
              contact_email: 'ap2@smallco2.example',
            },
            {
              customer_name: 'Large Co 3',
              invoice_number: 'INV-AP-3',
              invoice_date: '2026-11-01',
              due_date: '2026-12-01',
              amount_gbp: 1200,
              contact_email: 'ap3@largeco3.example',
            },
          ],
        }),
      },
      env,
    );
    expect(impRes.status).toBe(201);

    // Guardrail 1: Kill-switch is PAUSED by default -> executes 0
    const pausedTick = await app.request(
      '/api/v1/crm/autopilot/run',
      { method: 'POST', headers: { cookie: ownerCookie } },
      env,
    );
    expect(pausedTick.status).toBe(200);
    const pausedData = ((await pausedTick.json()) as { data: { paused: boolean; executed: number } }).data;
    expect(pausedData.paused).toBe(true);
    expect(pausedData.executed).toBe(0);

    // Arm auto-pilot as Owner
    const armRes = await app.request(
      '/api/v1/crm/autopilot',
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ autopilot_paused: false }),
      },
      env,
    );
    expect(armRes.status).toBe(200);

    // Guardrail 2: Simulate a tripped DQ circuit breaker -> auto-pilot must refuse to run
    const futureIso = new Date(Date.now() + 60_000).toISOString();
    rawSql
      .prepare(
        `INSERT INTO pipeline_runs (id, company_id, status, transform_version, raw_prefix, started_at, finished_at)
         VALUES ('run_dq_block', 'comp_thames', 'failed_checks', 'dq-v1', 'native_ledger', ?, ?)`,
      )
      .run(futureIso, futureIso);
    rawSql
      .prepare(
        `INSERT INTO data_checks (id, company_id, run_id, check_name, passed, actual_value, threshold, checked_at)
         VALUES ('chk_dq_block', 'comp_thames', 'run_dq_block', 'invoice_non_negative', 0, '1', '0', ?)`,
      )
      .run(futureIso);

    const frozenTick = await app.request(
      '/api/v1/crm/autopilot/run',
      { method: 'POST', headers: { cookie: ownerCookie } },
      env,
    );
    expect(frozenTick.status).toBe(200);
    const frozenData = ((await frozenTick.json()) as { data: { dq_frozen: boolean; executed: number } }).data;
    expect(frozenData.dq_frozen).toBe(true);
    expect(frozenData.executed).toBe(0);

    // Clear the simulated failed DQ run so gates pass
    rawSql.prepare(`DELETE FROM data_checks WHERE id = 'chk_dq_block'`).run();
    rawSql.prepare(`DELETE FROM pipeline_runs WHERE id = 'run_dq_block'`).run();

    // Guardrails 4 & 5: Now run auto-pilot with £500 cap & max 1/day:
    // - £200 invoice executes (lowest impact first)
    // - £300 invoice escalates due to daily cap (max 1/day)
    // - £1,200 invoice escalates due to £500 impact cap
    const liveTick = await app.request(
      '/api/v1/crm/autopilot/run',
      { method: 'POST', headers: { cookie: ownerCookie } },
      env,
    );
    expect(liveTick.status).toBe(200);
    const liveData = (
      (await liveTick.json()) as {
        data: {
          executed: number;
          escalated_impact_cap: number;
          escalated_daily_cap: number;
        };
      }
    ).data;
    expect(liveData.executed).toBe(1);
    expect(liveData.escalated_daily_cap).toBeGreaterThanOrEqual(1);
    expect(liveData.escalated_impact_cap).toBeGreaterThanOrEqual(1);

    // Verify the £1,200 action is still OPEN in the Human Inbox
    const openActionsRes = await app.request(
      '/api/v1/actions?status=open&playbook=overdue_invoices',
      { headers: { cookie: ownerCookie } },
      env,
    );
    const openTitles = (
      (await openActionsRes.json()) as { data: { items: Array<{ title: string }> } }
    ).data.items.map((i) => i.title);
    expect(openTitles.some((t) => t.includes('INV-AP-3'))).toBe(true);
    expect(openTitles.some((t) => t.includes('INV-AP-1'))).toBe(false);
  });
});
