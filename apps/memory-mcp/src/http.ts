import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createMemoryMcpHandler, MCP_PROTOCOL_VERSION } from './mcp.js';
import { OllamaClient, type MemoryLlmClient } from './ollama.js';
import { LadybugMemoryStore } from './store.js';

const PORT = Number.parseInt(process.env.MEMORY_MCP_PORT ?? '4141', 10) || 4141;
const HOST = process.env.MEMORY_MCP_HOST ?? '127.0.0.1';

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  return raw ? JSON.parse(raw) : null;
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

export function createMemoryHttpServer(options?: {
  store?: LadybugMemoryStore;
  llm?: MemoryLlmClient;
}) {
  const store = options?.store ?? new LadybugMemoryStore();
  const llm = options?.llm ?? new OllamaClient();
  const handleMcp = createMemoryMcpHandler(store, llm);

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);

      if (req.method === 'GET' && url.pathname === '/health') {
        const [stats, ollama] = await Promise.all([store.getStats(), llm.health()]);
        return sendJson(res, 200, {
          status: 'ok',
          server: 'yastr-local-memory-mcp',
          protocol_version: MCP_PROTOCOL_VERSION,
          ...stats,
          ollama,
        });
      }

      if (req.method === 'GET' && url.pathname === '/mcp') {
        return sendJson(res, 200, {
          server: 'yastr-local-memory-mcp',
          protocol_version: MCP_PROTOCOL_VERSION,
          transport: 'streamable-http',
          endpoint: '/mcp',
        });
      }

      if (req.method === 'POST' && url.pathname === '/mcp') {
        let body: unknown;
        try {
          body = await readJsonBody(req);
        } catch {
          return sendJson(res, 400, {
            jsonrpc: '2.0',
            id: null,
            error: { code: -32700, message: 'Invalid JSON body' },
          });
        }
        const reply = await handleMcp(body);
        if (reply === null) {
          res.writeHead(202);
          res.end();
          return;
        }
        return sendJson(res, 200, reply);
      }

      return sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      return sendJson(res, 500, {
        error: err instanceof Error ? err.message : 'Internal server error',
      });
    }
  });

  server.on('close', () => {
    if (!options?.store) {
      void store.close();
    }
  });

  return server;
}

const isDirect =
  process.argv[1]?.endsWith('http.ts') || process.argv[1]?.endsWith('http.js');
if (isDirect) {
  const server = createMemoryHttpServer();
  server.listen(PORT, HOST, () => {
    process.stderr.write(`yastr-local-memory-mcp listening on http://${HOST}:${PORT}/mcp\n`);
  });
}
