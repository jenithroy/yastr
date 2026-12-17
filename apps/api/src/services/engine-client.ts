import { and, eq, like } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import type { OntologyObjectType } from '@yastr/ontology';
import { ontObjectSnapshots } from '../db/schema.js';
import type { Env } from '../env.js';

export interface EngineListObjectsRequest {
  company_id: string;
  run_id: string;
  type: OntologyObjectType;
  rep_code?: string;
  search?: string;
  limit?: number;
}

export interface EngineProfileRequest {
  company_id: string;
  run_id: string;
  type: OntologyObjectType;
  id: string;
  rep_code?: string;
}

export interface EnginePipelineRequest {
  company_id: string;
  run_id: string;
  as_of_date: string;
  transform_version?: string;
  existing_crosswalk: Array<{
    company_id: string;
    source_system: string;
    entity_type: string;
    source_id: string;
    golden_id: string;
    match_key: string;
    first_seen_run_id: string;
    created_at: string;
  }>;
  crosswalk_redirects: Array<{
    from_golden_id: string;
    to_golden_id: string;
  }>;
  trackable_actions: Array<{
    id: string;
    playbook: 'overdue_invoices' | 'dormant_accounts';
    subject_id: string;
    status: 'approved' | 'done';
    approved_at: string;
    evidence: unknown[];
    already_recovered_pence: number;
    already_recorded_keys: string[];
  }>;
}

export interface EnginePipelineResponse {
  run_id: string;
  company_id: string;
  status: 'succeeded' | 'failed_checks' | 'failed';
  transform_version: string;
  raw_prefix: string;
  ont_prefix: string | null;
  as_of_date: string;
  checks: Array<{
    check_name: string;
    passed: boolean;
    actual_value: string;
    threshold: string;
    details: Record<string, unknown>;
  }>;
  new_crosswalk_entries: EnginePipelineRequest['existing_crosswalk'];
  row_counts: Record<string, number>;
  generated_actions: Array<{
    id: string;
    company_id: string;
    playbook: 'overdue_invoices' | 'dormant_accounts';
    action_type: 'send_email';
    subject_type: 'customer';
    subject_id: string;
    subject_name: string;
    rep_code: string;
    title: string;
    impact_pence: number;
    urgency: 'high' | 'medium' | 'low';
    evidence: unknown[];
    draft: { to: string; contact_name: string; subject: string; body: string };
    run_id: string;
  }>;
  detected_outcomes: Array<{
    id: string;
    action_id: string;
    outcome_type: 'invoice_paid' | 'customer_reordered';
    recovered_pence: number;
    evidence: Record<string, unknown>;
    detected_run_id: string;
    detected_at: string;
    resolves_action: boolean;
  }>;
  resolved_action_ids: string[];
  error_message: string | null;
}

async function callEngine(
  env: Env,
  companyId: string,
  path: string,
  body: unknown,
): Promise<Response> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
  };
  if (env.ENGINE_INTERNAL_TOKEN) {
    headers['x-engine-token'] = env.ENGINE_INTERNAL_TOKEN;
  }

  const init: RequestInit = {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  };

  if (env.ENGINE_FETCH) {
    return env.ENGINE_FETCH.fetch(`http://engine.internal${path}`, init);
  }

  if (env.ENGINE_CONTAINER) {
    const id = env.ENGINE_CONTAINER.idFromName(companyId);
    const stub = env.ENGINE_CONTAINER.get(id);
    return stub.fetch(`http://container${path}`, init);
  }

  const baseUrl = (env.ENGINE_URL ?? 'http://127.0.0.1:8080').replace(/\/$/, '');
  return fetch(`${baseUrl}${path}`, init);
}

function hasLiveEngine(env: Env): boolean {
  return Boolean(env.ENGINE_FETCH || env.ENGINE_CONTAINER || env.ENGINE_URL);
}

export async function engineListObjects(
  env: Env,
  req: EngineListObjectsRequest,
): Promise<Record<string, unknown>[]> {
  if (!hasLiveEngine(env)) {
    const db = drizzle(env.DB);
    const conditions = [
      eq(ontObjectSnapshots.companyId, req.company_id),
      eq(ontObjectSnapshots.runId, req.run_id),
      eq(ontObjectSnapshots.objectType, req.type),
    ];
    if (req.rep_code) {
      conditions.push(eq(ontObjectSnapshots.repCode, req.rep_code));
    }
    if (req.search && req.search.trim()) {
      conditions.push(like(ontObjectSnapshots.searchText, `%${req.search.trim().toLowerCase()}%`));
    }
    const rows = await db
      .select({ summaryJson: ontObjectSnapshots.summaryJson })
      .from(ontObjectSnapshots)
      .where(and(...conditions))
      .limit(Math.min(Math.max(req.limit ?? 50, 1), 200));

    return rows.map((r) => JSON.parse(r.summaryJson) as Record<string, unknown>);
  }

  const res = await callEngine(env, req.company_id, '/internal/query/objects', req);
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Engine listObjects failed (${res.status}): ${errText}`);
  }
  const payload = (await res.json()) as { items: Record<string, unknown>[] };
  return payload.items;
}

export async function engineGetObjectProfile(
  env: Env,
  req: EngineProfileRequest,
): Promise<Record<string, unknown> | null> {
  if (!hasLiveEngine(env)) {
    const db = drizzle(env.DB);
    const conditions = [
      eq(ontObjectSnapshots.companyId, req.company_id),
      eq(ontObjectSnapshots.runId, req.run_id),
      eq(ontObjectSnapshots.objectType, req.type),
      eq(ontObjectSnapshots.objectId, req.id),
    ];
    if (req.rep_code) {
      conditions.push(eq(ontObjectSnapshots.repCode, req.rep_code));
    }
    const [row] = await db
      .select({ profileJson: ontObjectSnapshots.profileJson })
      .from(ontObjectSnapshots)
      .where(and(...conditions))
      .limit(1);

    if (!row || !row.profileJson) {
      return null;
    }
    return JSON.parse(row.profileJson) as Record<string, unknown>;
  }

  const res = await callEngine(env, req.company_id, '/internal/query/profile', req);
  if (res.status === 404) {
    return null;
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Engine getObjectProfile failed (${res.status}): ${errText}`);
  }
  const payload = (await res.json()) as { profile: Record<string, unknown> };
  return payload.profile;
}

export async function engineRunPipeline(
  env: Env,
  req: EnginePipelineRequest,
): Promise<EnginePipelineResponse> {
  if (!hasLiveEngine(env)) {
    throw new Error(
      'Live pipeline trigger requires Cloudflare Containers (Workers Paid) or ENGINE_URL. On Free Tier, run the DuckDB batch publisher locally or in GitHub Actions.',
    );
  }
  const res = await callEngine(env, req.company_id, '/internal/pipeline/run', req);
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Engine pipeline failed (${res.status}): ${errText}`);
  }
  return (await res.json()) as EnginePipelineResponse;
}
