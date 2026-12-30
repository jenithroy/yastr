import { z } from 'zod';
import {
  canAuthorOntology,
  canReadObjectType,
  ROLE_POLICIES,
  stripHiddenFields,
  type Principal,
} from '@yastr/ontology';
import type { Env } from '../env.js';
import { writeAuditEvent } from '../middleware/audit.js';
import { createOntologyGraphStore, GraphStoreError } from './ontology-graph.js';
import { runGovernedOntologyQuery } from './ontology-query.js';

export const CopilotMessageSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string().trim().min(1).max(6000),
});

export const CopilotChatInputSchema = z.object({
  message: z.string().trim().min(1).max(4000),
  history: z.array(CopilotMessageSchema).max(16).optional().default([]),
  model: z.string().trim().min(1).max(100).optional(),
  include_memory: z.boolean().optional().default(true),
  log_conversation: z.boolean().optional().default(false),
});

export type CopilotChatInput = z.infer<typeof CopilotChatInputSchema>;

export interface RecalledMemoryItem {
  id: string;
  content: string;
  kind: string;
  tags: string[];
  score: number;
  updated_at?: string;
  related?: Array<{ relation: string; memory: { id: string; content: string } }>;
}

export interface CopilotStatusPayload {
  configured: boolean;
  online: boolean;
  url: string | null;
  default_model: string;
  available_models: string[];
  graph_engine: 'ladybugdb' | 'd1_property_graph';
  can_run_cypher: boolean;
  can_trigger_dream: boolean;
  memory_stats: {
    active: number;
    superseded: number;
    forgotten: number;
    pending_episodes: number;
    dreamed_episodes: number;
    edges_total: number;
  } | null;
  error?: string;
}

export interface CopilotChatResult {
  reply: string;
  model: string;
  latency_ms: number;
  storage_engine: 'ladybugdb' | 'd1_property_graph';
  logged_for_dreaming: boolean;
  grounding: {
    role: Principal['role'];
    row_scoped_to_rep: boolean;
    customers_loaded: number;
    actions_loaded: number;
    memories_recalled: number;
    recalled_memories: RecalledMemoryItem[];
    cypher_query?: string;
    cypher_rows?: number;
  };
}

export interface OutcomeDreamEvent {
  decision: 'approve' | 'dismiss' | 'schedule';
  action_id: string;
  playbook: string;
  subject_name: string;
  impact_gbp: number;
  note?: string | null;
  edited_draft?: boolean;
  scheduled_for?: string | null;
  delivery_mode?: string | null;
}

function getLocalAiConfig(env: Env): {
  configured: boolean;
  baseUrl: string;
  token: string;
  defaultModel: string;
} {
  const baseUrl = (env.LOCAL_AI_URL ?? '').trim().replace(/\/$/, '');
  const token = (env.LOCAL_AI_TOKEN ?? '').trim();
  const defaultModel = (env.LOCAL_AI_MODEL ?? 'llama3.1:8b').trim() || 'llama3.1:8b';
  return {
    configured: Boolean(env.LOCAL_AI_FETCH || (baseUrl && token)),
    baseUrl: baseUrl || 'http://local-ai.internal',
    token,
    defaultModel,
  };
}

async function callLocalAi(
  env: Env,
  path: string,
  init: { method?: 'GET' | 'POST'; body?: unknown; timeoutMs?: number } = {},
): Promise<Response> {
  const cfg = getLocalAiConfig(env);
  const headers: Record<string, string> = {};
  if (cfg.token) {
    headers.authorization = `Bearer ${cfg.token}`;
  }
  if (init.body !== undefined) {
    headers['content-type'] = 'application/json';
  }
  const reqInit: RequestInit = {
    method: init.method ?? 'GET',
    headers,
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  };

  if (env.LOCAL_AI_FETCH) {
    return env.LOCAL_AI_FETCH.fetch(`${cfg.baseUrl}${path}`, reqInit);
  }

  return fetch(`${cfg.baseUrl}${path}`, {
    ...reqInit,
    signal: AbortSignal.timeout(init.timeoutMs ?? 60_000),
  });
}

async function callMemoryMcpTool<T = Record<string, unknown>>(
  env: Env,
  toolName: string,
  args: Record<string, unknown>,
  timeoutMs = 15_000,
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  const cfg = getLocalAiConfig(env);
  if (!cfg.configured) {
    return { ok: false, error: 'Local AI Gateway is not configured' };
  }
  try {
    const res = await callLocalAi(env, '/mcp', {
      method: 'POST',
      timeoutMs,
      body: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: toolName, arguments: args },
      },
    });
    if (!res.ok) {
      return { ok: false, error: `Memory MCP HTTP ${res.status}` };
    }
    const rpc = (await res.json()) as {
      result?: { isError?: boolean; structuredContent?: T; content?: Array<{ text?: string }> };
      error?: { message?: string };
    };
    if (rpc.error) {
      return { ok: false, error: rpc.error.message ?? 'Memory MCP RPC error' };
    }
    if (rpc.result?.isError) {
      const txt = rpc.result.content?.[0]?.text ?? 'Memory MCP tool error';
      return { ok: false, error: txt };
    }
    if (rpc.result?.structuredContent !== undefined) {
      return { ok: true, data: rpc.result.structuredContent };
    }
    return { ok: false, error: 'Empty Memory MCP response' };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Memory MCP unreachable' };
  }
}

export async function getCopilotStatus(
  env: Env,
  principal: Principal,
): Promise<CopilotStatusPayload> {
  const cfg = getLocalAiConfig(env);
  const store = createOntologyGraphStore(env);
  const schema = await store.getSchemaGraph(principal);
  const isOwner = canAuthorOntology(principal.role);

  if (!cfg.configured) {
    return {
      configured: false,
      online: false,
      url: null,
      default_model: cfg.defaultModel,
      available_models: [],
      graph_engine: schema.storage_engine,
      can_run_cypher: isOwner && schema.graph_capabilities.cypher,
      can_trigger_dream: false,
      memory_stats: null,
      error: 'Set LOCAL_AI_URL and LOCAL_AI_TOKEN to connect your local PC Ollama & Dreaming Memory.',
    };
  }

  try {
    const res = await callLocalAi(env, '/health', { method: 'GET', timeoutMs: 5_000 });
    if (!res.ok) {
      return {
        configured: true,
        online: false,
        url: cfg.baseUrl,
        default_model: cfg.defaultModel,
        available_models: [],
        graph_engine: schema.storage_engine,
        can_run_cypher: isOwner && schema.graph_capabilities.cypher,
        can_trigger_dream: isOwner,
        memory_stats: null,
        error: `Gateway returned HTTP ${res.status}`,
      };
    }
    const health = (await res.json()) as {
      memories?: { active?: number; superseded?: number; forgotten?: number };
      episodes?: { pending?: number; dreamed?: number };
      edges_total?: number;
      ollama?: {
        reachable?: boolean;
        chat_model?: string;
        installed_models?: string[];
      };
    };

    const installed = (health.ollama?.installed_models ?? []).filter(
      (m) => !m.toLowerCase().includes('embed'),
    );
    return {
      configured: true,
      online: Boolean(health.ollama?.reachable ?? true),
      url: cfg.baseUrl,
      default_model: cfg.defaultModel,
      available_models: installed.length > 0 ? installed : [cfg.defaultModel],
      graph_engine: schema.storage_engine,
      can_run_cypher: isOwner && schema.graph_capabilities.cypher,
      can_trigger_dream: isOwner,
      memory_stats: {
        active: Number(health.memories?.active ?? 0),
        superseded: Number(health.memories?.superseded ?? 0),
        forgotten: Number(health.memories?.forgotten ?? 0),
        pending_episodes: Number(health.episodes?.pending ?? 0),
        dreamed_episodes: Number(health.episodes?.dreamed ?? 0),
        edges_total: Number(health.edges_total ?? 0),
      },
    };
  } catch (err) {
    return {
      configured: true,
      online: false,
      url: cfg.baseUrl,
      default_model: cfg.defaultModel,
      available_models: [],
      graph_engine: schema.storage_engine,
      can_run_cypher: isOwner && schema.graph_capabilities.cypher,
      can_trigger_dream: isOwner,
      memory_stats: null,
      error: err instanceof Error ? err.message : 'Local AI PC is currently offline',
    };
  }
}

export async function searchCopilotMemories(
  env: Env,
  query: string,
  topK = 8,
): Promise<{ ok: true; items: RecalledMemoryItem[]; used_embeddings: boolean } | { ok: false; error: string }> {
  const res = await callMemoryMcpTool<{
    used_embeddings?: boolean;
    items?: RecalledMemoryItem[];
  }>(env, 'memory_search', { query, top_k: topK, expand_hops: 1 }, 10_000);
  if (!res.ok) return res;
  return {
    ok: true,
    items: Array.isArray(res.data.items) ? res.data.items : [],
    used_embeddings: Boolean(res.data.used_embeddings),
  };
}

export async function triggerCopilotDreamCycle(
  env: Env,
  principal: Principal,
  options: { dry_run?: boolean; limit?: number; top_k?: number } = {},
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; status: number; error: string }> {
  if (!canAuthorOntology(principal.role)) {
    return { ok: false, status: 403, error: 'Forbidden: running memory dreaming requires owner role' };
  }
  const res = await callMemoryMcpTool<Record<string, unknown>>(
    env,
    'memory_dream',
    {
      dry_run: options.dry_run === true,
      limit: options.limit ?? 20,
      top_k: options.top_k ?? 10,
    },
    90_000,
  );
  if (!res.ok) {
    return { ok: false, status: 503, error: res.error };
  }
  await writeAuditEvent(env.DB, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'copilot_dream_run',
    resourceType: 'memory_mcp',
    metadata: {
      dry_run: options.dry_run === true,
      episodes_processed: res.data.episodes_processed ?? 0,
      counts: res.data.counts ?? null,
    },
  });
  return { ok: true, data: res.data };
}

/**
 * Closed-loop Outcome Dreaming hook: logs human Inbox decisions (approve, draft edit,
 * dismiss, schedule) as RawEpisodes into LadybugDB on the local AI PC so the nightly
 * 02:30 AM dreaming cycle distills operational preferences without silent rule mutation.
 * Always non-fatal so action execution never blocks or fails if the local PC is asleep.
 */
export async function logOutcomeToDreaming(
  env: Env,
  principal: Principal,
  event: OutcomeDreamEvent,
): Promise<boolean> {
  const cfg = getLocalAiConfig(env);
  if (!cfg.configured) return false;

  const lines = [
    `Decision: ${event.decision.toUpperCase()} on playbook "${event.playbook}" for "${event.subject_name}" (£${event.impact_gbp.toFixed(2)}).`,
    `Actor role: ${principal.role}${principal.rep_code ? ` (${principal.rep_code})` : ''}.`,
    event.edited_draft ? 'Human edited the email draft before approving/scheduling.' : null,
    event.scheduled_for ? `Deferred / scheduled send for ${event.scheduled_for}.` : null,
    event.note ? `Human rationale / note: "${event.note}".` : null,
    event.delivery_mode ? `Delivery mode: ${event.delivery_mode}.` : null,
  ].filter(Boolean);

  const res = await callMemoryMcpTool(
    env,
    'memory_log',
    {
      source: 'yastr_outcome',
      title: `${event.decision}: ${event.playbook} — ${event.subject_name}`.slice(0, 140),
      content: lines.join(' '),
      metadata: {
        company_id: principal.company_id,
        action_id: event.action_id,
        playbook: event.playbook,
        decision: event.decision,
        role: principal.role,
        edited_draft: Boolean(event.edited_draft),
      },
    },
    4_000,
  );
  return res.ok;
}

export async function runGovernedCopilotChat(
  env: Env,
  principal: Principal,
  input: CopilotChatInput,
): Promise<{ ok: true; data: CopilotChatResult } | { ok: false; status: number; error: string }> {
  const cfg = getLocalAiConfig(env);
  if (!cfg.configured) {
    return {
      ok: false,
      status: 503,
      error: 'Local AI Gateway is not configured on this Worker (missing LOCAL_AI_URL / LOCAL_AI_TOKEN).',
    };
  }

  const started = Date.now();
  const model = input.model?.trim() || cfg.defaultModel;
  const store = createOntologyGraphStore(env);
  const policy = ROLE_POLICIES[principal.role];

  // 1. Gather strictly RBAC-scoped live Ontology grounding BEFORE calling the LLM.
  //    All payloads pass through `stripHiddenFields(principal.role, ...)` so hidden fields
  //    (cost, gross_margin_12m, credit_limit, other reps' customers) NEVER enter the LLM prompt.
  const [schema, custRes, actRes, prodRes, memRes] = await Promise.all([
    store.getSchemaGraph(principal),
    canReadObjectType(principal.role, 'customer')
      ? runGovernedOntologyQuery(env.DB, principal, {
          object_type: 'customer',
          filters: [],
          include_links: false,
          include_custom_properties: true,
          limit: 15,
        })
      : Promise.resolve(null),
    policy.allowedPlaybooksRead.length > 0
      ? runGovernedOntologyQuery(env.DB, principal, {
          object_type: 'action',
          filters: [],
          include_links: false,
          include_custom_properties: false,
          limit: 15,
        })
      : Promise.resolve(null),
    canReadObjectType(principal.role, 'product')
      ? runGovernedOntologyQuery(env.DB, principal, {
          object_type: 'product',
          filters: [],
          include_links: false,
          include_custom_properties: true,
          limit: 10,
        })
      : Promise.resolve(null),
    input.include_memory ? searchCopilotMemories(env, input.message, 5) : Promise.resolve(null),
  ]);

  const safeCustomers =
    custRes && custRes.ok ? (stripHiddenFields(principal.role, custRes.data.items) as unknown[]) : [];
  const safeActions =
    actRes && actRes.ok ? (stripHiddenFields(principal.role, actRes.data.items) as unknown[]) : [];
  const safeProducts =
    prodRes && prodRes.ok ? (stripHiddenFields(principal.role, prodRes.data.items) as unknown[]) : [];
  const recalledMemories: RecalledMemoryItem[] =
    memRes && memRes.ok ? memRes.items : [];

  // Optional direct `/cypher MATCH ...` shortcut for owners when LadybugDB is active
  let cypherQuery: string | undefined;
  let cypherRowsData: Record<string, unknown>[] | undefined;
  if (input.message.trim().toLowerCase().startsWith('/cypher ')) {
    if (!canAuthorOntology(principal.role)) {
      return {
        ok: false,
        status: 403,
        error: 'Forbidden: /cypher queries require owner role',
      };
    }
    cypherQuery = input.message.trim().slice('/cypher '.length).trim();
    try {
      const cRes = await store.runCypherQuery(principal, cypherQuery, 25);
      cypherRowsData = cRes.rows;
    } catch (err) {
      if (err instanceof GraphStoreError) {
        return { ok: false, status: err.status, error: err.message };
      }
      throw err;
    }
  }

  const groundingContext = {
    caller: {
      role: principal.role,
      rep_code: principal.rep_code ?? null,
      row_scoped_to_rep: schema.row_scoped_to_rep,
      graph_engine: schema.storage_engine,
    },
    ontology_counts: schema.nodes.map((n) => ({
      type: n.type,
      count: n.count,
      visible_fields: n.visible_fields,
    })),
    live_customers_sample: safeCustomers,
    live_actions_sample: safeActions,
    ...(safeProducts.length > 0 ? { live_products_sample: safeProducts } : {}),
    ...(recalledMemories.length > 0
      ? {
          dreamed_memories: recalledMemories.map((m) => ({
            id: m.id,
            kind: m.kind,
            content: m.content,
            tags: m.tags,
            score: m.score,
          })),
        }
      : {}),
    ...(cypherRowsData ? { cypher_query: cypherQuery, cypher_rows: cypherRowsData } : {}),
  };

  const systemPrompt = [
    'You are the yastr Company Brain Copilot — an operational analyst and advisor grounded strictly in the company ontology data and dreamed memories below.',
    'RULES:',
    '1. Answer concisely and accurately using ONLY the live ontology records and dreamed memories provided. Cite exact account names, IDs, and £ figures when relevant.',
    '2. Never invent numbers, accounts, or fields that are not present in the context. If a field is hidden for the caller role (e.g., cost, margin, credit_limit), state plainly that it is not visible for their role.',
    '3. You are strictly READ-ONLY and advisory: you can suggest email drafts, triage priorities, or next steps, but never claim you sent an email or modified a record directly. Direct the user to approve actions in the Inbox or Rules & Code.',
    '',
    '=== LIVE RBAC-SCOPED ONTOLOGY & MEMORY CONTEXT ===',
    JSON.stringify(groundingContext),
  ].join('\n');

  const messages = [
    { role: 'system' as const, content: systemPrompt },
    ...input.history.slice(-10).map((m) => ({ role: m.role, content: m.content })),
    {
      role: 'user' as const,
      content: cypherQuery
        ? `Summarize and explain the LadybugDB Cypher query result for: ${cypherQuery}`
        : input.message,
    },
  ];

  let llmRes: Response;
  try {
    llmRes = await callLocalAi(env, '/v1/chat/completions', {
      method: 'POST',
      timeoutMs: 90_000,
      body: {
        model,
        temperature: 0.2,
        stream: false,
        messages,
      },
    });
  } catch (err) {
    return {
      ok: false,
      status: 503,
      error: `Local AI PC is unreachable (${err instanceof Error ? err.message : 'connection failed'}). Make sure your PC & Cloudflare Tunnel are online.`,
    };
  }

  if (!llmRes.ok) {
    const errText = await llmRes.text().catch(() => '');
    return {
      ok: false,
      status: llmRes.status === 401 ? 502 : 503,
      error: `Local AI inference failed (${llmRes.status}): ${errText.slice(0, 240)}`,
    };
  }

  const completion = (await llmRes.json()) as {
    model?: string;
    choices?: Array<{ message?: { content?: string } }>;
  };
  const reply = completion.choices?.[0]?.message?.content?.trim() ?? '';
  if (!reply) {
    return { ok: false, status: 502, error: 'Local AI returned an empty response' };
  }

  let loggedForDreaming = false;
  if (input.log_conversation) {
    const logRes = await callMemoryMcpTool(
      env,
      'memory_log',
      {
        source: 'yastr_copilot',
        title: input.message.slice(0, 120),
        content: `User (${principal.role}): ${input.message}\nCopilot: ${reply}`,
        metadata: { company_id: principal.company_id, role: principal.role, model },
      },
      4_000,
    );
    loggedForDreaming = logRes.ok;
  }

  const latencyMs = Date.now() - started;

  await writeAuditEvent(env.DB, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'copilot_chat',
    resourceType: 'local_ai',
    metadata: {
      model: completion.model ?? model,
      latency_ms: latencyMs,
      memories_recalled: recalledMemories.length,
      cypher_used: Boolean(cypherQuery),
      logged_for_dreaming: loggedForDreaming,
    },
  });

  return {
    ok: true,
    data: {
      reply,
      model: completion.model ?? model,
      latency_ms: latencyMs,
      storage_engine: schema.storage_engine,
      logged_for_dreaming: loggedForDreaming,
      grounding: {
        role: principal.role,
        row_scoped_to_rep: schema.row_scoped_to_rep,
        customers_loaded: safeCustomers.length,
        actions_loaded: safeActions.length,
        memories_recalled: recalledMemories.length,
        recalled_memories: recalledMemories,
        ...(cypherQuery ? { cypher_query: cypherQuery, cypher_rows: cypherRowsData?.length ?? 0 } : {}),
      },
    },
  };
}
