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

describe('Slice 6: Sync Ingestion, Audit/Analytics APIs & Security Hardening', () => {
  const app = createApp();
  let env: Env;
  let ownerCookie: string;
  let repCookie: string;
  const r2Objects = new Map<string, ArrayBuffer>();

  beforeAll(async () => {
    const seedSql = await generateSeedSql();
    const shim = createSqliteD1Shim(migrationSql);
    shim.raw.exec(seedSql);

    const mockR2 = {
      async put(key: string, value: ArrayBuffer) {
        r2Objects.set(key, value);
        return { key };
      },
    } as unknown as R2Bucket;

    env = {
      DB: shim.db,
      DATA_LAKE: mockR2,
      APP_VERSION: '0.1.0-test',
      EMAIL_MODE: 'dry_run',
      DAILY_EMAIL_LIMIT: '50',
      SESSION_COOKIE_SECURE: 'false',
      ALLOWED_ORIGINS: 'https://yastr.cloud',
    };

    ownerCookie = await login(app, env, 'owner@thames.test', '198.51.100.91');
    repCookie = await login(app, env, 'alice@thames.test', '198.51.100.92');
  });

  it('manages scoped API keys, ingests ERP tables into company R2 prefix, and enforces revocation', async () => {
    // Sales rep cannot create API keys
    const repDenied = await app.request(
      '/api/v1/ops/api-keys',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: repCookie },
        body: JSON.stringify({ name: 'Unauthorized Key' }),
      },
      env,
    );
    expect(repDenied.status).toBe(403);

    // Owner creates sync:write API key
    const createRes = await app.request(
      '/api/v1/ops/api-keys',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ name: 'Thames ERP Sync Agent', scopes: ['sync:write'] }),
      },
      env,
    );
    expect(createRes.status).toBe(201);
    const keyBody = (await createRes.json()) as {
      data: { id: string; api_key: string; key_prefix: string };
    };
    expect(keyBody.data.api_key.startsWith('yst_')).toBe(true);

    // Upload valid CSV table into R2 using Bearer API key
    const uploadRes = await app.request(
      '/api/v1/sync/upload/run_sync_01/accounts?format=csv',
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${keyBody.data.api_key}`,
          'content-type': 'text/csv',
        },
        body: 'id,name\nacc_1,Oakwood\n',
      },
      env,
    );
    expect(uploadRes.status).toBe(201);
    const uploadBody = (await uploadRes.json()) as { data: { r2_key: string; bytes: number } };
    expect(uploadBody.data.r2_key).toBe('comp_thames/raw/run_sync_01/accounts.csv');
    expect(r2Objects.has('comp_thames/raw/run_sync_01/accounts.csv')).toBe(true);

    // Disallowed table name rejected
    const badTable = await app.request(
      '/api/v1/sync/upload/run_sync_01/users',
      {
        method: 'POST',
        headers: { authorization: `Bearer ${keyBody.data.api_key}` },
        body: 'bad',
      },
      env,
    );
    expect(badTable.status).toBe(400);

    // Revoke key -> subsequent upload immediately rejected with 401
    const revokeRes = await app.request(
      `/api/v1/ops/api-keys/${keyBody.data.id}`,
      { method: 'DELETE', headers: { cookie: ownerCookie } },
      env,
    );
    expect(revokeRes.status).toBe(200);

    const revokedUpload = await app.request(
      '/api/v1/sync/upload/run_sync_02/accounts',
      {
        method: 'POST',
        headers: { authorization: `Bearer ${keyBody.data.api_key}` },
        body: 'id,name\nacc_2,Test\n',
      },
      env,
    );
    expect(revokedUpload.status).toBe(401);
  });

  it('enforces CSRF Origin verification on cookie mutations and attaches X-Request-Id', async () => {
    // Evil cross-site origin with session cookie is blocked
    const evilPost = await app.request(
      'http://localhost/api/v1/crm/tasks',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: ownerCookie,
          origin: 'https://evil.example',
        },
        body: JSON.stringify({ title: 'CSRF attempt' }),
      },
      env,
    );
    expect(evilPost.status).toBe(403);
    expect(evilPost.headers.get('x-request-id')).toBeTruthy();

    // Allowed origin succeeds
    const goodPost = await app.request(
      'http://localhost/api/v1/crm/tasks',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: ownerCookie,
          origin: 'https://yastr.cloud',
        },
        body: JSON.stringify({ title: 'Legit task' }),
      },
      env,
    );
    expect(goodPost.status).toBe(201);
    expect(goodPost.headers.get('x-request-id')).toBeTruthy();
  });

  it('serves cursor-paginated audit logs and rep-scoped recovery analytics', async () => {
    // Sales rep cannot view company audit trail
    expect((await app.request('/api/v1/audit', { headers: { cookie: repCookie } }, env)).status).toBe(403);

    // Owner paginates audit events
    const page1Res = await app.request('/api/v1/audit?limit=2', { headers: { cookie: ownerCookie } }, env);
    expect(page1Res.status).toBe(200);
    const page1 = (await page1Res.json()) as {
      data: { items: Array<{ id: string; event_type: string }>; next_cursor: string | null };
    };
    expect(page1.data.items.length).toBe(2);
    expect(page1.data.next_cursor).toBeTruthy();

    // Seed two actions (REP_A and REP_B) + one verified outcome for REP_A
    await env.DB.prepare(
      `INSERT INTO actions
       (id, company_id, playbook, action_type, subject_type, subject_id, subject_name, rep_code, title, impact_pence, urgency, status, evidence_json, draft_json, scheduled_for, run_id, created_at, updated_at)
       VALUES
       ('act_ana_1', 'comp_thames', 'overdue_invoices', 'send_email', 'customer', 'c1', 'Alpha', 'REP_A', 'Chase A', 150000, 'high', 'resolved', '[]', '{}', NULL, 'native_ledger', '2026-12-10T10:00:00Z', '2026-12-12T10:00:00Z'),
       ('act_ana_2', 'comp_thames', 'dormant_accounts', 'send_email', 'customer', 'c2', 'Beta', 'REP_B', 'Chase B', 90000, 'medium', 'open', '[]', '{}', NULL, 'native_ledger', '2026-12-11T10:00:00Z', '2026-12-11T10:00:00Z')`,
    ).run();

    await env.DB.prepare(
      `INSERT INTO action_outcomes
       (id, company_id, action_id, outcome_type, recovered_pence, evidence_json, detected_run_id, detected_at)
       VALUES ('out_ana_1', 'comp_thames', 'act_ana_1', 'invoice_paid', 150000, '{}', 'native_ledger', '2026-12-15T12:00:00Z')`,
    ).run();

    // Owner sees both REP_A and REP_B in recovery analytics
    const ownerAna = (await (
      await app.request('/api/v1/analytics/recovery', { headers: { cookie: ownerCookie } }, env)
    ).json()) as {
      data: {
        totals: { open_impact: { amount: number }; total_recovered: { amount: number }; resolved_count: number };
        by_rep: Array<{ rep_code: string; recovered: { amount: number } }>;
        by_week: Array<{ week_start: string; recovered: { amount: number } }>;
      };
    };
    expect(ownerAna.data.totals.total_recovered.amount).toBe(1500);
    expect(ownerAna.data.totals.open_impact.amount).toBe(900);
    expect(ownerAna.data.totals.resolved_count).toBe(1);
    expect(ownerAna.data.by_rep.length).toBe(2);
    expect(ownerAna.data.by_week[0]).toMatchObject({ week_start: '2026-12-14', recovered: { amount: 1500 } });

    // Sales rep (REP_A) only sees REP_A in analytics (never REP_B's £900 open impact)
    const repAna = (await (
      await app.request('/api/v1/analytics/recovery', { headers: { cookie: repCookie } }, env)
    ).json()) as {
      data: {
        totals: { open_impact: { amount: number }; total_recovered: { amount: number } };
        by_rep: Array<{ rep_code: string }>;
      };
    };
    expect(repAna.data.totals.total_recovered.amount).toBe(1500);
    expect(repAna.data.totals.open_impact.amount).toBe(0);
    expect(repAna.data.by_rep.map((r) => r.rep_code)).toEqual(['REP_A']);
  });
});
