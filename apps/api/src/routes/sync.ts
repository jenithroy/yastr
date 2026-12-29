import { and, desc, eq, isNull } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { apiEnvelope, canAccessOps, canAuthorOntology, IsoDateSchema } from '@yastr/ontology';
import { apiKeys, companies } from '../db/schema.js';
import type { AppContextEnv } from '../env.js';
import { randomId, randomToken, sha256Hex } from '../lib/crypto.js';
import { writeAuditEvent } from '../middleware/audit.js';
import { requireAuth } from '../middleware/auth.js';
import { getPrincipal, sendGovernedJson } from '../middleware/policy.js';
import { executeAndPersistPipelineRun } from '../services/pipeline-sync.js';

const ApiKeyScopeSchema = z.enum(['sync:write', 'read', 'ontology:read', 'ontology:execute']);
const ApiKeyActingRoleSchema = z.enum(['owner', 'credit_control', 'sales_rep']);

const CreateApiKeySchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    scopes: z.array(ApiKeyScopeSchema).min(1).max(4).default(['sync:write']),
    acting_role: ApiKeyActingRoleSchema.nullable().optional().default(null),
    acting_rep_code: z.string().trim().min(1).max(32).nullable().optional().default(null),
  })
  .refine((d) => d.acting_role !== 'sales_rep' || Boolean(d.acting_rep_code), {
    message: 'acting_rep_code is required when acting_role is sales_rep',
  });

const RunIdSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
const AllowedTableSchema = z.enum([
  'accounts',
  'contacts',
  'reps',
  'suppliers',
  'products',
  'orders',
  'order_lines',
  'invoices',
  'payments',
]);
const FormatSchema = z.enum(['csv', 'parquet']);

const CompleteSyncSchema = z.object({
  as_of_date: IsoDateSchema,
});

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB per table upload

interface AuthenticatedApiKey {
  id: string;
  companyId: string;
  r2Prefix: string;
  name: string;
  scopes: string[];
}

async function authenticateApiKey(
  c: Context<AppContextEnv>,
  requiredScope: 'sync:write' | 'read',
): Promise<{ key: AuthenticatedApiKey } | { error: Response }> {
  const authHeader = c.req.header('authorization')?.trim() ?? '';
  if (!authHeader.startsWith('Bearer ')) {
    return { error: c.json({ error: 'Missing Bearer API key' }, 401) };
  }

  const rawKey = authHeader.slice('Bearer '.length).trim();
  if (!rawKey.startsWith('yst_') || rawKey.length < 24) {
    return { error: c.json({ error: 'Invalid API key format' }, 401) };
  }

  const keyHash = await sha256Hex(rawKey);
  const db = drizzle(c.env.DB);
  const rows = await db
    .select({
      id: apiKeys.id,
      companyId: apiKeys.companyId,
      name: apiKeys.name,
      scopesJson: apiKeys.scopesJson,
      r2Prefix: companies.r2Prefix,
    })
    .from(apiKeys)
    .innerJoin(companies, eq(apiKeys.companyId, companies.id))
    .where(and(eq(apiKeys.keyHash, keyHash), isNull(apiKeys.revokedAt)))
    .limit(1);

  const row = rows[0];
  if (!row) {
    return { error: c.json({ error: 'Invalid or revoked API key' }, 401) };
  }

  let scopes: string[] = [];
  try {
    const parsed = JSON.parse(row.scopesJson);
    if (Array.isArray(parsed)) {
      scopes = parsed.map(String);
    }
  } catch {
    scopes = [];
  }

  if (!scopes.includes(requiredScope)) {
    return { error: c.json({ error: `Forbidden: API key lacks required scope ${requiredScope}` }, 403) };
  }

  await db
    .update(apiKeys)
    .set({ lastUsedAt: new Date().toISOString() })
    .where(eq(apiKeys.id, row.id));

  return {
    key: {
      id: row.id,
      companyId: row.companyId,
      r2Prefix: row.r2Prefix,
      name: row.name,
      scopes,
    },
  };
}

export const syncRoutes = new Hono<AppContextEnv>();

/**
 * GET /api/v1/ops/api-keys
 * Lists company API keys (metadata + prefix only; never returns hashes or raw secrets).
 */
syncRoutes.get('/ops/api-keys', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAccessOps(principal.role)) {
    return c.json({ error: 'Forbidden: API key management requires owner or admin role' }, 403);
  }

  const db = drizzle(c.env.DB);
  const rows = await db
    .select({
      id: apiKeys.id,
      name: apiKeys.name,
      keyPrefix: apiKeys.keyPrefix,
      scopesJson: apiKeys.scopesJson,
      actingRole: apiKeys.actingRole,
      actingRepCode: apiKeys.actingRepCode,
      lastUsedAt: apiKeys.lastUsedAt,
      revokedAt: apiKeys.revokedAt,
      createdBy: apiKeys.createdBy,
      createdAt: apiKeys.createdAt,
    })
    .from(apiKeys)
    .where(eq(apiKeys.companyId, principal.company_id))
    .orderBy(desc(apiKeys.createdAt));

  return sendGovernedJson(
    c,
    rows.map((r) => ({
      id: r.id,
      name: r.name,
      key_prefix: r.keyPrefix,
      scopes: JSON.parse(r.scopesJson) as string[],
      acting_role: r.actingRole ?? null,
      acting_rep_code: r.actingRepCode ?? null,
      last_used_at: r.lastUsedAt,
      revoked_at: r.revokedAt,
      created_by: r.createdBy,
      created_at: r.createdAt,
    })),
  );
});

/**
 * POST /api/v1/ops/api-keys
 * Creates a scoped API key and returns the raw secret once.
 */
syncRoutes.post('/ops/api-keys', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAccessOps(principal.role)) {
    return c.json({ error: 'Forbidden: API key management requires owner or admin role' }, 403);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = CreateApiKeySchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid API key payload', details: parsed.error.flatten() }, 400);
  }

  const rawKey = `yst_${randomToken()}`;
  const keyPrefix = rawKey.slice(0, 12);
  const keyHash = await sha256Hex(rawKey);
  const id = randomId('key');
  const now = new Date().toISOString();
  const uniqueScopes = [...new Set(parsed.data.scopes)];

  const requestsBusinessDataScope = uniqueScopes.some(
    (s) => s === 'ontology:read' || s === 'ontology:execute' || s === 'read',
  );
  if (requestsBusinessDataScope && !canAuthorOntology(principal.role)) {
    return c.json(
      { error: 'Forbidden: minting ontology data/execution API keys requires owner role' },
      403,
    );
  }

  const actingRole = parsed.data.acting_role ?? null;
  const actingRepCode = actingRole === 'sales_rep' ? (parsed.data.acting_rep_code ?? null) : null;

  const db = drizzle(c.env.DB);
  await db.insert(apiKeys).values({
    id,
    companyId: principal.company_id,
    name: parsed.data.name,
    keyPrefix,
    keyHash,
    scopesJson: JSON.stringify(uniqueScopes),
    actingRole,
    actingRepCode,
    lastUsedAt: null,
    revokedAt: null,
    createdBy: principal.user_id,
    createdAt: now,
  });

  await writeAuditEvent(c.env.DB, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'api_key_created',
    resourceType: 'api_key',
    resourceId: id,
    metadata: {
      name: parsed.data.name,
      key_prefix: keyPrefix,
      scopes: uniqueScopes,
      acting_role: actingRole,
      acting_rep_code: actingRepCode,
    },
  });

  return sendGovernedJson(
    c,
    {
      id,
      name: parsed.data.name,
      key_prefix: keyPrefix,
      scopes: uniqueScopes,
      acting_role: actingRole,
      acting_rep_code: actingRepCode,
      created_at: now,
      api_key: rawKey,
    },
    201,
  );
});

/**
 * DELETE /api/v1/ops/api-keys/:id
 * Revokes a company API key immediately.
 */
syncRoutes.delete('/ops/api-keys/:id', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAccessOps(principal.role)) {
    return c.json({ error: 'Forbidden: API key management requires owner or admin role' }, 403);
  }

  const keyId = c.req.param('id');
  const db = drizzle(c.env.DB);
  const [existing] = await db
    .select()
    .from(apiKeys)
    .where(and(eq(apiKeys.companyId, principal.company_id), eq(apiKeys.id, keyId)))
    .limit(1);

  if (!existing) {
    return c.json({ error: 'API key not found' }, 404);
  }

  const now = new Date().toISOString();
  await db
    .update(apiKeys)
    .set({ revokedAt: now })
    .where(and(eq(apiKeys.companyId, principal.company_id), eq(apiKeys.id, keyId)));

  await writeAuditEvent(c.env.DB, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'api_key_revoked',
    resourceType: 'api_key',
    resourceId: keyId,
    metadata: { name: existing.name, key_prefix: existing.keyPrefix },
  });

  return sendGovernedJson(c, { id: keyId, revoked: true, revoked_at: now });
});

/**
 * POST /api/v1/sync/upload/:run_id/:table
 * Authenticated ERP sync-agent upload into company-scoped R2 DATA_LAKE.
 */
syncRoutes.post('/sync/upload/:run_id/:table', async (c) => {
  const auth = await authenticateApiKey(c, 'sync:write');
  if ('error' in auth) return auth.error;

  const parsedRun = RunIdSchema.safeParse(c.req.param('run_id'));
  if (!parsedRun.success) {
    return c.json({ error: 'Invalid run_id' }, 400);
  }
  const parsedTable = AllowedTableSchema.safeParse(c.req.param('table'));
  if (!parsedTable.success) {
    return c.json({ error: 'Invalid ERP table name' }, 400);
  }
  const parsedFormat = FormatSchema.safeParse(c.req.query('format') ?? 'csv');
  if (!parsedFormat.success) {
    return c.json({ error: 'Invalid format; expected csv or parquet' }, 400);
  }

  if (!c.env.DATA_LAKE) {
    return c.json({ error: 'DATA_LAKE R2 bucket is not configured on this environment' }, 503);
  }

  const bytes = await c.req.arrayBuffer();
  if (bytes.byteLength === 0) {
    return c.json({ error: 'Empty upload body' }, 400);
  }
  if (bytes.byteLength > MAX_UPLOAD_BYTES) {
    return c.json({ error: `Payload exceeds maximum ${MAX_UPLOAD_BYTES} bytes` }, 413);
  }

  const r2Key = `${auth.key.r2Prefix}/raw/${parsedRun.data}/${parsedTable.data}.${parsedFormat.data}`;
  await c.env.DATA_LAKE.put(r2Key, bytes, {
    httpMetadata: {
      contentType: parsedFormat.data === 'csv' ? 'text/csv; charset=utf-8' : 'application/octet-stream',
    },
  });

  await writeAuditEvent(c.env.DB, {
    companyId: auth.key.companyId,
    userId: null,
    role: 'sync_agent',
    eventType: 'sync_table_uploaded',
    resourceType: 'sync_run',
    resourceId: parsedRun.data,
    metadata: {
      api_key_id: auth.key.id,
      table: parsedTable.data,
      format: parsedFormat.data,
      bytes: bytes.byteLength,
      r2_key: r2Key,
    },
  });

  return c.json(
    apiEnvelope(
      {
        uploaded: true,
        run_id: parsedRun.data,
        table: parsedTable.data,
        r2_key: r2Key,
        bytes: bytes.byteLength,
      },
      parsedRun.data,
    ),
    201,
  );
});

/**
 * POST /api/v1/sync/complete/:run_id
 * Marks a sync upload batch complete and triggers pipeline execution for the API key's company.
 */
syncRoutes.post('/sync/complete/:run_id', async (c) => {
  const auth = await authenticateApiKey(c, 'sync:write');
  if ('error' in auth) return auth.error;

  const parsedRun = RunIdSchema.safeParse(c.req.param('run_id'));
  if (!parsedRun.success) {
    return c.json({ error: 'Invalid run_id' }, 400);
  }

  const body = await c.req.json().catch(() => null);
  const parsedBody = CompleteSyncSchema.safeParse(body);
  if (!parsedBody.success) {
    return c.json({ error: 'Invalid sync completion payload', details: parsedBody.error.flatten() }, 400);
  }

  const result = await executeAndPersistPipelineRun(c.env, {
    companyId: auth.key.companyId,
    runId: parsedRun.data,
    asOfDate: parsedBody.data.as_of_date,
    triggeredByUserId: auth.key.id,
    triggeredByRole: 'admin',
  });

  await writeAuditEvent(c.env.DB, {
    companyId: auth.key.companyId,
    userId: null,
    role: 'sync_agent',
    eventType: 'sync_run_completed',
    resourceType: 'sync_run',
    resourceId: parsedRun.data,
    metadata: {
      api_key_id: auth.key.id,
      status: result.status,
      actions_generated: result.generated_actions.length,
    },
  });

  return c.json(
    apiEnvelope(
      {
        run_id: result.run_id,
        status: result.status,
        actions_generated: result.generated_actions.length,
        outcomes_detected: result.detected_outcomes.length,
        error_message: result.error_message,
      },
      result.run_id,
    ),
  );
});
