import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { generateSeedSql } from '../src/db/seed.js';
import type { Env } from '../src/env.js';
import { resolveGoldenCustomerId } from '../src/services/dq-gates.js';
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

describe('Phase B2: Crosswalk Console & DQ Circuit Breakers (SPEC 03)', () => {
  const app = createApp();
  let env: Env;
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

    ownerCookie = await login(app, env, 'owner@thames.test', '198.51.100.141');
    repCookie = await login(app, env, 'alice@thames.test', '198.51.100.142');
  });

  it('reuses golden_id across source systems via match_key and enforces RBAC on crosswalk routes', async () => {
    expect(
      (await app.request('/api/v1/ontology/crosswalk', { headers: { cookie: repCookie } }, env)).status,
    ).toBe(403);

    const now = new Date().toISOString();
    const first = await resolveGoldenCustomerId(env.DB, {
      companyId: 'comp_thames',
      sourceSystem: 'xero',
      sourceId: 'xc_oak_1',
      name: 'Oakwood Builders Ltd',
      postcode: 'OX1 2AB',
      runId: 'run_1',
      nowIso: now,
    });
    expect(first.reused).toBe(false);

    // Same normalized name + postcode in Sage reuses the exact same golden_id
    const second = await resolveGoldenCustomerId(env.DB, {
      companyId: 'comp_thames',
      sourceSystem: 'sage',
      sourceId: 'sage_oak_9',
      name: 'OAKWOOD BUILDERS LIMITED',
      postcode: 'ox12ab',
      runId: 'run_2',
      nowIso: now,
    });
    expect(second.reused).toBe(true);
    expect(second.goldenId).toBe(first.goldenId);
  });

  it('merges duplicate customers via identity_redirects while preserving historical action_outcomes', async () => {
    const acc1 = (await (
      await app.request(
        '/api/v1/crm/accounts',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie: ownerCookie },
          body: JSON.stringify({ name: 'Thames Catering Ltd', postcode: 'SL1 1AA' }),
        },
        env,
      )
    ).json()) as { data: { id: string } };

    const acc2 = (await (
      await app.request(
        '/api/v1/crm/accounts',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie: ownerCookie },
          body: JSON.stringify({ name: 'Thames Catering Limited', postcode: 'SL1 1AA' }),
        },
        env,
      )
    ).json()) as { data: { id: string } };

    // Attach an action and verified £1,000 outcome to the duplicate record
    await env.DB.prepare(
      `INSERT INTO actions
       (id, company_id, playbook, action_type, subject_type, subject_id, subject_name, rep_code, title, impact_pence, urgency, status, evidence_json, draft_json, scheduled_for, run_id, created_at, updated_at)
       VALUES ('act_merge_1', 'comp_thames', 'overdue_invoices', 'send_email', 'customer', ?1, 'Thames Catering Limited', 'REP_A', 'Chase INV-M1', 100000, 'high', 'resolved', '[]', '{}', NULL, 'native_ledger', '2026-12-10T10:00:00Z', '2026-12-12T10:00:00Z')`,
    )
      .bind(acc2.data.id)
      .run();

    await env.DB.prepare(
      `INSERT INTO action_outcomes
       (id, company_id, action_id, outcome_type, recovered_pence, evidence_json, detected_run_id, detected_at)
       VALUES ('out_merge_1', 'comp_thames', 'act_merge_1', 'invoice_paid', 100000, '{}', 'native_ledger', '2026-12-12T12:00:00Z')`,
    ).run();

    // Crosswalk detects duplicate candidate before merge
    const beforeCw = (await (
      await app.request('/api/v1/ontology/crosswalk', { headers: { cookie: ownerCookie } }, env)
    ).json()) as { data: { duplicate_candidates: Array<{ customers: Array<{ id: string }> }> } };
    expect(beforeCw.data.duplicate_candidates.length).toBeGreaterThanOrEqual(1);

    // Owner merges acc2 -> acc1
    const mergeRes = await app.request(
      '/api/v1/ontology/merge',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          from_golden_id: acc2.data.id,
          to_golden_id: acc1.data.id,
          reason: 'Duplicate customer across ERP and manual entry',
        }),
      },
      env,
    );
    expect(mergeRes.status).toBe(201);
    const mergeBody = (await mergeRes.json()) as {
      data: { relinked: { actions: number } };
    };
    expect(mergeBody.data.relinked.actions).toBe(1);

    // Historical outcome is preserved and action now points to canonical acc1
    const outcomeRow = await env.DB.prepare(
      `SELECT recovered_pence FROM action_outcomes WHERE id = 'out_merge_1'`,
    ).first<{ recovered_pence: number }>();
    expect(outcomeRow?.recovered_pence).toBe(100000);

    const actionRow = await env.DB.prepare(
      `SELECT subject_id FROM actions WHERE id = 'act_merge_1'`,
    ).first<{ subject_id: string }>();
    expect(actionRow?.subject_id).toBe(acc1.data.id);

    // Redirect is recorded in crosswalk response
    const afterCw = (await (
      await app.request('/api/v1/ontology/crosswalk', { headers: { cookie: ownerCookie } }, env)
    ).json()) as { data: { redirects: Array<{ from_golden_id: string; to_golden_id: string }> } };
    expect(
      afterCw.data.redirects.some(
        (r) => r.from_golden_id === acc2.data.id && r.to_golden_id === acc1.data.id,
      ),
    ).toBe(true);
  });

  it('trips DQ circuit breakers when orphan or negative-balance invoices exist', async () => {
    // Initially clean ledger passes all 3 gates
    const passRes = (await (
      await app.request('/api/v1/ontology/dq-check', { method: 'POST', headers: { cookie: ownerCookie } }, env)
    ).json()) as { data: { passed: boolean; status: string; failed_gates: string[] } };
    expect(passRes.data.passed).toBe(true);
    expect(passRes.data.status).toBe('succeeded');

    // Inject corrupt orphan invoice with negative balance
    await env.DB.prepare(
      `INSERT INTO crm_invoices
       (id, company_id, customer_id, order_id, invoice_number, invoice_date, due_date, amount_pence, open_balance_pence, status, created_at, updated_at)
       VALUES ('inv_bad_1', 'comp_thames', 'nonexistent_cust', NULL, 'BAD-999', '2026-12-01', '2026-12-10', 10000, -500, 'open', '2026-12-10T00:00:00Z', '2026-12-10T00:00:00Z')`,
    ).run();

    const failRes = (await (
      await app.request('/api/v1/ontology/dq-check', { method: 'POST', headers: { cookie: ownerCookie } }, env)
    ).json()) as { data: { passed: boolean; status: string; failed_gates: string[] } };
    expect(failRes.data.passed).toBe(false);
    expect(failRes.data.status).toBe('failed_checks');
    expect(failRes.data.failed_gates).toContain('no_orphan_invoices');
    expect(failRes.data.failed_gates).toContain('no_negative_balances');

    // /brain/pulse immediately flips compiler_pipeline.status to degraded
    const pulseRes = (await (
      await app.request('/api/v1/brain/pulse', { headers: { cookie: ownerCookie } }, env)
    ).json()) as { data: { compiler_pipeline: { status: string } } };
    expect(pulseRes.data.compiler_pipeline.status).toBe('degraded');
  });
});
