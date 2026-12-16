import { and, count, eq, gte } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import type { EmailDraft } from '@yastr/ontology';
import { actionDecisions, companies } from '../db/schema.js';
import type { Env } from '../env.js';
import { randomId } from '../lib/crypto.js';

export type DeliveryMode = 'dry_run' | 'graph' | 'gmail';

export interface EmailSendResult {
  delivery_mode: DeliveryMode;
  message_id: string;
  sent_at: string;
  to: string;
  subject: string;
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

function base64UrlEncode(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (const b of bytes) {
    binary += String.fromCharCode(b);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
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
  const [sentRow] = await db
    .select({ value: count() })
    .from(actionDecisions)
    .where(
      and(
        eq(actionDecisions.companyId, companyId),
        eq(actionDecisions.decision, 'approve'),
        gte(actionDecisions.createdAt, startOfUtcDay),
      ),
    );

  const sentToday = sentRow?.value ?? 0;
  if (sentToday >= limit) {
    throw new DailySendLimitError(sentToday, limit);
  }
}

/**
 * Controlled external effect: sends human-approved email draft via dry-run,
 * Microsoft Graph API, or Gmail API.
 */
export async function sendApprovedEmail(
  env: Env,
  companyId: string,
  draft: EmailDraft,
): Promise<EmailSendResult> {
  await assertUnderDailySendLimit(env, companyId);

  const mode = resolveMode(env.EMAIL_MODE);
  const sentAt = new Date().toISOString();

  if (mode === 'dry_run') {
    return {
      delivery_mode: 'dry_run',
      message_id: randomId('dryrun_msg'),
      sent_at: sentAt,
      to: draft.to,
      subject: draft.subject,
    };
  }

  if (mode === 'graph') {
    const token = env.MS_GRAPH_ACCESS_TOKEN;
    if (!token) {
      throw new Error('MS_GRAPH_ACCESS_TOKEN secret is required when EMAIL_MODE=graph');
    }
    const res = await fetch('https://graph.microsoft.com/v1.0/me/sendMail', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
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
      throw new Error(`Microsoft Graph sendMail failed (${res.status}): ${errText}`);
    }
    return {
      delivery_mode: 'graph',
      message_id: res.headers.get('request-id') ?? randomId('graph_msg'),
      sent_at: sentAt,
      to: draft.to,
      subject: draft.subject,
    };
  }

  // Gmail API
  const gmailToken = env.GMAIL_ACCESS_TOKEN;
  if (!gmailToken) {
    throw new Error('GMAIL_ACCESS_TOKEN secret is required when EMAIL_MODE=gmail');
  }
  const fromHeader = env.EMAIL_FROM ? `From: ${env.EMAIL_FROM}\r\n` : '';
  const mime = [
    `${fromHeader}To: ${draft.to}`,
    `Subject: ${draft.subject}`,
    'Content-Type: text/plain; charset="UTF-8"',
    '',
    draft.body,
  ].join('\r\n');

  const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${gmailToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ raw: base64UrlEncode(mime) }),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Gmail API send failed (${res.status}): ${errText}`);
  }
  const payload = (await res.json()) as { id?: string };
  return {
    delivery_mode: 'gmail',
    message_id: payload.id ?? randomId('gmail_msg'),
    sent_at: sentAt,
    to: draft.to,
    subject: draft.subject,
  };
}
