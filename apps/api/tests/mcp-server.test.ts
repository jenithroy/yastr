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

async function rpc(
  app: ReturnType<typeof createApp>,
  env: Env,
  headers: Record<string, string>,
  method: string,
  params?: Record<string, unknown>,
  id: number | string = 1,
) {
  return app.request(
    '/api/v1/mcp',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) }),
    },
    env,
  );
}

describe('Ontology Pillar 4: Native Remote MCP Server (Streamable HTTP JSON-RPC 2.0)', () => {
  let env: Env;
  const app = createApp();
  let ownerCookie: string;
  let repCookie: string;
  let readKey: string;
  let execKey: string;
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
    ownerCookie = await login(app, env, 'owner@thames.test', '198.51.100.125');
    repCookie = await login(app, env, 'alice@thames.test', '198.51.100.126');

    const seedRes = await app.request(
      '/api/v1/crm/demo-seed',
      { method: 'POST', headers: { cookie: ownerCookie } },
      env,
    );
    expect(seedRes.status).toBe(201);

    const entRes = await app.request('/api/v1/ontology/entities/customer', { headers: { cookie: ownerCookie } }, env);
    const customers = ((await entRes.json()) as { data: { items: Array<{ id: string; label: string }> } }).data.items;
    oakwoodId = customers.find((c) => c.label.includes('Oakwood'))!.id;

    const roRes = await app.request(
      '/api/v1/ops/api-keys',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ name: 'MCP Read Agent', scopes: ['ontology:read'] }),
      },
      env,
    );
    readKey = ((await roRes.json()) as { data: { api_key: string } }).data.api_key;

    const exRes = await app.request(
      '/api/v1/ops/api-keys',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ name: 'MCP Full Agent', scopes: ['ontology:read', 'ontology:execute'] }),
      },
      env,
    );
    execKey = ((await exRes.json()) as { data: { api_key: string } }).data.api_key;
  });

  it('handles MCP lifecycle, resources, and dynamically filters tools by API key scope', async () => {
    // Unauthenticated rejected
    const unauth = await app.request('/api/v1/mcp', { method: 'GET' }, env);
    expect(unauth.status).toBe(401);

    // Discovery GET
    const infoRes = await app.request(
      '/api/v1/mcp',
      { method: 'GET', headers: { authorization: `Bearer ${readKey}` } },
      env,
    );
    expect(infoRes.status).toBe(200);
    const info = (await infoRes.json()) as { server: string; can_execute_actions: boolean };
    expect(info.server).toBe('yastr-ontology-mcp');
    expect(info.can_execute_actions).toBe(false);

    // initialize + notifications/initialized + ping
    const initRes = await rpc(app, env, { authorization: `Bearer ${readKey}` }, 'initialize');
    expect(initRes.status).toBe(200);
    const initJson = (await initRes.json()) as {
      result: { protocolVersion: string; serverInfo: { name: string } };
    };
    expect(initJson.result.serverInfo.name).toBe('yastr-ontology-mcp');
    expect(initJson.result.protocolVersion).toBe('2025-03-26');

    const notifRes = await rpc(app, env, { authorization: `Bearer ${readKey}` }, 'notifications/initialized');
    expect(notifRes.status).toBe(202);

    const pingRes = await rpc(app, env, { authorization: `Bearer ${readKey}` }, 'ping');
    expect(pingRes.status).toBe(200);

    // resources/list & resources/read
    const resList = await rpc(app, env, { authorization: `Bearer ${readKey}` }, 'resources/list');
    const resources = ((await resList.json()) as { result: { resources: Array<{ uri: string }> } }).result.resources;
    expect(resources.map((r) => r.uri)).toEqual([
      'yastr://ontology/manifest',
      'yastr://ontology/schema',
    ]);

    const readManifest = await rpc(app, env, { authorization: `Bearer ${readKey}` }, 'resources/read', {
      uri: 'yastr://ontology/manifest',
    });
    const manifestContents = (
      (await readManifest.json()) as { result: { contents: Array<{ text: string }> } }
    ).result.contents;
    expect(JSON.parse(manifestContents[0]!.text).schema_version).toBe('yastr.ontology.v1');

    // tools/list on read-only key excludes ontology_execute_action & ontology_run_trigger
    const roToolsRes = await rpc(app, env, { authorization: `Bearer ${readKey}` }, 'tools/list');
    const roTools = ((await roToolsRes.json()) as { result: { tools: Array<{ name: string }> } }).result.tools;
    expect(roTools.map((t) => t.name)).toEqual([
      'ontology_manifest',
      'ontology_query',
      'ontology_traverse',
      'ontology_shortest_path',
      'ontology_list_triggers',
    ]);

    // tools/list on execute-scoped key includes ontology_execute_action & ontology_run_trigger
    const exToolsRes = await rpc(app, env, { authorization: `Bearer ${execKey}` }, 'tools/list');
    const exTools = ((await exToolsRes.json()) as { result: { tools: Array<{ name: string }> } }).result.tools;
    expect(exTools.map((t) => t.name)).toContain('ontology_execute_action');
    expect(exTools.map((t) => t.name)).toContain('ontology_run_trigger');
  });

  it('executes governed MCP tool calls, enforces scope/RBAC guards, and records mcp_tool_call audit events', async () => {
    // 1. ontology_query via MCP
    const qRes = await rpc(app, env, { authorization: `Bearer ${readKey}` }, 'tools/call', {
      name: 'ontology_query',
      arguments: {
        object_type: 'customer',
        filters: [{ field: 'name', op: 'contains', value: 'Oakwood' }],
        include_links: true,
      },
    });
    expect(qRes.status).toBe(200);
    const qBody = (
      (await qRes.json()) as {
        result: {
          isError: boolean;
          structuredContent: { total_matched: number; items: Array<{ id: string }> };
        };
      }
    ).result;
    expect(qBody.isError).toBe(false);
    expect(qBody.structuredContent.total_matched).toBe(1);
    expect(qBody.structuredContent.items[0]!.id).toBe(oakwoodId);

    // 2. Anti-inference RBAC guard enforced over MCP for sales_rep
    const repInfer = await rpc(app, env, { cookie: repCookie }, 'tools/call', {
      name: 'ontology_query',
      arguments: {
        object_type: 'customer',
        filters: [{ field: 'credit_limit_gbp', op: 'gt', value: 100 }],
      },
    });
    const repInferResult = ((await repInfer.json()) as { result: { isError: boolean; content: Array<{ text: string }> } }).result;
    expect(repInferResult.isError).toBe(true);
    expect(repInferResult.content[0]!.text).toContain('403');

    // 3. ontology_traverse via MCP
    const travRes = await rpc(app, env, { authorization: `Bearer ${readKey}` }, 'tools/call', {
      name: 'ontology_traverse',
      arguments: { entity_type: 'customer', entity_id: oakwoodId },
    });
    const travResult = (
      (await travRes.json()) as { result: { isError: boolean; structuredContent: { root: { id: string } } } }
    ).result;
    expect(travResult.isError).toBe(false);
    expect(travResult.structuredContent.root.id).toBe(oakwoodId);

    // 4. Read-only key cannot invoke ontology_execute_action even directly
    const roExec = await rpc(app, env, { authorization: `Bearer ${readKey}` }, 'tools/call', {
      name: 'ontology_execute_action',
      arguments: { action_type: 'create_task', title: 'Should fail', dry_run: true },
    });
    const roExecResult = ((await roExec.json()) as { result: { isError: boolean; content: Array<{ text: string }> } }).result;
    expect(roExecResult.isError).toBe(true);
    expect(roExecResult.content[0]!.text).toContain('ontology:execute');

    // 5. Execute-scoped key runs create_task over MCP and writes audit events
    const exTask = await rpc(app, env, { authorization: `Bearer ${execKey}` }, 'tools/call', {
      name: 'ontology_execute_action',
      arguments: {
        action_type: 'create_task',
        customer_id: oakwoodId,
        title: 'MCP agent credit review call',
      },
    });
    const exTaskResult = (
      (await exTask.json()) as {
        result: { isError: boolean; structuredContent: { executed: boolean; task_id: string } };
      }
    ).result;
    expect(exTaskResult.isError).toBe(false);
    expect(exTaskResult.structuredContent.executed).toBe(true);
    expect(exTaskResult.structuredContent.task_id).toMatch(/^tsk_/);

    // Verify mcp_tool_call audit trail recorded
    const auditRes = await app.request(
      '/api/v1/audit?event_type=mcp_tool_call',
      { headers: { cookie: ownerCookie } },
      env,
    );
    const auditItems = ((await auditRes.json()) as { data: { items: Array<{ resource_id: string }> } }).data.items;
    expect(auditItems.some((i) => i.resource_id === 'ontology_execute_action')).toBe(true);
  });
});
