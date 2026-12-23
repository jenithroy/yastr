import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  BellRing,
  CheckCircle2,
  Code2,
  Database,
  Layers,
  Mail,
  RefreshCw,
  Send,
  Sparkles,
  TrendingUp,
} from 'lucide-react';
import type { Role } from '@yastr/ontology';
import { api, ApiError, describeFrozenCompile, type AlertItem, type BrainPulsePayload } from '../lib/api';
import { formatDateTime, formatMoney } from '../lib/utils';
import { Badge, Button, Card } from '../components/ui';
import { PaymentDriftCard } from '../components/BrainHistory';

function getGreetingPrefix(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

function formatEyebrowDate(): string {
  return new Date()
    .toLocaleDateString('en-US', {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
    })
    .toUpperCase();
}

function buildSmoothSplinePath(pts: Array<{ x: number; y: number }>): string {
  if (pts.length === 0) return '';
  if (pts.length === 1) return `M ${pts[0]!.x} ${pts[0]!.y}`;
  let d = `M ${pts[0]!.x.toFixed(1)} ${pts[0]!.y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)]!;
    const p1 = pts[i]!;
    const p2 = pts[i + 1]!;
    const p3 = pts[Math.min(pts.length - 1, i + 2)]!;
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
}

/**
 * Real dated time-series spline chart — ONLY renders when >= 2 real DB data points exist.
 */
function RealTimeSeriesSpline({
  series,
  referenceValue,
  referenceLabel,
}: {
  series: Array<{ label: string; value: number; detail?: string }>;
  referenceValue?: number;
  referenceLabel?: string;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const width = 680;
  const height = 210;
  const padLeft = 52;
  const padRight = 18;
  const padTop = 22;
  const padBottom = 28;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const maxVal = Math.max(
    1,
    referenceValue ? referenceValue * 1.1 : 0,
    ...series.map((s) => s.value * 1.15),
  );

  const coords = series.map((pt, i) => {
    const x =
      series.length <= 1
        ? padLeft + plotW / 2
        : padLeft + (i / (series.length - 1)) * plotW;
    const y = padTop + plotH - (Math.max(0, pt.value) / maxVal) * plotH;
    return { ...pt, x, y };
  });

  const linePath = buildSmoothSplinePath(coords);
  const lastPt = coords[coords.length - 1];
  const firstPt = coords[0];
  const areaPath =
    firstPt && lastPt
      ? `${linePath} L ${lastPt.x.toFixed(1)} ${(padTop + plotH).toFixed(1)} L ${firstPt.x.toFixed(1)} ${(padTop + plotH).toFixed(1)} Z`
      : '';

  const refY =
    referenceValue && referenceValue > 0
      ? padTop + plotH - (Math.min(referenceValue, maxVal) / maxVal) * plotH
      : null;

  const yTicks = [0, 0.33, 0.66, 1].map((frac) => ({
    val: Math.round(maxVal * frac),
    y: padTop + plotH - frac * plotH,
  }));

  const formatCompactGbp = (v: number) =>
    v >= 1000 ? `£${(v / 1000).toFixed(v >= 10_000 ? 0 : 1)}k` : `£${Math.round(v)}`;

  const active = hoverIdx !== null ? coords[hoverIdx] : lastPt;

  return (
    <div className="relative w-full">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-[210px] w-full overflow-visible"
        role="img"
        aria-label="Live operational time series"
      >
        <defs>
          <linearGradient id="yastrBlueArea" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.34" />
            <stop offset="55%" stopColor="#2563eb" stopOpacity="0.12" />
            <stop offset="100%" stopColor="#020617" stopOpacity="0" />
          </linearGradient>
          <linearGradient id="yastrBlueStroke" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#3b82f6" />
            <stop offset="55%" stopColor="#38bdf8" />
            <stop offset="100%" stopColor="#7dd3fc" />
          </linearGradient>
          <filter id="yastrBlueGlow" x="-20%" y="-20%" width="140%" height="140%">
            <feGaussianBlur stdDeviation="3.5" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {yTicks.map((t, i) => (
          <g key={i}>
            <line
              x1={padLeft}
              x2={width - padRight}
              y1={t.y}
              y2={t.y}
              stroke="rgba(148, 163, 184, 0.12)"
              strokeWidth="1"
            />
            <text
              x={padLeft - 8}
              y={t.y + 3.5}
              textAnchor="end"
              fill="#64748b"
              fontSize="10"
              fontFamily="ui-monospace, SFMono-Regular, monospace"
            >
              {formatCompactGbp(t.val)}
            </text>
          </g>
        ))}

        {refY !== null && referenceLabel && (
          <g>
            <line
              x1={padLeft}
              x2={width - padRight}
              y1={refY}
              y2={refY}
              stroke="#38bdf8"
              strokeOpacity="0.5"
              strokeWidth="1.2"
              strokeDasharray="4 4"
            />
            <text
              x={width - padRight}
              y={refY - 6}
              textAnchor="end"
              fill="#7dd3fc"
              fontSize="10"
              fontWeight="600"
            >
              {referenceLabel}
            </text>
          </g>
        )}

        {areaPath && <path d={areaPath} fill="url(#yastrBlueArea)" />}
        {linePath && (
          <path
            d={linePath}
            fill="none"
            stroke="url(#yastrBlueStroke)"
            strokeWidth="2.6"
            strokeLinecap="round"
            filter="url(#yastrBlueGlow)"
          />
        )}

        {coords.map((pt, i) => {
          const showLabel =
            coords.length <= 8 ||
            i === 0 ||
            i === coords.length - 1 ||
            i % Math.ceil(coords.length / 6) === 0;
          const isActive = active && active.x === pt.x;
          return (
            <g key={i}>
              {showLabel && (
                <text
                  x={pt.x}
                  y={height - 6}
                  textAnchor="middle"
                  fill="#64748b"
                  fontSize="10"
                  fontFamily="ui-monospace, SFMono-Regular, monospace"
                >
                  {pt.label}
                </text>
              )}
              {isActive && (
                <>
                  <circle cx={pt.x} cy={pt.y} r="9" fill="#38bdf8" fillOpacity="0.22" />
                  <circle
                    cx={pt.x}
                    cy={pt.y}
                    r="4.2"
                    fill="#e0f2fe"
                    stroke="#0284c7"
                    strokeWidth="2"
                  />
                </>
              )}
              <rect
                x={pt.x - 18}
                y={padTop}
                width={36}
                height={plotH}
                fill="transparent"
                className="cursor-pointer"
                onMouseEnter={() => setHoverIdx(i)}
                onMouseLeave={() => setHoverIdx(null)}
              />
            </g>
          );
        })}
      </svg>

      {active && (
        <div className="pointer-events-none absolute right-2 top-0 rounded-full border border-sky-400/25 bg-[#061028]/90 px-2.5 py-1 font-mono text-[10px] text-sky-200 backdrop-blur">
          {active.label}: {formatMoney({ amount: active.value, currency: 'GBP' })}
          {active.detail ? ` · ${active.detail}` : ''}
        </div>
      )}
    </div>
  );
}

/**
 * Real data-backed interactive exposure breakdown by live open actions/subjects.
 * Used when viewing live open queue by account or before multi-day snapshots exist.
 */
function LiveExposureBreakdown({
  decisions,
  onSelectSubject,
}: {
  decisions: BrainPulsePayload['priority_decisions'];
  onSelectSubject: (subjectId: string) => void;
}) {
  if (decisions.length === 0) {
    return (
      <div className="flex h-[210px] flex-col items-center justify-center rounded-xl border border-dashed border-blue-400/20 bg-blue-950/20 px-6 text-center">
        <Database className="h-5 w-5 text-sky-400/60" />
        <p className="mt-2 text-xs font-medium text-slate-200">No open £ exposure in this view</p>
        <p className="mt-0.5 text-[11px] text-slate-400">
          Import invoices, connect Xero/QuickBooks/Sage, or add SKUs in Rules &amp; Code to populate live decisions.
        </p>
      </div>
    );
  }

  const maxImpact = Math.max(1, ...decisions.map((d) => d.impact.amount));

  return (
    <div className="space-y-2.5 pt-1">
      <div className="flex items-center justify-between text-[10px] font-mono uppercase tracking-wider text-sky-300/70">
        <span>Live Open £ at Stake by Account (Top {decisions.length})</span>
        <span>Click any bar to inspect</span>
      </div>
      <div className="space-y-2">
        {decisions.slice(0, 6).map((item) => {
          const pct = Math.max(4, Math.round((item.impact.amount / maxImpact) * 100));
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectSubject(item.subject_id)}
              className="group block w-full rounded-xl border border-blue-400/10 bg-[#050d21]/65 px-3 py-2 text-left transition hover:border-sky-400/35 hover:bg-blue-950/55 cursor-pointer"
            >
              <div className="flex items-center justify-between gap-2 text-xs">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="truncate font-medium text-slate-100 group-hover:text-white">
                    {item.subject_name}
                  </span>
                  <span className="hidden rounded-full border border-blue-400/20 bg-blue-500/10 px-2 py-0.5 font-mono text-[10px] text-sky-300 sm:inline">
                    {item.playbook}
                  </span>
                </div>
                <span className="shrink-0 font-mono font-semibold text-white tabular-nums">
                  {formatMoney(item.impact)}
                </span>
              </div>
              <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-blue-950/80">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${
                    item.urgency === 'high'
                      ? 'bg-gradient-to-r from-blue-600 via-sky-400 to-cyan-300 shadow-[0_0_12px_rgba(56,189,248,0.45)]'
                      : 'bg-gradient-to-r from-blue-700 to-sky-500'
                  }`}
                  style={{ width: `${pct}%` }}
                />
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function RecoveryArcGauge({ percent }: { percent: number }) {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  const cx = 130;
  const cy = 116;
  const r = 82;
  const startAngle = Math.PI;
  const endAngle = 0;
  const valueAngle = startAngle - (clamped / 100) * Math.PI;

  const arcPoint = (angle: number, radius: number) => ({
    x: cx + radius * Math.cos(angle),
    y: cy - radius * Math.sin(angle),
  });

  const trackStart = arcPoint(startAngle, r);
  const trackEnd = arcPoint(endAngle, r);
  const valEnd = arcPoint(valueAngle, r);
  const needleTip = arcPoint(valueAngle, r - 24);

  const ticks = Array.from({ length: 19 }, (_, i) => {
    const a = Math.PI - (i / 18) * Math.PI;
    const p1 = arcPoint(a, r + 10);
    const p2 = arcPoint(a, r + (i % 3 === 0 ? 17 : 14));
    return { p1, p2, major: i % 3 === 0 };
  });

  return (
    <svg viewBox="0 0 260 142" className="mx-auto w-full max-w-[260px]" aria-label={`Recovery rate ${clamped}%`}>
      <defs>
        <linearGradient id="yastrGaugeGrad" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#1d4ed8" />
          <stop offset="55%" stopColor="#0ea5e9" />
          <stop offset="100%" stopColor="#7dd3fc" />
        </linearGradient>
      </defs>

      {ticks.map((t, idx) => (
        <line
          key={idx}
          x1={t.p1.x}
          y1={t.p1.y}
          x2={t.p2.x}
          y2={t.p2.y}
          stroke={t.major ? 'rgba(125, 211, 252, 0.45)' : 'rgba(148, 163, 184, 0.2)'}
          strokeWidth={t.major ? '1.6' : '1'}
          strokeLinecap="round"
        />
      ))}

      <path
        d={`M ${trackStart.x} ${trackStart.y} A ${r} ${r} 0 0 1 ${trackEnd.x} ${trackEnd.y}`}
        fill="none"
        stroke="rgba(30, 58, 138, 0.35)"
        strokeWidth="12"
        strokeLinecap="round"
      />

      {clamped > 0 && (
        <path
          d={`M ${trackStart.x} ${trackStart.y} A ${r} ${r} 0 0 1 ${valEnd.x.toFixed(1)} ${valEnd.y.toFixed(1)}`}
          fill="none"
          stroke="url(#yastrGaugeGrad)"
          strokeWidth="12"
          strokeLinecap="round"
        />
      )}

      <line
        x1={cx}
        y1={cy}
        x2={needleTip.x}
        y2={needleTip.y}
        stroke="#bae6fd"
        strokeWidth="2.2"
        strokeLinecap="round"
      />
      <circle cx={cx} cy={cy} r="5.5" fill="#e0f2fe" stroke="#0284c7" strokeWidth="2.5" />

      <text
        x={cx}
        y={cy - 26}
        textAnchor="middle"
        fill="#ffffff"
        fontSize="30"
        fontWeight="600"
        fontFamily="Inter, sans-serif"
      >
        {clamped}%
      </text>
    </svg>
  );
}

export function BrainDashboardPage({
  role,
  userName,
  onDataChanged,
  onOpenInbox,
  onOpenCustomer,
  onOpenRules,
  onOpenTasks,
}: {
  role: Role;
  userName?: string;
  onDataChanged?: () => void;
  onOpenInbox: () => void;
  onOpenCustomer: (customerId: string) => void;
  onOpenRules: () => void;
  onOpenTasks: () => void;
}) {
  const [data, setData] = useState<BrainPulsePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [compiling, setCompiling] = useState(false);
  const [rebuildingHistory, setRebuildingHistory] = useState(false);
  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  const [chartMode, setChartMode] = useState<'exposure' | 'recovery'>('exposure');
  const [exposureView, setExposureView] = useState<'auto' | 'history' | 'accounts'>('auto');
  const [selectedLoopFilter, setSelectedLoopFilter] = useState<string>('all');
  const canSeeAlerts = role === 'owner' || role === 'admin';

  const firstName = userName?.trim().split(/\s+/)[0] || 'Operator';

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
      onDataChanged?.();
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
      onDataChanged?.();
      const frozenMsg = describeFrozenCompile(res.data);
      if (frozenMsg) {
        setError(frozenMsg);
        return;
      }
      setBanner(
        `Compiler run complete: ${res.data.overdue_actions_upserted} overdue, ${res.data.dormant_actions_upserted} dormant, ${res.data.credit_breach_actions_upserted ?? 0} credit, ${res.data.stockout_actions_upserted ?? 0} stockout, ${res.data.margin_erosion_actions_upserted ?? 0} margin actions added; ${res.data.resolved_actions} resolved.`,
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to compile playbooks');
    } finally {
      setCompiling(false);
    }
  }

  async function handleRebuildHistory() {
    setRebuildingHistory(true);
    setBanner(null);
    setError(null);
    try {
      const res = await api.rebuildBrainHistory(26);
      await loadPulse();
      setBanner(
        `History rebuilt from ledger: ${res.data.customers} customers, ${res.data.daily_rows} daily + ${res.data.backfill_rows} weekly snapshots.`,
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to rebuild history');
    } finally {
      setRebuildingHistory(false);
    }
  }

  async function handleQuickApprove(actionId: string, title: string) {
    setApprovingId(actionId);
    setBanner(null);
    setError(null);
    try {
      const res = await api.approveAction(actionId, { note: 'Approved from Company Brain cockpit' });
      await loadPulse();
      onDataChanged?.();
      setBanner(
        `Executed "${title}" via ${res.data.delivery.delivery_mode} (msg: ${res.data.delivery.message_id}).`,
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to execute action');
    } finally {
      setApprovingId(null);
    }
  }

  const selectedLoop = useMemo(
    () => data?.loops.find((l) => l.id === selectedLoopFilter) ?? null,
    [data, selectedLoopFilter],
  );

  const filteredDecisions = useMemo(() => {
    if (!data) return [];
    if (selectedLoopFilter === 'all') return data.priority_decisions;
    return data.priority_decisions.filter((d) => d.playbook === selectedLoopFilter);
  }, [data, selectedLoopFilter]);

  // 100% real data series — zero synthetic arrays
  const realHistorySeries = useMemo(() => {
    const pts = data?.trends?.points ?? [];
    if (pts.length < 2) return [];
    return pts.slice(-12).map((p) => ({
      label: p.date.slice(5),
      value: p.overdue_balance.amount,
      detail: `${p.customers} accounts`,
    }));
  }, [data]);

  const realRecoverySeries = useMemo(() => {
    const weeks = data?.recovery_by_week ?? [];
    return weeks
      .map((w) => {
        const val =
          selectedLoopFilter === 'all'
            ? w.recovered.amount
            : (w.by_playbook[selectedLoopFilter as keyof typeof w.by_playbook]?.amount ?? 0);
        return {
          label: w.week_start.slice(5),
          value: val,
          detail: `${w.outcomes_count} outcome${w.outcomes_count === 1 ? '' : 's'}`,
        };
      })
      .filter((pt) => selectedLoopFilter === 'all' || pt.value > 0);
  }, [data, selectedLoopFilter]);

  const headlineMoney = useMemo(() => {
    if (!data) return { amount: 0, currency: 'GBP' as const };
    if (chartMode === 'recovery') {
      return selectedLoop ? selectedLoop.verified_recovered : data.pulse.verified_recovered_total;
    }
    return selectedLoop ? selectedLoop.open_impact : data.pulse.total_open_impact;
  }, [data, chartMode, selectedLoop]);

  const headlineSubtitle = useMemo(() => {
    if (!data) return '';
    if (chartMode === 'recovery') {
      return selectedLoop
        ? `${selectedLoop.resolved_count} resolved actions in ${selectedLoop.name}`
        : `30-day verified recovery: ${formatMoney(data.pulse.verified_recovered_30d)}`;
    }
    return selectedLoop
      ? `${selectedLoop.open_count} open actions in ${selectedLoop.name}`
      : `${data.pulse.open_actions_count} open actions across ${data.loops.filter((l) => l.open_count > 0).length} active queues`;
  }, [data, chartMode, selectedLoop]);

  const showHistorySpline =
    chartMode === 'exposure' &&
    selectedLoopFilter === 'all' &&
    realHistorySeries.length >= 2 &&
    exposureView !== 'accounts';

  // Real Recovery Efficiency % = verified_recovered / (verified_recovered + total_open_impact)
  const gaugeMetrics = useMemo(() => {
    if (!data) {
      return {
        pct: 0,
        addressable: 0,
        executedCount: 0,
        resolvedCount: 0,
      };
    }
    const recovered = data.pulse.verified_recovered_total.amount;
    const openImpact = data.pulse.total_open_impact.amount;
    const addressable = recovered + openImpact;
    const pct = addressable > 0 ? Math.round((recovered / addressable) * 100) : 0;
    const executedCount = data.loops.reduce((s, l) => s + l.executed_count, 0);
    const resolvedCount = data.loops.reduce((s, l) => s + l.resolved_count, 0);
    return { pct, addressable, executedCount, resolvedCount };
  }, [data]);

  // Real status counts for Card 1 mini-bar
  const statusRows = useMemo(() => {
    const counts = data?.pulse.counts_by_status ?? {};
    const rows = [
      { key: 'open', label: 'Open', count: counts.open ?? 0, color: 'bg-sky-400' },
      { key: 'scheduled', label: 'Scheduled', count: counts.scheduled ?? 0, color: 'bg-amber-400' },
      { key: 'done', label: 'Sent', count: counts.done ?? 0, color: 'bg-blue-500' },
      { key: 'resolved', label: 'Resolved', count: counts.resolved ?? 0, color: 'bg-emerald-400' },
      { key: 'dismissed', label: 'Dismissed', count: counts.dismissed ?? 0, color: 'bg-slate-500' },
    ];
    const total = rows.reduce((s, r) => s + r.count, 0);
    return { rows, total };
  }, [data]);

  const loopColors = ['bg-blue-500', 'bg-sky-400', 'bg-indigo-400', 'bg-cyan-400', 'bg-emerald-400'];

  return (
    <div className="space-y-6">
      {/* Editorial Greeting Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="font-mono text-[11px] font-semibold tracking-[0.16em] text-sky-400/90">
            {formatEyebrowDate()}
          </div>
          <h1 className="font-editorial mt-1 text-4xl leading-none text-white sm:text-5xl">
            {getGreetingPrefix()}, {firstName}
          </h1>
          <p className="mt-2 text-xs text-slate-400">
            {data
              ? `${data.pulse.open_actions_count} open decision${data.pulse.open_actions_count === 1 ? '' : 's'} (${formatMoney(data.pulse.total_open_impact)}) · ${data.pulse.open_tasks_count} open tasks · ${formatMoney(data.pulse.verified_recovered_total)} verified recovered.`
              : 'Loading live ontology state and £ recovery telemetry...'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Button variant="outline" size="sm" disabled={loading} onClick={() => void loadPulse()}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
          {role === 'owner' || role === 'credit_control' ? (
            <Button variant="default" size="sm" disabled={compiling} onClick={() => void handleRecompile()}>
              <Code2 className="h-3.5 w-3.5" />
              {compiling ? 'Compiling...' : '+ Compile Playbooks'}
            </Button>
          ) : (
            <Button variant="default" size="sm" onClick={onOpenInbox}>
              <Sparkles className="h-3.5 w-3.5" />
              Open Inbox
            </Button>
          )}
        </div>
      </div>

      {banner && (
        <div className="rounded-xl border border-emerald-400/30 bg-emerald-500/12 px-4 py-2.5 text-xs text-emerald-200">
          {banner}
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-rose-400/30 bg-rose-500/12 px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
      )}

      {alerts.length > 0 && (
        <Card className="divide-y divide-blue-400/10 p-0 overflow-hidden border-amber-400/25">
          {alerts.slice(0, 5).map((al) => (
            <div key={al.id} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
              <div className="flex min-w-0 items-start gap-2.5">
                <BellRing
                  className={`mt-0.5 h-4 w-4 shrink-0 ${al.severity === 'critical' ? 'text-rose-400' : 'text-amber-400'}`}
                />
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-white">
                    {al.title}
                    {al.occurrences > 1 && (
                      <span className="ml-1 font-normal text-slate-400">×{al.occurrences}</span>
                    )}
                  </div>
                  <div className="text-[11px] text-slate-300">{al.detail}</div>
                  <div className="mt-0.5 font-mono text-[10px] text-slate-400">
                    {formatDateTime(al.last_seen_at)} · email {al.email_status}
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
        <Card className="p-10 text-center text-xs text-sky-200/70">
          Compiling live operational pulse...
        </Card>
      ) : (
        <>
          {/* HERO 2-COLUMN BENTO (8 Cols Real Data Chart + 4 Cols Real Recovery Arc Gauge) */}
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            {/* Left 8 cols: Real Exposure & Verified Recovery Card */}
            <Card className="lg:col-span-8 p-5 sm:p-6 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-sky-300/80">
                    {chartMode === 'exposure'
                      ? 'OPEN £ EXPOSURE — LIVE LEDGER QUEUE'
                      : 'VERIFIED £ RECOVERED — CLOSED LOOP'}
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-baseline gap-2.5">
                    <span className="font-editorial text-4xl font-normal tracking-tight text-white sm:text-5xl tabular-nums">
                      {formatMoney(headlineMoney)}
                    </span>
                    <Badge variant={data.compiler_pipeline.status === 'healthy' ? 'success' : 'high'}>
                      {data.compiler_pipeline.status === 'healthy' ? 'Compiler Healthy' : 'DQ Gate Alert'}
                    </Badge>
                  </div>
                  <div className="mt-1 text-xs text-slate-400">{headlineSubtitle}</div>
                </div>

                {/* Metric Toggle + Quick Action CTA */}
                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex rounded-full border border-blue-400/20 bg-[#050d21]/80 p-1 text-xs">
                    <button
                      type="button"
                      onClick={() => setChartMode('exposure')}
                      className={`rounded-full px-3 py-1 font-medium transition cursor-pointer ${
                        chartMode === 'exposure'
                          ? 'yastr-blue-glow text-white'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      Exposure
                    </button>
                    <button
                      type="button"
                      onClick={() => setChartMode('recovery')}
                      className={`rounded-full px-3 py-1 font-medium transition cursor-pointer ${
                        chartMode === 'recovery'
                          ? 'yastr-blue-glow text-white'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      Recovery
                    </button>
                  </div>

                  <Button variant="default" size="sm" onClick={onOpenInbox}>
                    + Review Inbox
                  </Button>
                </div>
              </div>

              {/* Real Playbook Filter Pills (using short_label + live open_count) */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setSelectedLoopFilter('all')}
                    className={`rounded-full px-3 py-1 text-[11px] font-medium transition cursor-pointer ${
                      selectedLoopFilter === 'all'
                        ? 'yastr-blue-glow text-white'
                        : 'border border-blue-400/15 bg-blue-950/35 text-slate-300 hover:border-sky-400/35 hover:text-white'
                    }`}
                  >
                    All ({data.pulse.open_actions_count})
                  </button>
                  {data.loops.map((loop) => (
                    <button
                      key={loop.id}
                      type="button"
                      onClick={() => setSelectedLoopFilter(loop.id)}
                      className={`rounded-full px-3 py-1 text-[11px] font-medium transition cursor-pointer ${
                        selectedLoopFilter === loop.id
                          ? 'yastr-blue-glow text-white'
                          : 'border border-blue-400/15 bg-blue-950/35 text-slate-300 hover:border-sky-400/35 hover:text-white'
                      }`}
                    >
                      {loop.short_label ?? loop.name.split(' ')[0]}
                      {loop.open_count > 0 ? ` · ${loop.open_count}` : ''}
                    </button>
                  ))}
                </div>

                {/* Toggle between History Spline & Account Breakdown when history exists */}
                {chartMode === 'exposure' && selectedLoopFilter === 'all' && realHistorySeries.length >= 2 && (
                  <div className="inline-flex rounded-full border border-blue-400/15 bg-[#050d21]/70 p-0.5 text-[10px]">
                    <button
                      type="button"
                      onClick={() => setExposureView('history')}
                      className={`rounded-full px-2.5 py-0.5 cursor-pointer ${
                        showHistorySpline ? 'bg-blue-500/30 text-sky-200' : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      History ({realHistorySeries.length}d)
                    </button>
                    <button
                      type="button"
                      onClick={() => setExposureView('accounts')}
                      className={`rounded-full px-2.5 py-0.5 cursor-pointer ${
                        !showHistorySpline ? 'bg-blue-500/30 text-sky-200' : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      By Account
                    </button>
                  </div>
                )}

                {chartMode === 'exposure' && realHistorySeries.length < 2 && canSeeAlerts && (
                  <button
                    type="button"
                    disabled={rebuildingHistory}
                    onClick={() => void handleRebuildHistory()}
                    className="text-[11px] font-medium text-sky-300/85 hover:text-sky-200 underline underline-offset-2 disabled:opacity-50 cursor-pointer"
                  >
                    {rebuildingHistory ? 'Rebuilding history...' : 'Build history snapshots'}
                  </button>
                )}
              </div>

              {/* 100% Real Data Visualization */}
              <div className="pt-1">
                {chartMode === 'exposure' ? (
                  showHistorySpline ? (
                    <RealTimeSeriesSpline
                      series={realHistorySeries}
                      referenceValue={data.pulse.cash_at_risk.amount}
                      referenceLabel={`Live Overdue ${formatMoney(data.pulse.cash_at_risk)}`}
                    />
                  ) : (
                    <LiveExposureBreakdown
                      decisions={filteredDecisions}
                      onSelectSubject={onOpenCustomer}
                    />
                  )
                ) : realRecoverySeries.length >= 2 ? (
                  <RealTimeSeriesSpline
                    series={realRecoverySeries}
                    referenceValue={gaugeMetrics.addressable}
                    referenceLabel={`Total Addressable ${formatMoney({ amount: gaugeMetrics.addressable, currency: 'GBP' })}`}
                  />
                ) : realRecoverySeries.length === 1 ? (
                  <div className="flex h-[210px] flex-col items-center justify-center rounded-xl border border-emerald-400/20 bg-emerald-500/8 px-6 text-center">
                    <div className="font-mono text-[11px] uppercase tracking-wider text-emerald-300">
                      Week of {realRecoverySeries[0]!.label}
                    </div>
                    <div className="font-editorial mt-1 text-4xl text-white">
                      {formatMoney({ amount: realRecoverySeries[0]!.value, currency: 'GBP' })}
                    </div>
                    <p className="mt-1 text-xs text-slate-300">
                      {realRecoverySeries[0]!.detail} verified so far. Multi-week trend line appears automatically once 2+ weeks have verified outcomes.
                    </p>
                  </div>
                ) : (
                  <div className="flex h-[210px] flex-col items-center justify-center rounded-xl border border-dashed border-blue-400/20 bg-blue-950/20 px-6 text-center">
                    <TrendingUp className="h-5 w-5 text-sky-400/60" />
                    <p className="mt-2 text-xs font-medium text-slate-200">
                      No verified £ recoveries recorded yet
                    </p>
                    <p className="mt-1 max-w-md text-[11px] text-slate-400">
                      Approve an action in Inbox, then record a payment or run an accounting sync to verify real recovered cash on this timeline.
                    </p>
                    <Button variant="outline" size="sm" className="mt-3" onClick={onOpenInbox}>
                      Go to Action Inbox
                    </Button>
                  </div>
                )}
              </div>
            </Card>

            {/* Right 4 cols: Real Recovery Efficiency Arc Gauge */}
            <Card className="lg:col-span-4 flex flex-col justify-between p-5 sm:p-6">
              <div>
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className="text-sm font-semibold text-white">Recovery Efficiency</h2>
                    <p className="text-[11px] text-slate-400">
                      Verified £ recovered vs addressable queue
                    </p>
                  </div>
                  <Badge variant={data.autopilot?.paused === false ? 'medium' : 'info'}>
                    {data.autopilot?.paused === false ? 'Auto-Pilot' : 'Human Inbox'}
                  </Badge>
                </div>

                <div className="mt-4">
                  <RecoveryArcGauge percent={gaugeMetrics.pct} />
                </div>

                <div className="mt-2 flex justify-center">
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-sky-400/25 bg-blue-500/12 px-3 py-1 text-[11px] font-medium text-sky-200">
                    <TrendingUp className="h-3 w-3 text-emerald-400" />
                    {gaugeMetrics.executedCount} executed · {gaugeMetrics.resolvedCount} resolved
                  </span>
                </div>
              </div>

              {/* 3 Real Sub-Metric Tiles */}
              <div className="mt-5 grid grid-cols-3 gap-2">
                <div className="yastr-glass-soft rounded-xl p-2.5 text-center">
                  <div className="font-mono text-xs font-semibold text-white">
                    {formatMoney(data.pulse.cash_at_risk)}
                  </div>
                  <div className="mt-0.5 text-[10px] text-slate-400">Overdue</div>
                </div>
                <div className="yastr-glass-soft rounded-xl p-2.5 text-center">
                  <div className="font-mono text-xs font-semibold text-emerald-300">
                    {formatMoney(data.pulse.verified_recovered_total)}
                  </div>
                  <div className="mt-0.5 text-[10px] text-slate-400">Recovered</div>
                </div>
                <div className="yastr-glass-soft rounded-xl p-2.5 text-center">
                  <div className="font-mono text-xs font-semibold text-sky-300">
                    {formatMoney(data.pulse.dormant_at_risk)}
                  </div>
                  <div className="mt-0.5 text-[10px] text-slate-400">Dormant</div>
                </div>
              </div>
            </Card>
          </div>

          {/* 3-COLUMN BENTO KPI STRIP (100% Real D1 Aggregates) */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            {/* KPI 1: Open Decisions + Real Status Distribution Bar */}
            <Card className="p-5 flex flex-col justify-between space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs font-medium text-slate-300">
                  <CheckCircle2 className="h-4 w-4 text-sky-400" />
                  <span>Open decisions</span>
                </div>
                <Badge variant="info">{data.pulse.open_tasks_count} tasks</Badge>
              </div>
              <div className="flex items-baseline gap-2">
                <span className="font-editorial text-3xl text-white tabular-nums">
                  {data.pulse.open_actions_count}
                </span>
                <span className="font-mono text-[11px] text-slate-400">
                  of {statusRows.total} total actions
                </span>
              </div>
              <div className="space-y-1.5">
                <div className="flex h-2 w-full gap-1 overflow-hidden rounded-full bg-blue-950/70">
                  {statusRows.total > 0 ? (
                    statusRows.rows
                      .filter((r) => r.count > 0)
                      .map((r) => (
                        <div
                          key={r.key}
                          title={`${r.label}: ${r.count}`}
                          className={`h-full rounded-full ${r.color}`}
                          style={{ width: `${(r.count / statusRows.total) * 100}%` }}
                        />
                      ))
                  ) : (
                    <div className="h-full w-full bg-blue-950/60" />
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 font-mono text-[10px] text-slate-400">
                  {statusRows.rows
                    .filter((r) => r.count > 0)
                    .map((r) => (
                      <span key={r.key}>
                        {r.label}: {r.count}
                      </span>
                    ))}
                  {statusRows.total === 0 && <span>No actions compiled yet</span>}
                </div>
              </div>
              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <span>Ranked by £ impact</span>
                <button
                  type="button"
                  onClick={onOpenInbox}
                  className="font-medium text-sky-300 hover:text-sky-200 cursor-pointer"
                >
                  Open Inbox →
                </button>
              </div>
            </Card>

            {/* KPI 2: Real Operator Approval Rate */}
            <Card className="p-5 flex flex-col justify-between space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs font-medium text-slate-300">
                  <TrendingUp className="h-4 w-4 text-sky-400" />
                  <span>Approval rate</span>
                </div>
                <Badge variant="success">SPEC 02</Badge>
              </div>
              <div className="flex items-baseline gap-2">
                <span className="font-editorial text-3xl text-white tabular-nums">
                  {data.pulse.overall_approval_rate !== null &&
                  data.pulse.overall_approval_rate !== undefined
                    ? `${Math.round(data.pulse.overall_approval_rate * 100)}%`
                    : '—'}
                </span>
                <span className="font-mono text-[11px] text-slate-400">
                  {data.pulse.decided_count
                    ? `${data.pulse.approved_count ?? 0} approved / ${data.pulse.dismissed_count ?? 0} dismissed`
                    : 'No decisions yet'}
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-blue-950/70">
                <div
                  className="h-full rounded-full yastr-blue-glow transition-all duration-500"
                  style={{
                    width: `${
                      data.pulse.overall_approval_rate !== null &&
                      data.pulse.overall_approval_rate !== undefined
                        ? Math.round(data.pulse.overall_approval_rate * 100)
                        : 0
                    }%`,
                  }}
                />
              </div>
              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <span>Edit &amp; dismiss telemetry feeds Rule PRs</span>
                <button
                  type="button"
                  onClick={onOpenRules}
                  className="font-medium text-sky-300 hover:text-sky-200 cursor-pointer"
                >
                  Rule PRs →
                </button>
              </div>
            </Card>

            {/* KPI 3: Real Compiled Playbook £ Mix */}
            <Card className="p-5 flex flex-col justify-between space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs font-medium text-slate-300">
                  <Layers className="h-4 w-4 text-sky-400" />
                  <span>Compiled playbooks</span>
                </div>
                <Badge variant="muted">
                  {data.loops.filter((l) => l.enabled).length}/{data.loops.length} active
                </Badge>
              </div>
              <div className="flex items-baseline gap-2">
                <span className="font-editorial text-3xl text-white tabular-nums">
                  {data.loops.length}
                </span>
                <span className="font-mono text-[11px] text-slate-400">
                  {data.loops.filter((l) => l.open_count > 0).length} with live queue
                </span>
              </div>
              <div className="flex h-2 w-full gap-1 overflow-hidden rounded-full bg-blue-950/70">
                {(() => {
                  const totalImpact = data.loops.reduce((s, l) => s + l.open_impact.amount, 0);
                  if (totalImpact <= 0) {
                    return <div className="h-full w-full bg-blue-950/60" />;
                  }
                  return data.loops
                    .filter((l) => l.open_impact.amount > 0)
                    .map((loop, idx) => (
                      <div
                        key={loop.id}
                        title={`${loop.name}: ${formatMoney(loop.open_impact)} (${loop.open_count} open)`}
                        className={`h-full rounded-full ${loopColors[idx % loopColors.length]}`}
                        style={{ width: `${(loop.open_impact.amount / totalImpact) * 100}%` }}
                      />
                    ));
                })()}
              </div>
              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <span className="truncate">
                  {data.loops.map((l) => l.short_label ?? l.name.split(' ')[0]).join(' · ')}
                </span>
                <button
                  type="button"
                  onClick={onOpenTasks}
                  className="shrink-0 font-medium text-sky-300 hover:text-sky-200 cursor-pointer"
                >
                  Tasks →
                </button>
              </div>
            </Card>
          </div>

          {/* 5-Stage Compiler Pipeline Schematic */}
          <Card className="p-4 sm:p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] uppercase tracking-[0.16em] text-sky-300/75">
              <span>Operations Compiler Pipeline (SPEC 01–04)</span>
              <span>Deterministic · Idempotent · Auditable</span>
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-5">
              {data.compiler_pipeline.stages.map((st, idx) => (
                <div
                  key={st.id}
                  className="yastr-glass-soft relative flex flex-col justify-between rounded-xl px-3.5 py-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[10px] text-sky-300/60">{st.code} //</span>
                    <span
                      className={`h-2 w-2 rounded-full ${
                        st.status === 'ok'
                          ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]'
                          : st.status === 'error'
                            ? 'bg-rose-400 shadow-[0_0_8px_rgba(251,113,133,0.8)]'
                            : st.status === 'warn'
                              ? 'bg-amber-400'
                              : 'bg-slate-500'
                      }`}
                    />
                  </div>
                  <div className="mt-1.5 text-xs font-semibold text-white">{st.label}</div>
                  <div className="mt-0.5 truncate font-mono text-[11px] text-slate-300">{st.metric}</div>
                  {idx < data.compiler_pipeline.stages.length - 1 && (
                    <ArrowRight className="pointer-events-none absolute -right-2.5 top-1/2 hidden h-3.5 w-3.5 -translate-y-1/2 text-sky-400/50 sm:block" />
                  )}
                </div>
              ))}
            </div>
          </Card>

          {/* Main 2-Column Operational Command Surface */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* Left 7 cols: Priority Decision Stream */}
            <div className="lg:col-span-7 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-semibold text-white">Priority Decision Stream</h2>
                  <p className="text-xs text-slate-400">
                    Deterministic actions ranked by £ impact with traceable source evidence.
                  </p>
                </div>
                <Button variant="outline" size="sm" onClick={onOpenInbox}>
                  Full Inbox
                  <ArrowRight className="h-3.5 w-3.5" />
                </Button>
              </div>

              {filteredDecisions.length === 0 ? (
                <Card className="p-8 text-center text-xs text-slate-400">
                  No open decisions match this filter. Sync an accounting provider, import a CSV, or click Compile Playbooks.
                </Card>
              ) : (
                <div className="space-y-3">
                  {filteredDecisions.map((item) => (
                    <Card key={item.id} className="p-4 space-y-3 transition hover:border-sky-400/35">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge variant={item.urgency}>{item.urgency}</Badge>
                            <Badge variant="info">{item.playbook}</Badge>
                            <span className="font-mono text-[11px] text-slate-400">{item.rep_code}</span>
                          </div>
                          <div className="mt-1.5 text-sm font-semibold text-white">{item.title}</div>
                          <button
                            type="button"
                            onClick={() => onOpenCustomer(item.subject_id)}
                            className="mt-0.5 text-xs text-sky-300/85 hover:text-sky-200 underline underline-offset-2 cursor-pointer"
                          >
                            {item.subject_name}
                          </button>
                        </div>

                        <div className="text-right">
                          <div className="font-mono text-base font-semibold text-white">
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
                                className="rounded-lg border border-blue-400/15 bg-blue-950/45 px-2.5 py-0.5 text-[11px] text-slate-200"
                              >
                                <span className="text-sky-300/70">{ev.label}:</span> {displayVal}
                              </span>
                            );
                          })}
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-blue-400/10 pt-3">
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

            {/* Right 5 cols: Compiled Feedback Loops + Payment Drift + Live Lineage Feed */}
            <div className="lg:col-span-5 space-y-5">
              {data.payment_drift && (data.payment_drift.total > 0 || (data.trends?.points.length ?? 0) > 0) && (
                <PaymentDriftCard drift={data.payment_drift} onOpenCustomer={onOpenCustomer} />
              )}

              {/* Compiled Feedback Loops */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-white">Compiled Feedback Loops</h2>
                  <button
                    type="button"
                    onClick={onOpenRules}
                    className="text-xs font-medium text-sky-300 hover:text-sky-200 underline underline-offset-2 cursor-pointer"
                  >
                    Configure Rules
                  </button>
                </div>

                {data.loops.map((loop) => (
                  <Card key={loop.id} className="p-4 space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-xs font-semibold text-white">{loop.name}</div>
                        <div className="font-mono text-[10px] text-sky-300/65">
                          {loop.id} · {loop.version}
                          {loop.autonomy_tier === 2 ? ' · Tier 2 Auto-Pilot' : ''}
                        </div>
                      </div>
                      <Badge variant={loop.enabled ? 'success' : 'muted'}>
                        {loop.enabled ? 'Active' : 'Paused'}
                      </Badge>
                    </div>

                    <div className="rounded-xl border border-blue-400/15 bg-[#050d20]/80 px-3 py-2 font-mono text-[10px] text-sky-200/85">
                      {loop.trigger}
                    </div>

                    <div className="grid grid-cols-4 gap-2 text-xs">
                      <div>
                        <div className="text-[10px] text-slate-400">Open</div>
                        <div className="font-mono font-semibold text-white">{loop.open_count}</div>
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-400">Resolved</div>
                        <div className="font-mono font-semibold text-white">{loop.resolved_count}</div>
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-400">Approval</div>
                        <div className="font-mono font-semibold text-sky-300">
                          {(loop.approved_count ?? 0) + (loop.dismissed_count ?? 0) > 0
                            ? `${Math.round(loop.approval_rate * 100)}%`
                            : '—'}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-slate-400">Verified £</div>
                        <div className="font-mono font-semibold text-emerald-300">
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
                  <h2 className="text-sm font-semibold text-white">Operational Lineage Feed</h2>
                  <Mail className="h-3.5 w-3.5 text-sky-400/80" />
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
                        className="flex items-start justify-between gap-2 border-b border-blue-400/10 pb-2.5 last:border-b-0 last:pb-0 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span
                              className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                                ev.status === 'success'
                                  ? 'bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.7)]'
                                  : ev.status === 'error'
                                    ? 'bg-rose-400'
                                    : 'bg-sky-400'
                              }`}
                            />
                            <span className="font-medium text-slate-100 truncate">{ev.title}</span>
                          </div>
                          <div className="ml-3.5 truncate text-[11px] text-slate-400">{ev.detail}</div>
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
