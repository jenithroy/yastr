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

describe('SPEC 02: Versioned Rule Releases, Edit Telemetry & Rule PRs', () => {
  let env: Env;
  let rawSql: ReturnType<typeof createSqliteD1Shim>['raw'];
  const app = createApp();
  let ownerCookie: string;
  let aliceCookie: string;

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
    rawSql = shim.raw;
    ownerCookie = await login(app, env, 'owner@thames.test', '198.51.100.70');
    aliceCookie = await login(app, env, 'alice@thames.test', '198.51.100.71');
  });

  it('captures edit telemetry, proposes Rule PRs idempotently, promotes, and rolls back cleanly', async () => {
    // 1. Seed a baseline custom rule v1 so we have a v1 snapshot to roll back to later
    const initRule = await app.request(
      '/api/v1/crm/rules/overdue_invoices',
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ config: { min_days_overdue: 1, min_balance_pence: 1 } }),
      },
      env,
    );
    expect(initRule.status).toBe(200);

    // 2. Import 3 overdue invoices -> generates 3 actions
    const imp = await app.request(
      '/api/v1/crm/imports/invoices',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          as_of_date: '2026-12-22',
          auto_create_customers: true,
          rows: [
            {
              customer_name: 'Early One Ltd',
              invoice_number: 'INV-PR-1',
              invoice_date: '2026-11-18',
              due_date: '2026-12-18',
              amount_gbp: 150,
              contact_email: 'ap@earlyone.test',
            },
            {
              customer_name: 'Early Two Ltd',
              invoice_number: 'INV-PR-2',
              invoice_date: '2026-11-18',
              due_date: '2026-12-18',
              amount_gbp: 180,
              contact_email: 'ap@earlytwo.test',
            },
            {
              customer_name: 'Edited Three Ltd',
              invoice_number: 'INV-PR-3',
              invoice_date: '2026-11-01',
              due_date: '2026-12-01',
              amount_gbp: 2400,
              contact_email: 'ap@editedthree.test',
            },
          ],
        }),
      },
      env,
    );
    expect(imp.status).toBe(201);

    const actionsRes = await app.request(
      '/api/v1/actions?status=open&playbook=overdue_invoices',
      { headers: { cookie: ownerCookie } },
      env,
    );
    const { data: actList } = (await actionsRes.json()) as {
      data: {
        items: Array<{
          id: string;
          subject_name: string;
          draft: { to: string; contact_name: string; subject: string; body: string };
        }>;
      };
    };
    const act1 = actList.items.find((a) => a.subject_name === 'Early One Ltd')!;
    const act2 = actList.items.find((a) => a.subject_name === 'Early Two Ltd')!;
    const act3 = actList.items.find((a) => a.subject_name === 'Edited Three Ltd')!;
    expect(act1 && act2 && act3).toBeTruthy();

    // Dismiss 2 small/early chases + approve 1 with an edited body
    expect(
      (
        await app.request(
          `/api/v1/actions/${act1.id}/dismiss`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: ownerCookie },
            body: JSON.stringify({ reason: 'Too early — give them a few days grace' }),
          },
          env,
        )
      ).status,
    ).toBe(200);

    expect(
      (
        await app.request(
          `/api/v1/actions/${act2.id}/dismiss`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: ownerCookie },
            body: JSON.stringify({ reason: 'Too early and small balance' }),
          },
          env,
        )
      ).status,
    ).toBe(200);

    expect(
      (
        await app.request(
          `/api/v1/actions/${act3.id}/approve`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: ownerCookie },
            body: JSON.stringify({
              draft: {
                ...act3.draft,
                body: `${act3.draft.body}\n\nAttached statement for reference.`,
              },
            }),
          },
          env,
        )
      ).status,
    ).toBe(200);

    // Verify edit_delta_json was persisted in action_decisions
    const deltaRow = rawSql
      .prepare("SELECT edit_delta_json FROM action_decisions WHERE action_id = ? AND decision = 'approve'")
      .get(act3.id) as { edit_delta_json: string } | undefined;
    expect(deltaRow?.edit_delta_json).toBeTruthy();
    const parsedDelta = JSON.parse(deltaRow!.edit_delta_json) as { body_changed: boolean };
    expect(parsedDelta.body_changed).toBe(true);

    // 3. Sales rep cannot run analyze
    const repAnalyze = await app.request(
      '/api/v1/crm/rules/analyze',
      { method: 'POST', headers: { cookie: aliceCookie } },
      env,
    );
    expect(repAnalyze.status).toBe(403);

    // 4. Owner analyzes telemetry -> proposes Rule PRs (and re-running is idempotent)
    const analyze1 = await app.request(
      '/api/v1/crm/rules/analyze',
      { method: 'POST', headers: { cookie: ownerCookie } },
      env,
    );
    expect(analyze1.status).toBe(200);
    const analyze1Body = (await analyze1.json()) as {
      data: {
        created_prs: Array<{ id: string; playbook: string; base_version: number; proposed_version: number; diff: Array<{ field: string }> }>;
        open_prs: Array<{ id: string }>;
      };
    };
    expect(analyze1Body.data.created_prs.length).toBeGreaterThanOrEqual(1);

    const analyze2 = await app.request(
      '/api/v1/crm/rules/analyze',
      { method: 'POST', headers: { cookie: ownerCookie } },
      env,
    );
    const analyze2Body = (await analyze2.json()) as {
      data: { created_prs: unknown[]; open_prs: unknown[] };
    };
    expect(analyze2Body.data.created_prs).toHaveLength(0);
    expect(analyze2Body.data.open_prs.length).toBe(analyze1Body.data.open_prs.length);

    // 5. Promote the grace-period PR -> bumps playbook_rules to v2 and records rule_versions
    const gracePr = analyze1Body.data.created_prs.find((p) =>
      p.diff.some((d) => d.field === 'min_days_overdue'),
    )!;
    expect(gracePr).toBeDefined();

    const promoteRes = await app.request(
      `/api/v1/crm/rule-prs/${gracePr.id}/promote`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ note: 'Approved v2 grace window' }),
      },
      env,
    );
    expect(promoteRes.status).toBe(200);
    const promoteBody = (await promoteRes.json()) as {
      data: { rule: { version: number; config: { min_days_overdue: number } } };
    };
    expect(promoteBody.data.rule.version).toBe(2);
    expect(promoteBody.data.rule.config.min_days_overdue).toBeGreaterThan(1);

    // 6. Version history lists v2 (rule_pr_promoted) and v1 (manual_edit), and 1-click rollback restores v1 as v3
    const versionsRes = await app.request(
      '/api/v1/crm/rules/overdue_invoices/versions',
      { headers: { cookie: ownerCookie } },
      env,
    );
    expect(versionsRes.status).toBe(200);
    const versionsBody = (await versionsRes.json()) as {
      data: { items: Array<{ version: number; change_source: string }> };
    };
    expect(versionsBody.data.items.map((v) => v.version)).toEqual([2, 1]);
    expect(versionsBody.data.items[0]?.change_source).toBe('rule_pr_promoted');

    const rollbackRes = await app.request(
      '/api/v1/crm/rules/overdue_invoices/rollback',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ target_version: 1 }),
      },
      env,
    );
    expect(rollbackRes.status).toBe(200);
    const rollbackBody = (await rollbackRes.json()) as {
      data: { restored_from_version: number; rule: { version: number; config: { min_days_overdue: number } } };
    };
    expect(rollbackBody.data.restored_from_version).toBe(1);
    expect(rollbackBody.data.rule.version).toBe(3);
    expect(rollbackBody.data.rule.config.min_days_overdue).toBe(1);
  });
});
