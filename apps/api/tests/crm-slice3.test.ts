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
  if (res.status !== 200) {
    throw new Error(`Login failed for ${email}: ${res.status} ${await res.text()}`);
  }
  return extractCookie(res);
}

describe('Slice 3: Configurable Playbook Rules, Templates & Native Outcome Resolution', () => {
  let env: Env;
  const app = createApp();
  let ownerCookie: string;
  let repCookie: string;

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

    ownerCookie = await login(app, env, 'owner@thames.test', '198.51.100.51');
    repCookie = await login(app, env, 'alice@thames.test', '198.51.100.52');
  });

  it('enforces RBAC on PATCH /crm/rules/:playbook and persists custom thresholds & templates', async () => {
    // Sales rep cannot modify playbook rules
    const forbidden = await app.request(
      '/api/v1/crm/rules/overdue_invoices',
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: repCookie },
        body: JSON.stringify({ config: { min_days_overdue: 7 } }),
      },
      env,
    );
    expect(forbidden.status).toBe(403);

    // Invalid config field rejected with 400
    const badField = await app.request(
      '/api/v1/crm/rules/overdue_invoices',
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ config: { unknown_threshold: 99 } }),
      },
      env,
    );
    expect(badField.status).toBe(400);

    // Owner updates thresholds and email templates
    const updateRes = await app.request(
      '/api/v1/crm/rules/overdue_invoices',
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          config: { min_days_overdue: 5, min_balance_pence: 50_000 },
          subject_template: '[Action Required] {{invoice_number}} ({{amount_gbp}})',
          body_template: 'Hello {{contact_name}}, invoice {{invoice_number}} is {{days_overdue}}d overdue for {{amount_gbp}}.',
        }),
      },
      env,
    );
    expect(updateRes.status).toBe(200);

    const rulesRes = await app.request('/api/v1/crm/rules', { headers: { cookie: ownerCookie } }, env);
    expect(rulesRes.status).toBe(200);
    const rulesBody = (await rulesRes.json()) as {
      data: {
        rules: Array<{
          id: string;
          enabled: boolean;
          config: Record<string, number>;
          subject_template: string;
        }>;
      };
    };
    const overdue = rulesBody.data.rules.find((r) => r.id === 'overdue_invoices');
    expect(overdue?.enabled).toBe(true);
    expect(overdue?.config.min_days_overdue).toBe(5);
    expect(overdue?.config.min_balance_pence).toBe(50_000);
    expect(overdue?.subject_template).toBe('[Action Required] {{invoice_number}} ({{amount_gbp}})');
  });

  it('supports dry-run compile previews, custom templates, partial-payment refresh, and pre-outreach resolution', async () => {
    // Create customer + contact
    const accRes = await app.request(
      '/api/v1/crm/accounts',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          name: 'Kestrel Catering Supplies',
          postcode: 'RG1 3AA',
          rep_code: 'REP_A',
          contact_person: 'Nadia Patel',
          contact_email: 'ap@kestrel.test',
        }),
      },
      env,
    );
    expect(accRes.status).toBe(201);
    const accBody = (await accRes.json()) as { data: { id: string } };
    const customerId = accBody.data.id;

    // Create two overdue invoices: one below min_balance_pence (£200 < £500) and one qualifying (£1,200, 10d overdue)
    const smallInv = await app.request(
      `/api/v1/crm/accounts/${customerId}/invoices`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          invoice_number: 'KES-SMALL-01',
          invoice_date: '2026-11-01',
          due_date: '2026-12-01',
          amount_gbp: 200,
        }),
      },
      env,
    );
    expect(smallInv.status).toBe(201);

    const bigInvRes = await app.request(
      `/api/v1/crm/accounts/${customerId}/invoices`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          invoice_number: 'KES-BIG-02',
          invoice_date: '2026-11-01',
          due_date: '2026-12-05',
          amount_gbp: 1200,
        }),
      },
      env,
    );
    expect(bigInvRes.status).toBe(201);
    const bigInvId = ((await bigInvRes.json()) as { data: { id: string } }).data.id;

    // Dry-run compile as of 2026-12-15: only KES-BIG-02 qualifies (min_balance £500, min_days 5)
    const dryRes = await app.request(
      '/api/v1/crm/compile?dry_run=true',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ as_of_date: '2026-12-15' }),
      },
      env,
    );
    expect(dryRes.status).toBe(200);
    const dryBody = (await dryRes.json()) as {
      data: {
        dry_run: boolean;
        overdue_actions_upserted: number;
        preview: Array<{ draft: { subject: string; body: string }; title: string }>;
      };
    };
    expect(dryBody.data.dry_run).toBe(true);
    const kesPreview = dryBody.data.preview.find((p) => p.title.includes('KES-BIG-02'));
    expect(kesPreview?.draft.subject).toBe('[Action Required] KES-BIG-02 (£1,200.00)');
    expect(kesPreview?.draft.body).toContain('Hello Nadia Patel, invoice KES-BIG-02 is 10d overdue for £1,200.00.');
    expect(dryBody.data.preview.some((p) => p.title.includes('KES-SMALL-01'))).toBe(false);

    // Real compile persists the action
    const compileRes = await app.request(
      '/api/v1/crm/compile',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ as_of_date: '2026-12-15' }),
      },
      env,
    );
    expect(compileRes.status).toBe(200);

    // Partial payment of £400 refreshes open action balance to £800
    const partialRes = await app.request(
      `/api/v1/crm/invoices/${bigInvId}/payments`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ payment_date: '2026-12-16', amount_gbp: 400, reference: 'BACS-PART1' }),
      },
      env,
    );
    expect(partialRes.status).toBe(201);

    const actionsAfterPartial = (await (
      await app.request('/api/v1/actions?playbook=overdue_invoices', { headers: { cookie: ownerCookie } }, env)
    ).json()) as {
      data: { items: Array<{ id: string; status: string; title: string; impact: { amount: number }; draft: { subject: string } }> };
    };
    const kesAction = actionsAfterPartial.data.items.find((a) => a.title.includes('KES-BIG-02'));
    expect(kesAction?.status).toBe('open');
    expect(kesAction?.impact.amount).toBe(800);
    expect(kesAction?.draft.subject).toBe('[Action Required] KES-BIG-02 (£800.00)');

    // Remaining £800 paid before outreach automatically marks open action as resolved
    const finalPayRes = await app.request(
      `/api/v1/crm/invoices/${bigInvId}/payments`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ payment_date: '2026-12-17', amount_gbp: 800, reference: 'BACS-FINAL' }),
      },
      env,
    );
    expect(finalPayRes.status).toBe(201);
    const finalPayBody = (await finalPayRes.json()) as { data: { resolved_action_id: string | null } };
    expect(finalPayBody.data.resolved_action_id).toBe(kesAction?.id);
  });

  it('tracks verified £ recovered when a chased dormant account places a native order, and respects disabled playbooks', async () => {
    const accRes = await app.request(
      '/api/v1/crm/accounts',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          name: 'Severn Bakery Wholesale',
          postcode: 'BS1 4TR',
          rep_code: 'REP_A',
          contact_person: 'Owen Brooks',
          contact_email: 'orders@severn.test',
        }),
      },
      env,
    );
    const customerId = ((await accRes.json()) as { data: { id: string } }).data.id;

    // Historical order 60 days before as_of_date
    const oldOrder = await app.request(
      `/api/v1/crm/accounts/${customerId}/orders`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          order_number: 'SEV-OLD-1',
          order_date: '2026-10-15',
          total_gbp: 1500,
          status: 'fulfilled',
        }),
      },
      env,
    );
    expect(oldOrder.status).toBe(201);

    // Compile as of 2026-12-15 -> generates dormant_accounts action
    const compileRes = await app.request(
      '/api/v1/crm/compile',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ as_of_date: '2026-12-15' }),
      },
      env,
    );
    expect(compileRes.status).toBe(200);

    const dormantActions = (await (
      await app.request('/api/v1/actions?playbook=dormant_accounts', { headers: { cookie: ownerCookie } }, env)
    ).json()) as { data: { items: Array<{ id: string; subject_id: string; status: string }> } };
    const sevAction = dormantActions.data.items.find((a) => a.subject_id === customerId);
    expect(sevAction).toBeDefined();

    // Approve reactivation email
    const approveRes = await app.request(
      `/api/v1/actions/${sevAction!.id}/approve`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ note: 'Sent reactivation check-in' }),
      },
      env,
    );
    expect(approveRes.status).toBe(200);

    // Customer places a new £1,850 order -> automatically logs customer_reordered outcome and resolves action
    const reorderRes = await app.request(
      `/api/v1/crm/accounts/${customerId}/orders`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          order_number: 'SEV-NEW-2',
          order_date: '2026-12-18',
          total_gbp: 1850,
          status: 'confirmed',
        }),
      },
      env,
    );
    expect(reorderRes.status).toBe(201);
    const reorderBody = (await reorderRes.json()) as {
      data: { recovered_action_id: string | null; resolved_action_id: string | null };
    };
    expect(reorderBody.data.recovered_action_id).toBe(sevAction!.id);
    expect(reorderBody.data.resolved_action_id).toBe(sevAction!.id);

    // Verify outcome appears on /actions
    const afterActions = (await (
      await app.request('/api/v1/actions?playbook=dormant_accounts', { headers: { cookie: ownerCookie } }, env)
    ).json()) as {
      data: {
        items: Array<{
          id: string;
          status: string;
          recovered: { amount: number };
          outcomes: Array<{ outcome_type: string; recovered: { amount: number } }>;
        }>;
      };
    };
    const resolvedSev = afterActions.data.items.find((a) => a.id === sevAction!.id);
    expect(resolvedSev?.status).toBe('resolved');
    expect(resolvedSev?.recovered.amount).toBe(1850);
    expect(resolvedSev?.outcomes[0]?.outcome_type).toBe('customer_reordered');

    // Disable dormant_accounts playbook and ensure new dormant customers are skipped
    const disableRes = await app.request(
      '/api/v1/crm/rules/dormant_accounts',
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ enabled: false }),
      },
      env,
    );
    expect(disableRes.status).toBe(200);

    const acc2Res = await app.request(
      '/api/v1/crm/accounts',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ name: 'Quiet Coffee Co', rep_code: 'REP_A' }),
      },
      env,
    );
    const acc2Id = ((await acc2Res.json()) as { data: { id: string } }).data.id;
    await app.request(
      `/api/v1/crm/accounts/${acc2Id}/orders`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ order_date: '2026-09-01', total_gbp: 900, status: 'fulfilled' }),
      },
      env,
    );

    const compileDisabled = (await (
      await app.request(
        '/api/v1/crm/compile',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie: ownerCookie },
          body: JSON.stringify({ as_of_date: '2026-12-15' }),
        },
        env,
      )
    ).json()) as { data: { dormant_actions_upserted: number } };
    expect(compileDisabled.data.dormant_actions_upserted).toBe(0);
  });
});
