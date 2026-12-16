import { and, desc, eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { Hono } from 'hono';
import { z } from 'zod';
import {
  canApprovePlaybook,
  canReadObjectType,
  getRowFilter,
  OntologyObjectTypeSchema,
  penceToGbp,
  ROLE_POLICIES,
} from '@yastr/ontology';
import { actionOutcomes, actions, notes, users } from '../db/schema.js';
import type { AppContextEnv } from '../env.js';
import { randomId } from '../lib/crypto.js';
import { writeAuditEvent } from '../middleware/audit.js';
import { requireAuth } from '../middleware/auth.js';
import { getPrincipal, sendGovernedJson } from '../middleware/policy.js';
import { engineGetObjectProfile, engineListObjects } from '../services/engine-client.js';

const CreateNoteSchema = z.object({
  body: z.string().min(1).max(2000),
});

export const objectRoutes = new Hono<AppContextEnv>();

objectRoutes.get('/objects/:type', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  const parsedType = OntologyObjectTypeSchema.safeParse(c.req.param('type'));
  if (!parsedType.success) {
    return c.json({ error: 'Unknown ontology object type' }, 400);
  }
  const objectType = parsedType.data;

  if (!canReadObjectType(principal.role, objectType)) {
    return c.json({ error: `Forbidden: role ${principal.role} cannot read ${objectType}` }, 403);
  }

  const latestRunId = c.get('latestRunId');
  const rowFilter = getRowFilter(principal);
  const search = c.req.query('search') ?? undefined;
  const limitParam = c.req.query('limit');
  const limit = limitParam ? Number.parseInt(limitParam, 10) : 50;

  if (!latestRunId) {
    return sendGovernedJson(c, { type: objectType, items: [] });
  }

  const items = await engineListObjects(c.env, {
    company_id: rowFilter.company_id,
    run_id: latestRunId,
    type: objectType,
    rep_code: rowFilter.rep_code,
    search,
    limit: Number.isFinite(limit) ? limit : 50,
  });

  await writeAuditEvent(c.env.DB, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'list_objects',
    resourceType: objectType,
    metadata: { count: items.length, search: search ?? null },
  });

  return sendGovernedJson(c, { type: objectType, items });
});

objectRoutes.get('/objects/:type/:id', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  const parsedType = OntologyObjectTypeSchema.safeParse(c.req.param('type'));
  if (!parsedType.success) {
    return c.json({ error: 'Unknown ontology object type' }, 400);
  }
  const objectType = parsedType.data;
  const objectId = c.req.param('id');

  if (!canReadObjectType(principal.role, objectType)) {
    return c.json({ error: `Forbidden: role ${principal.role} cannot read ${objectType}` }, 403);
  }

  const latestRunId = c.get('latestRunId');
  if (!latestRunId) {
    return c.json({ error: 'No completed pipeline run available yet' }, 404);
  }

  const rowFilter = getRowFilter(principal);
  const profile = await engineGetObjectProfile(c.env, {
    company_id: rowFilter.company_id,
    run_id: latestRunId,
    type: objectType,
    id: objectId,
    rep_code: rowFilter.rep_code,
  });

  if (!profile) {
    return c.json({ error: 'Object not found' }, 404);
  }

  // Enrich customer profiles with D1 notes and policy-filtered actions/outcomes
  const db = drizzle(c.env.DB);
  let enriched: Record<string, unknown> = { ...profile };

  if (objectType === 'customer') {
    const noteRows = await db
      .select({
        id: notes.id,
        body: notes.body,
        createdAt: notes.createdAt,
        authorName: users.name,
      })
      .from(notes)
      .innerJoin(users, eq(notes.userId, users.id))
      .where(
        and(
          eq(notes.companyId, principal.company_id),
          eq(notes.objectType, 'customer'),
          eq(notes.objectId, objectId),
        ),
      )
      .orderBy(desc(notes.createdAt))
      .limit(25);

    const allowedPlaybooks = [...ROLE_POLICIES[principal.role].allowedPlaybooksRead];
    let customerActions: Record<string, unknown>[] = [];

    if (allowedPlaybooks.length > 0) {
      const conditions = [
        eq(actions.companyId, principal.company_id),
        eq(actions.subjectId, objectId),
        inArray(actions.playbook, allowedPlaybooks),
      ];
      if (rowFilter.rep_code) {
        conditions.push(eq(actions.repCode, rowFilter.rep_code));
      }

      const actRows = await db
        .select()
        .from(actions)
        .where(and(...conditions))
        .orderBy(desc(actions.updatedAt));

      const actIds = actRows.map((a) => a.id);
      const outcomeRows =
        actIds.length > 0
          ? await db
              .select()
              .from(actionOutcomes)
              .where(
                and(
                  eq(actionOutcomes.companyId, principal.company_id),
                  inArray(actionOutcomes.actionId, actIds),
                ),
              )
          : [];

      const outcomesByAction = new Map<string, typeof outcomeRows>();
      for (const o of outcomeRows) {
        const list = outcomesByAction.get(o.actionId) ?? [];
        list.push(o);
        outcomesByAction.set(o.actionId, list);
      }

      customerActions = actRows.map((a) => {
        const outs = outcomesByAction.get(a.id) ?? [];
        const recoveredPence = outs.reduce((s, o) => s + o.recoveredPence, 0);
        return {
          id: a.id,
          playbook: a.playbook,
          title: a.title,
          status: a.status,
          urgency: a.urgency,
          impact: penceToGbp(a.impactPence),
          recovered: penceToGbp(recoveredPence),
          can_approve: canApprovePlaybook(principal.role, a.playbook),
          updated_at: a.updatedAt,
        };
      });
    }

    enriched = {
      ...profile,
      notes: noteRows.map((n) => ({
        id: n.id,
        body: n.body,
        author_name: n.authorName,
        created_at: n.createdAt,
      })),
      actions: customerActions,
    };
  }

  await writeAuditEvent(c.env.DB, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'view_object',
    resourceType: objectType,
    resourceId: objectId,
  });

  return sendGovernedJson(c, enriched);
});

objectRoutes.post('/objects/:type/:id/notes', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  const parsedType = OntologyObjectTypeSchema.safeParse(c.req.param('type'));
  if (!parsedType.success || parsedType.data !== 'customer') {
    return c.json({ error: 'Notes are supported on customer objects' }, 400);
  }
  if (!canReadObjectType(principal.role, 'customer')) {
    return c.json({ error: 'Forbidden' }, 403);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = CreateNoteSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid note body', details: parsed.error.flatten() }, 400);
  }

  const objectId = c.req.param('id');
  const latestRunId = c.get('latestRunId');
  if (!latestRunId) {
    return c.json({ error: 'No pipeline run available' }, 404);
  }

  // Verify the user is permitted to see this customer (row-level rep_code enforcement)
  const rowFilter = getRowFilter(principal);
  const profile = await engineGetObjectProfile(c.env, {
    company_id: rowFilter.company_id,
    run_id: latestRunId,
    type: 'customer',
    id: objectId,
    rep_code: rowFilter.rep_code,
  });
  if (!profile) {
    return c.json({ error: 'Customer not found' }, 404);
  }

  const db = drizzle(c.env.DB);
  const id = randomId('note');
  const createdAt = new Date().toISOString();
  await db.insert(notes).values({
    id,
    companyId: principal.company_id,
    objectType: 'customer',
    objectId,
    userId: principal.user_id,
    body: parsed.data.body.trim(),
    createdAt,
  });

  await writeAuditEvent(c.env.DB, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'add_note',
    resourceType: 'customer',
    resourceId: objectId,
    metadata: { note_id: id },
  });

  return sendGovernedJson(
    c,
    { id, body: parsed.data.body.trim(), author_name: principal.name, created_at: createdAt },
    201,
  );
});
