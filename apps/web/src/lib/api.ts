import type {
  ActionStatus,
  ActionUrgency,
  ApiEnvelope,
  EmailDraft,
  EvidenceRow,
  Money,
  PlaybookName,
  Principal,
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
  subject_type: 'customer';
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
  listActions(params?: { status?: string; playbook?: string }) {
    const qs = new URLSearchParams();
    if (params?.status && params.status !== 'all') qs.set('status', params.status);
    if (params?.playbook && params.playbook !== 'all') qs.set('playbook', params.playbook);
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
};
