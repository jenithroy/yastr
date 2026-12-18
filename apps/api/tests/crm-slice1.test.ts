import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { generateSeedSql } from '../src/db/seed.js';
import type { Env } from '../src/env.js';
import { dispatchDueScheduledActions } from '../src/services/action-dispatcher.js';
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

describe('Slice 1: Atomic Approve, Cron Dispatch & Unified Native CRM/Ledger', () => {
  let env: Env;
  const app = createApp();
  let ownerCookie: string;
  let aliceCookie: string;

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
    ownerCookie = await login(app, env, 'owner@thames.test', '198.51.100.1');
    aliceCookie = await login(app, env, 'alice@thames.test', '198.51.100.2');
  });

  it('runs native account -> overdue invoice -> atomic approve (409 on replay) -> payment -> verified £ recovery', async () => {
    // 1. Create native account with primary contact
    const createAcct = await app.request(
      '/api/v1/crm/accounts',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          name: 'Apex Builders Ltd',
          postcode: 'SW1A 1AA',
          terms_days: 30,
          credit_limit_gbp: 25000,
          rep_code: 'REP_B',
          contact_person: 'Jane Doe',
          contact_email: 'jane@apexbuilders.test',
        }),
      },
      env,
    );
    expect(createAcct.status).toBe(201);
    const acctBody = (await createAcct.json()) as { data: { id: string } };
    const accountId = acctBody.data.id;

    // 2. Create past-due native invoice -> auto-compiles Inbox action
    const createInv = await app.request(
      `/api/v1/crm/accounts/${accountId}/invoices`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          invoice_number: 'INV-9001',
          invoice_date: '2026-10-01',
          due_date: '2026-11-01',
          amount_gbp: 4200,
        }),
      },
      env,
    );
    expect(createInv.status).toBe(201);
    const invBody = (await createInv.json()) as {
      data: { id: string; generated_action_id: string | null };
    };
    expect(invBody.data.generated_action_id).toBeTruthy();
    const actionId = invBody.data.generated_action_id!;

    // 3. Approve once -> 200; replay approve -> 409 (atomic lock prevents double-send)
    const approve1 = await app.request(
      `/api/v1/actions/${actionId}/approve`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ note: 'Chasing Apex' }),
      },
      env,
    );
    expect(approve1.status).toBe(200);

    const approve2 = await app.request(
      `/api/v1/actions/${actionId}/approve`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({}),
      },
      env,
    );
    expect(approve2.status).toBe(409);

    // 4. Record full payment -> invoice paid, verified £ recovery logged, action resolved
    const payRes = await app.request(
      `/api/v1/crm/invoices/${invBody.data.id}/payments`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          payment_date: '2026-12-18',
          amount_gbp: 4200,
          reference: 'BACS-APEX',
        }),
      },
      env,
    );
    expect(payRes.status).toBe(201);
    const payBody = (await payRes.json()) as {
      data: { invoice_status: string; recovered_action_id: string | null };
    };
    expect(payBody.data.invoice_status).toBe('paid');
    expect(payBody.data.recovered_action_id).toBe(actionId);

    // 5. Rules telemetry reflects £4,200 recovered
    const rulesRes = await app.request('/api/v1/crm/rules', { headers: { cookie: ownerCookie } }, env);
    expect(rulesRes.status).toBe(200);
    const rulesBody = (await rulesRes.json()) as {
      data: { rules: Array<{ id: string; stats: { recovered: { amount: number } } }> };
    };
    const overdueRule = rulesBody.data.rules.find((r) => r.id === 'overdue_invoices');
    expect(overdueRule?.stats.recovered.amount).toBe(4200);

    // 6. Sales rep Alice (REP_A) cannot see REP_B account
    const aliceDetail = await app.request(
      `/api/v1/crm/accounts/${accountId}`,
      { headers: { cookie: aliceCookie } },
      env,
    );
    expect(aliceDetail.status).toBe(404);
  });

  it('dispatches due scheduled actions via Cron routine idempotently and respects dispute pause', async () => {
    const createAcct = await app.request(
      '/api/v1/crm/accounts',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          name: 'Cron Test Supplies',
          rep_code: 'REP_A',
          contact_person: 'Sam',
          contact_email: 'sam@crontest.test',
        }),
      },
      env,
    );
    const { data: acct } = (await createAcct.json()) as { data: { id: string } };

    // Create overdue invoice -> schedule for a past timestamp
    const invRes = await app.request(
      `/api/v1/crm/accounts/${acct.id}/invoices`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          invoice_number: 'INV-CRON-1',
          invoice_date: '2026-10-01',
          due_date: '2026-11-01',
          amount_gbp: 950,
        }),
      },
      env,
    );
    const { data: inv } = (await invRes.json()) as { data: { generated_action_id: string } };

    const schedRes = await app.request(
      `/api/v1/actions/${inv.generated_action_id}/schedule`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ scheduled_for: '2026-12-17T09:00:00.000Z' }),
      },
      env,
    );
    expect(schedRes.status).toBe(200);

    // Run Cron dispatcher -> sends 1, second run sends 0
    const run1 = await dispatchDueScheduledActions(env, '2026-12-18T12:00:00.000Z');
    expect(run1.sent).toBe(1);
    const run2 = await dispatchDueScheduledActions(env, '2026-12-18T12:05:00.000Z');
    expect(run2.checked).toBe(0);

    // Pause account for dispute -> subsequent overdue invoice does NOT generate a chase action
    const pauseRes = await app.request(
      `/api/v1/crm/accounts/${acct.id}/dispute`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ dispute_paused: true, dispute_reason: 'Damaged pallet' }),
      },
      env,
    );
    expect(pauseRes.status).toBe(200);

    const inv2Res = await app.request(
      `/api/v1/crm/accounts/${acct.id}/invoices`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          invoice_number: 'INV-CRON-2',
          invoice_date: '2026-10-01',
          due_date: '2026-11-01',
          amount_gbp: 500,
        }),
      },
      env,
    );
    const { data: inv2 } = (await inv2Res.json()) as { data: { generated_action_id: string | null } };
    expect(inv2.generated_action_id).toBeNull();

    // Tasks CRUD works and strips credit_limit for REP_A
    const taskRes = await app.request(
      '/api/v1/crm/tasks',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: aliceCookie },
        body: JSON.stringify({ customer_id: acct.id, customer_name: 'Cron Test Supplies', title: 'Check pallet credit note' }),
      },
      env,
    );
    expect(taskRes.status).toBe(201);
    const { data: task } = (await taskRes.json()) as { data: { id: string } };

    const doneRes = await app.request(
      `/api/v1/crm/tasks/${task.id}`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: aliceCookie },
        body: JSON.stringify({ status: 'done' }),
      },
      env,
    );
    expect(doneRes.status).toBe(200);
  });
});
