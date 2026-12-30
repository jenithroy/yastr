import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import type { AppContextEnv } from './env.js';
import { randomId } from './lib/crypto.js';
import { SESSION_COOKIE_NAME } from './middleware/auth.js';
import { accountingRoutes } from './routes/accounting.js';
import { actionRoutes } from './routes/actions.js';
import { alertRoutes } from './routes/alerts.js';
import { authRoutes } from './routes/auth.js';
import { brainRoutes } from './routes/brain.js';
import { copilotRoutes } from './routes/copilot.js';
import { crmRoutes } from './routes/crm.js';
import { integrationRoutes } from './routes/integrations.js';
import { mcpRoutes } from './routes/mcp.js';
import { objectRoutes } from './routes/objects.js';
import { ontologyRoutes } from './routes/ontology.js';
import { opsRoutes } from './routes/ops.js';
import { syncRoutes } from './routes/sync.js';
import { teamRoutes } from './routes/team.js';
import { waitlistRoutes } from './routes/waitlist.js';

const MUTATING_METHODS = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

function isAllowedOrigin(origin: string, requestUrl: string, allowedOriginsEnv?: string): boolean {
  try {
    const reqOrigin = new URL(requestUrl).origin;
    if (origin === reqOrigin) return true;
  } catch {
    // ignore malformed URL
  }
  if (allowedOriginsEnv) {
    const allowed = allowedOriginsEnv
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (allowed.includes(origin)) return true;
  }
  return false;
}

export function createApp() {
  const app = new Hono<AppContextEnv>();

  // Attach correlation X-Request-Id header on every response
  app.use('*', async (c, next) => {
    const requestId = c.req.header('x-request-id')?.trim().slice(0, 64) || randomId('req');
    c.header('X-Request-Id', requestId);
    await next();
  });

  // CSRF / Origin verification on cookie-authenticated mutations
  app.use('/api/*', async (c, next) => {
    if (MUTATING_METHODS.has(c.req.method.toUpperCase())) {
      const origin = c.req.header('origin')?.trim();
      const hasSessionCookie = Boolean(getCookie(c, SESSION_COOKIE_NAME));
      if (origin && hasSessionCookie && !isAllowedOrigin(origin, c.req.url, c.env.ALLOWED_ORIGINS)) {
        return c.json({ error: 'Forbidden: CSRF origin mismatch' }, 403);
      }
    }
    await next();
  });

  const v1 = new Hono<AppContextEnv>();
  v1.route('/', authRoutes);
  v1.route('/', brainRoutes);
  v1.route('/', copilotRoutes);
  v1.route('/', alertRoutes);
  v1.route('/', crmRoutes);
  v1.route('/', ontologyRoutes);
  v1.route('/', mcpRoutes);
  v1.route('/', objectRoutes);
  v1.route('/', actionRoutes);
  v1.route('/', opsRoutes);
  v1.route('/', teamRoutes);
  v1.route('/', integrationRoutes);
  v1.route('/', accountingRoutes);
  v1.route('/', syncRoutes);
  v1.route('/', waitlistRoutes);

  app.route('/api/v1', v1);

  app.notFound((c) => c.json({ error: 'Not found' }, 404));

  app.onError((err, c) => {
    const requestId = c.res.headers.get('X-Request-Id') ?? null;
    console.error(
      JSON.stringify({
        level: 'error',
        request_id: requestId,
        method: c.req.method,
        path: new URL(c.req.url).pathname,
        error_name: err instanceof Error ? err.name : 'UnknownError',
        message: err instanceof Error ? err.message : String(err),
      }),
    );
    return c.json({ error: 'Internal server error', request_id: requestId }, 500);
  });

  return app;
}
