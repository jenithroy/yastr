import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { StorageConfig } from '../../engine/src/duckdb.js';
import { runPipeline } from '../../engine/src/pipeline.js';
import { getOntologyObjectProfile, listOntologyObjects } from '../../engine/src/query.js';
import type { PipelineRunRequest } from '../../engine/src/types.js';
import {
  buildNorthSnapshot,
  buildThamesSnapshot,
  writeSnapshotToLocalDir,
} from '../../sync-agent/src/mock-generator.js';
import { createApp } from '../src/app.js';
import { generateSeedSql } from '../src/db/seed.js';
import type { EngineFetcher, Env } from '../src/env.js';
import { createSqliteD1Shim } from './d1-shim.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const migrationSql = readFileSync(resolve(__dirname, '../drizzle/0001_initial.sql'), 'utf8');

function extractCookie(res: Response): string {
  const header = res.headers.get('set-cookie');
  if (!header) throw new Error('Expected Set-Cookie header');
  return header.split(';')[0]!;
}

function createInProcessEngineFetcher(storage: StorageConfig): EngineFetcher {
  return {
    async fetch(input, init) {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      const body = init?.body ? JSON.parse(String(init.body)) : {};

      if (url.pathname === '/internal/pipeline/run') {
        const result = await runPipeline(storage, body as PipelineRunRequest);
        return new Response(JSON.stringify(result), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.pathname === '/internal/query/objects') {
        const items = await listOntologyObjects(storage, body);
        return new Response(JSON.stringify({ items }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.pathname === '/internal/query/profile') {
        const profile = await getOntologyObjectProfile(storage, body);
        if (!profile) {
          return new Response(JSON.stringify({ error: 'Not found' }), {
            status: 404,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ profile }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('Not found', { status: 404 });
    },
  };
}

function collectObjectKeys(value: unknown, keys = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) collectObjectKeys(item, keys);
  } else if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      keys.add(k);
      collectObjectKeys(v, keys);
    }
  }
  return keys;
}

describe('Milestone 3: Full Policy Gateway, Security Controls & Day1->Day2 E2E Loop', () => {
  const app = createApp();
  let tempRoot: string;
  let env: Env;
  let rawSql: ReturnType<typeof createSqliteD1Shim>['raw'];

  let ownerCookie = '';
  let creditCookie = '';
  let aliceCookie = '';
  let adminCookie = '';
  let northOwnerCookie = '';

  let oakwoodId = '';
  let berkshireId = '';
  let windsorId = '';
  let oakwoodOverdueActionId = '';
  let berkshireOverdueActionId = '';
  let readingOverdueActionId = '';
  let henleyOverdueActionId = '';
  let windsorDormantActionId = '';

  async function loginAs(email: string): Promise<string> {
    const res = await app.request(
      '/api/v1/auth/login',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password: 'yastr-dev-password' }),
      },
      env,
    );
    expect(res.status).toBe(200);
    return extractCookie(res);
  }

  beforeAll(async () => {
    tempRoot = mkdtempSync(join(tmpdir(), 'yastr-m3-'));
    const storage: StorageConfig = { mode: 'local', localRoot: tempRoot };

    const seedSql = await generateSeedSql();
    const shim = createSqliteD1Shim(migrationSql);
    shim.raw.exec(seedSql);
    rawSql = shim.raw;

    env = {
      DB: shim.db,
      ENGINE_FETCH: createInProcessEngineFetcher(storage),
      APP_VERSION: '0.1.0-m3',
      EMAIL_MODE: 'dry_run',
      DAILY_EMAIL_LIMIT: '50',
      SESSION_COOKIE_SECURE: 'false',
    };

    // Write day_1 raw snapshots for both tenants
    const thamesDay1 = buildThamesSnapshot('day_1');
    writeSnapshotToLocalDir(tempRoot, 'comp_thames', 'run_thames_day1', thamesDay1.tables);

    const northDay1 = buildNorthSnapshot();
    writeSnapshotToLocalDir(tempRoot, 'comp_north', 'run_north_day1', northDay1.tables);

    // Log in all test principals
    ownerCookie = await loginAs('owner@thames.test');
    creditCookie = await loginAs('credit@thames.test');
    aliceCookie = await loginAs('alice@thames.test');
    adminCookie = await loginAs('admin@thames.test');
    northOwnerCookie = await loginAs('owner@north.test');

    // Trigger day_1 pipeline runs for both tenants through the governed API
    const tRun = await app.request(
      '/api/v1/runs/trigger',
      {
        method: 'POST',
        headers: { cookie: ownerCookie, 'content-type': 'application/json' },
        body: JSON.stringify({ run_id: 'run_thames_day1', as_of_date: '2026-12-16' }),
      },
      env,
    );
    expect(tRun.status).toBe(200);
    const tBody = (await tRun.json()) as { data: { status: string; actions_generated: number } };
    expect(tBody.data.status).toBe('succeeded');
    expect(tBody.data.actions_generated).toBe(7);

    const nRun = await app.request(
      '/api/v1/runs/trigger',
      {
        method: 'POST',
        headers: { cookie: northOwnerCookie, 'content-type': 'application/json' },
        body: JSON.stringify({ run_id: 'run_north_day1', as_of_date: '2026-12-16' }),
      },
      env,
    );
    expect(nRun.status).toBe(200);

    // Resolve golden IDs & action IDs via owner view
    const custRes = await app.request('/api/v1/objects/customer', { headers: { cookie: ownerCookie } }, env);
    const custBody = (await custRes.json()) as {
      data: { items: Array<{ id: string; name: string }> };
    };
    oakwoodId = custBody.data.items.find((c) => c.name === 'Oakwood Builders Ltd')!.id;
    berkshireId = custBody.data.items.find((c) => c.name === 'Berkshire Electrical Contractors')!.id;
    windsorId = custBody.data.items.find((c) => c.name === 'Windsor Construction Services')!.id;

    const actRes = await app.request('/api/v1/actions', { headers: { cookie: ownerCookie } }, env);
    const actBody = (await actRes.json()) as {
      data: { items: Array<{ id: string; playbook: string; subject_name: string }> };
    };
    oakwoodOverdueActionId = actBody.data.items.find(
      (a) => a.playbook === 'overdue_invoices' && a.subject_name === 'Oakwood Builders Ltd',
    )!.id;
    berkshireOverdueActionId = actBody.data.items.find(
      (a) => a.playbook === 'overdue_invoices' && a.subject_name === 'Berkshire Electrical Contractors',
    )!.id;
    readingOverdueActionId = actBody.data.items.find(
      (a) => a.playbook === 'overdue_invoices' && a.subject_name === 'Reading Commercial Plumbing',
    )!.id;
    henleyOverdueActionId = actBody.data.items.find(
      (a) => a.playbook === 'overdue_invoices' && a.subject_name === 'Henley Fit-Out Group',
    )!.id;
    windsorDormantActionId = actBody.data.items.find(
      (a) => a.playbook === 'dormant_accounts' && a.subject_name === 'Windsor Construction Services',
    )!.id;
  });

  afterAll(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });

  it('strictly isolates Sales Rep (REP_A) from REP_B customers, search, profiles, invoices, and actions', async () => {
    // Customer list contains ONLY REP_A customers (6 of 12)
    const listRes = await app.request('/api/v1/objects/customer', { headers: { cookie: aliceCookie } }, env);
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      run_id: string;
      data: { items: Array<{ id: string; rep_code: string }> };
    };
    expect(listBody.run_id).toBe('run_thames_day1');
    expect(listBody.data.items).toHaveLength(6);
    expect(listBody.data.items.every((c) => c.rep_code === 'REP_A')).toBe(true);

    // Searching for REP_B customer ("Berkshire") returns 0 rows
    const searchRes = await app.request(
      '/api/v1/objects/customer?search=Berkshire',
      { headers: { cookie: aliceCookie } },
      env,
    );
    const searchBody = (await searchRes.json()) as { data: { items: unknown[] } };
    expect(searchBody.data.items).toHaveLength(0);

    // Direct profile access to REP_B golden ID returns 404
    const blockedProfile = await app.request(
      `/api/v1/objects/customer/${berkshireId}`,
      { headers: { cookie: aliceCookie } },
      env,
    );
    expect(blockedProfile.status).toBe(404);

    // Invoices list contains ONLY REP_A invoices
    const invRes = await app.request('/api/v1/objects/invoice', { headers: { cookie: aliceCookie } }, env);
    const invBody = (await invRes.json()) as { data: { items: Array<{ rep_code: string }> } };
    expect(invBody.data.items.length).toBeGreaterThan(0);
    expect(invBody.data.items.every((i) => i.rep_code === 'REP_A')).toBe(true);

    // Profile of own customer strips cost, margin, credit_limit, and credit_used server-side
    const oakRes = await app.request(
      `/api/v1/objects/customer/${oakwoodId}`,
      { headers: { cookie: aliceCookie } },
      env,
    );
    expect(oakRes.status).toBe(200);
    const oakKeys = collectObjectKeys(await oakRes.json());
    expect(oakKeys.has('revenue_12m')).toBe(true);
    expect(oakKeys.has('gross_margin_12m')).toBe(false);
    expect(oakKeys.has('credit_limit')).toBe(false);
    expect(oakKeys.has('credit_used')).toBe(false);
    expect(oakKeys.has('cost')).toBe(false);
    expect(oakKeys.has('cost_at_sale')).toBe(false);

    // Actions Inbox for REP_A contains zero REP_B actions
    const repActionsRes = await app.request('/api/v1/actions', { headers: { cookie: aliceCookie } }, env);
    const repActionsBody = (await repActionsRes.json()) as {
      data: { items: Array<{ rep_code: string }> };
    };
    expect(repActionsBody.data.items.every((a) => a.rep_code === 'REP_A')).toBe(true);

    // REP_A cannot approve REP_B action (404) or REP_A overdue_invoices action (403)
    const approveRepB = await app.request(
      `/api/v1/actions/${berkshireOverdueActionId}/approve`,
      { method: 'POST', headers: { cookie: aliceCookie, 'content-type': 'application/json' }, body: '{}' },
      env,
    );
    expect(approveRepB.status).toBe(404);

    const approveOverdue = await app.request(
      `/api/v1/actions/${oakwoodOverdueActionId}/approve`,
      { method: 'POST', headers: { cookie: aliceCookie, 'content-type': 'application/json' }, body: '{}' },
      env,
    );
    expect(approveOverdue.status).toBe(403);
  });

  it('enforces Credit Control and Admin role boundaries and field stripping', async () => {
    // Credit Control sees credit_limit & credit_used, never gross_margin_12m or cost
    const oakRes = await app.request(
      `/api/v1/objects/customer/${oakwoodId}`,
      { headers: { cookie: creditCookie } },
      env,
    );
    expect(oakRes.status).toBe(200);
    const oakKeys = collectObjectKeys(await oakRes.json());
    expect(oakKeys.has('credit_limit')).toBe(true);
    expect(oakKeys.has('credit_used')).toBe(true);
    expect(oakKeys.has('gross_margin_12m')).toBe(false);
    expect(oakKeys.has('cost')).toBe(false);

    // Credit Control cannot read products or dormant_accounts playbook
    const prodRes = await app.request('/api/v1/objects/product', { headers: { cookie: creditCookie } }, env);
    expect(prodRes.status).toBe(403);

    const dormantRes = await app.request(
      '/api/v1/actions?playbook=dormant_accounts',
      { headers: { cookie: creditCookie } },
      env,
    );
    expect(dormantRes.status).toBe(403);

    // Credit Control default actions list returns only overdue_invoices (4 actions)
    const ccActions = await app.request('/api/v1/actions', { headers: { cookie: creditCookie } }, env);
    const ccBody = (await ccActions.json()) as { data: { items: Array<{ playbook: string }> } };
    expect(ccBody.data.items).toHaveLength(4);
    expect(ccBody.data.items.every((a) => a.playbook === 'overdue_invoices')).toBe(true);

    // Admin is blocked from operational objects and actions, allowed on ops
    expect(
      (await app.request('/api/v1/objects/customer', { headers: { cookie: adminCookie } }, env)).status,
    ).toBe(403);
    expect((await app.request('/api/v1/actions', { headers: { cookie: adminCookie } }, env)).status).toBe(403);
    expect((await app.request('/api/v1/runs', { headers: { cookie: adminCookie } }, env)).status).toBe(200);
    expect((await app.request('/api/v1/checks', { headers: { cookie: adminCookie } }, env)).status).toBe(200);
  });

  it('enforces strict cross-company isolation between comp_thames and comp_north', async () => {
    // North owner probing Thames customer & action gets 404
    expect(
      (
        await app.request(
          `/api/v1/objects/customer/${oakwoodId}`,
          { headers: { cookie: northOwnerCookie } },
          env,
        )
      ).status,
    ).toBe(404);

    expect(
      (
        await app.request(
          `/api/v1/actions/${oakwoodOverdueActionId}/approve`,
          {
            method: 'POST',
            headers: { cookie: northOwnerCookie, 'content-type': 'application/json' },
            body: '{}',
          },
          env,
        )
      ).status,
    ).toBe(404);

    // North owner sees only its own 2 customers and 1 action
    const northCust = await app.request(
      '/api/v1/objects/customer',
      { headers: { cookie: northOwnerCookie } },
      env,
    );
    const northCustBody = (await northCust.json()) as { data: { items: Array<{ name: string }> } };
    expect(northCustBody.data.items).toHaveLength(2);
    expect(northCustBody.data.items.some((c) => c.name === 'Yorkshire Fabrications Ltd')).toBe(true);
  });

  it('executes approve/edit/dismiss/schedule, enforces daily send limit, and tracks £ recovered on day_2', async () => {
    // 1. Credit Control edits & approves Oakwood overdue invoice email (dry_run)
    const approveOak = await app.request(
      `/api/v1/actions/${oakwoodOverdueActionId}/approve`,
      {
        method: 'POST',
        headers: { cookie: creditCookie, 'content-type': 'application/json' },
        body: JSON.stringify({
          draft: {
            to: 'accounts@oakwoodbuilders.example',
            contact_name: 'Hannah Brooks',
            subject: 'Updated reminder: £4,250 overdue on Oakwood Builders account',
            body: 'Hi Hannah, please settle INV-9001 and INV-9002 today.',
          },
          note: 'Checked with Martin, send chase email',
        }),
      },
      env,
    );
    expect(approveOak.status).toBe(200);
    const oakApproval = (await approveOak.json()) as {
      data: { status: string; delivery: { delivery_mode: string; message_id: string } };
    };
    expect(oakApproval.data.status).toBe('done');
    expect(oakApproval.data.delivery.delivery_mode).toBe('dry_run');

    // Double-approval is rejected (409)
    const dupApprove = await app.request(
      `/api/v1/actions/${oakwoodOverdueActionId}/approve`,
      { method: 'POST', headers: { cookie: creditCookie, 'content-type': 'application/json' }, body: '{}' },
      env,
    );
    expect(dupApprove.status).toBe(409);

    // 2. Alice (REP_A) approves Windsor dormant account email
    const approveWindsor = await app.request(
      `/api/v1/actions/${windsorDormantActionId}/approve`,
      { method: 'POST', headers: { cookie: aliceCookie, 'content-type': 'application/json' }, body: '{}' },
      env,
    );
    expect(approveWindsor.status).toBe(200);

    // 3. Owner dismisses Reading and schedules Henley
    const dismissReading = await app.request(
      `/api/v1/actions/${readingOverdueActionId}/dismiss`,
      {
        method: 'POST',
        headers: { cookie: ownerCookie, 'content-type': 'application/json' },
        body: JSON.stringify({ reason: 'Customer already called to confirm Friday BACS' }),
      },
      env,
    );
    expect(dismissReading.status).toBe(200);

    const scheduleHenley = await app.request(
      `/api/v1/actions/${henleyOverdueActionId}/schedule`,
      {
        method: 'POST',
        headers: { cookie: ownerCookie, 'content-type': 'application/json' },
        body: JSON.stringify({ scheduled_for: '2026-12-18T09:00:00.000Z', note: 'Send Friday morning' }),
      },
      env,
    );
    expect(scheduleHenley.status).toBe(200);

    // 4. Verify daily email send limit enforcement (set limit to 2, which matches 2 already sent today)
    rawSql.prepare("UPDATE companies SET daily_email_limit = 2 WHERE id = 'comp_thames'").run();
    const rateLimited = await app.request(
      `/api/v1/actions/${berkshireOverdueActionId}/approve`,
      { method: 'POST', headers: { cookie: ownerCookie, 'content-type': 'application/json' }, body: '{}' },
      env,
    );
    expect(rateLimited.status).toBe(429);
    rawSql.prepare("UPDATE companies SET daily_email_limit = 50 WHERE id = 'comp_thames'").run();

    // Backdate the two approvals to 2026-12-16 so day_2 (2026-12-17) orders qualify cleanly
    rawSql
      .prepare("UPDATE action_decisions SET created_at = '2026-12-16T10:00:00.000Z' WHERE company_id = 'comp_thames' AND decision = 'approve'")
      .run();

    // 5. Ingest & run day_2 snapshot (Oakwood pays £4,250, Windsor reorders £3,100)
    const thamesDay2 = buildThamesSnapshot('day_2');
    writeSnapshotToLocalDir(tempRoot, 'comp_thames', 'run_thames_day2', thamesDay2.tables);

    const day2Run = await app.request(
      '/api/v1/runs/trigger',
      {
        method: 'POST',
        headers: { cookie: ownerCookie, 'content-type': 'application/json' },
        body: JSON.stringify({ run_id: 'run_thames_day2', as_of_date: '2026-12-17' }),
      },
      env,
    );
    expect(day2Run.status).toBe(200);
    const day2Body = (await day2Run.json()) as {
      data: { status: string; outcomes_detected: number; resolved_action_ids: string[] };
    };
    expect(day2Body.data.status).toBe('succeeded');
    expect(day2Body.data.outcomes_detected).toBe(2);
    expect(day2Body.data.resolved_action_ids).toContain(oakwoodOverdueActionId);
    expect(day2Body.data.resolved_action_ids).toContain(windsorDormantActionId);

    // 6. Verify Inbox summary shows £7,350.00 recovered and resolved statuses
    const finalInbox = await app.request('/api/v1/actions', { headers: { cookie: ownerCookie } }, env);
    expect(finalInbox.status).toBe(200);
    const inboxBody = (await finalInbox.json()) as {
      run_id: string;
      data: {
        summary: { total_recovered: { amount: number; currency: string }; counts_by_status: Record<string, number> };
        items: Array<{ id: string; status: string; recovered: { amount: number } }>;
      };
    };
    expect(inboxBody.run_id).toBe('run_thames_day2');
    expect(inboxBody.data.summary.total_recovered).toEqual({ amount: 7350, currency: 'GBP' });
    expect(inboxBody.data.summary.counts_by_status.resolved).toBe(2);
    expect(inboxBody.data.summary.counts_by_status.dismissed).toBe(1);
    expect(inboxBody.data.summary.counts_by_status.scheduled).toBe(1);

    // 7. Verify append-only audit_events captured views, approvals, email sends, dismissals, schedules, and pipeline runs
    const auditTypes = rawSql
      .prepare("SELECT DISTINCT event_type FROM audit_events WHERE company_id = 'comp_thames'")
      .all() as Array<{ event_type: string }>;
    const typesSet = new Set(auditTypes.map((r) => r.event_type));
    for (const expected of [
      'login',
      'pipeline_run',
      'list_objects',
      'view_object',
      'view_actions',
      'approve_action',
      'send_email',
      'dismiss_action',
      'schedule_action',
    ]) {
      expect(typesSet.has(expected)).toBe(true);
    }
  });
});
