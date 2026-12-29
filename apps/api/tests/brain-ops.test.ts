import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import type { DatabaseSync } from 'node:sqlite';
import { createApp } from '../src/app.js';
import { generateSeedSql } from '../src/db/seed.js';
import type { Env } from '../src/env.js';
import { dispatchDueScheduledActions, MAX_SCHEDULED_RETRIES } from '../src/services/action-dispatcher.js';
import { syncAccountingConnection } from '../src/services/accounting-sync.js';
import { deliverPendingAlertEmails, reconcileActionAlerts } from '../src/services/alerts.js';
import { resolveGoldenCustomerId } from '../src/services/dq-gates.js';
import { compileAllCompaniesWithLedgerGates } from '../src/services/gated-compile.js';
import { createSqliteD1Shim, loadDrizzleMigrationsSql } from './d1-shim.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const migrationSql = loadDrizzleMigrationsSql(resolve(__dirname, '../drizzle'));
const app = createApp();
let ipCounter = 60;

interface Harness {
  env: Env;
  raw: DatabaseSync;
  cookies: Record<'owner' | 'admin' | 'rep', string>;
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
      rep: await login(env, 'alice@thames.test'),
    },
  };
}

async function call<T = Record<string, unknown>>(
  h: Harness,
  path: string,
  init: { method?: string; body?: unknown; as?: 'owner' | 'admin' | 'rep' } = {},
): Promise<{ status: number; data: T }> {
  const res = await app.request(
    `/api/v1${path}`,
    {
      method: init.method ?? 'GET',
      headers: { 'content-type': 'application/json', cookie: h.cookies[init.as ?? 'owner'] },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    },
    h.env,
  );
  const json = (await res.json()) as { data?: T } & T;
  return { status: res.status, data: (json.data ?? json) as T };
}

function insertOrphan(h: Harness, id: string) {
  h.raw.exec(
    `INSERT INTO crm_invoices (id, company_id, customer_id, order_id, invoice_number, invoice_date, due_date, amount_pence, open_balance_pence, status, created_at, updated_at)
     VALUES ('${id}', 'comp_thames', 'ghost_${id}', NULL, 'ORPH-${id}', '2026-10-01', '2026-10-15', 10000, 10000, 'open', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z')`,
  );
}

function alertRows(h: Harness, kind: string) {
  return h.raw
    .prepare(`SELECT id, status, occurrences, email_status, email_error FROM alerts WHERE company_id = 'comp_thames' AND kind = ?`)
    .all(kind) as Array<{ id: string; status: string; occurrences: number; email_status: string; email_error: string | null }>;
}

describe('generation provenance', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await setupHarness();
  });

  it('records the rule version and gating DQ run on every compiled action', async () => {
    const acct = await call<{ id: string }>(h, '/crm/accounts', { method: 'POST', body: { name: 'Provenance Ltd', postcode: 'RG1 2AA' } });
    const gate = await call<{ run_id: string }>(h, '/ontology/dq-check', { method: 'POST' });
    const dqRunId = gate.data.run_id;
    await call(h, `/crm/accounts/${acct.data.id}/invoices`, {
      method: 'POST',
      body: { invoice_number: 'PROV-1', invoice_date: '2026-10-01', due_date: '2026-11-01', amount_gbp: 950 },
    });
    // A later gated compile that changes nothing keeps the original generation provenance
    const recompile = await call<{ dq_gates: { run_id: string } }>(h, '/crm/compile', { method: 'POST', body: {} });
    expect(recompile.data.dq_gates.run_id).not.toBe(dqRunId);

    type Listed = { items: Array<{ title: string; provenance: { rule_version: number; dq_run_id: string; dq_status: string; summary: string } }> };
    const list = await call<Listed>(h, '/actions?status=open');
    const act = list.data.items.find((a) => a.title.includes('PROV-1'))!;
    expect(act.provenance.rule_version).toBe(0);
    expect(act.provenance.dq_run_id).toBe(dqRunId);
    expect(act.provenance.dq_status).toBe('succeeded');
    expect(act.provenance.summary).toContain('overdue_invoices v0 (defaults)');
    expect(act.provenance.summary).toContain(`after DQ run ${dqRunId} passed`);

    // A rule change that alters the draft refreshes the action under the new version
    await call(h, '/crm/rules/overdue_invoices', {
      method: 'PATCH',
      body: { subject_template: 'Reminder: {{invoice_number}} is overdue' },
    });
    const third = await call<{ dq_gates: { run_id: string } }>(h, '/crm/compile', { method: 'POST', body: {} });
    const after = await call<Listed>(h, '/actions?status=open');
    const refreshed = after.data.items.find((a) => a.title.includes('PROV-1'))!;
    expect(refreshed.provenance.rule_version).toBe(1);
    expect(refreshed.provenance.dq_run_id).toBe(third.data.dq_gates.run_id);

    // Pulse priority decisions carry the same explanation
    const pulse = await call<{ priority_decisions: Array<{ provenance: { summary: string } }> }>(h, '/brain/pulse');
    expect(pulse.data.priority_decisions[0]!.provenance.summary).toMatch(/^Generated by /);
  });
});

describe('per-company DQ thresholds and audited owner override', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await setupHarness();
  });

  it('validates and applies per-company thresholds', async () => {
    const before = await call<{ dq_thresholds: { max_drop_pct: number; max_orphan_invoices: number } }>(h, '/company/settings');
    expect(before.data.dq_thresholds.max_drop_pct).toBe(50);

    expect((await call(h, '/company/settings', { method: 'PATCH', body: { dq_thresholds: { max_drop_pct: 200 } } })).status).toBe(400);
    expect((await call(h, '/company/settings', { method: 'PATCH', body: { dq_thresholds: { bogus: 1 } } })).status).toBe(400);
    expect((await call(h, '/company/settings', { method: 'PATCH', as: 'rep', body: { dq_thresholds: { max_orphan_invoices: 5 } } })).status).toBe(403);

    insertOrphan(h, 'thr1');
    expect((await call<{ passed: boolean }>(h, '/ontology/dq-check', { method: 'POST' })).data.passed).toBe(false);

    const patched = await call<{ dq_thresholds: { max_orphan_invoices: number; max_drop_pct: number } }>(h, '/company/settings', {
      method: 'PATCH',
      body: { dq_thresholds: { max_orphan_invoices: 1 } },
    });
    expect(patched.data.dq_thresholds.max_orphan_invoices).toBe(1);
    expect(patched.data.dq_thresholds.max_drop_pct).toBe(50);
    expect((await call<{ passed: boolean }>(h, '/ontology/dq-check', { method: 'POST' })).data.passed).toBe(true);

    // Restore strict thresholds for the override scenario
    await call(h, '/company/settings', { method: 'PATCH', body: { dq_thresholds: { max_orphan_invoices: 0 } } });
    h.raw.exec(`DELETE FROM crm_invoices WHERE id = 'inv_thr1' OR id = 'thr1'`);
  });

  it('lets only an owner override, waives no-worse runs, refreezes on worse data, and clears on a clean run', async () => {
    insertOrphan(h, 'ovr1');
    const tripped = await call<{ passed: boolean }>(h, '/ontology/dq-check', { method: 'POST' });
    expect(tripped.data.passed).toBe(false);
    expect(alertRows(h, 'dq_breaker_tripped').filter((a) => a.status === 'open')).toHaveLength(1);

    expect((await call(h, '/ontology/dq-override', { method: 'POST', as: 'admin', body: { reason: 'Admin should not be able to do this' } })).status).toBe(403);
    expect((await call(h, '/ontology/dq-override', { method: 'POST', body: { reason: 'short' } })).status).toBe(400);

    const override = await call<{ id: string; accepted: Record<string, number>; expires_at: string }>(h, '/ontology/dq-override', {
      method: 'POST',
      body: { reason: 'Orphan is a known legacy import, being fixed in Sage' },
    });
    expect(override.status).toBe(201);
    expect(override.data.accepted.no_orphan_invoices).toBe(1);
    expect(Date.parse(override.data.expires_at) - Date.now()).toBeGreaterThan(6 * 86_400_000);
    expect(alertRows(h, 'dq_breaker_tripped').every((a) => a.status === 'resolved')).toBe(true);

    // Second override while not frozen is rejected
    expect((await call(h, '/ontology/dq-override', { method: 'POST', body: { reason: 'Trying to override twice here' } })).status).toBe(409);

    // Unfrozen: compile runs and the pulse shows the override as a warning, not an error
    const compile = await call<{ frozen: boolean; dq_gates: { passed: boolean; waived_gates: string[] } }>(h, '/crm/compile', {
      method: 'POST',
      body: {},
    });
    expect(compile.data.frozen).toBe(false);
    expect(compile.data.dq_gates.waived_gates).toEqual(['no_orphan_invoices']);
    const pulse = await call<{ compiler_pipeline: { frozen: boolean; stages: Array<{ id: string; status: string }> } }>(h, '/brain/pulse');
    expect(pulse.data.compiler_pipeline.frozen).toBe(false);
    expect(pulse.data.compiler_pipeline.stages.find((s) => s.id === 'dq_gates')!.status).toBe('warn');

    // Worse data (2 orphans > accepted 1) trips again despite the override
    insertOrphan(h, 'ovr2');
    const worse = await call<{ passed: boolean; failed_gates: string[] }>(h, '/ontology/dq-check', { method: 'POST' });
    expect(worse.data.passed).toBe(false);
    expect(worse.data.failed_gates).toContain('no_orphan_invoices');

    // Back to accepted level -> waived again; then a fully clean run clears the override
    h.raw.exec(`DELETE FROM crm_invoices WHERE id = 'ovr2'`);
    expect((await call<{ passed: boolean }>(h, '/ontology/dq-check', { method: 'POST' })).data.passed).toBe(true);
    h.raw.exec(`DELETE FROM crm_invoices WHERE id = 'ovr1'`);
    expect((await call<{ passed: boolean; waived_gates: string[] }>(h, '/ontology/dq-check', { method: 'POST' })).data.waived_gates).toEqual([]);
    const cleared = h.raw.prepare(`SELECT cleared_reason FROM dq_overrides WHERE id = ?`).get(override.data.id) as { cleared_reason: string };
    expect(cleared.cleared_reason).toBe('clean_run');

    const audit = h.raw
      .prepare(`SELECT COUNT(*) AS n FROM audit_events WHERE event_type = 'dq_override_applied'`)
      .get() as { n: number };
    expect(Number(audit.n)).toBe(1);
  });

  it('revoking an override refreezes a tripped run', async () => {
    insertOrphan(h, 'rev1');
    await call(h, '/ontology/dq-check', { method: 'POST' });
    const ov = await call<{ id: string }>(h, '/ontology/dq-override', { method: 'POST', body: { reason: 'Temporary acceptance for testing' } });
    const revoked = await call<{ frozen: boolean }>(h, `/ontology/dq-override/${ov.data.id}/revoke`, { method: 'POST' });
    expect(revoked.status).toBe(200);
    expect(revoked.data.frozen).toBe(true);
    expect((await call(h, `/ontology/dq-override/${ov.data.id}/revoke`, { method: 'POST' })).status).toBe(404);
    h.raw.exec(`DELETE FROM crm_invoices WHERE id = 'rev1'`);
  });
});

describe('owner alerts', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await setupHarness();
  });

  it('dedupes breaker alerts per day, restricts access, and supports acknowledgement', async () => {
    insertOrphan(h, 'al1');
    await call(h, '/ontology/dq-check', { method: 'POST' });
    await call(h, '/ontology/dq-check', { method: 'POST' });
    const rows = alertRows(h, 'dq_breaker_tripped');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.occurrences).toBe(2);

    expect((await call(h, '/alerts', { as: 'rep' })).status).toBe(403);
    const listed = await call<{ items: Array<{ id: string; status: string }>; open_count: number }>(h, '/alerts');
    expect(listed.data.open_count).toBe(1);

    const pulse = await call<{ compiler_pipeline: { open_alerts_count: number } }>(h, '/brain/pulse');
    expect(pulse.data.compiler_pipeline.open_alerts_count).toBe(1);
    const repPulse = await call<{ compiler_pipeline: { open_alerts_count: number } }>(h, '/brain/pulse', { as: 'rep' });
    expect(repPulse.data.compiler_pipeline.open_alerts_count).toBe(0);

    const ack = await call(h, `/alerts/${rows[0]!.id}/acknowledge`, { method: 'POST' });
    expect(ack.status).toBe(200);
    expect((await call(h, `/alerts/${rows[0]!.id}/acknowledge`, { method: 'POST' })).status).toBe(404);
  });

  it('emails owners through a connected mailbox, and skips without one', async () => {
    const dry = await deliverPendingAlertEmails(h.env);
    expect(dry.skipped).toBeGreaterThanOrEqual(1);
    expect(alertRows(h, 'dq_breaker_tripped')[0]!.email_status).toBe('skipped');

    // A new alert with a Graph mailbox connected is delivered once per owner
    h.raw.exec(`DELETE FROM crm_invoices WHERE id = 'al1'`);
    const calls: string[] = [];
    const graphEnv: Env = {
      ...h.env,
      EMAIL_MODE: 'graph',
      MS_GRAPH_ACCESS_TOKEN: 'test-token',
      OAUTH_FETCH: {
        fetch: async (input: RequestInfo | URL) => {
          calls.push(String(input));
          return new Response(null, { status: 202, headers: { 'request-id': 'graph-req-1' } });
        },
      },
    };
    h.raw.exec(
      `INSERT INTO accounting_connections (company_id, provider, status, sync_enabled, updated_at)
       VALUES ('comp_thames', 'xero', 'connected', 1, '2026-12-20T00:00:00Z')`,
    );
    // No TOKEN_ENCRYPTION_KEY -> sync fails -> alert raised
    const sync = await syncAccountingConnection(h.env, 'comp_thames', 'xero', 'manual');
    expect(sync.status).toBe('failed');
    expect(alertRows(h, 'accounting_sync_failed')).toHaveLength(1);

    const sent = await deliverPendingAlertEmails(graphEnv);
    expect(sent.sent).toBe(1);
    const owners = h.raw.prepare(`SELECT COUNT(*) AS n FROM users WHERE company_id = 'comp_thames' AND role = 'owner' AND active = 1`).get() as { n: number };
    expect(calls.filter((u) => u.includes('graph.microsoft.com'))).toHaveLength(Number(owners.n));
    expect(alertRows(h, 'accounting_sync_failed')[0]!.email_status).toBe('sent');

    // Never emailed twice
    expect((await deliverPendingAlertEmails(graphEnv)).checked).toBe(0);
  });

  it('raises an alert when a scheduled send exhausts its retries and resolves it once handled', async () => {
    // Re-run DQ check after earlier test deleted the orphan invoice so the ledger is unfrozen
    await call(h, '/ontology/dq-check', { method: 'POST' });
    h.raw.exec(
      `INSERT INTO actions (id, company_id, playbook, action_type, subject_type, subject_id, subject_name, rep_code, title, impact_pence, urgency, status, evidence_json, draft_json, scheduled_for, retry_count, run_id, created_at, updated_at)
       VALUES ('act_exhaust', 'comp_thames', 'overdue_invoices', 'send_email', 'customer', 'cust_x', 'Exhaust Co', 'HOUSE', 'Chase EXH-1', 5000, 'medium', 'scheduled',
               '[]', '{"to":"ap@exhaust.example","contact_name":"AP","subject":"Hi","body":"Pay"}', '2026-12-01T00:00:00Z', ${MAX_SCHEDULED_RETRIES - 1}, 'native_ledger', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')`,
    );
    const failingEnv: Env = {
      ...h.env,
      EMAIL_MODE: 'graph',
      MS_GRAPH_ACCESS_TOKEN: 'test-token',
      OAUTH_FETCH: { fetch: async () => new Response('boom', { status: 500 }) },
    };
    const summary = await dispatchDueScheduledActions(failingEnv);
    expect(summary.exhausted).toBe(1);
    expect(alertRows(h, 'scheduled_action_exhausted').filter((a) => a.status === 'open')).toHaveLength(1);

    h.raw.exec(`UPDATE actions SET status = 'dismissed' WHERE id = 'act_exhaust'`);
    expect(await reconcileActionAlerts(h.env.DB, MAX_SCHEDULED_RETRIES)).toBe(1);
    expect(alertRows(h, 'scheduled_action_exhausted')[0]!.status).toBe('resolved');
  });
});

describe('cron gating and legacy crosswalk re-key', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await setupHarness();
  });

  it('re-runs DQ gates on cron only when the ledger changed', async () => {
    const cronRuns = () =>
      Number(
        (h.raw.prepare(`SELECT COUNT(*) AS n FROM pipeline_runs WHERE company_id = 'comp_thames' AND raw_prefix = 'cron_ledger_change'`).get() as { n: number }).n,
      );

    // Seed has no native ledger rows -> nothing to gate
    await compileAllCompaniesWithLedgerGates(h.env.DB);
    expect(cronRuns()).toBe(0);
    const afterFirst = 0;

    await new Promise((r) => setTimeout(r, 5));
    const acct = await call<{ id: string }>(h, '/crm/accounts', { method: 'POST', body: { name: 'Cron Change Ltd' } });
    await call(h, `/crm/accounts/${acct.data.id}/invoices`, {
      method: 'POST',
      body: { invoice_date: '2026-12-01', due_date: '2027-01-15', amount_gbp: 120 },
    });
    await compileAllCompaniesWithLedgerGates(h.env.DB);
    expect(cronRuns()).toBe(afterFirst + 1);

    // No further ledger writes -> no new gate run on the next tick
    await compileAllCompaniesWithLedgerGates(h.env.DB);
    expect(cronRuns()).toBe(afterFirst + 1);
  });

  it('re-keys legacy engine match keys (dry run first) so new sources match old golden records', async () => {
    const acct = await call<{ id: string }>(h, '/crm/accounts', { method: 'POST', body: { name: 'Legacy Timber Ltd', postcode: 'RG4 5BB' } });
    h.raw.exec(`
      INSERT INTO identity_crosswalk (company_id, source_system, entity_type, source_id, golden_id, match_key, first_seen_run_id, created_at)
      VALUES ('comp_thames', 'sage', 'customer', 'sage_legacy_1', '${acct.data.id}', 'legacytimberltd|RG45BB', 'run_old', '2026-01-01T00:00:00Z');
      INSERT INTO pipeline_runs (id, company_id, status, transform_version, raw_prefix, started_at)
      VALUES ('run_engine_old', 'comp_thames', 'succeeded', 'v0.1.0', 'comp_thames/raw/run_engine_old', '2026-01-01T00:00:00Z');
      INSERT INTO ont_object_snapshots (company_id, run_id, object_type, object_id, rep_code, search_text, summary_json)
      VALUES ('comp_thames', 'run_engine_old', 'customer', 'cust_snapshot_only', 'REP_A', 'kennet', '{"name":"Kennet Valley Foods","postcode":"RG7 1AA"}');
      INSERT INTO identity_crosswalk (company_id, source_system, entity_type, source_id, golden_id, match_key, first_seen_run_id, created_at)
      VALUES ('comp_thames', 'csv', 'customer', 'csv_kv_1', 'cust_snapshot_only', 'kennetvalleyfoods|RG71AA', 'run_old', '2026-01-01T00:00:00Z');
      INSERT INTO identity_crosswalk (company_id, source_system, entity_type, source_id, golden_id, match_key, first_seen_run_id, created_at)
      VALUES ('comp_thames', 'csv', 'customer', 'csv_ghost', 'cust_unknown', 'ghostco|', 'run_old', '2026-01-01T00:00:00Z');
    `);

    expect((await call(h, '/ontology/crosswalk/rekey', { method: 'POST', as: 'rep', body: {} })).status).toBe(403);

    type Summary = { dry_run: boolean; legacy_rows: number; rekeyed: number; unresolved: unknown[] };
    const preview = await call<Summary>(h, '/ontology/crosswalk/rekey', { method: 'POST', body: {} });
    expect(preview.data.dry_run).toBe(true);
    expect(preview.data.legacy_rows).toBe(3);
    expect(preview.data.rekeyed).toBe(2);
    expect(preview.data.unresolved).toHaveLength(1);
    expect(
      (h.raw.prepare(`SELECT match_key FROM identity_crosswalk WHERE source_id = 'sage_legacy_1'`).get() as { match_key: string }).match_key,
    ).toBe('legacytimberltd|RG45BB');

    const applied = await call<Summary>(h, '/ontology/crosswalk/rekey', { method: 'POST', body: { dry_run: false } });
    expect(applied.data.rekeyed).toBe(2);
    expect(
      (h.raw.prepare(`SELECT match_key FROM identity_crosswalk WHERE source_id = 'sage_legacy_1'`).get() as { match_key: string }).match_key,
    ).toBe('legacy timber|rg45bb');

    // A brand-new source system now converges on the legacy golden record
    const resolved = await resolveGoldenCustomerId(h.env.DB, {
      companyId: 'comp_thames',
      sourceSystem: 'xero',
      sourceId: 'xero_kv_9',
      name: 'Kennet Valley Foods Limited',
      postcode: 'rg7 1aa',
      runId: 'run_new',
      nowIso: new Date().toISOString(),
    });
    expect(resolved.reused).toBe(true);
    expect(resolved.goldenId).toBe('cust_snapshot_only');
  });
});
