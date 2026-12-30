import { timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { OntologyObjectTypeSchema } from '@yastr/ontology';
import { storageConfigFromEnv } from './duckdb.js';
import {
  createLadybugManagerFromEnv,
  LadybugGraphManager,
  LadybugQueryError,
} from './ladybug.js';
import { runPipeline } from './pipeline.js';
import { getOntologyObjectProfile, listOntologyObjects } from './query.js';
import type { PipelineRunRequest } from './types.js';

function loadLocalGatewayEnv(): void {
  const envPath =
    process.env.MEMORY_GATEWAY_ENV_FILE?.trim() ||
    path.join(os.homedir(), '.yastr-memory', 'gateway.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

function tokenMatches(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

const ListQuerySchema = z.object({
  company_id: z.string().min(1),
  run_id: z.string().min(1),
  type: OntologyObjectTypeSchema,
  rep_code: z.string().optional(),
  search: z.string().optional(),
  limit: z.number().int().min(1).max(200).optional(),
});

const ProfileQuerySchema = z.object({
  company_id: z.string().min(1),
  run_id: z.string().min(1),
  type: OntologyObjectTypeSchema,
  id: z.string().min(1),
  rep_code: z.string().optional(),
});

const GraphSyncSchema = z.object({
  company_id: z.string().min(1),
  nodes: z.array(
    z.object({
      id: z.string().min(1),
      entity_type: z.string().min(1),
      label: z.string(),
      subtitle: z.string().default(''),
      badge: z.string().optional(),
      status: z.string().optional(),
      rep_code: z.string().optional(),
      traversable: z.boolean().default(false),
      properties: z.record(z.unknown()).default({}),
    }),
  ),
  edges: z.array(
    z.object({
      edge_id: z.string().min(1),
      from_id: z.string().min(1),
      to_id: z.string().min(1),
      link_type: z.string().min(1),
      kind: z.enum(['compiled', 'custom']),
    }),
  ),
});

const GraphTraverseSchema = z.object({
  company_id: z.string().min(1),
  entity_id: z.string().min(1),
  max_hops: z.number().int().min(1).max(4).optional(),
  allowed_types: z.array(z.string()).optional(),
  rep_code: z.string().nullable().optional(),
  max_nodes: z.number().int().min(1).max(200).optional(),
});

const GraphPathSchema = z.object({
  company_id: z.string().min(1),
  from_id: z.string().min(1),
  to_id: z.string().min(1),
  max_hops: z.number().int().min(1).max(6).optional(),
  allowed_types: z.array(z.string()).optional(),
  rep_code: z.string().nullable().optional(),
});

const GraphCypherSchema = z.object({
  company_id: z.string().min(1),
  cypher: z.string().min(1).max(4000),
  limit: z.number().int().min(1).max(200).optional(),
});

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

export function createEngineServer(options?: {
  ladybug?: LadybugGraphManager;
  internalToken?: string;
}) {
  const storage = storageConfigFromEnv();
  const ladybug = options?.ladybug ?? createLadybugManagerFromEnv();
  const internalToken = (options?.internalToken ?? process.env.ENGINE_INTERNAL_TOKEN ?? '').trim();

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

      if (req.method === 'GET' && url.pathname === '/health') {
        const ladybugVersion = await ladybug.getVersion().catch(() => 'unavailable');
        return sendJson(res, 200, {
          status: 'ok',
          storage_mode: storage.mode,
          graph_engine: 'ladybugdb',
          graph_engine_version: ladybugVersion,
          auth_required: internalToken.length > 0,
        });
      }

      if (internalToken) {
        const authHeader =
          typeof req.headers['x-engine-token'] === 'string' ? req.headers['x-engine-token'].trim() : '';
        if (!authHeader || !tokenMatches(authHeader, internalToken)) {
          return sendJson(res, 401, { error: 'Unauthorized engine call' });
        }
      }

      if (req.method === 'POST' && url.pathname === '/internal/pipeline/run') {
        const body = (await readJsonBody(req)) as PipelineRunRequest;
        const result = await runPipeline(storage, body);
        return sendJson(res, 200, result);
      }

      if (req.method === 'POST' && url.pathname === '/internal/query/objects') {
        const body = await readJsonBody(req);
        const parsed = ListQuerySchema.safeParse(body);
        if (!parsed.success) {
          return sendJson(res, 400, { error: 'Invalid query params', details: parsed.error.flatten() });
        }
        const rows = await listOntologyObjects(storage, parsed.data);
        return sendJson(res, 200, { items: rows });
      }

      if (req.method === 'POST' && url.pathname === '/internal/query/profile') {
        const body = await readJsonBody(req);
        const parsed = ProfileQuerySchema.safeParse(body);
        if (!parsed.success) {
          return sendJson(res, 400, { error: 'Invalid profile params', details: parsed.error.flatten() });
        }
        const profile = await getOntologyObjectProfile(storage, parsed.data);
        if (!profile) {
          return sendJson(res, 404, { error: 'Object not found' });
        }
        return sendJson(res, 200, { profile });
      }

      if (req.method === 'POST' && url.pathname === '/internal/graph/sync') {
        const body = await readJsonBody(req);
        const parsed = GraphSyncSchema.safeParse(body);
        if (!parsed.success) {
          return sendJson(res, 400, { error: 'Invalid graph sync payload', details: parsed.error.flatten() });
        }
        const summary = await ladybug.syncCompanyGraph(parsed.data.company_id, {
          nodes: parsed.data.nodes,
          edges: parsed.data.edges,
        });
        return sendJson(res, 200, summary);
      }

      if (req.method === 'POST' && url.pathname === '/internal/graph/traverse') {
        const body = await readJsonBody(req);
        const parsed = GraphTraverseSchema.safeParse(body);
        if (!parsed.success) {
          return sendJson(res, 400, { error: 'Invalid graph traverse payload', details: parsed.error.flatten() });
        }
        const traversal = await ladybug.traverseMultiHop(parsed.data.company_id, {
          entity_id: parsed.data.entity_id,
          max_hops: parsed.data.max_hops,
          allowed_types: parsed.data.allowed_types,
          rep_code: parsed.data.rep_code,
          max_nodes: parsed.data.max_nodes,
        });
        if (!traversal) {
          return sendJson(res, 404, { error: 'Entity not found or forbidden' });
        }
        return sendJson(res, 200, traversal);
      }

      if (req.method === 'POST' && url.pathname === '/internal/graph/path') {
        const body = await readJsonBody(req);
        const parsed = GraphPathSchema.safeParse(body);
        if (!parsed.success) {
          return sendJson(res, 400, { error: 'Invalid graph path payload', details: parsed.error.flatten() });
        }
        const pathResult = await ladybug.findShortestPath(parsed.data.company_id, {
          from_id: parsed.data.from_id,
          to_id: parsed.data.to_id,
          max_hops: parsed.data.max_hops,
          allowed_types: parsed.data.allowed_types,
          rep_code: parsed.data.rep_code,
        });
        return sendJson(res, 200, pathResult);
      }

      if (req.method === 'POST' && url.pathname === '/internal/graph/cypher') {
        const body = await readJsonBody(req);
        const parsed = GraphCypherSchema.safeParse(body);
        if (!parsed.success) {
          return sendJson(res, 400, { error: 'Invalid Cypher payload', details: parsed.error.flatten() });
        }
        const queryResult = await ladybug.executeReadOnlyCypher(
          parsed.data.company_id,
          parsed.data.cypher,
          parsed.data.limit,
        );
        return sendJson(res, 200, queryResult);
      }

      return sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      if (err instanceof LadybugQueryError) {
        return sendJson(res, err.status, { error: err.message });
      }
      console.error('Engine request error:', err);
      return sendJson(res, 500, {
        error: err instanceof Error ? err.message : 'Internal engine error',
      });
    }
  });

  server.on('close', () => {
    void ladybug.closeAll();
  });

  return server;
}

// Start HTTP server when invoked directly
const isDirect =
  process.argv[1]?.endsWith('server.ts') || process.argv[1]?.endsWith('server.js');
if (isDirect) {
  loadLocalGatewayEnv();
  const port = Number.parseInt(process.env.ENGINE_PORT ?? process.env.PORT ?? '8080', 10) || 8080;
  const host = process.env.ENGINE_HOST ?? '127.0.0.1';
  const server = createEngineServer();
  server.listen(port, host, () => {
    const authState = process.env.ENGINE_INTERNAL_TOKEN ? 'x-engine-token ON' : 'no token';
    console.log(`yastr DuckDB + LadybugDB engine listening on http://${host}:${port} (${authState})`);
  });
}
