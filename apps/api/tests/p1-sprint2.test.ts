import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { generateSeedSql } from '../src/db/seed.js';
import type { Env } from '../src/env.js';
import { pruneExpiredAuthRecords } from '../src/services/auth-hygiene.js';
import { runOntologyTrigger } from '../src/services/ontology-triggers.js';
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

describe('P1 Sprint 2: Trigger Cooldown/Reset, Least-Privilege API Key Ceilings, Key Rate Limits & Audit Retention', () => {
  const app = createApp();
  let env: Env;
  let ownerCookie: string;
  let ownerPrincipal: {
    user_id: string;
    company_id: string;
    email: string;
    name: string;
    role: 'owner';
    rep_code: null;
  };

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
    ownerCookie = await login(app, env, 'owner@thames.test', '198.51.100.171');

    const meRes = await app.request('/api/v1/me', { headers: { cookie: ownerCookie } }, env);
    ownerPrincipal = ((await meRes.json()) as { data: { principal: typeof ownerPrincipal } }).data.principal;

    const seedRes = await app.request(
      '/api/v1/crm/demo-seed',
      { method: 'POST', headers: { cookie: ownerCookie } },
      env,
    );
    expect(seedRes.status).toBe(201);
  });

  it('supports declarative trigger cooldown_days re-firing and explicit trigger history reset', async () => {
    // 1. Trigger with 7-day cooldown
    const trgRes = await app.request(
      '/api/v1/ontology/triggers',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          name: 'Recurring Oakwood Review',
          object_type: 'customer',
          cooldown_days: 7,
          conditions: [{ field: 'name', op: 'contains', value: 'Oakwood' }],
          effect: { effect_type: 'create_task', title_template: 'Check {{name}}' },
        }),
      },
      env,
    );
    expect(trgRes.status).toBe(201);
    const trgId = ((await trgRes.json()) as { data: { id: string; cooldown_days: number } }).data.id;

    // Fire at Day 0
    const r1 = await runOntologyTrigger(env, ownerPrincipal, trgId, {
      dry_run: false,
      nowIso: '2026-12-01T10:00:00.000Z',
    });
    expect(r1.ok && r1.data.fired_count).toBe(1);

    // Day 2 -> inside 7d cooldown -> skipped
    const r2 = await runOntologyTrigger(env, ownerPrincipal, trgId, {
      dry_run: false,
      nowIso: '2026-12-03T10:00:00.000Z',
    });
    expect(r2.ok && r2.data.fired_count).toBe(0);
    expect(r2.ok && r2.data.skipped_already_fired).toBe(1);

    // Day 9 -> past 7d cooldown -> re-fires!
    const r3 = await runOntologyTrigger(env, ownerPrincipal, trgId, {
      dry_run: false,
      nowIso: '2026-12-10T10:00:00.000Z',
    });
    expect(r3.ok && r3.data.fired_count).toBe(1);

    // 2. Explicit reset clears history so even immediate re-run fires again
    const resetRes = await app.request(
      `/api/v1/ontology/triggers/${trgId}/reset`,
      { method: 'POST', headers: { cookie: ownerCookie } },
      env,
    );
    expect(resetRes.status).toBe(200);
    expect(((await resetRes.json()) as { data: { cleared: number } }).data.cleared).toBe(1);

    const r4 = await runOntologyTrigger(env, ownerPrincipal, trgId, {
      dry_run: false,
      nowIso: '2026-12-10T10:05:00.000Z',
    });
    expect(r4.ok && r4.data.fired_count).toBe(1);
  });

  it('enforces least-privilege acting_role / acting_rep_code ceiling and per-key rate limiting on Bearer API keys', async () => {
    // Mint a sales_rep (REP_A) least-privilege MCP/Agent key from owner account
    const keyRes = await app.request(
      '/api/v1/ops/api-keys',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          name: 'Rep A Scoped Copilot',
          scopes: ['ontology:read', 'ontology:execute'],
          acting_role: 'sales_rep',
          acting_rep_code: 'REP_A',
        }),
      },
      env,
    );
    expect(keyRes.status).toBe(201);
    const keyBody = ((await keyRes.json()) as {
      data: { api_key: string; acting_role: string; acting_rep_code: string };
    }).data;
    expect(keyBody.acting_role).toBe('sales_rep');
    expect(keyBody.acting_rep_code).toBe('REP_A');

    // Query customer -> strictly row-scoped to REP_A (3 accounts) and credit_limit stripped!
    const custQ = await app.request(
      '/api/v1/ontology/query',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${keyBody.api_key}` },
        body: JSON.stringify({ object_type: 'customer' }),
      },
      env,
    );
    expect(custQ.status).toBe(200);
    const custData = (
      (await custQ.json()) as {
        data: {
          role: string;
          row_scoped_to_rep: boolean;
          total_matched: number;
          items: Array<{ properties: Record<string, unknown> }>;
        };
      }
    ).data;
    expect(custData.role).toBe('sales_rep');
    expect(custData.row_scoped_to_rep).toBe(true);
    expect(custData.total_matched).toBe(3);
    expect(custData.items[0]!.properties).not.toHaveProperty('credit_limit');

    // Anti-inference blocked on hidden field
    const hiddenQ = await app.request(
      '/api/v1/ontology/query',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${keyBody.api_key}` },
        body: JSON.stringify({
          object_type: 'customer',
          filters: [{ field: 'credit_limit_gbp', op: 'gt', value: 100 }],
        }),
      },
      env,
    );
    expect(hiddenQ.status).toBe(403);

    // Supplier query blocked for sales_rep ceiling
    const supQ = await app.request(
      '/api/v1/ontology/query',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${keyBody.api_key}` },
        body: JSON.stringify({ object_type: 'supplier' }),
      },
      env,
    );
    expect(supQ.status).toBe(403);

    // Per-API-key rate limiting: cap reads to 2/min using a fresh key
    const rlKeyRes = await app.request(
      '/api/v1/ops/api-keys',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ name: 'Rate Limited Agent', scopes: ['ontology:read'] }),
      },
      env,
    );
    const rlKey = ((await rlKeyRes.json()) as { data: { api_key: string } }).data.api_key;
    const tightEnv: Env = { ...env, API_KEY_READ_RPM: '2' };

    expect(
      (await app.request('/api/v1/ontology/manifest', { headers: { authorization: `Bearer ${rlKey}` } }, tightEnv))
        .status,
    ).toBe(200);
    expect(
      (await app.request('/api/v1/ontology/manifest', { headers: { authorization: `Bearer ${rlKey}` } }, tightEnv))
        .status,
    ).toBe(200);
    const third = await app.request(
      '/api/v1/ontology/manifest',
      { headers: { authorization: `Bearer ${rlKey}` } },
      tightEnv,
    );
    expect(third.status).toBe(429);
    expect(third.headers.get('retry-after')).toBeTruthy();
  });

  it('prunes read-only audit events older than 90 days while retaining mutation & decision audit logs forever', async () => {
    await env.DB.prepare(
      `INSERT INTO audit_events (id, company_id, user_id, role, event_type, resource_type, resource_id, metadata_json, created_at)
       VALUES
         ('aud_old_read', 'comp_thames', NULL, 'owner', 'ontology_query', 'customer', NULL, '{}', '2026-01-01T00:00:00.000Z'),
         ('aud_old_mut', 'comp_thames', NULL, 'owner', 'approve_action', 'action', 'a1', '{}', '2026-01-01T00:00:00.000Z'),
         ('aud_new_read', 'comp_thames', NULL, 'owner', 'mcp_tool_call', 'mcp_tool', 'ontology_query', '{}', '2026-12-25T00:00:00.000Z')`,
    ).run();

    const pruneRes = await pruneExpiredAuthRecords(env.DB, new Date('2026-12-29T12:00:00.000Z'));
    expect(pruneRes.read_audit_events_deleted).toBe(1);

    const remaining = await env.DB.prepare(
      `SELECT id FROM audit_events WHERE id IN ('aud_old_read', 'aud_old_mut', 'aud_new_read') ORDER BY id`,
    ).all<{ id: string }>();
    expect((remaining.results ?? []).map((r) => r.id)).toEqual(['aud_new_read', 'aud_old_mut']);
  });
});
