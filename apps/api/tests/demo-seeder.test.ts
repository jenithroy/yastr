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

describe('Self-Serve Quickstart Sample Ledger Seeder (POST /api/v1/crm/demo-seed)', () => {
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
    ownerCookie = await login(app, env, 'owner@thames.test', '198.51.100.90');
    repCookie = await login(app, env, 'alice@thames.test', '198.51.100.91');
  });

  it('forbids non-owners, seeds all 5 playbooks + 16-week history + payment drift, and is idempotent', async () => {
    // 1. Non-owner is blocked
    const repRes = await app.request(
      '/api/v1/crm/demo-seed',
      { method: 'POST', headers: { cookie: repCookie } },
      env,
    );
    expect(repRes.status).toBe(403);

    // 2. Owner seeds the sample dataset
    const first = await app.request(
      '/api/v1/crm/demo-seed',
      { method: 'POST', headers: { cookie: ownerCookie } },
      env,
    );
    expect(first.status).toBe(201);
    const firstData = (
      (await first.json()) as {
        data: {
          customers_seeded: number;
          products_seeded: number;
          verified_outcomes_seeded: number;
          dq_gates: { passed: boolean };
          compile: {
            overdue_actions_upserted: number;
            dormant_actions_upserted: number;
            credit_breach_actions_upserted: number;
            stockout_actions_upserted: number;
            margin_erosion_actions_upserted: number;
            frozen: boolean;
          };
          history_snapshots: { customers: number; backfill_rows: number };
        };
      }
    ).data;

    expect(firstData.customers_seeded).toBe(6);
    expect(firstData.products_seeded).toBe(4);
    expect(firstData.verified_outcomes_seeded).toBe(2);
    expect(firstData.dq_gates.passed).toBe(true);
    expect(firstData.compile.frozen).toBe(false);
    expect(firstData.compile.overdue_actions_upserted).toBeGreaterThanOrEqual(2);
    expect(firstData.compile.dormant_actions_upserted).toBeGreaterThanOrEqual(2);
    expect(firstData.compile.credit_breach_actions_upserted).toBeGreaterThanOrEqual(1);
    expect(firstData.compile.stockout_actions_upserted).toBeGreaterThanOrEqual(1);
    expect(firstData.compile.margin_erosion_actions_upserted).toBeGreaterThanOrEqual(1);
    expect(firstData.history_snapshots.backfill_rows).toBeGreaterThan(20);

    // 3. Verify Brain Pulse now reflects live multi-week recovery, 16-week trends, and payment drift
    const pulseRes = await app.request('/api/v1/brain/pulse', { headers: { cookie: ownerCookie } }, env);
    expect(pulseRes.status).toBe(200);
    const pulse = (
      (await pulseRes.json()) as {
        data: {
          pulse: { customers_count: number; verified_recovered_total: { amount: number } };
          recovery_by_week: Array<{ week_start: string; recovered: { amount: number } }>;
          trends: { points: Array<{ date: string }> } | null;
          payment_drift: { total: number } | null;
        };
      }
    ).data;

    expect(pulse.pulse.customers_count).toBe(6);
    expect(pulse.pulse.verified_recovered_total.amount).toBe(4340);
    expect(pulse.recovery_by_week.length).toBe(2);
    expect(pulse.trends?.points.length ?? 0).toBeGreaterThanOrEqual(10);
    expect(pulse.payment_drift?.total ?? 0).toBeGreaterThanOrEqual(1);

    // 4. Second run is completely idempotent
    const second = await app.request(
      '/api/v1/crm/demo-seed',
      { method: 'POST', headers: { cookie: ownerCookie } },
      env,
    );
    expect(second.status).toBe(201);
    const secondData = ((await second.json()) as { data: { customers_seeded: number; products_seeded: number } }).data;
    expect(secondData.customers_seeded).toBe(0);
    expect(secondData.products_seeded).toBe(0);
  });
});
