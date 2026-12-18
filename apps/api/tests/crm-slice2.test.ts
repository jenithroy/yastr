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

describe('Slice 2: Self-Serve CSV Importer & Native Playbook Compilation', () => {
  let env: Env;
  const app = createApp();
  let ownerCookie: string;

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

    const loginRes = await app.request(
      '/api/v1/auth/login',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.40' },
        body: JSON.stringify({ email: 'owner@thames.test', password: 'yastr-dev-password' }),
      },
      env,
    );
    ownerCookie = extractCookie(loginRes);
  });

  it('imports customers idempotently without duplicating accounts or contacts', async () => {
    const payload = {
      rows: [
        {
          name: 'Harbour Hardware Ltd',
          postcode: 'SO14 2AQ',
          terms_days: 30,
          credit_limit_gbp: 15000,
          rep_code: 'REP_A',
          contact_person: 'Claire Mills',
          contact_email: 'accounts@harbour.test',
        },
      ],
    };

    const first = await app.request(
      '/api/v1/crm/imports/customers',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify(payload),
      },
      env,
    );
    expect(first.status).toBe(201);
    const firstBody = (await first.json()) as {
      data: { created: number; updated: number; contacts_added: number };
    };
    expect(firstBody.data).toMatchObject({ created: 1, updated: 0, contacts_added: 1 });

    // Re-importing same CSV updates account without creating duplicates
    const second = await app.request(
      '/api/v1/crm/imports/customers',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify(payload),
      },
      env,
    );
    expect(second.status).toBe(201);
    const secondBody = (await second.json()) as {
      data: { created: number; updated: number; contacts_added: number };
    };
    expect(secondBody.data).toMatchObject({ created: 0, updated: 1, contacts_added: 0 });
  });

  it('auto-creates accounts from Invoice CSV, compiles Inbox chases, and tracks £ recovered on Day-2 CSV re-upload', async () => {
    // Day 1 CSV upload with an overdue invoice for a brand-new customer
    const day1 = await app.request(
      '/api/v1/crm/imports/invoices',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          as_of_date: '2026-12-18',
          auto_create_customers: true,
          rows: [
            {
              customer_name: 'Midlands Plumbing Co',
              invoice_number: 'INV-CSV-501',
              invoice_date: '2026-10-15',
              due_date: '2026-11-15',
              amount_gbp: 2500,
              open_balance_gbp: 2500,
              contact_email: 'ap@midlands.test',
              rep_code: 'REP_B',
            },
          ],
        }),
      },
      env,
    );
    expect(day1.status).toBe(201);
    const day1Body = (await day1.json()) as {
      data: {
        customers_created: number;
        invoices_created: number;
        compile: { overdue_actions_upserted: number };
      };
    };
    expect(day1Body.data.customers_created).toBe(1);
    expect(day1Body.data.invoices_created).toBe(1);
    expect(day1Body.data.compile.overdue_actions_upserted).toBe(1);

    // Fetch open action from Inbox and approve it
    const actionsRes = await app.request(
      '/api/v1/actions?status=open&playbook=overdue_invoices',
      { headers: { cookie: ownerCookie } },
      env,
    );
    const actionsBody = (await actionsRes.json()) as {
      data: { items: Array<{ id: string; subject_name: string }> };
    };
    const chase = actionsBody.data.items.find((a) => a.subject_name === 'Midlands Plumbing Co');
    expect(chase).toBeDefined();

    const approveRes = await app.request(
      `/api/v1/actions/${chase!.id}/approve`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({}),
      },
      env,
    );
    expect(approveRes.status).toBe(200);

    // Day 2 CSV re-upload shows open_balance_gbp = 0 -> logs £2,500 recovered and resolves action
    const day2 = await app.request(
      '/api/v1/crm/imports/invoices',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          as_of_date: '2026-12-19',
          rows: [
            {
              customer_name: 'Midlands Plumbing Co',
              invoice_number: 'INV-CSV-501',
              invoice_date: '2026-10-15',
              due_date: '2026-11-15',
              amount_gbp: 2500,
              open_balance_gbp: 0,
            },
          ],
        }),
      },
      env,
    );
    expect(day2.status).toBe(201);
    const day2Body = (await day2.json()) as {
      data: { invoices_updated: number; outcomes_recovered: number };
    };
    expect(day2Body.data.invoices_updated).toBe(1);
    expect(day2Body.data.outcomes_recovered).toBe(1);

    const rulesRes = await app.request('/api/v1/crm/rules', { headers: { cookie: ownerCookie } }, env);
    const rulesBody = (await rulesRes.json()) as {
      data: { rules: Array<{ id: string; stats: { recovered: { amount: number } } }> };
    };
    const overdueRule = rulesBody.data.rules.find((r) => r.id === 'overdue_invoices');
    expect(overdueRule?.stats.recovered.amount).toBe(2500);
  });

  it('compiles dormant_accounts actions on demand for accounts silent >= 45 days', async () => {
    const acctRes = await app.request(
      '/api/v1/crm/accounts',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          name: 'Dormant Depot Ltd',
          rep_code: 'REP_A',
          contact_person: 'Tom',
          contact_email: 'tom@dormantdepot.test',
        }),
      },
      env,
    );
    const { data: acct } = (await acctRes.json()) as { data: { id: string } };

    // Order from 60 days ago
    const ordRes = await app.request(
      `/api/v1/crm/accounts/${acct.id}/orders`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          order_number: 'ORD-OLD-1',
          order_date: '2026-10-10',
          total_gbp: 1800,
        }),
      },
      env,
    );
    expect(ordRes.status).toBe(201);

    const compileRes = await app.request(
      '/api/v1/crm/compile',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ as_of_date: '2026-12-18' }),
      },
      env,
    );
    expect(compileRes.status).toBe(200);
    const compileBody = (await compileRes.json()) as {
      data: { dormant_actions_upserted: number };
    };
    expect(compileBody.data.dormant_actions_upserted).toBeGreaterThanOrEqual(1);
  });
});
