import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { Hono } from 'hono';
import { deleteCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { apiEnvelope } from '@yastr/ontology';
import { companies, sessions, users } from '../db/schema.js';
import type { AppContextEnv } from '../env.js';
import { randomToken, sha256Hex, verifyPassword } from '../lib/crypto.js';
import { checkRateLimit, getClientIp } from '../lib/rate-limit.js';
import { writeAuditEvent } from '../middleware/audit.js';
import { requireAuth, SESSION_COOKIE_NAME } from '../middleware/auth.js';
import { getPrincipal, sendGovernedJson } from '../middleware/policy.js';

const LoginInputSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

const SESSION_TTL_SECONDS = 60 * 60 * 12; // 12 hours

export const authRoutes = new Hono<AppContextEnv>();

authRoutes.post('/auth/login', async (c) => {
  const clientIp = getClientIp(c);
  const ipLimit = await checkRateLimit(c, {
    binding: c.env.AUTH_LIMITER,
    namespace: 'login_ip',
    identifier: clientIp,
    max: 20,
    windowSeconds: 900,
  });
  if (!ipLimit.allowed) {
    c.header('Retry-After', String(ipLimit.retryAfterSeconds));
    return c.json({ error: 'Too many login attempts. Please try again later.' }, 429);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = LoginInputSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid credentials payload', details: parsed.error.flatten() }, 400);
  }

  const email = parsed.data.email.trim().toLowerCase();
  const emailLimit = await checkRateLimit(c, {
    namespace: 'login_email',
    identifier: email,
    max: 8,
    windowSeconds: 900,
  });
  if (!emailLimit.allowed) {
    c.header('Retry-After', String(emailLimit.retryAfterSeconds));
    return c.json({ error: 'Too many login attempts for this account. Please try again later.' }, 429);
  }

  const db = drizzle(c.env.DB);

  const rows = await db
    .select({
      user: users,
      company: companies,
    })
    .from(users)
    .innerJoin(companies, eq(users.companyId, companies.id))
    .where(eq(users.email, email))
    .limit(1);

  const record = rows[0];
  if (!record || !record.user.active) {
    return c.json({ error: 'Invalid email or password' }, 401);
  }

  const valid = await verifyPassword(parsed.data.password, record.user.passwordHash);
  if (!valid) {
    return c.json({ error: 'Invalid email or password' }, 401);
  }

  const rawToken = randomToken();
  const tokenHash = await sha256Hex(rawToken);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_SECONDS * 1000).toISOString();

  await db.insert(sessions).values({
    id: tokenHash,
    userId: record.user.id,
    companyId: record.user.companyId,
    expiresAt,
    createdAt: now.toISOString(),
  });

  const isSecure = c.env.SESSION_COOKIE_SECURE !== 'false';
  setCookie(c, SESSION_COOKIE_NAME, rawToken, {
    httpOnly: true,
    secure: isSecure,
    sameSite: 'Lax',
    path: '/',
    maxAge: SESSION_TTL_SECONDS,
  });

  await writeAuditEvent(c.env.DB, {
    companyId: record.user.companyId,
    userId: record.user.id,
    role: record.user.role,
    eventType: 'login',
    resourceType: 'session',
    resourceId: tokenHash.slice(0, 12),
  });

  return c.json(
    apiEnvelope(
      {
        principal: {
          user_id: record.user.id,
          company_id: record.user.companyId,
          email: record.user.email,
          name: record.user.name,
          role: record.user.role,
          rep_code: record.user.repCode,
        },
        company: {
          id: record.company.id,
          name: record.company.name,
        },
      },
      null,
    ),
  );
});

authRoutes.post('/auth/logout', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  const sessionId = c.get('sessionId');
  const db = drizzle(c.env.DB);

  if (sessionId) {
    await db.delete(sessions).where(eq(sessions.id, sessionId));
  }

  deleteCookie(c, SESSION_COOKIE_NAME, { path: '/' });

  await writeAuditEvent(c.env.DB, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'logout',
    resourceType: 'session',
    resourceId: sessionId ? sessionId.slice(0, 12) : null,
  });

  return sendGovernedJson(c, { logged_out: true });
});

authRoutes.get('/me', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  const db = drizzle(c.env.DB);
  const [company] = await db
    .select({ id: companies.id, name: companies.name })
    .from(companies)
    .where(eq(companies.id, principal.company_id))
    .limit(1);

  return sendGovernedJson(c, {
    principal,
    company: company ?? { id: principal.company_id, name: principal.company_id },
  });
});
