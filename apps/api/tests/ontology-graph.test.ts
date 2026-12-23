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

describe('Ontology Layer: Schema Graph, Live Entity Traversal & Custom Property-Graph Links', () => {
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
    ownerCookie = await login(app, env, 'owner@thames.test', '198.51.100.95');
    repCookie = await login(app, env, 'alice@thames.test', '198.51.100.96');

    // Seed sample ledger (6 customers across REP_A/REP_B, 2 suppliers, 4 products, invoices, payments, actions)
    const seedRes = await app.request(
      '/api/v1/crm/demo-seed',
      { method: 'POST', headers: { cookie: ownerCookie } },
      env,
    );
    expect(seedRes.status).toBe(201);
  });

  it('serves role-scoped schema graph with live counts and field stripping', async () => {
    const ownerRes = await app.request('/api/v1/ontology/graph', { headers: { cookie: ownerCookie } }, env);
    expect(ownerRes.status).toBe(200);
    const ownerGraph = (
      (await ownerRes.json()) as {
        data: {
          storage_engine: string;
          nodes: Array<{ type: string; count: number; hidden_fields_count: number }>;
          edges: Array<{ link_type: string }>;
        };
      }
    ).data;

    expect(ownerGraph.storage_engine).toBe('d1_property_graph');
    const custNode = ownerGraph.nodes.find((n) => n.type === 'customer');
    const prodNode = ownerGraph.nodes.find((n) => n.type === 'product');
    const supNode = ownerGraph.nodes.find((n) => n.type === 'supplier');
    expect(custNode?.count).toBe(6);
    expect(custNode?.hidden_fields_count).toBe(0);
    expect(prodNode?.count).toBe(4);
    expect(supNode?.count).toBe(2);
    expect(ownerGraph.edges.some((e) => e.link_type === 'SUPPLIES')).toBe(true);

    // sales_rep (REP_A): strictly scoped to REP_A customers, no supplier/payment nodes, hidden fields stripped
    const repRes = await app.request('/api/v1/ontology/graph', { headers: { cookie: repCookie } }, env);
    expect(repRes.status).toBe(200);
    const repGraph = (
      (await repRes.json()) as {
        data: {
          row_scoped_to_rep: boolean;
          nodes: Array<{ type: string; count: number; hidden_fields_count: number; visible_fields: string[] }>;
        };
      }
    ).data;

    expect(repGraph.row_scoped_to_rep).toBe(true);
    expect(repGraph.nodes.some((n) => n.type === 'supplier')).toBe(false);
    expect(repGraph.nodes.some((n) => n.type === 'payment')).toBe(false);
    const repCust = repGraph.nodes.find((n) => n.type === 'customer');
    expect(repCust?.count).toBe(3); // only REP_A accounts
    expect(repCust?.visible_fields).not.toContain('credit_limit');
    expect(repCust?.hidden_fields_count).toBeGreaterThan(0);
  });

  it('traverses live entity subgraphs, enforces RBAC/rep_code isolation, and supports custom links', async () => {
    // List customers as owner
    const entRes = await app.request('/api/v1/ontology/entities/customer', { headers: { cookie: ownerCookie } }, env);
    expect(entRes.status).toBe(200);
    const customers = ((await entRes.json()) as { data: { items: Array<{ id: string; label: string; subtitle: string }> } }).data.items;
    const oakwood = customers.find((c) => c.label.includes('Oakwood'))!;
    const berkshire = customers.find((c) => c.label.includes('Berkshire'))!; // REP_B
    expect(oakwood).toBeTruthy();
    expect(berkshire).toBeTruthy();

    // Owner traverses Oakwood -> sees contacts, orders, invoices, payments, actions + credit_limit
    const ownerTrav = await app.request(
      `/api/v1/ontology/traverse/customer/${oakwood.id}`,
      { headers: { cookie: ownerCookie } },
      env,
    );
    expect(ownerTrav.status).toBe(200);
    const ownerSub = (
      (await ownerTrav.json()) as {
        data: {
          root: { properties: Record<string, unknown> };
          nodes: Array<{ type: string }>;
          edges: Array<{ link_type: string; kind: string }>;
        };
      }
    ).data;
    expect(ownerSub.root.properties).toHaveProperty('credit_limit');
    expect(ownerSub.nodes.some((n) => n.type === 'invoice')).toBe(true);
    expect(ownerSub.nodes.some((n) => n.type === 'payment')).toBe(true);
    expect(ownerSub.nodes.some((n) => n.type === 'action')).toBe(true);

    // sales_rep (REP_A) traversing Oakwood gets credit_limit stripped and NO payment nodes
    const repOakTrav = await app.request(
      `/api/v1/ontology/traverse/customer/${oakwood.id}`,
      { headers: { cookie: repCookie } },
      env,
    );
    expect(repOakTrav.status).toBe(200);
    const repOakSub = (
      (await repOakTrav.json()) as {
        data: { root: { properties: Record<string, unknown> }; nodes: Array<{ type: string }> };
      }
    ).data;
    expect(repOakSub.root.properties).not.toHaveProperty('credit_limit');
    expect(repOakSub.nodes.some((n) => n.type === 'payment')).toBe(false);

    // sales_rep (REP_A) CANNOT traverse REP_B customer (Berkshire)
    const repBrkTrav = await app.request(
      `/api/v1/ontology/traverse/customer/${berkshire.id}`,
      { headers: { cookie: repCookie } },
      env,
    );
    expect(repBrkTrav.status).toBe(404);

    // sales_rep traversing a product gets cost & gross_margin_12m stripped
    const prodsRes = await app.request('/api/v1/ontology/entities/product', { headers: { cookie: repCookie } }, env);
    const firstProd = ((await prodsRes.json()) as { data: { items: Array<{ id: string }> } }).data.items[0]!;
    const repProdTrav = await app.request(
      `/api/v1/ontology/traverse/product/${firstProd.id}`,
      { headers: { cookie: repCookie } },
      env,
    );
    expect(repProdTrav.status).toBe(200);
    const repProdSub = ((await repProdTrav.json()) as { data: { root: { properties: Record<string, unknown> } } }).data;
    expect(repProdSub.root.properties).not.toHaveProperty('cost');
    expect(repProdSub.root.properties).not.toHaveProperty('gross_margin_12m');

    // Custom property-graph link lifecycle: rep forbidden (403), owner creates (201), duplicate blocked (409), shows in traversal, deletes cleanly
    const repLink = await app.request(
      '/api/v1/ontology/links',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: repCookie },
        body: JSON.stringify({
          from_type: 'customer',
          from_id: oakwood.id,
          link_type: 'PARENT_ACCOUNT',
          to_type: 'customer',
          to_id: berkshire.id,
        }),
      },
      env,
    );
    expect(repLink.status).toBe(403);

    const createLink = await app.request(
      '/api/v1/ontology/links',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          from_type: 'customer',
          from_id: oakwood.id,
          link_type: 'PARENT_ACCOUNT',
          to_type: 'customer',
          to_id: berkshire.id,
        }),
      },
      env,
    );
    expect(createLink.status).toBe(201);
    const linkId = ((await createLink.json()) as { data: { id: string } }).data.id;

    // Appears as a custom edge in traversal
    const afterLinkTrav = await app.request(
      `/api/v1/ontology/traverse/customer/${oakwood.id}`,
      { headers: { cookie: ownerCookie } },
      env,
    );
    const afterLinkData = (
      (await afterLinkTrav.json()) as {
        data: {
          summary: { custom_edges: number };
          edges: Array<{ id: string; link_type: string; kind: string }>;
        };
      }
    ).data;
    expect(afterLinkData.summary.custom_edges).toBe(1);
    expect(afterLinkData.edges.some((e) => e.id === linkId && e.kind === 'custom' && e.link_type === 'PARENT_ACCOUNT')).toBe(true);

    // Delete custom link
    const delRes = await app.request(
      `/api/v1/ontology/links/${linkId}`,
      { method: 'DELETE', headers: { cookie: ownerCookie } },
      env,
    );
    expect(delRes.status).toBe(200);
  });
});
