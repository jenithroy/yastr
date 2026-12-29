import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, describe, expect, it } from 'vitest';
import { chunkText, runDreamCycle } from '../src/dreamer.js';
import { createMemoryHttpServer } from '../src/http.js';
import { createMemoryMcpHandler } from '../src/mcp.js';
import type { MemoryLlmClient, OllamaHealth } from '../src/ollama.js';
import { LadybugMemoryStore } from '../src/store.js';

/**
 * Deterministic bag-of-trigrams embedding for zero-network unit tests so semantic cosine
 * similarity behaves realistically without hitting Ollama during CI.
 */
function deterministicEmbed(text: string): number[] {
  const dim = 32;
  const vec = new Array<number>(dim).fill(0);
  const norm = text.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ');
  for (let i = 0; i < norm.length - 2; i++) {
    const tri = norm.slice(i, i + 3);
    let h = 2166136261;
    for (let j = 0; j < tri.length; j++) {
      h ^= tri.charCodeAt(j);
      h = Math.imul(h, 16777619);
    }
    vec[Math.abs(h) % dim] = (vec[Math.abs(h) % dim] ?? 0) + 1;
  }
  const mag = Math.sqrt(vec.reduce((s, v) => s + v * v, 0)) || 1;
  return vec.map((v) => v / mag);
}

function createScriptedLlm(
  responder: (userPrompt: string, systemPrompt: string) => unknown,
): MemoryLlmClient {
  return {
    chatModel: 'mock-local-llm',
    embedModel: 'mock-nomic-embed',
    async embed(text: string) {
      return deterministicEmbed(text);
    },
    async generateStructuredJson(systemPrompt: string, userPrompt: string) {
      return responder(userPrompt, systemPrompt);
    },
    async health(): Promise<OllamaHealth> {
      return {
        reachable: true,
        url: 'http://127.0.0.1:11434',
        chat_model: 'mock-local-llm',
        embed_model: 'mock-nomic-embed',
        chat_model_installed: true,
        embed_model_installed: true,
        installed_models: ['mock-local-llm', 'mock-nomic-embed'],
      };
    },
  };
}

function extractCandidateIds(prompt: string): string[] {
  const matches = prompt.matchAll(/\[(mem_[a-f0-9]+)\]/g);
  return Array.from(matches, (m) => m[1]!);
}

describe('LadybugDB + Ollama Two-Step Dreaming & Local Memory MCP', () => {
  const tempDirs: string[] = [];

  function makeTempDbPath(name: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `yastr-mem-${name}-`));
    tempDirs.push(dir);
    return path.join(dir, 'memory.lbug');
  }

  afterAll(() => {
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('chunks long documents cleanly and persists memories on disk across LadybugDB restarts', async () => {
    const longDoc = Array.from({ length: 12 }, (_, i) => `Paragraph ${i + 1}: ${'alpha beta '.repeat(30)}`).join('\n\n');
    const chunks = chunkText(longDoc, 800, 100);
    expect(chunks.length).toBeGreaterThan(2);
    for (const c of chunks) {
      expect(c.length).toBeLessThanOrEqual(800);
    }

    const dbPath = makeTempDbPath('persist');
    const store1 = new LadybugMemoryStore(dbPath);
    const ep = await store1.logRawEpisode({
      source: 'doc',
      title: 'Architecture Notes',
      content: 'yastr uses LadybugDB for embedded graph storage.',
    });
    const mem = await store1.createMemory({
      content: 'yastr uses LadybugDB as its embedded graph database.',
      kind: 'decision',
      tags: ['yastr', 'ladybugdb'],
      embedding: deterministicEmbed('yastr uses LadybugDB as its embedded graph database.'),
      source_episode_id: ep.id,
    });
    await store1.close();

    // Reopen from disk and verify full persistence + provenance
    const store2 = new LadybugMemoryStore(dbPath);
    const stats = await store2.getStats();
    expect(stats.engine).toBe('ladybugdb');
    expect(stats.memories.active).toBe(1);
    expect(stats.episodes.pending).toBe(1);

    const neighborhood = await store2.getMemoryNeighborhood(mem.id);
    expect(neighborhood).not.toBeNull();
    expect(neighborhood!.memory.content).toContain('LadybugDB');
    expect(neighborhood!.source_episodes[0]?.id).toBe(ep.id);
    await store2.close();
  });

  it('executes two-step dreaming across all 5 ops (new, update, extend, derive, forget), no-op [], dry_run, and hallucinated-ID guard', async () => {
    const store = new LadybugMemoryStore(':memory:');
    const seenPrompts: string[] = [];

    // Daytime Step 1: log raw episodes without invoking any LLM
    await store.logRawEpisode({
      source: 'chat',
      title: 'Initial graph choice',
      content: 'We decided to prototype our graph database with Neo4j Aura.',
    });
    await store.logRawEpisode({
      source: 'chat',
      title: 'Local LLM stack',
      content: 'We run Ollama locally with nomic-embed-text and llama3.1:8b for zero-cost inference.',
    });
    await store.logRawEpisode({
      source: 'chat',
      title: 'Small talk',
      content: 'Hey, thanks! Sounds good, talk tomorrow.',
    });

    const llm = createScriptedLlm((userPrompt, systemPrompt) => {
      expect(systemPrompt).toContain('RETURNING { "operations": [] } (NO-OP) IS GOOD');
      seenPrompts.push(userPrompt);
      const ids = extractCandidateIds(userPrompt);

      const chunkSection = userPrompt.split('=== TOP-10 MOST SIMILAR ACTIVE MEMORIES ===')[0] ?? userPrompt;
      const candidatesSection = userPrompt.split('=== TOP-10 MOST SIMILAR ACTIVE MEMORIES ===')[1] ?? '';

      if (chunkSection.includes('Neo4j Aura')) {
        return {
          operations: [
            {
              op: 'new',
              content: 'Prototype graph database is Neo4j Aura.',
              kind: 'decision',
              tags: ['graph', 'db'],
              confidence: 0.85,
            },
            {
              op: 'new',
              content: 'Temporary staging token expires next Friday.',
              kind: 'fact',
              tags: ['temp'],
              confidence: 0.7,
            },
          ],
        };
      }
      if (chunkSection.includes('nomic-embed-text')) {
        return {
          operations: [
            {
              op: 'new',
              content: 'Local LLM stack runs on Ollama with nomic-embed-text and llama3.1:8b.',
              kind: 'decision',
              tags: ['ollama', 'local-ai'],
              confidence: 0.9,
            },
          ],
        };
      }
      if (chunkSection.includes('talk tomorrow')) {
        return { operations: [] };
      }
      if (chunkSection.includes('switched from Neo4j to LadybugDB')) {
        const neoMatch = candidatesSection.match(/\[(mem_[a-f0-9]+)\][^\n]*\n\s*[^\n]*Neo4j/);
        const ollamaMatch = candidatesSection.match(/\[(mem_[a-f0-9]+)\][^\n]*\n\s*[^\n]*Ollama/);
        const neoId = neoMatch?.[1] ?? ids[0]!;
        const ollamaId = ollamaMatch?.[1] ?? ids.find((id) => id !== neoId) ?? ids[0]!;
        return {
          operations: [
            {
              op: 'update',
              target_id: neoId,
              content: 'Production embedded graph database is LadybugDB (@ladybugdb/core) instead of Neo4j Aura.',
              kind: 'decision',
              tags: ['graph', 'ladybugdb'],
              rationale: 'User migrated from Neo4j Aura to embedded LadybugDB',
            },
            {
              op: 'extend',
              target_id: ollamaId,
              content:
                'Local LLM stack runs on Ollama with nomic-embed-text (embeddings) and llama3.1:8b (structured JSON dreaming).',
              tags: ['dreaming'],
            },
            {
              op: 'derive',
              source_ids: [ollamaId],
              content: 'The entire memory & graph stack runs 100% locally with zero external API keys.',
              kind: 'insight',
              tags: ['local-first', 'architecture'],
              rationale: 'Combines embedded LadybugDB and local Ollama',
            },
            // Intentionally hallucinated ID to verify safety guard
            {
              op: 'update',
              target_id: 'mem_hallucinated_9999',
              content: 'Should never be applied',
            },
          ],
        };
      }
      if (chunkSection.includes('staging token is obsolete')) {
        const tempMatch = candidatesSection.match(/\[(mem_[a-f0-9]+)\][^\n]*\n\s*[^\n]*staging token/);
        const tempId = tempMatch?.[1] ?? ids[0]!;
        return {
          operations: [
            {
              op: 'forget',
              target_id: tempId,
              reason: 'Temporary staging token expired and is no longer relevant',
            },
          ],
        };
      }
      return { operations: [] };
    });

    // Dry-run first: must preview without mutating LadybugDB
    const dryReport = await runDreamCycle(store, llm, { dry_run: true });
    expect(dryReport.dry_run).toBe(true);
    expect(dryReport.episodes_processed).toBe(3);
    expect(dryReport.counts.new).toBe(3);
    expect(dryReport.noop_chunks).toBe(1);
    expect((await store.getStats()).memories.active).toBe(0);
    expect((await store.getStats()).episodes.pending).toBe(3);

    // Night 1 real dream cycle
    const night1 = await runDreamCycle(store, llm, { top_k: 10 });
    expect(night1.dry_run).toBe(false);
    expect(night1.episodes_processed).toBe(3);
    expect(night1.counts.new).toBe(3);
    expect(night1.noop_chunks).toBe(1);
    expect((await store.getStats()).memories.active).toBe(3);
    expect((await store.getStats()).episodes.pending).toBe(0);
    expect((await store.getStats()).episodes.dreamed).toBe(3);

    // Day 2: log contradicting decision + obsolete token notice
    await store.logRawEpisode({
      source: 'chat',
      title: 'Migration to LadybugDB',
      content:
        'We switched from Neo4j to LadybugDB (@ladybugdb/core) and added structured JSON dreaming on Ollama.',
    });
    await store.logRawEpisode({
      source: 'chat',
      title: 'Cleanup',
      content: 'The temporary staging token is obsolete and can be forgotten.',
    });

    // Night 2 real dream cycle exercises update, extend, derive, forget + hallucinated ID skip
    const night2 = await runDreamCycle(store, llm, { top_k: 10 });
    expect(night2.counts.update).toBe(1);
    expect(night2.counts.extend).toBe(1);
    expect(night2.counts.derive).toBe(1);
    expect(night2.counts.forget).toBe(1);
    expect(night2.counts.skipped_invalid).toBe(1);

    const stats = await store.getStats();
    // 3 initial - 1 superseded - 1 forgotten + 1 updated + 1 derived = 3 active, 1 superseded, 1 forgotten
    expect(stats.memories.active).toBe(3);
    expect(stats.memories.superseded).toBe(1);
    expect(stats.memories.forgotten).toBe(1);
    // 1 SUPERSEDES edge + 1 DERIVED_FROM edge = 2 edges
    expect(stats.edges_total).toBe(2);

    // Search returns updated LadybugDB memory with its SUPERSEDES neighbor when expand_hops=1
    const recall = await store.searchActiveMemories({
      query: 'LadybugDB graph database',
      query_embedding: deterministicEmbed('LadybugDB graph database'),
      top_k: 5,
      expand_hops: 1,
    });
    const lbugHit = recall.find((m) => m.content.includes('LadybugDB'));
    expect(lbugHit).toBeDefined();
    expect(lbugHit!.related?.some((r) => r.relation === 'SUPERSEDES')).toBe(true);

    // Forgotten memory is excluded from active recall
    expect(recall.some((m) => m.content.includes('staging token'))).toBe(false);

    await store.close();
  });

  it('serves all 7 MCP tools and 2 resources over JSON-RPC 2.0 and blocks write Cypher', async () => {
    const store = new LadybugMemoryStore(':memory:');
    const llm = createScriptedLlm(() => ({
      operations: [
        {
          op: 'new',
          content: 'User prefers concise TypeScript answers and Tailwind dark glass UI.',
          kind: 'preference',
          tags: ['style', 'typescript'],
          confidence: 0.95,
        },
      ],
    }));
    const handle = createMemoryMcpHandler(store, llm);

    const init = await handle({ jsonrpc: '2.0', id: 1, method: 'initialize' });
    expect((init?.result as { serverInfo: { name: string } }).serverInfo.name).toBe(
      'yastr-local-memory-mcp',
    );

    // Notification returns null
    const notif = await handle({ jsonrpc: '2.0', method: 'notifications/initialized' });
    expect(notif).toBeNull();

    // tools/list returns all 7 tools
    const toolsResp = await handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const toolNames = ((toolsResp?.result as { tools: Array<{ name: string }> }).tools).map(
      (t) => t.name,
    );
    expect(toolNames).toEqual([
      'memory_log',
      'memory_search',
      'memory_dream',
      'memory_get',
      'memory_forget',
      'memory_cypher',
      'memory_stats',
    ]);

    // Log -> Dream -> Search -> Get -> Cypher -> Forget via MCP
    const logRes = await handle({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'memory_log',
        arguments: {
          source: 'cursor',
          title: 'Style preference',
          content: 'I prefer concise TypeScript answers and dark glass Tailwind UI.',
        },
      },
    });
    expect((logRes?.result as { isError: boolean }).isError).toBe(false);

    const dreamRes = await handle({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'memory_dream', arguments: { top_k: 10 } },
    });
    const dreamData = (dreamRes?.result as { structuredContent: { counts: { new: number }; applied_operations: Array<{ memory_id: string }> } }).structuredContent;
    expect(dreamData.counts.new).toBe(1);
    const createdMemId = dreamData.applied_operations[0]!.memory_id;

    const searchRes = await handle({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'memory_search', arguments: { query: 'TypeScript UI preference', top_k: 5 } },
    });
    const searchData = (searchRes?.result as { structuredContent: { items: Array<{ id: string }> } }).structuredContent;
    expect(searchData.items[0]?.id).toBe(createdMemId);

    const getRes = await handle({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'memory_get', arguments: { memory_id: createdMemId } },
    });
    expect((getRes?.result as { isError: boolean }).isError).toBe(false);

    // Read-only Cypher works
    const cypherOk = await handle({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: {
        name: 'memory_cypher',
        arguments: { cypher: `MATCH (m:Memory {status: 'active'}) RETURN m.id AS id, m.kind AS kind` },
      },
    });
    expect((cypherOk?.result as { isError: boolean }).isError).toBe(false);
    expect(
      (cypherOk?.result as { structuredContent: { rows: Array<{ id: string }> } }).structuredContent
        .rows[0]?.id,
    ).toBe(createdMemId);

    // Write Cypher is rejected
    const cypherBad = await handle({
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: {
        name: 'memory_cypher',
        arguments: { cypher: 'MATCH (m:Memory) DELETE m' },
      },
    });
    expect((cypherBad?.result as { isError: boolean }).isError).toBe(true);

    // Resources read
    const recentRes = await handle({
      jsonrpc: '2.0',
      id: 9,
      method: 'resources/read',
      params: { uri: 'memory://recent' },
    });
    const recentText = (recentRes?.result as { contents: Array<{ text: string }> }).contents[0]!.text;
    expect(recentText).toContain(createdMemId);

    // Forget via MCP
    const forgetRes = await handle({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: {
        name: 'memory_forget',
        arguments: { memory_id: createdMemId, reason: 'Testing forget tool' },
      },
    });
    expect((forgetRes?.result as { isError: boolean }).isError).toBe(false);

    const statsRes = await handle({
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: { name: 'memory_stats', arguments: {} },
    });
    const statsData = (statsRes?.result as { structuredContent: { memories: { active: number; forgotten: number } } }).structuredContent;
    expect(statsData.memories.active).toBe(0);
    expect(statsData.memories.forgotten).toBe(1);

    await store.close();
  });

  it('enforces fail-closed non-loopback auth, timing-safe Bearer auth, CORS, and OpenAI/Ollama reverse proxy', async () => {
    const store = new LadybugMemoryStore(':memory:');
    const llm = createScriptedLlm(() => ({ operations: [] }));

    // 1. Fail-closed guard: non-loopback bind without >=24-char token MUST throw
    expect(() => createMemoryHttpServer({ store, llm, host: '0.0.0.0', authToken: '' })).toThrow(
      /Refusing to bind/,
    );
    expect(() =>
      createMemoryHttpServer({ store, llm, host: '0.0.0.0', authToken: 'short_token' }),
    ).toThrow(/Refusing to bind/);

    const token = 'ymcp_test_remote_token_0123456789abcdef';
    const proxiedUrls: string[] = [];
    const server = createMemoryHttpServer({
      store,
      llm,
      host: '127.0.0.1',
      authToken: token,
      ollamaUrl: 'http://127.0.0.1:11434',
      proxyFetch: (async (input) => {
        const urlStr = typeof input === 'string' ? input : input.toString();
        proxiedUrls.push(urlStr);
        if (urlStr.endsWith('/v1/models')) {
          return Response.json({ object: 'list', data: [{ id: 'llama3.1:8b' }] });
        }
        return Response.json({ models: [{ name: 'llama3.1:8b' }] });
      }) as typeof fetch,
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    try {
      // Public /health returns minimal status only (no DB stats or model list)
      const pubHealth = await fetch(`${base}/health`);
      expect(pubHealth.status).toBe(200);
      const pubBody = (await pubHealth.json()) as Record<string, unknown>;
      expect(pubBody.status).toBe('ok');
      expect(pubBody.auth_required).toBe(true);
      expect(pubBody.memories).toBeUndefined();

      // Unauthenticated requests to /mcp, /v1/models, /ollama/api/tags are rejected with 401
      expect((await fetch(`${base}/mcp`)).status).toBe(401);
      expect((await fetch(`${base}/v1/models`)).status).toBe(401);
      expect((await fetch(`${base}/ollama/api/tags`)).status).toBe(401);
      expect(
        (await fetch(`${base}/v1/models`, { headers: { authorization: 'Bearer wrong_token' } }))
          .status,
      ).toBe(401);

      // CORS preflight succeeds with 204
      const preflight = await fetch(`${base}/mcp`, {
        method: 'OPTIONS',
        headers: { origin: 'https://yastr.cloud' },
      });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get('access-control-allow-origin')).toBe('https://yastr.cloud');

      // Authenticated /health returns full LadybugDB + Ollama diagnostics
      const authHealth = await fetch(`${base}/health`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(authHealth.status).toBe(200);
      const authHealthBody = (await authHealth.json()) as { engine: string; ollama: { reachable: boolean } };
      expect(authHealthBody.engine).toBe('ladybugdb');
      expect(authHealthBody.ollama.reachable).toBe(true);

      // Authenticated MCP JSON-RPC call succeeds
      const mcpRes = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      });
      expect(mcpRes.status).toBe(200);
      expect(((await mcpRes.json()) as { result: unknown }).result).toEqual({});

      // Authenticated OpenAI-compatible /v1/models and native /ollama/api/tags proxy cleanly
      const modelsRes = await fetch(`${base}/v1/models`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(modelsRes.status).toBe(200);
      expect(((await modelsRes.json()) as { data: Array<{ id: string }> }).data[0]?.id).toBe(
        'llama3.1:8b',
      );

      const tagsRes = await fetch(`${base}/ollama/api/tags`, {
        headers: { 'x-api-key': token },
      });
      expect(tagsRes.status).toBe(200);
      expect(proxiedUrls).toEqual([
        'http://127.0.0.1:11434/v1/models',
        'http://127.0.0.1:11434/api/tags',
      ]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await store.close();
    }
  });
});
