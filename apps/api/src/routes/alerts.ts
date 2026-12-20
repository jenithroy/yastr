import { and, desc, eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { Hono } from 'hono';
import { z } from 'zod';
import { canAccessOps } from '@yastr/ontology';
import { alerts } from '../db/schema.js';
import type { AppContextEnv } from '../env.js';
import { writeAuditEvent } from '../middleware/audit.js';
import { requireAuth } from '../middleware/auth.js';
import { getPrincipal, sendGovernedJson } from '../middleware/policy.js';

export const alertRoutes = new Hono<AppContextEnv>();

const AlertStatusFilterSchema = z.enum(['active', 'open', 'acknowledged', 'resolved', 'all']).default('active');

function toAlertDto(a: typeof alerts.$inferSelect) {
  return {
    id: a.id,
    kind: a.kind,
    severity: a.severity,
    title: a.title,
    detail: a.detail,
    resource_type: a.resourceType,
    resource_id: a.resourceId,
    status: a.status,
    occurrences: a.occurrences,
    email_status: a.emailStatus,
    email_error: a.emailError,
    emailed_at: a.emailedAt,
    first_seen_at: a.firstSeenAt,
    last_seen_at: a.lastSeenAt,
    acknowledged_by: a.acknowledgedBy,
    acknowledged_at: a.acknowledgedAt,
    resolved_at: a.resolvedAt,
  };
}

/**
 * GET /api/v1/alerts?status=active|open|acknowledged|resolved|all
 * Operational alerts (DQ breaker trips, exhausted scheduled sends, failed syncs). Owner/admin only.
 */
alertRoutes.get('/alerts', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAccessOps(principal.role)) {
    return c.json({ error: 'Forbidden: alerts require owner or admin role' }, 403);
  }
  const parsed = AlertStatusFilterSchema.safeParse(c.req.query('status') ?? undefined);
  if (!parsed.success) {
    return c.json({ error: 'Invalid status filter' }, 400);
  }

  const conditions = [eq(alerts.companyId, principal.company_id)];
  if (parsed.data === 'active') conditions.push(inArray(alerts.status, ['open', 'acknowledged']));
  else if (parsed.data !== 'all') conditions.push(eq(alerts.status, parsed.data));

  const rows = await drizzle(c.env.DB)
    .select()
    .from(alerts)
    .where(and(...conditions))
    .orderBy(desc(alerts.lastSeenAt))
    .limit(100);

  return sendGovernedJson(c, {
    items: rows.map(toAlertDto),
    open_count: rows.filter((r) => r.status === 'open').length,
  });
});

/**
 * POST /api/v1/alerts/:id/acknowledge
 * Marks an alert as seen. It stays visible until the underlying condition auto-resolves.
 */
alertRoutes.post('/alerts/:id/acknowledge', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAccessOps(principal.role)) {
    return c.json({ error: 'Forbidden: alerts require owner or admin role' }, 403);
  }
  const id = c.req.param('id');
  const nowIso = new Date().toISOString();
  const res = await c.env.DB.prepare(
    `UPDATE alerts SET status = 'acknowledged', acknowledged_by = ?1, acknowledged_at = ?2
     WHERE company_id = ?3 AND id = ?4 AND status = 'open'`,
  )
    .bind(principal.user_id, nowIso, principal.company_id, id)
    .run();

  if (Number(res.meta?.changes ?? 0) !== 1) {
    return c.json({ error: 'Alert not found or not open' }, 404);
  }

  await writeAuditEvent(c.env.DB, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'alert_acknowledged',
    resourceType: 'alert',
    resourceId: id,
  });

  return sendGovernedJson(c, { id, status: 'acknowledged', acknowledged_at: nowIso });
});
