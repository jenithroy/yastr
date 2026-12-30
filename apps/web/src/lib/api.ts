import type {
  ActionStatus,
  ActionUrgency,
  ApiEnvelope,
  AutonomyTier,
  EmailDraft,
  EvidenceRow,
  Money,
  PlaybookName,
  Principal,
  Role,
  SourceTrace,
} from '@yastr/ontology';

export interface MePayload {
  principal: Principal;
  company: { id: string; name: string };
}

export interface ActionItem {
  id: string;
  company_id: string;
  playbook: PlaybookName;
  action_type: 'send_email';
  subject_type: 'customer' | 'product' | 'supplier';
  subject_id: string;
  subject_name: string;
  rep_code: string;
  title: string;
  impact: Money;
  recovered: Money;
  urgency: ActionUrgency;
  status: ActionStatus;
  can_approve: boolean;
  evidence: EvidenceRow[];
  draft: EmailDraft;
  scheduled_for: string | null;
  run_id: string;
  provenance?: ActionProvenance;
  created_at: string;
  updated_at: string;
  latest_decision: {
    decision: string;
    note: string | null;
    delivery_mode: string | null;
    email_message_id: string | null;
    created_at: string;
  } | null;
  outcomes: Array<{
    id: string;
    outcome_type: 'invoice_paid' | 'customer_reordered';
    recovered: Money;
    detected_run_id: string;
    detected_at: string;
    evidence: Record<string, unknown>;
  }>;
}

export interface ActionProvenance {
  source: 'native_compiler' | 'engine_pipeline';
  rule_version: number | null;
  rule_version_label: string | null;
  dq_run_id: string | null;
  dq_status: string | null;
  dq_checked_at: string | null;
  dq_waived: boolean;
  summary: string;
}

export interface PaymentDriftAssessment {
  drifting: boolean;
  days_late_baseline: number | null;
  days_late_recent: number | null;
  increase_days: number | null;
  reason: string;
}

export interface CustomerHistoryPoint {
  date: string;
  source: 'daily' | 'backfill' | 'live';
  revenue_12m: Money;
  /** Stripped for roles that may not see credit. */
  credit_used?: Money;
  overdue_balance: Money;
  days_late_avg: number | null;
  days_late_recent: number | null;
  days_late_baseline: number | null;
  order_gap_median: number | null;
  days_since_last_order: number | null;
  payment_drift: boolean;
}

export interface CustomerHistoryPayload {
  customer_id: string;
  available: boolean;
  reason?: string;
  points: CustomerHistoryPoint[];
  current: {
    revenue_12m: Money;
    credit_used?: Money;
    overdue_balance: Money;
    open_invoices: number;
    overdue_invoices: number;
    days_late_avg: number | null;
    days_late_recent: number | null;
    recent_sample: number;
    days_late_baseline: number | null;
    baseline_sample: number;
    order_gap_median: number | null;
    days_since_last_order: number | null;
    purchase_source: 'orders' | 'invoices' | 'none';
  } | null;
  change_30d: {
    compared_to: string;
    revenue_12m: Money;
    credit_used?: Money;
    overdue_balance: Money;
    days_late_avg: number | null;
  } | null;
  payment_drift: PaymentDriftAssessment | null;
}

export interface CompanyTrendsPayload {
  latest_date: string | null;
  compared_to: string | null;
  points: Array<{
    date: string;
    customers: number;
    revenue_12m: Money;
    credit_used?: Money;
    overdue_balance: Money;
    days_late_avg: number | null;
    drifting: number;
  }>;
  change_30d: {
    revenue_12m: { current: Money; previous: Money | null };
    credit_used?: { current: Money; previous: Money | null };
    overdue_balance: { current: Money; previous: Money | null };
    days_late_avg: { current: number | null; previous: number | null };
  } | null;
}

export interface PaymentDriftPayload {
  total: number;
  credit_used?: Money;
  items: Array<{
    customer_id: string;
    customer_name: string;
    rep_code: string;
    snapshot_date: string;
    days_late_baseline: number;
    days_late_recent: number;
    increase_days: number;
    recent_sample: number;
    baseline_sample: number;
    credit_used?: Money;
    overdue_balance: Money;
  }>;
}

export interface HistoryRebuildSummary {
  company_id: string;
  customers: number;
  daily_rows: number;
  backfilled_customers: number;
  backfill_rows: number;
  drifting: number;
}

export interface DqThresholds {
  max_drop_pct: number;
  drop_min_prior_rows: number;
  max_orphan_invoices: number;
  max_bad_balances: number;
  override_ttl_days: number;
}

export interface DqOverrideInfo {
  id: string;
  run_id: string;
  reason: string;
  created_by: string;
  created_at: string;
  expires_at: string;
  accepted: Record<string, number>;
}

export type AlertKind = 'dq_breaker_tripped' | 'scheduled_action_exhausted' | 'accounting_sync_failed';

export interface AlertItem {
  id: string;
  kind: AlertKind;
  severity: 'critical' | 'warning';
  title: string;
  detail: string;
  resource_type: string | null;
  resource_id: string | null;
  status: 'open' | 'acknowledged' | 'resolved';
  occurrences: number;
  email_status: 'pending' | 'sent' | 'skipped' | 'failed';
  email_error: string | null;
  emailed_at: string | null;
  first_seen_at: string;
  last_seen_at: string;
  acknowledged_by: string | null;
  acknowledged_at: string | null;
  resolved_at: string | null;
}

export interface CrosswalkRekeySummary {
  dry_run: boolean;
  scanned: number;
  legacy_rows: number;
  rekeyed: number;
  unchanged: number;
  unresolved: Array<{ source_system: string; source_id: string; golden_id: string }>;
  samples: Array<{ golden_id: string; from: string; to: string }>;
}

export interface ActionsListPayload {
  summary: {
    open_impact: Money;
    total_recovered: Money;
    counts_by_status: Record<string, number>;
  };
  items: ActionItem[];
}

export interface CustomerSummaryItem {
  id: string;
  name: string;
  postcode: string;
  terms_days: number;
  credit_limit?: Money;
  max_discount: number;
  rep_code: string;
  sources: SourceTrace[];
  metrics: {
    revenue_12m: Money;
    gross_margin_12m?: Money;
    days_late_avg: number;
    order_gap_median: number | null;
    days_since_last_order: number | null;
    credit_used?: Money;
  };
}

export interface CustomerProfilePayload {
  object_type: 'customer';
  object: {
    id: string;
    company_id: string;
    name: string;
    postcode: string;
    terms_days: number;
    credit_limit?: Money;
    max_discount: number;
    rep_code: string;
    sources: SourceTrace[];
  };
  metrics: {
    revenue_12m: Money;
    gross_margin_12m?: Money;
    days_late_avg: number;
    order_gap_median: number | null;
    days_since_last_order: number | null;
    credit_used?: Money;
  };
  linked: {
    rep: { code: string; name: string } | null;
    accounts: Array<{
      id: string;
      erp_account_no: string;
      source_system: string;
      source: SourceTrace;
    }>;
    contacts: Array<{
      id: string;
      person: string;
      email: string;
      phone: string | null;
      notes: string | null;
      is_primary: boolean;
      source: SourceTrace;
    }>;
    orders: Array<{
      id: string;
      order_number: string;
      order_date: string;
      total_amount: Money;
      source: SourceTrace;
    }>;
    invoices: Array<{
      id: string;
      invoice_number: string;
      invoice_date: string;
      due_date: string;
      amount: Money;
      open_balance: Money;
      source: SourceTrace;
    }>;
    payments: Array<{
      id: string;
      invoice_id: string;
      payment_date: string;
      amount: Money;
      source: SourceTrace;
    }>;
  };
  notes: Array<{
    id: string;
    body: string;
    author_name: string;
    created_at: string;
  }>;
  actions: Array<{
    id: string;
    playbook: PlaybookName;
    title: string;
    status: ActionStatus;
    urgency: ActionUrgency;
    impact: Money;
    recovered: Money;
    can_approve: boolean;
    updated_at: string;
  }>;
}

export interface PipelineRunItem {
  run_id: string;
  status: string;
  transform_version: string;
  raw_prefix: string;
  ont_prefix: string | null;
  row_counts: Record<string, number> | null;
  started_at: string;
  finished_at: string | null;
  error_message: string | null;
}

export interface DataCheckItem {
  id: string;
  run_id: string;
  check_name: string;
  passed: boolean;
  actual_value: string;
  threshold: string;
  checked_at: string;
}

export interface CrmAccountSummary {
  id: string;
  name: string;
  postcode: string;
  terms_days: number;
  credit_limit?: Money;
  max_discount: number;
  rep_code: string;
  source_system: string;
  dispute_paused: boolean;
  dispute_reason: string | null;
  native_open_balance: Money;
  native_overdue_count: number;
  open_tasks_count: number;
  metrics: CustomerSummaryItem['metrics'] | null;
}

export interface CrmTaskItem {
  id: string;
  customer_id: string | null;
  customer_name: string | null;
  assigned_rep_code: string;
  title: string;
  due_date: string | null;
  status: 'open' | 'done';
  created_at: string;
  completed_at: string | null;
}

export interface CrmAccountDetailPayload {
  account: {
    id: string;
    name: string;
    postcode: string;
    terms_days: number;
    credit_limit?: Money;
    max_discount: number;
    rep_code: string;
    source_system: string;
    dispute_paused: boolean;
    dispute_reason: string | null;
    metrics: CustomerSummaryItem['metrics'] | null;
  };
  contacts: Array<{
    id: string;
    person: string;
    email: string;
    phone: string | null;
    notes: string | null;
    is_primary: boolean;
    source_system: string;
  }>;
  orders: Array<{
    id: string;
    order_number: string;
    order_date: string;
    total_amount: Money;
    status: string;
    notes?: string | null;
    source_system: string;
  }>;
  invoices: Array<{
    id: string;
    invoice_number: string;
    invoice_date: string;
    due_date: string;
    amount: Money;
    open_balance: Money;
    status: string;
    source_system: string;
  }>;
  payments: Array<{
    id: string;
    invoice_id: string;
    payment_date: string;
    amount: Money;
    reference?: string | null;
    source_system: string;
  }>;
  tasks: CrmTaskItem[];
  notes: Array<{
    id: string;
    body: string;
    author_name: string;
    created_at: string;
  }>;
  actions: Array<{
    id: string;
    playbook: PlaybookName;
    title: string;
    status: ActionStatus;
    urgency: ActionUrgency;
    impact: Money;
    updated_at: string;
  }>;
}

export interface CrmRulesPayload {
  schema_version: string;
  autopilot_paused: boolean;
  last_sync_run: {
    run_id: string;
    status: string;
    finished_at: string | null;
  } | null;
  rules: Array<{
    id: PlaybookName;
    name: string;
    version: string;
    enabled: boolean;
    autonomy_tier: AutonomyTier;
    max_auto_impact_pence: number;
    max_auto_daily: number;
    trigger: string;
    approvers: string[];
    config: Record<string, number>;
    subject_template: string;
    body_template: string;
    updated_at: string | null;
    stats: {
      total: number;
      open: number;
      completed: number;
      recovered: Money;
    };
  }>;
}

export interface CompilePreviewItem {
  action_id: string;
  playbook: PlaybookName;
  operation: 'insert' | 'update';
  subject_id: string;
  subject_name: string;
  title: string;
  impact_pence: number;
  urgency: ActionUrgency;
  draft: EmailDraft;
}

export interface NativeCompilePayload {
  dry_run: boolean;
  overdue_actions_upserted: number;
  overdue_actions_updated: number;
  dormant_actions_upserted: number;
  dormant_actions_updated: number;
  credit_breach_actions_upserted?: number;
  credit_breach_actions_updated?: number;
  stockout_actions_upserted?: number;
  stockout_actions_updated?: number;
  margin_erosion_actions_upserted?: number;
  margin_erosion_actions_updated?: number;
  skipped_disputed: number;
  skipped_duplicate_subject: number;
  resolved_actions: number;
  /** True when a DQ circuit breaker tripped; no actions were written. */
  frozen: boolean;
  frozen_reason: string | null;
  failed_gates: string[];
  dq_run_id: string | null;
  dq_gates?: { run_id: string; passed: boolean; status: 'succeeded' | 'failed_checks'; failed_gates: string[] };
  preview?: CompilePreviewItem[];
}

export function describeFrozenCompile(payload: Pick<NativeCompilePayload, 'frozen' | 'failed_gates'>): string | null {
  if (!payload.frozen) return null;
  const gates = payload.failed_gates.length > 0 ? payload.failed_gates.join(', ') : 'data-quality gates';
  return `Action generation is frozen: DQ circuit breaker tripped (${gates}). Fix the ledger data and re-run DQ checks in the Crosswalk console to unfreeze.`;
}

export interface TeamPayload {
  users: Array<{
    id: string;
    email: string;
    name: string;
    role: Role;
    rep_code: string | null;
    active: boolean;
    created_at: string;
  }>;
  pending_invitations: Array<{
    id: string;
    email: string;
    role: Role;
    rep_code: string | null;
    invited_by: string;
    expires_at: string;
    created_at: string;
  }>;
}

export interface CompanySettingsPayload {
  id: string;
  name: string;
  daily_email_limit: number;
  dq_thresholds: DqThresholds;
  created_at: string;
}

export interface EmailIntegrationPayload {
  providers_readiness?: {
    graph: { oauth_configured: boolean; redirect_uri: string };
    gmail: { oauth_configured: boolean; redirect_uri: string };
  };
  connection: {
    provider: 'dry_run' | 'graph' | 'gmail';
    from_email: string | null;
    account_label: string | null;
    status: 'connected' | 'error' | 'disconnected';
    last_error: string | null;
    token_expires_at: string | null;
    has_refresh_token: boolean;
    updated_at: string | null;
  };
  recent_deliveries: Array<{
    id: string;
    action_id: string | null;
    provider: string;
    recipient: string;
    status: 'sent' | 'failed' | 'rate_limited';
    provider_message_id: string | null;
    error_message: string | null;
    attempt_number: number;
    created_at: string;
  }>;
}

export interface ApiKeyItem {
  id: string;
  name: string;
  key_prefix: string;
  scopes: string[];
  acting_role?: 'owner' | 'credit_control' | 'sales_rep' | null;
  acting_rep_code?: string | null;
  last_used_at: string | null;
  revoked_at: string | null;
  created_by: string;
  created_at: string;
}

export interface AuditEventItem {
  id: string;
  user_id: string | null;
  role: string | null;
  event_type: string;
  resource_type: string;
  resource_id: string | null;
  metadata: Record<string, unknown> | null;
  created_at: string;
}

export type AccountingProvider = 'xero' | 'quickbooks' | 'sage';

export interface AccountingIntegrationsPayload {
  connections: Array<{
    provider: AccountingProvider;
    status: 'connected' | 'error' | 'disconnected';
    oauth_configured?: boolean;
    redirect_uri?: string;
    tenant_id: string | null;
    tenant_name: string | null;
    sync_enabled: boolean;
    last_sync_at: string | null;
    last_error: string | null;
    token_expires_at: string | null;
    has_refresh_token: boolean;
    updated_at: string | null;
  }>;
  recent_runs: Array<{
    id: string;
    provider: AccountingProvider;
    trigger: 'manual' | 'cron';
    status: 'running' | 'succeeded' | 'failed';
    customers_synced: number;
    invoices_synced: number;
    payments_synced: number;
    outcomes_recovered: number;
    error_message: string | null;
    started_at: string;
    finished_at: string | null;
  }>;
}

export interface CrosswalkPayload {
  mappings: Array<{
    source_system: string;
    entity_type: string;
    source_id: string;
    golden_id: string;
    match_key: string;
    first_seen_run_id: string;
    created_at: string;
  }>;
  redirects: Array<{
    id: string;
    from_golden_id: string;
    to_golden_id: string;
    reason: string;
    merged_by: string;
    created_at: string;
  }>;
  duplicate_candidates: Array<{
    match_key: string;
    score: number;
    reasons: string[];
    customers: Array<{ id: string; name: string; postcode: string; source_system: string; created_at?: string }>;
  }>;
  dq_status: {
    latest_run_id: string | null;
    status: string;
    error_message: string | null;
    checked_at: string | null;
    checks: Array<{
      check_name: string;
      passed: boolean;
      waived: boolean;
      actual_value: string;
      threshold: string;
      checked_at: string;
    }>;
    frozen: boolean;
    override: DqOverrideInfo | null;
    thresholds: DqThresholds;
  };
}

export interface DqCheckResultPayload {
  run_id: string;
  passed: boolean;
  status: 'succeeded' | 'failed_checks';
  failed_gates: string[];
  waived_gates: string[];
  override_id: string | null;
  checks: Array<{
    check_name: string;
    passed: boolean;
    waived: boolean;
    actual_value: string;
    threshold: string;
    details: Record<string, unknown>;
  }>;
}

export interface BrainPulsePayload {
  autopilot?: {
    paused: boolean;
    tier2_playbooks: number;
  };
  compiler_pipeline: {
    status: 'healthy' | 'degraded';
    frozen: boolean;
    frozen_reason: string | null;
    dq_override: { id: string; run_id: string; reason: string; expires_at: string } | null;
    open_alerts_count: number;
    stages: Array<{
      id: string;
      code: string;
      label: string;
      status: 'ok' | 'idle' | 'warn' | 'error';
      metric: string;
    }>;
  };
  pulse: {
    customers_count?: number;
    cash_at_risk: Money;
    dormant_at_risk: Money;
    credit_breach_at_risk?: Money;
    stockout_at_risk?: Money;
    margin_at_risk?: Money;
    total_open_impact: Money;
    verified_recovered_total: Money;
    verified_recovered_30d: Money;
    open_actions_count: number;
    open_tasks_count: number;
    failed_scheduled_actions: number;
    counts_by_status?: Record<string, number>;
    decided_count?: number;
    approved_count?: number;
    dismissed_count?: number;
    overall_approval_rate?: number | null;
  };
  recovery_by_week?: Array<{
    week_start: string;
    recovered: Money;
    outcomes_count: number;
    by_playbook: Partial<Record<PlaybookName, Money>>;
  }>;
  loops: Array<{
    id: PlaybookName;
    name: string;
    short_label?: string;
    version: string;
    enabled: boolean;
    autonomy_tier?: AutonomyTier;
    max_auto_impact_pence?: number;
    max_auto_daily?: number;
    trigger: string;
    open_count: number;
    executed_count: number;
    resolved_count: number;
    approved_count?: number;
    dismissed_count?: number;
    approval_rate: number;
    dismiss_rate: number;
    open_impact: Money;
    verified_recovered: Money;
  }>;
  trends: CompanyTrendsPayload | null;
  payment_drift: PaymentDriftPayload | null;
  priority_decisions: Array<{
    id: string;
    playbook: PlaybookName;
    subject_id: string;
    subject_name: string;
    rep_code: string;
    title: string;
    impact: Money;
    urgency: ActionUrgency;
    status: ActionStatus;
    can_approve: boolean;
    evidence: Array<{ label: string; value?: unknown; fields?: Record<string, unknown> }>;
    run_id: string;
    provenance: ActionProvenance;
    updated_at: string;
  }>;
  operational_feed: Array<{
    id: string;
    kind: 'outcome' | 'delivery' | 'sync';
    title: string;
    detail: string;
    status: 'success' | 'info' | 'error';
    timestamp: string;
  }>;
}

export interface HealthPayload {
  status: 'ok' | 'degraded';
  version: string;
  last_pipeline_run?: {
    run_id: string;
    status: string;
    started_at: string;
    finished_at: string | null;
    transform_version: string;
  } | null;
  failed_checks?: number;
  unsent_action_queue?: number;
  failed_scheduled_actions?: number;
}

export interface RecoveryAnalyticsPayload {
  totals: {
    open_impact: Money;
    total_recovered: Money;
    actions_total: number;
    approved_count: number;
    dismissed_count: number;
    resolved_count: number;
    approval_rate: number;
  };
  by_playbook: Array<{
    playbook: PlaybookName;
    open_impact: Money;
    recovered: Money;
    actions_total: number;
    resolved_count: number;
  }>;
  by_rep: Array<{
    rep_code: string;
    open_impact: Money;
    recovered: Money;
    actions_total: number;
    resolved_count: number;
  }>;
  by_week: Array<{
    week_start: string;
    recovered: Money;
    outcomes_count: number;
  }>;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<ApiEnvelope<T>> {
  const res = await fetch(`/api/v1${path}`, {
    credentials: 'include',
    headers: {
      'content-type': 'application/json',
      ...(init?.headers ?? {}),
    },
    ...init,
  });

  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(res.status, errBody.error ?? `Request failed (${res.status})`);
  }

  return (await res.json()) as ApiEnvelope<T>;
}

export const api = {
  joinWaitlist(email: string, source = 'landing', turnstileToken?: string) {
    return apiFetch<{ registered: boolean; already_registered: boolean }>('/waitlist', {
      method: 'POST',
      body: JSON.stringify({
        email,
        source,
        ...(turnstileToken ? { turnstile_token: turnstileToken } : {}),
      }),
    });
  },
  login(email: string, password: string) {
    return apiFetch<MePayload>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
  },
  logout() {
    return apiFetch<{ logged_out: boolean }>('/auth/logout', { method: 'POST' });
  },
  me() {
    return apiFetch<MePayload>('/me');
  },
  health() {
    return apiFetch<{
      status: string;
      version: string;
      last_pipeline_run?: { run_id: string; status: string; finished_at: string | null } | null;
      failed_checks?: number;
      unsent_action_queue?: number;
    }>('/health');
  },
  listActions(params?: { status?: string; playbook?: string; limit?: number }) {
    const qs = new URLSearchParams();
    if (params?.status && params.status !== 'all') qs.set('status', params.status);
    if (params?.playbook && params.playbook !== 'all') qs.set('playbook', params.playbook);
    if (params?.limit) qs.set('limit', String(params.limit));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return apiFetch<ActionsListPayload>(`/actions${suffix}`);
  },
  approveAction(id: string, payload: { draft?: EmailDraft; note?: string }) {
    return apiFetch<{
      action_id: string;
      status: string;
      delivery: { delivery_mode: string; message_id: string; to: string };
    }>(`/actions/${encodeURIComponent(id)}/approve`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  dismissAction(id: string, reason: string) {
    return apiFetch<{ action_id: string; status: string }>(
      `/actions/${encodeURIComponent(id)}/dismiss`,
      {
        method: 'POST',
        body: JSON.stringify({ reason }),
      },
    );
  },
  scheduleAction(id: string, payload: { scheduled_for: string; draft?: EmailDraft; note?: string }) {
    return apiFetch<{ action_id: string; status: string; scheduled_for: string }>(
      `/actions/${encodeURIComponent(id)}/schedule`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    );
  },
  listCustomers(search?: string) {
    const qs = search ? `?search=${encodeURIComponent(search)}` : '';
    return apiFetch<{ type: 'customer'; items: CustomerSummaryItem[] }>(`/objects/customer${qs}`);
  },
  getCustomerProfile(id: string) {
    return apiFetch<CustomerProfilePayload>(`/objects/customer/${encodeURIComponent(id)}`);
  },
  addCustomerNote(id: string, body: string) {
    return apiFetch<{ id: string; body: string; author_name: string; created_at: string }>(
      `/objects/customer/${encodeURIComponent(id)}/notes`,
      {
        method: 'POST',
        body: JSON.stringify({ body }),
      },
    );
  },
  listRuns() {
    return apiFetch<PipelineRunItem[]>('/runs');
  },
  listChecks(runId?: string) {
    const qs = runId ? `?run_id=${encodeURIComponent(runId)}` : '';
    return apiFetch<DataCheckItem[]>(`/checks${qs}`);
  },
  listCrmAccounts(search?: string) {
    const qs = search ? `?search=${encodeURIComponent(search)}` : '';
    return apiFetch<{ items: CrmAccountSummary[] }>(`/crm/accounts${qs}`);
  },
  createCrmAccount(payload: {
    name: string;
    postcode?: string;
    terms_days?: number;
    credit_limit_gbp?: number;
    rep_code?: string;
    contact_person?: string;
    contact_email?: string;
    contact_phone?: string;
  }) {
    return apiFetch<CrmAccountSummary>('/crm/accounts', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  getCustomerHistory(id: string, days = 182) {
    return apiFetch<CustomerHistoryPayload>(`/crm/accounts/${encodeURIComponent(id)}/history?days=${days}`);
  },
  rebuildCustomerHistory(backfillWeeks?: number) {
    return apiFetch<HistoryRebuildSummary>('/brain/history/rebuild', {
      method: 'POST',
      body: JSON.stringify(backfillWeeks === undefined ? {} : { backfill_weeks: backfillWeeks }),
    });
  },
  getCrmAccountDetail(id: string) {
    return apiFetch<CrmAccountDetailPayload>(`/crm/accounts/${encodeURIComponent(id)}`);
  },
  toggleAccountDispute(
    id: string,
    payload: {
      dispute_paused: boolean;
      dispute_reason?: string | null;
      customer_name?: string;
      rep_code?: string;
    },
  ) {
    return apiFetch<{ customer_id: string; dispute_paused: boolean; dispute_reason: string | null }>(
      `/crm/accounts/${encodeURIComponent(id)}/dispute`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      },
    );
  },
  addCrmContact(
    customerId: string,
    payload: { person: string; email: string; phone?: string; is_primary?: boolean },
  ) {
    return apiFetch<{ id: string }>(`/crm/accounts/${encodeURIComponent(customerId)}/contacts`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  createCrmOrder(
    customerId: string,
    payload: { order_number?: string; order_date: string; total_gbp: number; notes?: string },
  ) {
    return apiFetch<{ id: string; order_number: string }>(
      `/crm/accounts/${encodeURIComponent(customerId)}/orders`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    );
  },
  createCrmInvoice(
    customerId: string,
    payload: { invoice_number?: string; invoice_date: string; due_date: string; amount_gbp: number },
  ) {
    return apiFetch<{ id: string; invoice_number: string; generated_action_id: string | null }>(
      `/crm/accounts/${encodeURIComponent(customerId)}/invoices`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    );
  },
  recordCrmPayment(
    invoiceId: string,
    payload: { payment_date: string; amount_gbp: number; reference?: string },
  ) {
    return apiFetch<{ id: string; invoice_status: string; recovered_action_id: string | null }>(
      `/crm/invoices/${encodeURIComponent(invoiceId)}/payments`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    );
  },
  listCrmTasks(status?: 'open' | 'done') {
    const qs = status ? `?status=${status}` : '';
    return apiFetch<{ items: CrmTaskItem[] }>(`/crm/tasks${qs}`);
  },
  createCrmTask(payload: {
    customer_id?: string | null;
    customer_name?: string | null;
    title: string;
    due_date?: string | null;
  }) {
    return apiFetch<CrmTaskItem>('/crm/tasks', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  updateCrmTask(id: string, status: 'open' | 'done') {
    return apiFetch<{ id: string; status: 'open' | 'done' }>(`/crm/tasks/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
  },
  getCrmRules() {
    return apiFetch<CrmRulesPayload>('/crm/rules');
  },
  updateCrmRule(
    playbook: PlaybookName,
    patch: {
      enabled?: boolean;
      config?: Record<string, number>;
      subject_template?: string;
      body_template?: string;
      autonomy_tier?: AutonomyTier;
      max_auto_impact_pence?: number;
      max_auto_daily?: number;
    },
  ) {
    return apiFetch<Record<string, unknown>>(`/crm/rules/${encodeURIComponent(playbook)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },
  toggleAutopilot(autopilotPaused: boolean) {
    return apiFetch<{ autopilot_paused: boolean }>('/crm/autopilot', {
      method: 'PATCH',
      body: JSON.stringify({ autopilot_paused: autopilotPaused }),
    });
  },
  runAutopilot() {
    return apiFetch<AutopilotRunPayload>('/crm/autopilot/run', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },
  listSuppliers() {
    return apiFetch<{ items: CrmSupplierItem[] }>('/crm/suppliers');
  },
  createSupplier(payload: {
    code: string;
    name: string;
    email?: string | null;
    lead_time_days?: number;
  }) {
    return apiFetch<CrmSupplierItem>('/crm/suppliers', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  listProducts() {
    return apiFetch<{ items: CrmProductItem[] }>('/crm/products');
  },
  createProduct(payload: {
    sku: string;
    description: string;
    category?: string;
    sell_price_gbp: number;
    cost_gbp: number;
    stock_qty: number;
    reorder_point: number;
    supplier_id?: string | null;
  }) {
    return apiFetch<CrmProductItem>('/crm/products', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  updateProduct(
    id: string,
    payload: {
      sell_price_gbp?: number;
      cost_gbp?: number;
      stock_qty?: number;
      reorder_point?: number;
      supplier_id?: string | null;
    },
  ) {
    return apiFetch<CrmProductItem>(`/crm/products/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },
  seedDemoLedger() {
    return apiFetch<{
      customers_seeded: number;
      invoices_seeded: number;
      products_seeded: number;
      verified_outcomes_seeded: number;
      history_snapshots: { customers: number; daily_rows: number; backfill_rows: number };
      compile: {
        overdue_actions_upserted: number;
        dormant_actions_upserted: number;
        credit_breach_actions_upserted: number;
        stockout_actions_upserted: number;
        margin_erosion_actions_upserted: number;
        frozen: boolean;
      };
    }>('/crm/demo-seed', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },
  importCrmCustomers(rows: Array<{
    name: string;
    postcode?: string;
    terms_days?: number;
    credit_limit_gbp?: number;
    rep_code?: string;
    contact_person?: string;
    contact_email?: string;
    contact_phone?: string;
  }>) {
    return apiFetch<{
      rows_processed: number;
      created: number;
      updated: number;
      contacts_added: number;
    }>('/crm/imports/customers', {
      method: 'POST',
      body: JSON.stringify({ rows }),
    });
  },
  importCrmInvoices(
    rows: Array<{
      customer_name: string;
      invoice_number: string;
      invoice_date: string;
      due_date: string;
      amount_gbp: number;
      open_balance_gbp?: number;
      contact_email?: string;
      rep_code?: string;
    }>,
    autoCreateCustomers = true,
  ) {
    return apiFetch<{
      rows_processed: number;
      customers_created: number;
      invoices_created: number;
      invoices_updated: number;
      skipped_missing_customer: number;
      outcomes_recovered: number;
      compile: {
        overdue_actions_upserted: number;
        dormant_actions_upserted: number;
        skipped_disputed: number;
        frozen: boolean;
        failed_gates: string[];
      };
      dq_gates: { run_id: string; passed: boolean; status: 'succeeded' | 'failed_checks'; failed_gates: string[] };
    }>('/crm/imports/invoices', {
      method: 'POST',
      body: JSON.stringify({ rows, auto_create_customers: autoCreateCustomers }),
    });
  },
  compileNativePlaybooks(options?: { dry_run?: boolean; as_of_date?: string }) {
    return apiFetch<NativeCompilePayload>('/crm/compile', {
      method: 'POST',
      body: JSON.stringify(options ?? {}),
    });
  },
  listTeam() {
    return apiFetch<TeamPayload>('/team/users');
  },
  createInvite(payload: { email: string; role: Role; rep_code?: string | null }) {
    return apiFetch<{
      id: string;
      email: string;
      role: Role;
      rep_code: string | null;
      expires_at: string;
      invite_token: string;
    }>('/team/invites', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  revokeInvite(id: string) {
    return apiFetch<{ id: string; revoked: boolean }>(`/team/invites/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },
  updateTeamUser(id: string, patch: { name?: string; role?: Role; rep_code?: string | null; active?: boolean }) {
    return apiFetch<{ id: string; active: boolean; role: Role; rep_code: string | null; sessions_revoked: number }>(
      `/team/users/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      },
    );
  },
  getCompanySettings() {
    return apiFetch<CompanySettingsPayload>('/company/settings');
  },
  updateCompanySettings(patch: { name?: string; daily_email_limit?: number; dq_thresholds?: Partial<DqThresholds> }) {
    return apiFetch<CompanySettingsPayload>('/company/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },
  getEmailIntegration() {
    return apiFetch<EmailIntegrationPayload>('/integrations/email');
  },
  connectEmailProvider(provider: 'graph' | 'gmail') {
    return apiFetch<{ provider: string; authorize_url: string; redirect_uri: string; state: string }>(
      `/integrations/email/connect/${provider}`,
      { method: 'POST' },
    );
  },
  testEmailIntegration(to?: string) {
    return apiFetch<{ delivered: boolean; delivery: { delivery_mode: string; message_id: string; to: string } }>(
      '/integrations/email/test',
      {
        method: 'POST',
        body: JSON.stringify(to ? { to } : {}),
      },
    );
  },
  disconnectEmailIntegration() {
    return apiFetch<{ disconnected: boolean }>('/integrations/email', {
      method: 'DELETE',
    });
  },
  listApiKeys() {
    return apiFetch<ApiKeyItem[]>('/ops/api-keys');
  },
  createApiKey(
    name: string,
    scopes: Array<'sync:write' | 'read' | 'ontology:read' | 'ontology:execute'> = ['sync:write'],
    options?: {
      acting_role?: 'owner' | 'credit_control' | 'sales_rep' | null;
      acting_rep_code?: string | null;
    },
  ) {
    return apiFetch<ApiKeyItem & { api_key: string }>('/ops/api-keys', {
      method: 'POST',
      body: JSON.stringify({
        name,
        scopes,
        ...(options?.acting_role ? { acting_role: options.acting_role } : {}),
        ...(options?.acting_rep_code ? { acting_rep_code: options.acting_rep_code } : {}),
      }),
    });
  },
  revokeApiKey(id: string) {
    return apiFetch<{ id: string; revoked: boolean; revoked_at: string }>(
      `/ops/api-keys/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    );
  },
  listAuditEvents(params?: { event_type?: string; cursor?: string; limit?: number }) {
    const qs = new URLSearchParams();
    if (params?.event_type) qs.set('event_type', params.event_type);
    if (params?.cursor) qs.set('cursor', params.cursor);
    if (params?.limit) qs.set('limit', String(params.limit));
    const query = qs.toString();
    return apiFetch<{ items: AuditEventItem[]; next_cursor: string | null }>(
      `/audit${query ? `?${query}` : ''}`,
    );
  },
  getRecoveryAnalytics() {
    return apiFetch<RecoveryAnalyticsPayload>('/analytics/recovery');
  },
  getAccountingIntegrations() {
    return apiFetch<AccountingIntegrationsPayload>('/integrations/accounting');
  },
  connectAccountingProvider(provider: AccountingProvider) {
    return apiFetch<{ provider: AccountingProvider; authorize_url: string; redirect_uri: string; state: string }>(
      `/integrations/accounting/connect/${provider}`,
      { method: 'POST' },
    );
  },
  syncAccountingProvider(provider: AccountingProvider) {
    return apiFetch<{
      run_id: string;
      provider: AccountingProvider;
      status: 'succeeded' | 'failed';
      customers_synced: number;
      invoices_synced: number;
      payments_synced: number;
      outcomes_recovered: number;
      error_message?: string;
    }>(`/integrations/accounting/${provider}/sync`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },
  toggleAccountingSync(provider: AccountingProvider, syncEnabled: boolean) {
    return apiFetch<{ provider: AccountingProvider; sync_enabled: boolean }>(
      `/integrations/accounting/${provider}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ sync_enabled: syncEnabled }),
      },
    );
  },
  disconnectAccountingProvider(provider: AccountingProvider) {
    return apiFetch<{ provider: AccountingProvider; disconnected: boolean }>(
      `/integrations/accounting/${provider}`,
      { method: 'DELETE' },
    );
  },
  acceptInvite(payload: { token: string; name: string; password: string }) {
    return apiFetch<MePayload>('/auth/accept-invite', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  changePassword(payload: { current_password: string; new_password: string }) {
    return apiFetch<{ password_changed: boolean }>('/auth/password/change', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  requestPasswordReset(email: string) {
    return apiFetch<{ ok: boolean; dry_run_reset_token?: string }>('/auth/password/reset-request', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
  },
  confirmPasswordReset(payload: { token: string; new_password: string }) {
    return apiFetch<{ password_reset: boolean }>('/auth/password/reset-confirm', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  getHealth() {
    return apiFetch<HealthPayload>('/health');
  },
  getBrainPulse() {
    return apiFetch<BrainPulsePayload>('/brain/pulse');
  },
  rebuildBrainHistory(backfillWeeks = 26) {
    return apiFetch<{
      customers: number;
      daily_rows: number;
      backfill_rows: number;
    }>('/brain/history/rebuild', {
      method: 'POST',
      body: JSON.stringify({ backfill_weeks: backfillWeeks }),
    });
  },
  getCrosswalk() {
    return apiFetch<CrosswalkPayload>('/ontology/crosswalk');
  },
  getOntologyGraph() {
    return apiFetch<OntologySchemaGraphPayload>('/ontology/graph');
  },
  listOntologyEntities(type: 'customer' | 'product' | 'supplier', search?: string) {
    const qs = search ? `?search=${encodeURIComponent(search)}` : '';
    return apiFetch<{ type: string; items: OntologySelectableEntity[] }>(
      `/ontology/entities/${encodeURIComponent(type)}${qs}`,
    );
  },
  traverseOntologyEntity(type: 'customer' | 'product' | 'supplier', id: string, hops = 1) {
    const qs = hops > 1 ? `?hops=${hops}` : '';
    return apiFetch<OntologyTraversalPayload>(
      `/ontology/traverse/${encodeURIComponent(type)}/${encodeURIComponent(id)}${qs}`,
    );
  },
  findOntologyShortestPath(payload: { from_id: string; to_id: string; max_hops?: number }) {
    return apiFetch<OntologyShortestPathPayload>('/ontology/graph/path', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  runOntologyCypher(payload: { cypher: string; limit?: number }) {
    return apiFetch<OntologyCypherPayload>('/ontology/graph/cypher', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  createOntologyLink(payload: {
    from_type: 'customer' | 'product' | 'supplier';
    from_id: string;
    link_type: string;
    to_type: 'customer' | 'product' | 'supplier';
    to_id: string;
  }) {
    return apiFetch<{ id: string; created_at: string }>('/ontology/links', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  deleteOntologyLink(id: string) {
    return apiFetch<{ id: string; deleted: boolean }>(`/ontology/links/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },
  listOntologyProperties(objectType?: 'customer' | 'product' | 'supplier') {
    const qs = objectType ? `?object_type=${encodeURIComponent(objectType)}` : '';
    return apiFetch<{
      items: OntologyPropertyDef[];
      hidden_count_by_type: Record<'customer' | 'product' | 'supplier', number>;
    }>(`/ontology/properties${qs}`);
  },
  createOntologyProperty(payload: {
    object_type: 'customer' | 'product' | 'supplier';
    key: string;
    label: string;
    value_type: 'string' | 'number' | 'boolean' | 'enum' | 'date';
    enum_options?: string[];
    hidden_roles?: Array<'credit_control' | 'sales_rep'>;
    description?: string;
  }) {
    return apiFetch<OntologyPropertyDef>('/ontology/properties', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  deleteOntologyProperty(id: string) {
    return apiFetch<{ id: string; deleted: boolean }>(`/ontology/properties/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },
  createOntologyDerivedFunction(payload: {
    object_type: 'customer' | 'product' | 'supplier';
    key: string;
    label: string;
    expression: string;
    output_unit?: 'number' | 'gbp' | 'pct' | 'days' | 'ratio';
    hidden_roles?: Array<'credit_control' | 'sales_rep'>;
    description?: string;
  }) {
    return apiFetch<OntologyDerivedFunctionDef>('/ontology/functions', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  deleteOntologyDerivedFunction(id: string) {
    return apiFetch<{ id: string; deleted: boolean }>(`/ontology/functions/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },
  listOntologyTriggers() {
    return apiFetch<{ items: OntologyTriggerItem[] }>('/ontology/triggers');
  },
  createOntologyTrigger(payload: {
    name: string;
    object_type: 'customer' | 'product' | 'supplier';
    enabled?: boolean;
    cooldown_days?: number | null;
    conditions: Array<{
      field: string;
      op: 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains' | 'in';
      value: string | number | boolean;
    }>;
    effect:
      | { effect_type: 'create_task'; title_template: string; due_in_days?: number }
      | { effect_type: 'set_dispute_pause'; dispute_paused: boolean; reason_template?: string }
      | {
          effect_type: 'set_custom_property';
          property_key: string;
          value: string | number | boolean | null;
        };
  }) {
    return apiFetch<OntologyTriggerItem>('/ontology/triggers', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  updateOntologyTrigger(
    id: string,
    patch: { enabled?: boolean; name?: string; cooldown_days?: number | null },
  ) {
    return apiFetch<OntologyTriggerItem>(`/ontology/triggers/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },
  deleteOntologyTrigger(id: string) {
    return apiFetch<{ id: string; deleted: boolean }>(`/ontology/triggers/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },
  resetOntologyTriggerHistory(id: string) {
    return apiFetch<{ id: string; cleared: number }>(`/ontology/triggers/${encodeURIComponent(id)}/reset`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },
  runOntologyTrigger(id: string, dryRun = false) {
    return apiFetch<OntologyTriggerRunPayload>(`/ontology/triggers/${encodeURIComponent(id)}/run`, {
      method: 'POST',
      body: JSON.stringify({ dry_run: dryRun }),
    });
  },
  setOntologyEntityProperty(
    type: 'customer' | 'product' | 'supplier',
    id: string,
    key: string,
    value: string | number | boolean | null,
  ) {
    return apiFetch<{ key: string; value: string | number | boolean | null; updated_at: string }>(
      `/ontology/entities/${encodeURIComponent(type)}/${encodeURIComponent(id)}/properties/${encodeURIComponent(key)}`,
      {
        method: 'PUT',
        body: JSON.stringify({ value }),
      },
    );
  },
  getOntologyManifest() {
    return apiFetch<OntologyManifestPayload>('/ontology/manifest');
  },
  queryOntology(payload: {
    object_type: 'customer' | 'product' | 'supplier' | 'invoice' | 'action';
    filters?: Array<{
      field: string;
      op: 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains' | 'in';
      value: string | number | boolean | Array<string | number>;
    }>;
    include_links?: boolean;
    include_custom_properties?: boolean;
    order_by?: { field: string; direction?: 'asc' | 'desc' };
    limit?: number;
  }) {
    return apiFetch<OntologyQueryPayload>('/ontology/query', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  executeOntologyAction(payload: Record<string, unknown>) {
    return apiFetch<Record<string, unknown>>('/ontology/actions/execute', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  async callMcpRpc<T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>,
  ): Promise<{ jsonrpc: '2.0'; id: number; result?: T; error?: { code: number; message: string } }> {
    const res = await fetch('/api/v1/mcp', {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) }),
    });
    if (!res.ok) {
      const errBody = (await res.json().catch(() => ({}))) as { error?: string };
      throw new ApiError(res.status, errBody.error ?? `MCP request failed (${res.status})`);
    }
    return (await res.json()) as {
      jsonrpc: '2.0';
      id: number;
      result?: T;
      error?: { code: number; message: string };
    };
  },
  runDqCheck() {
    return apiFetch<DqCheckResultPayload>('/ontology/dq-check', {
      method: 'POST',
    });
  },
  applyDqOverride(reason: string) {
    return apiFetch<DqOverrideInfo>('/ontology/dq-override', {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  },
  revokeDqOverride(id: string) {
    return apiFetch<{ override_id: string; revoked: boolean; frozen: boolean }>(
      `/ontology/dq-override/${encodeURIComponent(id)}/revoke`,
      { method: 'POST' },
    );
  },
  rekeyCrosswalk(dryRun: boolean) {
    return apiFetch<CrosswalkRekeySummary>('/ontology/crosswalk/rekey', {
      method: 'POST',
      body: JSON.stringify({ dry_run: dryRun }),
    });
  },
  listAlerts(status: 'active' | 'open' | 'acknowledged' | 'resolved' | 'all' = 'active') {
    return apiFetch<{ items: AlertItem[]; open_count: number }>(`/alerts?status=${status}`);
  },
  acknowledgeAlert(id: string) {
    return apiFetch<{ id: string; status: 'acknowledged'; acknowledged_at: string }>(
      `/alerts/${encodeURIComponent(id)}/acknowledge`,
      { method: 'POST' },
    );
  },
  mergeEntities(payload: { from_golden_id: string; to_golden_id: string; reason: string }) {
    return apiFetch<{
      redirect_id: string;
      from_golden_id: string;
      to_golden_id: string;
      reason: string;
      relinked: Record<string, number>;
    }>('/ontology/merge', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  analyzeRulePrs() {
    return apiFetch<{
      created_prs: RulePrItem[];
      open_prs: RulePrItem[];
      telemetry: Record<PlaybookName, RulePrEvidenceItem>;
    }>('/crm/rules/analyze', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },
  listRulePrs(status?: 'open' | 'promoted' | 'rejected' | 'superseded') {
    const qs = status ? `?status=${status}` : '';
    return apiFetch<{ items: RulePrItem[] }>(`/crm/rule-prs${qs}`);
  },
  promoteRulePr(id: string, note?: string) {
    return apiFetch<{ pr_id: string; rule: { version: number; playbook: PlaybookName } }>(
      `/crm/rule-prs/${encodeURIComponent(id)}/promote`,
      {
        method: 'POST',
        body: JSON.stringify(note ? { note } : {}),
      },
    );
  },
  rejectRulePr(id: string, note?: string) {
    return apiFetch<{ pr_id: string; status: 'rejected' }>(
      `/crm/rule-prs/${encodeURIComponent(id)}/reject`,
      {
        method: 'POST',
        body: JSON.stringify(note ? { note } : {}),
      },
    );
  },
  listRuleVersions(playbook: PlaybookName) {
    return apiFetch<{ playbook: PlaybookName; items: RuleVersionItem[] }>(
      `/crm/rules/${encodeURIComponent(playbook)}/versions`,
    );
  },
  rollbackRuleVersion(playbook: PlaybookName, targetVersion: number) {
    return apiFetch<{ restored_from_version: number; rule: { version: number } }>(
      `/crm/rules/${encodeURIComponent(playbook)}/rollback`,
      {
        method: 'POST',
        body: JSON.stringify({ target_version: targetVersion }),
      },
    );
  },
  getCopilotStatus() {
    return apiFetch<CopilotStatusPayload>('/copilot/status');
  },
  sendCopilotMessage(payload: {
    message: string;
    history?: Array<{ role: 'user' | 'assistant'; content: string }>;
    model?: string;
    include_memory?: boolean;
    log_conversation?: boolean;
  }) {
    return apiFetch<CopilotChatPayload>('/copilot/chat', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  searchCopilotMemories(query: string, topK = 8) {
    return apiFetch<CopilotMemorySearchPayload>('/copilot/memory/search', {
      method: 'POST',
      body: JSON.stringify({ query, top_k: topK }),
    });
  },
  runCopilotDream(dryRun = false) {
    return apiFetch<CopilotDreamPayload>('/copilot/dream', {
      method: 'POST',
      body: JSON.stringify({ dry_run: dryRun }),
    });
  },
};

export interface RuleDiffEntryItem {
  field: string;
  before: string | number | boolean;
  after: string | number | boolean;
  unit?: string;
}

export interface RulePrEvidenceItem {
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

export interface RulePrItem {
  id: string;
  playbook: PlaybookName;
  base_version: number;
  proposed_version: number;
  status: 'open' | 'promoted' | 'rejected' | 'superseded';
  title: string;
  rationale: string;
  diff: RuleDiffEntryItem[];
  proposed_config: Record<string, unknown>;
  proposed_subject_template: string | null;
  proposed_body_template: string | null;
  evidence: RulePrEvidenceItem;
  created_at: string;
  decided_by_name: string | null;
  decided_at: string | null;
  decision_note: string | null;
}

export interface RuleVersionItem {
  id: string;
  playbook: PlaybookName;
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

export interface AutopilotRunPayload {
  company_id: string;
  paused: boolean;
  dq_frozen: boolean;
  checked: number;
  executed: number;
  escalated_impact_cap: number;
  escalated_daily_cap: number;
  skipped_disputed: number;
  skipped_claimed: number;
  failed: number;
  executed_action_ids: string[];
}

export interface CrmSupplierItem {
  id: string;
  code: string;
  name: string;
  email: string | null;
  lead_time_days: number;
  source_system: string;
  created_at: string;
  updated_at: string;
}

export interface CrmProductItem {
  id: string;
  sku: string;
  description: string;
  category: string;
  sell_price: Money;
  cost?: Money;
  gross_margin_12m?: number;
  stock_qty: number;
  reorder_point: number;
  supplier_id: string | null;
  supplier_name: string | null;
  source_system: string;
  created_at: string;
  updated_at: string;
}

export interface OntologyPropertyDef {
  id: string;
  object_type: 'customer' | 'product' | 'supplier';
  key: string;
  label: string;
  value_type: 'string' | 'number' | 'boolean' | 'enum' | 'date';
  enum_options: string[];
  hidden_roles: Role[];
  description: string | null;
  template_var: string;
  created_at: string;
}

export interface OntologyEntityCustomProperty {
  key: string;
  label: string;
  value_type: 'string' | 'number' | 'boolean' | 'enum' | 'date';
  enum_options: string[];
  value: string | number | boolean | null;
  updated_at: string | null;
}

export interface OntologyDerivedFunctionDef {
  id: string;
  object_type: 'customer' | 'product' | 'supplier';
  key: string;
  label: string;
  expression: string;
  output_unit: 'number' | 'gbp' | 'pct' | 'days' | 'ratio';
  hidden_roles: Role[];
  auto_masked_roles: Role[];
  description: string | null;
  template_var: string;
  filter_field: string;
  created_at: string;
}

export interface OntologyTriggerItem {
  id: string;
  name: string;
  object_type: 'customer' | 'product' | 'supplier';
  enabled: boolean;
  cooldown_days: number | null;
  conditions: Array<{
    field: string;
    op: string;
    value: string | number | boolean | Array<string | number>;
  }>;
  effect_type: 'create_task' | 'set_dispute_pause' | 'set_custom_property';
  effect_config: Record<string, unknown>;
  last_run_at: string | null;
  last_matched_count: number;
  fired_count: number;
  created_at: string;
  updated_at: string;
}

export interface OntologyTriggerRunPayload {
  trigger_id: string;
  trigger_name: string;
  object_type: 'customer' | 'product' | 'supplier';
  effect_type: string;
  dry_run: boolean;
  matched_count: number;
  fired_count: number;
  skipped_already_fired: number;
  results: Array<{
    object_id: string;
    object_label: string;
    status: 'would_fire' | 'fired' | 'skipped_already_fired' | 'error';
    detail: string;
  }>;
}

export interface OntologyEvaluatedDerivedValue {
  key: string;
  label: string;
  expression: string;
  output_unit: 'number' | 'gbp' | 'pct' | 'days' | 'ratio';
  value: number | null;
  formatted: string;
}

export interface OntologySchemaNode {
  type: string;
  label: string;
  domain: 'commercial' | 'financial' | 'supply' | 'execution';
  count: number;
  visible_fields: string[];
  hidden_fields_count: number;
  custom_properties?: OntologyPropertyDef[];
  custom_derived_functions?: OntologyDerivedFunctionDef[];
  derived_functions: Array<{ name: string; description: string }>;
  bound_playbooks: PlaybookName[];
  traversable: boolean;
  x: number;
  y: number;
}

export interface OntologySchemaEdge {
  id: string;
  from: string;
  to: string;
  link_type: string;
  cardinality: '1:N' | 'N:1' | 'N:M';
}

export interface OntologySchemaGraphPayload {
  storage_engine: 'ladybugdb' | 'd1_property_graph';
  graph_capabilities?: {
    multi_hop: boolean;
    shortest_path: boolean;
    cypher: boolean;
    max_hops: number;
  };
  role: Role;
  row_scoped_to_rep: boolean;
  rep_code: string | null;
  total_objects: number;
  custom_links_count: number;
  nodes: OntologySchemaNode[];
  edges: OntologySchemaEdge[];
}

export interface OntologySelectableEntity {
  id: string;
  type: 'customer' | 'product' | 'supplier';
  label: string;
  subtitle: string;
  badge?: string;
}

export interface OntologyTraversalNode {
  id: string;
  type: string;
  label: string;
  subtitle: string;
  badge?: string;
  status?: string;
  traversable: boolean;
  hop_distance?: number;
  properties: Record<string, unknown>;
}

export interface OntologyTraversalEdge {
  id: string;
  from_id: string;
  to_id: string;
  link_type: string;
  kind: 'compiled' | 'custom';
}

export interface OntologyTraversalPayload {
  engine?: 'ladybugdb' | 'd1_property_graph';
  engine_version?: string;
  max_hops?: number;
  root: OntologyTraversalNode;
  custom_properties?: OntologyEntityCustomProperty[];
  derived_values?: OntologyEvaluatedDerivedValue[];
  nodes: OntologyTraversalNode[];
  edges: OntologyTraversalEdge[];
  summary: {
    connected_nodes: number;
    compiled_edges: number;
    custom_edges: number;
  };
}

export interface OntologyShortestPathPayload {
  engine: 'ladybugdb' | 'd1_property_graph';
  engine_version?: string;
  found: boolean;
  hop_count: number;
  nodes: OntologyTraversalNode[];
  edges: OntologyTraversalEdge[];
}

export interface OntologyCypherPayload {
  engine: 'ladybugdb';
  engine_version: string;
  columns: string[];
  rows: Record<string, unknown>[];
  row_count: number;
  truncated: boolean;
  query_ms: number;
}

export interface OntologyQueryItem {
  id: string;
  object_type: string;
  properties: Record<string, unknown>;
  custom_properties?: Record<string, string | number | boolean | null>;
  derived_values?: Record<string, number | null>;
  links?: Array<{
    link_type: string;
    direction: 'out' | 'in';
    target_type: string;
    target_id: string;
    kind: 'compiled' | 'custom';
  }>;
}

export interface OntologyQueryPayload {
  object_type: string;
  role: Role;
  row_scoped_to_rep: boolean;
  total_matched: number;
  returned: number;
  items: OntologyQueryItem[];
  query_ms: number;
}

export interface OntologyManifestPayload {
  schema_version: string;
  storage_engine: string;
  auth: {
    header: string;
    scopes: { read: string; execute: string };
    role: Role;
    row_scoped_to_rep: boolean;
  };
  endpoints: Record<string, string>;
  objects: Array<{
    type: string;
    label: string;
    domain: string;
    live_count: number;
    queryable: boolean;
    traversable: boolean;
    visible_fields: string[];
    custom_properties: Array<{
      key: string;
      filter_field: string;
      template_var: string;
      value_type: string;
      enum_options: string[];
    }>;
  }>;
  executable_actions: Array<{
    action_type: string;
    description: string;
    allowed_playbooks?: string[];
    required_params: string[];
    optional_params: string[];
  }>;
}

export interface CopilotRecalledMemory {
  id: string;
  content: string;
  kind: string;
  tags: string[];
  score: number;
  updated_at?: string;
  related?: Array<{ relation: string; memory: { id: string; content: string } }>;
}

export interface CopilotStatusPayload {
  configured: boolean;
  online: boolean;
  url: string | null;
  default_model: string;
  available_models: string[];
  graph_engine: 'ladybugdb' | 'd1_property_graph';
  can_run_cypher: boolean;
  can_trigger_dream: boolean;
  memory_stats: {
    active: number;
    superseded: number;
    forgotten: number;
    pending_episodes: number;
    dreamed_episodes: number;
    edges_total: number;
  } | null;
  error?: string;
}

export interface CopilotChatPayload {
  reply: string;
  model: string;
  latency_ms: number;
  storage_engine: 'ladybugdb' | 'd1_property_graph';
  logged_for_dreaming: boolean;
  grounding: {
    role: Role;
    row_scoped_to_rep: boolean;
    customers_loaded: number;
    actions_loaded: number;
    memories_recalled: number;
    recalled_memories: CopilotRecalledMemory[];
    cypher_query?: string;
    cypher_rows?: number;
  };
}

export interface CopilotMemorySearchPayload {
  query: string;
  used_embeddings: boolean;
  items: CopilotRecalledMemory[];
}

export interface CopilotDreamPayload {
  dry_run: boolean;
  episodes_processed: number;
  chunks_processed: number;
  noop_chunks: number;
  counts: {
    new: number;
    update: number;
    extend: number;
    derive: number;
    forget: number;
    skipped_invalid: number;
  };
  applied_operations: Array<{
    op: string;
    episode_id: string;
    memory_id?: string;
    target_id?: string;
    status: string;
    detail: string;
  }>;
  duration_ms: number;
}
