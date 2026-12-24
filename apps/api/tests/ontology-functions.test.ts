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

describe('Ontology Pillar 5: Company-Defined Derived Functions, Auto-RBAC Masking & Playbook Interpolation', () => {
  let env: Env;
  const app = createApp();
  let ownerCookie: string;
  let repCookie: string;
  let oakwoodId: string;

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
    ownerCookie = await login(app, env, 'owner@thames.test', '198.51.100.135');
    repCookie = await login(app, env, 'alice@thames.test', '198.51.100.136');

    const seedRes = await app.request(
      '/api/v1/crm/demo-seed',
      { method: 'POST', headers: { cookie: ownerCookie } },
      env,
    );
    expect(seedRes.status).toBe(201);

    const entRes = await app.request('/api/v1/ontology/entities/customer', { headers: { cookie: ownerCookie } }, env);
    const customers = ((await entRes.json()) as { data: { items: Array<{ id: string; label: string }> } }).data.items;
    oakwoodId = customers.find((c) => c.label.includes('Oakwood'))!.id;
  });

  it('compiles safe formulas, auto-masks formulas referencing hidden fields, queries derived.<key>, and interpolates into playbooks', async () => {
    // 1. Validation: unknown fields & unsafe functions rejected (400)
    const badExpr = await app.request(
      '/api/v1/ontology/functions',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          object_type: 'customer',
          key: 'bad_fn',
          label: 'Bad',
          expression: 'eval(1+1)',
        }),
      },
      env,
    );
    expect(badExpr.status).toBe(400);

    const badField = await app.request(
      '/api/v1/ontology/functions',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          object_type: 'customer',
          key: 'bad_field',
          label: 'Bad Field',
          expression: 'nonexistent_metric * 2',
        }),
      },
      env,
    );
    expect(badField.status).toBe(400);

    // 2. sales_rep cannot define derived functions (403)
    const repCreate = await app.request(
      '/api/v1/ontology/functions',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: repCookie },
        body: JSON.stringify({
          object_type: 'product',
          key: 'stock_value',
          label: 'Stock Value',
          expression: 'sell_price_gbp * stock_qty',
        }),
      },
      env,
    );
    expect(repCreate.status).toBe(403);

    // 3. Owner creates:
    //    - customer.credit_util_pct (uses credit_limit_gbp -> auto-masked from sales_rep!)
    //    - product.stock_retail_value (uses sell_price_gbp * stock_qty -> visible to sales_rep!)
    //    - product.inventory_profit (uses cost_gbp -> auto-masked from sales_rep!)
    const utilRes = await app.request(
      '/api/v1/ontology/functions',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          object_type: 'customer',
          key: 'credit_util_pct',
          label: 'Credit Utilization %',
          expression: 'round((open_balance_gbp / credit_limit_gbp) * 100, 1)',
          output_unit: 'pct',
        }),
      },
      env,
    );
    expect(utilRes.status).toBe(201);
    const utilDef = (
      (await utilRes.json()) as {
        data: { id: string; auto_masked_roles: string[]; template_var: string; filter_field: string };
      }
    ).data;
    expect(utilDef.auto_masked_roles).toContain('sales_rep');
    expect(utilDef.template_var).toBe('{{derived_credit_util_pct}}');
    expect(utilDef.filter_field).toBe('derived.credit_util_pct');

    const stockValRes = await app.request(
      '/api/v1/ontology/functions',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          object_type: 'product',
          key: 'stock_retail_value',
          label: 'Stock Retail Value',
          expression: 'round(sell_price_gbp * stock_qty, 2)',
          output_unit: 'gbp',
        }),
      },
      env,
    );
    expect(stockValRes.status).toBe(201);

    const profitRes = await app.request(
      '/api/v1/ontology/functions',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          object_type: 'product',
          key: 'inventory_profit',
          label: 'Inventory Profit',
          expression: 'round((sell_price_gbp - cost_gbp) * stock_qty, 2)',
          output_unit: 'gbp',
        }),
      },
      env,
    );
    expect(profitRes.status).toBe(201);
    const profitDef = ((await profitRes.json()) as { data: { id: string; auto_masked_roles: string[] } }).data;
    expect(profitDef.auto_masked_roles).toContain('sales_rep');

    // 4. Auto-RBAC leak prevention on GET /ontology/functions and POST /ontology/query
    const repFnsRes = await app.request('/api/v1/ontology/functions', { headers: { cookie: repCookie } }, env);
    const repFns = ((await repFnsRes.json()) as { data: { items: Array<{ key: string }> } }).data.items;
    expect(repFns.map((f) => f.key)).toEqual(['stock_retail_value']);

    // sales_rep CANNOT filter on auto-masked derived.inventory_profit (403 anti-inference!)
    const repLeakAttempt = await app.request(
      '/api/v1/ontology/query',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: repCookie },
        body: JSON.stringify({
          object_type: 'product',
          filters: [{ field: 'derived.inventory_profit', op: 'gt', value: 0 }],
        }),
      },
      env,
    );
    expect(repLeakAttempt.status).toBe(403);

    // sales_rep CAN filter on visible derived.stock_retail_value (200)
    const repSafeQuery = await app.request(
      '/api/v1/ontology/query',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: repCookie },
        body: JSON.stringify({
          object_type: 'product',
          filters: [{ field: 'derived.stock_retail_value', op: 'gte', value: 0 }],
        }),
      },
      env,
    );
    expect(repSafeQuery.status).toBe(200);
    const repProdItems = (
      (await repSafeQuery.json()) as {
        data: { items: Array<{ derived_values: Record<string, number | null> }> };
      }
    ).data.items;
    expect(repProdItems.length).toBeGreaterThan(0);
    expect(repProdItems[0]!.derived_values).toHaveProperty('stock_retail_value');
    expect(repProdItems[0]!.derived_values).not.toHaveProperty('inventory_profit');

    // 5. Live traversal evaluates derived functions on root entity
    const ownerTrav = await app.request(
      `/api/v1/ontology/traverse/customer/${oakwoodId}`,
      { headers: { cookie: ownerCookie } },
      env,
    );
    const ownerDerived = (
      (await ownerTrav.json()) as {
        data: { derived_values: Array<{ key: string; value: number | null; formatted: string }> };
      }
    ).data.derived_values;
    const oakUtil = ownerDerived.find((d) => d.key === 'credit_util_pct');
    expect(oakUtil).toBeTruthy();
    expect(oakUtil!.value).toBeGreaterThan(0);
    expect(oakUtil!.formatted).toMatch(/%$/);

    // 6. Playbook compiler deterministically interpolates {{derived_credit_util_pct}}
    const patchRule = await app.request(
      '/api/v1/crm/rules/overdue_invoices',
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          body_template: 'Hi {{contact_name}}, current credit utilization is {{derived_credit_util_pct}}.',
        }),
      },
      env,
    );
    expect(patchRule.status).toBe(200);

    const compilePreview = await app.request(
      '/api/v1/crm/compile',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ dry_run: true }),
      },
      env,
    );
    expect(compilePreview.status).toBe(200);
    const previewItems = (
      (await compilePreview.json()) as {
        data: { preview: Array<{ playbook: string; subject_id: string; draft: { body: string } }> };
      }
    ).data.preview;
    const oakOverdue = previewItems.find(
      (p) => p.playbook === 'overdue_invoices' && p.subject_id === oakwoodId,
    );
    expect(oakOverdue).toBeTruthy();
    expect(oakOverdue!.draft.body).toContain(`current credit utilization is ${oakUtil!.formatted}`);

    // 7. Delete derived function cleanly
    const delRes = await app.request(
      `/api/v1/ontology/functions/${profitDef.id}`,
      { method: 'DELETE', headers: { cookie: ownerCookie } },
      env,
    );
    expect(delRes.status).toBe(200);
  });
});
