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

describe('Ontology Pillar 2: Extensible Company Schema, RBAC Masks & Playbook Interpolation', () => {
  let env: Env;
  const app = createApp();
  let ownerCookie: string;
  let repCookie: string;
  let oakwoodId: string;
  let berkshireId: string;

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
    ownerCookie = await login(app, env, 'owner@thames.test', '198.51.100.105');
    repCookie = await login(app, env, 'alice@thames.test', '198.51.100.106');

    const seedRes = await app.request(
      '/api/v1/crm/demo-seed',
      { method: 'POST', headers: { cookie: ownerCookie } },
      env,
    );
    expect(seedRes.status).toBe(201);

    const entRes = await app.request('/api/v1/ontology/entities/customer', { headers: { cookie: ownerCookie } }, env);
    const customers = ((await entRes.json()) as { data: { items: Array<{ id: string; label: string }> } }).data.items;
    oakwoodId = customers.find((c) => c.label.includes('Oakwood'))!.id;
    berkshireId = customers.find((c) => c.label.includes('Berkshire'))!.id;
    expect(oakwoodId).toBeTruthy();
    expect(berkshireId).toBeTruthy();
  });

  it('defines typed properties, enforces RBAC visibility masks and strict value validation, interpolates into playbooks, and cascades on delete', async () => {
    // 1. sales_rep cannot define properties
    const repCreate = await app.request(
      '/api/v1/ontology/properties',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: repCookie },
        body: JSON.stringify({
          object_type: 'customer',
          key: 'account_tier',
          label: 'Account Tier',
          value_type: 'enum',
          enum_options: ['VIP', 'Standard'],
        }),
      },
      env,
    );
    expect(repCreate.status).toBe(403);

    // 2. Built-in reserved field names are rejected
    const reservedRes = await app.request(
      '/api/v1/ontology/properties',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          object_type: 'customer',
          key: 'credit_limit',
          label: 'Credit Limit',
          value_type: 'number',
        }),
      },
      env,
    );
    expect(reservedRes.status).toBe(400);

    // 3. Owner creates customer.account_tier (enum, visible to all) and customer.rebate_bps (number, masked from sales_rep)
    const tierRes = await app.request(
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
    expect(tierRes.status).toBe(201);
    const tierDef = ((await tierRes.json()) as { data: { id: string; template_var: string } }).data;
    expect(tierDef.template_var).toBe('{{custom_account_tier}}');

    // Duplicate key returns 409
    const dupRes = await app.request(
      '/api/v1/ontology/properties',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          object_type: 'customer',
          key: 'account_tier',
          label: 'Duplicate',
          value_type: 'string',
        }),
      },
      env,
    );
    expect(dupRes.status).toBe(409);

    const rebateRes = await app.request(
      '/api/v1/ontology/properties',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          object_type: 'customer',
          key: 'rebate_bps',
          label: 'Annual Rebate (bps)',
          value_type: 'number',
          hidden_roles: ['sales_rep'],
        }),
      },
      env,
    );
    expect(rebateRes.status).toBe(201);
    const rebateDefId = ((await rebateRes.json()) as { data: { id: string } }).data.id;

    // 4. Role visibility check on GET /ontology/properties & GET /ontology/graph
    const repListRes = await app.request(
      '/api/v1/ontology/properties?object_type=customer',
      { headers: { cookie: repCookie } },
      env,
    );
    expect(repListRes.status).toBe(200);
    const repListData = (
      (await repListRes.json()) as {
        data: { items: Array<{ key: string }>; hidden_count_by_type: { customer: number } };
      }
    ).data;
    expect(repListData.items.map((i) => i.key)).toEqual(['account_tier']);
    expect(repListData.hidden_count_by_type.customer).toBe(1);

    const repGraphRes = await app.request('/api/v1/ontology/graph', { headers: { cookie: repCookie } }, env);
    const repGraph = (
      (await repGraphRes.json()) as {
        data: { nodes: Array<{ type: string; custom_properties: Array<{ key: string }> }> };
      }
    ).data;
    const repCustNode = repGraph.nodes.find((n) => n.type === 'customer')!;
    expect(repCustNode.custom_properties.map((p) => p.key)).toEqual(['account_tier']);

    // 5. Validation & RBAC on setting values
    const badEnum = await app.request(
      `/api/v1/ontology/entities/customer/${oakwoodId}/properties/account_tier`,
      {
        method: 'PUT',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ value: 'Platinum' }),
      },
      env,
    );
    expect(badEnum.status).toBe(400);

    const repHiddenWrite = await app.request(
      `/api/v1/ontology/entities/customer/${oakwoodId}/properties/rebate_bps`,
      {
        method: 'PUT',
        headers: { 'content-type': 'application/json', cookie: repCookie },
        body: JSON.stringify({ value: 500 }),
      },
      env,
    );
    expect(repHiddenWrite.status).toBe(403);

    // sales_rep (REP_A) cannot edit REP_B customer (Berkshire)
    const repOtherRepWrite = await app.request(
      `/api/v1/ontology/entities/customer/${berkshireId}/properties/account_tier`,
      {
        method: 'PUT',
        headers: { 'content-type': 'application/json', cookie: repCookie },
        body: JSON.stringify({ value: 'VIP' }),
      },
      env,
    );
    expect(repOtherRepWrite.status).toBe(404);

    // Valid writes by owner
    const setTier = await app.request(
      `/api/v1/ontology/entities/customer/${oakwoodId}/properties/account_tier`,
      {
        method: 'PUT',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ value: 'VIP' }),
      },
      env,
    );
    expect(setTier.status).toBe(200);

    const setRebate = await app.request(
      `/api/v1/ontology/entities/customer/${oakwoodId}/properties/rebate_bps`,
      {
        method: 'PUT',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ value: 350 }),
      },
      env,
    );
    expect(setRebate.status).toBe(200);

    // 6. Traversal returns both to owner, masks rebate_bps from sales_rep
    const ownerTrav = await app.request(
      `/api/v1/ontology/traverse/customer/${oakwoodId}`,
      { headers: { cookie: ownerCookie } },
      env,
    );
    const ownerTravData = (
      (await ownerTrav.json()) as {
        data: { custom_properties: Array<{ key: string; value: unknown }> };
      }
    ).data;
    expect(ownerTravData.custom_properties).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'account_tier', value: 'VIP' }),
        expect.objectContaining({ key: 'rebate_bps', value: 350 }),
      ]),
    );

    const repTrav = await app.request(
      `/api/v1/ontology/traverse/customer/${oakwoodId}`,
      { headers: { cookie: repCookie } },
      env,
    );
    const repTravData = (
      (await repTrav.json()) as {
        data: {
          root: { properties: Record<string, unknown> };
          custom_properties: Array<{ key: string; value: unknown }>;
        };
      }
    ).data;
    expect(repTravData.custom_properties.map((p) => p.key)).toEqual(['account_tier']);
    expect(repTravData.root.properties).not.toHaveProperty('custom:rebate_bps');

    // 7. Playbook compiler deterministically interpolates {{custom_<key>}} into email drafts!
    const patchRule = await app.request(
      '/api/v1/crm/rules/overdue_invoices',
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          body_template:
            'Hi {{contact_person}}, Tier: {{custom_account_tier}} (Rebate: {{custom_rebate_bps}}bps). Invoice {{invoice_number}} is overdue.',
        }),
      },
      env,
    );
    expect(patchRule.status).toBe(200);

    const compilePreview = await app.request(
      '/api/v1/crm/compile',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ dry_run: true }),
      },
      env,
    );
    expect(compilePreview.status).toBe(200);
    const previewItems = (
      (await compilePreview.json()) as {
        data: {
          preview: Array<{ playbook: string; subject_id: string; draft: { body: string } }>;
        };
      }
    ).data.preview;
    const oakwoodOverdue = previewItems.find(
      (p) => p.playbook === 'overdue_invoices' && p.subject_id === oakwoodId,
    );
    expect(oakwoodOverdue).toBeTruthy();
    expect(oakwoodOverdue!.draft.body).toContain('Tier: VIP (Rebate: 350bps)');

    // 8. Delete property definition cascades stored values
    const repDel = await app.request(
      `/api/v1/ontology/properties/${rebateDefId}`,
      { method: 'DELETE', headers: { cookie: repCookie } },
      env,
    );
    expect(repDel.status).toBe(403);

    const ownerDel = await app.request(
      `/api/v1/ontology/properties/${rebateDefId}`,
      { method: 'DELETE', headers: { cookie: ownerCookie } },
      env,
    );
    expect(ownerDel.status).toBe(200);

    const afterDelTrav = await app.request(
      `/api/v1/ontology/traverse/customer/${oakwoodId}`,
      { headers: { cookie: ownerCookie } },
      env,
    );
    const afterDelProps = (
      (await afterDelTrav.json()) as {
        data: { custom_properties: Array<{ key: string }> };
      }
    ).data.custom_properties;
    expect(afterDelProps.map((p) => p.key)).toEqual(['account_tier']);
  });
});
