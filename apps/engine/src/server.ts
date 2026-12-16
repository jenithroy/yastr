import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { z } from 'zod';
import { OntologyObjectTypeSchema } from '@yastr/ontology';
import { storageConfigFromEnv } from './duckdb.js';
import { runPipeline } from './pipeline.js';
import { getOntologyObjectProfile, listOntologyObjects } from './query.js';
import type { PipelineRunRequest } from './types.js';

const PORT = Number.parseInt(process.env.PORT ?? '8080', 10);
const INTERNAL_TOKEN = process.env.ENGINE_INTERNAL_TOKEN ?? '';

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

export function createEngineServer() {
  const storage = storageConfigFromEnv();

  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

      if (req.method === 'GET' && url.pathname === '/health') {
        return sendJson(res, 200, { status: 'ok', storage_mode: storage.mode });
      }

      if (INTERNAL_TOKEN) {
        const authHeader = req.headers['x-engine-token'];
        if (authHeader !== INTERNAL_TOKEN) {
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

      return sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      console.error('Engine request error:', err);
      return sendJson(res, 500, {
        error: err instanceof Error ? err.message : 'Internal engine error',
      });
    }
  });
}

// Start HTTP server when invoked directly
const isDirect =
  process.argv[1]?.endsWith('server.ts') || process.argv[1]?.endsWith('server.js');
if (isDirect) {
  const server = createEngineServer();
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`yastr DuckDB engine listening on http://127.0.0.1:${PORT}`);
  });
}
