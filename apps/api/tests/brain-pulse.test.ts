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
  if (res.status !== 200) {
    throw new Error(`Login failed for ${email}: ${res.status} ${await res.text()}`);
  }
  return extractCookie(res);
}

describe('Phase B1: Unified Company Brain Pulse Endpoint', () => {
  const app = createApp();
  let env: Env;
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

    ownerCookie = await login(app, env, 'owner@thames.test', '198.51.100.121');
    repCookie = await login(app, env, 'alice@thames.test', '198.51.100.122');

    // Seed cross-playbook actions and one verified outcome
    await env.DB.prepare(
      `INSERT INTO actions
       (id, company_id, playbook, action_type, subject_type, subject_id, subject_name, rep_code, title, impact_pence, urgency, status, evidence_json, draft_json, scheduled_for, run_id, created_at, updated_at)
       VALUES
       ('act_bp_1', 'comp_thames', 'overdue_invoices', 'send_email', 'customer', 'c1', 'Oakwood Ltd', 'REP_A', 'Chase INV-1', 250000, 'high', 'open', '[{"label":"Invoice","value":"INV-1"}]', '{}', NULL, 'native_ledger', '2026-12-18T10:00:00Z', '2026-12-18T10:00:00Z'),
       ('act_bp_2', 'comp_thames', 'dormant_accounts', 'send_email', 'customer', 'c2', 'Windsor Co', 'REP_A', 'Reactivate Windsor', 120000, 'medium', 'open', '[{"label":"Days silent","value":60}]', '{}', NULL, 'native_ledger', '2026-12-18T10:00:00Z', '2026-12-18T10:00:00Z'),
       ('act_bp_3', 'comp_thames', 'dormant_accounts', 'send_email', 'customer', 'c3', 'Bristol Co', 'REP_B', 'Reactivate Bristol', 90000, 'medium', 'open', '[]', '{}', NULL, 'native_ledger', '2026-12-18T10:00:00Z', '2026-12-18T10:00:00Z'),
       ('act_bp_4', 'comp_thames', 'overdue_invoices', 'send_email', 'customer', 'c4', 'Reading Ltd', 'REP_A', 'Chase INV-4', 300000, 'high', 'resolved', '[]', '{}', NULL, 'native_ledger', '2026-12-10T10:00:00Z', '2026-12-15T10:00:00Z')`,
    ).run();

    await env.DB.prepare(
      `INSERT INTO action_outcomes
       (id, company_id, action_id, outcome_type, recovered_pence, evidence_json, detected_run_id, detected_at)
       VALUES ('out_bp_1', 'comp_thames', 'act_bp_4', 'invoice_paid', 300000, '{}', 'native_ledger', '2026-12-15T12:00:00Z')`,
    ).run();
  });

  it('returns 5-stage compiler pipeline, £ pulse KPIs, loops, and priority decisions for owner', async () => {
    const res = await app.request('/api/v1/brain/pulse', { headers: { cookie: ownerCookie } }, env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: {
        autopilot: { paused: boolean; tier2_playbooks: number };
        compiler_pipeline: { status: string; stages: Array<{ id: string; metric: string }> };
        pulse: {
          cash_at_risk: { amount: number };
          dormant_at_risk: { amount: number };
          total_open_impact: { amount: number };
          verified_recovered_total: { amount: number };
          open_actions_count: number;
          counts_by_status: Record<string, number>;
        };
        recovery_by_week: Array<{ week_start: string; recovered: { amount: number }; outcomes_count: number }>;
        loops: Array<{ id: string; name: string; short_label: string; verified_recovered: { amount: number } }>;
        priority_decisions: Array<{ id: string; impact: { amount: number } }>;
        operational_feed: Array<{ kind: string; title: string }>;
      };
    };

    expect(body.data.autopilot.paused).toBe(true);
    expect(body.data.compiler_pipeline.status).toBe('healthy');
    expect(body.data.compiler_pipeline.stages.map((s) => s.id)).toEqual([
      'ingest',
      'dq_gates',
      'crosswalk',
      'playbooks',
      'verify',
    ]);
    expect(body.data.compiler_pipeline.stages.find((s) => s.id === 'playbooks')?.metric).toBe('5/5 active');
    expect(body.data.pulse.cash_at_risk.amount).toBe(2500);
    expect(body.data.pulse.dormant_at_risk.amount).toBe(2100);
    expect(body.data.pulse.total_open_impact.amount).toBe(4600);
    expect(body.data.pulse.verified_recovered_total.amount).toBe(3000);
    expect(body.data.pulse.open_actions_count).toBe(3);
    expect(body.data.recovery_by_week).toHaveLength(1);
    expect(body.data.recovery_by_week[0]?.recovered.amount).toBe(3000);
    expect(body.data.loops.length).toBe(5);
    expect(body.data.loops.map((l) => l.name)).toEqual([
      'Overdue Invoice Recovery',
      'Dormant Account Reactivation',
      'Credit Limit Breach',
      'Stockout & Reorder Risk',
      'Margin Erosion Alert',
    ]);
    expect(body.data.priority_decisions[0]?.id).toBe('act_bp_1');
    expect(body.data.operational_feed.some((e) => e.kind === 'outcome')).toBe(true);
  });

  it('strictly scopes sales_rep pulse to own rep_code and enforces approve permissions', async () => {
    const res = await app.request('/api/v1/brain/pulse', { headers: { cookie: repCookie } }, env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: {
        pulse: {
          cash_at_risk: { amount: number };
          dormant_at_risk: { amount: number };
          open_actions_count: number;
        };
        priority_decisions: Array<{ id: string; rep_code: string; playbook: string; can_approve: boolean }>;
      };
    };

    // REP_A sees own REP_A actions (Oakwood £2,500 read-only + Windsor £1,200 approvable), never REP_B (£900)
    expect(body.data.pulse.cash_at_risk.amount).toBe(2500);
    expect(body.data.pulse.dormant_at_risk.amount).toBe(1200);
    expect(body.data.pulse.open_actions_count).toBe(2);
    expect(body.data.priority_decisions.every((d) => d.rep_code === 'REP_A')).toBe(true);
    expect(body.data.priority_decisions.some((d) => d.id === 'act_bp_3')).toBe(false);
    expect(body.data.priority_decisions.find((d) => d.id === 'act_bp_1')?.can_approve).toBe(false);
    expect(body.data.priority_decisions.find((d) => d.id === 'act_bp_2')?.can_approve).toBe(true);
  });
});
