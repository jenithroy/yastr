import { timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createMemoryMcpHandler, MCP_PROTOCOL_VERSION } from './mcp.js';
import { OllamaClient, type MemoryLlmClient } from './ollama.js';
import { LadybugMemoryStore } from './store.js';

const MAX_JSON_BODY_BYTES = 2 * 1024 * 1024; // 2 MB
const MIN_REMOTE_TOKEN_LENGTH = 24;

export interface MemoryHttpServerOptions {
  store?: LadybugMemoryStore;
  llm?: MemoryLlmClient;
  /** Bearer token required on all requests except minimal /health. Strongly recommended for remote access. */
  authToken?: string;
  /** Bind host (default 127.0.0.1; set 0.0.0.0 or Tailscale IP for remote access with authToken). */
  host?: string;
  /** Ollama base URL for /ollama/* and OpenAI-compatible /v1/* authenticated proxy. */
  ollamaUrl?: string;
  /** Per-IP requests per minute cap (default 120). */
  rateLimitRpm?: number;
  /** Comma-separated allowed CORS origins (default '*'). */
  allowedOrigins?: string;
  /** Optional fetch implementation for zero-network tests of the Ollama proxy. */
  proxyFetch?: typeof fetch;
}

export function isLoopbackHost(host: string): boolean {
  const h = host.trim().toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '::1';
}

export function loadGatewayEnvFile(envFilePath?: string): Record<string, string> {
  const target =
    envFilePath?.trim() ||
    process.env.MEMORY_GATEWAY_ENV_FILE?.trim() ||
    path.join(os.homedir(), '.yastr-memory', 'gateway.env');
  const loaded: Record<string, string> = {};
  if (!fs.existsSync(target)) return loaded;
  const raw = fs.readFileSync(target, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    loaded[key] = val;
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
  return loaded;
}

function constantTimeTokenMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function extractAuthToken(req: IncomingMessage): string | null {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string') {
    const m = authHeader.match(/^Bearer\s+(.+)$/i);
    if (m && m[1]) return m[1].trim();
  }
  const apiKey = req.headers['x-api-key'];
  if (typeof apiKey === 'string' && apiKey.trim()) {
    return apiKey.trim();
  }
  return null;
}

function getClientIp(req: IncomingMessage): string {
  const cfIp = req.headers['cf-connecting-ip'];
  if (typeof cfIp === 'string' && cfIp.trim()) return cfIp.trim();
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) return xff.split(',')[0]!.trim();
  return req.socket.remoteAddress ?? 'unknown';
}

function applyCorsHeaders(
  req: IncomingMessage,
  res: ServerResponse,
  allowedOriginsRaw: string,
): void {
  const origin = req.headers.origin;
  const allowedList = allowedOriginsRaw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (allowedList.includes('*')) {
    res.setHeader('access-control-allow-origin', origin || '*');
  } else if (origin && allowedList.includes(origin)) {
    res.setHeader('access-control-allow-origin', origin);
    res.setHeader('vary', 'Origin');
  }
  res.setHeader('access-control-allow-methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('access-control-allow-headers', 'Authorization, Content-Type, X-API-Key, Mcp-Session-Id');
  res.setHeader('access-control-max-age', '86400');
}

async function readBufferBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    total += buf.length;
    if (total > maxBytes) {
      throw new Error(`Request body exceeds ${maxBytes} bytes limit`);
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const raw = (await readBufferBody(req, MAX_JSON_BODY_BYTES)).toString('utf8').trim();
  return raw ? JSON.parse(raw) : null;
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'x-content-type-options': 'nosniff',
  });
  res.end(body);
}

async function proxyToOllama(
  req: IncomingMessage,
  res: ServerResponse,
  upstreamUrl: string,
  fetchFn: typeof fetch,
): Promise<void> {
  const method = req.method ?? 'GET';
  const headers: Record<string, string> = {};
  if (typeof req.headers['content-type'] === 'string') {
    headers['content-type'] = req.headers['content-type'];
  }
  if (typeof req.headers.accept === 'string') {
    headers.accept = req.headers.accept;
  }

  let body: Uint8Array | undefined;
  if (method !== 'GET' && method !== 'HEAD') {
    const buf = await readBufferBody(req, 10 * 1024 * 1024);
    body = new Uint8Array(buf);
  }

  const upstream = await fetchFn(upstreamUrl, {
    method,
    headers,
    ...(body !== undefined ? { body } : {}),
  });

  const responseHeaders: Record<string, string> = {
    'x-content-type-options': 'nosniff',
  };
  const ct = upstream.headers.get('content-type');
  if (ct) responseHeaders['content-type'] = ct;
  const cc = upstream.headers.get('cache-control');
  if (cc) responseHeaders['cache-control'] = cc;

  res.writeHead(upstream.status, responseHeaders);

  if (!upstream.body) {
    res.end();
    return;
  }

  // Stream chunks straight through so Ollama token streaming works remotely with zero buffering lag
  const nodeStream = Readable.fromWeb(upstream.body as unknown as import('node:stream/web').ReadableStream);
  await new Promise<void>((resolve, reject) => {
    nodeStream.on('error', reject);
    res.on('error', reject);
    res.on('finish', resolve);
    nodeStream.pipe(res);
  });
}

/**
 * Hardened Local AI & Memory MCP HTTP Gateway.
 * Exposes:
 *  - POST /mcp        -> LadybugDB + Ollama Dreaming Memory MCP (Streamable HTTP JSON-RPC 2.0)
 *  - ALL  /v1/*       -> OpenAI-compatible Local Ollama API (/v1/chat/completions, /v1/models, /v1/embeddings)
 *  - ALL  /ollama/*   -> Native Local Ollama API (/ollama/api/chat, /ollama/api/tags, /ollama/api/embed)
 *  - GET  /health     -> Minimal liveness publicly; full LadybugDB + Ollama diagnostics when authenticated
 *
 * Security invariants:
 *  - Fail-closed: refuses to bind to any non-loopback interface without a >=24-char MEMORY_MCP_TOKEN.
 *  - Timing-safe Bearer / X-API-Key token authentication when MEMORY_MCP_TOKEN is configured.
 *  - Per-IP sliding-window rate limiter + CORS preflight handling.
 */
export function createMemoryHttpServer(options?: MemoryHttpServerOptions) {
  const host = options?.host ?? process.env.MEMORY_MCP_HOST ?? '127.0.0.1';
  const authToken = (options?.authToken ?? process.env.MEMORY_MCP_TOKEN ?? '').trim();
  const requireAuth = authToken.length > 0;

  if (!isLoopbackHost(host) && authToken.length < MIN_REMOTE_TOKEN_LENGTH) {
    throw new Error(
      `Refusing to bind Local AI Gateway to non-loopback host "${host}" without a MEMORY_MCP_TOKEN of at least ${MIN_REMOTE_TOKEN_LENGTH} characters. Run "npm run memory:remote:init" to generate one.`,
    );
  }

  const ollamaBase = (options?.ollamaUrl ?? process.env.OLLAMA_URL ?? 'http://127.0.0.1:11434').replace(
    /\/$/,
    '',
  );
  const rateLimitRpm = Math.max(
    10,
    options?.rateLimitRpm ?? (Number.parseInt(process.env.MEMORY_MCP_RPM ?? '120', 10) || 120),
  );
  const allowedOrigins =
    options?.allowedOrigins ?? process.env.MEMORY_MCP_ALLOWED_ORIGINS ?? '*';
  const proxyFetch = options?.proxyFetch ?? fetch;

  const store = options?.store ?? new LadybugMemoryStore();
  const llm = options?.llm ?? new OllamaClient({ baseUrl: ollamaBase });
  const handleMcp = createMemoryMcpHandler(store, llm);

  // Per-IP 60-second sliding window rate limiter
  const ipHits = new Map<string, number[]>();
  const checkRateLimit = (ip: string): boolean => {
    const now = Date.now();
    const cutoff = now - 60_000;
    const recent = (ipHits.get(ip) ?? []).filter((ts) => ts > cutoff);
    if (recent.length >= rateLimitRpm) {
      ipHits.set(ip, recent);
      return false;
    }
    recent.push(now);
    ipHits.set(ip, recent);
    return true;
  };

  const isAuthorized = (req: IncomingMessage): boolean => {
    if (!requireAuth) return true;
    const provided = extractAuthToken(req);
    if (!provided) return false;
    return constantTimeTokenMatch(provided, authToken);
  };

  const server = createServer(async (req, res) => {
    applyCorsHeaders(req, res, allowedOrigins);

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    try {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
      const clientIp = getClientIp(req);

      if (!checkRateLimit(clientIp)) {
        res.setHeader('retry-after', '60');
        return sendJson(res, 429, { error: 'Rate limit exceeded. Try again shortly.' });
      }

      // Public liveness check returns minimal info; full LadybugDB/Ollama diagnostics require auth
      if (req.method === 'GET' && url.pathname === '/health') {
        if (!isAuthorized(req)) {
          return sendJson(res, 200, {
            status: 'ok',
            server: 'yastr-local-ai-gateway',
            auth_required: true,
          });
        }
        const [stats, ollama] = await Promise.all([store.getStats(), llm.health()]);
        return sendJson(res, 200, {
          status: 'ok',
          server: 'yastr-local-ai-gateway',
          protocol_version: MCP_PROTOCOL_VERSION,
          auth_required: requireAuth,
          endpoints: {
            mcp: '/mcp',
            openai_compatible: '/v1',
            ollama_native: '/ollama',
          },
          ...stats,
          ollama,
        });
      }

      // Enforce Bearer / X-API-Key authentication on all operational routes
      if (!isAuthorized(req)) {
        res.setHeader('www-authenticate', 'Bearer realm="yastr-local-ai-gateway"');
        return sendJson(res, 401, {
          error: 'Unauthorized: provide Authorization: Bearer <MEMORY_MCP_TOKEN>',
        });
      }

      // 1. Streamable HTTP MCP discovery & JSON-RPC 2.0 endpoint
      if (req.method === 'GET' && url.pathname === '/mcp') {
        return sendJson(res, 200, {
          server: 'yastr-local-memory-mcp',
          protocol_version: MCP_PROTOCOL_VERSION,
          transport: 'streamable-http',
          endpoint: '/mcp',
          auth_required: requireAuth,
        });
      }

      if (req.method === 'POST' && url.pathname === '/mcp') {
        let body: unknown;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          return sendJson(res, 400, {
            jsonrpc: '2.0',
            id: null,
            error: {
              code: -32700,
              message: err instanceof Error ? err.message : 'Invalid JSON body',
            },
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

      // 2. Authenticated OpenAI-compatible Local Ollama API (/v1/chat/completions, /v1/models, /v1/embeddings)
      if (url.pathname === '/v1' || url.pathname.startsWith('/v1/')) {
        const target = `${ollamaBase}${url.pathname}${url.search}`;
        await proxyToOllama(req, res, target, proxyFetch);
        return;
      }

      // 3. Authenticated Native Local Ollama API (/ollama/api/chat, /ollama/api/tags, /ollama/api/embed, ...)
      if (url.pathname === '/ollama' || url.pathname.startsWith('/ollama/')) {
        const suffix = url.pathname.slice('/ollama'.length) || '/';
        const target = `${ollamaBase}${suffix}${url.search}`;
        await proxyToOllama(req, res, target, proxyFetch);
        return;
      }

      return sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      if (!res.headersSent) {
        return sendJson(res, 500, {
          error: err instanceof Error ? err.message : 'Internal server error',
        });
      }
      res.end();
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
  loadGatewayEnvFile();
  const port = Number.parseInt(process.env.MEMORY_MCP_PORT ?? '4141', 10) || 4141;
  const host = process.env.MEMORY_MCP_HOST ?? '127.0.0.1';
  const server = createMemoryHttpServer({ host });
  server.listen(port, host, () => {
    const authState = process.env.MEMORY_MCP_TOKEN ? 'Bearer auth ON' : 'loopback-only (no token)';
    process.stderr.write(
      `yastr-local-ai-gateway listening on http://${host}:${port} (${authState})\n` +
        `  MCP:      http://${host}:${port}/mcp\n` +
        `  OpenAI:   http://${host}:${port}/v1\n` +
        `  Ollama:   http://${host}:${port}/ollama\n`,
    );
  });
}
