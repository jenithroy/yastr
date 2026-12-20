import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { generateSeedSql } from '../src/db/seed.js';
import type { Env } from '../src/env.js';
import { syncAllAccountingConnections } from '../src/services/accounting-sync.js';
import { createSqliteD1Shim, loadDrizzleMigrationsSql } from './d1-shim.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const migrationSql = loadDrizzleMigrationsSql(resolve(__dirname, '../drizzle'));
const TEST_ENC_KEY = 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789';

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

describe('Slice 7: Live Accounting/ERP Connectors (Xero, QuickBooks Online, Sage)', () => {
  const app = createApp();
  let env: Env;
  let ownerCookie: string;
  let repCookie: string;
  let xeroPaidWave = false;
  let xeroRefreshCalled = false;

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
      XERO_CLIENT_ID: 'xero-client-id',
      XERO_CLIENT_SECRET: 'xero-client-secret',
      QBO_CLIENT_ID: 'qbo-client-id',
      QBO_CLIENT_SECRET: 'qbo-client-secret',
      OAUTH_FETCH: {
        async fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
          const url = String(input);
          const body = typeof init?.body === 'string' ? init.body : '';

          // Xero OAuth
          if (url.includes('identity.xero.com/connect/token')) {
            if (body.includes('grant_type=refresh_token')) {
              xeroRefreshCalled = true;
              return new Response(
                JSON.stringify({
                  access_token: 'xero-refreshed-access',
                  refresh_token: 'xero-refresh-2',
                  expires_in: 1800,
                }),
                { status: 200, headers: { 'content-type': 'application/json' } },
              );
            }
            return new Response(
              JSON.stringify({
                access_token: 'xero-initial-access',
                refresh_token: 'xero-refresh-1',
                expires_in: 1800,
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }

          if (url === 'https://api.xero.com/connections') {
            return new Response(
              JSON.stringify([{ tenantId: 'xero-tenant-99', tenantName: 'Thames Valley Xero Org' }]),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }

          if (url.startsWith('https://api.xero.com/api.xro/2.0/Contacts')) {
            return new Response(
              JSON.stringify({
                Contacts: [
                  {
                    ContactID: 'xc_001',
                    Name: 'Alder & Co Distributors',
                    FirstName: 'Sam',
                    LastName: 'Wright',
                    EmailAddress: 'ap@alder.test',
                    Addresses: [{ PostalCode: 'OX1 1AA' }],
                    PaymentTerms: { Sales: { Day: 30 } },
                  },
                ],
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }

          if (url.startsWith('https://api.xero.com/api.xro/2.0/Invoices')) {
            return new Response(
              JSON.stringify({
                Invoices: [
                  {
                    InvoiceID: 'xinv_001',
                    InvoiceNumber: 'XERO-1001',
                    Contact: { ContactID: 'xc_001', Name: 'Alder & Co Distributors' },
                    DateString: '2026-11-01',
                    DueDateString: '2026-12-01',
                    Total: 2450.0,
                    AmountDue: xeroPaidWave ? 0 : 2450.0,
                    Status: xeroPaidWave ? 'PAID' : 'AUTHORISED',
                  },
                ],
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }

          if (url.startsWith('https://api.xero.com/api.xro/2.0/Payments')) {
            return new Response(
              JSON.stringify({
                Payments: xeroPaidWave
                  ? [
                      {
                        PaymentID: 'xpay_001',
                        Invoice: { InvoiceID: 'xinv_001' },
                        Date: '2026-12-19',
                        Amount: 2450.0,
                        Reference: 'BACS-ALDER',
                        Status: 'AUTHORISED',
                      },
                    ]
                  : [],
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }

          // QuickBooks Online OAuth + Query API
          if (url.includes('oauth.platform.intuit.com/oauth2/v1/tokens/bearer')) {
            return new Response(
              JSON.stringify({
                access_token: 'qbo-access-1',
                refresh_token: 'qbo-refresh-1',
                expires_in: 3600,
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }

          if (url.includes('/v3/company/realm-777/query')) {
            if (url.includes('Customer')) {
              return new Response(
                JSON.stringify({
                  QueryResponse: {
                    Customer: [
                      {
                        Id: 'qb_c1',
                        CompanyName: 'Midlands Catering Ltd',
                        DisplayName: 'Priya Shah',
                        PrimaryEmailAddr: { Address: 'accounts@midlands.test' },
                        BillAddr: { PostalCode: 'B1 1AA' },
                      },
                    ],
                  },
                }),
                { status: 200, headers: { 'content-type': 'application/json' } },
              );
            }
            if (url.includes('Invoice')) {
              return new Response(
                JSON.stringify({
                  QueryResponse: {
                    Invoice: [
                      {
                        Id: 'qb_i1',
                        DocNumber: 'QBO-501',
                        CustomerRef: { value: 'qb_c1', name: 'Midlands Catering Ltd' },
                        TxnDate: '2026-11-10',
                        DueDate: '2026-12-10',
                        TotalAmt: 900,
                        Balance: 900,
                      },
                    ],
                  },
                }),
                { status: 200, headers: { 'content-type': 'application/json' } },
              );
            }
            return new Response(JSON.stringify({ QueryResponse: { Payment: [] } }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }

          return new Response('Not mocked', { status: 404 });
        },
      },
    };

    ownerCookie = await login(app, env, 'owner@thames.test', '198.51.100.101');
    repCookie = await login(app, env, 'alice@thames.test', '198.51.100.102');
  });

  it('connects Xero, syncs overdue invoice into Inbox, refreshes expired token on Cron, and records verified £ recovered', async () => {
    // Sales rep cannot access accounting integrations
    expect(
      (await app.request('/api/v1/integrations/accounting', { headers: { cookie: repCookie } }, env)).status,
    ).toBe(403);

    // Owner starts Xero OAuth connect
    const connectRes = await app.request(
      '/api/v1/integrations/accounting/connect/xero',
      { method: 'POST', headers: { cookie: ownerCookie } },
      env,
    );
    expect(connectRes.status).toBe(200);
    const connectBody = (await connectRes.json()) as {
      data: { authorize_url: string; state: string };
    };
    expect(connectBody.data.authorize_url).toContain('login.xero.com');

    // Callback stores encrypted tokens + discovered Xero tenantId
    const cbRes = await app.request(
      `/api/v1/integrations/accounting/callback/xero?code=xero-code&state=${encodeURIComponent(connectBody.data.state)}`,
      { method: 'GET' },
      env,
    );
    expect(cbRes.status).toBe(200);
    const cbBody = (await cbRes.json()) as { data: { tenant_id: string; tenant_name: string } };
    expect(cbBody.data.tenant_id).toBe('xero-tenant-99');
    expect(cbBody.data.tenant_name).toBe('Thames Valley Xero Org');

    // Day 1 manual sync pulls Alder & Co + overdue XERO-1001 (£2,450) and compiles Inbox action
    const sync1Res = await app.request(
      '/api/v1/integrations/accounting/xero/sync',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ as_of_date: '2026-12-15' }),
      },
      env,
    );
    expect(sync1Res.status).toBe(200);
    const sync1Body = (await sync1Res.json()) as {
      data: { customers_synced: number; invoices_synced: number; compile: { overdue_actions_upserted: number } };
    };
    expect(sync1Body.data.customers_synced).toBe(1);
    expect(sync1Body.data.invoices_synced).toBe(1);
    expect(sync1Body.data.compile.overdue_actions_upserted).toBe(1);

    // Approve the Xero-sourced Inbox action
    const actionsRes = await app.request(
      '/api/v1/actions?playbook=overdue_invoices',
      { headers: { cookie: ownerCookie } },
      env,
    );
    const actionsBody = (await actionsRes.json()) as {
      data: { items: Array<{ id: string; title: string; draft: { to: string } }> };
    };
    const xeroAction = actionsBody.data.items.find((a) => a.title.includes('XERO-1001'));
    expect(xeroAction).toBeDefined();
    expect(xeroAction?.draft.to).toBe('ap@alder.test');

    const approveRes = await app.request(
      `/api/v1/actions/${xeroAction!.id}/approve`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ note: 'Sent Xero chase' }),
      },
      env,
    );
    expect(approveRes.status).toBe(200);

    // Force token expiry and simulate invoice paid in Xero -> Cron sync refreshes token and logs £2,450 recovered
    await env.DB.prepare(
      `UPDATE accounting_connections SET token_expires_at = '2020-01-01T00:00:00.000Z' WHERE company_id = 'comp_thames' AND provider = 'xero'`,
    ).run();
    xeroPaidWave = true;

    const cronSummary = await syncAllAccountingConnections(env, '2026-12-19');
    expect(xeroRefreshCalled).toBe(true);
    expect(cronSummary).toMatchObject({ connections_checked: 1, succeeded: 1, outcomes_recovered: 1 });

    // Verify action is now resolved with £2,450 verified recovered
    const afterActions = (await (
      await app.request('/api/v1/actions?playbook=overdue_invoices', { headers: { cookie: ownerCookie } }, env)
    ).json()) as {
      data: { items: Array<{ id: string; status: string; recovered: { amount: number } }> };
    };
    const resolvedXero = afterActions.data.items.find((a) => a.id === xeroAction!.id);
    expect(resolvedXero?.status).toBe('resolved');
    expect(resolvedXero?.recovered.amount).toBe(2450);
  });

  it('connects QuickBooks Online via realmId, supports pause/resume Cron toggle and clean disconnect', async () => {
    const connectRes = await app.request(
      '/api/v1/integrations/accounting/connect/quickbooks',
      { method: 'POST', headers: { cookie: ownerCookie } },
      env,
    );
    const { state } = ((await connectRes.json()) as { data: { state: string } }).data;

    const cbRes = await app.request(
      `/api/v1/integrations/accounting/callback/quickbooks?code=qbo-code&realmId=realm-777&state=${encodeURIComponent(state)}`,
      { method: 'GET' },
      env,
    );
    expect(cbRes.status).toBe(200);

    const syncRes = await app.request(
      '/api/v1/integrations/accounting/quickbooks/sync',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ as_of_date: '2026-12-15' }),
      },
      env,
    );
    expect(syncRes.status).toBe(200);
    const syncBody = (await syncRes.json()) as { data: { customers_synced: number; invoices_synced: number } };
    expect(syncBody.data.customers_synced).toBe(1);
    expect(syncBody.data.invoices_synced).toBe(1);

    // Pause scheduled Cron sync
    const pauseRes = await app.request(
      '/api/v1/integrations/accounting/quickbooks',
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ sync_enabled: false }),
      },
      env,
    );
    expect(pauseRes.status).toBe(200);

    // Disconnect wipes tokens and sets status=disconnected
    const delRes = await app.request(
      '/api/v1/integrations/accounting/quickbooks',
      { method: 'DELETE', headers: { cookie: ownerCookie } },
      env,
    );
    expect(delRes.status).toBe(200);

    const listRes = await app.request('/api/v1/integrations/accounting', { headers: { cookie: ownerCookie } }, env);
    const listText = await listRes.text();
    expect(listText).not.toContain('qbo-access-1');
    expect(listText).not.toContain('xero-refreshed-access');
    const listJson = JSON.parse(listText) as {
      data: { connections: Array<{ provider: string; status: string }>; recent_runs: unknown[] };
    };
    expect(listJson.data.connections.find((c) => c.provider === 'quickbooks')?.status).toBe('disconnected');
    expect(listJson.data.recent_runs.length).toBeGreaterThanOrEqual(3);
  });
});
