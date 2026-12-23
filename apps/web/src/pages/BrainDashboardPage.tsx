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
import { useAnimatedNumber } from '../hooks/useAnimatedNumber';
import { formatDateTime, formatMoney } from '../lib/utils';
import { useToast } from '../components/Toast';
import { Badge, Button, Card, Skeleton } from '../components/ui';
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
 * Real dated time-series spline chart with 60fps SVG path draw-on.
 * ONLY renders when >= 2 real DB data points exist.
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
  const height = 204;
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
        className="h-[204px] w-full overflow-visible"
        role="img"
        aria-label="Live operational time series"
      >
        <defs>
          <linearGradient id="yastrCalmArea" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#3b82f6" stopOpacity="0.22" />
            <stop offset="100%" stopColor="#09090b" stopOpacity="0" />
          </linearGradient>
        </defs>

        {yTicks.map((t, i) => (
          <g key={i}>
            <line
              x1={padLeft}
              x2={width - padRight}
              y1={t.y}
              y2={t.y}
              stroke="rgba(255, 255, 255, 0.06)"
              strokeWidth="1"
            />
            <text
              x={padLeft - 8}
              y={t.y + 3.5}
              textAnchor="end"
              fill="#71717a"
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
              stroke="rgba(255, 255, 255, 0.22)"
              strokeWidth="1"
              strokeDasharray="4 4"
            />
            <text
              x={width - padRight}
              y={refY - 6}
              textAnchor="end"
              fill="#a1a1aa"
              fontSize="10"
              fontWeight="500"
            >
              {referenceLabel}
            </text>
          </g>
        )}

        {areaPath && <path d={areaPath} fill="url(#yastrCalmArea)" className="yastr-chart-area" />}
        {linePath && (
          <path
            d={linePath}
            pathLength={1}
            fill="none"
            stroke="#60a5fa"
            strokeWidth="2.2"
            strokeLinecap="round"
            className="yastr-chart-line"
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
                  fill="#71717a"
                  fontSize="10"
                  fontFamily="ui-monospace, SFMono-Regular, monospace"
                >
                  {pt.label}
                </text>
              )}
              {isActive && (
                <>
                  <circle cx={pt.x} cy={pt.y} r="7" fill="#3b82f6" fillOpacity="0.20" />
                  <circle
                    cx={pt.x}
                    cy={pt.y}
                    r="3.8"
                    fill="#ffffff"
                    stroke="#2563eb"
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
        <div className="pointer-events-none absolute right-2 top-0 rounded-full border border-white/12 bg-[#0b0d12]/90 px-2.5 py-1 font-mono text-[10px] text-zinc-200 backdrop-blur">
          {active.label}: {formatMoney({ amount: active.value, currency: 'GBP' })}
          {active.detail ? ` · ${active.detail}` : ''}
        </div>
      )}
    </div>
  );
}

/**
 * Real data-backed interactive exposure breakdown by live open actions/subjects.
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
      <div className="flex h-[204px] flex-col items-center justify-center rounded-xl border border-dashed border-white/10 bg-white/[0.02] px-6 text-center">
        <Database className="h-5 w-5 text-zinc-500" />
        <p className="mt-2 text-xs font-medium text-zinc-200">No open £ exposure in this view</p>
        <p className="mt-0.5 text-[11px] text-zinc-500">
          Import invoices, connect Xero/QuickBooks/Sage, or add SKUs in Rules &amp; Code to populate live decisions.
        </p>
      </div>
    );
  }

  const maxImpact = Math.max(1, ...decisions.map((d) => d.impact.amount));

  return (
    <div className="space-y-2.5 pt-1">
      <div className="flex items-center justify-between text-[10px] font-mono uppercase tracking-wider text-zinc-500">
        <span>Live Open £ at Stake by Account (Top {decisions.length})</span>
        <span>Click any row to inspect</span>
      </div>
      <div className="space-y-2">
        {decisions.slice(0, 6).map((item, idx) => {
          const pct = Math.max(4, Math.round((item.impact.amount / maxImpact) * 100));
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectSubject(item.subject_id)}
              className="group block w-full rounded-xl border border-white/[0.06] bg-white/[0.025] px-3 py-2 text-left transition-all duration-150 hover:border-white/16 hover:bg-white/[0.05] cursor-pointer"
            >
              <div className="flex items-center justify-between gap-2 text-xs">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="truncate font-medium text-zinc-200 group-hover:text-white">
                    {item.subject_name}
                  </span>
                  <span className="hidden rounded-full border border-white/10 bg-white/[0.04] px-2 py-0.5 font-mono text-[10px] text-zinc-400 sm:inline">
                    {item.playbook}
                  </span>
                </div>
                <span className="shrink-0 font-mono font-semibold text-white tabular-nums">
                  {formatMoney(item.impact)}
                </span>
              </div>
              <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
                <div
                  className="yastr-bar-grow h-full rounded-full bg-gradient-to-r from-blue-600 to-blue-400"
                  style={{
                    width: `${pct}%`,
                    animationDelay: `${idx * 40}ms`,
                  }}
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
  const animatedPct = useAnimatedNumber(percent, 620);
  const clamped = Math.max(0, Math.min(100, animatedPct));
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
    <svg viewBox="0 0 260 142" className="mx-auto w-full max-w-[260px]" aria-label={`Recovery rate ${Math.round(clamped)}%`}>
      <defs>
        <linearGradient id="yastrNeutralGaugeGrad" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#1d4ed8" />
          <stop offset="100%" stopColor="#60a5fa" />
        </linearGradient>
      </defs>

      {ticks.map((t, idx) => (
        <line
          key={idx}
          x1={t.p1.x}
          y1={t.p1.y}
          x2={t.p2.x}
          y2={t.p2.y}
          stroke={t.major ? 'rgba(255, 255, 255, 0.25)' : 'rgba(255, 255, 255, 0.09)'}
          strokeWidth={t.major ? '1.4' : '1'}
          strokeLinecap="round"
        />
      ))}

      <path
        d={`M ${trackStart.x} ${trackStart.y} A ${r} ${r} 0 0 1 ${trackEnd.x} ${trackEnd.y}`}
        fill="none"
        stroke="rgba(255, 255, 255, 0.08)"
        strokeWidth="11"
        strokeLinecap="round"
      />

      {clamped > 0.5 && (
        <path
          d={`M ${trackStart.x} ${trackStart.y} A ${r} ${r} 0 0 1 ${valEnd.x.toFixed(1)} ${valEnd.y.toFixed(1)}`}
          fill="none"
          stroke="url(#yastrNeutralGaugeGrad)"
          strokeWidth="11"
          strokeLinecap="round"
        />
      )}

      <line
        x1={cx}
        y1={cy}
        x2={needleTip.x}
        y2={needleTip.y}
        stroke="#e4e4e7"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <circle cx={cx} cy={cy} r="5" fill="#ffffff" stroke="#2563eb" strokeWidth="2.5" />

      <text
        x={cx}
        y={cy - 26}
        textAnchor="middle"
        fill="#ffffff"
        fontSize="30"
        fontWeight="600"
        fontFamily="Inter, sans-serif"
      >
        {Math.round(clamped)}%
      </text>
    </svg>
  );
}

function BrainSkeleton() {
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <Card className="lg:col-span-8 p-6 space-y-4">
          <Skeleton className="h-3 w-44" />
          <Skeleton className="h-10 w-52" />
          <div className="flex gap-2">
            <Skeleton className="h-6 w-16 rounded-full" />
            <Skeleton className="h-6 w-20 rounded-full" />
            <Skeleton className="h-6 w-20 rounded-full" />
          </div>
          <Skeleton className="h-[190px] w-full" />
        </Card>
        <Card className="lg:col-span-4 p-6 space-y-4">
          <Skeleton className="h-4 w-36" />
          <Skeleton className="mx-auto h-36 w-52 rounded-full" />
          <div className="grid grid-cols-3 gap-2">
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-14 w-full" />
          </div>
        </Card>
      </div>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <Card className="p-5 space-y-3">
          <Skeleton className="h-4 w-28" />
          <Skeleton className="h-8 w-20" />
          <Skeleton className="h-2 w-full rounded-full" />
        </Card>
        <Card className="p-5 space-y-3">
          <Skeleton className="h-4 w-28" />
          <Skeleton className="h-8 w-20" />
          <Skeleton className="h-2 w-full rounded-full" />
        </Card>
        <Card className="p-5 space-y-3">
          <Skeleton className="h-4 w-28" />
          <Skeleton className="h-8 w-20" />
          <Skeleton className="h-2 w-full rounded-full" />
        </Card>
      </div>
    </div>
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
  onOpenSettings,
}: {
  role: Role;
  userName?: string;
  onDataChanged?: () => void;
  onOpenInbox: () => void;
  onOpenCustomer: (customerId: string) => void;
  onOpenRules: () => void;
  onOpenTasks: () => void;
  onOpenSettings?: () => void;
}) {
  const { pushToast } = useToast();
  const [data, setData] = useState<BrainPulsePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [compiling, setCompiling] = useState(false);
  const [rebuildingHistory, setRebuildingHistory] = useState(false);
  const [seedingDemo, setSeedingDemo] = useState(false);
  const [dismissedQuickstart, setDismissedQuickstart] = useState(false);
  const [approvingId, setApprovingId] = useState<string | null>(null);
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
      pushToast('info', 'Alert acknowledged.');
    } catch (err) {
      pushToast('error', err instanceof ApiError ? err.message : 'Failed to acknowledge alert');
    }
  }

  async function handleRecompile() {
    setCompiling(true);
    setError(null);
    try {
      const res = await api.compileNativePlaybooks();
      await loadPulse();
      onDataChanged?.();
      const frozenMsg = describeFrozenCompile(res.data);
      if (frozenMsg) {
        pushToast('error', frozenMsg);
        return;
      }
      const totalAdded =
        res.data.overdue_actions_upserted +
        res.data.dormant_actions_upserted +
        (res.data.credit_breach_actions_upserted ?? 0) +
        (res.data.stockout_actions_upserted ?? 0) +
        (res.data.margin_erosion_actions_upserted ?? 0);
      pushToast(
        'success',
        `Compiler complete: ${totalAdded} added, ${res.data.resolved_actions} resolved.`,
      );
    } catch (err) {
      pushToast('error', err instanceof ApiError ? err.message : 'Failed to compile playbooks');
    } finally {
      setCompiling(false);
    }
  }

  async function handleRebuildHistory() {
    setRebuildingHistory(true);
    try {
      const res = await api.rebuildBrainHistory(26);
      await loadPulse();
      pushToast(
        'success',
        `History rebuilt: ${res.data.customers} accounts, ${res.data.backfill_rows} weekly snapshots.`,
      );
    } catch (err) {
      pushToast('error', err instanceof ApiError ? err.message : 'Failed to rebuild history');
    } finally {
      setRebuildingHistory(false);
    }
  }

  async function handleSeedDemo() {
    setSeedingDemo(true);
    try {
      const res = await api.seedDemoLedger();
      await loadPulse();
      onDataChanged?.();
      pushToast(
        'success',
        `Loaded sample UK wholesale dataset: ${res.data.customers_seeded} accounts, ${res.data.products_seeded} SKUs, ${res.data.history_snapshots.backfill_rows} history snapshots & all 5 playbooks compiled.`,
      );
    } catch (err) {
      pushToast('error', err instanceof ApiError ? err.message : 'Failed to load sample dataset');
    } finally {
      setSeedingDemo(false);
    }
  }

  async function handleQuickApprove(actionId: string, title: string) {
    setApprovingId(actionId);
    try {
      const res = await api.approveAction(actionId, { note: 'Approved from Company Brain cockpit' });
      await loadPulse();
      onDataChanged?.();
      pushToast(
        'success',
        `Executed "${title}" (${res.data.delivery.delivery_mode})`,
      );
    } catch (err) {
      pushToast('error', err instanceof ApiError ? err.message : 'Failed to execute action');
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

  const animatedHeadlineAmount = useAnimatedNumber(headlineMoney.amount, 420);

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

  const gaugeMetrics = useMemo(() => {
    if (!data) {
      return { pct: 0, addressable: 0, executedCount: 0, resolvedCount: 0 };
    }
    const recovered = data.pulse.verified_recovered_total.amount;
    const openImpact = data.pulse.total_open_impact.amount;
    const addressable = recovered + openImpact;
    const pct = addressable > 0 ? Math.round((recovered / addressable) * 100) : 0;
    const executedCount = data.loops.reduce((s, l) => s + l.executed_count, 0);
    const resolvedCount = data.loops.reduce((s, l) => s + l.resolved_count, 0);
    return { pct, addressable, executedCount, resolvedCount };
  }, [data]);

  const statusRows = useMemo(() => {
    const counts = data?.pulse.counts_by_status ?? {};
    const rows = [
      { key: 'open', label: 'Open', count: counts.open ?? 0, color: 'bg-blue-500' },
      { key: 'scheduled', label: 'Scheduled', count: counts.scheduled ?? 0, color: 'bg-amber-400' },
      { key: 'done', label: 'Sent', count: counts.done ?? 0, color: 'bg-zinc-400' },
      { key: 'resolved', label: 'Resolved', count: counts.resolved ?? 0, color: 'bg-emerald-400' },
      { key: 'dismissed', label: 'Dismissed', count: counts.dismissed ?? 0, color: 'bg-zinc-600' },
    ];
    const total = rows.reduce((s, r) => s + r.count, 0);
    return { rows, total };
  }, [data]);

  const loopColors = ['bg-blue-500', 'bg-zinc-300', 'bg-indigo-400', 'bg-amber-400', 'bg-emerald-400'];

  return (
    <div className="space-y-5">
      {/* Editorial Greeting Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="font-mono text-[10px] font-semibold tracking-[0.16em] text-zinc-500">
            {formatEyebrowDate()}
          </div>
          <h1 className="font-editorial mt-1 text-4xl leading-none text-white sm:text-5xl">
            {getGreetingPrefix()}, {firstName}
          </h1>
          <p className="mt-2 text-xs text-zinc-400">
            {data
              ? `${data.pulse.open_actions_count} open decision${data.pulse.open_actions_count === 1 ? '' : 's'} (${formatMoney(data.pulse.total_open_impact)}) · ${data.pulse.open_tasks_count} open tasks · ${formatMoney(data.pulse.verified_recovered_total)} verified recovered.`
              : 'Loading live ontology state and £ recovery telemetry...'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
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

      {error && (
        <div className="rounded-xl border border-rose-400/25 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
      )}

      {alerts.length > 0 && (
        <Card className="divide-y divide-white/[0.06] p-0 overflow-hidden border-amber-400/20">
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
                      <span className="ml-1 font-normal text-zinc-500">×{al.occurrences}</span>
                    )}
                  </div>
                  <div className="text-[11px] text-zinc-400">{al.detail}</div>
                  <div className="mt-0.5 font-mono text-[10px] text-zinc-500">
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
        <BrainSkeleton />
      ) : (
        <>
          {/* 3-Step Self-Serve Quickstart Card (shown for Owners when native CRM ledger has 0 accounts) */}
          {role === 'owner' && (data.pulse.customers_count ?? 0) === 0 && !dismissedQuickstart && (
            <Card className="p-5 border-white/14">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-400">
                    QUICKSTART // CONNECT YOUR LEDGER
                  </div>
                  <h2 className="mt-1 text-sm font-semibold text-white">
                    Populate your Company Brain in under 3 minutes
                  </h2>
                  <p className="mt-0.5 text-xs text-zinc-400">
                    No native accounts or inventory records are loaded yet. Connect a live ERP, drop a CSV, or load our UK wholesale sample dataset to explore all 5 playbooks, 16-week history, and Payment Drift.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setDismissedQuickstart(true)}
                  className="text-xs text-zinc-500 hover:text-white cursor-pointer"
                >
                  Dismiss
                </button>
              </div>

              <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-3">
                <div className="yastr-glass-soft rounded-xl p-3.5 flex flex-col justify-between gap-3">
                  <div>
                    <div className="font-mono text-[10px] text-zinc-500">OPTION 01</div>
                    <div className="mt-0.5 text-xs font-semibold text-white">Connect Accounting ERP</div>
                    <p className="mt-1 text-[11px] text-zinc-400">
                      Link Xero, QuickBooks Online, or Sage for automated 15-minute ledger sync.
                    </p>
                  </div>
                  {onOpenSettings && (
                    <Button variant="outline" size="sm" onClick={onOpenSettings}>
                      Open Accounting Setup
                    </Button>
                  )}
                </div>

                <div className="yastr-glass-soft rounded-xl p-3.5 flex flex-col justify-between gap-3">
                  <div>
                    <div className="font-mono text-[10px] text-zinc-500">OPTION 02</div>
                    <div className="mt-0.5 text-xs font-semibold text-white">Drop Customer / Invoice CSV</div>
                    <p className="mt-1 text-[11px] text-zinc-400">
                      Upload any ERP export directly in Rules &amp; Code with automatic DQ gates.
                    </p>
                  </div>
                  <Button variant="outline" size="sm" onClick={onOpenRules}>
                    Open CSV Importer
                  </Button>
                </div>

                <div className="yastr-glass-soft rounded-xl p-3.5 flex flex-col justify-between gap-3 border-blue-500/25">
                  <div>
                    <div className="font-mono text-[10px] text-blue-400">OPTION 03 · INSTANT DEMO</div>
                    <div className="mt-0.5 text-xs font-semibold text-white">Load Sample Wholesale Dataset</div>
                    <p className="mt-1 text-[11px] text-zinc-400">
                      Seeds 6 UK accounts, 16-week history, Payment Drift, SKUs, £4,340 verified recovery &amp; all 5 playbooks.
                    </p>
                  </div>
                  <Button
                    variant="default"
                    size="sm"
                    disabled={seedingDemo}
                    onClick={() => void handleSeedDemo()}
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    {seedingDemo ? 'Loading Dataset...' : 'Load Sample Dataset'}
                  </Button>
                </div>
              </div>
            </Card>
          )}

          {/* HERO 2-COLUMN BENTO */}
          <div className="yastr-stagger grid grid-cols-1 gap-5 lg:grid-cols-12">
            {/* Left 8 cols: Real Exposure & Verified Recovery Card */}
            <Card className="lg:col-span-8 p-5 sm:p-6 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-500">
                    {chartMode === 'exposure'
                      ? 'OPEN £ EXPOSURE — LIVE LEDGER QUEUE'
                      : 'VERIFIED £ RECOVERED — CLOSED LOOP'}
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-baseline gap-2.5">
                    <span className="font-editorial text-4xl font-normal tracking-tight text-white sm:text-5xl tabular-nums">
                      {formatMoney({ amount: animatedHeadlineAmount, currency: 'GBP' })}
                    </span>
                    <Badge variant={data.compiler_pipeline.status === 'healthy' ? 'success' : 'high'}>
                      {data.compiler_pipeline.status === 'healthy' ? 'Healthy' : 'DQ Alert'}
                    </Badge>
                  </div>
                  <div className="mt-1 text-xs text-zinc-400">{headlineSubtitle}</div>
                </div>

                {/* Metric Toggle + Secondary Inbox CTA */}
                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex rounded-full border border-white/10 bg-white/[0.03] p-1 text-xs">
                    <button
                      type="button"
                      onClick={() => setChartMode('exposure')}
                      className={`rounded-full px-3 py-1 font-medium transition-all duration-150 cursor-pointer ${
                        chartMode === 'exposure'
                          ? 'yastr-accent-primary'
                          : 'text-zinc-400 hover:text-white'
                      }`}
                    >
                      Exposure
                    </button>
                    <button
                      type="button"
                      onClick={() => setChartMode('recovery')}
                      className={`rounded-full px-3 py-1 font-medium transition-all duration-150 cursor-pointer ${
                        chartMode === 'recovery'
                          ? 'yastr-accent-primary'
                          : 'text-zinc-400 hover:text-white'
                      }`}
                    >
                      Recovery
                    </button>
                  </div>

                  <Button variant="outline" size="sm" onClick={onOpenInbox}>
                    Review Inbox
                  </Button>
                </div>
              </div>

              {/* Playbook Filter Pills (neutral when inactive, white pill when active) */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setSelectedLoopFilter('all')}
                    className={`rounded-full px-3 py-1 text-[11px] font-medium transition-all duration-150 cursor-pointer ${
                      selectedLoopFilter === 'all'
                        ? 'yastr-light-surface bg-white text-zinc-950 font-semibold'
                        : 'border border-white/10 bg-white/[0.03] text-zinc-400 hover:border-white/20 hover:text-white'
                    }`}
                  >
                    All ({data.pulse.open_actions_count})
                  </button>
                  {data.loops.map((loop) => (
                    <button
                      key={loop.id}
                      type="button"
                      onClick={() => setSelectedLoopFilter(loop.id)}
                      className={`rounded-full px-3 py-1 text-[11px] font-medium transition-all duration-150 cursor-pointer ${
                        selectedLoopFilter === loop.id
                          ? 'yastr-light-surface bg-white text-zinc-950 font-semibold'
                          : 'border border-white/10 bg-white/[0.03] text-zinc-400 hover:border-white/20 hover:text-white'
                      }`}
                    >
                      {loop.short_label ?? loop.name.split(' ')[0]}
                      {loop.open_count > 0 ? ` · ${loop.open_count}` : ''}
                    </button>
                  ))}
                </div>

                {chartMode === 'exposure' && selectedLoopFilter === 'all' && realHistorySeries.length >= 2 && (
                  <div className="inline-flex rounded-full border border-white/10 bg-white/[0.03] p-0.5 text-[10px]">
                    <button
                      type="button"
                      onClick={() => setExposureView('history')}
                      className={`rounded-full px-2.5 py-0.5 cursor-pointer ${
                        showHistorySpline ? 'bg-white/15 text-white' : 'text-zinc-500 hover:text-white'
                      }`}
                    >
                      History ({realHistorySeries.length}d)
                    </button>
                    <button
                      type="button"
                      onClick={() => setExposureView('accounts')}
                      className={`rounded-full px-2.5 py-0.5 cursor-pointer ${
                        !showHistorySpline ? 'bg-white/15 text-white' : 'text-zinc-500 hover:text-white'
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
                    className="text-[11px] font-medium text-zinc-400 hover:text-white underline underline-offset-2 disabled:opacity-50 cursor-pointer"
                  >
                    {rebuildingHistory ? 'Rebuilding...' : 'Build history snapshots'}
                  </button>
                )}
              </div>

              <div className="pt-1">
                {chartMode === 'exposure' ? (
                  showHistorySpline ? (
                    <RealTimeSeriesSpline
                      key={`hist-${realHistorySeries.length}`}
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
                    key={`rec-${selectedLoopFilter}-${realRecoverySeries.length}`}
                    series={realRecoverySeries}
                    referenceValue={gaugeMetrics.addressable}
                    referenceLabel={`Total Addressable ${formatMoney({ amount: gaugeMetrics.addressable, currency: 'GBP' })}`}
                  />
                ) : realRecoverySeries.length === 1 ? (
                  <div className="flex h-[204px] flex-col items-center justify-center rounded-xl border border-emerald-400/20 bg-emerald-500/[0.06] px-6 text-center">
                    <div className="font-mono text-[11px] uppercase tracking-wider text-emerald-300">
                      Week of {realRecoverySeries[0]!.label}
                    </div>
                    <div className="font-editorial mt-1 text-4xl text-white">
                      {formatMoney({ amount: realRecoverySeries[0]!.value, currency: 'GBP' })}
                    </div>
                    <p className="mt-1 text-xs text-zinc-400">
                      {realRecoverySeries[0]!.detail} verified so far. Multi-week trend appears once 2+ weeks have outcomes.
                    </p>
                  </div>
                ) : (
                  <div className="flex h-[204px] flex-col items-center justify-center rounded-xl border border-dashed border-white/10 bg-white/[0.02] px-6 text-center">
                    <TrendingUp className="h-5 w-5 text-zinc-500" />
                    <p className="mt-2 text-xs font-medium text-zinc-200">
                      No verified £ recoveries recorded yet
                    </p>
                    <p className="mt-1 max-w-md text-[11px] text-zinc-500">
                      Approve an action in Inbox, then record a payment or run an accounting sync to verify real recovered cash.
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
                    <p className="text-[11px] text-zinc-400">
                      Verified £ recovered vs addressable queue
                    </p>
                  </div>
                  <Badge variant={data.autopilot?.paused === false ? 'medium' : 'muted'}>
                    {data.autopilot?.paused === false ? 'Auto-Pilot' : 'Human Inbox'}
                  </Badge>
                </div>

                <div className="mt-4">
                  <RecoveryArcGauge percent={gaugeMetrics.pct} />
                </div>

                <div className="mt-2 flex justify-center">
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1 text-[11px] font-medium text-zinc-300">
                    <TrendingUp className="h-3 w-3 text-emerald-400" />
                    {gaugeMetrics.executedCount} executed · {gaugeMetrics.resolvedCount} resolved
                  </span>
                </div>
              </div>

              <div className="mt-5 grid grid-cols-3 gap-2">
                <div className="yastr-glass-soft rounded-xl p-2.5 text-center">
                  <div className="font-mono text-xs font-semibold text-white">
                    {formatMoney(data.pulse.cash_at_risk)}
                  </div>
                  <div className="mt-0.5 text-[10px] text-zinc-500">Overdue</div>
                </div>
                <div className="yastr-glass-soft rounded-xl p-2.5 text-center">
                  <div className="font-mono text-xs font-semibold text-emerald-300">
                    {formatMoney(data.pulse.verified_recovered_total)}
                  </div>
                  <div className="mt-0.5 text-[10px] text-zinc-500">Recovered</div>
                </div>
                <div className="yastr-glass-soft rounded-xl p-2.5 text-center">
                  <div className="font-mono text-xs font-semibold text-zinc-200">
                    {formatMoney(data.pulse.dormant_at_risk)}
                  </div>
                  <div className="mt-0.5 text-[10px] text-zinc-500">Dormant</div>
                </div>
              </div>
            </Card>
          </div>

          {/* 3-COLUMN BENTO KPI STRIP */}
          <div className="yastr-stagger grid grid-cols-1 gap-4 md:grid-cols-3">
            {/* KPI 1: Open Decisions */}
            <Card className="p-5 flex flex-col justify-between space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs font-medium text-zinc-400">
                  <CheckCircle2 className="h-4 w-4 text-zinc-500" />
                  <span>Open decisions</span>
                </div>
                <Badge variant="muted">{data.pulse.open_tasks_count} tasks</Badge>
              </div>
              <div className="flex items-baseline gap-2">
                <span className="font-editorial text-3xl text-white tabular-nums">
                  {data.pulse.open_actions_count}
                </span>
                <span className="font-mono text-[11px] text-zinc-500">
                  of {statusRows.total} total actions
                </span>
              </div>
              <div className="space-y-1.5">
                <div className="flex h-1.5 w-full gap-1 overflow-hidden rounded-full bg-white/[0.06]">
                  {statusRows.total > 0 ? (
                    statusRows.rows
                      .filter((r) => r.count > 0)
                      .map((r) => (
                        <div
                          key={r.key}
                          title={`${r.label}: ${r.count}`}
                          className={`yastr-bar-grow h-full rounded-full ${r.color}`}
                          style={{ width: `${(r.count / statusRows.total) * 100}%` }}
                        />
                      ))
                  ) : (
                    <div className="h-full w-full bg-white/[0.04]" />
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 font-mono text-[10px] text-zinc-500">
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
              <div className="flex items-center justify-between text-[11px] text-zinc-500">
                <span>Ranked by £ impact</span>
                <button
                  type="button"
                  onClick={onOpenInbox}
                  className="font-medium text-zinc-300 hover:text-white cursor-pointer"
                >
                  Open Inbox →
                </button>
              </div>
            </Card>

            {/* KPI 2: Operator Approval Rate */}
            <Card className="p-5 flex flex-col justify-between space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs font-medium text-zinc-400">
                  <TrendingUp className="h-4 w-4 text-zinc-500" />
                  <span>Approval rate</span>
                </div>
                <Badge variant="muted">SPEC 02</Badge>
              </div>
              <div className="flex items-baseline gap-2">
                <span className="font-editorial text-3xl text-white tabular-nums">
                  {data.pulse.overall_approval_rate !== null &&
                  data.pulse.overall_approval_rate !== undefined
                    ? `${Math.round(data.pulse.overall_approval_rate * 100)}%`
                    : '—'}
                </span>
                <span className="font-mono text-[11px] text-zinc-500">
                  {data.pulse.decided_count
                    ? `${data.pulse.approved_count ?? 0} approved / ${data.pulse.dismissed_count ?? 0} dismissed`
                    : 'No decisions yet'}
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
                <div
                  className="yastr-bar-grow h-full rounded-full bg-blue-500 transition-all duration-500"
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
              <div className="flex items-center justify-between text-[11px] text-zinc-500">
                <span>Edit telemetry feeds Rule PRs</span>
                <button
                  type="button"
                  onClick={onOpenRules}
                  className="font-medium text-zinc-300 hover:text-white cursor-pointer"
                >
                  Rule PRs →
                </button>
              </div>
            </Card>

            {/* KPI 3: Compiled Playbook £ Mix */}
            <Card className="p-5 flex flex-col justify-between space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs font-medium text-zinc-400">
                  <Layers className="h-4 w-4 text-zinc-500" />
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
                <span className="font-mono text-[11px] text-zinc-500">
                  {data.loops.filter((l) => l.open_count > 0).length} with live queue
                </span>
              </div>
              <div className="flex h-1.5 w-full gap-1 overflow-hidden rounded-full bg-white/[0.06]">
                {(() => {
                  const totalImpact = data.loops.reduce((s, l) => s + l.open_impact.amount, 0);
                  if (totalImpact <= 0) {
                    return <div className="h-full w-full bg-white/[0.04]" />;
                  }
                  return data.loops
                    .filter((l) => l.open_impact.amount > 0)
                    .map((loop, idx) => (
                      <div
                        key={loop.id}
                        title={`${loop.name}: ${formatMoney(loop.open_impact)} (${loop.open_count} open)`}
                        className={`yastr-bar-grow h-full rounded-full ${loopColors[idx % loopColors.length]}`}
                        style={{ width: `${(loop.open_impact.amount / totalImpact) * 100}%` }}
                      />
                    ));
                })()}
              </div>
              <div className="flex items-center justify-between text-[11px] text-zinc-500">
                <span className="truncate">
                  {data.loops.map((l) => l.short_label ?? l.name.split(' ')[0]).join(' · ')}
                </span>
                <button
                  type="button"
                  onClick={onOpenTasks}
                  className="shrink-0 font-medium text-zinc-300 hover:text-white cursor-pointer"
                >
                  Tasks →
                </button>
              </div>
            </Card>
          </div>

          {/* Compact Single-Row Compiler Pipeline Strip */}
          <Card className="px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-500">
                Pipeline
              </span>
              <div className="flex flex-1 flex-wrap items-center gap-2 sm:justify-end">
                {data.compiler_pipeline.stages.map((st, idx) => (
                  <div key={st.id} className="flex items-center gap-2">
                    <div className="flex items-center gap-2 rounded-full border border-white/[0.08] bg-white/[0.03] px-3 py-1 text-[11px]">
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          st.status === 'ok'
                            ? 'bg-emerald-400'
                            : st.status === 'error'
                              ? 'bg-rose-400'
                              : st.status === 'warn'
                                ? 'bg-amber-400'
                                : 'bg-zinc-500'
                        }`}
                      />
                      <span className="font-medium text-zinc-200">{st.label}</span>
                      <span className="font-mono text-[10px] text-zinc-500">{st.metric}</span>
                    </div>
                    {idx < data.compiler_pipeline.stages.length - 1 && (
                      <ArrowRight className="hidden h-3 w-3 text-zinc-600 md:block" />
                    )}
                  </div>
                ))}
              </div>
            </div>
          </Card>

          {/* Main 2-Column Operational Command Surface */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* Left 7 cols: Priority Decision Stream */}
            <div className="lg:col-span-7 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-semibold text-white">Priority Decision Stream</h2>
                  <p className="text-xs text-zinc-400">
                    Deterministic actions ranked by £ impact with traceable source evidence.
                  </p>
                </div>
                <Button variant="outline" size="sm" onClick={onOpenInbox}>
                  Full Inbox
                  <ArrowRight className="h-3.5 w-3.5" />
                </Button>
              </div>

              {filteredDecisions.length === 0 ? (
                <Card className="p-8 text-center text-xs text-zinc-500">
                  No open decisions match this filter. Sync an accounting provider, import a CSV, or click Compile Playbooks.
                </Card>
              ) : (
                <div className="space-y-2.5">
                  {filteredDecisions.map((item) => (
                    <Card key={item.id} interactive className="p-4 space-y-2.5">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge variant={item.urgency}>{item.urgency}</Badge>
                            <Badge variant="muted">{item.playbook}</Badge>
                            <span className="font-mono text-[11px] text-zinc-500">{item.rep_code}</span>
                          </div>
                          <div className="mt-1.5 text-sm font-semibold text-white">{item.title}</div>
                          <button
                            type="button"
                            onClick={() => onOpenCustomer(item.subject_id)}
                            className="mt-0.5 text-xs text-zinc-400 hover:text-white underline underline-offset-2 cursor-pointer"
                          >
                            {item.subject_name}
                          </button>
                        </div>

                        <div className="text-right">
                          <div className="font-mono text-base font-semibold text-white tabular-nums">
                            {formatMoney(item.impact)}
                          </div>
                          <div className="font-mono text-[10px] text-zinc-500">{item.status}</div>
                        </div>
                      </div>

                      {item.provenance && (
                        <div className="text-[11px] text-zinc-500" title={item.provenance.dq_run_id ?? undefined}>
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
                                className="rounded-lg border border-white/[0.08] bg-white/[0.03] px-2 py-0.5 text-[11px] text-zinc-300"
                              >
                                <span className="text-zinc-500">{ev.label}:</span> {displayVal}
                              </span>
                            );
                          })}
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-white/[0.06] pt-2.5">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => onOpenCustomer(item.subject_id)}
                        >
                          Inspect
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
                    className="text-xs font-medium text-zinc-400 hover:text-white underline underline-offset-2 cursor-pointer"
                  >
                    Configure Rules
                  </button>
                </div>

                {data.loops.map((loop) => (
                  <Card key={loop.id} className="p-4 space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-xs font-semibold text-white">{loop.name}</div>
                        <div className="font-mono text-[10px] text-zinc-500">
                          {loop.id} · {loop.version}
                          {loop.autonomy_tier === 2 ? ' · Tier 2 Auto-Pilot' : ''}
                        </div>
                      </div>
                      <Badge variant={loop.enabled ? 'success' : 'muted'}>
                        {loop.enabled ? 'Active' : 'Paused'}
                      </Badge>
                    </div>

                    <div className="rounded-xl border border-white/[0.07] bg-white/[0.025] px-3 py-1.5 font-mono text-[10px] text-zinc-400">
                      {loop.trigger}
                    </div>

                    <div className="grid grid-cols-4 gap-2 text-xs">
                      <div>
                        <div className="text-[10px] text-zinc-500">Open</div>
                        <div className="font-mono font-semibold text-white">{loop.open_count}</div>
                      </div>
                      <div>
                        <div className="text-[10px] text-zinc-500">Resolved</div>
                        <div className="font-mono font-semibold text-white">{loop.resolved_count}</div>
                      </div>
                      <div>
                        <div className="text-[10px] text-zinc-500">Approval</div>
                        <div className="font-mono font-semibold text-zinc-200">
                          {(loop.approved_count ?? 0) + (loop.dismissed_count ?? 0) > 0
                            ? `${Math.round(loop.approval_rate * 100)}%`
                            : '—'}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-zinc-500">Verified £</div>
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
                  <Mail className="h-3.5 w-3.5 text-zinc-500" />
                </div>

                {data.operational_feed.length === 0 ? (
                  <p className="text-xs text-zinc-500">
                    No operational events recorded yet. Sync accounting data or approve an action to populate live lineage.
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    {data.operational_feed.map((ev) => (
                      <div
                        key={ev.id}
                        className="flex items-start justify-between gap-2 border-b border-white/[0.06] pb-2.5 last:border-b-0 last:pb-0 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span
                              className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                                ev.status === 'success'
                                  ? 'bg-emerald-400'
                                  : ev.status === 'error'
                                    ? 'bg-rose-400'
                                    : 'bg-zinc-400'
                              }`}
                            />
                            <span className="font-medium text-zinc-200 truncate">{ev.title}</span>
                          </div>
                          <div className="ml-3.5 truncate text-[11px] text-zinc-500">{ev.detail}</div>
                        </div>
                        <span className="shrink-0 font-mono text-[10px] text-zinc-500">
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
