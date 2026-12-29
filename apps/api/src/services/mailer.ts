import { and, count, eq, gte } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import type { EmailDraft } from '@yastr/ontology';
import { companies, emailConnections, emailDeliveries } from '../db/schema.js';
import type { Env } from '../env.js';
import { randomId } from '../lib/crypto.js';
import { decryptSecret, encryptSecret } from '../lib/secrets.js';

export type DeliveryMode = 'dry_run' | 'graph' | 'gmail';
export type OAuthProvider = 'graph' | 'gmail';

export interface EmailSendResult {
  delivery_mode: DeliveryMode;
  message_id: string;
  sent_at: string;
  to: string;
  subject: string;
}

export interface EmailSendOptions {
  actionId?: string;
  decisionId?: string;
  attemptNumber?: number;
}

export class DailySendLimitError extends Error {
  constructor(
    public readonly sentToday: number,
    public readonly limit: number,
  ) {
    super(`Daily email send limit reached (${sentToday}/${limit})`);
    this.name = 'DailySendLimitError';
  }
}

function resolveMode(raw?: string): DeliveryMode {
  if (raw === 'graph' || raw === 'gmail' || raw === 'dry_run') {
    return raw;
  }
  return 'dry_run';
}

function getFetcher(env: Env): (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> {
  if (env.OAUTH_FETCH) {
    return (input, init) => env.OAUTH_FETCH!.fetch(input, init);
  }
  return (input, init) => fetch(input, init);
}

function base64UrlEncode(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (const b of bytes) {
    binary += String.fromCharCode(b);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function getOAuthTokenEndpoint(env: Env, provider: OAuthProvider): string {
  if (provider === 'graph') {
    const tenant = env.MS_OAUTH_TENANT_ID?.trim() || 'common';
    return `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`;
  }
  return 'https://oauth2.googleapis.com/token';
}

export function getOAuthClientCredentials(
  env: Env,
  provider: OAuthProvider,
): { clientId: string; clientSecret: string } {
  if (provider === 'graph') {
    const clientId = env.MS_OAUTH_CLIENT_ID?.trim() ?? '';
    const clientSecret = env.MS_OAUTH_CLIENT_SECRET?.trim() ?? '';
    if (!clientId || !clientSecret) {
      throw new Error('MS_OAUTH_CLIENT_ID and MS_OAUTH_CLIENT_SECRET are required for Microsoft Graph OAuth');
    }
    return { clientId, clientSecret };
  }
  const clientId = env.GOOGLE_OAUTH_CLIENT_ID?.trim() ?? '';
  const clientSecret = env.GOOGLE_OAUTH_CLIENT_SECRET?.trim() ?? '';
  if (!clientId || !clientSecret) {
    throw new Error('GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET are required for Gmail OAuth');
  }
  return { clientId, clientSecret };
}

export interface OAuthTokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
}

/**
 * Exchanges an OAuth authorization code for access + refresh tokens.
 */
export async function exchangeOAuthCode(
  env: Env,
  provider: OAuthProvider,
  code: string,
  redirectUri: string,
): Promise<OAuthTokenResponse> {
  const { clientId, clientSecret } = getOAuthClientCredentials(env, provider);
  const fetcher = getFetcher(env);
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: clientId,
    client_secret: clientSecret,
    code,
    redirect_uri: redirectUri,
  });

  const res = await fetcher(getOAuthTokenEndpoint(env, provider), {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`OAuth code exchange failed (${provider} ${res.status}): ${text.slice(0, 300)}`);
  }
  const json = (await res.json()) as Partial<OAuthTokenResponse>;
  if (!json.access_token) {
    throw new Error(`OAuth code exchange (${provider}) did not return an access_token`);
  }
  return {
    access_token: json.access_token,
    refresh_token: json.refresh_token,
    expires_in: json.expires_in,
  };
}

async function refreshTenantAccessToken(
  env: Env,
  companyId: string,
  provider: OAuthProvider,
  encryptedRefreshToken: string,
): Promise<{ accessToken: string; expiresAt: string | null }> {
  const encryptionKey = env.TOKEN_ENCRYPTION_KEY;
  if (!encryptionKey) {
    throw new Error('TOKEN_ENCRYPTION_KEY secret is required to refresh encrypted OAuth tokens');
  }

  const refreshToken = await decryptSecret(encryptedRefreshToken, encryptionKey);
  const { clientId, clientSecret } = getOAuthClientCredentials(env, provider);
  const fetcher = getFetcher(env);

  const form = new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
  });

  const res = await fetcher(getOAuthTokenEndpoint(env, provider), {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    const msg = `OAuth token refresh failed (${provider} ${res.status}): ${errText.slice(0, 300)}`;
    await drizzle(env.DB)
      .update(emailConnections)
      .set({ status: 'error', lastError: msg, updatedAt: new Date().toISOString() })
      .where(eq(emailConnections.companyId, companyId));
    throw new Error(msg);
  }

  const payload = (await res.json()) as Partial<OAuthTokenResponse>;
  if (!payload.access_token) {
    throw new Error(`OAuth refresh (${provider}) did not return an access_token`);
  }

  const now = new Date();
  const expiresAt =
    typeof payload.expires_in === 'number' && payload.expires_in > 0
      ? new Date(now.getTime() + payload.expires_in * 1000).toISOString()
      : null;

  const nextEncAccess = await encryptSecret(payload.access_token, encryptionKey);
  const nextEncRefresh = payload.refresh_token
    ? await encryptSecret(payload.refresh_token, encryptionKey)
    : encryptedRefreshToken;

  await drizzle(env.DB)
    .update(emailConnections)
    .set({
      encryptedAccessToken: nextEncAccess,
      encryptedRefreshToken: nextEncRefresh,
      tokenExpiresAt: expiresAt,
      status: 'connected',
      lastError: null,
      updatedAt: now.toISOString(),
    })
    .where(eq(emailConnections.companyId, companyId));

  return { accessToken: payload.access_token, expiresAt };
}

async function recordDeliveryLog(
  env: Env,
  params: {
    companyId: string;
    actionId?: string;
    decisionId?: string;
    provider: DeliveryMode;
    recipient: string;
    status: 'sent' | 'failed' | 'rate_limited';
    providerMessageId?: string | null;
    errorMessage?: string | null;
    attemptNumber?: number;
    createdAt: string;
  },
): Promise<void> {
  try {
    await drizzle(env.DB).insert(emailDeliveries).values({
      id: randomId('del'),
      companyId: params.companyId,
      actionId: params.actionId ?? null,
      decisionId: params.decisionId ?? null,
      provider: params.provider,
      recipient: params.recipient,
      status: params.status,
      providerMessageId: params.providerMessageId ?? null,
      errorMessage: params.errorMessage ? params.errorMessage.slice(0, 500) : null,
      attemptNumber: params.attemptNumber ?? 1,
      createdAt: params.createdAt,
    });
  } catch (err) {
    console.error('Failed to persist email_deliveries log:', err);
  }
}

/**
 * Checks per-company daily send cap (from companies.daily_email_limit / DAILY_EMAIL_LIMIT)
 * before sending any external email.
 */
export async function assertUnderDailySendLimit(env: Env, companyId: string): Promise<void> {
  const db = drizzle(env.DB);
  const [company] = await db
    .select({ dailyEmailLimit: companies.dailyEmailLimit })
    .from(companies)
    .where(eq(companies.id, companyId))
    .limit(1);

  const envFallback = Number.parseInt(env.DAILY_EMAIL_LIMIT ?? '50', 10);
  const limit = company?.dailyEmailLimit ?? (Number.isFinite(envFallback) ? envFallback : 50);

  const startOfUtcDay = `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`;
  // Count actual delivered outreach across ALL channels (manual approvals, scheduled sends,
  // Tier-2 bounded auto-pilot, and test sends) from email_deliveries as the single source of truth.
  const [sentRow] = await db
    .select({ value: count() })
    .from(emailDeliveries)
    .where(
      and(
        eq(emailDeliveries.companyId, companyId),
        eq(emailDeliveries.status, 'sent'),
        gte(emailDeliveries.createdAt, startOfUtcDay),
      ),
    );

  const sentToday = sentRow?.value ?? 0;
  if (sentToday >= limit) {
    throw new DailySendLimitError(sentToday, limit);
  }
}

async function resolveTenantCredentials(
  env: Env,
  companyId: string,
): Promise<{ mode: DeliveryMode; accessToken?: string; fromEmail?: string }> {
  const db = drizzle(env.DB);
  const [conn] = await db
    .select()
    .from(emailConnections)
    .where(eq(emailConnections.companyId, companyId))
    .limit(1);

  if (conn && conn.status !== 'disconnected') {
    if (conn.provider === 'dry_run') {
      return { mode: 'dry_run', fromEmail: conn.fromEmail ?? env.EMAIL_FROM };
    }

    const encryptionKey = env.TOKEN_ENCRYPTION_KEY;
    if (!encryptionKey) {
      throw new Error('TOKEN_ENCRYPTION_KEY secret is required to use per-tenant OAuth email connections');
    }

    const nowPlusSkewIso = new Date(Date.now() + 60_000).toISOString();
    const isExpired = Boolean(conn.tokenExpiresAt && conn.tokenExpiresAt <= nowPlusSkewIso);

    if ((isExpired || !conn.encryptedAccessToken) && conn.encryptedRefreshToken) {
      const refreshed = await refreshTenantAccessToken(
        env,
        companyId,
        conn.provider,
        conn.encryptedRefreshToken,
      );
      return {
        mode: conn.provider,
        accessToken: refreshed.accessToken,
        fromEmail: conn.fromEmail ?? env.EMAIL_FROM,
      };
    }

    if (!conn.encryptedAccessToken) {
      throw new Error(`Email connection (${conn.provider}) is missing an access token`);
    }

    const accessToken = await decryptSecret(conn.encryptedAccessToken, encryptionKey);
    return {
      mode: conn.provider,
      accessToken,
      fromEmail: conn.fromEmail ?? env.EMAIL_FROM,
    };
  }

  // Fallback to legacy Worker-level EMAIL_MODE env vars
  const mode = resolveMode(env.EMAIL_MODE);
  if (mode === 'graph') {
    return { mode, accessToken: env.MS_GRAPH_ACCESS_TOKEN, fromEmail: env.EMAIL_FROM };
  }
  if (mode === 'gmail') {
    return { mode, accessToken: env.GMAIL_ACCESS_TOKEN, fromEmail: env.EMAIL_FROM };
  }
  return { mode: 'dry_run', fromEmail: env.EMAIL_FROM };
}

/**
 * Controlled external effect: sends human-approved email draft via per-tenant OAuth
 * (Microsoft Graph / Gmail) or dry-run, with daily limit enforcement and delivery logging.
 */
export async function sendApprovedEmail(
  env: Env,
  companyId: string,
  draft: EmailDraft,
  opts: EmailSendOptions = {},
): Promise<EmailSendResult> {
  const sentAt = new Date().toISOString();

  try {
    await assertUnderDailySendLimit(env, companyId);
  } catch (err) {
    if (err instanceof DailySendLimitError) {
      await recordDeliveryLog(env, {
        companyId,
        actionId: opts.actionId,
        decisionId: opts.decisionId,
        provider: resolveMode(env.EMAIL_MODE),
        recipient: draft.to,
        status: 'rate_limited',
        errorMessage: err.message,
        attemptNumber: opts.attemptNumber,
        createdAt: sentAt,
      });
    }
    throw err;
  }

  let resolved: { mode: DeliveryMode; accessToken?: string; fromEmail?: string };
  try {
    resolved = await resolveTenantCredentials(env, companyId);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await recordDeliveryLog(env, {
      companyId,
      actionId: opts.actionId,
      decisionId: opts.decisionId,
      provider: resolveMode(env.EMAIL_MODE),
      recipient: draft.to,
      status: 'failed',
      errorMessage: msg,
      attemptNumber: opts.attemptNumber,
      createdAt: sentAt,
    });
    throw err;
  }

  const { mode, accessToken, fromEmail } = resolved;

  if (mode === 'dry_run') {
    const messageId = randomId('dryrun_msg');
    await recordDeliveryLog(env, {
      companyId,
      actionId: opts.actionId,
      decisionId: opts.decisionId,
      provider: 'dry_run',
      recipient: draft.to,
      status: 'sent',
      providerMessageId: messageId,
      attemptNumber: opts.attemptNumber,
      createdAt: sentAt,
    });
    return {
      delivery_mode: 'dry_run',
      message_id: messageId,
      sent_at: sentAt,
      to: draft.to,
      subject: draft.subject,
    };
  }

  const fetcher = getFetcher(env);

  if (mode === 'graph') {
    if (!accessToken) {
      const msg = 'Microsoft Graph access token is missing';
      await recordDeliveryLog(env, {
        companyId,
        actionId: opts.actionId,
        decisionId: opts.decisionId,
        provider: 'graph',
        recipient: draft.to,
        status: 'failed',
        errorMessage: msg,
        attemptNumber: opts.attemptNumber,
        createdAt: sentAt,
      });
      throw new Error(msg);
    }

    const res = await fetcher('https://graph.microsoft.com/v1.0/me/sendMail', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${accessToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        message: {
          subject: draft.subject,
          body: { contentType: 'Text', content: draft.body },
          toRecipients: [{ emailAddress: { address: draft.to, name: draft.contact_name } }],
        },
        saveToSentItems: true,
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const msg = `Microsoft Graph sendMail failed (${res.status}): ${errText.slice(0, 300)}`;
      if (res.status === 401 || res.status === 403) {
        await drizzle(env.DB)
          .update(emailConnections)
          .set({ status: 'error', lastError: msg, updatedAt: sentAt })
          .where(eq(emailConnections.companyId, companyId));
      }
      await recordDeliveryLog(env, {
        companyId,
        actionId: opts.actionId,
        decisionId: opts.decisionId,
        provider: 'graph',
        recipient: draft.to,
        status: 'failed',
        errorMessage: msg,
        attemptNumber: opts.attemptNumber,
        createdAt: sentAt,
      });
      throw new Error(msg);
    }

    const messageId = res.headers.get('request-id') ?? randomId('graph_msg');
    await recordDeliveryLog(env, {
      companyId,
      actionId: opts.actionId,
      decisionId: opts.decisionId,
      provider: 'graph',
      recipient: draft.to,
      status: 'sent',
      providerMessageId: messageId,
      attemptNumber: opts.attemptNumber,
      createdAt: sentAt,
    });
    return {
      delivery_mode: 'graph',
      message_id: messageId,
      sent_at: sentAt,
      to: draft.to,
      subject: draft.subject,
    };
  }

  // Gmail API
  if (!accessToken) {
    const msg = 'Gmail access token is missing';
    await recordDeliveryLog(env, {
      companyId,
      actionId: opts.actionId,
      decisionId: opts.decisionId,
      provider: 'gmail',
      recipient: draft.to,
      status: 'failed',
      errorMessage: msg,
      attemptNumber: opts.attemptNumber,
      createdAt: sentAt,
    });
    throw new Error(msg);
  }

  const fromHeader = fromEmail ? `From: ${fromEmail}\r\n` : '';
  const mime = [
    `${fromHeader}To: ${draft.to}`,
    `Subject: ${draft.subject}`,
    'Content-Type: text/plain; charset="UTF-8"',
    '',
    draft.body,
  ].join('\r\n');

  const res = await fetcher('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${accessToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ raw: base64UrlEncode(mime) }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    const msg = `Gmail API send failed (${res.status}): ${errText.slice(0, 300)}`;
    if (res.status === 401 || res.status === 403) {
      await drizzle(env.DB)
        .update(emailConnections)
        .set({ status: 'error', lastError: msg, updatedAt: sentAt })
        .where(eq(emailConnections.companyId, companyId));
    }
    await recordDeliveryLog(env, {
      companyId,
      actionId: opts.actionId,
      decisionId: opts.decisionId,
      provider: 'gmail',
      recipient: draft.to,
      status: 'failed',
      errorMessage: msg,
      attemptNumber: opts.attemptNumber,
      createdAt: sentAt,
    });
    throw new Error(msg);
  }

  const payload = (await res.json()) as { id?: string };
  const messageId = payload.id ?? randomId('gmail_msg');
  await recordDeliveryLog(env, {
    companyId,
    actionId: opts.actionId,
    decisionId: opts.decisionId,
    provider: 'gmail',
    recipient: draft.to,
    status: 'sent',
    providerMessageId: messageId,
    attemptNumber: opts.attemptNumber,
    createdAt: sentAt,
  });
  return {
    delivery_mode: 'gmail',
    message_id: messageId,
    sent_at: sentAt,
    to: draft.to,
    subject: draft.subject,
  };
}

export interface SystemNotificationResult {
  delivered: boolean;
  mode: DeliveryMode;
  message_id?: string;
  error?: string;
}

/**
 * Sends an internal operational notification (e.g. owner alerts) through the tenant's connected
 * mailbox. Unlike sendApprovedEmail this is NOT customer outreach: it is not counted against the
 * daily outreach limit and is not written to email_deliveries (which feeds outreach telemetry).
 * In dry-run mode nothing is sent and `delivered` is false.
 */
export async function sendSystemNotificationEmail(
  env: Env,
  companyId: string,
  message: { to: string; toName: string; subject: string; body: string },
): Promise<SystemNotificationResult> {
  let resolved: { mode: DeliveryMode; accessToken?: string; fromEmail?: string };
  try {
    resolved = await resolveTenantCredentials(env, companyId);
  } catch (err) {
    return { delivered: false, mode: resolveMode(env.EMAIL_MODE), error: err instanceof Error ? err.message : String(err) };
  }

  const { mode, accessToken, fromEmail } = resolved;
  if (mode === 'dry_run') {
    return { delivered: false, mode, error: 'No connected mailbox (dry-run mode)' };
  }
  if (!accessToken) {
    return { delivered: false, mode, error: `${mode} access token is missing` };
  }

  const fetcher = getFetcher(env);
  if (mode === 'graph') {
    const res = await fetcher('https://graph.microsoft.com/v1.0/me/sendMail', {
      method: 'POST',
      headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        message: {
          subject: message.subject,
          body: { contentType: 'Text', content: message.body },
          toRecipients: [{ emailAddress: { address: message.to, name: message.toName } }],
        },
        saveToSentItems: false,
      }),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      return { delivered: false, mode, error: `Graph sendMail failed (${res.status}): ${errText.slice(0, 200)}` };
    }
    return { delivered: true, mode, message_id: res.headers.get('request-id') ?? randomId('graph_msg') };
  }

  const fromHeader = fromEmail ? `From: ${fromEmail}\r\n` : '';
  const mime = [
    `${fromHeader}To: ${message.to}`,
    `Subject: ${message.subject}`,
    'Content-Type: text/plain; charset="UTF-8"',
    '',
    message.body,
  ].join('\r\n');
  const res = await fetcher('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ raw: base64UrlEncode(mime) }),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    return { delivered: false, mode, error: `Gmail send failed (${res.status}): ${errText.slice(0, 200)}` };
  }
  const payload = (await res.json().catch(() => ({}))) as { id?: string };
  return { delivered: true, mode, message_id: payload.id ?? randomId('gmail_msg') };
}
