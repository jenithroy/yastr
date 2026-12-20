import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BellRing,
  CheckCircle2,
  Code2,
  Cpu,
  Mail,
  PoundSterling,
  RefreshCw,
  Send,
  TrendingUp,
} from 'lucide-react';
import type { Role } from '@yastr/ontology';
import { api, ApiError, describeFrozenCompile, type AlertItem, type BrainPulsePayload } from '../lib/api';
import { formatDateTime, formatMoney } from '../lib/utils';
import { Badge, Button, Card } from '../components/ui';
import { PaymentDriftCard, TrendsCard } from '../components/BrainHistory';

export function BrainDashboardPage({
  role,
  onOpenInbox,
  onOpenCustomer,
  onOpenRules,
  onOpenTasks,
}: {
  role: Role;
  onOpenInbox: () => void;
  onOpenCustomer: (customerId: string) => void;
  onOpenRules: () => void;
  onOpenTasks: () => void;
}) {
  const [data, setData] = useState<BrainPulsePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [compiling, setCompiling] = useState(false);
  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  const canSeeAlerts = role === 'owner' || role === 'admin';

  const loadPulse = useCallback(async () => {
    setError(null);
    try {
      const [res, alertRes] = await Promise.all([
        api.getBrainPulse(),
        canSeeAlerts ? api.listAlerts('active') : Promise.resolve(null),
      ]);
      setData(res.data);
      setAlerts(alertRes?.data.items ?? []);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load Company Brain pulse');
    } finally {
      setLoading(false);
    }
  }, [canSeeAlerts]);

  useEffect(() => {
    void loadPulse();
  }, [loadPulse]);

  async function handleAcknowledge(id: string) {
    try {
      await api.acknowledgeAlert(id);
      setAlerts((prev) => prev.map((a) => (a.id === id ? { ...a, status: 'acknowledged' } : a)));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to acknowledge alert');
    }
  }

  async function handleRecompile() {
    setCompiling(true);
    setBanner(null);
    setError(null);
    try {
      const res = await api.compileNativePlaybooks();
      await loadPulse();
      const frozenMsg = describeFrozenCompile(res.data);
      if (frozenMsg) {
        setError(frozenMsg);
        return;
      }
      setBanner(
        `Compiler run complete: ${res.data.overdue_actions_upserted} overdue added (${res.data.overdue_actions_updated} refreshed), ${res.data.dormant_actions_upserted} dormant added, ${res.data.resolved_actions} resolved.`,
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to compile playbooks');
    } finally {
      setCompiling(false);
    }
  }

  async function handleQuickApprove(actionId: string, title: string) {
    setApprovingId(actionId);
    setBanner(null);
    setError(null);
    try {
      const res = await api.approveAction(actionId, { note: 'Approved from Company Brain cockpit' });
      await loadPulse();
      setBanner(
        `Executed "${title}" via ${res.data.delivery.delivery_mode} (msg: ${res.data.delivery.message_id}).`,
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to execute action');
    } finally {
      setApprovingId(null);
    }
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Cpu className="h-5 w-5 text-slate-900" />
            <h1 className="text-lg font-semibold tracking-tight text-slate-900">Company Brain</h1>
            {data && (
              <Badge variant={data.compiler_pipeline.status === 'healthy' ? 'success' : 'high'}>
                {data.compiler_pipeline.status === 'healthy'
                  ? 'Compiler Healthy'
                  : 'Degraded — Check Gates'}
              </Badge>
            )}
          </div>
          <p className="mt-0.5 text-xs text-slate-500">
            Deterministic operations compiler — live ontology state, £-ranked decisions, and verified recovery loops.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" disabled={loading} onClick={() => void loadPulse()}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
          {(role === 'owner' || role === 'credit_control') && (
            <Button variant="default" size="sm" disabled={compiling} onClick={() => void handleRecompile()}>
              <Code2 className="h-3.5 w-3.5" />
              {compiling ? 'Compiling...' : 'Compile Playbooks'}
            </Button>
          )}
        </div>
      </div>

      {banner && (
        <div className="rounded-md border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs text-emerald-800">
          {banner}
        </div>
      )}

      {error && (
        <div className="rounded-md border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700">
          {error}
        </div>
      )}

      {alerts.length > 0 && (
        <Card className="divide-y divide-slate-100 p-0">
          {alerts.slice(0, 5).map((al) => (
            <div key={al.id} className="flex flex-wrap items-start justify-between gap-3 px-4 py-2.5">
              <div className="flex min-w-0 items-start gap-2">
                <BellRing
                  className={`mt-0.5 h-4 w-4 shrink-0 ${al.severity === 'critical' ? 'text-rose-600' : 'text-amber-600'}`}
                />
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-slate-900">
                    {al.title}
                    {al.occurrences > 1 && <span className="ml-1 font-normal text-slate-400">×{al.occurrences}</span>}
                  </div>
                  <div className="text-[11px] text-slate-600">{al.detail}</div>
                  <div className="mt-0.5 font-mono text-[10px] text-slate-400">
                    {formatDateTime(al.last_seen_at)} · email {al.email_status}
                    {al.email_error ? ` (${al.email_error})` : ''}
                  </div>
                </div>
              </div>
              {al.status === 'open' ? (
                <Button variant="outline" size="sm" onClick={() => void handleAcknowledge(al.id)}>
                  Acknowledge
                </Button>
              ) : (
                <Badge variant="muted">acknowledged</Badge>
              )}
            </div>
          ))}
        </Card>
      )}

      {loading || !data ? (
        <Card className="p-8 text-center text-xs text-slate-500">
          Compiling live operational pulse...
        </Card>
      ) : (
        <>
          {/* 5-Stage Compiler Pipeline Schematic */}
          <Card className="p-4">
            <div className="mb-3 flex items-center justify-between text-[11px] font-mono uppercase tracking-wider text-slate-400">
              <span>Operations Compiler Pipeline (SPEC 01–04)</span>
              <span>Deterministic · Idempotent · Auditable</span>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-5">
              {data.compiler_pipeline.stages.map((st, idx) => (
                <div
                  key={st.id}
                  className="relative flex flex-col justify-between rounded-md border border-slate-200 bg-slate-50/70 px-3 py-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[10px] text-slate-400">{st.code} //</span>
                    <span
                      className={`h-2 w-2 rounded-full ${
                        st.status === 'ok'
                          ? 'bg-emerald-500'
                          : st.status === 'error'
                            ? 'bg-rose-500'
                            : st.status === 'warn'
                              ? 'bg-amber-500'
                              : 'bg-slate-300'
                      }`}
                    />
                  </div>
                  <div className="mt-1 text-xs font-semibold text-slate-900">{st.label}</div>
                  <div className="mt-0.5 truncate font-mono text-[11px] text-slate-600">{st.metric}</div>
                  {idx < data.compiler_pipeline.stages.length - 1 && (
                    <ArrowRight className="pointer-events-none absolute -right-2.5 top-1/2 hidden h-3.5 w-3.5 -translate-y-1/2 text-slate-300 sm:block" />
                  )}
                </div>
              ))}
            </div>
          </Card>

          {/* 4 Crisp £ Pulse KPIs */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Card className="p-4">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>Cash at Risk (Overdue)</span>
                <AlertTriangle className="h-4 w-4 text-rose-500" />
              </div>
              <div className="mt-2 text-2xl font-semibold tracking-tight text-slate-900">
                {formatMoney(data.pulse.cash_at_risk)}
              </div>
              <div className="mt-1 text-[11px] text-slate-400">
                Total open queue: {formatMoney(data.pulse.total_open_impact)}
              </div>
            </Card>

            <Card className="p-4">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>Verified £ Recovered</span>
                <PoundSterling className="h-4 w-4 text-emerald-600" />
              </div>
              <div className="mt-2 text-2xl font-semibold tracking-tight text-emerald-700">
                {formatMoney(data.pulse.verified_recovered_total)}
              </div>
              <div className="mt-1 text-[11px] text-slate-400">
                Last 30d: {formatMoney(data.pulse.verified_recovered_30d)}
              </div>
            </Card>

            <Card className="p-4">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>Dormant Revenue at Risk</span>
                <TrendingUp className="h-4 w-4 text-amber-600" />
              </div>
              <div className="mt-2 text-2xl font-semibold tracking-tight text-slate-900">
                {formatMoney(data.pulse.dormant_at_risk)}
              </div>
              <div className="mt-1 text-[11px] text-slate-400">
                Reactivation opportunities queued
              </div>
            </Card>

            <Card className="p-4">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>Open Decisions &amp; Tasks</span>
                <CheckCircle2 className="h-4 w-4 text-slate-500" />
              </div>
              <div className="mt-2 text-2xl font-semibold tracking-tight text-slate-900">
                {data.pulse.open_actions_count}
                <span className="ml-1.5 text-sm font-normal text-slate-400">
                  actions · {data.pulse.open_tasks_count} tasks
                </span>
              </div>
              <div className="mt-1 flex items-center gap-3 text-[11px]">
                <button
                  type="button"
                  onClick={onOpenInbox}
                  className="font-medium text-slate-700 underline underline-offset-2 hover:text-slate-900 cursor-pointer"
                >
                  Open Inbox
                </button>
                <button
                  type="button"
                  onClick={onOpenTasks}
                  className="font-medium text-slate-700 underline underline-offset-2 hover:text-slate-900 cursor-pointer"
                >
                  View Tasks
                </button>
              </div>
            </Card>
          </div>

          {data.trends && (
            <TrendsCard trends={data.trends} canRebuild={canSeeAlerts} onRebuilt={() => void loadPulse()} />
          )}

          {/* Main 2-Column Command Surface */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* Left 7 cols: Priority Decision Stream */}
            <div className="lg:col-span-7 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">Priority Decision Stream</h2>
                  <p className="text-xs text-slate-500">
                    Deterministic actions ranked by £ impact with traceable source evidence.
                  </p>
                </div>
                <Button variant="outline" size="sm" onClick={onOpenInbox}>
                  Full Inbox
                  <ArrowRight className="h-3.5 w-3.5" />
                </Button>
              </div>

              {data.priority_decisions.length === 0 ? (
                <Card className="p-8 text-center text-xs text-slate-500">
                  No open decisions in queue. Sync an accounting provider, import a CSV, or click Compile Playbooks.
                </Card>
              ) : (
                <div className="space-y-2.5">
                  {data.priority_decisions.map((item) => (
                    <Card key={item.id} className="p-4 space-y-2.5">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge variant={item.urgency}>{item.urgency}</Badge>
                            <Badge variant="muted">{item.playbook}</Badge>
                            <span className="font-mono text-[11px] text-slate-400">{item.rep_code}</span>
                          </div>
                          <div className="mt-1.5 text-sm font-semibold text-slate-900">{item.title}</div>
                          <button
                            type="button"
                            onClick={() => onOpenCustomer(item.subject_id)}
                            className="mt-0.5 text-xs text-slate-500 hover:text-slate-900 underline underline-offset-2 cursor-pointer"
                          >
                            {item.subject_name}
                          </button>
                        </div>

                        <div className="text-right">
                          <div className="text-base font-semibold text-slate-900">
                            {formatMoney(item.impact)}
                          </div>
                          <div className="font-mono text-[10px] text-slate-400">{item.status}</div>
                        </div>
                      </div>

                      {item.provenance && (
                        <div className="text-[11px] text-slate-400" title={item.provenance.dq_run_id ?? undefined}>
                          {item.provenance.summary}
                        </div>
                      )}

                      {item.evidence.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {item.evidence.slice(0, 4).map((ev, i) => {
                            const rawVal =
                              ev.value !== undefined
                                ? ev.value
                                : ev.fields
                                  ? Object.values(ev.fields)[0]
                                  : '';
                            const displayVal =
                              typeof rawVal === 'object' && rawVal !== null && 'amount' in rawVal
                                ? formatMoney(rawVal as { amount: number; currency: 'GBP' })
                                : String(rawVal ?? '');
                            return (
                              <span
                                key={`${item.id}-ev-${i}`}
                                className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] text-slate-600"
                              >
                                <span className="text-slate-400">{ev.label}:</span> {displayVal}
                              </span>
                            );
                          })}
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 pt-2.5">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => onOpenCustomer(item.subject_id)}
                        >
                          Inspect Account
                        </Button>
                        <Button variant="outline" size="sm" onClick={onOpenInbox}>
                          Review Draft
                        </Button>
                        {item.can_approve && (
                          <Button
                            variant="default"
                            size="sm"
                            disabled={approvingId === item.id}
                            onClick={() => void handleQuickApprove(item.id, item.title)}
                          >
                            <Send className="h-3.5 w-3.5" />
                            {approvingId === item.id ? 'Sending...' : 'Approve & Send'}
                          </Button>
                        )}
                      </div>
                    </Card>
                  ))}
                </div>
              )}
            </div>

            {/* Right 5 cols: Compiled Feedback Loops + Live Lineage Feed */}
            <div className="lg:col-span-5 space-y-5">
              {data.payment_drift && (data.payment_drift.total > 0 || (data.trends?.points.length ?? 0) > 0) && (
                <PaymentDriftCard drift={data.payment_drift} onOpenCustomer={onOpenCustomer} />
              )}

              {/* Compiled Feedback Loops */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-slate-900">Compiled Feedback Loops</h2>
                  <button
                    type="button"
                    onClick={onOpenRules}
                    className="text-xs font-medium text-slate-600 hover:text-slate-900 underline underline-offset-2 cursor-pointer"
                  >
                    Configure Rules
                  </button>
                </div>

                {data.loops.map((loop) => (
                  <Card key={loop.id} className="p-4 space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-xs font-semibold text-slate-900">{loop.name}</div>
                        <div className="font-mono text-[10px] text-slate-400">
                          {loop.id} · {loop.version}
                        </div>
                      </div>
                      <Badge variant={loop.enabled ? 'success' : 'muted'}>
                        {loop.enabled ? 'Active' : 'Paused'}
                      </Badge>
                    </div>

                    <div className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-[10px] text-slate-600">
                      {loop.trigger}
                    </div>

                    <div className="grid grid-cols-4 gap-2 text-xs">
                      <div>
                        <div className="text-[10px] text-slate-400">Open</div>
                        <div className="font-semibold text-slate-900">{loop.open_count}</div>
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-400">Resolved</div>
                        <div className="font-semibold text-slate-900">{loop.resolved_count}</div>
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-400">Approval</div>
                        <div className="font-semibold text-slate-900">
                          {Math.round(loop.approval_rate * 100)}%
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-400">Verified £</div>
                        <div className="font-semibold text-emerald-700">
                          {formatMoney(loop.verified_recovered)}
                        </div>
                      </div>
                    </div>
                  </Card>
                ))}
              </div>

              {/* Operational Lineage Feed */}
              <Card className="p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-slate-900">Operational Lineage Feed</h2>
                  <Mail className="h-3.5 w-3.5 text-slate-400" />
                </div>

                {data.operational_feed.length === 0 ? (
                  <p className="text-xs text-slate-400">
                    No operational events recorded yet. Sync accounting data or approve an action to populate live lineage.
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    {data.operational_feed.map((ev) => (
                      <div
                        key={ev.id}
                        className="flex items-start justify-between gap-2 border-b border-slate-100 pb-2 last:border-b-0 last:pb-0 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                                ev.status === 'success'
                                  ? 'bg-emerald-500'
                                  : ev.status === 'error'
                                    ? 'bg-rose-500'
                                    : 'bg-slate-400'
                              }`}
                            />
                            <span className="font-medium text-slate-800 truncate">{ev.title}</span>
                          </div>
                          <div className="ml-3 truncate text-[11px] text-slate-500">{ev.detail}</div>
                        </div>
                        <span className="shrink-0 font-mono text-[10px] text-slate-400">
                          {formatDateTime(ev.timestamp)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </Card>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
