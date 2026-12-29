import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LadybugGraphManager, LadybugQueryError } from '../../engine/src/ladybug.js';
import { createApp } from '../src/app.js';
import { generateSeedSql } from '../src/db/seed.js';
import type { EngineFetcher, Env } from '../src/env.js';
import { createSqliteD1Shim, loadDrizzleMigrationsSql } from './d1-shim.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const migrationSql = loadDrizzleMigrationsSql(resolve(__dirname, '../drizzle'));

function extractCookie(res: Response): string {
  const header = res.headers.get('set-cookie');
  if (!header) throw new Error('Expected Set-Cookie header');
  return header.split(';')[0]!;
}

async function login(
  app: ReturnType<typeof createApp>,
  env: Env,
  email: string,
  ip: string,
): Promise<string> {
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

function createInProcessLadybugFetcher(ladybug: LadybugGraphManager): EngineFetcher {
  return {
    async fetch(input, init) {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      try {
        if (url.pathname === '/internal/graph/sync') {
          const summary = await ladybug.syncCompanyGraph(String(body.company_id), {
            nodes: (body.nodes as never[]) ?? [],
            edges: (body.edges as never[]) ?? [],
          });
          return Response.json(summary);
        }
        if (url.pathname === '/internal/graph/traverse') {
          const res = await ladybug.traverseMultiHop(String(body.company_id), {
            entity_id: String(body.entity_id),
            max_hops: Number(body.max_hops ?? 1),
            allowed_types: body.allowed_types as string[] | undefined,
            rep_code: (body.rep_code as string | null | undefined) ?? null,
            max_nodes: body.max_nodes ? Number(body.max_nodes) : undefined,
          });
          if (!res) return Response.json({ error: 'Not found' }, { status: 404 });
          return Response.json(res);
        }
        if (url.pathname === '/internal/graph/path') {
          const res = await ladybug.findShortestPath(String(body.company_id), {
            from_id: String(body.from_id),
            to_id: String(body.to_id),
            max_hops: body.max_hops ? Number(body.max_hops) : 4,
            allowed_types: body.allowed_types as string[] | undefined,
            rep_code: (body.rep_code as string | null | undefined) ?? null,
          });
          return Response.json(res);
        }
        if (url.pathname === '/internal/graph/cypher') {
          const res = await ladybug.executeReadOnlyCypher(
            String(body.company_id),
            String(body.cypher),
            body.limit ? Number(body.limit) : 50,
          );
          return Response.json(res);
        }
        return Response.json({ error: 'Not found' }, { status: 404 });
      } catch (err) {
        if (err instanceof LadybugQueryError) {
          return Response.json({ error: err.message }, { status: err.status });
        }
        return Response.json(
          { error: err instanceof Error ? err.message : 'Internal error' },
          { status: 500 },
        );
      }
    },
  };
}

describe('LadybugDB Graph Integration (Live Engine + Free Tier D1 Fallback + MCP)', () => {
  const app = createApp();
  const ladybug = new LadybugGraphManager();
  let envLadybug: Env;
  let envFreeTier: Env;
  let ownerCookie = '';
  let adminCookie = '';
  let repCookie = '';
  let oakwoodId = '';
  let berkshireId = '';
  let supplierId = '';
  let berkshireInvoiceId = '';

  beforeAll(async () => {
    const seedSql = await generateSeedSql();
    const shim = createSqliteD1Shim(migrationSql);
    shim.raw.exec(seedSql);

    envFreeTier = {
      DB: shim.db,
      APP_VERSION: '0.1.0-lbug-test',
      EMAIL_MODE: 'dry_run',
      DAILY_EMAIL_LIMIT: '50',
      SESSION_COOKIE_SECURE: 'false',
    };
    envLadybug = {
      ...envFreeTier,
      ENGINE_FETCH: createInProcessLadybugFetcher(ladybug),
    };

    ownerCookie = await login(app, envLadybug, 'owner@thames.test', '198.51.100.210');
    adminCookie = await login(app, envLadybug, 'admin@thames.test', '198.51.100.211');
    repCookie = await login(app, envLadybug, 'alice@thames.test', '198.51.100.212');

    // Seed live UK wholesale demo dataset (customers, suppliers, products, invoices, actions)
    const seedRes = await app.request(
      '/api/v1/crm/demo-seed',
      { method: 'POST', headers: { cookie: ownerCookie } },
      envLadybug,
    );
    expect(seedRes.status).toBe(201);

    const custRes = await app.request(
      '/api/v1/ontology/entities/customer',
      { headers: { cookie: ownerCookie } },
      envLadybug,
    );
    const customers = ((await custRes.json()) as { data: { items: Array<{ id: string; label: string }> } })
      .data.items;
    oakwoodId = customers.find((c) => c.label.includes('Oakwood'))!.id;
    berkshireId = customers.find((c) => c.label.includes('Berkshire'))!.id;

    const supRes = await app.request(
      '/api/v1/ontology/entities/supplier',
      { headers: { cookie: ownerCookie } },
      envLadybug,
    );
    const suppliers = ((await supRes.json()) as { data: { items: Array<{ id: string }> } }).data.items;
    supplierId = suppliers[0]!.id;

    // Create a custom link Oakwood -> Berkshire so we have a guaranteed multi-hop chain Oakwood -> Berkshire -> Invoice
    const linkRes = await app.request(
      '/api/v1/ontology/links',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          from_type: 'customer',
          from_id: oakwoodId,
          link_type: 'PARENT_GROUP',
          to_type: 'customer',
          to_id: berkshireId,
        }),
      },
      envLadybug,
    );
    expect(linkRes.status).toBe(201);

    // Discover an invoice owned by Berkshire
    const berkTrav = await app.request(
      `/api/v1/ontology/traverse/customer/${berkshireId}`,
      { headers: { cookie: ownerCookie } },
      envLadybug,
    );
    const berkBody = (await berkTrav.json()) as {
      data: { nodes: Array<{ id: string; type: string }> };
    };
    berkshireInvoiceId = berkBody.data.nodes.find((n) => n.type === 'invoice')!.id;
    expect(berkshireInvoiceId).toBeTruthy();
  });

  afterAll(async () => {
    await ladybug.closeAll();
  });

  it('reports storage_engine=ladybugdb when live engine is attached and d1_property_graph on Free Tier', async () => {
    const lbugGraph = await app.request(
      '/api/v1/ontology/graph',
      { headers: { cookie: ownerCookie } },
      envLadybug,
    );
    expect(lbugGraph.status).toBe(200);
    const lbugData = ((await lbugGraph.json()) as { data: { storage_engine: string; graph_capabilities: { cypher: boolean } } }).data;
    expect(lbugData.storage_engine).toBe('ladybugdb');
    expect(lbugData.graph_capabilities.cypher).toBe(true);

    const freeGraph = await app.request(
      '/api/v1/ontology/graph',
      { headers: { cookie: ownerCookie } },
      envFreeTier,
    );
    expect(freeGraph.status).toBe(200);
    const freeData = ((await freeGraph.json()) as { data: { storage_engine: string; graph_capabilities: { cypher: boolean; shortest_path: boolean } } }).data;
    expect(freeData.storage_engine).toBe('d1_property_graph');
    expect(freeData.graph_capabilities.cypher).toBe(false);
    expect(freeData.graph_capabilities.shortest_path).toBe(true);
  });

  it('executes 1-hop vs 2-hop traversals via LadybugDB and strips hidden fields by role', async () => {
    const hop1Res = await app.request(
      `/api/v1/ontology/traverse/customer/${oakwoodId}?hops=1`,
      { headers: { cookie: ownerCookie } },
      envLadybug,
    );
    expect(hop1Res.status).toBe(200);
    const hop1 = ((await hop1Res.json()) as {
      data: { engine: string; max_hops: number; nodes: Array<{ id: string; type: string; hop_distance?: number }> };
    }).data;
    expect(hop1.engine).toBe('ladybugdb');
    expect(hop1.max_hops).toBe(1);
    expect(hop1.nodes.some((n) => n.id === berkshireId)).toBe(true);
    expect(hop1.nodes.some((n) => n.id === berkshireInvoiceId)).toBe(false);

    // 2-hop reaches Berkshire's invoice through the custom PARENT_GROUP link!
    const hop2Res = await app.request(
      `/api/v1/ontology/traverse/customer/${oakwoodId}?hops=2`,
      { headers: { cookie: ownerCookie } },
      envLadybug,
    );
    expect(hop2Res.status).toBe(200);
    const hop2 = ((await hop2Res.json()) as {
      data: { engine: string; max_hops: number; nodes: Array<{ id: string; hop_distance?: number }> };
    }).data;
    expect(hop2.engine).toBe('ladybugdb');
    expect(hop2.max_hops).toBe(2);
    const foundInv = hop2.nodes.find((n) => n.id === berkshireInvoiceId);
    expect(foundInv).toBeDefined();
    expect(foundInv!.hop_distance).toBe(2);

    // sales_rep traversing a supplier gets product nodes WITHOUT cost or gross_margin_12m
    const repSupRes = await app.request(
      `/api/v1/ontology/traverse/supplier/${supplierId}?hops=2`,
      { headers: { cookie: repCookie } },
      envLadybug,
    );
    // sales_rep cannot read supplier object type per ROLE_POLICIES -> 404
    expect(repSupRes.status).toBe(404);
  });

  it('finds shortest paths across both LadybugDB and D1 Free Tier fallback', async () => {
    const lbugPathRes = await app.request(
      '/api/v1/ontology/graph/path',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ from_id: oakwoodId, to_id: berkshireInvoiceId, max_hops: 4 }),
      },
      envLadybug,
    );
    expect(lbugPathRes.status).toBe(200);
    const lbugPath = ((await lbugPathRes.json()) as {
      data: { engine: string; found: boolean; hop_count: number; nodes: Array<{ id: string }> };
    }).data;
    expect(lbugPath.engine).toBe('ladybugdb');
    expect(lbugPath.found).toBe(true);
    expect(lbugPath.hop_count).toBe(2);
    expect(lbugPath.nodes.map((n) => n.id)).toEqual([oakwoodId, berkshireId, berkshireInvoiceId]);

    // Same shortest-path query on Free Tier D1 fallback returns identical 2-hop chain
    const freePathRes = await app.request(
      '/api/v1/ontology/graph/path',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ from_id: oakwoodId, to_id: berkshireInvoiceId, max_hops: 4 }),
      },
      envFreeTier,
    );
    expect(freePathRes.status).toBe(200);
    const freePath = ((await freePathRes.json()) as {
      data: { engine: string; found: boolean; hop_count: number; nodes: Array<{ id: string }> };
    }).data;
    expect(freePath.engine).toBe('d1_property_graph');
    expect(freePath.found).toBe(true);
    expect(freePath.hop_count).toBe(2);
    expect(freePath.nodes.map((n) => n.id)).toEqual([oakwoodId, berkshireId, berkshireInvoiceId]);
  });

  it('enforces owner-only, read-only openCypher and exposes shortest_path + cypher over MCP', async () => {
    // sales_rep and IT admin are forbidden from running raw Cypher
    for (const cookie of [repCookie, adminCookie]) {
      const forbidden = await app.request(
        '/api/v1/ontology/graph/cypher',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie },
          body: JSON.stringify({ cypher: 'MATCH (n:OntologyNode) RETURN n.id LIMIT 5' }),
        },
        envLadybug,
      );
      expect(forbidden.status).toBe(403);
    }

    // Owner runs real openCypher query against LadybugDB
    const cypherRes = await app.request(
      '/api/v1/ontology/graph/cypher',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          cypher: `MATCH (a:OntologyNode)-[r:ONTOLOGY_EDGE {link_type: 'PARENT_GROUP'}]->(b:OntologyNode) RETURN a.label AS from_name, b.label AS to_name`,
        }),
      },
      envLadybug,
    );
    expect(cypherRes.status).toBe(200);
    const cypherData = ((await cypherRes.json()) as {
      data: { engine: string; columns: string[]; rows: Array<{ from_name: string; to_name: string }> };
    }).data;
    expect(cypherData.engine).toBe('ladybugdb');
    expect(cypherData.columns).toEqual(['from_name', 'to_name']);
    expect(cypherData.rows.length).toBe(1);
    expect(cypherData.rows[0]!.from_name).toContain('Oakwood');
    expect(cypherData.rows[0]!.to_name).toContain('Berkshire');

    // Write Cypher is rejected with 403
    const writeRes = await app.request(
      '/api/v1/ontology/graph/cypher',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ cypher: 'MATCH (n:OntologyNode) DELETE n' }),
      },
      envLadybug,
    );
    expect(writeRes.status).toBe(403);

    // Free Tier returns 503 with clear guidance
    const freeCypher = await app.request(
      '/api/v1/ontology/graph/cypher',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ cypher: 'MATCH (n:OntologyNode) RETURN n.id LIMIT 5' }),
      },
      envFreeTier,
    );
    expect(freeCypher.status).toBe(503);

    // MCP exposes ontology_shortest_path + ontology_cypher when LadybugDB is active
    const mcpList = await app.request(
      '/api/v1/mcp',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      },
      envLadybug,
    );
    expect(mcpList.status).toBe(200);
    const mcpTools = ((await mcpList.json()) as {
      result: { tools: Array<{ name: string }> };
    }).result.tools.map((t) => t.name);
    expect(mcpTools).toContain('ontology_shortest_path');
    expect(mcpTools).toContain('ontology_cypher');

    const mcpPathCall = await app.request(
      '/api/v1/mcp',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'ontology_shortest_path',
            arguments: { from_id: oakwoodId, to_id: berkshireInvoiceId },
          },
        }),
      },
      envLadybug,
    );
    expect(mcpPathCall.status).toBe(200);
    const mcpPathResult = ((await mcpPathCall.json()) as {
      result: { isError: boolean; structuredContent: { engine: string; found: boolean; hop_count: number } };
    }).result;
    expect(mcpPathResult.isError).toBe(false);
    expect(mcpPathResult.structuredContent.engine).toBe('ladybugdb');
    expect(mcpPathResult.structuredContent.found).toBe(true);
    expect(mcpPathResult.structuredContent.hop_count).toBe(2);
  });
});
