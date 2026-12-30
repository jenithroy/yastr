import { and, desc, eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { Hono } from 'hono';
import {
  ActionStatusSchema,
  ApproveActionInputSchema,
  canApprovePlaybook,
  canReadPlaybook,
  DismissActionInputSchema,
  EmailDraftSchema,
  getRowFilter,
  penceToGbp,
  PlaybookNameSchema,
  ROLE_POLICIES,
  ScheduleActionInputSchema,
} from '@yastr/ontology';
import { actionDecisions, actionOutcomes, actions } from '../db/schema.js';
import type { AppContextEnv } from '../env.js';
import { randomId } from '../lib/crypto.js';
import { writeAuditEvent } from '../middleware/audit.js';
import { requireAuth } from '../middleware/auth.js';
import { getPrincipal, sendGovernedJson } from '../middleware/policy.js';
import { claimActionForSend, releaseClaimedAction } from '../services/action-dispatcher.js';
import { logOutcomeToDreaming } from '../services/copilot.js';
import { DailySendLimitError, sendApprovedEmail } from '../services/mailer.js';
import { computeDecisionEditDelta } from '../services/rule-pr-engine.js';
import { buildProvenance, loadDqRuns } from '../services/provenance.js';

export const actionRoutes = new Hono<AppContextEnv>();

function fireAndForget(
  c: { executionCtx?: { waitUntil(promise: Promise<unknown>): void } },
  work: Promise<unknown>,
): void {
  const safe = work.catch(() => undefined);
  try {
    c.executionCtx?.waitUntil(safe);
  } catch {
    // Hono throws when executionCtx is absent in unit tests; promise still runs safely
  }
}

actionRoutes.get('/actions', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  const allowedPlaybooks = [...ROLE_POLICIES[principal.role].allowedPlaybooksRead];
  if (allowedPlaybooks.length === 0) {
    return c.json({ error: `Forbidden: role ${principal.role} cannot access actions` }, 403);
  }

  const statusParam = c.req.query('status');
  const playbookParam = c.req.query('playbook');

  const rowFilter = getRowFilter(principal);
  const conditions = [eq(actions.companyId, rowFilter.company_id)];

  if (rowFilter.rep_code) {
    conditions.push(eq(actions.repCode, rowFilter.rep_code));
  }

  if (playbookParam) {
    const parsedPb = PlaybookNameSchema.safeParse(playbookParam);
    if (!parsedPb.success) {
      return c.json({ error: 'Invalid playbook filter' }, 400);
    }
    if (!canReadPlaybook(principal.role, parsedPb.data)) {
      return c.json({ error: `Forbidden: role ${principal.role} cannot view ${parsedPb.data}` }, 403);
    }
    conditions.push(eq(actions.playbook, parsedPb.data));
  } else {
    conditions.push(inArray(actions.playbook, allowedPlaybooks));
  }

  if (statusParam) {
    const parsedStatus = ActionStatusSchema.safeParse(statusParam);
    if (!parsedStatus.success) {
      return c.json({ error: 'Invalid status filter' }, 400);
    }
    conditions.push(eq(actions.status, parsedStatus.data));
  }

  const db = drizzle(c.env.DB);
  const rows = await db
    .select()
    .from(actions)
    .where(and(...conditions))
    .orderBy(desc(actions.impactPence), desc(actions.updatedAt));

  const actionIds = rows.map((r) => r.id);
  const [outcomeRows, decisionRows] =
    actionIds.length > 0
      ? await Promise.all([
          db
            .select()
            .from(actionOutcomes)
            .where(
              and(
                eq(actionOutcomes.companyId, principal.company_id),
                inArray(actionOutcomes.actionId, actionIds),
              ),
            )
            .orderBy(desc(actionOutcomes.detectedAt)),
          db
            .select()
            .from(actionDecisions)
            .where(
              and(
                eq(actionDecisions.companyId, principal.company_id),
                inArray(actionDecisions.actionId, actionIds),
              ),
            )
            .orderBy(desc(actionDecisions.createdAt)),
        ])
      : [[], []];

  const dqRuns = await loadDqRuns(
    c.env.DB,
    principal.company_id,
    rows.map((r) => r.dqRunId),
  );

  const outcomesByAction = new Map<string, typeof outcomeRows>();
  for (const o of outcomeRows) {
    const list = outcomesByAction.get(o.actionId) ?? [];
    list.push(o);
    outcomesByAction.set(o.actionId, list);
  }

  const decisionsByAction = new Map<string, typeof decisionRows>();
  for (const d of decisionRows) {
    const list = decisionsByAction.get(d.actionId) ?? [];
    list.push(d);
    decisionsByAction.set(d.actionId, list);
  }

  let openImpactPence = 0;
  let totalRecoveredPence = 0;
  const countsByStatus: Record<string, number> = {
    open: 0,
    approved: 0,
    scheduled: 0,
    done: 0,
    dismissed: 0,
    resolved: 0,
  };

  const items = rows.map((r) => {
    countsByStatus[r.status] = (countsByStatus[r.status] ?? 0) + 1;
    if (r.status === 'open' || r.status === 'scheduled') {
      openImpactPence += r.impactPence;
    }

    const outs = outcomesByAction.get(r.id) ?? [];
    const recoveredPence = outs.reduce((acc, o) => acc + o.recoveredPence, 0);
    totalRecoveredPence += recoveredPence;

    const latestDec = (decisionsByAction.get(r.id) ?? [])[0] ?? null;

    return {
      id: r.id,
      company_id: r.companyId,
      playbook: r.playbook,
      action_type: r.actionType,
      subject_type: r.subjectType,
      subject_id: r.subjectId,
      subject_name: r.subjectName,
      rep_code: r.repCode,
      title: r.title,
      impact: penceToGbp(r.impactPence),
      recovered: penceToGbp(recoveredPence),
      urgency: r.urgency,
      status: r.status,
      can_approve: canApprovePlaybook(principal.role, r.playbook),
      evidence: JSON.parse(r.evidenceJson),
      draft: JSON.parse(r.draftJson),
      scheduled_for: r.scheduledFor,
      run_id: r.runId,
      provenance: buildProvenance(r, dqRuns),
      created_at: r.createdAt,
      updated_at: r.updatedAt,
      latest_decision: latestDec
        ? {
            decision: latestDec.decision,
            note: latestDec.note,
            delivery_mode: latestDec.deliveryMode,
            email_message_id: latestDec.emailMessageId,
            created_at: latestDec.createdAt,
          }
        : null,
      outcomes: outs.map((o) => ({
        id: o.id,
        outcome_type: o.outcomeType,
        recovered: penceToGbp(o.recoveredPence),
        detected_run_id: o.detectedRunId,
        detected_at: o.detectedAt,
        evidence: JSON.parse(o.evidenceJson),
      })),
    };
  });

  await writeAuditEvent(c.env.DB, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'view_actions',
    resourceType: 'action',
    metadata: {
      count: items.length,
      status: statusParam ?? null,
      playbook: playbookParam ?? null,
    },
  });

  const rawLimit = Number.parseInt(c.req.query('limit') ?? '200', 10);
  const limit = Number.isFinite(rawLimit) ? Math.min(500, Math.max(1, rawLimit)) : 200;
  const rawOffset = Number.parseInt(c.req.query('offset') ?? '0', 10);
  const offset = Number.isFinite(rawOffset) ? Math.max(0, rawOffset) : 0;
  const pagedItems = items.slice(offset, offset + limit);

  return sendGovernedJson(c, {
    summary: {
      open_impact: penceToGbp(openImpactPence),
      total_recovered: penceToGbp(totalRecoveredPence),
      counts_by_status: countsByStatus,
    },
    pagination: {
      limit,
      offset,
      total: items.length,
    },
    items: pagedItems,
  });
});

async function loadScopedAction(
  db: ReturnType<typeof drizzle>,
  companyId: string,
  actionId: string,
  repCode?: string,
) {
  const conditions = [eq(actions.companyId, companyId), eq(actions.id, actionId)];
  if (repCode) {
    conditions.push(eq(actions.repCode, repCode));
  }
  const [row] = await db
    .select()
    .from(actions)
    .where(and(...conditions))
    .limit(1);
  return row ?? null;
}

actionRoutes.post('/actions/:id/approve', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  const actionId = c.req.param('id');
  const body = await c.req.json().catch(() => ({}));
  const parsed = ApproveActionInputSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid approve payload', details: parsed.error.flatten() }, 400);
  }

  const rowFilter = getRowFilter(principal);
  const db = drizzle(c.env.DB);
  const existing = await loadScopedAction(db, rowFilter.company_id, actionId, rowFilter.rep_code);
  if (!existing) {
    return c.json({ error: 'Action not found' }, 404);
  }

  if (!canApprovePlaybook(principal.role, existing.playbook)) {
    return c.json(
      { error: `Forbidden: role ${principal.role} cannot approve ${existing.playbook} actions` },
      403,
    );
  }

  if (existing.status !== 'open' && existing.status !== 'scheduled') {
    return c.json({ error: `Action is already ${existing.status}` }, 409);
  }

  const storedDraft = EmailDraftSchema.parse(JSON.parse(existing.draftJson));
  const finalDraft = parsed.data.draft ? EmailDraftSchema.parse(parsed.data.draft) : storedDraft;

  const claimNow = new Date().toISOString();
  const previousStatus: 'open' | 'scheduled' = existing.status;
  const claimed = await claimActionForSend(
    c.env.DB,
    principal.company_id,
    existing.id,
    ['open', 'scheduled'],
    claimNow,
  );
  if (!claimed) {
    return c.json({ error: 'Action was already claimed or processed by another request' }, 409);
  }

  const decisionId = randomId('dec');
  let delivery;
  try {
    delivery = await sendApprovedEmail(c.env, principal.company_id, finalDraft, {
      actionId: existing.id,
      decisionId,
      attemptNumber: Number(existing.retryCount ?? 0) + 1,
    });
  } catch (err) {
    await releaseClaimedAction(
      c.env.DB,
      principal.company_id,
      existing.id,
      previousStatus,
      new Date().toISOString(),
    );
    if (err instanceof DailySendLimitError) {
      return c.json({ error: err.message }, 429);
    }
    throw err;
  }

  const now = new Date().toISOString();
  const editDelta = computeDecisionEditDelta({
    originalDraft: storedDraft,
    finalDraft,
    nowIso: now,
  });

  await db.insert(actionDecisions).values({
    id: decisionId,
    companyId: principal.company_id,
    actionId: existing.id,
    userId: principal.user_id,
    decision: 'approve',
    editedDraftJson: JSON.stringify(finalDraft),
    editDeltaJson: JSON.stringify(editDelta),
    note: parsed.data.note ?? null,
    emailMessageId: delivery.message_id,
    deliveryMode: delivery.delivery_mode,
    createdAt: now,
  });

  await db
    .update(actions)
    .set({
      status: 'done',
      draftJson: JSON.stringify(finalDraft),
      updatedAt: now,
    })
    .where(and(eq(actions.companyId, principal.company_id), eq(actions.id, existing.id)));

  await writeAuditEvent(c.env.DB, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'approve_action',
    resourceType: 'action',
    resourceId: existing.id,
    metadata: {
      playbook: existing.playbook,
      decision_id: decisionId,
      edited_draft: Boolean(parsed.data.draft),
    },
  });

  await writeAuditEvent(c.env.DB, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'send_email',
    resourceType: 'action',
    resourceId: existing.id,
    metadata: {
      to: finalDraft.to,
      delivery_mode: delivery.delivery_mode,
      message_id: delivery.message_id,
    },
  });

  fireAndForget(
    c,
    logOutcomeToDreaming(c.env, principal, {
      decision: 'approve',
      action_id: existing.id,
      playbook: existing.playbook,
      subject_name: existing.subjectName,
      impact_gbp: Number((existing.impactPence / 100).toFixed(2)),
      note: parsed.data.note ?? null,
      edited_draft: Boolean(parsed.data.draft),
      delivery_mode: delivery.delivery_mode,
    }),
  );

  return sendGovernedJson(c, {
    action_id: existing.id,
    status: 'done',
    decision_id: decisionId,
    delivery,
    draft: finalDraft,
  });
});

actionRoutes.post('/actions/:id/dismiss', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  const actionId = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = DismissActionInputSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Dismiss reason is required', details: parsed.error.flatten() }, 400);
  }

  const rowFilter = getRowFilter(principal);
  const db = drizzle(c.env.DB);
  const existing = await loadScopedAction(db, rowFilter.company_id, actionId, rowFilter.rep_code);
  if (!existing) {
    return c.json({ error: 'Action not found' }, 404);
  }

  if (!canApprovePlaybook(principal.role, existing.playbook)) {
    return c.json(
      { error: `Forbidden: role ${principal.role} cannot dismiss ${existing.playbook} actions` },
      403,
    );
  }

  if (existing.status === 'done' || existing.status === 'resolved') {
    return c.json({ error: `Cannot dismiss action in status ${existing.status}` }, 409);
  }

  const now = new Date().toISOString();
  const decisionId = randomId('dec');
  const dismissDelta = computeDecisionEditDelta({
    dismissReason: parsed.data.reason,
    nowIso: now,
  });

  await db.insert(actionDecisions).values({
    id: decisionId,
    companyId: principal.company_id,
    actionId: existing.id,
    userId: principal.user_id,
    decision: 'dismiss',
    editedDraftJson: null,
    editDeltaJson: JSON.stringify(dismissDelta),
    note: parsed.data.reason,
    emailMessageId: null,
    deliveryMode: null,
    createdAt: now,
  });

  await db
    .update(actions)
    .set({ status: 'dismissed', updatedAt: now })
    .where(and(eq(actions.companyId, principal.company_id), eq(actions.id, existing.id)));

  await writeAuditEvent(c.env.DB, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'dismiss_action',
    resourceType: 'action',
    resourceId: existing.id,
    metadata: { reason: parsed.data.reason, decision_id: decisionId },
  });

  fireAndForget(
    c,
    logOutcomeToDreaming(c.env, principal, {
      decision: 'dismiss',
      action_id: existing.id,
      playbook: existing.playbook,
      subject_name: existing.subjectName,
      impact_gbp: Number((existing.impactPence / 100).toFixed(2)),
      note: parsed.data.reason,
    }),
  );

  return sendGovernedJson(c, {
    action_id: existing.id,
    status: 'dismissed',
    decision_id: decisionId,
  });
});

actionRoutes.post('/actions/:id/schedule', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  const actionId = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = ScheduleActionInputSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid schedule payload', details: parsed.error.flatten() }, 400);
  }

  const rowFilter = getRowFilter(principal);
  const db = drizzle(c.env.DB);
  const existing = await loadScopedAction(db, rowFilter.company_id, actionId, rowFilter.rep_code);
  if (!existing) {
    return c.json({ error: 'Action not found' }, 404);
  }

  if (!canApprovePlaybook(principal.role, existing.playbook)) {
    return c.json(
      { error: `Forbidden: role ${principal.role} cannot schedule ${existing.playbook} actions` },
      403,
    );
  }

  if (existing.status === 'done' || existing.status === 'resolved' || existing.status === 'dismissed') {
    return c.json({ error: `Cannot schedule action in status ${existing.status}` }, 409);
  }

  const storedDraft = EmailDraftSchema.parse(JSON.parse(existing.draftJson));
  const finalDraft = parsed.data.draft ? EmailDraftSchema.parse(parsed.data.draft) : storedDraft;
  const now = new Date().toISOString();
  const decisionId = randomId('dec');
  const schedDelta = computeDecisionEditDelta({
    originalDraft: storedDraft,
    finalDraft,
    scheduledFor: parsed.data.scheduled_for,
    nowIso: now,
  });

  await db.insert(actionDecisions).values({
    id: decisionId,
    companyId: principal.company_id,
    actionId: existing.id,
    userId: principal.user_id,
    decision: 'schedule',
    editedDraftJson: JSON.stringify(finalDraft),
    editDeltaJson: JSON.stringify(schedDelta),
    note: parsed.data.note ?? null,
    emailMessageId: null,
    deliveryMode: null,
    createdAt: now,
  });

  await db
    .update(actions)
    .set({
      status: 'scheduled',
      scheduledFor: parsed.data.scheduled_for,
      draftJson: JSON.stringify(finalDraft),
      updatedAt: now,
    })
    .where(and(eq(actions.companyId, principal.company_id), eq(actions.id, existing.id)));

  await writeAuditEvent(c.env.DB, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'schedule_action',
    resourceType: 'action',
    resourceId: existing.id,
    metadata: {
      scheduled_for: parsed.data.scheduled_for,
      decision_id: decisionId,
    },
  });

  fireAndForget(
    c,
    logOutcomeToDreaming(c.env, principal, {
      decision: 'schedule',
      action_id: existing.id,
      playbook: existing.playbook,
      subject_name: existing.subjectName,
      impact_gbp: Number((existing.impactPence / 100).toFixed(2)),
      note: parsed.data.note ?? null,
      edited_draft: Boolean(parsed.data.draft),
      scheduled_for: parsed.data.scheduled_for,
    }),
  );

  return sendGovernedJson(c, {
    action_id: existing.id,
    status: 'scheduled',
    scheduled_for: parsed.data.scheduled_for,
    decision_id: decisionId,
  });
});
