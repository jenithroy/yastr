import { useCallback, useEffect, useState } from 'react';
import {
  ArrowUpRight,
  CalendarClock,
  CheckCircle2,
  Database,
  Mail,
  RefreshCw,
  Send,
  XCircle,
} from 'lucide-react';
import type { EmailDraft, Money, Role } from '@yastr/ontology';
import { api, ApiError, type ActionItem, type ActionsListPayload } from '../lib/api';
import { toEvidenceView } from '../lib/evidence';
import { formatDateTime, formatMoney } from '../lib/utils';
import { Badge, Button, Card, Input, Textarea } from '../components/ui';
import { useToast } from '../components/Toast';

const STATUS_TABS = ['all', 'open', 'scheduled', 'done', 'resolved', 'dismissed'] as const;

function urgencyVariant(u: ActionItem['urgency']) {
  if (u === 'high') return 'high';
  if (u === 'medium') return 'medium';
  return 'low';
}

function statusVariant(s: ActionItem['status']) {
  if (s === 'resolved') return 'success';
  if (s === 'done') return 'info';
  if (s === 'dismissed') return 'muted';
  if (s === 'scheduled') return 'medium';
  return 'default';
}

function renderEvidenceValue(val: unknown): string {
  if (val === null || val === undefined) return '—';
  if (typeof val === 'object' && 'amount' in (val as Record<string, unknown>)) {
    return formatMoney(val as Money);
  }
  return String(val);
}

export function InboxPage({
  role,
  onOpenCustomer,
}: {
  role: Role;
  onOpenCustomer: (customerId: string) => void;
}) {
  const { pushToast } = useToast();
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [playbookFilter, setPlaybookFilter] = useState<string>('all');
  const [data, setData] = useState<ActionsListPayload | null>(null);
  const [runMeta, setRunMeta] = useState<{ runId: string | null; asOf: string | null }>({
    runId: null,
    asOf: null,
  });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  // Editable draft state
  const [draft, setDraft] = useState<EmailDraft | null>(null);
  const [note, setNote] = useState('');
  const [dismissMode, setDismissMode] = useState(false);
  const [dismissReason, setDismissReason] = useState('');
  const [scheduleMode, setScheduleMode] = useState(false);
  const [scheduleDateTime, setScheduleDateTime] = useState('2026-12-18T09:00');
  const [busy, setBusy] = useState(false);

  const loadInbox = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listActions({
        status: statusFilter,
        playbook: playbookFilter,
      });
      setData(res.data);
      setRunMeta({ runId: res.run_id, asOf: res.as_of });
      setSelectedId((prev) => {
        if (prev && res.data.items.some((i) => i.id === prev)) return prev;
        return res.data.items[0]?.id ?? null;
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load actions');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, playbookFilter]);

  useEffect(() => {
    void loadInbox();
  }, [loadInbox]);

  const selected = data?.items.find((i) => i.id === selectedId) ?? null;

  // Keyboard ergonomics: J/K to step through actions (when not typing in a field)
  useEffect(() => {
    const items = data?.items ?? [];
    if (items.length === 0) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const idx = items.findIndex((i) => i.id === selectedId);
      if (e.key === 'j' || e.key === 'ArrowDown') {
        e.preventDefault();
        const next = items[Math.min(items.length - 1, Math.max(0, idx + 1))];
        if (next) setSelectedId(next.id);
      } else if (e.key === 'k' || e.key === 'ArrowUp') {
        e.preventDefault();
        const prev = items[Math.max(0, idx - 1)];
        if (prev) setSelectedId(prev.id);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [data?.items, selectedId]);

  useEffect(() => {
    if (selected) {
      setDraft({ ...selected.draft });
      setNote('');
      setDismissMode(false);
      setDismissReason('');
      setScheduleMode(false);
    } else {
      setDraft(null);
    }
  }, [selected?.id, selected?.updated_at]);

  async function handleApprove() {
    if (!selected || !draft) return;
    setBusy(true);
    setError(null);
    setBanner(null);
    try {
      const res = await api.approveAction(selected.id, {
        draft,
        note: note.trim() || undefined,
      });
      const msg = `Approved & sent via ${res.data.delivery.delivery_mode} to ${res.data.delivery.to} (ref: ${res.data.delivery.message_id})`;
      setBanner(msg);
      pushToast('success', msg);
      await loadInbox();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to approve action');
    } finally {
      setBusy(false);
    }
  }

  async function handleDismiss() {
    if (!selected || !dismissReason.trim()) return;
    setBusy(true);
    setError(null);
    setBanner(null);
    try {
      await api.dismissAction(selected.id, dismissReason.trim());
      const msg = `Dismissed action for ${selected.subject_name}`;
      setBanner(msg);
      pushToast('info', msg);
      setDismissMode(false);
      await loadInbox();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to dismiss action');
    } finally {
      setBusy(false);
    }
  }

  async function handleSchedule() {
    if (!selected || !draft || !scheduleDateTime) return;
    setBusy(true);
    setError(null);
    setBanner(null);
    try {
      const iso = new Date(scheduleDateTime).toISOString();
      await api.scheduleAction(selected.id, {
        scheduled_for: iso,
        draft,
        note: note.trim() || undefined,
      });
      const msg = `Scheduled action for ${formatDateTime(iso)}`;
      setBanner(msg);
      pushToast('success', msg);
      setScheduleMode(false);
      await loadInbox();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to schedule action');
    } finally {
      setBusy(false);
    }
  }

  const canAction =
    selected !== null &&
    selected.can_approve &&
    (selected.status === 'open' || selected.status === 'scheduled');

  return (
    <div className="space-y-5">
      {/* KPI Header Strip */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Card className="p-4">
          <div className="text-xs font-medium text-slate-500">Open £ at Stake</div>
          <div className="mt-1 text-2xl font-semibold tracking-tight text-slate-900">
            {formatMoney(data?.summary.open_impact)}
          </div>
          <div className="mt-1 text-[11px] text-slate-400">
            {data?.summary.counts_by_status.open ?? 0} open · {data?.summary.counts_by_status.scheduled ?? 0} scheduled
          </div>
        </Card>

        <Card className="border-emerald-200 bg-emerald-50/40 p-4">
          <div className="text-xs font-medium text-emerald-700">Verified £ Recovered</div>
          <div className="mt-1 text-2xl font-semibold tracking-tight text-emerald-900">
            {formatMoney(data?.summary.total_recovered)}
          </div>
          <div className="mt-1 text-[11px] text-emerald-700/80">
            {data?.summary.counts_by_status.resolved ?? 0} resolved on subsequent syncs
          </div>
        </Card>

        <Card className="p-4">
          <div className="text-xs font-medium text-slate-500">Sent &amp; Tracking</div>
          <div className="mt-1 text-2xl font-semibold tracking-tight text-slate-900">
            {data?.summary.counts_by_status.done ?? 0}
          </div>
          <div className="mt-1 text-[11px] text-slate-400">Awaiting payment or reorder sync</div>
        </Card>

        <Card className="p-4">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Snapshot Traceability</span>
            <Database className="h-3.5 w-3.5 text-slate-400" />
          </div>
          <div className="mt-1 truncate font-mono text-sm font-semibold text-slate-800">
            {runMeta.runId ?? 'No sync run yet'}
          </div>
          <div className="mt-1 text-[11px] text-slate-400">
            As of {formatDateTime(runMeta.asOf)}
          </div>
        </Card>
      </div>

      {/* Filters Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {STATUS_TABS.map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setStatusFilter(tab)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium capitalize transition cursor-pointer ${
                statusFilter === tab
                  ? 'bg-slate-900 text-white'
                  : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
              }`}
            >
              {tab}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <select
            aria-label="Filter by playbook"
            value={playbookFilter}
            onChange={(e) => setPlaybookFilter(e.target.value)}
            className="h-8 rounded-md border border-slate-200 bg-white px-2.5 text-xs text-slate-700"
          >
            <option value="all">All allowed playbooks</option>
            <option value="overdue_invoices">Overdue Invoices</option>
            {(role === 'owner' || role === 'credit_control') && (
              <option value="credit_limit_breach">Credit Limit Breach</option>
            )}
            {role !== 'credit_control' && (
              <option value="dormant_accounts">Dormant Accounts</option>
            )}
            {role !== 'credit_control' && (
              <option value="stockout_risk">Stockout Risk</option>
            )}
            {role === 'owner' && (
              <option value="margin_erosion">Margin Erosion</option>
            )}
          </select>

          <Button variant="outline" size="sm" onClick={() => void loadInbox()} disabled={loading}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
        </div>
      </div>

      {banner && (
        <div className="flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-800">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{banner}</span>
        </div>
      )}

      {error && (
        <div className="rounded-md border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700">
          {error}
        </div>
      )}

      {/* Split-Pane Inbox */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Left: Action Queue */}
        <div className="space-y-2 lg:col-span-5">
          {loading && !data ? (
            <Card className="p-8 text-center text-sm text-slate-500">Loading governed actions...</Card>
          ) : data && data.items.length === 0 ? (
            <Card className="p-8 text-center text-sm text-slate-500">
              No actions match this filter.
            </Card>
          ) : (
            data?.items.map((item) => {
              const isSelected = item.id === selected?.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSelectedId(item.id)}
                  className={`w-full rounded-lg border p-3.5 text-left transition cursor-pointer ${
                    isSelected
                      ? 'border-slate-900 bg-white ring-1 ring-slate-900'
                      : 'border-slate-200 bg-white hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant={urgencyVariant(item.urgency)}>{item.urgency}</Badge>
                      <Badge variant={statusVariant(item.status)}>{item.status}</Badge>
                      <span className="text-[11px] font-medium text-slate-500">
                        {item.playbook === 'overdue_invoices' ? 'Overdue Invoices' : 'Dormant Account'}
                      </span>
                    </div>
                    <span className="shrink-0 text-sm font-semibold text-slate-900">
                      {formatMoney(item.impact)}
                    </span>
                  </div>

                  <div className="mt-2 text-sm font-medium text-slate-900">{item.subject_name}</div>
                  <div className="mt-0.5 line-clamp-2 text-xs text-slate-500">{item.title}</div>

                  <div className="mt-2.5 flex items-center justify-between text-[11px] text-slate-400">
                    <span>
                      Rep: <strong className="font-medium text-slate-600">{item.rep_code}</strong> ·{' '}
                      {item.evidence.length} source row{item.evidence.length === 1 ? '' : 's'}
                    </span>
                    {item.recovered.amount > 0 && (
                      <span className="font-semibold text-emerald-700">
                        Recovered {formatMoney(item.recovered)}
                      </span>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>

        {/* Right: Evidence & Editable Draft Inspector */}
        <div className="lg:col-span-7">
          {!selected || !draft ? (
            <Card className="flex h-64 items-center justify-center p-8 text-sm text-slate-500">
              Select an action to inspect evidence and review the email draft.
            </Card>
          ) : (
            <Card className="divide-y divide-slate-100">
              {/* Inspector Header */}
              <div className="p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <Badge variant={urgencyVariant(selected.urgency)}>{selected.urgency} urgency</Badge>
                      <Badge variant={statusVariant(selected.status)}>{selected.status}</Badge>
                      <span className="font-mono text-[11px] text-slate-400">{selected.id}</span>
                    </div>
                    <h2 className="mt-2 text-base font-semibold text-slate-900">
                      {selected.subject_name}
                    </h2>
                    <p className="mt-0.5 text-xs text-slate-600">{selected.title}</p>
                  </div>

                  <div className="text-right">
                    <div className="text-xl font-bold text-slate-900">
                      {formatMoney(selected.impact)}
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      className="mt-2"
                      onClick={() => onOpenCustomer(selected.subject_id)}
                    >
                      Customer Profile
                      <ArrowUpRight className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>

                {/* Outcomes Recovery Banner */}
                {selected.outcomes.length > 0 && (
                  <div className="mt-4 rounded-md border border-emerald-200 bg-emerald-50 p-3">
                    <div className="text-xs font-semibold text-emerald-800">
                      Verified Recovery: {formatMoney(selected.recovered)}
                    </div>
                    <ul className="mt-1 space-y-1 text-xs text-emerald-700">
                      {selected.outcomes.map((o) => (
                        <li key={o.id}>
                          {o.outcome_type === 'invoice_paid' ? 'Invoice paid' : 'Customer reordered'}:{' '}
                          <strong>{formatMoney(o.recovered)}</strong> (detected on run{' '}
                          <span className="font-mono">{o.detected_run_id}</span>)
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {selected.latest_decision && (
                  <div className="mt-3 rounded-md bg-slate-50 px-3 py-2 text-xs text-slate-600">
                    Last decision: <strong className="capitalize">{selected.latest_decision.decision}</strong> on{' '}
                    {formatDateTime(selected.latest_decision.created_at)}
                    {selected.latest_decision.delivery_mode && (
                      <> · mode: <span className="font-mono">{selected.latest_decision.delivery_mode}</span></>
                    )}
                    {selected.latest_decision.note && <> · &ldquo;{selected.latest_decision.note}&rdquo;</>}
                  </div>
                )}
              </div>

              {/* Auditable Evidence Table */}
              <div className="p-5">
                {selected.provenance && (
                  <div className="mb-3 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
                    <span className="font-semibold text-slate-700">Why this action exists: </span>
                    {selected.provenance.summary}
                    {selected.provenance.dq_checked_at && (
                      <span className="text-slate-400"> (checked {formatDateTime(selected.provenance.dq_checked_at)})</span>
                    )}
                  </div>
                )}
                <h3 className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Source Evidence ({selected.evidence.length} traceable row{selected.evidence.length === 1 ? '' : 's'})
                </h3>
                <div className="space-y-2">
                  {selected.evidence.map(toEvidenceView).map((ev, idx) => (
                    <div
                      key={`${ev.source ?? ev.label}-${idx}`}
                      className="rounded-md border border-slate-200 bg-slate-50/70 p-3 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium text-slate-800">{ev.label}</span>
                        {ev.value !== undefined && (
                          <span className="font-medium text-slate-700">{renderEvidenceValue(ev.value)}</span>
                        )}
                        {ev.source && (
                          <span className="font-mono text-[11px] text-slate-500">
                            {ev.source}
                            {ev.syncedAt && <> · synced {formatDateTime(ev.syncedAt)}</>}
                          </span>
                        )}
                      </div>
                      {ev.fields.length > 0 && (
                        <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3">
                          {ev.fields.map(([k, v]) => (
                            <div key={k} className="truncate">
                              <span className="text-slate-400">{k.replace(/_/g, ' ')}: </span>
                              <span className="font-medium text-slate-700">{renderEvidenceValue(v)}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {/* Editable Email Draft & Human Approval Controls */}
              <div className="space-y-3 p-5">
                <div className="flex items-center justify-between">
                  <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500">
                    <Mail className="h-3.5 w-3.5" />
                    Editable Email Draft (Human Approval Required)
                  </h3>
                  {!selected.can_approve && (
                    <Badge variant="muted">Read-only for {role}</Badge>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-600">
                      Recipient (Golden Contact)
                    </label>
                    <Input
                      value={draft.to}
                      disabled={!canAction}
                      onChange={(e) => setDraft({ ...draft, to: e.target.value })}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-600">
                      Contact Name
                    </label>
                    <Input
                      value={draft.contact_name}
                      disabled={!canAction}
                      onChange={(e) => setDraft({ ...draft, contact_name: e.target.value })}
                    />
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">Subject</label>
                  <Input
                    value={draft.subject}
                    disabled={!canAction}
                    onChange={(e) => setDraft({ ...draft, subject: e.target.value })}
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600">Body</label>
                  <Textarea
                    rows={8}
                    value={draft.body}
                    disabled={!canAction}
                    onChange={(e) => setDraft({ ...draft, body: e.target.value })}
                  />
                </div>

                {canAction && (
                  <>
                    <div>
                      <label className="mb-1 block text-xs font-medium text-slate-600">
                        Audit Note (optional)
                      </label>
                      <Input
                        placeholder="e.g., Confirmed invoice copy sent with accounts team"
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                      />
                    </div>

                    {scheduleMode && (
                      <div className="flex flex-wrap items-end gap-2 rounded-md border border-amber-200 bg-amber-50/60 p-3">
                        <div className="flex-1">
                          <label className="mb-1 block text-xs font-medium text-amber-900">
                            Schedule send time
                          </label>
                          <Input
                            type="datetime-local"
                            value={scheduleDateTime}
                            onChange={(e) => setScheduleDateTime(e.target.value)}
                          />
                        </div>
                        <Button size="sm" onClick={() => void handleSchedule()} disabled={busy}>
                          Confirm Schedule
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setScheduleMode(false)}
                        >
                          Cancel
                        </Button>
                      </div>
                    )}

                    {dismissMode && (
                      <div className="flex flex-wrap items-end gap-2 rounded-md border border-rose-200 bg-rose-50/60 p-3">
                        <div className="flex-1">
                          <label className="mb-1 block text-xs font-medium text-rose-900">
                            Reason for dismissal (required for audit log)
                          </label>
                          <Input
                            placeholder="e.g., Customer already confirmed BACS payment"
                            value={dismissReason}
                            onChange={(e) => setDismissReason(e.target.value)}
                          />
                        </div>
                        <Button
                          size="sm"
                          variant="destructive"
                          onClick={() => void handleDismiss()}
                          disabled={busy || !dismissReason.trim()}
                        >
                          Confirm Dismiss
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setDismissMode(false)}
                        >
                          Cancel
                        </Button>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2 pt-2">
                      <Button variant="secondary" onClick={() => void handleApprove()} disabled={busy}>
                        <Send className="h-3.5 w-3.5" />
                        {busy ? 'Sending...' : 'Approve & Send Email'}
                      </Button>
                      <Button
                        variant="outline"
                        onClick={() => {
                          setScheduleMode((v) => !v);
                          setDismissMode(false);
                        }}
                        disabled={busy}
                      >
                        <CalendarClock className="h-3.5 w-3.5" />
                        Schedule
                      </Button>
                      <Button
                        variant="outline"
                        onClick={() => {
                          setDismissMode((v) => !v);
                          setScheduleMode(false);
                        }}
                        disabled={busy}
                      >
                        <XCircle className="h-3.5 w-3.5" />
                        Dismiss
                      </Button>
                    </div>
                  </>
                )}
              </div>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
