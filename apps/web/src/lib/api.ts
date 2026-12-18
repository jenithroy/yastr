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
  last_sync_run: {
    run_id: string;
    status: string;
    finished_at: string | null;
  } | null;
  rules: Array<{
    id: string;
    name: string;
    version: string;
    trigger: string;
    approvers: string[];
    stats: {
      total: number;
      open: number;
      completed: number;
      recovered: Money;
    };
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
      };
    }>('/crm/imports/invoices', {
      method: 'POST',
      body: JSON.stringify({ rows, auto_create_customers: autoCreateCustomers }),
    });
  },
  compileNativePlaybooks() {
    return apiFetch<{
      overdue_actions_upserted: number;
      dormant_actions_upserted: number;
      skipped_disputed: number;
    }>('/crm/compile', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },
};
