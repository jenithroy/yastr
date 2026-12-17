import { count, desc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { Hono } from 'hono';
import { z } from 'zod';
import { apiEnvelope } from '@yastr/ontology';
import { waitlistSignups } from '../db/schema.js';
import type { AppContextEnv } from '../env.js';
import { randomId } from '../lib/crypto.js';
import { checkRateLimit, getClientIp } from '../lib/rate-limit.js';
import { requireAuth } from '../middleware/auth.js';
import { getPrincipal, sendGovernedJson } from '../middleware/policy.js';

const WaitlistInputSchema = z.object({
  email: z.string().trim().email().max(254),
  source: z.string().trim().min(1).max(64).optional(),
  turnstile_token: z.string().trim().min(1).max(2048).optional(),
});

async function verifyTurnstileToken(
  secretKey: string,
  token: string,
  remoteIp: string,
): Promise<boolean> {
  try {
    const form = new URLSearchParams({
      secret: secretKey,
      response: token,
    });
    if (remoteIp !== 'unknown') {
      form.set('remoteip', remoteIp);
    }

    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
    if (!res.ok) return false;
    const data = (await res.json()) as { success?: boolean };
    return data.success === true;
  } catch (err) {
    console.error('Turnstile verification error:', err);
    return false;
  }
}

async function notifyWaitlistSignup(
  webhookUrl: string,
  signup: { id: string; email: string; source: string; createdAt: string },
): Promise<void> {
  const message = `New yastr waitlist signup: ${signup.email} (source: ${signup.source})`;
  const isDiscord =
    webhookUrl.includes('discord.com/api/webhooks') ||
    webhookUrl.includes('discordapp.com/api/webhooks');

  const payload = isDiscord
    ? { content: message }
    : {
        text: message,
        event: 'waitlist.signup',
        id: signup.id,
        email: signup.email,
        source: signup.source,
        created_at: signup.createdAt,
      };

  try {
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      console.error(`Waitlist webhook returned ${res.status}`);
    }
  } catch (err) {
    console.error('Waitlist webhook delivery failed:', err);
  }
}

export const waitlistRoutes = new Hono<AppContextEnv>();

waitlistRoutes.post('/waitlist', async (c) => {
  const clientIp = getClientIp(c);
  const ipLimit = await checkRateLimit(c, {
    binding: c.env.WAITLIST_LIMITER,
    namespace: 'waitlist_ip',
    identifier: clientIp,
    max: 5,
    windowSeconds: 600,
  });
  if (!ipLimit.allowed) {
    c.header('Retry-After', String(ipLimit.retryAfterSeconds));
    return c.json({ error: 'Too many requests. Please try again later.' }, 429);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = WaitlistInputSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      { error: 'Please enter a valid work email address', details: parsed.error.flatten() },
      400,
    );
  }

  if (c.env.TURNSTILE_SECRET_KEY) {
    const token = parsed.data.turnstile_token;
    if (!token) {
      return c.json({ error: 'Verification challenge required' }, 400);
    }
    const ok = await verifyTurnstileToken(c.env.TURNSTILE_SECRET_KEY, token, clientIp);
    if (!ok) {
      return c.json({ error: 'Verification failed. Please try again.' }, 403);
    }
  }

  const email = parsed.data.email.toLowerCase();
  const source = parsed.data.source ?? 'landing';
  const rawUa = c.req.header('user-agent');
  const userAgent = rawUa ? rawUa.slice(0, 256) : null;
  const db = drizzle(c.env.DB);

  const existing = await db
    .select({ id: waitlistSignups.id })
    .from(waitlistSignups)
    .where(eq(waitlistSignups.email, email))
    .limit(1);

  if (existing.length > 0) {
    return c.json(
      apiEnvelope(
        {
          registered: true,
          already_registered: true,
        },
        null,
      ),
      200,
    );
  }

  const id = randomId('wl');
  const createdAt = new Date().toISOString();

  await db
    .insert(waitlistSignups)
    .values({
      id,
      email,
      source,
      userAgent,
      createdAt,
    })
    .onConflictDoNothing({ target: waitlistSignups.email });

  if (c.env.WAITLIST_WEBHOOK_URL) {
    const notifyPromise = notifyWaitlistSignup(c.env.WAITLIST_WEBHOOK_URL, {
      id,
      email,
      source,
      createdAt,
    });
    try {
      c.executionCtx.waitUntil(notifyPromise);
    } catch {
      // No ExecutionContext when running in unit test harness
      await notifyPromise;
    }
  }

  return c.json(
    apiEnvelope(
      {
        registered: true,
        already_registered: false,
      },
      null,
    ),
    201,
  );
});

waitlistRoutes.get('/waitlist', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (principal.role !== 'admin') {
    return c.json({ error: 'Forbidden: admin role required to export waitlist signups' }, 403);
  }

  const rawLimit = Number.parseInt(c.req.query('limit') ?? '100', 10);
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), 500) : 100;

  const db = drizzle(c.env.DB);
  const [totalRow, rows] = await Promise.all([
    db.select({ value: count() }).from(waitlistSignups),
    db
      .select({
        id: waitlistSignups.id,
        email: waitlistSignups.email,
        source: waitlistSignups.source,
        created_at: waitlistSignups.createdAt,
      })
      .from(waitlistSignups)
      .orderBy(desc(waitlistSignups.createdAt))
      .limit(limit),
  ]);

  return sendGovernedJson(c, {
    total: totalRow[0]?.value ?? 0,
    items: rows,
  });
});
