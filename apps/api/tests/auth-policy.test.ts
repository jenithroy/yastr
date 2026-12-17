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

describe('Milestone 1: Hono Auth, RBAC Policy & Audit Core', () => {
  let env: Env;
  let rawSql: ReturnType<typeof createSqliteD1Shim>['raw'];
  const app = createApp();

  beforeAll(async () => {
    const seedSql = await generateSeedSql();
    const shim = createSqliteD1Shim(migrationSql);
    shim.raw.exec(seedSql);
    env = {
      DB: shim.db,
      APP_VERSION: '0.1.0-test',
      SESSION_COOKIE_SECURE: 'false',
    };
    rawSql = shim.raw;
  });

  it('returns unauthenticated health without leaking tenant state', async () => {
    const res = await app.request('/api/v1/health', {}, env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { as_of: string; run_id: string | null; data: Record<string, unknown> };
    expect(body.as_of).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(body.data.status).toBe('ok');
    expect(body.data.version).toBe('0.1.0-test');
    expect(body.data.unsent_action_queue).toBeUndefined();
  });

  it('rejects unauthenticated requests to protected endpoints', async () => {
    const res = await app.request('/api/v1/me', {}, env);
    expect(res.status).toBe(401);
  });

  it('logs in via HTTP-only cookie, returns principal on /me, writes audit event, and logs out', async () => {
    const loginRes = await app.request(
      '/api/v1/auth/login',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'owner@thames.test',
          password: 'yastr-dev-password',
        }),
      },
      env,
    );

    expect(loginRes.status).toBe(200);
    const setCookieHeader = loginRes.headers.get('set-cookie') ?? '';
    expect(setCookieHeader).toContain('HttpOnly');
    expect(setCookieHeader).toContain('yastr_session=');
    const cookie = extractCookie(loginRes);

    const meRes = await app.request('/api/v1/me', { headers: { cookie } }, env);
    expect(meRes.status).toBe(200);
    const meBody = (await meRes.json()) as {
      data: { principal: { email: string; role: string; company_id: string }; company: { name: string } };
    };
    expect(meBody.data.principal.email).toBe('owner@thames.test');
    expect(meBody.data.principal.role).toBe('owner');
    expect(meBody.data.company.name).toBe('Thames Valley Supplies Ltd');

    // Authenticated health includes company-scoped queue & run status
    const healthRes = await app.request('/api/v1/health', { headers: { cookie } }, env);
    const healthBody = (await healthRes.json()) as { data: { unsent_action_queue: number } };
    expect(healthBody.data.unsent_action_queue).toBe(0);

    // Audit event recorded for login
    const auditRow = rawSql
      .prepare("SELECT event_type, company_id FROM audit_events WHERE event_type = 'login'")
      .get() as { event_type: string; company_id: string } | undefined;
    expect(auditRow?.company_id).toBe('comp_thames');

    // Logout invalidates session
    const logoutRes = await app.request(
      '/api/v1/auth/logout',
      { method: 'POST', headers: { cookie } },
      env,
    );
    expect(logoutRes.status).toBe(200);

    const afterLogout = await app.request('/api/v1/me', { headers: { cookie } }, env);
    expect(afterLogout.status).toBe(401);
  });

  it('enforces role-based ontology visibility and ops access control', async () => {
    // Login as sales_rep (Alice, REP_A)
    const repLogin = await app.request(
      '/api/v1/auth/login',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'alice@thames.test',
          password: 'yastr-dev-password',
        }),
      },
      env,
    );
    const repCookie = extractCookie(repLogin);

    const repOnt = await app.request('/api/v1/ontology', { headers: { cookie: repCookie } }, env);
    expect(repOnt.status).toBe(200);
    const repOntBody = (await repOnt.json()) as {
      data: {
        row_scoped_to_rep: boolean;
        object_types: Array<{ type: string; fields: string[] }>;
        derived_functions: Array<{ name: string }>;
      };
    };
    expect(repOntBody.data.row_scoped_to_rep).toBe(true);
    const custFields = repOntBody.data.object_types.find((o) => o.type === 'customer')?.fields ?? [];
    expect(custFields).not.toContain('credit_limit');
    const fnNames = repOntBody.data.derived_functions.map((f) => f.name);
    expect(fnNames).not.toContain('gross_margin_12m');
    expect(fnNames).not.toContain('credit_used');

    // Sales rep is forbidden from /runs and /checks
    const repRuns = await app.request('/api/v1/runs', { headers: { cookie: repCookie } }, env);
    expect(repRuns.status).toBe(403);

    // Admin can access /runs and /checks, but sees zero operational object types in /ontology
    const adminLogin = await app.request(
      '/api/v1/auth/login',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'admin@thames.test',
          password: 'yastr-dev-password',
        }),
      },
      env,
    );
    const adminCookie = extractCookie(adminLogin);
    const adminRuns = await app.request('/api/v1/runs', { headers: { cookie: adminCookie } }, env);
    expect(adminRuns.status).toBe(200);

    const adminOnt = await app.request('/api/v1/ontology', { headers: { cookie: adminCookie } }, env);
    const adminOntBody = (await adminOnt.json()) as { data: { object_types: unknown[] } };
    expect(adminOntBody.data.object_types).toHaveLength(0);
  });

  it('rate-limits repeated failed login attempts by email before running PBKDF2', async () => {
    for (let i = 0; i < 8; i++) {
      const res = await app.request(
        '/api/v1/auth/login',
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'cf-connecting-ip': `198.51.100.${i + 10}`,
          },
          body: JSON.stringify({
            email: 'bruteforce@thames.test',
            password: 'wrong-password',
          }),
        },
        env,
      );
      expect(res.status).toBe(401);
    }

    const blocked = await app.request(
      '/api/v1/auth/login',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'cf-connecting-ip': '198.51.100.99',
        },
        body: JSON.stringify({
          email: 'bruteforce@thames.test',
          password: 'wrong-password',
        }),
      },
      env,
    );
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
  });
});
