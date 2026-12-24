import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  CalendarClock,
  Inbox,
  Mail,
  MousePointerClick,
  Send,
  XCircle,
} from 'lucide-react';
import type { EmailDraft, Money, Role } from '@yastr/ontology';
import { api, ApiError, type ActionItem, type ActionsListPayload } from '../lib/api';
import { nextWorkingMorning } from '../lib/dates';
import { toEvidenceView } from '../lib/evidence';
import { playbookLabel } from '../lib/playbooks';
import { cn, formatDateTime, formatMoney } from '../lib/utils';
import {
  Badge,
  Banner,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  PageHeader,
  Panel,
  RefreshButton,
  SectionTitle,
  Segmented,
  Select,
  Skeleton,
  SkeletonRows,
  Textarea,
} from '../components/ui';
import { useToast } from '../components/Toast';

const STATUS_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'open', label: 'Open' },
  { id: 'scheduled', label: 'Scheduled' },
  { id: 'done', label: 'Sent' },
  { id: 'resolved', label: 'Resolved' },
  { id: 'dismissed', label: 'Dismissed' },
] as const;

type StatusFilter = (typeof STATUS_FILTERS)[number]['id'];
type DecisionMode = 'approve' | 'schedule' | 'dismiss';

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

function statusLabel(s: ActionItem['status']) {
  return s === 'done' ? 'sent' : s;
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
  initialActionId,
  onDataChanged,
  onOpenCustomer,
}: {
  role: Role;
  /** Action to open first, when arriving from another screen. */
  initialActionId?: string | null;
  onDataChanged?: () => void;
  onOpenCustomer: (customerId: string) => void;
}) {
  const { pushToast } = useToast();
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [playbookFilter, setPlaybookFilter] = useState<string>('all');
  const [data, setData] = useState<ActionsListPayload | null>(null);
  const [runMeta, setRunMeta] = useState<{ runId: string | null; asOf: string | null }>({
    runId: null,
    asOf: null,
  });
  const [selectedId, setSelectedId] = useState<string | null>(initialActionId ?? null);
  // Below lg the list and the detail are separate views; above it they sit side by side
  const [detailOpen, setDetailOpen] = useState(Boolean(initialActionId));
  const [leavingId, setLeavingId] = useState<string | null>(null);
  /** Totals for the whole Inbox. The API sums whatever the filters match, so these load separately. */
  const [totals, setTotals] = useState<ActionsListPayload['summary'] | null>(null);
  /** Changing a filter leaves the totals as they are, so only a refresh or a decision asks for them again. */
  const totalsStaleRef = useRef(true);
  const requestRef = useRef(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Editable draft state
  const [draft, setDraft] = useState<EmailDraft | null>(null);
  const [note, setNote] = useState('');
  const [mode, setMode] = useState<DecisionMode>('approve');
  const [dismissReason, setDismissReason] = useState('');
  const [scheduleDateTime, setScheduleDateTime] = useState(() => nextWorkingMorning(new Date()));
  const [busy, setBusy] = useState(false);

  const loadInbox = useCallback(async () => {
    const request = ++requestRef.current;
    setLoading(true);
    setError(null);
    try {
      const filtered = statusFilter !== 'all' || playbookFilter !== 'all';
      const [res, unfiltered] = await Promise.all([
        api.listActions({ status: statusFilter, playbook: playbookFilter }),
        filtered && totalsStaleRef.current ? api.listActions({ limit: 1 }) : null,
      ]);
      if (request !== requestRef.current) return;
      setData(res.data);
      const whole = filtered ? unfiltered : res;
      if (whole) {
        setTotals(whole.data.summary);
        totalsStaleRef.current = false;
      }
      setRunMeta({ runId: res.run_id, asOf: res.as_of });
      setSelectedId((prev) => {
        if (prev && res.data.items.some((i) => i.id === prev)) return prev;
        if (prev) setDetailOpen(false);
        return res.data.items[0]?.id ?? null;
      });
    } catch (err) {
      if (request !== requestRef.current) return;
      setError(err instanceof ApiError ? err.message : 'Failed to load actions');
    } finally {
      if (request === requestRef.current) {
        setLoading(false);
        setLeavingId(null);
      }
    }
  }, [statusFilter, playbookFilter]);

  useEffect(() => {
    void loadInbox();
  }, [loadInbox]);

  const reloadInbox = useCallback(() => {
    totalsStaleRef.current = true;
    return loadInbox();
  }, [loadInbox]);

  const selected = data?.items.find((i) => i.id === selectedId) ?? null;

  // J/K step through the list from anywhere outside a field; arrow keys do so inside the list
  useEffect(() => {
    const items = data?.items ?? [];
    if (items.length === 0) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, dialog')) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const inList = Boolean(target && listRef.current?.contains(target));
      const step =
        e.key === 'j' || (inList && e.key === 'ArrowDown')
          ? 1
          : e.key === 'k' || (inList && e.key === 'ArrowUp')
            ? -1
            : 0;
      if (step === 0) return;
      e.preventDefault();
      const idx = items.findIndex((i) => i.id === selectedId);
      const next = items[Math.min(items.length - 1, Math.max(0, idx + step))];
      if (!next) return;
      setSelectedId(next.id);
      const row = listRef.current?.querySelector<HTMLElement>(`[data-action="${CSS.escape(next.id)}"]`);
      row?.scrollIntoView({ block: 'nearest' });
      if (inList) row?.focus({ preventScroll: true });
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [data?.items, selectedId]);

  useEffect(() => {
    setActionError(null);
    setMode('approve');
    setNote('');
    setDismissReason('');
    setDraft(selected ? { ...selected.draft } : null);
    // Reset only when the action itself changes, not on every list refresh
  }, [selected?.id, selected?.updated_at]);

  function openAction(id: string) {
    setSelectedId(id);
    setDetailOpen(true);
    if (window.matchMedia('(max-width: 1023px)').matches) window.scrollTo(0, 0);
  }

  /** Fade the handled row out first when the current filter is about to drop it. */
  async function finishDecision(id: string) {
    onDataChanged?.();
    if (statusFilter === 'open' || statusFilter === 'scheduled') {
      setLeavingId(id);
      await new Promise((resolve) => window.setTimeout(resolve, 160));
    }
    await reloadInbox();
  }

  async function runDecision(fallback: string, work: () => Promise<string>, kind: 'success' | 'info') {
    if (!selected) return;
    setBusy(true);
    setActionError(null);
    try {
      pushToast(kind, await work());
      await finishDecision(selected.id);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : fallback);
    } finally {
      setBusy(false);
    }
  }

  function handleApprove() {
    if (!selected || !draft) return;
    void runDecision(
      'Failed to approve action',
      async () => {
        const res = await api.approveAction(selected.id, { draft, note: note.trim() || undefined });
        const d = res.data.delivery;
        return d.delivery_mode === 'dry_run'
          ? `Approved in dry run. The email to ${d.to} was recorded, not sent.`
          : `Approved and sent to ${d.to} (${d.message_id}).`;
      },
      'success',
    );
  }

  function handleDismiss() {
    if (!selected || !dismissReason.trim()) return;
    void runDecision(
      'Failed to dismiss action',
      async () => {
        await api.dismissAction(selected.id, dismissReason.trim());
        return `Dismissed action for ${selected.subject_name}`;
      },
      'info',
    );
  }

  function handleSchedule() {
    if (!selected || !draft || !scheduleDateTime) return;
    void runDecision(
      'Failed to schedule action',
      async () => {
        const iso = new Date(scheduleDateTime).toISOString();
        await api.scheduleAction(selected.id, {
          scheduled_for: iso,
          draft,
          note: note.trim() || undefined,
        });
        return `Scheduled action for ${formatDateTime(iso)}`;
      },
      'success',
    );
  }

  const canAction =
    selected !== null &&
    selected.can_approve &&
    (selected.status === 'open' || selected.status === 'scheduled');

  const counts = totals?.counts_by_status;
  const evidence = selected?.evidence.map(toEvidenceView) ?? [];
  const factEvidence = evidence.filter((ev) => ev.fields.length === 0);
  const recordEvidence = evidence.filter((ev) => ev.fields.length > 0);

  return (
    <div className="space-y-5">
      <div className={cn('space-y-5', detailOpen && 'hidden lg:block')}>
        <PageHeader
          title="Action Inbox"
          subtitle="Review the evidence and the draft, then approve, schedule or dismiss."
          actions={<RefreshButton loading={loading} onClick={() => void reloadInbox()} />}
        />

        <div className="yastr-stagger grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-5">
          <Card className="min-w-0 p-4">
            <div className="text-xs text-zinc-400">Open £ at stake</div>
            {totals ? (
              <>
                <div className="mt-1.5 truncate font-mono text-lg font-semibold tabular-nums text-white sm:text-xl">
                  {formatMoney(totals.open_impact)}
                </div>
                <div className="mt-1 text-[11px] text-zinc-500">
                  {counts?.open ?? 0} open · {counts?.scheduled ?? 0} scheduled
                </div>
              </>
            ) : (
              <Skeleton className="mt-2 h-10 w-4/5" />
            )}
          </Card>
          <Card className="min-w-0 p-4">
            <div className="text-xs text-zinc-400">Verified £ recovered</div>
            {totals ? (
              <>
                <div className="mt-1.5 truncate font-mono text-lg font-semibold tabular-nums text-emerald-300 sm:text-xl">
                  {formatMoney(totals.total_recovered)}
                </div>
                <div className="mt-1 text-[11px] text-zinc-500">
                  {counts?.resolved ?? 0} resolved on later syncs
                </div>
              </>
            ) : (
              <Skeleton className="mt-2 h-10 w-4/5" />
            )}
          </Card>
          <Card className="min-w-0 p-4">
            <div className="text-xs text-zinc-400">Sent and tracking</div>
            {totals ? (
              <>
                <div className="mt-1.5 font-mono text-lg font-semibold tabular-nums text-white sm:text-xl">
                  {counts?.done ?? 0}
                </div>
                <div className="mt-1 text-[11px] text-zinc-500">Awaiting payment or reorder</div>
              </>
            ) : (
              <Skeleton className="mt-2 h-10 w-4/5" />
            )}
          </Card>
          <Card className="min-w-0 p-4">
            <div className="text-xs text-zinc-400">Data snapshot</div>
            {data ? (
              <>
                <div className="mt-1.5 text-sm font-medium leading-7 text-zinc-200">{formatDateTime(runMeta.asOf)}</div>
                <div className="mt-1 break-all font-mono text-[11px] text-zinc-500">
                  {runMeta.runId ?? 'No sync run yet'}
                </div>
              </>
            ) : (
              <Skeleton className="mt-2 h-10 w-4/5" />
            )}
          </Card>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <Segmented
            kind="filter"
            ariaLabel="Filter by status"
            value={statusFilter}
            onChange={setStatusFilter}
            options={STATUS_FILTERS}
          />
          <Select
            aria-label="Filter by playbook"
            value={playbookFilter}
            onChange={(e) => setPlaybookFilter(e.target.value)}
            className="w-full sm:w-52"
          >
            <option value="all">All playbooks</option>
            <option value="overdue_invoices">Overdue Invoices</option>
            {(role === 'owner' || role === 'credit_control') && (
              <option value="credit_limit_breach">Credit Limit Breach</option>
            )}
            {role !== 'credit_control' && <option value="dormant_accounts">Dormant Accounts</option>}
            {role !== 'credit_control' && <option value="stockout_risk">Stockout Risk</option>}
            {role === 'owner' && <option value="margin_erosion">Margin Erosion</option>}
          </Select>
        </div>

        {error && <Banner tone="error">{error}</Banner>}
      </div>

      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-12">
        {/* Queue: pinned beside the detail on desktop so neither pushes the other off screen */}
        <div className={cn('min-w-0 lg:sticky lg:top-4 lg:col-span-5', detailOpen && 'hidden lg:block')}>
          {!data ? (
            loading && (
              <Card>
                <SkeletonRows rows={6} />
              </Card>
            )
          ) : data.items.length === 0 ? (
            <Card>
              <EmptyState icon={Inbox} title="No actions match this filter">
                Try another status or playbook. New actions appear after the next sync or compile.
              </EmptyState>
            </Card>
          ) : (
            <>
              <div className="mb-2 flex items-center justify-between px-1 text-[11px] text-zinc-500">
                <span>
                  {data.items.length} action{data.items.length === 1 ? '' : 's'}
                </span>
                <span className="hidden items-center gap-1.5 lg:flex">
                  <kbd className="rounded border border-white/12 bg-white/[0.05] px-1.5 font-mono text-zinc-400">J</kbd>
                  <kbd className="rounded border border-white/12 bg-white/[0.05] px-1.5 font-mono text-zinc-400">K</kbd>
                  to move
                </span>
              </div>
              <div
                ref={listRef}
                key={`${statusFilter}-${playbookFilter}`}
                className="yastr-stagger -m-1 space-y-2 p-1 lg:max-h-[calc(100vh-4.5rem)] lg:overflow-y-auto"
              >
                {data.items.map((item) => {
                  const isSelected = item.id === selected?.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-action={item.id}
                      aria-current={isSelected || undefined}
                      onClick={() => openAction(item.id)}
                      className={cn(
                        'yastr-btn yastr-focus relative w-full overflow-hidden rounded-2xl border p-3.5 text-left cursor-pointer',
                        isSelected
                          ? 'border-white/20 bg-white/[0.04] lg:border-white/45 lg:bg-white/[0.1]'
                          : 'border-white/[0.08] bg-[#0c0e13]/80 hover:border-white/[0.16] hover:bg-white/[0.04]',
                        leavingId === item.id && 'yastr-leaving',
                      )}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                          <Badge variant={urgencyVariant(item.urgency)}>{item.urgency}</Badge>
                          <Badge variant={statusVariant(item.status)}>{statusLabel(item.status)}</Badge>
                          <span className="text-[11px] text-zinc-400">{playbookLabel(item.playbook)}</span>
                        </div>
                        <span className="shrink-0 font-mono text-sm font-semibold tabular-nums text-white">
                          {formatMoney(item.impact)}
                        </span>
                      </div>

                      <div className="mt-2 text-sm font-medium text-white">{item.subject_name}</div>
                      <div className="mt-0.5 line-clamp-2 text-xs leading-relaxed text-zinc-400">{item.title}</div>

                      <div className="mt-2 flex items-center justify-between gap-3 text-[11px] text-zinc-500">
                        <span className="font-mono">{item.rep_code}</span>
                        {item.recovered.amount > 0 && (
                          <span className="font-medium text-emerald-300">
                            Recovered <span className="font-mono tabular-nums">{formatMoney(item.recovered)}</span>
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>

        {/* Evidence, draft and decision */}
        <div className={cn('min-w-0 lg:col-span-7', !detailOpen && 'hidden lg:block')}>
          <Button variant="outline" size="sm" className="mb-4 lg:hidden" onClick={() => setDetailOpen(false)}>
            <ArrowLeft className="h-3.5 w-3.5" />
            All actions
          </Button>

          {!selected || !draft ? (
            <Card>
              {loading ? (
                <div className="space-y-4 p-5" role="status" aria-label="Loading">
                  <Skeleton className="h-5 w-1/2" />
                  <Skeleton className="h-28 w-full" />
                  <Skeleton className="h-44 w-full" />
                </div>
              ) : (
                <EmptyState icon={MousePointerClick} title="Select an action">
                  Its evidence and email draft appear here.
                </EmptyState>
              )}
            </Card>
          ) : (
            <Card key={selected.id} className="yastr-screen-enter divide-y divide-white/[0.06]">
              <div className="p-5">
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant={urgencyVariant(selected.urgency)}>{selected.urgency} urgency</Badge>
                      <Badge variant={statusVariant(selected.status)}>{statusLabel(selected.status)}</Badge>
                      <Badge variant="muted">{playbookLabel(selected.playbook)}</Badge>
                    </div>
                    <h2 className="mt-2.5 text-base font-semibold leading-snug text-white">
                      {selected.subject_name}
                    </h2>
                    <p className="mt-0.5 text-xs leading-relaxed text-zinc-400">{selected.title}</p>
                    <p className="mt-1.5 truncate font-mono text-[11px] text-zinc-500" title={selected.id}>
                      {selected.id}
                    </p>
                  </div>

                  <div className="shrink-0 text-right">
                    <div className="font-mono text-lg font-semibold tabular-nums text-white sm:text-xl">
                      {formatMoney(selected.impact)}
                    </div>
                    {selected.subject_type === 'customer' && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="mt-2"
                        onClick={() => onOpenCustomer(selected.subject_id)}
                      >
                        Account
                        <ArrowUpRight className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>
                </div>

                {selected.outcomes.length > 0 && (
                  <Banner tone="success" className="mt-4">
                    <div className="font-semibold">
                      Verified recovery: <span className="font-mono">{formatMoney(selected.recovered)}</span>
                    </div>
                    <ul className="mt-1 space-y-1">
                      {selected.outcomes.map((o) => (
                        <li key={o.id}>
                          {o.outcome_type === 'invoice_paid' ? 'Invoice paid' : 'Customer reordered'}:{' '}
                          <span className="font-mono font-medium">{formatMoney(o.recovered)}</span>, detected on run{' '}
                          <span className="break-all font-mono">{o.detected_run_id}</span>
                        </li>
                      ))}
                    </ul>
                  </Banner>
                )}

                {selected.latest_decision && (
                  <p className="mt-3 text-xs leading-relaxed text-zinc-400">
                    Last decision: <span className="font-medium text-zinc-200">{selected.latest_decision.decision}</span>{' '}
                    on {formatDateTime(selected.latest_decision.created_at)}
                    {selected.latest_decision.delivery_mode && (
                      <>
                        {selected.latest_decision.delivery_mode === 'dry_run'
                          ? ' in dry run, so no email was sent'
                          : ' and emailed'}
                      </>
                    )}
                    {selected.latest_decision.note && <> · &ldquo;{selected.latest_decision.note}&rdquo;</>}
                  </p>
                )}
              </div>

              <div className="space-y-3 p-5">
                <SectionTitle
                  hint={
                    selected.provenance && (
                      <>
                        {selected.provenance.summary}
                        {selected.provenance.dq_checked_at && (
                          <> Checked {formatDateTime(selected.provenance.dq_checked_at)}.</>
                        )}
                      </>
                    )
                  }
                >
                  Why this action exists
                </SectionTitle>

                {factEvidence.length > 0 && (
                  <Panel className="py-1">
                    <dl className="divide-y divide-white/[0.06]">
                      {factEvidence.map((ev, idx) => (
                        <div key={`${ev.label}-${idx}`} className="flex items-start justify-between gap-4 py-2 text-xs">
                          <dt className="shrink-0 text-zinc-400">{ev.label}</dt>
                          <dd className="min-w-0 break-words text-right font-mono tabular-nums text-zinc-100">
                            {renderEvidenceValue(ev.value)}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </Panel>
                )}

                {recordEvidence.map((ev, idx) => (
                  <Panel key={`${ev.source ?? ev.label}-${idx}`} className="text-xs">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                      <span className="font-medium text-zinc-100">{ev.label}</span>
                      {ev.source && (
                        <span className="break-all font-mono text-[11px] text-zinc-500">
                          {ev.source}
                          {ev.syncedAt && <> · synced {formatDateTime(ev.syncedAt)}</>}
                        </span>
                      )}
                    </div>
                    <dl className="mt-2.5 grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
                      {ev.fields.map(([k, v]) => (
                        <div key={k} className="min-w-0">
                          <dt className="text-[11px] text-zinc-500">{k.replace(/_/g, ' ')}</dt>
                          <dd className="truncate font-mono tabular-nums text-zinc-200" title={renderEvidenceValue(v)}>
                            {renderEvidenceValue(v)}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </Panel>
                ))}
              </div>

              <div className="space-y-3 p-5">
                <SectionTitle
                  icon={Mail}
                  actions={!selected.can_approve && <Badge variant="muted">Read-only for your role</Badge>}
                >
                  Email draft
                </SectionTitle>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label="Recipient">
                    <Input
                      value={draft.to}
                      disabled={!canAction}
                      onChange={(e) => setDraft({ ...draft, to: e.target.value })}
                    />
                  </Field>
                  <Field label="Contact name">
                    <Input
                      value={draft.contact_name}
                      disabled={!canAction}
                      onChange={(e) => setDraft({ ...draft, contact_name: e.target.value })}
                    />
                  </Field>
                </div>

                <Field label="Subject">
                  <Input
                    value={draft.subject}
                    disabled={!canAction}
                    onChange={(e) => setDraft({ ...draft, subject: e.target.value })}
                  />
                </Field>

                <Field label="Body">
                  <Textarea
                    rows={8}
                    value={draft.body}
                    disabled={!canAction}
                    onChange={(e) => setDraft({ ...draft, body: e.target.value })}
                  />
                </Field>

                {canAction && (
                  <Field label="Audit note (optional)">
                    <Input
                      placeholder="e.g. Invoice copy confirmed with accounts team"
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                    />
                  </Field>
                )}
              </div>

              {canAction && (
                <div className="sticky bottom-0 z-10 rounded-b-2xl bg-[#0c0f16] p-4 sm:px-5">
                  {actionError && (
                    <Banner tone="error" className="mb-3">
                      {actionError}
                    </Banner>
                  )}
                  <div key={mode} className="yastr-screen-enter">
                    {mode === 'approve' && (
                      <div className="flex flex-wrap items-center gap-2">
                        <Button className="flex-1 sm:flex-none" onClick={handleApprove} loading={busy}>
                          <Send className="h-3.5 w-3.5" />
                          Approve &amp; Send
                        </Button>
                        <Button
                          variant="outline"
                          disabled={busy}
                          onClick={() => {
                            setScheduleDateTime(nextWorkingMorning(new Date()));
                            setMode('schedule');
                          }}
                        >
                          <CalendarClock className="h-3.5 w-3.5" />
                          Schedule
                        </Button>
                        <Button variant="ghost" disabled={busy} onClick={() => setMode('dismiss')}>
                          <XCircle className="h-3.5 w-3.5" />
                          Dismiss
                        </Button>
                      </div>
                    )}

                    {mode === 'schedule' && (
                      <div className="flex flex-wrap items-end gap-2">
                        <Field label="Send at" className="min-w-52 flex-1">
                          <Input
                            type="datetime-local"
                            value={scheduleDateTime}
                            onChange={(e) => setScheduleDateTime(e.target.value)}
                          />
                        </Field>
                        <Button onClick={handleSchedule} loading={busy} disabled={!scheduleDateTime}>
                          Confirm schedule
                        </Button>
                        <Button variant="ghost" disabled={busy} onClick={() => setMode('approve')}>
                          Cancel
                        </Button>
                      </div>
                    )}

                    {mode === 'dismiss' && (
                      <div className="flex flex-wrap items-end gap-2">
                        <Field label="Reason, kept in the audit log" className="min-w-52 flex-1">
                          <Input
                            autoFocus
                            placeholder="e.g. Customer has confirmed BACS payment"
                            value={dismissReason}
                            onChange={(e) => setDismissReason(e.target.value)}
                          />
                        </Field>
                        <Button
                          variant="destructive"
                          onClick={handleDismiss}
                          loading={busy}
                          disabled={!dismissReason.trim()}
                        >
                          Dismiss action
                        </Button>
                        <Button variant="ghost" disabled={busy} onClick={() => setMode('approve')}>
                          Cancel
                        </Button>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
