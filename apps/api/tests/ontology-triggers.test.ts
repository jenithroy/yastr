import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { generateSeedSql } from '../src/db/seed.js';
import type { Env } from '../src/env.js';
import { runDeclarativeTriggersAllCompanies } from '../src/services/ontology-triggers.js';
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

describe('Ontology Pillar 6: Declarative Custom Playbook Triggers (Business-as-Code)', () => {
  let env: Env;
  const app = createApp();
  let ownerCookie: string;
  let repCookie: string;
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
    ownerCookie = await login(app, env, 'owner@thames.test', '198.51.100.145');
    repCookie = await login(app, env, 'alice@thames.test', '198.51.100.146');

    const seedRes = await app.request(
      '/api/v1/crm/demo-seed',
      { method: 'POST', headers: { cookie: ownerCookie } },
      env,
    );
    expect(seedRes.status).toBe(201);

    const entRes = await app.request('/api/v1/ontology/entities/customer', { headers: { cookie: ownerCookie } }, env);
    const customers = ((await entRes.json()) as { data: { items: Array<{ id: string; label: string }> } }).data.items;
    oakwoodId = customers.find((c) => c.label.includes('Oakwood'))!.id;

    // Pillar 2 custom property + Pillar 5 derived formula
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
          enum_options: ['VIP', 'Standard'],
        }),
      },
      env,
    );
    await app.request(
      `/api/v1/ontology/entities/customer/${oakwoodId}/properties/account_tier`,
      {
        method: 'PUT',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ value: 'VIP' }),
      },
      env,
    );
    await app.request(
      '/api/v1/ontology/functions',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          object_type: 'customer',
          key: 'credit_util_pct',
          label: 'Credit Utilization %',
          expression: 'round((open_balance_gbp / credit_limit_gbp) * 100, 1)',
          output_unit: 'pct',
        }),
      },
      env,
    );

    const keyRes = await app.request(
      '/api/v1/ops/api-keys',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          name: 'Trigger Runner Agent',
          scopes: ['ontology:read', 'ontology:execute'],
        }),
      },
      env,
    );
    execKey = ((await keyRes.json()) as { data: { api_key: string } }).data.api_key;
  });

  it('compiles declarative trigger on custom.* + derived.*, dry-runs, executes idempotently, and supports MCP invocation', async () => {
    // 1. sales_rep forbidden (403)
    const repCreate = await app.request(
      '/api/v1/ontology/triggers',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: repCookie },
        body: JSON.stringify({
          name: 'Blocked',
          object_type: 'customer',
          conditions: [{ field: 'terms_days', op: 'gte', value: 30 }],
          effect: { effect_type: 'create_task', title_template: 'Check {{name}}' },
        }),
      },
      env,
    );
    expect(repCreate.status).toBe(403);

    // 2. Owner creates a multi-condition declarative trigger combining custom.* AND derived.*
    const createRes = await app.request(
      '/api/v1/ontology/triggers',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          name: 'VIP Credit Watch',
          object_type: 'customer',
          conditions: [
            { field: 'custom.account_tier', op: 'eq', value: 'VIP' },
            { field: 'derived.credit_util_pct', op: 'gte', value: 1 },
          ],
          effect: {
            effect_type: 'create_task',
            title_template: 'VIP credit review: {{name}} at {{derived_credit_util_pct}} ({{custom_account_tier}})',
            due_in_days: 2,
          },
        }),
      },
      env,
    );
    expect(createRes.status).toBe(201);
    const triggerId = ((await createRes.json()) as { data: { id: string } }).data.id;

    // 3. Dry-run preview matches Oakwood and renders {{derived_*}} + {{custom_*}} without writing tasks
    const dryRes = await app.request(
      `/api/v1/ontology/triggers/${triggerId}/run`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ dry_run: true }),
      },
      env,
    );
    expect(dryRes.status).toBe(200);
    const dryData = (
      (await dryRes.json()) as {
        data: {
          dry_run: boolean;
          matched_count: number;
          fired_count: number;
          results: Array<{ object_id: string; status: string; detail: string }>;
        };
      }
    ).data;
    expect(dryData.dry_run).toBe(true);
    expect(dryData.matched_count).toBe(1);
    expect(dryData.fired_count).toBe(0);
    expect(dryData.results[0]!.object_id).toBe(oakwoodId);
    expect(dryData.results[0]!.status).toBe('would_fire');
    expect(dryData.results[0]!.detail).toContain('VIP credit review: Oakwood');
    expect(dryData.results[0]!.detail).toContain('% (VIP)');

    // 4. Live execution via MCP `ontology_run_trigger` fires once and creates the task!
    const mcpRunRes = await app.request(
      '/api/v1/mcp',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${execKey}` },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 42,
          method: 'tools/call',
          params: {
            name: 'ontology_run_trigger',
            arguments: { trigger_id: triggerId, dry_run: false },
          },
        }),
      },
      env,
    );
    expect(mcpRunRes.status).toBe(200);
    const mcpResult = (
      (await mcpRunRes.json()) as {
        result: {
          isError: boolean;
          structuredContent: { fired_count: number; skipped_already_fired: number };
        };
      }
    ).result;
    expect(mcpResult.isError).toBe(false);
    expect(mcpResult.structuredContent.fired_count).toBe(1);
    expect(mcpResult.structuredContent.skipped_already_fired).toBe(0);

    // Verify task actually landed in crm_tasks with interpolated title
    const tasksRes = await app.request('/api/v1/crm/tasks', { headers: { cookie: ownerCookie } }, env);
    const tasks = ((await tasksRes.json()) as { data: { items: Array<{ title: string }> } }).data.items;
    expect(tasks.some((t) => t.title.includes('VIP credit review: Oakwood') && t.title.includes('(VIP)'))).toBe(true);

    // 5. Re-running live is strictly idempotent (0 fired, 1 skipped)
    const secondRun = await app.request(
      `/api/v1/ontology/triggers/${triggerId}/run`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ dry_run: false }),
      },
      env,
    );
    const secondData = (
      (await secondRun.json()) as { data: { fired_count: number; skipped_already_fired: number } }
    ).data;
    expect(secondData.fired_count).toBe(0);
    expect(secondData.skipped_already_fired).toBe(1);

    // 6. Pausing blocks live execution (409), delete cleans up cleanly
    const pauseRes = await app.request(
      `/api/v1/ontology/triggers/${triggerId}`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ enabled: false }),
      },
      env,
    );
    expect(pauseRes.status).toBe(200);

    const pausedRun = await app.request(
      `/api/v1/ontology/triggers/${triggerId}/run`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ dry_run: false }),
      },
      env,
    );
    expect(pausedRun.status).toBe(409);

    const delRes = await app.request(
      `/api/v1/ontology/triggers/${triggerId}`,
      { method: 'DELETE', headers: { cookie: ownerCookie } },
      env,
    );
    expect(delRes.status).toBe(200);
  });

  it('runs active declarative triggers from the 15-minute cron only when kill-switch is armed and executes idempotently', async () => {
    const createRes = await app.request(
      '/api/v1/ontology/triggers',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          name: 'Cron VIP Task',
          object_type: 'customer',
          conditions: [{ field: 'custom.account_tier', op: 'eq', value: 'VIP' }],
          effect: {
            effect_type: 'create_task',
            title_template: 'Cron VIP review for {{name}}',
            due_in_days: 1,
          },
        }),
      },
      env,
    );
    expect(createRes.status).toBe(201);

    // 1. Default kill-switch is paused -> cron executes nothing
    const pausedTick = await runDeclarativeTriggersAllCompanies(env);
    expect(pausedTick.companies_checked).toBe(0);
    expect(pausedTick.total_fired).toBe(0);

    // 2. Arm global autopilot kill-switch -> cron runs & fires once
    const armRes = await app.request(
      '/api/v1/crm/autopilot',
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ autopilot_paused: false }),
      },
      env,
    );
    expect(armRes.status).toBe(200);

    const armedTick1 = await runDeclarativeTriggersAllCompanies(env);
    expect(armedTick1.companies_checked).toBe(1);
    expect(armedTick1.triggers_checked).toBe(1);
    expect(armedTick1.total_fired).toBe(1);
    expect(armedTick1.total_skipped).toBe(0);

    // 3. Subsequent cron tick is strictly idempotent
    const armedTick2 = await runDeclarativeTriggersAllCompanies(env);
    expect(armedTick2.total_fired).toBe(0);
    expect(armedTick2.total_skipped).toBe(1);
  });
});
