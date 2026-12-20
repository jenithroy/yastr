import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import type { DatabaseSync } from 'node:sqlite';
import { addDaysIso } from '@yastr/ontology';
import { createApp } from '../src/app.js';
import { generateSeedSql } from '../src/db/seed.js';
import type { Env } from '../src/env.js';
import { snapshotAllCompanies, writeCompanySnapshots } from '../src/services/customer-history.js';
import { createSqliteD1Shim, loadDrizzleMigrationsSql } from './d1-shim.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const migrationSql = loadDrizzleMigrationsSql(resolve(__dirname, '../drizzle'));
const app = createApp();
const TODAY = new Date().toISOString().slice(0, 10);
let ipCounter = 120;

type Who = 'owner' | 'admin' | 'alice' | 'bob' | 'credit';
interface Harness {
  env: Env;
  raw: DatabaseSync;
  cookies: Record<Who, string>;
}

async function login(env: Env, email: string): Promise<string> {
  const res = await app.request(
    '/api/v1/auth/login',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': `198.51.100.${ipCounter++}` },
      body: JSON.stringify({ email, password: 'yastr-dev-password' }),
    },
    env,
  );
  if (res.status !== 200) throw new Error(`Login failed for ${email}: ${res.status}`);
  return res.headers.get('set-cookie')!.split(';')[0]!;
}

async function setupHarness(): Promise<Harness> {
  const shim = createSqliteD1Shim(migrationSql);
  shim.raw.exec(await generateSeedSql());
  const env: Env = {
    DB: shim.db,
    APP_VERSION: '0.1.0-test',
    EMAIL_MODE: 'dry_run',
    DAILY_EMAIL_LIMIT: '50',
    SESSION_COOKIE_SECURE: 'false',
  };
  return {
    env,
    raw: shim.raw,
    cookies: {
      owner: await login(env, 'owner@thames.test'),
      admin: await login(env, 'admin@thames.test'),
      alice: await login(env, 'alice@thames.test'),
      bob: await login(env, 'bob@thames.test'),
      credit: await login(env, 'credit@thames.test'),
    },
  };
}

async function call<T = Record<string, unknown>>(
  h: Harness,
  path: string,
  init: { method?: string; body?: unknown; as?: Who } = {},
): Promise<{ status: number; data: T; raw: string }> {
  const res = await app.request(
    `/api/v1${path}`,
    {
      method: init.method ?? 'GET',
      headers: { 'content-type': 'application/json', cookie: h.cookies[init.as ?? 'owner'] },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    },
    h.env,
  );
  const raw = await res.text();
  const json = JSON.parse(raw) as { data?: T } & T;
  return { status: res.status, data: (json.data ?? json) as T, raw };
}

let seq = 0;
/** Ledger invoice due `dueAgo` days before today; paid `late` days after due, or open when null. */
function addInvoice(h: Harness, customerId: string, dueAgo: number, late: number | null, pence = 50_000) {
  const id = `hinv_${++seq}`;
  const due = addDaysIso(TODAY, -dueAgo);
  const issued = addDaysIso(due, -30);
  h.raw.exec(
    `INSERT INTO crm_invoices (id, company_id, customer_id, order_id, invoice_number, invoice_date, due_date, amount_pence, open_balance_pence, status, created_at, updated_at)
     VALUES ('${id}', 'comp_thames', '${customerId}', NULL, 'H-${seq}', '${issued}', '${due}', ${pence}, ${late === null ? pence : 0},
             '${late === null ? 'open' : 'paid'}', '${issued}T09:00:00Z', '${issued}T09:00:00Z')`,
  );
  if (late !== null) {
    const paid = addDaysIso(due, late);
    h.raw.exec(
      `INSERT INTO crm_payments (id, company_id, customer_id, invoice_id, payment_date, amount_pence, reference, created_at)
       VALUES ('hpay_${seq}', 'comp_thames', '${customerId}', '${id}', '${paid}', ${pence}, NULL, '${paid}T09:00:00Z')`,
    );
  }
  return id;
}

function snapshotCount(h: Harness, customerId: string, source?: string) {
  const row = h.raw
    .prepare(
      `SELECT COUNT(*) AS n FROM customer_metric_snapshots WHERE company_id = 'comp_thames' AND customer_id = ?${source ? ' AND source = ?' : ''}`,
    )
    .get(...(source ? [customerId, source] : [customerId])) as { n: number };
  return Number(row.n);
}

describe('customer metric history', () => {
  let h: Harness;
  let drifter: string; // REP_B, pays later and later
  let steady: string; // REP_A, consistent payer

  beforeAll(async () => {
    h = await setupHarness();
    drifter = (await call<{ id: string }>(h, '/crm/accounts', { method: 'POST', body: { name: 'Drift Joinery Ltd', rep_code: 'REP_B' } })).data.id;
    steady = (await call<{ id: string }>(h, '/crm/accounts', { method: 'POST', body: { name: 'Steady Roofing Ltd', rep_code: 'REP_A' } })).data.id;

    // Drifter: paid ~4 days late for months, recently 25 late plus one invoice 30 days overdue
    addInvoice(h, drifter, 160, 5);
    addInvoice(h, drifter, 120, 3);
    addInvoice(h, drifter, 80, 4);
    addInvoice(h, drifter, 40, 25);
    addInvoice(h, drifter, 30, null);
    // Steady: always about 2 days late
    for (const ago of [170, 130, 90, 50, 20]) addInvoice(h, steady, ago, 2);
  });

  it('writes daily snapshots, backfills weekly points from the ledger, and flags drift', async () => {
    const summary = await snapshotAllCompanies(h.env.DB);
    expect(summary.companies_snapshotted).toBeGreaterThanOrEqual(1);
    expect(summary.drifting).toBe(1);
    expect(snapshotCount(h, drifter, 'daily')).toBe(1);
    expect(snapshotCount(h, drifter, 'backfill')).toBeGreaterThan(20);

    const today = h.raw
      .prepare(`SELECT payment_drift, credit_used_pence, days_late_recent, days_late_baseline FROM customer_metric_snapshots WHERE customer_id = ? AND snapshot_date = ?`)
      .get(drifter, TODAY) as { payment_drift: number; credit_used_pence: number; days_late_recent: number; days_late_baseline: number };
    expect(today.payment_drift).toBe(1);
    expect(today.credit_used_pence).toBe(50_000);
    expect(today.days_late_baseline).toBe(4);
    expect(today.days_late_recent).toBe(27.5);

    // Six weeks ago the recent invoice was not yet due: no drift then
    const past = h.raw
      .prepare(`SELECT payment_drift FROM customer_metric_snapshots WHERE customer_id = ? AND snapshot_date = ?`)
      .get(drifter, addDaysIso(TODAY, -42)) as { payment_drift: number };
    expect(past.payment_drift).toBe(0);
  });

  it('skips unchanged companies and only rebuilds backfill for customers whose ledger changed', async () => {
    const again = await snapshotAllCompanies(h.env.DB);
    expect(again.companies_snapshotted).toBe(0);

    const steadyBefore = h.raw
      .prepare(`SELECT MAX(computed_at) AS t FROM customer_metric_snapshots WHERE customer_id = ? AND source = 'backfill'`)
      .get(steady) as { t: string };
    await new Promise((r) => setTimeout(r, 5));
    h.raw.exec(`UPDATE crm_invoices SET updated_at = '${new Date().toISOString()}' WHERE customer_id = '${drifter}' AND status = 'open'`);
    await new Promise((r) => setTimeout(r, 5));

    const changed = await snapshotAllCompanies(h.env.DB);
    expect(changed.companies_snapshotted).toBe(1);
    expect(changed.backfill_rows).toBeGreaterThan(0);
    const steadyAfter = h.raw
      .prepare(`SELECT MAX(computed_at) AS t FROM customer_metric_snapshots WHERE customer_id = ? AND source = 'backfill'`)
      .get(steady) as { t: string };
    expect(steadyAfter.t).toBe(steadyBefore.t);
  });

  it('never lets backfill overwrite a recorded daily snapshot', async () => {
    const date = addDaysIso(TODAY, -7);
    h.raw.exec(
      `UPDATE customer_metric_snapshots SET source = 'daily', revenue_12m_pence = 123 WHERE customer_id = '${steady}' AND snapshot_date = '${date}'`,
    );
    await writeCompanySnapshots(h.env.DB, 'comp_thames', { rebuildBackfill: true });
    const row = h.raw
      .prepare(`SELECT source, revenue_12m_pence FROM customer_metric_snapshots WHERE customer_id = ? AND snapshot_date = ?`)
      .get(steady, date) as { source: string; revenue_12m_pence: number };
    expect(row).toEqual({ source: 'daily', revenue_12m_pence: 123 });
  });

  it('serves trends and drift in the pulse, scoped by role and rep', async () => {
    type Pulse = {
      trends: { points: Array<Record<string, unknown>>; change_30d: Record<string, unknown> | null } | null;
      payment_drift: { total: number; credit_used?: unknown; items: Array<{ customer_name: string; credit_used?: unknown }> } | null;
    };
    const owner = await call<Pulse>(h, '/brain/pulse');
    expect(owner.data.trends!.points.length).toBeGreaterThan(20);
    expect(owner.data.trends!.change_30d!.credit_used).toBeDefined();
    expect(owner.data.payment_drift!.total).toBe(1);
    expect(owner.data.payment_drift!.items[0]!.customer_name).toBe('Drift Joinery Ltd');
    expect(owner.data.payment_drift!.credit_used).toEqual({ amount: 500, currency: 'GBP' });

    const bob = await call<Pulse>(h, '/brain/pulse', { as: 'bob' });
    expect(bob.data.payment_drift!.total).toBe(1);
    expect(bob.raw).not.toContain('credit_used');

    const alice = await call<Pulse>(h, '/brain/pulse', { as: 'alice' });
    expect(alice.data.payment_drift!.total).toBe(0);
    expect(alice.data.trends!.points.every((p) => p.customers === 1)).toBe(true);

    const admin = await call<Pulse>(h, '/brain/pulse', { as: 'admin' });
    expect(admin.data.trends).toBeNull();
    expect(admin.data.payment_drift).toBeNull();
  });

  it('serves per-customer history with a live point, drift assessment and governance', async () => {
    type History = {
      available: boolean;
      points: Array<{ source: string; date: string }>;
      current: { credit_used?: unknown; days_late_recent: number } | null;
      change_30d: { compared_to: string } | null;
      payment_drift: { drifting: boolean; reason: string } | null;
    };
    const owner = await call<History>(h, `/crm/accounts/${drifter}/history`);
    expect(owner.status).toBe(200);
    expect(owner.data.points.at(-1)).toMatchObject({ source: 'live', date: TODAY });
    expect(owner.data.points.filter((p) => p.date === TODAY)).toHaveLength(1);
    expect(owner.data.payment_drift!.drifting).toBe(true);
    expect(owner.data.payment_drift!.reason).toContain('Usually pays 4 days late');
    expect(owner.data.current!.credit_used).toEqual({ amount: 500, currency: 'GBP' });
    expect(owner.data.change_30d!.compared_to <= addDaysIso(TODAY, -30)).toBe(true);

    const credit = await call<History>(h, `/crm/accounts/${drifter}/history`, { as: 'credit' });
    expect(credit.data.current!.credit_used).toBeDefined();

    const bob = await call<History>(h, `/crm/accounts/${drifter}/history`, { as: 'bob' });
    expect(bob.status).toBe(200);
    expect(bob.raw).not.toContain('credit_used');

    expect((await call(h, `/crm/accounts/${drifter}/history`, { as: 'alice' })).status).toBe(404);
    expect((await call(h, `/crm/accounts/${drifter}/history`, { as: 'admin' })).status).toBe(403);

    const unknown = await call<History>(h, '/crm/accounts/cust_not_native/history');
    expect(unknown.data.available).toBe(false);
  });

  it('lets owners and admins rebuild history, with an audit event', async () => {
    expect((await call(h, '/brain/history/rebuild', { method: 'POST', body: {}, as: 'alice' })).status).toBe(403);
    expect((await call(h, '/brain/history/rebuild', { method: 'POST', body: { backfill_weeks: 99 } })).status).toBe(400);
    const res = await call<{ customers: number; drifting: number; backfill_rows: number }>(h, '/brain/history/rebuild', {
      method: 'POST',
      body: { backfill_weeks: 8 },
      as: 'admin',
    });
    expect(res.status).toBe(200);
    expect(res.data.drifting).toBe(1);
    expect(res.data.backfill_rows).toBeGreaterThan(0);
    const audit = h.raw
      .prepare(`SELECT COUNT(*) AS n FROM audit_events WHERE event_type = 'customer_history_rebuilt'`)
      .get() as { n: number };
    expect(Number(audit.n)).toBe(1);
  });

  it('prunes snapshots of customers that no longer exist (merged away)', async () => {
    expect(snapshotCount(h, steady)).toBeGreaterThan(0);
    h.raw.exec(`DELETE FROM crm_payments WHERE customer_id = '${steady}'`);
    h.raw.exec(`DELETE FROM crm_invoices WHERE customer_id = '${steady}'`);
    h.raw.exec(`DELETE FROM crm_customers WHERE id = '${steady}'`);
    const res = await snapshotAllCompanies(h.env.DB);
    expect(res.pruned_rows).toBeGreaterThan(0);
    expect(snapshotCount(h, steady)).toBe(0);
  });
});
