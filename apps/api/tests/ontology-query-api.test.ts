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
  expect(res.status).toBe(200);
  return extractCookie(res);
}

describe('Ontology Pillar 3: Governed Query API, Manifest & Action Execution via Bearer API Keys', () => {
  let env: Env;
  const app = createApp();
  let ownerCookie: string;
  let repCookie: string;
  let readOnlyKey: string;
  let readOnlyKeyId: string;
  let agentExecKey: string;
  let oakwoodId: string;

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
    ownerCookie = await login(app, env, 'owner@thames.test', '198.51.100.115');
    repCookie = await login(app, env, 'alice@thames.test', '198.51.100.116');

    const seedRes = await app.request(
      '/api/v1/crm/demo-seed',
      { method: 'POST', headers: { cookie: ownerCookie } },
      env,
    );
    expect(seedRes.status).toBe(201);

    // Define two custom properties on customer (one visible, one masked from sales_rep)
    await app.request(
      '/api/v1/ontology/properties',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          object_type: 'customer',
          key: 'account_tier',
          label: 'Account Tier',
          value_type: 'enum',
          enum_options: ['VIP', 'Standard', 'Wholesale'],
        }),
      },
      env,
    );
    await app.request(
      '/api/v1/ontology/properties',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          object_type: 'customer',
          key: 'rebate_bps',
          label: 'Rebate (bps)',
          value_type: 'number',
          hidden_roles: ['sales_rep'],
        }),
      },
      env,
    );

    const entRes = await app.request('/api/v1/ontology/entities/customer', { headers: { cookie: ownerCookie } }, env);
    const customers = ((await entRes.json()) as { data: { items: Array<{ id: string; label: string }> } }).data.items;
    oakwoodId = customers.find((c) => c.label.includes('Oakwood'))!.id;

    await app.request(
      `/api/v1/ontology/entities/customer/${oakwoodId}/properties/account_tier`,
      {
        method: 'PUT',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ value: 'VIP' }),
      },
      env,
    );

    // Provision scoped Bearer API keys
    const roRes = await app.request(
      '/api/v1/ops/api-keys',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ name: 'BI Reader Agent', scopes: ['ontology:read'] }),
      },
      env,
    );
    expect(roRes.status).toBe(201);
    const roData = ((await roRes.json()) as { data: { id: string; api_key: string } }).data;
    readOnlyKey = roData.api_key;
    readOnlyKeyId = roData.id;

    const execRes = await app.request(
      '/api/v1/ops/api-keys',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          name: 'Autonomous Ops MCP',
          scopes: ['ontology:read', 'ontology:execute'],
        }),
      },
      env,
    );
    expect(execRes.status).toBe(201);
    agentExecKey = ((await execRes.json()) as { data: { api_key: string } }).data.api_key;
  });

  it('serves manifest and structured queries via Bearer API key and blocks RBAC field-inference attacks', async () => {
    // 1. Manifest via read-only Bearer key
    const manifestRes = await app.request(
      '/api/v1/ontology/manifest',
      { headers: { authorization: `Bearer ${readOnlyKey}` } },
      env,
    );
    expect(manifestRes.status).toBe(200);
    const manifest = (
      (await manifestRes.json()) as {
        data: {
          schema_version: string;
          objects: Array<{ type: string; custom_properties: Array<{ filter_field: string }> }>;
          executable_actions: Array<{ action_type: string }>;
        };
      }
    ).data;
    expect(manifest.schema_version).toBe('yastr.ontology.v1');
    const custManifest = manifest.objects.find((o) => o.type === 'customer')!;
    expect(custManifest.custom_properties.some((p) => p.filter_field === 'custom.account_tier')).toBe(true);
    expect(manifest.executable_actions.some((a) => a.action_type === 'approve_action')).toBe(true);

    // 2. Structured query filtering on custom.account_tier + include_links via Bearer key
    const queryRes = await app.request(
      '/api/v1/ontology/query',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${readOnlyKey}`,
        },
        body: JSON.stringify({
          object_type: 'customer',
          filters: [{ field: 'custom.account_tier', op: 'eq', value: 'VIP' }],
          include_links: true,
        }),
      },
      env,
    );
    expect(queryRes.status).toBe(200);
    const queryData = (
      (await queryRes.json()) as {
        data: {
          total_matched: number;
          items: Array<{
            id: string;
            custom_properties: Record<string, unknown>;
            links: Array<{ link_type: string; target_type: string }>;
          }>;
        };
      }
    ).data;
    expect(queryData.total_matched).toBe(1);
    expect(queryData.items[0]!.id).toBe(oakwoodId);
    expect(queryData.items[0]!.custom_properties.account_tier).toBe('VIP');
    expect(queryData.items[0]!.links.some((l) => l.link_type === 'BILLED_BY')).toBe(true);
    expect(queryData.items[0]!.links.some((l) => l.link_type === 'TRIGGERED_ACTION')).toBe(true);

    // 3. Anti-inference RBAC guard: sales_rep CANNOT filter on hidden built-in or masked custom fields
    const repHiddenBuiltIn = await app.request(
      '/api/v1/ontology/query',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: repCookie },
        body: JSON.stringify({
          object_type: 'customer',
          filters: [{ field: 'credit_limit_gbp', op: 'gt', value: 1000 }],
        }),
      },
      env,
    );
    expect(repHiddenBuiltIn.status).toBe(403);

    const repHiddenCustom = await app.request(
      '/api/v1/ontology/query',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: repCookie },
        body: JSON.stringify({
          object_type: 'customer',
          filters: [{ field: 'custom.rebate_bps', op: 'gte', value: 100 }],
        }),
      },
      env,
    );
    expect(repHiddenCustom.status).toBe(403);

    // sales_rep cannot query supplier objects at all
    const repSupplier = await app.request(
      '/api/v1/ontology/query',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: repCookie },
        body: JSON.stringify({ object_type: 'supplier' }),
      },
      env,
    );
    expect(repSupplier.status).toBe(403);

    // sales_rep query on customers returns only REP_A rows with credit_limit stripped
    const repCust = await app.request(
      '/api/v1/ontology/query',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: repCookie },
        body: JSON.stringify({ object_type: 'customer' }),
      },
      env,
    );
    expect(repCust.status).toBe(200);
    const repCustData = (
      (await repCust.json()) as {
        data: {
          row_scoped_to_rep: boolean;
          total_matched: number;
          items: Array<{ properties: Record<string, unknown> }>;
        };
      }
    ).data;
    expect(repCustData.row_scoped_to_rep).toBe(true);
    expect(repCustData.total_matched).toBe(3);
    expect(repCustData.items[0]!.properties).not.toHaveProperty('credit_limit');
  });

  it('enforces ontology:execute scope, executes dry-run & live governed actions, and honors key revocation', async () => {
    // Query open overdue action for Oakwood using agent key
    const actQuery = await app.request(
      '/api/v1/ontology/query',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${agentExecKey}` },
        body: JSON.stringify({
          object_type: 'action',
          filters: [
            { field: 'playbook', op: 'eq', value: 'overdue_invoices' },
            { field: 'status', op: 'eq', value: 'open' },
          ],
        }),
      },
      env,
    );
    expect(actQuery.status).toBe(200);
    const openOverdue = ((await actQuery.json()) as { data: { items: Array<{ id: string }> } }).data.items[0]!;
    expect(openOverdue).toBeTruthy();

    // 1. Read-only key is FORBIDDEN from executing actions (403)
    const roExec = await app.request(
      '/api/v1/ontology/actions/execute',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${readOnlyKey}` },
        body: JSON.stringify({
          action_type: 'approve_action',
          action_id: openOverdue.id,
          dry_run: true,
        }),
      },
      env,
    );
    expect(roExec.status).toBe(403);

    // 2. sales_rep cannot approve overdue_invoices via ontology execute (403)
    const repApprove = await app.request(
      '/api/v1/ontology/actions/execute',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: repCookie },
        body: JSON.stringify({
          action_type: 'approve_action',
          action_id: openOverdue.id,
          dry_run: true,
        }),
      },
      env,
    );
    expect(repApprove.status).toBe(403);

    // 3. Dry-run approve via ontology:execute key validates eligibility without mutating
    const dryApprove = await app.request(
      '/api/v1/ontology/actions/execute',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${agentExecKey}` },
        body: JSON.stringify({
          action_type: 'approve_action',
          action_id: openOverdue.id,
          dry_run: true,
        }),
      },
      env,
    );
    expect(dryApprove.status).toBe(200);
    const dryData = ((await dryApprove.json()) as { data: { dry_run: boolean; eligible: boolean } }).data;
    expect(dryData.dry_run).toBe(true);
    expect(dryData.eligible).toBe(true);

    // 4. Live approve via ontology:execute key dispatches email & transitions action to done
    const liveApprove = await app.request(
      '/api/v1/ontology/actions/execute',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${agentExecKey}` },
        body: JSON.stringify({
          action_type: 'approve_action',
          action_id: openOverdue.id,
        }),
      },
      env,
    );
    expect(liveApprove.status).toBe(200);
    const liveData = ((await liveApprove.json()) as { data: { executed: boolean; status: string } }).data;
    expect(liveData.executed).toBe(true);
    expect(liveData.status).toBe('done');

    // 5. Execute create_task + set_custom_property via Bearer key
    const taskRes = await app.request(
      '/api/v1/ontology/actions/execute',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${agentExecKey}` },
        body: JSON.stringify({
          action_type: 'create_task',
          customer_id: oakwoodId,
          title: 'Follow up with Oakwood accounts payable',
          due_date: '2026-12-30',
        }),
      },
      env,
    );
    expect(taskRes.status).toBe(201);

    const propRes = await app.request(
      '/api/v1/ontology/actions/execute',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${agentExecKey}` },
        body: JSON.stringify({
          action_type: 'set_custom_property',
          object_type: 'customer',
          object_id: oakwoodId,
          key: 'account_tier',
          value: 'Wholesale',
        }),
      },
      env,
    );
    expect(propRes.status).toBe(200);

    // 6. Revoking readOnlyKey immediately blocks further access (401)
    const revRes = await app.request(
      `/api/v1/ops/api-keys/${readOnlyKeyId}`,
      { method: 'DELETE', headers: { cookie: ownerCookie } },
      env,
    );
    expect(revRes.status).toBe(200);

    const afterRevoke = await app.request(
      '/api/v1/ontology/manifest',
      { headers: { authorization: `Bearer ${readOnlyKey}` } },
      env,
    );
    expect(afterRevoke.status).toBe(401);
  });
});
