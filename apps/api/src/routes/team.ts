import { and, desc, eq, gt, isNull } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { Hono } from 'hono';
import { z } from 'zod';
import { canAccessOps, RoleSchema } from '@yastr/ontology';
import { companies, invitations, users } from '../db/schema.js';
import type { AppContextEnv } from '../env.js';
import { randomId, randomToken, sha256Hex } from '../lib/crypto.js';
import { writeAuditEvent } from '../middleware/audit.js';
import { requireAuth } from '../middleware/auth.js';
import { getPrincipal, sendGovernedJson } from '../middleware/policy.js';
import { DqThresholdsSchema, getDqThresholds } from '../services/dq-gates.js';

const CreateInviteSchema = z.object({
  email: z.string().trim().email().max(254),
  role: RoleSchema,
  rep_code: z.string().trim().min(1).max(32).nullable().optional(),
  expires_in_hours: z.number().int().min(1).max(168).optional().default(72),
});

const UpdateUserSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    role: RoleSchema.optional(),
    rep_code: z.string().trim().min(1).max(32).nullable().optional(),
    active: z.boolean().optional(),
  })
  .refine(
    (d) =>
      d.name !== undefined ||
      d.role !== undefined ||
      d.rep_code !== undefined ||
      d.active !== undefined,
    { message: 'At least one field (name, role, rep_code, active) is required' },
  );

const UpdateCompanySettingsSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    daily_email_limit: z.number().int().min(1).max(5000).optional(),
    dq_thresholds: DqThresholdsSchema.partial().strict().optional(),
  })
  .refine((d) => d.name !== undefined || d.daily_email_limit !== undefined || d.dq_thresholds !== undefined, {
    message: 'At least one field (name, daily_email_limit, dq_thresholds) is required',
  });

export const teamRoutes = new Hono<AppContextEnv>();

/**
 * GET /api/v1/team/users
 * Lists company members and pending (unaccepted, unexpired) invitations.
 */
teamRoutes.get('/team/users', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAccessOps(principal.role)) {
    return c.json({ error: 'Forbidden: team management requires owner or admin role' }, 403);
  }

  const db = drizzle(c.env.DB);
  const now = new Date().toISOString();

  const [memberRows, inviteRows] = await Promise.all([
    db
      .select({
        id: users.id,
        email: users.email,
        name: users.name,
        role: users.role,
        repCode: users.repCode,
        active: users.active,
        createdAt: users.createdAt,
      })
      .from(users)
      .where(eq(users.companyId, principal.company_id))
      .orderBy(desc(users.createdAt)),
    db
      .select({
        id: invitations.id,
        email: invitations.email,
        role: invitations.role,
        repCode: invitations.repCode,
        invitedBy: invitations.invitedBy,
        expiresAt: invitations.expiresAt,
        createdAt: invitations.createdAt,
      })
      .from(invitations)
      .where(
        and(
          eq(invitations.companyId, principal.company_id),
          isNull(invitations.acceptedAt),
          gt(invitations.expiresAt, now),
        ),
      )
      .orderBy(desc(invitations.createdAt)),
  ]);

  return sendGovernedJson(c, {
    users: memberRows.map((u) => ({
      id: u.id,
      email: u.email,
      name: u.name,
      role: u.role,
      rep_code: u.repCode,
      active: u.active,
      created_at: u.createdAt,
    })),
    pending_invitations: inviteRows.map((inv) => ({
      id: inv.id,
      email: inv.email,
      role: inv.role,
      rep_code: inv.repCode,
      invited_by: inv.invitedBy,
      expires_at: inv.expiresAt,
      created_at: inv.createdAt,
    })),
  });
});

/**
 * POST /api/v1/team/invites
 * Creates a hashed one-time team invitation for the caller's company.
 */
teamRoutes.post('/team/invites', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAccessOps(principal.role)) {
    return c.json({ error: 'Forbidden: inviting users requires owner or admin role' }, 403);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = CreateInviteSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid invitation payload', details: parsed.error.flatten() }, 400);
  }

  const email = parsed.data.email.trim().toLowerCase();
  const repCode = parsed.data.rep_code ?? null;
  if (parsed.data.role === 'sales_rep' && !repCode) {
    return c.json({ error: 'rep_code is required when inviting a sales_rep' }, 400);
  }

  const db = drizzle(c.env.DB);
  const [existingUser] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, email))
    .limit(1);
  if (existingUser) {
    return c.json({ error: 'A user with this email already exists' }, 409);
  }

  const now = new Date();
  const expiresAt = new Date(now.getTime() + parsed.data.expires_in_hours * 3_600_000).toISOString();
  const rawToken = randomToken();
  const tokenHash = await sha256Hex(rawToken);
  const inviteId = randomId('inv');

  await db.insert(invitations).values({
    id: inviteId,
    companyId: principal.company_id,
    email,
    role: parsed.data.role,
    repCode,
    tokenHash,
    invitedBy: principal.user_id,
    expiresAt,
    acceptedAt: null,
    createdAt: now.toISOString(),
  });

  await writeAuditEvent(c.env.DB, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'team_invite_created',
    resourceType: 'invitation',
    resourceId: inviteId,
    metadata: { email, role: parsed.data.role, rep_code: repCode, expires_at: expiresAt },
  });

  return sendGovernedJson(
    c,
    {
      id: inviteId,
      email,
      role: parsed.data.role,
      rep_code: repCode,
      expires_at: expiresAt,
      invite_token: rawToken,
    },
    201,
  );
});

/**
 * DELETE /api/v1/team/invites/:id
 * Revokes an unaccepted invitation belonging to the caller's company.
 */
teamRoutes.delete('/team/invites/:id', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAccessOps(principal.role)) {
    return c.json({ error: 'Forbidden: revoking invites requires owner or admin role' }, 403);
  }

  const inviteId = c.req.param('id');
  const db = drizzle(c.env.DB);
  const [existing] = await db
    .select()
    .from(invitations)
    .where(and(eq(invitations.companyId, principal.company_id), eq(invitations.id, inviteId)))
    .limit(1);

  if (!existing) {
    return c.json({ error: 'Invitation not found' }, 404);
  }
  if (existing.acceptedAt) {
    return c.json({ error: 'Invitation has already been accepted' }, 409);
  }

  await db
    .delete(invitations)
    .where(and(eq(invitations.companyId, principal.company_id), eq(invitations.id, inviteId)));

  await writeAuditEvent(c.env.DB, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'team_invite_revoked',
    resourceType: 'invitation',
    resourceId: inviteId,
    metadata: { email: existing.email },
  });

  return sendGovernedJson(c, { id: inviteId, revoked: true });
});

/**
 * PATCH /api/v1/team/users/:id
 * Updates a team member's name, role, rep_code, or active status.
 * Deactivating a user immediately revokes all of their active sessions.
 */
teamRoutes.patch('/team/users/:id', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAccessOps(principal.role)) {
    return c.json({ error: 'Forbidden: updating team members requires owner or admin role' }, 403);
  }

  const targetUserId = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = UpdateUserSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid user update payload', details: parsed.error.flatten() }, 400);
  }

  const db = drizzle(c.env.DB);
  const [target] = await db
    .select()
    .from(users)
    .where(and(eq(users.companyId, principal.company_id), eq(users.id, targetUserId)))
    .limit(1);

  if (!target) {
    return c.json({ error: 'User not found' }, 404);
  }

  if (target.id === principal.user_id && parsed.data.active === false) {
    return c.json({ error: 'You cannot deactivate your own account' }, 400);
  }

  const nextRole = parsed.data.role ?? target.role;
  const nextRepCode = parsed.data.rep_code !== undefined ? parsed.data.rep_code : target.repCode;
  const nextActive = parsed.data.active ?? target.active;
  const nextName = parsed.data.name ?? target.name;

  if (nextRole === 'sales_rep' && !nextRepCode) {
    return c.json({ error: 'rep_code is required for sales_rep users' }, 400);
  }

  // Ensure the company always retains at least one active owner
  if (target.role === 'owner' && target.active && (nextRole !== 'owner' || !nextActive)) {
    const activeOwners = await db
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          eq(users.companyId, principal.company_id),
          eq(users.role, 'owner'),
          eq(users.active, true),
        ),
      );
    if (activeOwners.length <= 1) {
      return c.json({ error: 'Cannot remove or deactivate the last active owner' }, 400);
    }
  }

  await db
    .update(users)
    .set({
      name: nextName,
      role: nextRole,
      repCode: nextRepCode,
      active: nextActive,
    })
    .where(and(eq(users.companyId, principal.company_id), eq(users.id, target.id)));

  let sessionsRevoked = 0;
  if (!nextActive && target.active) {
    const delRes = await c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ?1')
      .bind(target.id)
      .run();
    sessionsRevoked = Number(delRes.meta?.changes ?? 0);
  }

  await writeAuditEvent(c.env.DB, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: !nextActive && target.active ? 'team_user_deactivated' : 'team_user_updated',
    resourceType: 'user',
    resourceId: target.id,
    metadata: {
      role: nextRole,
      rep_code: nextRepCode,
      active: nextActive,
      sessions_revoked: sessionsRevoked,
    },
  });

  return sendGovernedJson(c, {
    id: target.id,
    email: target.email,
    name: nextName,
    role: nextRole,
    rep_code: nextRepCode,
    active: nextActive,
    sessions_revoked: sessionsRevoked,
  });
});

/**
 * GET /api/v1/company/settings
 */
teamRoutes.get('/company/settings', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  const db = drizzle(c.env.DB);
  const [company] = await db
    .select({
      id: companies.id,
      name: companies.name,
      dailyEmailLimit: companies.dailyEmailLimit,
      createdAt: companies.createdAt,
    })
    .from(companies)
    .where(eq(companies.id, principal.company_id))
    .limit(1);

  if (!company) {
    return c.json({ error: 'Company not found' }, 404);
  }

  return sendGovernedJson(c, {
    id: company.id,
    name: company.name,
    daily_email_limit: company.dailyEmailLimit,
    dq_thresholds: await getDqThresholds(c.env.DB, principal.company_id),
    created_at: company.createdAt,
  });
});

/**
 * PATCH /api/v1/company/settings
 */
teamRoutes.patch('/company/settings', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAccessOps(principal.role)) {
    return c.json({ error: 'Forbidden: updating company settings requires owner or admin role' }, 403);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = UpdateCompanySettingsSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid company settings payload', details: parsed.error.flatten() }, 400);
  }

  const db = drizzle(c.env.DB);
  const [existing] = await db
    .select()
    .from(companies)
    .where(eq(companies.id, principal.company_id))
    .limit(1);

  if (!existing) {
    return c.json({ error: 'Company not found' }, 404);
  }

  const nextName = parsed.data.name ?? existing.name;
  const nextDailyLimit = parsed.data.daily_email_limit ?? existing.dailyEmailLimit;
  const currentThresholds = await getDqThresholds(c.env.DB, principal.company_id);
  const nextThresholds = parsed.data.dq_thresholds
    ? DqThresholdsSchema.parse({ ...currentThresholds, ...parsed.data.dq_thresholds })
    : currentThresholds;

  await db
    .update(companies)
    .set({
      name: nextName,
      dailyEmailLimit: nextDailyLimit,
      ...(parsed.data.dq_thresholds ? { dqConfigJson: JSON.stringify(nextThresholds) } : {}),
    })
    .where(eq(companies.id, principal.company_id));

  await writeAuditEvent(c.env.DB, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'company_settings_updated',
    resourceType: 'company',
    resourceId: principal.company_id,
    metadata: {
      name: nextName,
      daily_email_limit: nextDailyLimit,
      ...(parsed.data.dq_thresholds ? { dq_thresholds_before: currentThresholds, dq_thresholds: nextThresholds } : {}),
    },
  });

  return sendGovernedJson(c, {
    id: existing.id,
    name: nextName,
    daily_email_limit: nextDailyLimit,
    dq_thresholds: nextThresholds,
    created_at: existing.createdAt,
  });
});
