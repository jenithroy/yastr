import { and, desc, eq, gt, isNull } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { getCookie } from 'hono/cookie';
import type { MiddlewareHandler } from 'hono';
import { PrincipalSchema } from '@yastr/ontology';
import { apiKeys, pipelineRuns, sessions, users } from '../db/schema.js';
import type { AppContextEnv } from '../env.js';
import { sha256Hex } from '../lib/crypto.js';

export const SESSION_COOKIE_NAME = 'yastr_session';

export type OntologyApiScope = 'ontology:read' | 'ontology:execute';

async function attachLatestRunId(
  db: ReturnType<typeof drizzle>,
  companyId: string,
): Promise<string | null> {
  const latestRuns = await db
    .select({ id: pipelineRuns.id })
    .from(pipelineRuns)
    .where(and(eq(pipelineRuns.companyId, companyId), eq(pipelineRuns.status, 'succeeded')))
    .orderBy(desc(pipelineRuns.startedAt))
    .limit(1);
  return latestRuns[0]?.id ?? null;
}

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

  c.set('principal', principal);
  c.set('sessionId', row.sessionId);
  c.set('latestRunId', await attachLatestRunId(db, principal.company_id));

  await next();
};

/**
 * Accepts either a human session cookie (`yastr_session`) OR a scoped Bearer API key
 * (`Authorization: Bearer yst_...`) for programmatic agent / MCP / SDK access.
 *
 * API keys inherit the RBAC role of the active user who created them (never escalating
 * beyond creator permissions) and are additionally restricted by explicit key scopes.
 */
export function requireSessionOrApiKey(
  requiredScope: OntologyApiScope,
): MiddlewareHandler<AppContextEnv> {
  return async (c, next) => {
    const authHeader = c.req.header('authorization')?.trim() ?? '';
    if (authHeader.startsWith('Bearer ')) {
      const rawKey = authHeader.slice('Bearer '.length).trim();
      if (!rawKey.startsWith('yst_') || rawKey.length < 24) {
        return c.json({ error: 'Invalid API key format' }, 401);
      }

      const keyHash = await sha256Hex(rawKey);
      const db = drizzle(c.env.DB);
      const rows = await db
        .select({
          keyId: apiKeys.id,
          keyName: apiKeys.name,
          companyId: apiKeys.companyId,
          scopesJson: apiKeys.scopesJson,
          userId: users.id,
          email: users.email,
          name: users.name,
          role: users.role,
          repCode: users.repCode,
          active: users.active,
        })
        .from(apiKeys)
        .innerJoin(users, eq(apiKeys.createdBy, users.id))
        .where(and(eq(apiKeys.keyHash, keyHash), isNull(apiKeys.revokedAt)))
        .limit(1);

      const row = rows[0];
      if (!row || !row.active) {
        return c.json({ error: 'Invalid, revoked, or inactive API key' }, 401);
      }

      let scopes: string[] = [];
      try {
        const parsed = JSON.parse(row.scopesJson);
        if (Array.isArray(parsed)) scopes = parsed.map(String);
      } catch {
        scopes = [];
      }

      const hasScope =
        scopes.includes(requiredScope) ||
        (requiredScope === 'ontology:read' && scopes.includes('read'));
      if (!hasScope) {
        return c.json(
          { error: `Forbidden: API key lacks required scope "${requiredScope}"` },
          403,
        );
      }

      await db
        .update(apiKeys)
        .set({ lastUsedAt: new Date().toISOString() })
        .where(eq(apiKeys.id, row.keyId));

      const principal = PrincipalSchema.parse({
        user_id: row.userId,
        company_id: row.companyId,
        email: row.email,
        name: row.name,
        role: row.role,
        rep_code: row.repCode,
      });

      c.set('principal', principal);
      c.set('apiKeyId', row.keyId);
      c.set('apiKeyName', row.keyName);
      c.set('apiKeyScopes', scopes);
      c.set('latestRunId', await attachLatestRunId(db, principal.company_id));

      await next();
      return;
    }

    // Fallback to standard session cookie authentication
    return requireAuth(c, next);
  };
}
