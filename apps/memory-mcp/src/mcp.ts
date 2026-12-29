import { z } from 'zod';
import { runDreamCycle } from './dreamer.js';
import type { MemoryLlmClient } from './ollama.js';
import { LadybugMemoryStore, MemoryStoreError, toPublicMemory } from './store.js';
import { MemoryKindSchema } from './types.js';

export const MCP_PROTOCOL_VERSION = '2025-03-26';

export const JsonRpcRequestSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.number(), z.null()]).optional(),
  method: z.string().min(1),
  params: z.record(z.unknown()).optional(),
});

const LogArgsSchema = z.object({
  content: z.string().trim().min(1).max(60000),
  source: z.string().trim().min(1).max(48).optional().default('chat'),
  title: z.string().trim().max(160).optional(),
  metadata: z.record(z.unknown()).optional(),
});

const SearchArgsSchema = z.object({
  query: z.string().trim().min(1).max(2000),
  top_k: z.number().int().min(1).max(50).optional().default(10),
  kind: MemoryKindSchema.optional(),
  tag: z.string().trim().max(40).optional(),
  expand_hops: z.number().int().min(0).max(2).optional().default(1),
});

const DreamArgsSchema = z.object({
  limit: z.number().int().min(1).max(200).optional().default(25),
  top_k: z.number().int().min(1).max(25).optional().default(10),
  dry_run: z.boolean().optional().default(false),
});

const GetArgsSchema = z.object({
  memory_id: z.string().trim().min(1).max(80),
  max_hops: z.number().int().min(1).max(3).optional().default(2),
});

const ForgetArgsSchema = z.object({
  memory_id: z.string().trim().min(1).max(80),
  reason: z.string().trim().min(3).max(400),
});

const CypherArgsSchema = z.object({
  cypher: z.string().trim().min(1).max(4000),
  limit: z.number().int().min(1).max(200).optional().default(50),
});

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

function rpcOk(id: string | number | null | undefined, result: unknown): JsonRpcResponse {
  return { jsonrpc: '2.0', id: id ?? null, result };
}

function rpcErr(
  id: string | number | null | undefined,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcResponse {
  return {
    jsonrpc: '2.0',
    id: id ?? null,
    error: { code, message, ...(data !== undefined ? { data } : {}) },
  };
}

function toolOk(data: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
    structuredContent: data,
    isError: false,
  };
}

function toolError(message: string, status?: number) {
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify({ error: message, ...(status ? { status } : {}) }),
      },
    ],
    isError: true,
  };
}

const MCP_TOOLS = [
  {
    name: 'memory_log',
    description:
      'Daytime capture: log a raw chat exchange, note, or document into LadybugDB as an undreamed RawEpisode for nightly consolidation. Zero LLM wait time.',
    inputSchema: {
      type: 'object',
      required: ['content'],
      properties: {
        content: { type: 'string', description: 'Raw chat text, note, or document content' },
        source: {
          type: 'string',
          description: 'Origin label such as chat, doc, cursor, claude, meeting, git',
          default: 'chat',
        },
        title: { type: 'string', description: 'Optional short title for the episode' },
        metadata: { type: 'object', description: 'Optional key-value metadata' },
      },
    },
  },
  {
    name: 'memory_search',
    description:
      'Semantic (Ollama embeddings) + lexical recall over active memories in LadybugDB, optionally expanding linked memories (SUPERSEDES, EXTENDS, DERIVED_FROM).',
    inputSchema: {
      type: 'object',
      required: ['query'],
      properties: {
        query: { type: 'string', description: 'Natural language recall query' },
        top_k: { type: 'integer', minimum: 1, maximum: 50, default: 10 },
        kind: {
          type: 'string',
          enum: ['fact', 'preference', 'decision', 'procedure', 'insight', 'entity'],
        },
        tag: { type: 'string', description: 'Optional normalized tag filter' },
        expand_hops: { type: 'integer', minimum: 0, maximum: 2, default: 1 },
      },
    },
  },
  {
    name: 'memory_dream',
    description:
      'Runs the two-step dreaming consolidation cycle: pulls top-10 similar active memories per pending RawEpisode chunk and prompts local Ollama for strict 5-op JSON (new, update, extend, derive, forget, or [] no-op).',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 200, default: 25 },
        top_k: { type: 'integer', minimum: 1, maximum: 25, default: 10 },
        dry_run: { type: 'boolean', default: false },
      },
    },
  },
  {
    name: 'memory_get',
    description:
      'Inspects a single Memory node plus its LadybugDB graph neighborhood (SUPERSEDES / EXTENDS / DERIVED_FROM) and source RawEpisodes.',
    inputSchema: {
      type: 'object',
      required: ['memory_id'],
      properties: {
        memory_id: { type: 'string' },
        max_hops: { type: 'integer', minimum: 1, maximum: 3, default: 2 },
      },
    },
  },
  {
    name: 'memory_forget',
    description: 'Soft-forgets an active memory with an audited reason so it is excluded from active recall.',
    inputSchema: {
      type: 'object',
      required: ['memory_id', 'reason'],
      properties: {
        memory_id: { type: 'string' },
        reason: { type: 'string' },
      },
    },
  },
  {
    name: 'memory_cypher',
    description:
      'Runs a strictly read-only openCypher query directly over the local LadybugDB memory graph (Memory, RawEpisode, MEMORY_EDGE, SOURCED_FROM).',
    inputSchema: {
      type: 'object',
      required: ['cypher'],
      properties: {
        cypher: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 200, default: 50 },
      },
    },
  },
  {
    name: 'memory_stats',
    description: 'Returns counts of active/superseded/forgotten memories, pending episodes, edges, and local Ollama health.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
] as const;

export function createMemoryMcpHandler(store: LadybugMemoryStore, llm: MemoryLlmClient) {
  /**
   * Handles a single MCP JSON-RPC 2.0 message.
   * Returns `null` for notifications that expect no JSON-RPC response (e.g. `notifications/initialized`).
   */
  return async function handleMcpMessage(rawMessage: unknown): Promise<JsonRpcResponse | null> {
    const parsed = JsonRpcRequestSchema.safeParse(rawMessage);
    if (!parsed.success) {
      return rpcErr(null, -32600, 'Invalid JSON-RPC 2.0 request', parsed.error.flatten());
    }

    const { id, method, params } = parsed.data;

    if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
      return null;
    }

    if (method === 'initialize') {
      return rpcOk(id, {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {
          tools: { listChanged: false },
          resources: { listChanged: false },
        },
        serverInfo: {
          name: 'yastr-local-memory-mcp',
          version: '0.1.0',
        },
        instructions:
          'Local LadybugDB + Ollama episodic & semantic memory graph. Call memory_search before answering questions about prior decisions or preferences, call memory_log to record raw chats/docs during the day, and run memory_dream (nightly or on demand) to consolidate raw episodes with the 5 operations (new, update, extend, derive, forget, or [] no-op).',
      });
    }

    if (method === 'ping') {
      return rpcOk(id, {});
    }

    if (method === 'resources/list') {
      return rpcOk(id, {
        resources: [
          {
            uri: 'memory://stats',
            name: 'Local Memory Graph Stats',
            description: 'Live LadybugDB memory/episode counts and Ollama model readiness.',
            mimeType: 'application/json',
          },
          {
            uri: 'memory://recent',
            name: 'Recent Active Memories',
            description: 'Most recently updated active memories in the local LadybugDB graph.',
            mimeType: 'application/json',
          },
        ],
      });
    }

    if (method === 'resources/read') {
      const uri = typeof params?.uri === 'string' ? params.uri : '';
      if (uri === 'memory://stats') {
        const [stats, ollama] = await Promise.all([store.getStats(), llm.health()]);
        return rpcOk(id, {
          contents: [
            {
              uri,
              mimeType: 'application/json',
              text: JSON.stringify({ ...stats, ollama }, null, 2),
            },
          ],
        });
      }
      if (uri === 'memory://recent') {
        const recent = (await store.listActiveMemories(25)).map(toPublicMemory);
        return rpcOk(id, {
          contents: [
            {
              uri,
              mimeType: 'application/json',
              text: JSON.stringify({ items: recent }, null, 2),
            },
          ],
        });
      }
      return rpcErr(id, -32602, `Unknown resource URI: ${uri}`);
    }

    if (method === 'tools/list') {
      return rpcOk(id, { tools: MCP_TOOLS });
    }

    if (method === 'tools/call') {
      const toolName = typeof params?.name === 'string' ? params.name : '';
      const args =
        params?.arguments && typeof params.arguments === 'object'
          ? (params.arguments as Record<string, unknown>)
          : {};

      try {
        if (toolName === 'memory_log') {
          const parsedArgs = LogArgsSchema.safeParse(args);
          if (!parsedArgs.success) {
            return rpcOk(id, toolError(`Invalid memory_log args: ${parsedArgs.error.message}`, 400));
          }
          const ep = await store.logRawEpisode(parsedArgs.data);
          return rpcOk(id, toolOk({ logged: true, episode: ep }));
        }

        if (toolName === 'memory_search') {
          const parsedArgs = SearchArgsSchema.safeParse(args);
          if (!parsedArgs.success) {
            return rpcOk(id, toolError(`Invalid memory_search args: ${parsedArgs.error.message}`, 400));
          }
          let queryEmbedding: number[] = [];
          try {
            queryEmbedding = await llm.embed(parsedArgs.data.query);
          } catch {
            queryEmbedding = [];
          }
          const matches = await store.searchActiveMemories({
            query: parsedArgs.data.query,
            query_embedding: queryEmbedding,
            top_k: parsedArgs.data.top_k,
            kind: parsedArgs.data.kind,
            tag: parsedArgs.data.tag,
            expand_hops: parsedArgs.data.expand_hops,
          });
          return rpcOk(
            id,
            toolOk({
              query: parsedArgs.data.query,
              used_embeddings: queryEmbedding.length > 0,
              count: matches.length,
              items: matches,
            }),
          );
        }

        if (toolName === 'memory_dream') {
          const parsedArgs = DreamArgsSchema.safeParse(args);
          if (!parsedArgs.success) {
            return rpcOk(id, toolError(`Invalid memory_dream args: ${parsedArgs.error.message}`, 400));
          }
          const report = await runDreamCycle(store, llm, parsedArgs.data);
          return rpcOk(id, toolOk(report));
        }

        if (toolName === 'memory_get') {
          const parsedArgs = GetArgsSchema.safeParse(args);
          if (!parsedArgs.success) {
            return rpcOk(id, toolError(`Invalid memory_get args: ${parsedArgs.error.message}`, 400));
          }
          const neighborhood = await store.getMemoryNeighborhood(
            parsedArgs.data.memory_id,
            parsedArgs.data.max_hops,
          );
          if (!neighborhood) {
            return rpcOk(id, toolError(`Memory "${parsedArgs.data.memory_id}" not found`, 404));
          }
          return rpcOk(id, toolOk(neighborhood));
        }

        if (toolName === 'memory_forget') {
          const parsedArgs = ForgetArgsSchema.safeParse(args);
          if (!parsedArgs.success) {
            return rpcOk(id, toolError(`Invalid memory_forget args: ${parsedArgs.error.message}`, 400));
          }
          const forgotten = await store.forgetMemory(
            parsedArgs.data.memory_id,
            parsedArgs.data.reason,
          );
          if (!forgotten) {
            return rpcOk(id, toolError(`Active memory "${parsedArgs.data.memory_id}" not found`, 404));
          }
          return rpcOk(id, toolOk({ forgotten: true, memory: toPublicMemory(forgotten) }));
        }

        if (toolName === 'memory_cypher') {
          const parsedArgs = CypherArgsSchema.safeParse(args);
          if (!parsedArgs.success) {
            return rpcOk(id, toolError(`Invalid memory_cypher args: ${parsedArgs.error.message}`, 400));
          }
          const res = await store.runReadOnlyCypher(parsedArgs.data.cypher, parsedArgs.data.limit);
          return rpcOk(id, toolOk(res));
        }

        if (toolName === 'memory_stats') {
          const [stats, ollama] = await Promise.all([store.getStats(), llm.health()]);
          return rpcOk(id, toolOk({ ...stats, ollama }));
        }

        return rpcErr(id, -32601, `Unknown MCP tool: ${toolName}`);
      } catch (err) {
        if (err instanceof MemoryStoreError) {
          return rpcOk(id, toolError(err.message, err.status));
        }
        return rpcOk(
          id,
          toolError(err instanceof Error ? err.message : 'Internal memory server error', 500),
        );
      }
    }

    return rpcErr(id, -32601, `Method not found: ${method}`);
  };
}
