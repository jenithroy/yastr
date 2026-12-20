import { and, eq, ne } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { Hono } from 'hono';
import { deleteCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { apiEnvelope } from '@yastr/ontology';
import { companies, invitations, passwordResetTokens, sessions, users } from '../db/schema.js';
import type { AppContextEnv } from '../env.js';
import { hashPassword, randomId, randomToken, sha256Hex, verifyPassword } from '../lib/crypto.js';
import { checkRateLimit, getClientIp } from '../lib/rate-limit.js';
import { writeAuditEvent } from '../middleware/audit.js';
import { requireAuth, SESSION_COOKIE_NAME } from '../middleware/auth.js';
import { getPrincipal, sendGovernedJson } from '../middleware/policy.js';

const LoginInputSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

const AcceptInviteSchema = z.object({
  token: z.string().trim().min(16).max(256),
  name: z.string().trim().min(1).max(120),
  password: z.string().min(10).max(128),
});

const ChangePasswordSchema = z.object({
  current_password: z.string().min(1).max(128),
  new_password: z.string().min(10).max(128),
});

const ResetRequestSchema = z.object({
  email: z.string().trim().email().max(254),
});

const ResetConfirmSchema = z.object({
  token: z.string().trim().min(16).max(256),
  new_password: z.string().min(10).max(128),
});

const RegisterCompanySchema = z.object({
  company_name: z.string().trim().min(1).max(120),
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().email().max(254),
  password: z.string().min(10).max(128),
});

const SESSION_TTL_SECONDS = 60 * 60 * 12; // 12 hours
const RESET_TOKEN_TTL_SECONDS = 60 * 60; // 1 hour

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

/**
 * POST /api/v1/auth/accept-invite
 * Validates a one-time invitation token, creates the user, and opens an authenticated session.
 */
authRoutes.post('/auth/accept-invite', async (c) => {
  const clientIp = getClientIp(c);
  const ipLimit = await checkRateLimit(c, {
    binding: c.env.AUTH_LIMITER,
    namespace: 'accept_invite_ip',
    identifier: clientIp,
    max: 15,
    windowSeconds: 900,
  });
  if (!ipLimit.allowed) {
    c.header('Retry-After', String(ipLimit.retryAfterSeconds));
    return c.json({ error: 'Too many attempts. Please try again later.' }, 429);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = AcceptInviteSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid invite acceptance payload', details: parsed.error.flatten() }, 400);
  }

  const db = drizzle(c.env.DB);
  const now = new Date();
  const nowIso = now.toISOString();
  const tokenHash = await sha256Hex(parsed.data.token);

  const [invite] = await db
    .select()
    .from(invitations)
    .where(eq(invitations.tokenHash, tokenHash))
    .limit(1);

  if (!invite || invite.acceptedAt !== null || invite.expiresAt <= nowIso) {
    return c.json({ error: 'Invitation is invalid or has expired' }, 400);
  }

  const [existingUser] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, invite.email))
    .limit(1);
  if (existingUser) {
    return c.json({ error: 'An account with this email already exists' }, 409);
  }

  const userId = randomId('usr');
  const passwordHash = await hashPassword(parsed.data.password);

  await db.insert(users).values({
    id: userId,
    companyId: invite.companyId,
    email: invite.email,
    passwordHash,
    name: parsed.data.name,
    role: invite.role,
    repCode: invite.repCode,
    active: true,
    createdAt: nowIso,
  });

  await db
    .update(invitations)
    .set({ acceptedAt: nowIso })
    .where(eq(invitations.id, invite.id));

  const rawSession = randomToken();
  const sessionHash = await sha256Hex(rawSession);
  const expiresAt = new Date(now.getTime() + SESSION_TTL_SECONDS * 1000).toISOString();

  await db.insert(sessions).values({
    id: sessionHash,
    userId,
    companyId: invite.companyId,
    expiresAt,
    createdAt: nowIso,
  });

  const isSecure = c.env.SESSION_COOKIE_SECURE !== 'false';
  setCookie(c, SESSION_COOKIE_NAME, rawSession, {
    httpOnly: true,
    secure: isSecure,
    sameSite: 'Lax',
    path: '/',
    maxAge: SESSION_TTL_SECONDS,
  });

  const [company] = await db
    .select({ id: companies.id, name: companies.name })
    .from(companies)
    .where(eq(companies.id, invite.companyId))
    .limit(1);

  await writeAuditEvent(c.env.DB, {
    companyId: invite.companyId,
    userId,
    role: invite.role,
    eventType: 'invite_accepted',
    resourceType: 'invitation',
    resourceId: invite.id,
    metadata: { email: invite.email },
  });

  return c.json(
    apiEnvelope(
      {
        principal: {
          user_id: userId,
          company_id: invite.companyId,
          email: invite.email,
          name: parsed.data.name,
          role: invite.role,
          rep_code: invite.repCode,
        },
        company: company ?? { id: invite.companyId, name: invite.companyId },
      },
      null,
    ),
    201,
  );
});

/**
 * POST /api/v1/auth/password/change
 * Rotates the authenticated user's password and revokes all other active sessions.
 */
authRoutes.post('/auth/password/change', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  const currentSessionId = c.get('sessionId');
  const body = await c.req.json().catch(() => null);
  const parsed = ChangePasswordSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid password change payload', details: parsed.error.flatten() }, 400);
  }

  const db = drizzle(c.env.DB);
  const [userRow] = await db
    .select()
    .from(users)
    .where(and(eq(users.companyId, principal.company_id), eq(users.id, principal.user_id)))
    .limit(1);

  if (!userRow) {
    return c.json({ error: 'User not found' }, 404);
  }

  const valid = await verifyPassword(parsed.data.current_password, userRow.passwordHash);
  if (!valid) {
    return c.json({ error: 'Current password is incorrect' }, 401);
  }

  const nextHash = await hashPassword(parsed.data.new_password);
  await db.update(users).set({ passwordHash: nextHash }).where(eq(users.id, userRow.id));

  if (currentSessionId) {
    await db
      .delete(sessions)
      .where(and(eq(sessions.userId, userRow.id), ne(sessions.id, currentSessionId)));
  }

  await writeAuditEvent(c.env.DB, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'password_changed',
    resourceType: 'user',
    resourceId: principal.user_id,
  });

  return sendGovernedJson(c, { password_changed: true });
});

/**
 * POST /api/v1/auth/password/reset-request
 * Always returns 200 to prevent account enumeration.
 * Exposes dry_run_reset_token only when EMAIL_MODE=dry_run (local/test).
 */
authRoutes.post('/auth/password/reset-request', async (c) => {
  const clientIp = getClientIp(c);
  const ipLimit = await checkRateLimit(c, {
    binding: c.env.AUTH_LIMITER,
    namespace: 'pw_reset_ip',
    identifier: clientIp,
    max: 10,
    windowSeconds: 900,
  });
  if (!ipLimit.allowed) {
    c.header('Retry-After', String(ipLimit.retryAfterSeconds));
    return c.json({ error: 'Too many password reset requests. Please try again later.' }, 429);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = ResetRequestSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid email address' }, 400);
  }

  const email = parsed.data.email.trim().toLowerCase();
  const db = drizzle(c.env.DB);
  const [userRow] = await db
    .select()
    .from(users)
    .where(eq(users.email, email))
    .limit(1);

  let dryRunToken: string | undefined;
  if (userRow && userRow.active) {
    const now = new Date();
    const rawToken = randomToken();
    const tokenHash = await sha256Hex(rawToken);
    const resetId = randomId('pwr');
    const expiresAt = new Date(now.getTime() + RESET_TOKEN_TTL_SECONDS * 1000).toISOString();

    await db.insert(passwordResetTokens).values({
      id: resetId,
      userId: userRow.id,
      tokenHash,
      expiresAt,
      usedAt: null,
      createdAt: now.toISOString(),
    });

    await writeAuditEvent(c.env.DB, {
      companyId: userRow.companyId,
      userId: userRow.id,
      role: userRow.role,
      eventType: 'password_reset_requested',
      resourceType: 'user',
      resourceId: userRow.id,
    });

    if ((c.env.EMAIL_MODE ?? 'dry_run') === 'dry_run') {
      dryRunToken = rawToken;
    }
  }

  return c.json(
    apiEnvelope(
      {
        ok: true,
        ...(dryRunToken ? { dry_run_reset_token: dryRunToken } : {}),
      },
      null,
    ),
  );
});

/**
 * POST /api/v1/auth/password/reset-confirm
 * Validates reset token, updates password, and revokes all existing sessions for that user.
 */
authRoutes.post('/auth/password/reset-confirm', async (c) => {
  const clientIp = getClientIp(c);
  const ipLimit = await checkRateLimit(c, {
    binding: c.env.AUTH_LIMITER,
    namespace: 'pw_reset_confirm_ip',
    identifier: clientIp,
    max: 15,
    windowSeconds: 900,
  });
  if (!ipLimit.allowed) {
    c.header('Retry-After', String(ipLimit.retryAfterSeconds));
    return c.json({ error: 'Too many attempts. Please try again later.' }, 429);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = ResetConfirmSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid password reset payload', details: parsed.error.flatten() }, 400);
  }

  const db = drizzle(c.env.DB);
  const nowIso = new Date().toISOString();
  const tokenHash = await sha256Hex(parsed.data.token);

  const [resetRow] = await db
    .select()
    .from(passwordResetTokens)
    .where(eq(passwordResetTokens.tokenHash, tokenHash))
    .limit(1);

  if (!resetRow || resetRow.usedAt !== null || resetRow.expiresAt <= nowIso) {
    return c.json({ error: 'Reset token is invalid or has expired' }, 400);
  }

  const [userRow] = await db
    .select()
    .from(users)
    .where(eq(users.id, resetRow.userId))
    .limit(1);
  if (!userRow || !userRow.active) {
    return c.json({ error: 'Account is inactive' }, 403);
  }

  const nextHash = await hashPassword(parsed.data.new_password);
  await db.update(users).set({ passwordHash: nextHash }).where(eq(users.id, userRow.id));
  await db
    .update(passwordResetTokens)
    .set({ usedAt: nowIso })
    .where(eq(passwordResetTokens.id, resetRow.id));
  await db.delete(sessions).where(eq(sessions.userId, userRow.id));

  await writeAuditEvent(c.env.DB, {
    companyId: userRow.companyId,
    userId: userRow.id,
    role: userRow.role,
    eventType: 'password_reset_completed',
    resourceType: 'user',
    resourceId: userRow.id,
  });

  return c.json(apiEnvelope({ password_reset: true }, null));
});

/**
 * POST /api/v1/auth/register
 * Self-serve workspace provisioning (gated by ALLOW_PUBLIC_SIGNUP=true).
 */
authRoutes.post('/auth/register', async (c) => {
  if (c.env.ALLOW_PUBLIC_SIGNUP !== 'true') {
    return c.json({ error: 'Public registration is disabled for this workspace' }, 403);
  }

  const clientIp = getClientIp(c);
  const ipLimit = await checkRateLimit(c, {
    binding: c.env.AUTH_LIMITER,
    namespace: 'register_ip',
    identifier: clientIp,
    max: 5,
    windowSeconds: 3600,
  });
  if (!ipLimit.allowed) {
    c.header('Retry-After', String(ipLimit.retryAfterSeconds));
    return c.json({ error: 'Too many registration attempts. Please try again later.' }, 429);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = RegisterCompanySchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid registration payload', details: parsed.error.flatten() }, 400);
  }

  const email = parsed.data.email.trim().toLowerCase();
  const db = drizzle(c.env.DB);
  const [existing] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, email))
    .limit(1);
  if (existing) {
    return c.json({ error: 'An account with this email already exists' }, 409);
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const companyId = randomId('comp');
  const userId = randomId('usr');
  const passwordHash = await hashPassword(parsed.data.password);

  await db.insert(companies).values({
    id: companyId,
    name: parsed.data.company_name,
    r2Prefix: companyId,
    dailyEmailLimit: 50,
    createdAt: nowIso,
  });

  await db.insert(users).values({
    id: userId,
    companyId,
    email,
    passwordHash,
    name: parsed.data.name,
    role: 'owner',
    repCode: null,
    active: true,
    createdAt: nowIso,
  });

  const rawSession = randomToken();
  const sessionHash = await sha256Hex(rawSession);
  const expiresAt = new Date(now.getTime() + SESSION_TTL_SECONDS * 1000).toISOString();

  await db.insert(sessions).values({
    id: sessionHash,
    userId,
    companyId,
    expiresAt,
    createdAt: nowIso,
  });

  const isSecure = c.env.SESSION_COOKIE_SECURE !== 'false';
  setCookie(c, SESSION_COOKIE_NAME, rawSession, {
    httpOnly: true,
    secure: isSecure,
    sameSite: 'Lax',
    path: '/',
    maxAge: SESSION_TTL_SECONDS,
  });

  await writeAuditEvent(c.env.DB, {
    companyId,
    userId,
    role: 'owner',
    eventType: 'company_registered',
    resourceType: 'company',
    resourceId: companyId,
    metadata: { company_name: parsed.data.company_name, email },
  });

  return c.json(
    apiEnvelope(
      {
        principal: {
          user_id: userId,
          company_id: companyId,
          email,
          name: parsed.data.name,
          role: 'owner',
          rep_code: null,
        },
        company: {
          id: companyId,
          name: parsed.data.company_name,
        },
      },
      null,
    ),
    201,
  );
});
