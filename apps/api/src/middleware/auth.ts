import { and, desc, eq, gt } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { getCookie } from 'hono/cookie';
import type { MiddlewareHandler } from 'hono';
import { PrincipalSchema } from '@yastr/ontology';
import { pipelineRuns, sessions, users } from '../db/schema.js';
import type { AppContextEnv } from '../env.js';
import { sha256Hex } from '../lib/crypto.js';

export const SESSION_COOKIE_NAME = 'yastr_session';

export const requireAuth: MiddlewareHandler<AppContextEnv> = async (c, next) => {
  const rawToken = getCookie(c, SESSION_COOKIE_NAME);
  if (!rawToken) {
    return c.json({ error: 'Authentication required' }, 401);
  }

  const sessionHash = await sha256Hex(rawToken);
  const now = new Date().toISOString();
  const db = drizzle(c.env.DB);

  const rows = await db
    .select({
      sessionId: sessions.id,
      userId: users.id,
      companyId: users.companyId,
      email: users.email,
      name: users.name,
      role: users.role,
      repCode: users.repCode,
      active: users.active,
    })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(and(eq(sessions.id, sessionHash), gt(sessions.expiresAt, now)))
    .limit(1);

  const row = rows[0];
  if (!row || !row.active) {
    return c.json({ error: 'Invalid or expired session' }, 401);
  }

  const principal = PrincipalSchema.parse({
    user_id: row.userId,
    company_id: row.companyId,
    email: row.email,
    name: row.name,
    role: row.role,
    rep_code: row.repCode,
  });

  // Lookup latest succeeded pipeline run for company traceability (run_id on every response)
  const latestRuns = await db
    .select({ id: pipelineRuns.id })
    .from(pipelineRuns)
    .where(
      and(
        eq(pipelineRuns.companyId, principal.company_id),
        eq(pipelineRuns.status, 'succeeded'),
      ),
    )
    .orderBy(desc(pipelineRuns.startedAt))
    .limit(1);

  c.set('principal', principal);
  c.set('sessionId', row.sessionId);
  c.set('latestRunId', latestRuns[0]?.id ?? null);

  await next();
};
