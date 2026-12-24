import { and, desc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { Hono } from 'hono';
import { z } from 'zod';
import { apiEnvelope, canAccessOps, IsoDateSchema } from '@yastr/ontology';
import { accountingConnections, accountingSyncRuns } from '../db/schema.js';
import type { AppContextEnv } from '../env.js';
import { encryptSecret, signOAuthState, verifyOAuthState } from '../lib/secrets.js';
import { writeAuditEvent } from '../middleware/audit.js';
import { requireAuth } from '../middleware/auth.js';
import { getPrincipal, sendGovernedJson } from '../middleware/policy.js';
import {
  type AccountingProvider,
  buildAccountingAuthorizeUrl,
  exchangeAccountingCode,
  getAccountingOAuthCredentials,
  syncAccountingConnection,
} from '../services/accounting-sync.js';

const AccountingProviderSchema = z.enum(['xero', 'quickbooks', 'sage']);
const ALL_PROVIDERS: readonly AccountingProvider[] = ['xero', 'quickbooks', 'sage'];

const ToggleSyncSchema = z.object({
  sync_enabled: z.boolean(),
});

const TriggerSyncSchema = z.object({
  as_of_date: IsoDateSchema.optional(),
});

const OAUTH_STATE_TTL_SECONDS = 600;

function buildRedirectUri(
  envBase: string | undefined,
  reqUrl: string,
  provider: AccountingProvider,
): string {
  const origin = envBase?.trim().replace(/\/+$/, '') || new URL(reqUrl).origin;
  return `${origin}/api/v1/integrations/accounting/callback/${provider}`;
}

export const accountingRoutes = new Hono<AppContextEnv>();

/**
 * GET /api/v1/integrations/accounting
 * Lists connection metadata for Xero, QuickBooks Online, and Sage (never raw tokens)
 * plus recent sync runs.
 */
accountingRoutes.get('/integrations/accounting', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAccessOps(principal.role)) {
    return c.json({ error: 'Forbidden: viewing accounting integrations requires owner or admin role' }, 403);
  }

  const db = drizzle(c.env.DB);
  const [connRows, runRows] = await Promise.all([
    db
      .select()
      .from(accountingConnections)
      .where(eq(accountingConnections.companyId, principal.company_id)),
    db
      .select()
      .from(accountingSyncRuns)
      .where(eq(accountingSyncRuns.companyId, principal.company_id))
      .orderBy(desc(accountingSyncRuns.startedAt))
      .limit(15),
  ]);

  const byProvider = new Map(connRows.map((r) => [r.provider, r]));

  return sendGovernedJson(c, {
    connections: ALL_PROVIDERS.map((provider) => {
      const row = byProvider.get(provider);
      let oauthConfigured = false;
      try {
        if (c.env.TOKEN_ENCRYPTION_KEY && c.env.TOKEN_ENCRYPTION_KEY.length >= 16) {
          getAccountingOAuthCredentials(c.env, provider);
          oauthConfigured = true;
        }
      } catch {
        oauthConfigured = false;
      }
      return {
        provider,
        status: row?.status ?? 'disconnected',
        oauth_configured: oauthConfigured,
        redirect_uri: buildRedirectUri(c.env.OAUTH_REDIRECT_BASE_URL, c.req.url, provider),
        tenant_id: row?.tenantId ?? null,
        tenant_name: row?.tenantName ?? null,
        sync_enabled: row ? row.syncEnabled : true,
        last_sync_at: row?.lastSyncAt ?? null,
        last_error: row?.lastError ?? null,
        token_expires_at: row?.tokenExpiresAt ?? null,
        has_refresh_token: Boolean(row?.encryptedRefreshToken),
        updated_at: row?.updatedAt ?? null,
      };
    }),
    recent_runs: runRows.map((r) => ({
      id: r.id,
      provider: r.provider,
      trigger: r.trigger,
      status: r.status,
      customers_synced: r.customersSynced,
      invoices_synced: r.invoicesSynced,
      payments_synced: r.paymentsSynced,
      outcomes_recovered: r.outcomesRecovered,
      error_message: r.errorMessage,
      started_at: r.startedAt,
      finished_at: r.finishedAt,
    })),
  });
});

/**
 * POST /api/v1/integrations/accounting/connect/:provider
 * Generates signed CSRF state and OAuth 2.0 authorization URL for Xero, QuickBooks, or Sage.
 */
accountingRoutes.post('/integrations/accounting/connect/:provider', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAccessOps(principal.role)) {
    return c.json({ error: 'Forbidden: connecting accounting requires owner or admin role' }, 403);
  }

  const parsedProvider = AccountingProviderSchema.safeParse(c.req.param('provider'));
  if (!parsedProvider.success) {
    return c.json({ error: 'Invalid provider; expected xero, quickbooks, or sage' }, 400);
  }
  const provider = parsedProvider.data;

  const encryptionKey = c.env.TOKEN_ENCRYPTION_KEY;
  if (!encryptionKey || encryptionKey.length < 16) {
    return c.json({ error: 'TOKEN_ENCRYPTION_KEY is not configured on the server' }, 503);
  }

  let clientId: string;
  try {
    clientId = getAccountingOAuthCredentials(c.env, provider).clientId;
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : 'OAuth provider not configured' }, 503);
  }

  const redirectUri = buildRedirectUri(c.env.OAUTH_REDIRECT_BASE_URL, c.req.url, provider);
  const state = await signOAuthState(
    {
      company_id: principal.company_id,
      user_id: principal.user_id,
      provider,
      exp: Math.floor(Date.now() / 1000) + OAUTH_STATE_TTL_SECONDS,
    },
    encryptionKey,
  );

  const authorizeUrl = buildAccountingAuthorizeUrl(provider, clientId, redirectUri, state);

  return sendGovernedJson(c, {
    provider,
    authorize_url: authorizeUrl,
    redirect_uri: redirectUri,
    state,
  });
});

/**
 * GET /api/v1/integrations/accounting/callback/:provider
 * Validates signed state, exchanges authorization code for tokens, encrypts with AES-GCM,
 * and stores the per-tenant accounting connection in D1.
 */
accountingRoutes.get('/integrations/accounting/callback/:provider', async (c) => {
  const parsedProvider = AccountingProviderSchema.safeParse(c.req.param('provider'));
  if (!parsedProvider.success) {
    return c.json({ error: 'Invalid provider' }, 400);
  }
  const provider = parsedProvider.data;

  const code = c.req.query('code')?.trim();
  const state = c.req.query('state')?.trim();
  const realmIdQuery = c.req.query('realmId')?.trim() || null; // QuickBooks sends realmId on callback

  if (!code || !state) {
    return c.json({ error: 'Missing OAuth code or state parameter' }, 400);
  }

  const encryptionKey = c.env.TOKEN_ENCRYPTION_KEY;
  if (!encryptionKey || encryptionKey.length < 16) {
    return c.json({ error: 'TOKEN_ENCRYPTION_KEY is not configured on the server' }, 503);
  }

  const statePayload = await verifyOAuthState(state, encryptionKey);
  if (!statePayload || statePayload.provider !== provider) {
    return c.json({ error: 'Invalid or expired OAuth state' }, 400);
  }

  const redirectUri = buildRedirectUri(c.env.OAUTH_REDIRECT_BASE_URL, c.req.url, provider);
  let tokens;
  try {
    tokens = await exchangeAccountingCode(c.env, provider, code, redirectUri);
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : 'OAuth exchange failed' }, 502);
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAt =
    typeof tokens.expires_in === 'number' && tokens.expires_in > 0
      ? new Date(now.getTime() + tokens.expires_in * 1000).toISOString()
      : null;

  const tenantId = tokens.tenant_id ?? realmIdQuery;
  const tenantName =
    tokens.tenant_name ??
    (provider === 'quickbooks' && realmIdQuery
      ? `QuickBooks Realm ${realmIdQuery}`
      : provider === 'sage'
        ? 'Sage Business Cloud'
        : null);

  const encAccess = await encryptSecret(tokens.access_token, encryptionKey);
  const encRefresh = tokens.refresh_token
    ? await encryptSecret(tokens.refresh_token, encryptionKey)
    : null;

  await c.env.DB.prepare(
    `INSERT INTO accounting_connections
     (company_id, provider, tenant_id, tenant_name, encrypted_access_token, encrypted_refresh_token, token_expires_at, status, sync_enabled, last_sync_at, last_sync_cursor, last_error, updated_by, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'connected', 1, NULL, NULL, NULL, ?8, ?9)
     ON CONFLICT(company_id, provider) DO UPDATE SET
       tenant_id = COALESCE(excluded.tenant_id, accounting_connections.tenant_id),
       tenant_name = COALESCE(excluded.tenant_name, accounting_connections.tenant_name),
       encrypted_access_token = excluded.encrypted_access_token,
       encrypted_refresh_token = COALESCE(excluded.encrypted_refresh_token, accounting_connections.encrypted_refresh_token),
       token_expires_at = excluded.token_expires_at,
       status = 'connected',
       last_error = NULL,
       updated_by = excluded.updated_by,
       updated_at = excluded.updated_at`,
  )
    .bind(
      statePayload.company_id,
      provider,
      tenantId,
      tenantName,
      encAccess,
      encRefresh,
      expiresAt,
      statePayload.user_id,
      nowIso,
    )
    .run();

  await writeAuditEvent(c.env.DB, {
    companyId: statePayload.company_id,
    userId: statePayload.user_id,
    role: 'owner',
    eventType: 'accounting_integration_connected',
    resourceType: 'accounting_connection',
    resourceId: provider,
    metadata: { tenant_id: tenantId, tenant_name: tenantName, has_refresh_token: Boolean(encRefresh) },
  });

  return c.json(
    apiEnvelope(
      {
        connected: true,
        provider,
        tenant_id: tenantId,
        tenant_name: tenantName,
        token_expires_at: expiresAt,
      },
      null,
    ),
  );
});

/**
 * POST /api/v1/integrations/accounting/:provider/sync
 * Runs an immediate live pull of customers, invoices, and payments into the native CRM/ledger.
 */
accountingRoutes.post('/integrations/accounting/:provider/sync', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAccessOps(principal.role)) {
    return c.json({ error: 'Forbidden: triggering accounting sync requires owner or admin role' }, 403);
  }

  const parsedProvider = AccountingProviderSchema.safeParse(c.req.param('provider'));
  if (!parsedProvider.success) {
    return c.json({ error: 'Invalid provider' }, 400);
  }
  const provider = parsedProvider.data;

  const body = await c.req.json().catch(() => ({}));
  const parsedBody = TriggerSyncSchema.safeParse(body);
  if (!parsedBody.success) {
    return c.json({ error: 'Invalid sync trigger payload' }, 400);
  }

  let result;
  try {
    result = await syncAccountingConnection(
      c.env,
      principal.company_id,
      provider,
      'manual',
      parsedBody.data.as_of_date,
    );
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : 'Accounting sync failed' }, 400);
  }

  await writeAuditEvent(c.env.DB, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'accounting_sync_triggered',
    resourceType: 'accounting_connection',
    resourceId: provider,
    metadata: {
      run_id: result.run_id,
      status: result.status,
      customers_synced: result.customers_synced,
      invoices_synced: result.invoices_synced,
      payments_synced: result.payments_synced,
      outcomes_recovered: result.outcomes_recovered,
    },
  });

  if (result.status !== 'succeeded') {
    return c.json({ error: result.error_message ?? 'Accounting sync failed', data: result }, 502);
  }
  return sendGovernedJson(c, result, 200);
});

/**
 * PATCH /api/v1/integrations/accounting/:provider
 * Enables or pauses automatic scheduled Cron sync for a connected provider.
 */
accountingRoutes.patch('/integrations/accounting/:provider', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAccessOps(principal.role)) {
    return c.json({ error: 'Forbidden: updating accounting settings requires owner or admin role' }, 403);
  }

  const parsedProvider = AccountingProviderSchema.safeParse(c.req.param('provider'));
  if (!parsedProvider.success) {
    return c.json({ error: 'Invalid provider' }, 400);
  }
  const provider = parsedProvider.data;

  const body = await c.req.json().catch(() => null);
  const parsed = ToggleSyncSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid payload; expected { sync_enabled: boolean }' }, 400);
  }

  const db = drizzle(c.env.DB);
  const [existing] = await db
    .select()
    .from(accountingConnections)
    .where(
      and(
        eq(accountingConnections.companyId, principal.company_id),
        eq(accountingConnections.provider, provider),
      ),
    )
    .limit(1);

  if (!existing) {
    return c.json({ error: `${provider} is not connected` }, 404);
  }

  await db
    .update(accountingConnections)
    .set({
      syncEnabled: parsed.data.sync_enabled,
      updatedBy: principal.user_id,
      updatedAt: new Date().toISOString(),
    })
    .where(
      and(
        eq(accountingConnections.companyId, principal.company_id),
        eq(accountingConnections.provider, provider),
      ),
    );

  return sendGovernedJson(c, { provider, sync_enabled: parsed.data.sync_enabled });
});

/**
 * DELETE /api/v1/integrations/accounting/:provider
 * Disconnects the accounting provider and wipes stored encrypted OAuth tokens.
 */
accountingRoutes.delete('/integrations/accounting/:provider', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAccessOps(principal.role)) {
    return c.json({ error: 'Forbidden: disconnecting accounting requires owner or admin role' }, 403);
  }

  const parsedProvider = AccountingProviderSchema.safeParse(c.req.param('provider'));
  if (!parsedProvider.success) {
    return c.json({ error: 'Invalid provider' }, 400);
  }
  const provider = parsedProvider.data;

  await c.env.DB.prepare(
    `UPDATE accounting_connections
     SET encrypted_access_token = NULL,
         encrypted_refresh_token = NULL,
         token_expires_at = NULL,
         status = 'disconnected',
         sync_enabled = 0,
         last_error = NULL,
         updated_by = ?1,
         updated_at = ?2
     WHERE company_id = ?3 AND provider = ?4`,
  )
    .bind(principal.user_id, new Date().toISOString(), principal.company_id, provider)
    .run();

  await writeAuditEvent(c.env.DB, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'accounting_integration_disconnected',
    resourceType: 'accounting_connection',
    resourceId: provider,
  });

  return sendGovernedJson(c, { provider, disconnected: true });
});
