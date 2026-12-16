import type { ActionUrgency, EmailDraft, EvidenceRow, PlaybookName } from '@yastr/ontology';

export interface CrosswalkEntry {
  company_id: string;
  source_system: string;
  entity_type: string;
  source_id: string;
  golden_id: string;
  match_key: string;
  first_seen_run_id: string;
  created_at: string;
}

export interface CrosswalkRedirect {
  from_golden_id: string;
  to_golden_id: string;
}

export interface DataCheckResult {
  check_name: string;
  passed: boolean;
  actual_value: string;
  threshold: string;
  details: Record<string, unknown>;
}

export interface GeneratedActionDraft {
  id: string;
  company_id: string;
  playbook: PlaybookName;
  action_type: 'send_email';
  subject_type: 'customer';
  subject_id: string;
  subject_name: string;
  rep_code: string;
  title: string;
  impact_pence: number;
  urgency: ActionUrgency;
  evidence: EvidenceRow[];
  draft: EmailDraft;
  run_id: string;
}

export interface TrackableAction {
  id: string;
  playbook: PlaybookName;
  subject_id: string;
  status: 'approved' | 'done';
  approved_at: string;
  evidence: EvidenceRow[];
  already_recovered_pence: number;
  already_recorded_keys: string[];
}

export interface DetectedOutcome {
  id: string;
  action_id: string;
  outcome_type: 'invoice_paid' | 'customer_reordered';
  recovered_pence: number;
  evidence: Record<string, unknown>;
  detected_run_id: string;
  detected_at: string;
  resolves_action: boolean;
}

export interface PipelineRunRequest {
  company_id: string;
  run_id: string;
  as_of_date: string; // YYYY-MM-DD
  transform_version?: string;
  existing_crosswalk: CrosswalkEntry[];
  crosswalk_redirects: CrosswalkRedirect[];
  trackable_actions: TrackableAction[];
}

export interface PipelineRunResult {
  run_id: string;
  company_id: string;
  status: 'succeeded' | 'failed_checks' | 'failed';
  transform_version: string;
  raw_prefix: string;
  ont_prefix: string | null;
  as_of_date: string;
  checks: DataCheckResult[];
  new_crosswalk_entries: CrosswalkEntry[];
  row_counts: Record<string, number>;
  generated_actions: GeneratedActionDraft[];
  detected_outcomes: DetectedOutcome[];
  resolved_action_ids: string[];
  error_message: string | null;
}
