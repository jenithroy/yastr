import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { generateSeedSql } from '../src/db/seed.js';
import type { Env } from '../src/env.js';
import { encryptSecret } from '../src/lib/secrets.js';
import { dispatchDueScheduledActions } from '../src/services/action-dispatcher.js';
import { syncAccountingConnection } from '../src/services/accounting-sync.js';
import { runBoundedAutopilot } from '../src/services/autonomy-engine.js';
import { NATIVE_DQ_TRANSFORM_VERSION } from '../src/services/dq-gates.js';
import { createSqliteD1Shim, loadDrizzleMigrationsSql } from './d1-shim.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const migrationSql = loadDrizzleMigrationsSql(resolve(__dirname, '../drizzle'));
const TEST_ENC_KEY = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';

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

describe('P0 Hardening Sprint: Scheduled Guardrails, Unified Email Cap, Merge Relink, Admin RBAC & ERP Pagination', () => {
  const app = createApp();
  let env: Env;
  let ownerCookie: string;
  let adminCookie: string;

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
      TOKEN_ENCRYPTION_KEY: TEST_ENC_KEY,
      QBO_CLIENT_ID: 'qbo-id',
      QBO_CLIENT_SECRET: 'qbo-secret',
    };
    ownerCookie = await login(app, env, 'owner@thames.test', '198.51.100.161');
    adminCookie = await login(app, env, 'admin@thames.test', '198.51.100.162');
  });

  it('P0 #1: scheduled dispatcher cancels emails for dispute-paused customers and defers when DQ is frozen', async () => {
    const now = '2026-12-29T10:00:00.000Z';
    // Create customer (initially active) + scheduled action
    await env.DB.prepare(
      `INSERT INTO crm_customers (id, company_id, name, postcode, terms_days, credit_limit_pence, max_discount, rep_code, source_system, dispute_paused, dispute_reason, created_at, updated_at)
       VALUES ('cust_p0_disp', 'comp_thames', 'Disputed Co', 'RG1 1AA', 30, 500000, 0, 'REP_A', 'native', 1, 'Invoice under query', ?1, ?1)`,
    )
      .bind(now)
      .run();

    await env.DB.prepare(
      `INSERT INTO actions
       (id, company_id, playbook, action_type, subject_type, subject_id, subject_name, rep_code, title, impact_pence, urgency, status, evidence_json, draft_json, scheduled_for, run_id, created_at, updated_at)
       VALUES ('act_p0_disp', 'comp_thames', 'overdue_invoices', 'send_email', 'customer', 'cust_p0_disp', 'Disputed Co', 'REP_A', 'Chase disputed', 50000, 'high', 'scheduled', '[]', ?1, '2026-12-29T09:00:00.000Z', 'native_ledger', ?2, ?2)`,
    )
      .bind(JSON.stringify({ to: 'ap@disputed.test', contact_name: 'AP', subject: 'Chase', body: 'Pay' }), now)
      .run();

    const rDisp = await dispatchDueScheduledActions(env, now);
    expect(rDisp.sent).toBe(0);
    expect(rDisp.skipped).toBe(1);

    const dispRow = await env.DB.prepare(`SELECT status FROM actions WHERE id = 'act_p0_disp'`).first<{
      status: string;
    }>();
    expect(dispRow?.status).toBe('dismissed');

    // Now test DQ freeze deferral (must NOT burn retry_count and must NOT send)
    await env.DB.prepare(
      `INSERT INTO crm_customers (id, company_id, name, postcode, terms_days, credit_limit_pence, max_discount, rep_code, source_system, dispute_paused, created_at, updated_at)
       VALUES ('cust_p0_dq', 'comp_thames', 'Frozen Co', 'RG2 2BB', 30, 500000, 0, 'REP_A', 'native', 0, ?1, ?1)`,
    )
      .bind(now)
      .run();
    await env.DB.prepare(
      `INSERT INTO actions
       (id, company_id, playbook, action_type, subject_type, subject_id, subject_name, rep_code, title, impact_pence, urgency, status, evidence_json, draft_json, scheduled_for, run_id, created_at, updated_at)
       VALUES ('act_p0_dq', 'comp_thames', 'overdue_invoices', 'send_email', 'customer', 'cust_p0_dq', 'Frozen Co', 'REP_A', 'Chase frozen', 50000, 'high', 'scheduled', '[]', ?1, '2026-12-29T09:00:00.000Z', 'native_ledger', ?2, ?2)`,
    )
      .bind(JSON.stringify({ to: 'ap@frozen.test', contact_name: 'AP', subject: 'Chase', body: 'Pay' }), now)
      .run();

    // Trip native DQ run for comp_thames
    await env.DB.prepare(
      `INSERT INTO pipeline_runs (id, company_id, status, transform_version, raw_prefix, started_at, finished_at, error_message)
       VALUES ('dq_p0_trip', 'comp_thames', 'failed_checks', ?1, 'native_d1', '2026-12-29T09:30:00.000Z', '2026-12-29T09:30:01.000Z', 'Row drop gate failed')`,
    )
      .bind(NATIVE_DQ_TRANSFORM_VERSION)
      .run();

    const rDq = await dispatchDueScheduledActions(env, now);
    expect(rDq.sent).toBe(0);
    expect(rDq.skipped).toBe(1);

    const dqRow = await env.DB.prepare(`SELECT status, retry_count FROM actions WHERE id = 'act_p0_dq'`).first<{
      status: string;
      retry_count: number;
    }>();
    expect(dqRow?.status).toBe('scheduled');
    expect(dqRow?.retry_count).toBe(0);

    // Clean up failed DQ run & test action so subsequent tests start clean
    await env.DB.prepare(`DELETE FROM pipeline_runs WHERE id = 'dq_p0_trip'`).run();
    await env.DB.prepare(`DELETE FROM actions WHERE id IN ('act_p0_disp', 'act_p0_dq')`).run();
  });

  it('P0 #2: Tier-2 Bounded Auto-Pilot sends count toward the company global daily_email_limit', async () => {
    const now = new Date().toISOString();
    // Set company daily_email_limit = 1, arm autopilot, enable Tier 2 on overdue_invoices
    await env.DB.prepare(`UPDATE companies SET daily_email_limit = 1, autopilot_paused = 0 WHERE id = 'comp_thames'`).run();
    const ruleRes = await app.request(
      '/api/v1/crm/rules/overdue_invoices',
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          enabled: true,
          autonomy_tier: 2,
          max_auto_impact_pence: 500_000,
          max_auto_daily: 10,
        }),
      },
      env,
    );
    expect(ruleRes.status).toBe(200);

    // Seed two open overdue actions under impact cap
    for (const [id, name] of [
      ['act_p0_cap_1', 'Cap Co 1'],
      ['act_p0_cap_2', 'Cap Co 2'],
    ]) {
      await env.DB.prepare(
        `INSERT INTO actions
         (id, company_id, playbook, action_type, subject_type, subject_id, subject_name, rep_code, title, impact_pence, urgency, status, evidence_json, draft_json, scheduled_for, run_id, created_at, updated_at)
         VALUES (?1, 'comp_thames', 'overdue_invoices', 'send_email', 'customer', 'cust_p0_dq', ?2, 'REP_A', 'Chase cap', 10000, 'medium', 'open', '[]', ?3, NULL, 'native_ledger', ?4, ?4)`,
      )
        .bind(id, name, JSON.stringify({ to: 'ap@cap.test', contact_name: 'AP', subject: 'Hi', body: 'Pay' }), now)
        .run();
    }

    // Auto-pilot sends action #1 (hits daily_email_limit = 1) and escalates action #2
    const autoSum = await runBoundedAutopilot(env, 'comp_thames', now);
    expect(autoSum.executed).toBe(1);
    expect(autoSum.escalated_daily_cap).toBe(1);

    // Manual approval of action #2 is ALSO blocked with 429 because email_deliveries already hit 1/1 today!
    const manualRes = await app.request(
      '/api/v1/actions/act_p0_cap_2/approve',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({}),
      },
      env,
    );
    expect(manualRes.status).toBe(429);

    // Restore limit & pause autopilot
    await env.DB.prepare(`UPDATE companies SET daily_email_limit = 50, autopilot_paused = 1 WHERE id = 'comp_thames'`).run();
    await env.DB.prepare(`DELETE FROM email_deliveries WHERE action_id IN ('act_p0_cap_1', 'act_p0_cap_2')`).run();
    await env.DB.prepare(`DELETE FROM actions WHERE id IN ('act_p0_cap_1', 'act_p0_cap_2')`).run();
  });

  it('P0 #3: entity merge atomically relinks ontology_property_values, ontology_links (dropping self-loops), and ontology_trigger_runs', async () => {
    const now = new Date().toISOString();
    for (const [id, name] of [
      ['cust_m_dup', 'Dup Builders Ltd'],
      ['cust_m_surv', 'Survivor Builders Ltd'],
      ['cust_m_other', 'Third Party Supplies'],
    ]) {
      await env.DB.prepare(
        `INSERT INTO crm_customers (id, company_id, name, postcode, terms_days, credit_limit_pence, max_discount, rep_code, source_system, dispute_paused, created_at, updated_at)
         VALUES (?1, 'comp_thames', ?2, 'OX1 1AA', 30, 100000, 0, 'REP_A', 'native', 0, ?3, ?3)`,
      )
        .bind(id, name, now)
        .run();
    }

    // Define custom property & set it ONLY on duplicate
    await app.request(
      '/api/v1/ontology/properties',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          object_type: 'customer',
          key: 'merge_tier',
          label: 'Merge Tier',
          value_type: 'string',
        }),
      },
      env,
    );
    await app.request(
      '/api/v1/ontology/entities/customer/cust_m_dup/properties/merge_tier',
      {
        method: 'PUT',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ value: 'Platinum' }),
      },
      env,
    );

    // Create direct link (dup -> surv, must be dropped as self-loop) + external link (dup -> other, must relink to surv -> other)
    await app.request(
      '/api/v1/ontology/links',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          from_type: 'customer',
          from_id: 'cust_m_dup',
          link_type: 'SISTER_CO',
          to_type: 'customer',
          to_id: 'cust_m_surv',
        }),
      },
      env,
    );
    await app.request(
      '/api/v1/ontology/links',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          from_type: 'customer',
          from_id: 'cust_m_dup',
          link_type: 'REFERRED_BY',
          to_type: 'customer',
          to_id: 'cust_m_other',
        }),
      },
      env,
    );

    // Create & fire declarative trigger on dup
    const trgRes = await app.request(
      '/api/v1/ontology/triggers',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          name: 'Merge Idempotency Check',
          object_type: 'customer',
          conditions: [{ field: 'custom.merge_tier', op: 'eq', value: 'Platinum' }],
          effect: { effect_type: 'create_task', title_template: 'Check {{name}}' },
        }),
      },
      env,
    );
    const trgId = ((await trgRes.json()) as { data: { id: string } }).data.id;
    const run1 = await app.request(
      `/api/v1/ontology/triggers/${trgId}/run`,
      { method: 'POST', headers: { 'content-type': 'application/json', cookie: ownerCookie }, body: JSON.stringify({ dry_run: false }) },
      env,
    );
    expect(((await run1.json()) as { data: { fired_count: number } }).data.fired_count).toBe(1);

    // Merge cust_m_dup -> cust_m_surv
    const mergeRes = await app.request(
      '/api/v1/ontology/merge',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          from_golden_id: 'cust_m_dup',
          to_golden_id: 'cust_m_surv',
          reason: 'Confirmed duplicate customer',
        }),
      },
      env,
    );
    expect(mergeRes.status).toBe(201);
    const mergeData = ((await mergeRes.json()) as { data: { relinked: Record<string, number> } }).data;
    expect(mergeData.relinked.ontology_property_values).toBe(1);
    expect(mergeData.relinked.ontology_links).toBe(1);
    expect(mergeData.relinked.ontology_trigger_runs).toBe(1);

    // Verify survivor inherited custom property & external link, and has NO self-loop
    const travRes = await app.request(
      '/api/v1/ontology/traverse/customer/cust_m_surv',
      { headers: { cookie: ownerCookie } },
      env,
    );
    const trav = (
      (await travRes.json()) as {
        data: {
          custom_properties: Array<{ key: string; value: unknown }>;
          edges: Array<{ from_id: string; to_id: string; link_type: string; kind: string }>;
        };
      }
    ).data;
    expect(trav.custom_properties.find((p) => p.key === 'merge_tier')?.value).toBe('Platinum');
    expect(trav.edges.some((e) => e.link_type === 'REFERRED_BY' && e.from_id === 'cust_m_surv' && e.to_id === 'cust_m_other')).toBe(true);
    expect(trav.edges.some((e) => e.from_id === e.to_id)).toBe(false);

    // Re-running trigger skips survivor idempotently (trigger run was relinked!)
    const run2 = await app.request(
      `/api/v1/ontology/triggers/${trgId}/run`,
      { method: 'POST', headers: { 'content-type': 'application/json', cookie: ownerCookie }, body: JSON.stringify({ dry_run: false }) },
      env,
    );
    const run2Data = ((await run2.json()) as { data: { fired_count: number; skipped_already_fired: number } }).data;
    expect(run2Data.fired_count).toBe(0);
    expect(run2Data.skipped_already_fired).toBe(1);
  });

  it('P0 #4: IT admin keeps ops/sync:write permissions but cannot author business ontology schemas or mint ontology:* API keys', async () => {
    // admin CAN still mint sync:write key
    const syncKeyRes = await app.request(
      '/api/v1/ops/api-keys',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: adminCookie },
        body: JSON.stringify({ name: 'IT ERP Uploader', scopes: ['sync:write'] }),
      },
      env,
    );
    expect(syncKeyRes.status).toBe(201);

    // admin CANNOT mint ontology:read or ontology:execute keys (403)
    const ontKeyRes = await app.request(
      '/api/v1/ops/api-keys',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: adminCookie },
        body: JSON.stringify({ name: 'Illegal Agent Key', scopes: ['ontology:read'] }),
      },
      env,
    );
    expect(ontKeyRes.status).toBe(403);

    // admin CANNOT define properties, formulas, links, or triggers (403)
    const adminProp = await app.request(
      '/api/v1/ontology/properties',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: adminCookie },
        body: JSON.stringify({ object_type: 'customer', key: 'x_flag', label: 'X', value_type: 'boolean' }),
      },
      env,
    );
    expect(adminProp.status).toBe(403);

    const adminFn = await app.request(
      '/api/v1/ontology/functions',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: adminCookie },
        body: JSON.stringify({ object_type: 'customer', key: 'x_fn', label: 'X', expression: 'terms_days * 2' }),
      },
      env,
    );
    expect(adminFn.status).toBe(403);

    // admin sees NO business object custom properties (allowedObjects = [])
    const adminListProps = await app.request(
      '/api/v1/ontology/properties',
      { headers: { cookie: adminCookie } },
      env,
    );
    expect(((await adminListProps.json()) as { data: { items: unknown[] } }).data.items).toEqual([]);
  });

  it('P0 #5: QuickBooks sync paginates beyond 200 records via STARTPOSITION and preserves native terms_days', async () => {
    const encAccess = await encryptSecret('qbo-tok', TEST_ENC_KEY);
    const now = new Date().toISOString();
    await env.DB.prepare(
      `INSERT INTO accounting_connections
       (company_id, provider, status, tenant_id, tenant_name, encrypted_access_token, encrypted_refresh_token, token_expires_at, sync_enabled, updated_at)
       VALUES ('comp_north', 'quickbooks', 'connected', 'realm-page-test', 'North QBO', ?1, NULL, '2099-01-01T00:00:00.000Z', 1, ?2)`,
    )
      .bind(encAccess, now)
      .run();

    const page1 = Array.from({ length: 200 }, (_, i) => ({
      Id: `qbc_${i + 1}`,
      CompanyName: `Paginated Co ${i + 1}`,
      DisplayName: `Contact ${i + 1}`,
    }));
    const page2 = [
      { Id: 'qbc_201', CompanyName: 'Paginated Co 201', DisplayName: 'Contact 201' },
      { Id: 'qbc_202', CompanyName: 'Paginated Co 202', DisplayName: 'Contact 202' },
    ];

    const seenStartPositions: string[] = [];
    const paginatedEnv: Env = {
      ...env,
      OAUTH_FETCH: {
        async fetch(input: RequestInfo | URL): Promise<Response> {
          const url = decodeURIComponent(String(input));
          if (url.includes('FROM Customer')) {
            const match = /STARTPOSITION (\d+)/.exec(url);
            const startPos = match?.[1] ?? '1';
            seenStartPositions.push(startPos);
            return new Response(
              JSON.stringify({ QueryResponse: { Customer: startPos === '1' ? page1 : page2 } }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }
          return new Response(JSON.stringify({ QueryResponse: {} }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        },
      },
    };

    const res = await syncAccountingConnection(paginatedEnv, 'comp_north', 'quickbooks', 'manual', '2026-12-29');
    expect(res.status).toBe('succeeded');
    expect(res.customers_synced).toBe(202);
    expect(seenStartPositions).toEqual(['1', '201']);

    // Update terms_days manually to 60 on Paginated Co 201 and re-sync -> must NOT be clobbered back to 30!
    await env.DB.prepare(
      `UPDATE crm_customers SET terms_days = 60 WHERE company_id = 'comp_north' AND name = 'Paginated Co 201'`,
    ).run();

    await syncAccountingConnection(paginatedEnv, 'comp_north', 'quickbooks', 'manual', '2026-12-29');
    const surviving = await env.DB.prepare(
      `SELECT terms_days FROM crm_customers WHERE company_id = 'comp_north' AND name = 'Paginated Co 201'`,
    ).first<{ terms_days: number }>();
    expect(surviving?.terms_days).toBe(60);
  });
});
