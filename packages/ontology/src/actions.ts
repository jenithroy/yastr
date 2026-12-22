import { z } from 'zod';
import { IsoDateTimeSchema, MoneySchema } from './primitives.js';

export const PlaybookNameSchema = z.enum([
  'overdue_invoices',
  'dormant_accounts',
  'credit_limit_breach',
  'stockout_risk',
  'margin_erosion',
]);
export type PlaybookName = z.infer<typeof PlaybookNameSchema>;

export const AutonomyTierSchema = z.union([z.literal(0), z.literal(1), z.literal(2)]);
export type AutonomyTier = z.infer<typeof AutonomyTierSchema>;

export const ActionTypeSchema = z.enum(['send_email']);
export type ActionType = z.infer<typeof ActionTypeSchema>;

export const ActionStatusSchema = z.enum([
  'open',
  'approved',
  'scheduled',
  'done',
  'dismissed',
  'resolved',
]);
export type ActionStatus = z.infer<typeof ActionStatusSchema>;

export const ActionUrgencySchema = z.enum(['high', 'medium', 'low']);
export type ActionUrgency = z.infer<typeof ActionUrgencySchema>;

export const EmailDraftSchema = z.object({
  to: z.string().email(),
  contact_name: z.string().min(1),
  subject: z.string().min(1).max(200),
  body: z.string().min(1).max(8000),
});
export type EmailDraft = z.infer<typeof EmailDraftSchema>;

export const EvidenceRowSchema = z.object({
  label: z.string().min(1),
  source_system: z.string().min(1),
  source_id: z.string().min(1),
  synced_at: IsoDateTimeSchema,
  fields: z.record(z.union([z.string(), z.number(), z.boolean(), z.null(), MoneySchema])),
});
export type EvidenceRow = z.infer<typeof EvidenceRowSchema>;

export const ActionOutcomeSchema = z.object({
  id: z.string().min(1),
  outcome_type: z.enum(['invoice_paid', 'customer_reordered']),
  recovered: MoneySchema,
  detected_run_id: z.string().min(1),
  detected_at: IsoDateTimeSchema,
  evidence: z.record(z.unknown()),
});
export type ActionOutcome = z.infer<typeof ActionOutcomeSchema>;

export const ActionRecordSchema = z.object({
  id: z.string().min(1),
  company_id: z.string().min(1),
  playbook: PlaybookNameSchema,
  action_type: ActionTypeSchema,
  subject_type: z.enum(['customer', 'product', 'supplier']),
  subject_id: z.string().min(1),
  subject_name: z.string().min(1),
  rep_code: z.string().min(1),
  title: z.string().min(1),
  impact: MoneySchema,
  urgency: ActionUrgencySchema,
  status: ActionStatusSchema,
  evidence: z.array(EvidenceRowSchema),
  draft: EmailDraftSchema,
  scheduled_for: IsoDateTimeSchema.nullable(),
  run_id: z.string().min(1),
  created_at: IsoDateTimeSchema,
  updated_at: IsoDateTimeSchema,
  outcomes: z.array(ActionOutcomeSchema).default([]),
});
export type ActionRecord = z.infer<typeof ActionRecordSchema>;

export const ApproveActionInputSchema = z.object({
  draft: EmailDraftSchema.optional(),
  note: z.string().max(1000).optional(),
});
export type ApproveActionInput = z.infer<typeof ApproveActionInputSchema>;

export const DismissActionInputSchema = z.object({
  reason: z.string().min(1).max(1000),
});
export type DismissActionInput = z.infer<typeof DismissActionInputSchema>;

export const ScheduleActionInputSchema = z.object({
  scheduled_for: IsoDateTimeSchema,
  draft: EmailDraftSchema.optional(),
  note: z.string().max(1000).optional(),
});
export type ScheduleActionInput = z.infer<typeof ScheduleActionInputSchema>;

export function buildActionHashKey(
  companyId: string,
  playbook: PlaybookName,
  actionType: ActionType,
  subjectId: string,
): string {
  return `${companyId}|${playbook}|${actionType}|${subjectId}`;
}

export async function computeDeterministicActionId(
  companyId: string,
  playbook: PlaybookName,
  actionType: ActionType,
  subjectId: string,
): Promise<string> {
  const input = buildActionHashKey(companyId, playbook, actionType, subjectId);
  const encoded = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `act_${hex.slice(0, 24)}`;
}
