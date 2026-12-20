import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { generateSeedSql } from '../src/db/seed.js';
import type { Env } from '../src/env.js';
import { decryptSecret, encryptSecret, signOAuthState, verifyOAuthState } from '../src/lib/secrets.js';
import { dispatchDueScheduledActions, MAX_SCHEDULED_RETRIES } from '../src/services/action-dispatcher.js';
import { createSqliteD1Shim, loadDrizzleMigrationsSql } from './d1-shim.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const migrationSql = loadDrizzleMigrationsSql(resolve(__dirname, '../drizzle'));
const TEST_ENC_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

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

describe('Slice 5: Per-Tenant OAuth Email Integrations & Delivery Reliability', () => {
  const app = createApp();
  let env: Env;
  let ownerCookie: string;
  let repCookie: string;
  let northOwnerCookie: string;
  let oauthCalls: Array<{ url: string; body: string; auth: string | null }> = [];
  let failSendMail = false;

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
      OAUTH_REDIRECT_BASE_URL: 'https://yastr.cloud',
      MS_OAUTH_CLIENT_ID: 'ms-client-id',
      MS_OAUTH_CLIENT_SECRET: 'ms-client-secret',
      GOOGLE_OAUTH_CLIENT_ID: 'google-client-id',
      GOOGLE_OAUTH_CLIENT_SECRET: 'google-client-secret',
      OAUTH_FETCH: {
        async fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
          const url = String(input);
          const body = typeof init?.body === 'string' ? init.body : '';
          const headers = new Headers(init?.headers);
          oauthCalls.push({ url, body, auth: headers.get('authorization') });

          if (url.includes('/oauth2/v2.0/token')) {
            if (body.includes('grant_type=authorization_code')) {
              return new Response(
                JSON.stringify({
                  access_token: 'ms-initial-access-token',
                  refresh_token: 'ms-refresh-token-1',
                  expires_in: 3600,
                }),
                { status: 200, headers: { 'content-type': 'application/json' } },
              );
            }
            if (body.includes('grant_type=refresh_token')) {
              return new Response(
                JSON.stringify({
                  access_token: 'ms-refreshed-access-token',
                  refresh_token: 'ms-refresh-token-2',
                  expires_in: 3600,
                }),
                { status: 200, headers: { 'content-type': 'application/json' } },
              );
            }
          }

          if (url.includes('graph.microsoft.com/v1.0/me/sendMail')) {
            if (failSendMail) {
              return new Response('Upstream Graph 503', { status: 503 });
            }
            return new Response(null, { status: 202, headers: { 'request-id': 'graph-req-42' } });
          }

          return new Response('Not mocked', { status: 404 });
        },
      },
    };

    ownerCookie = await login(app, env, 'owner@thames.test', '198.51.100.81');
    repCookie = await login(app, env, 'alice@thames.test', '198.51.100.82');
    northOwnerCookie = await login(app, env, 'owner@north.test', '198.51.100.83');
  });

  it('encrypts/decrypts secrets with AES-GCM and verifies signed OAuth state', async () => {
    const enc = await encryptSecret('super-secret-refresh-token', TEST_ENC_KEY);
    expect(enc.startsWith('v1:')).toBe(true);
    expect(enc).not.toContain('super-secret-refresh-token');
    expect(await decryptSecret(enc, TEST_ENC_KEY)).toBe('super-secret-refresh-token');

    const state = await signOAuthState(
      { company_id: 'comp_thames', user_id: 'usr_1', provider: 'graph', exp: Math.floor(Date.now() / 1000) + 300 },
      TEST_ENC_KEY,
    );
    const verified = await verifyOAuthState(state, TEST_ENC_KEY);
    expect(verified?.company_id).toBe('comp_thames');
    expect(await verifyOAuthState(`${state}tampered`, TEST_ENC_KEY)).toBeNull();
  });

  it('connects Microsoft Graph OAuth per-tenant, refreshes expired tokens automatically, and isolates tenants', async () => {
    oauthCalls = [];

    // Sales rep cannot access email integration settings
    const repRes = await app.request('/api/v1/integrations/email', { headers: { cookie: repCookie } }, env);
    expect(repRes.status).toBe(403);

    // Owner starts OAuth connect flow
    const connectRes = await app.request(
      '/api/v1/integrations/email/connect/graph',
      { method: 'POST', headers: { cookie: ownerCookie } },
      env,
    );
    expect(connectRes.status).toBe(200);
    const connectBody = (await connectRes.json()) as {
      data: { authorize_url: string; state: string };
    };
    expect(connectBody.data.authorize_url).toContain('login.microsoftonline.com');

    // Callback exchanges code and stores encrypted tokens for comp_thames
    const cbRes = await app.request(
      `/api/v1/integrations/email/callback/graph?code=auth-code-123&state=${encodeURIComponent(connectBody.data.state)}`,
      { method: 'GET' },
      env,
    );
    expect(cbRes.status).toBe(200);

    // Force token_expires_at into the past so next send triggers automatic refresh
    await env.DB.prepare(
      `UPDATE email_connections SET token_expires_at = '2020-01-01T00:00:00.000Z' WHERE company_id = 'comp_thames'`,
    ).run();

    // Test email for Thames refreshes token and sends via Graph
    const testRes = await app.request(
      '/api/v1/integrations/email/test',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ to: 'finance@thames.test' }),
      },
      env,
    );
    expect(testRes.status).toBe(200);
    const testBody = (await testRes.json()) as {
      data: { delivered: boolean; delivery: { delivery_mode: string; message_id: string } };
    };
    expect(testBody.data.delivery.delivery_mode).toBe('graph');
    expect(testBody.data.delivery.message_id).toBe('graph-req-42');
    expect(oauthCalls.some((c) => c.body.includes('grant_type=refresh_token'))).toBe(true);
    expect(oauthCalls.some((c) => c.auth === 'Bearer ms-refreshed-access-token')).toBe(true);

    // Tenant isolation: North still uses dry_run (not Thames's Graph token)
    const northTest = await app.request(
      '/api/v1/integrations/email/test',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: northOwnerCookie },
        body: JSON.stringify({ to: 'ops@north.test' }),
      },
      env,
    );
    expect(northTest.status).toBe(200);
    const northBody = (await northTest.json()) as { data: { delivery: { delivery_mode: string } } };
    expect(northBody.data.delivery.delivery_mode).toBe('dry_run');

    // GET /integrations/email exposes metadata + recent deliveries, never raw tokens
    const statusRes = await app.request('/api/v1/integrations/email', { headers: { cookie: ownerCookie } }, env);
    expect(statusRes.status).toBe(200);
    const statusText = await statusRes.text();
    expect(statusText).not.toContain('ms-refreshed-access-token');
    expect(statusText).not.toContain('ms-refresh-token');
    const statusJson = JSON.parse(statusText) as {
      data: { connection: { provider: string; has_refresh_token: boolean }; recent_deliveries: Array<{ status: string }> };
    };
    expect(statusJson.data.connection.provider).toBe('graph');
    expect(statusJson.data.connection.has_refresh_token).toBe(true);
    expect(statusJson.data.recent_deliveries[0]?.status).toBe('sent');
  });

  it('backs off failing scheduled deliveries and caps retries at MAX_SCHEDULED_RETRIES', async () => {
    // Seed a due scheduled action for comp_thames
    const actionId = 'act_retry_test_001';
    await env.DB.prepare(
      `INSERT INTO actions
       (id, company_id, playbook, action_type, subject_type, subject_id, subject_name, rep_code, title, impact_pence, urgency, status, evidence_json, draft_json, scheduled_for, run_id, created_at, updated_at)
       VALUES (?1, 'comp_thames', 'overdue_invoices', 'send_email', 'customer', 'cust_1', 'Test Co', 'REP_A', 'Chase INV-RETRY', 100000, 'high', 'scheduled', '[]', ?2, '2026-12-20T10:00:00.000Z', 'native_ledger', '2026-12-20T09:00:00.000Z', '2026-12-20T09:00:00.000Z')`,
    )
      .bind(
        actionId,
        JSON.stringify({
          to: 'ap@retry.test',
          contact_name: 'AP Team',
          subject: 'Retry test',
          body: 'Please pay.',
        }),
      )
      .run();

    failSendMail = true;
    try {
      // Attempt 1 at 10:00 -> fails, sets retry_count=1, next_retry_at=10:05
      const r1 = await dispatchDueScheduledActions(env, '2026-12-20T10:00:00.000Z');
      expect(r1).toMatchObject({ checked: 1, failed: 1, exhausted: 0 });

      // At 10:02 (inside 5m backoff window) -> not picked up
      const rSkip = await dispatchDueScheduledActions(env, '2026-12-20T10:02:00.000Z');
      expect(rSkip.checked).toBe(0);

      // Attempt 2 at 10:06 -> fails, sets retry_count=2, next_retry_at=10:21
      const r2 = await dispatchDueScheduledActions(env, '2026-12-20T10:06:00.000Z');
      expect(r2).toMatchObject({ checked: 1, failed: 1, exhausted: 0 });

      // Attempt 3 at 10:25 -> fails & exhausts retry budget (retry_count = 3)
      const r3 = await dispatchDueScheduledActions(env, '2026-12-20T10:25:00.000Z');
      expect(r3).toMatchObject({ checked: 1, failed: 0, exhausted: 1 });

      // Attempt 4 hours later -> permanently skipped (never loops forever)
      const r4 = await dispatchDueScheduledActions(env, '2026-12-20T15:00:00.000Z');
      expect(r4.checked).toBe(0);

      // /health surfaces failed_scheduled_actions = 1 and degraded status
      const healthRes = await app.request('/api/v1/health', { headers: { cookie: ownerCookie } }, env);
      expect(healthRes.status).toBe(200);
      const healthBody = (await healthRes.json()) as {
        data: { status: string; failed_scheduled_actions: number };
      };
      expect(healthBody.data.failed_scheduled_actions).toBe(1);
      expect(healthBody.data.status).toBe('degraded');

      // Disconnect wipes connection cleanly
      const delRes = await app.request(
        '/api/v1/integrations/email',
        { method: 'DELETE', headers: { cookie: ownerCookie } },
        env,
      );
      expect(delRes.status).toBe(200);
      expect(MAX_SCHEDULED_RETRIES).toBe(3);
    } finally {
      failSendMail = false;
    }
  });
});
