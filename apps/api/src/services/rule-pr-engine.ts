import { and, desc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import type { EmailDraft } from '@yastr/ontology';
import {
  actionDecisions,
  actionOutcomes,
  actions,
  rulePullRequests,
  ruleVersions,
  users,
} from '../db/schema.js';
import { randomId } from '../lib/crypto.js';
import { writeAuditEvent } from '../middleware/audit.js';
import {
  getEffectivePlaybookRules,
  upsertPlaybookRule,
  type PlaybookKey,
} from './native-compiler.js';

export type DismissCategory =
  | 'too_early'
  | 'small_balance'
  | 'disputed'
  | 'already_paid'
  | 'wrong_contact'
  | 'other';

export interface DecisionEditDelta {
  subject_changed: boolean;
  body_changed: boolean;
  to_changed: boolean;
  subject_delta_chars: number;
  body_delta_chars: number;
  schedule_delay_days?: number;
  dismiss_category?: DismissCategory;
  dismiss_note?: string;
}

export interface RuleDiffEntry {
  field: string;
  before: string | number | boolean;
  after: string | number | boolean;
  unit?: string;
}

export interface RulePrEvidence {
  sample_size: number;
  approved_count: number;
  dismissed_count: number;
  scheduled_count: number;
  dismiss_rate_pct: number;
  edit_rate_pct: number;
  avg_schedule_delay_days: number;
  recovered_gbp: number;
  estimated_noise_reduction_pct: number;
}

export interface RulePrRecord {
  id: string;
  playbook: PlaybookKey;
  base_version: number;
  proposed_version: number;
  status: 'open' | 'promoted' | 'rejected' | 'superseded';
  title: string;
  rationale: string;
  diff: RuleDiffEntry[];
  proposed_config: Record<string, unknown>;
  proposed_subject_template: string | null;
  proposed_body_template: string | null;
  evidence: RulePrEvidence;
  created_at: string;
  decided_by_name: string | null;
  decided_at: string | null;
  decision_note: string | null;
}

export interface RuleVersionRecord {
  id: string;
  playbook: PlaybookKey;
  version: number;
  enabled: boolean;
  config: Record<string, unknown>;
  subject_template: string;
  body_template: string;
  change_source: 'manual_edit' | 'rule_pr_promoted' | 'rollback';
  pr_id: string | null;
  created_by_name: string | null;
  created_at: string;
}

/**
 * Classifies operator dismissal notes into structured categories for rule tuning telemetry.
 */
export function classifyDismissReason(reason: string): DismissCategory {
  const lower = reason.toLowerCase();
  if (/(early|soon|wait|grace|give.*days|few days|not yet|too quick)/.test(lower)) {
    return 'too_early';
  }
  if (/(small|tiny|minor|under|trivial|below|low value|ignore amount)/.test(lower)) {
    return 'small_balance';
  }
  if (/(disput|damage|credit note|query|issue|complaint|hold)/.test(lower)) {
    return 'disputed';
  }
  if (/(paid|settled|cleared|bacs|remittance|received)/.test(lower)) {
    return 'already_paid';
  }
  if (/(wrong email|wrong contact|bounce|left company|invalid)/.test(lower)) {
    return 'wrong_contact';
  }
  return 'other';
}

/**
 * Computes a structured edit telemetry payload for approve, schedule, or dismiss decisions.
 */
export function computeDecisionEditDelta(params: {
  originalDraft?: EmailDraft;
  finalDraft?: EmailDraft;
  scheduledFor?: string;
  nowIso?: string;
  dismissReason?: string;
}): DecisionEditDelta {
  const orig = params.originalDraft;
  const fin = params.finalDraft ?? orig;

  const subjectChanged = Boolean(orig && fin && orig.subject.trim() !== fin.subject.trim());
  const bodyChanged = Boolean(orig && fin && orig.body.trim() !== fin.body.trim());
  const toChanged = Boolean(orig && fin && orig.to.trim().toLowerCase() !== fin.to.trim().toLowerCase());

  const delta: DecisionEditDelta = {
    subject_changed: subjectChanged,
    body_changed: bodyChanged,
    to_changed: toChanged,
    subject_delta_chars: orig && fin ? fin.subject.length - orig.subject.length : 0,
    body_delta_chars: orig && fin ? fin.body.length - orig.body.length : 0,
  };

  if (params.scheduledFor) {
    const nowMs = Date.parse(params.nowIso ?? new Date().toISOString());
    const schedMs = Date.parse(params.scheduledFor);
    if (Number.isFinite(nowMs) && Number.isFinite(schedMs)) {
      delta.schedule_delay_days = Math.max(0, Math.round((schedMs - nowMs) / 86_400_000));
    }
  }

  if (params.dismissReason) {
    delta.dismiss_category = classifyDismissReason(params.dismissReason);
    delta.dismiss_note = params.dismissReason.slice(0, 240);
  }

  return delta;
}

function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/**
 * Deterministic Rule PR Analyzer (SPEC 02):
 * Reads human decisions, edit deltas, and verified £ outcomes to open diffable,
 * backtested Rule PRs without ever mutating active rules silently.
 */
export async function analyzeAndProposeRulePrs(
  d1: D1Database,
  companyId: string,
): Promise<{
  created_prs: RulePrRecord[];
  open_prs: RulePrRecord[];
  telemetry: Record<PlaybookKey, RulePrEvidence>;
}> {
  const db = drizzle(d1);
  const now = new Date().toISOString();

  const [effectiveRules, companyActions, companyDecisions, companyOutcomes, existingOpenPrs] =
    await Promise.all([
      getEffectivePlaybookRules(d1, companyId),
      db.select().from(actions).where(eq(actions.companyId, companyId)),
      db
        .select()
        .from(actionDecisions)
        .where(eq(actionDecisions.companyId, companyId))
        .orderBy(desc(actionDecisions.createdAt)),
      db.select().from(actionOutcomes).where(eq(actionOutcomes.companyId, companyId)),
      db
        .select()
        .from(rulePullRequests)
        .where(and(eq(rulePullRequests.companyId, companyId), eq(rulePullRequests.status, 'open'))),
    ]);

  const actionMap = new Map(companyActions.map((a) => [a.id, a]));
  const recoveredByAction = new Map<string, number>();
  for (const out of companyOutcomes) {
    recoveredByAction.set(out.actionId, (recoveredByAction.get(out.actionId) ?? 0) + out.recoveredPence);
  }

  const openSignatureSet = new Set(
    existingOpenPrs.map((pr) => `${pr.playbook}:${pr.baseVersion}:${pr.diffJson}`),
  );

  const createdIds: string[] = [];

  const computePlaybookTelemetry = (pb: PlaybookKey) => {
    const pbDecisions = companyDecisions.filter((d) => actionMap.get(d.actionId)?.playbook === pb);
    const approved = pbDecisions.filter((d) => d.decision === 'approve');
    const dismissed = pbDecisions.filter((d) => d.decision === 'dismiss');
    const scheduled = pbDecisions.filter((d) => d.decision === 'schedule');

    const deltas = pbDecisions.map((d) => ({
      decision: d,
      action: actionMap.get(d.actionId),
      delta: parseJsonSafe<Partial<DecisionEditDelta>>(d.editDeltaJson, {}),
    }));

    const editedCount = deltas.filter(
      (x) =>
        (x.decision.decision === 'approve' || x.decision.decision === 'schedule') &&
        (x.delta.subject_changed || x.delta.body_changed),
    ).length;

    const scheduleDelays = deltas
      .filter((x) => x.decision.decision === 'schedule' && typeof x.delta.schedule_delay_days === 'number')
      .map((x) => x.delta.schedule_delay_days!);
    const avgDelay =
      scheduleDelays.length > 0
        ? Math.round((scheduleDelays.reduce((a, b) => a + b, 0) / scheduleDelays.length) * 10) / 10
        : 0;

    const pbActionIds = new Set(companyActions.filter((a) => a.playbook === pb).map((a) => a.id));
    let recoveredPence = 0;
    for (const id of pbActionIds) {
      recoveredPence += recoveredByAction.get(id) ?? 0;
    }

    const sampleSize = pbDecisions.length;
    const dismissRatePct = sampleSize > 0 ? Math.round((dismissed.length / sampleSize) * 100) : 0;
    const editDenom = approved.length + scheduled.length;
    const editRatePct = editDenom > 0 ? Math.round((editedCount / editDenom) * 100) : 0;

    return {
      deltas,
      approved,
      dismissed,
      scheduled,
      evidence: {
        sample_size: sampleSize,
        approved_count: approved.length,
        dismissed_count: dismissed.length,
        scheduled_count: scheduled.length,
        dismiss_rate_pct: dismissRatePct,
        edit_rate_pct: editRatePct,
        avg_schedule_delay_days: avgDelay,
        recovered_gbp: Math.round(recoveredPence) / 100,
        estimated_noise_reduction_pct: 0,
      } satisfies RulePrEvidence,
    };
  };

  const overdueStats = computePlaybookTelemetry('overdue_invoices');
  const dormantStats = computePlaybookTelemetry('dormant_accounts');

  async function maybeInsertPr(params: {
    playbook: PlaybookKey;
    baseVersion: number;
    title: string;
    rationale: string;
    diff: RuleDiffEntry[];
    proposedConfig: Record<string, unknown>;
    proposedSubjectTemplate?: string | null;
    proposedBodyTemplate?: string | null;
    evidence: RulePrEvidence;
  }) {
    const diffJson = JSON.stringify(params.diff);
    const sig = `${params.playbook}:${params.baseVersion}:${diffJson}`;
    if (openSignatureSet.has(sig)) return;

    const prId = randomId('rpr');
    await db.insert(rulePullRequests).values({
      id: prId,
      companyId,
      playbook: params.playbook,
      baseVersion: params.baseVersion,
      proposedVersion: params.baseVersion + 1,
      status: 'open',
      title: params.title,
      rationale: params.rationale,
      diffJson,
      proposedConfigJson: JSON.stringify(params.proposedConfig),
      proposedSubjectTemplate: params.proposedSubjectTemplate ?? null,
      proposedBodyTemplate: params.proposedBodyTemplate ?? null,
      evidenceJson: JSON.stringify(params.evidence),
      createdAt: now,
      decidedBy: null,
      decidedAt: null,
      decisionNote: null,
    });
    openSignatureSet.add(sig);
    createdIds.push(prId);
  }

  // ---- SIGNAL 1: Overdue chases dismissed too early or consistently delayed via schedule ----
  const overdueRule = effectiveRules.overdue_invoices;
  const tooEarlyDismisses = overdueStats.deltas.filter(
    (x) =>
      x.decision.decision === 'dismiss' &&
      (x.delta.dismiss_category === 'too_early' ||
        (x.decision.note && classifyDismissReason(x.decision.note) === 'too_early')),
  );
  if (
    overdueStats.evidence.sample_size >= 3 &&
    (tooEarlyDismisses.length >= 2 ||
      overdueStats.evidence.avg_schedule_delay_days >= 2 ||
      overdueStats.evidence.dismiss_rate_pct >= 40)
  ) {
    const bumpDays = Math.max(
      3,
      Math.min(14, Math.round(overdueStats.evidence.avg_schedule_delay_days || 4)),
    );
    const nextMinDays = Math.min(30, overdueRule.config.min_days_overdue + bumpDays);
    if (nextMinDays > overdueRule.config.min_days_overdue) {
      const nextHighDays = Math.max(overdueRule.config.high_urgency_days, nextMinDays + 7);
      const proposedConfig = {
        ...overdueRule.config,
        min_days_overdue: nextMinDays,
        high_urgency_days: nextHighDays,
      };
      const diff: RuleDiffEntry[] = [
        {
          field: 'min_days_overdue',
          before: overdueRule.config.min_days_overdue,
          after: nextMinDays,
          unit: 'days',
        },
      ];
      if (nextHighDays !== overdueRule.config.high_urgency_days) {
        diff.push({
          field: 'high_urgency_days',
          before: overdueRule.config.high_urgency_days,
          after: nextHighDays,
          unit: 'days',
        });
      }
      const noiseReduction = Math.min(
        85,
        Math.max(15, overdueStats.evidence.dismiss_rate_pct || 25),
      );
      await maybeInsertPr({
        playbook: 'overdue_invoices',
        baseVersion: overdueRule.version,
        title: `Raise overdue chase grace period to ${nextMinDays} days`,
        rationale: `Observed ${tooEarlyDismisses.length} early dismissals, ${overdueStats.evidence.dismiss_rate_pct}% dismiss rate, and ${overdueStats.evidence.avg_schedule_delay_days}d avg schedule delay across ${overdueStats.evidence.sample_size} decisions. Waiting ${nextMinDays} days overdue reduces premature Inbox noise.`,
        diff,
        proposedConfig,
        evidence: {
          ...overdueStats.evidence,
          estimated_noise_reduction_pct: noiseReduction,
        },
      });
    }
  }

  // ---- SIGNAL 2: Small-balance overdue invoices frequently dismissed ----
  const smallBalanceDismisses = overdueStats.deltas.filter(
    (x) =>
      x.decision.decision === 'dismiss' &&
      (x.delta.dismiss_category === 'small_balance' ||
        (x.decision.note && classifyDismissReason(x.decision.note) === 'small_balance') ||
        (x.action && x.action.impactPence <= 25_000)),
  );
  if (smallBalanceDismisses.length >= 2 && overdueRule.config.min_balance_pence < 25_000) {
    const nextFloorPence = 25_000; // £250.00
    const proposedConfig = {
      ...overdueRule.config,
      min_balance_pence: nextFloorPence,
    };
    await maybeInsertPr({
      playbook: 'overdue_invoices',
      baseVersion: overdueRule.version,
      title: 'Set £250 minimum open balance floor for overdue chases',
      rationale: `Operators dismissed ${smallBalanceDismisses.length} low-value overdue chases. Adding a £250 floor focuses credit control on material working-capital recovery.`,
      diff: [
        {
          field: 'min_balance_pence',
          before: overdueRule.config.min_balance_pence,
          after: nextFloorPence,
          unit: 'pence (£250)',
        },
      ],
      proposedConfig,
      evidence: {
        ...overdueStats.evidence,
        estimated_noise_reduction_pct: Math.min(
          80,
          Math.round((smallBalanceDismisses.length / Math.max(1, overdueStats.evidence.sample_size)) * 100),
        ),
      },
    });
  }

  // ---- SIGNAL 3: Dormant accounts dismissed at high rate -> widen silence window ----
  const dormantRule = effectiveRules.dormant_accounts;
  if (
    dormantStats.evidence.sample_size >= 3 &&
    (dormantStats.evidence.dismiss_rate_pct >= 35 || dormantStats.evidence.avg_schedule_delay_days >= 3)
  ) {
    const nextSilent = Math.min(180, dormantRule.config.min_days_silent + 15);
    if (nextSilent > dormantRule.config.min_days_silent) {
      const nextHigh = Math.max(dormantRule.config.high_urgency_days, nextSilent + 30);
      const proposedConfig = {
        ...dormantRule.config,
        min_days_silent: nextSilent,
        high_urgency_days: nextHigh,
      };
      const diff: RuleDiffEntry[] = [
        {
          field: 'min_days_silent',
          before: dormantRule.config.min_days_silent,
          after: nextSilent,
          unit: 'days',
        },
      ];
      if (nextHigh !== dormantRule.config.high_urgency_days) {
        diff.push({
          field: 'high_urgency_days',
          before: dormantRule.config.high_urgency_days,
          after: nextHigh,
          unit: 'days',
        });
      }
      await maybeInsertPr({
        playbook: 'dormant_accounts',
        baseVersion: dormantRule.version,
        title: `Extend dormant silence threshold to ${nextSilent} days`,
        rationale: `Dormant reactivation alerts saw a ${dormantStats.evidence.dismiss_rate_pct}% dismiss rate across ${dormantStats.evidence.sample_size} decisions. Extending the silence window reduces false-positive nudges for slower ordering cycles.`,
        diff,
        proposedConfig,
        evidence: {
          ...dormantStats.evidence,
          estimated_noise_reduction_pct: Math.min(80, Math.max(20, dormantStats.evidence.dismiss_rate_pct)),
        },
      });
    }
  }

  const allOpen = await listRulePrs(d1, companyId, 'open');
  const createdPrs = allOpen.filter((p) => createdIds.includes(p.id));
  const creditStats = computePlaybookTelemetry('credit_limit_breach');
  const stockoutStats = computePlaybookTelemetry('stockout_risk');
  const marginStats = computePlaybookTelemetry('margin_erosion');

  return {
    created_prs: createdPrs,
    open_prs: allOpen,
    telemetry: {
      overdue_invoices: overdueStats.evidence,
      dormant_accounts: dormantStats.evidence,
      credit_limit_breach: creditStats.evidence,
      stockout_risk: stockoutStats.evidence,
      margin_erosion: marginStats.evidence,
    },
  };
}

export async function listRulePrs(
  d1: D1Database,
  companyId: string,
  status?: 'open' | 'promoted' | 'rejected' | 'superseded',
): Promise<RulePrRecord[]> {
  const db = drizzle(d1);
  const conditions = [eq(rulePullRequests.companyId, companyId)];
  if (status) {
    conditions.push(eq(rulePullRequests.status, status));
  }

  const rows = await db
    .select({
      pr: rulePullRequests,
      deciderName: users.name,
    })
    .from(rulePullRequests)
    .leftJoin(users, eq(rulePullRequests.decidedBy, users.id))
    .where(and(...conditions))
    .orderBy(desc(rulePullRequests.createdAt))
    .limit(50);

  return rows.map(({ pr, deciderName }) => ({
    id: pr.id,
    playbook: pr.playbook,
    base_version: pr.baseVersion,
    proposed_version: pr.proposedVersion,
    status: pr.status,
    title: pr.title,
    rationale: pr.rationale,
    diff: parseJsonSafe<RuleDiffEntry[]>(pr.diffJson, []),
    proposed_config: parseJsonSafe<Record<string, unknown>>(pr.proposedConfigJson, {}),
    proposed_subject_template: pr.proposedSubjectTemplate,
    proposed_body_template: pr.proposedBodyTemplate,
    evidence: parseJsonSafe<RulePrEvidence>(pr.evidenceJson, {
      sample_size: 0,
      approved_count: 0,
      dismissed_count: 0,
      scheduled_count: 0,
      dismiss_rate_pct: 0,
      edit_rate_pct: 0,
      avg_schedule_delay_days: 0,
      recovered_gbp: 0,
      estimated_noise_reduction_pct: 0,
    }),
    created_at: pr.createdAt,
    decided_by_name: deciderName ?? null,
    decided_at: pr.decidedAt,
    decision_note: pr.decisionNote,
  }));
}

export async function promoteRulePr(
  d1: D1Database,
  companyId: string,
  prId: string,
  userId: string,
  role: string,
  note?: string,
) {
  const db = drizzle(d1);
  const [pr] = await db
    .select()
    .from(rulePullRequests)
    .where(and(eq(rulePullRequests.companyId, companyId), eq(rulePullRequests.id, prId)))
    .limit(1);

  if (!pr) {
    return { error: 'Rule PR not found', status: 404 as const };
  }
  if (pr.status !== 'open') {
    return { error: `Rule PR is already ${pr.status}`, status: 409 as const };
  }

  const proposedConfig = parseJsonSafe<Record<string, unknown>>(pr.proposedConfigJson, {});
  const updatedRule = await upsertPlaybookRule(
    d1,
    companyId,
    pr.playbook,
    {
      config: proposedConfig,
      subject_template: pr.proposedSubjectTemplate ?? undefined,
      body_template: pr.proposedBodyTemplate ?? undefined,
    },
    userId,
    { changeSource: 'rule_pr_promoted', prId: pr.id },
  );

  const now = new Date().toISOString();
  await db
    .update(rulePullRequests)
    .set({
      status: 'promoted',
      decidedBy: userId,
      decidedAt: now,
      decisionNote: note ?? null,
    })
    .where(and(eq(rulePullRequests.companyId, companyId), eq(rulePullRequests.id, pr.id)));

  // Supersede any remaining stale open PRs for the same playbook
  await db
    .update(rulePullRequests)
    .set({
      status: 'superseded',
      decidedBy: userId,
      decidedAt: now,
      decisionNote: `Superseded by promoted PR ${pr.id}`,
    })
    .where(
      and(
        eq(rulePullRequests.companyId, companyId),
        eq(rulePullRequests.playbook, pr.playbook),
        eq(rulePullRequests.status, 'open'),
      ),
    );

  await writeAuditEvent(d1, {
    companyId,
    userId,
    role,
    eventType: 'rule_pr_promoted',
    resourceType: 'playbook_rule',
    resourceId: pr.playbook,
    metadata: {
      pr_id: pr.id,
      base_version: pr.baseVersion,
      new_version: updatedRule.version,
      note: note ?? null,
    },
  });

  return { status: 200 as const, pr_id: pr.id, rule: updatedRule };
}

export async function rejectRulePr(
  d1: D1Database,
  companyId: string,
  prId: string,
  userId: string,
  role: string,
  note?: string,
) {
  const db = drizzle(d1);
  const [pr] = await db
    .select()
    .from(rulePullRequests)
    .where(and(eq(rulePullRequests.companyId, companyId), eq(rulePullRequests.id, prId)))
    .limit(1);

  if (!pr) {
    return { error: 'Rule PR not found', status: 404 as const };
  }
  if (pr.status !== 'open') {
    return { error: `Rule PR is already ${pr.status}`, status: 409 as const };
  }

  const now = new Date().toISOString();
  await db
    .update(rulePullRequests)
    .set({
      status: 'rejected',
      decidedBy: userId,
      decidedAt: now,
      decisionNote: note ?? null,
    })
    .where(and(eq(rulePullRequests.companyId, companyId), eq(rulePullRequests.id, pr.id)));

  await writeAuditEvent(d1, {
    companyId,
    userId,
    role,
    eventType: 'rule_pr_rejected',
    resourceType: 'playbook_rule',
    resourceId: pr.playbook,
    metadata: { pr_id: pr.id, note: note ?? null },
  });

  return { status: 200 as const, pr_id: pr.id, pr_status: 'rejected' as const };
}

export async function listRuleVersions(
  d1: D1Database,
  companyId: string,
  playbook: PlaybookKey,
): Promise<RuleVersionRecord[]> {
  const db = drizzle(d1);
  const rows = await db
    .select({
      rv: ruleVersions,
      authorName: users.name,
    })
    .from(ruleVersions)
    .leftJoin(users, eq(ruleVersions.createdBy, users.id))
    .where(and(eq(ruleVersions.companyId, companyId), eq(ruleVersions.playbook, playbook)))
    .orderBy(desc(ruleVersions.version))
    .limit(30);

  return rows.map(({ rv, authorName }) => ({
    id: rv.id,
    playbook: rv.playbook,
    version: rv.version,
    enabled: rv.enabled,
    config: parseJsonSafe<Record<string, unknown>>(rv.configJson, {}),
    subject_template: rv.subjectTemplate,
    body_template: rv.bodyTemplate,
    change_source: rv.changeSource,
    pr_id: rv.prId,
    created_by_name: authorName ?? null,
    created_at: rv.createdAt,
  }));
}

export async function rollbackPlaybookRule(
  d1: D1Database,
  companyId: string,
  playbook: PlaybookKey,
  targetVersion: number,
  userId: string,
  role: string,
) {
  const db = drizzle(d1);
  const [snapshot] = await db
    .select()
    .from(ruleVersions)
    .where(
      and(
        eq(ruleVersions.companyId, companyId),
        eq(ruleVersions.playbook, playbook),
        eq(ruleVersions.version, targetVersion),
      ),
    )
    .limit(1);

  if (!snapshot) {
    return { error: `Version v${targetVersion} not found for ${playbook}`, status: 404 as const };
  }

  const restoredConfig = parseJsonSafe<Record<string, unknown>>(snapshot.configJson, {});
  const updatedRule = await upsertPlaybookRule(
    d1,
    companyId,
    playbook,
    {
      enabled: snapshot.enabled,
      config: restoredConfig,
      subject_template: snapshot.subjectTemplate,
      body_template: snapshot.bodyTemplate,
      autonomy_tier: (snapshot.autonomyTier === 0 || snapshot.autonomyTier === 1 || snapshot.autonomyTier === 2
        ? snapshot.autonomyTier
        : 1),
      max_auto_impact_pence: snapshot.maxAutoImpactPence,
      max_auto_daily: snapshot.maxAutoDaily,
    },
    userId,
    { changeSource: 'rollback', prId: null },
  );

  await writeAuditEvent(d1, {
    companyId,
    userId,
    role,
    eventType: 'rule_version_rollback',
    resourceType: 'playbook_rule',
    resourceId: playbook,
    metadata: {
      restored_from_version: targetVersion,
      new_version: updatedRule.version,
    },
  });

  return {
    status: 200 as const,
    restored_from_version: targetVersion,
    rule: updatedRule,
  };
}
