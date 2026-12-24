import { desc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { Hono } from 'hono';
import { z } from 'zod';
import { apiEnvelope, canAccessOps } from '@yastr/ontology';
import { emailConnections, emailDeliveries } from '../db/schema.js';
import type { AppContextEnv } from '../env.js';
import { encryptSecret, signOAuthState, verifyOAuthState } from '../lib/secrets.js';
import { writeAuditEvent } from '../middleware/audit.js';
import { requireAuth } from '../middleware/auth.js';
import { getPrincipal, sendGovernedJson } from '../middleware/policy.js';
import {
  DailySendLimitError,
  exchangeOAuthCode,
  getOAuthClientCredentials,
  type OAuthProvider,
  sendApprovedEmail,
} from '../services/mailer.js';

const ProviderSchema = z.enum(['graph', 'gmail']);

const TestEmailSchema = z.object({
  to: z.string().trim().email().max(254).optional(),
  contact_name: z.string().trim().min(1).max(120).optional(),
});

const OAUTH_STATE_TTL_SECONDS = 600; // 10 minutes

function buildRedirectUri(envBase: string | undefined, reqUrl: string, provider: OAuthProvider): string {
  const origin = envBase?.trim().replace(/\/+$/, '') || new URL(reqUrl).origin;
  return `${origin}/api/v1/integrations/email/callback/${provider}`;
}

function buildAuthorizeUrl(
  provider: OAuthProvider,
  clientId: string,
  redirectUri: string,
  state: string,
  msTenant?: string,
): string {
  if (provider === 'graph') {
    const tenant = msTenant?.trim() || 'common';
    const params = new URLSearchParams({
      client_id: clientId,
      response_type: 'code',
      redirect_uri: redirectUri,
      response_mode: 'query',
      scope: 'offline_access Mail.Send User.Read',
      state,
    });
    return `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/authorize?${params.toString()}`;
  }

  const params = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: redirectUri,
    access_type: 'offline',
    prompt: 'consent',
    scope: 'https://www.googleapis.com/auth/gmail.send',
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

export const integrationRoutes = new Hono<AppContextEnv>();

/**
 * GET /api/v1/integrations/email
 * Returns current company email connection metadata (no secrets) and recent delivery attempts.
 */
integrationRoutes.get('/integrations/email', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAccessOps(principal.role)) {
    return c.json({ error: 'Forbidden: viewing email integrations requires owner or admin role' }, 403);
  }

  const db = drizzle(c.env.DB);
  const [connRows, deliveries] = await Promise.all([
    db
      .select()
      .from(emailConnections)
      .where(eq(emailConnections.companyId, principal.company_id))
      .limit(1),
    db
      .select()
      .from(emailDeliveries)
      .where(eq(emailDeliveries.companyId, principal.company_id))
      .orderBy(desc(emailDeliveries.createdAt))
      .limit(10),
  ]);

  const conn = connRows[0] ?? null;

  const hasEncKey = Boolean(c.env.TOKEN_ENCRYPTION_KEY && c.env.TOKEN_ENCRYPTION_KEY.length >= 16);
  const checkProviderConfigured = (p: OAuthProvider) => {
    if (!hasEncKey) return false;
    try {
      getOAuthClientCredentials(c.env, p);
      return true;
    } catch {
      return false;
    }
  };

  return sendGovernedJson(c, {
    providers_readiness: {
      graph: {
        oauth_configured: checkProviderConfigured('graph'),
        redirect_uri: buildRedirectUri(c.env.OAUTH_REDIRECT_BASE_URL, c.req.url, 'graph'),
      },
      gmail: {
        oauth_configured: checkProviderConfigured('gmail'),
        redirect_uri: buildRedirectUri(c.env.OAUTH_REDIRECT_BASE_URL, c.req.url, 'gmail'),
      },
    },
    connection: conn
      ? {
          provider: conn.provider,
          from_email: conn.fromEmail,
          account_label: conn.accountLabel,
          status: conn.status,
          last_error: conn.lastError,
          token_expires_at: conn.tokenExpiresAt,
          has_refresh_token: Boolean(conn.encryptedRefreshToken),
          updated_at: conn.updatedAt,
        }
      : {
          provider: 'dry_run',
          from_email: c.env.EMAIL_FROM ?? null,
          account_label: 'Default Dry Run',
          status: 'connected',
          last_error: null,
          token_expires_at: null,
          has_refresh_token: false,
          updated_at: null,
        },
    recent_deliveries: deliveries.map((d) => ({
      id: d.id,
      action_id: d.actionId,
      provider: d.provider,
      recipient: d.recipient,
      status: d.status,
      provider_message_id: d.providerMessageId,
      error_message: d.errorMessage,
      attempt_number: d.attemptNumber,
      created_at: d.createdAt,
    })),
  });
});

/**
 * POST /api/v1/integrations/email/connect/:provider
 * Generates a signed CSRF state and OAuth 2.0 authorization URL for Microsoft Graph or Gmail.
 */
integrationRoutes.post('/integrations/email/connect/:provider', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAccessOps(principal.role)) {
    return c.json({ error: 'Forbidden: connecting email requires owner or admin role' }, 403);
  }

  const parsedProvider = ProviderSchema.safeParse(c.req.param('provider'));
  if (!parsedProvider.success) {
    return c.json({ error: 'Invalid provider; expected graph or gmail' }, 400);
  }
  const provider = parsedProvider.data;

  const encryptionKey = c.env.TOKEN_ENCRYPTION_KEY;
  if (!encryptionKey || encryptionKey.length < 16) {
    return c.json({ error: 'TOKEN_ENCRYPTION_KEY is not configured on the server' }, 503);
  }

  let clientId: string;
  try {
    clientId = getOAuthClientCredentials(c.env, provider).clientId;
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

  const authorizeUrl = buildAuthorizeUrl(provider, clientId, redirectUri, state, c.env.MS_OAUTH_TENANT_ID);

  return sendGovernedJson(c, {
    provider,
    authorize_url: authorizeUrl,
    redirect_uri: redirectUri,
    state,
  });
});

/**
 * GET /api/v1/integrations/email/callback/:provider
 * Validates signed OAuth state, exchanges authorization code for tokens, encrypts with AES-GCM,
 * and stores the per-tenant connection in D1.
 */
integrationRoutes.get('/integrations/email/callback/:provider', async (c) => {
  const parsedProvider = ProviderSchema.safeParse(c.req.param('provider'));
  if (!parsedProvider.success) {
    return c.json({ error: 'Invalid provider' }, 400);
  }
  const provider = parsedProvider.data;

  const code = c.req.query('code')?.trim();
  const state = c.req.query('state')?.trim();
  const fromEmail = c.req.query('from_email')?.trim() || null;

  if (!code || !state) {
    return c.json({ error: 'Missing OAuth code or state parameter' }, 400);
  }

  const encryptionKey = c.env.TOKEN_ENCRYPTION_KEY;
  if (!encryptionKey || encryptionKey.length < 16) {
    return c.json({ error: 'TOKEN_ENCRYPTION_KEY is not configured' }, 503);
  }

  const statePayload = await verifyOAuthState(state, encryptionKey);
  if (!statePayload || statePayload.provider !== provider) {
    return c.json({ error: 'Invalid or expired OAuth state' }, 400);
  }

  const redirectUri = buildRedirectUri(c.env.OAUTH_REDIRECT_BASE_URL, c.req.url, provider);
  let tokens;
  try {
    tokens = await exchangeOAuthCode(c.env, provider, code, redirectUri);
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : 'OAuth exchange failed' }, 502);
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAt =
    typeof tokens.expires_in === 'number' && tokens.expires_in > 0
      ? new Date(now.getTime() + tokens.expires_in * 1000).toISOString()
      : null;

  const encAccess = await encryptSecret(tokens.access_token, encryptionKey);
  const encRefresh = tokens.refresh_token
    ? await encryptSecret(tokens.refresh_token, encryptionKey)
    : null;

  await c.env.DB.prepare(
    `INSERT INTO email_connections
     (company_id, provider, from_email, account_label, encrypted_access_token, encrypted_refresh_token, token_expires_at, status, last_error, updated_by, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'connected', NULL, ?8, ?9)
     ON CONFLICT(company_id) DO UPDATE SET
       provider = excluded.provider,
       from_email = COALESCE(excluded.from_email, email_connections.from_email),
       account_label = excluded.account_label,
       encrypted_access_token = excluded.encrypted_access_token,
       encrypted_refresh_token = COALESCE(excluded.encrypted_refresh_token, email_connections.encrypted_refresh_token),
       token_expires_at = excluded.token_expires_at,
       status = 'connected',
       last_error = NULL,
       updated_by = excluded.updated_by,
       updated_at = excluded.updated_at`,
  )
    .bind(
      statePayload.company_id,
      provider,
      fromEmail,
      provider === 'graph' ? 'Microsoft 365 (Graph)' : 'Google Workspace (Gmail)',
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
    eventType: 'email_integration_connected',
    resourceType: 'email_connection',
    resourceId: provider,
    metadata: { has_refresh_token: Boolean(encRefresh), token_expires_at: expiresAt },
  });

  return c.json(
    apiEnvelope(
      {
        connected: true,
        provider,
        status: 'connected',
        token_expires_at: expiresAt,
      },
      null,
    ),
  );
});

/**
 * POST /api/v1/integrations/email/test
 * Sends a test email using the company's active email connection.
 */
integrationRoutes.post('/integrations/email/test', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAccessOps(principal.role)) {
    return c.json({ error: 'Forbidden: testing email requires owner or admin role' }, 403);
  }

  const body = await c.req.json().catch(() => ({}));
  const parsed = TestEmailSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid test email payload', details: parsed.error.flatten() }, 400);
  }

  const recipient = parsed.data.to ?? principal.email;
  const contactName = parsed.data.contact_name ?? principal.name;

  try {
    const result = await sendApprovedEmail(c.env, principal.company_id, {
      to: recipient,
      contact_name: contactName,
      subject: 'yastr — Email Integration Test',
      body: `Hi ${contactName},\n\nThis is a test email confirming your yastr workspace email integration is working.\n\nBest regards,\nyastr`,
    });
    return sendGovernedJson(c, { delivered: true, delivery: result });
  } catch (err) {
    if (err instanceof DailySendLimitError) {
      return c.json({ error: err.message }, 429);
    }
    return c.json({ error: err instanceof Error ? err.message : 'Test email failed' }, 502);
  }
});

/**
 * DELETE /api/v1/integrations/email
 * Disconnects the company's OAuth email integration and wipes stored encrypted tokens.
 */
integrationRoutes.delete('/integrations/email', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAccessOps(principal.role)) {
    return c.json({ error: 'Forbidden: disconnecting email requires owner or admin role' }, 403);
  }

  const nowIso = new Date().toISOString();
  await c.env.DB.prepare(
    `UPDATE email_connections
     SET provider = 'dry_run',
         encrypted_access_token = NULL,
         encrypted_refresh_token = NULL,
         token_expires_at = NULL,
         status = 'disconnected',
         last_error = NULL,
         updated_by = ?1,
         updated_at = ?2
     WHERE company_id = ?3`,
  )
    .bind(principal.user_id, nowIso, principal.company_id)
    .run();

  await writeAuditEvent(c.env.DB, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'email_integration_disconnected',
    resourceType: 'email_connection',
    resourceId: principal.company_id,
  });

  return sendGovernedJson(c, { disconnected: true });
});
