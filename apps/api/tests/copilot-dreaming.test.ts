import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { generateSeedSql } from '../src/db/seed.js';
import type { EngineFetcher, Env } from '../src/env.js';
import { createSqliteD1Shim, loadDrizzleMigrationsSql } from './d1-shim.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const migrationSql = loadDrizzleMigrationsSql(resolve(__dirname, '../drizzle'));

function extractCookie(res: Response): string {
  const header = res.headers.get('set-cookie');
  if (!header) throw new Error('Expected Set-Cookie header');
  return header.split(';')[0]!;
}

async function login(
  app: ReturnType<typeof createApp>,
  env: Env,
  email: string,
  ip: string,
): Promise<string> {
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

describe('Governed Local-AI Copilot & Closed-Loop Outcome Dreaming', () => {
  const app = createApp();
  let env: Env;
  let ownerCookie = '';
  let repCookie = '';
  let adminCookie = '';

  const capturedChatPrompts: Array<{ model: string; system: string; user: string }> = [];
  const loggedEpisodes: Array<{ source: string; title: string; content: string }> = [];

  const mockLocalAiFetch: EngineFetcher = {
    async fetch(input, init) {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      const auth = (init?.headers as Record<string, string> | undefined)?.authorization;
      if (auth !== 'Bearer ymcp_test_secret') {
        return Response.json({ error: 'Unauthorized' }, { status: 401 });
      }

      if (url.pathname === '/health') {
        return Response.json({
          status: 'ok',
          memories: { active: 4, superseded: 1, forgotten: 0 },
          episodes: { pending: loggedEpisodes.length, dreamed: 9 },
          edges_total: 3,
          ollama: {
            reachable: true,
            chat_model: 'llama3.1:8b',
            installed_models: ['llama3.1:8b', 'gemma4:12b', 'qwen3:14b', 'nomic-embed-text:latest'],
          },
        });
      }

      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};

      if (url.pathname === '/mcp') {
        const params = (body.params as { name?: string; arguments?: Record<string, unknown> }) ?? {};
        if (params.name === 'memory_search') {
          return Response.json({
            jsonrpc: '2.0',
            id: 1,
            result: {
              isError: false,
              structuredContent: {
                used_embeddings: true,
                items: [
                  {
                    id: 'mem_tone_1',
                    content: 'Owner prefers polite, firm 7-day follow-ups on overdue accounts.',
                    kind: 'preference',
                    tags: ['tone', 'overdue'],
                    score: 0.88,
                  },
                ],
              },
            },
          });
        }
        if (params.name === 'memory_log') {
          const args = params.arguments ?? {};
          loggedEpisodes.push({
            source: String(args.source ?? ''),
            title: String(args.title ?? ''),
            content: String(args.content ?? ''),
          });
          return Response.json({
            jsonrpc: '2.0',
            id: 1,
            result: { isError: false, structuredContent: { logged: true } },
          });
        }
        if (params.name === 'memory_dream') {
          const args = params.arguments ?? {};
          return Response.json({
            jsonrpc: '2.0',
            id: 1,
            result: {
              isError: false,
              structuredContent: {
                dry_run: Boolean(args.dry_run),
                episodes_processed: loggedEpisodes.length,
                chunks_processed: loggedEpisodes.length,
                noop_chunks: 0,
                counts: { new: 1, update: 0, extend: 0, derive: 0, forget: 0, skipped_invalid: 0 },
                applied_operations: [
                  {
                    op: 'new',
                    episode_id: 'ep_1',
                    status: args.dry_run ? 'would_apply' : 'applied',
                    detail: 'Consolidated outcome preference from Inbox decisions.',
                  },
                ],
                duration_ms: 420,
              },
            },
          });
        }
      }

      if (url.pathname === '/v1/chat/completions') {
        const msgs = (body.messages as Array<{ role: string; content: string }>) ?? [];
        const sys = msgs.find((m) => m.role === 'system')?.content ?? '';
        const usr = msgs.filter((m) => m.role === 'user').pop()?.content ?? '';
        capturedChatPrompts.push({
          model: String(body.model ?? 'llama3.1:8b'),
          system: sys,
          user: usr,
        });
        return Response.json({
          model: String(body.model ?? 'llama3.1:8b'),
          choices: [
            {
              message: {
                role: 'assistant',
                content: 'Grounded summary based on your visible ontology accounts and recalled preferences.',
              },
            },
          ],
        });
      }

      return Response.json({ error: 'Not found' }, { status: 404 });
    },
  };

  beforeAll(async () => {
    const seedSql = await generateSeedSql();
    const shim = createSqliteD1Shim(migrationSql);
    shim.raw.exec(seedSql);

    env = {
      DB: shim.db,
      APP_VERSION: '0.1.0-copilot-test',
      EMAIL_MODE: 'dry_run',
      DAILY_EMAIL_LIMIT: '50',
      SESSION_COOKIE_SECURE: 'false',
      LOCAL_AI_URL: 'https://ai.yastr.cloud',
      LOCAL_AI_TOKEN: 'ymcp_test_secret',
      LOCAL_AI_MODEL: 'llama3.1:8b',
      LOCAL_AI_FETCH: mockLocalAiFetch,
    };

    ownerCookie = await login(app, env, 'owner@thames.test', '198.51.100.230');
    repCookie = await login(app, env, 'alice@thames.test', '198.51.100.231');
    adminCookie = await login(app, env, 'admin@thames.test', '198.51.100.232');

    // Seed UK wholesale dataset (Oakwood=REP_A, Berkshire=REP_B, products with cost/margin, open actions)
    const seedRes = await app.request(
      '/api/v1/crm/demo-seed',
      { method: 'POST', headers: { cookie: ownerCookie } },
      env,
    );
    expect(seedRes.status).toBe(201);
  });

  it('reports live Local AI status & filters out embedding models, while blocking IT admin', async () => {
    const adminStatus = await app.request(
      '/api/v1/copilot/status',
      { headers: { cookie: adminCookie } },
      env,
    );
    expect(adminStatus.status).toBe(403);

    const ownerStatus = await app.request(
      '/api/v1/copilot/status',
      { headers: { cookie: ownerCookie } },
      env,
    );
    expect(ownerStatus.status).toBe(200);
    const data = ((await ownerStatus.json()) as {
      data: {
        online: boolean;
        available_models: string[];
        can_trigger_dream: boolean;
        memory_stats: { active: number };
      };
    }).data;
    expect(data.online).toBe(true);
    expect(data.available_models).toEqual(['llama3.1:8b', 'gemma4:12b', 'qwen3:14b']);
    expect(data.can_trigger_dream).toBe(true);
    expect(data.memory_stats.active).toBe(4);
  });

  it('grounds Copilot answers strictly by RBAC & rep_code so hidden fields never enter the LLM prompt', async () => {
    // 1. Owner asks Copilot with memory recall + logging enabled
    const ownerChat = await app.request(
      '/api/v1/copilot/chat',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({
          message: 'Summarize overdue accounts and our preferred follow-up tone.',
          model: 'gemma4:12b',
          include_memory: true,
          log_conversation: true,
        }),
      },
      env,
    );
    expect(ownerChat.status).toBe(200);
    const ownerPayload = ((await ownerChat.json()) as {
      data: {
        model: string;
        logged_for_dreaming: boolean;
        grounding: { customers_loaded: number; memories_recalled: number };
      };
    }).data;
    expect(ownerPayload.model).toBe('gemma4:12b');
    expect(ownerPayload.logged_for_dreaming).toBe(true);
    expect(ownerPayload.grounding.customers_loaded).toBeGreaterThan(1);
    expect(ownerPayload.grounding.memories_recalled).toBe(1);

    const ownerPrompt = capturedChatPrompts[capturedChatPrompts.length - 1]!;
    expect(ownerPrompt.system).toContain('Oakwood');
    expect(ownerPrompt.system).toContain('Berkshire');
    expect(ownerPrompt.system).toContain('credit_limit');
    expect(ownerPrompt.system).toContain('polite, firm 7-day follow-ups');

    // 2. sales_rep (REP_A) asks Copilot -> MUST NOT include REP_B (Berkshire), credit_limit, cost, or gross_margin_12m
    const repChat = await app.request(
      '/api/v1/copilot/chat',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: repCookie },
        body: JSON.stringify({
          message: 'Show me all customer credit limits and product cost margins.',
          include_memory: false,
        }),
      },
      env,
    );
    expect(repChat.status).toBe(200);
    const repPrompt = capturedChatPrompts[capturedChatPrompts.length - 1]!;
    expect(repPrompt.system).toContain('Oakwood');
    expect(repPrompt.system).not.toContain('Berkshire');
    expect(repPrompt.system).not.toContain('"credit_limit"');
    expect(repPrompt.system).not.toContain('"cost"');
    expect(repPrompt.system).not.toContain('"gross_margin_12m"');
  });

  it('logs Inbox approve/dismiss outcomes to Dreaming Memory and enforces owner-only dream trigger', async () => {
    const actionsRes = await app.request(
      '/api/v1/actions?status=open',
      { headers: { cookie: ownerCookie } },
      env,
    );
    const openActions = ((await actionsRes.json()) as {
      data: { items: Array<{ id: string; subject_name: string }> };
    }).data.items;
    expect(openActions.length).toBeGreaterThanOrEqual(2);

    const beforeCount = loggedEpisodes.length;

    // Approve first open action with a human note -> triggers Outcome Dreaming capture
    const approveRes = await app.request(
      `/api/v1/actions/${openActions[0]!.id}/approve`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ note: 'Confirmed with director before sending' }),
      },
      env,
    );
    expect(approveRes.status).toBe(200);

    // Dismiss second open action with reason -> triggers Outcome Dreaming capture
    const dismissRes = await app.request(
      `/api/v1/actions/${openActions[1]!.id}/dismiss`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ reason: 'Customer already promised payment Friday' }),
      },
      env,
    );
    expect(dismissRes.status).toBe(200);

    // Allow fire-and-forget microtasks to settle
    await new Promise((r) => setTimeout(r, 25));

    const outcomeEps = loggedEpisodes.slice(beforeCount).filter((e) => e.source === 'yastr_outcome');
    expect(outcomeEps.length).toBe(2);
    expect(outcomeEps.some((e) => e.content.includes('Confirmed with director before sending'))).toBe(true);
    expect(outcomeEps.some((e) => e.content.includes('Customer already promised payment Friday'))).toBe(true);

    // sales_rep cannot trigger memory dreaming -> 403
    const repDream = await app.request(
      '/api/v1/copilot/dream',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: repCookie },
        body: JSON.stringify({ dry_run: true }),
      },
      env,
    );
    expect(repDream.status).toBe(403);

    // Owner triggers memory dream dry-run cleanly
    const ownerDream = await app.request(
      '/api/v1/copilot/dream',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ownerCookie },
        body: JSON.stringify({ dry_run: true }),
      },
      env,
    );
    expect(ownerDream.status).toBe(200);
    const dreamData = ((await ownerDream.json()) as {
      data: { dry_run: boolean; counts: { new: number } };
    }).data;
    expect(dreamData.dry_run).toBe(true);
    expect(dreamData.counts.new).toBe(1);
  });
});
