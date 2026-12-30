import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  BellRing,
  CheckCircle2,
  Code2,
  Database,
  Layers,
  Mail,
  Sparkles,
  TrendingUp,
  X,
} from 'lucide-react';
import type { Role } from '@yastr/ontology';
import { api, ApiError, describeFrozenCompile, type AlertItem, type BrainPulsePayload } from '../lib/api';
import { useAnimatedNumber } from '../hooks/useAnimatedNumber';
import { useElementWidth } from '../hooks/useElementWidth';
import { isCustomerPlaybook, playbookLabel } from '../lib/playbooks';
import { formatDateTime, formatDayMonth, formatMoney } from '../lib/utils';
import { useToast } from '../components/Toast';
import {
  Badge,
  Banner,
  Button,
  Card,
  EmptyState,
  IconButton,
  PageHeader,
  RefreshButton,
  Reveal,
  SectionTitle,
  Segmented,
  Skeleton,
  TextLink,
} from '../components/ui';
import { PaymentDriftCard } from '../components/BrainHistory';

/** Decisions listed on Overview before "Show all". The Inbox always has the full queue. */
const STREAM_PREVIEW = 6;

function getGreetingPrefix(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

function formatEyebrowDate(): string {
  return new Date().toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });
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
  ariaLabel,
  referenceValue,
  referenceLabel,
}: {
  series: Array<{ label: string; value: number; detail?: string }>;
  ariaLabel: string;
  referenceValue?: number;
  referenceLabel?: string;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  // Draw at the container's real width so axis text is never scaled down on narrow screens
  const { ref: boxRef, width } = useElementWidth<HTMLDivElement>(680);
  const height = 204;
  const padLeft = 52;
  const padRight = 18;
  const padTop = 34;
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
  const labelEvery = Math.max(1, Math.ceil(coords.length / Math.max(2, Math.floor(plotW / 64))));

  return (
    <div ref={boxRef} className="relative w-full">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-[204px] w-full overflow-visible"
        role="img"
        aria-label={ariaLabel}
      >
        <defs>
          <linearGradient id="yastrCalmArea" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" style={{ stopColor: 'var(--yastr-chart-area-top)', stopOpacity: 'var(--yastr-chart-area-top-opacity)' }} />
            <stop offset="100%" style={{ stopColor: 'var(--yastr-chart-area-bottom)', stopOpacity: 0 }} />
          </linearGradient>
        </defs>

        {yTicks.map((t, i) => (
          <g key={i}>
            <line
              x1={padLeft}
              x2={width - padRight}
              y1={t.y}
              y2={t.y}
              stroke="var(--yastr-chart-grid)"
              strokeWidth="1"
            />
            <text
              x={padLeft - 8}
              y={t.y + 3.5}
              textAnchor="end"
              fill="var(--yastr-chart-axis)"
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
              stroke="var(--yastr-chart-ref)"
              strokeWidth="1"
              strokeDasharray="4 4"
            />
            <text
              x={padLeft + 6}
              y={refY - 6}
              textAnchor="start"
              fill="var(--yastr-chart-ref-text)"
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
            stroke="var(--yastr-chart-line)"
            strokeWidth="2.2"
            strokeLinecap="round"
            className="yastr-chart-line"
          />
        )}

        {coords.map((pt, i) => {
          // Count back from the latest point so the last two labels can never collide
          const showLabel = (coords.length - 1 - i) % labelEvery === 0;
          const isActive = active && active.x === pt.x;
          return (
            <g key={i}>
              {showLabel && (
                <text
                  x={pt.x}
                  y={height - 6}
                  textAnchor="middle"
                  fill="var(--yastr-chart-axis)"
                  fontSize="10"
                  fontFamily="ui-monospace, SFMono-Regular, monospace"
                >
                  {pt.label}
                </text>
              )}
              {isActive && (
                <>
                  <circle cx={pt.x} cy={pt.y} r="7" fill="var(--yastr-chart-dot-ring)" />
                  <circle
                    cx={pt.x}
                    cy={pt.y}
                    r="3.8"
                    fill="var(--yastr-chart-dot)"
                    stroke="var(--yastr-chart-dot-stroke)"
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
        <div className="yastr-glass-solid pointer-events-none absolute right-2 top-0 rounded-full px-2.5 py-1 font-mono text-[11px] tabular-nums text-zinc-200">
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
  onSelectDecision,
}: {
  decisions: BrainPulsePayload['priority_decisions'];
  onSelectDecision: (actionId: string) => void;
}) {
  if (decisions.length === 0) {
    return (
      <div className="flex min-h-[204px] flex-col items-center justify-center rounded-xl border border-dashed border-white/10 bg-white/[0.02] px-6 text-center">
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
      <p className="text-[11px] text-zinc-500">
        Largest open decisions by £ at stake. Select one to open it in the Inbox.
      </p>
      <div className="yastr-stagger space-y-2">
        {decisions.slice(0, 6).map((item, idx) => {
          const pct = (Math.max(0, item.impact.amount) / maxImpact) * 100;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectDecision(item.id)}
              className="yastr-btn yastr-focus group block w-full rounded-xl border border-white/[0.08] bg-white/[0.025] px-3 py-2 text-left hover:border-white/[0.16] hover:bg-white/[0.05] cursor-pointer"
            >
              <div className="flex items-center justify-between gap-2 text-xs">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="truncate font-medium text-zinc-200 group-hover:text-white">
                    {item.subject_name}
                  </span>
                  <Badge variant="muted" className="hidden sm:inline-flex">
                    {playbookLabel(item.playbook)}
                  </Badge>
                </div>
                <span className="shrink-0 font-mono font-medium tabular-nums text-white tabular-nums">
                  {formatMoney(item.impact)}
                </span>
              </div>
              <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
                <div
                  className="yastr-bar-grow h-full min-w-0.5 rounded-full bg-zinc-300"
                  style={{
                    width: `${pct}%`,
                    animationDelay: `${idx * 35}ms`,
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
    <svg viewBox="0 0 260 142" role="img" className="mx-auto w-full max-w-[260px]" aria-label={`Recovery rate ${Math.round(clamped)}%`}>
      <defs>
        <linearGradient id="yastrNeutralGaugeGrad" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#059669" />
          <stop offset="100%" stopColor="#6ee7b7" />
        </linearGradient>
      </defs>

      {ticks.map((t, idx) => (
        <line
          key={idx}
          x1={t.p1.x}
          y1={t.p1.y}
          x2={t.p2.x}
          y2={t.p2.y}
          stroke={t.major ? 'var(--yastr-gauge-tick-major)' : 'var(--yastr-gauge-tick-minor)'}
          strokeWidth={t.major ? '1.4' : '1'}
          strokeLinecap="round"
        />
      ))}

      <path
        d={`M ${trackStart.x} ${trackStart.y} A ${r} ${r} 0 0 1 ${trackEnd.x} ${trackEnd.y}`}
        fill="none"
        stroke="var(--yastr-gauge-track)"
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
        stroke="var(--yastr-gauge-needle)"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <circle cx={cx} cy={cy} r="5" fill="var(--yastr-chart-dot)" stroke="var(--yastr-chart-dot-stroke)" strokeWidth="2.5" />

      <text
        x={cx}
        y={cy - 26}
        textAnchor="middle"
        fill="var(--yastr-gauge-text)"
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
        <Card className="lg:col-span-8 p-5 space-y-4">
          <Skeleton className="h-3 w-44" />
          <Skeleton className="h-10 w-52" />
          <div className="flex gap-2">
            <Skeleton className="h-6 w-16 rounded-full" />
            <Skeleton className="h-6 w-20 rounded-full" />
            <Skeleton className="h-6 w-20 rounded-full" />
          </div>
          <Skeleton className="h-[190px] w-full" />
        </Card>
        <Card className="lg:col-span-4 p-5 space-y-4">
          <Skeleton className="h-4 w-36" />
          <Skeleton className="mx-auto h-36 w-52 rounded-full" />
          <div className="grid grid-cols-3 gap-2">
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-14 w-full" />
          </div>
        </Card>
      </div>
      <div className="grid grid-cols-1 gap-5 md:grid-cols-3">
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
  onOpenInbox: (actionId?: string) => void;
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
  const [showAllDecisions, setShowAllDecisions] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  const [chartMode, setChartMode] = useState<'exposure' | 'recovery'>('exposure');
  const [exposureView, setExposureView] = useState<'auto' | 'history' | 'accounts'>('auto');
  const [selectedLoopFilter, setSelectedLoopFilter] = useState<string>('all');
  const canSeeAlerts = role === 'owner' || role === 'admin';

  const firstName = userName?.trim().split(/\s+/)[0] || 'Operator';

  const loadPulse = useCallback(async () => {
    setError(null);
    setLoading(true);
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
      label: formatDayMonth(p.date),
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
          label: formatDayMonth(w.week_start),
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
      { key: 'open', label: 'Open', count: counts.open ?? 0, color: 'bg-zinc-100' },
      { key: 'scheduled', label: 'Scheduled', count: counts.scheduled ?? 0, color: 'bg-amber-400' },
      { key: 'done', label: 'Sent', count: counts.done ?? 0, color: 'bg-zinc-500' },
      { key: 'resolved', label: 'Resolved', count: counts.resolved ?? 0, color: 'bg-emerald-400' },
      { key: 'dismissed', label: 'Dismissed', count: counts.dismissed ?? 0, color: 'bg-zinc-700' },
    ];
    const total = rows.reduce((s, r) => s + r.count, 0);
    return { rows, total };
  }, [data]);

  const loopColors = ['bg-zinc-50', 'bg-zinc-300', 'bg-zinc-400', 'bg-zinc-500', 'bg-zinc-600'];

  const showQuickstart =
    role === 'owner' && data !== null && (data.pulse.customers_count ?? 0) === 0 && !dismissedQuickstart;
  const canCompile = role === 'owner' || role === 'credit_control';
  const visibleDecisions = showAllDecisions ? filteredDecisions : filteredDecisions.slice(0, STREAM_PREVIEW);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow={formatEyebrowDate()}
        title={`${getGreetingPrefix()}, ${firstName}`}
        subtitle={
          data
            ? `${data.pulse.open_actions_count} open decision${data.pulse.open_actions_count === 1 ? '' : 's'} (${formatMoney(data.pulse.total_open_impact)}) · ${data.pulse.open_tasks_count} open task${data.pulse.open_tasks_count === 1 ? '' : 's'} · ${formatMoney(data.pulse.verified_recovered_total)} verified recovered`
            : 'Loading live decisions and recovery…'
        }
        actions={
          <>
            <RefreshButton loading={loading} onClick={() => void loadPulse()} />
            {canCompile ? (
              <Button
                variant={showQuickstart ? 'outline' : 'default'}
                size="sm"
                loading={compiling}
                onClick={() => void handleRecompile()}
              >
                <Code2 className="h-3.5 w-3.5" />
                Compile Playbooks
              </Button>
            ) : (
              <Button size="sm" onClick={() => onOpenInbox()}>
                Open Inbox
              </Button>
            )}
          </>
        }
      />

      {error && <Banner tone="error">{error}</Banner>}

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

      {!data ? (
        !error && <BrainSkeleton />
      ) : (
        <>
          {/* Self-serve quickstart: owners whose yastr ledger has no accounts yet */}
          <Reveal open={showQuickstart}>
            <Card className="p-5">
              <SectionTitle
                hint={
                  data.pulse.open_actions_count > 0
                    ? 'The decisions below come from your synced ledger, but no accounts or stock are held in yastr yet. Pick a way to add them.'
                    : 'No accounts or stock are held in yastr yet. Pick a way to add them.'
                }
                actions={
                  <IconButton label="Dismiss quickstart" onClick={() => setDismissedQuickstart(true)}>
                    <X className="h-4 w-4" />
                  </IconButton>
                }
                className="flex-nowrap"
              >
                Connect your ledger
              </SectionTitle>

              <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-3">
                <div className="yastr-glass-soft rounded-xl p-3.5 flex flex-col justify-between gap-3">
                  <div>
                    <div className="text-xs font-semibold text-white">Connect accounting</div>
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
                    <div className="text-xs font-semibold text-white">Import a customer or invoice CSV</div>
                    <p className="mt-1 text-[11px] text-zinc-400">
                      Upload any ERP export directly in Rules &amp; Code with automatic DQ gates.
                    </p>
                  </div>
                  <Button variant="outline" size="sm" onClick={onOpenRules}>
                    Open CSV Importer
                  </Button>
                </div>

                <div className="yastr-glass-soft rounded-xl p-3.5 flex flex-col justify-between gap-3">
                  <div>
                    <div className="text-xs font-semibold text-white">Load the sample dataset</div>
                    <p className="mt-1 text-[11px] text-zinc-400">
                      Example UK wholesale accounts, invoices, stock and history, run through all 5 playbooks.
                    </p>
                  </div>
                  <Button
                    variant="default"
                    size="sm"
                    loading={seedingDemo}
                    onClick={() => void handleSeedDemo()}
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    Load Sample Dataset
                  </Button>
                </div>
              </div>
            </Card>
          </Reveal>

          {/* HERO 2-COLUMN BENTO */}
          <div className="yastr-stagger grid grid-cols-1 gap-5 lg:grid-cols-12">
            {/* Left 8 cols: Real Exposure & Verified Recovery Card */}
            <Card className="min-w-0 lg:col-span-8 p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-500">
                    {chartMode === 'exposure'
                      ? 'Open £ at stake'
                      : 'Verified £ recovered'}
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
                  <Segmented
                    kind="filter"
                    ariaLabel="Chart metric"
                    value={chartMode}
                    onChange={setChartMode}
                    options={[
                      { id: 'exposure', label: 'Exposure' },
                      { id: 'recovery', label: 'Recovery' },
                    ]}
                  />

                  <Button variant="outline" size="sm" onClick={() => onOpenInbox()}>
                    Review Inbox
                  </Button>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <Segmented
                  kind="filter"
                  size="sm"
                  ariaLabel="Filter by playbook"
                  value={selectedLoopFilter}
                  onChange={setSelectedLoopFilter}
                  options={[
                    { id: 'all', label: `All · ${data.pulse.open_actions_count}` },
                    ...data.loops.map((loop) => ({
                      id: loop.id as string,
                      label: `${loop.short_label ?? loop.name.split(' ')[0]}${loop.open_count > 0 ? ` · ${loop.open_count}` : ''}`,
                    })),
                  ]}
                />

                {chartMode === 'exposure' && selectedLoopFilter === 'all' && realHistorySeries.length >= 2 && (
                  <Segmented
                    kind="filter"
                    size="sm"
                    ariaLabel="Exposure view"
                    value={showHistorySpline ? 'history' : 'accounts'}
                    onChange={setExposureView}
                    options={[
                      { id: 'history', label: 'Overdue history' },
                      { id: 'accounts', label: 'By decision' },
                    ]}
                  />
                )}

                {chartMode === 'exposure' && realHistorySeries.length < 2 && canSeeAlerts && (
                  <TextLink
                    disabled={rebuildingHistory}
                    onClick={() => void handleRebuildHistory()}
                    className="text-[11px]"
                  >
                    {rebuildingHistory ? 'Building history…' : 'Build history snapshots'}
                  </TextLink>
                )}
              </div>

              <div
                key={`${chartMode}-${selectedLoopFilter}-${showHistorySpline ? 'history' : 'list'}`}
                className="yastr-screen-enter pt-1"
              >
                {chartMode === 'exposure' ? (
                  showHistorySpline ? (
                    <>
                      <RealTimeSeriesSpline
                        ariaLabel="Overdue balance history for accounts held in yastr"
                        series={realHistorySeries}
                      />
                      <p className="mt-2 text-[11px] text-zinc-500">
                        Overdue balance of accounts held in yastr, last {realHistorySeries.length} snapshots.
                        Decisions from a synced ERP are not part of this line.
                      </p>
                    </>
                  ) : (
                    <LiveExposureBreakdown
                      decisions={filteredDecisions}
                      onSelectDecision={onOpenInbox}
                    />
                  )
                ) : realRecoverySeries.length >= 2 ? (
                  <RealTimeSeriesSpline
                    ariaLabel="Verified recovery by week"
                    series={realRecoverySeries}
                    referenceValue={gaugeMetrics.addressable}
                    referenceLabel={`Recovered + open ${formatMoney({ amount: gaugeMetrics.addressable, currency: 'GBP' })}`}
                  />
                ) : realRecoverySeries.length === 1 ? (
                  <div className="flex min-h-[204px] flex-col items-center justify-center rounded-xl border border-emerald-400/20 bg-emerald-500/[0.06] px-6 text-center">
                    <div className="font-mono text-[11px] uppercase tracking-wider text-emerald-300">
                      Week of {realRecoverySeries[0]!.label}
                    </div>
                    <div className="mt-1 font-mono text-3xl font-semibold tabular-nums text-white">
                      {formatMoney({ amount: realRecoverySeries[0]!.value, currency: 'GBP' })}
                    </div>
                    <p className="mt-1 text-xs text-zinc-400">
                      {realRecoverySeries[0]!.detail} verified so far. Multi-week trend appears once 2+ weeks have outcomes.
                    </p>
                  </div>
                ) : (
                  <div className="flex min-h-[204px] flex-col items-center justify-center rounded-xl border border-dashed border-white/10 bg-white/[0.02] px-6 text-center">
                    <TrendingUp className="h-5 w-5 text-zinc-500" />
                    <p className="mt-2 text-xs font-medium text-zinc-200">
                      No verified £ recoveries recorded yet
                    </p>
                    <p className="mt-1 max-w-md text-[11px] text-zinc-500">
                      Approve an action in Inbox, then record a payment or run an accounting sync to verify real recovered cash.
                    </p>
                    <Button variant="outline" size="sm" className="mt-3" onClick={() => onOpenInbox()}>
                      Go to Action Inbox
                    </Button>
                  </div>
                )}
              </div>
            </Card>

            {/* Right 4 cols: Real Recovery Efficiency Arc Gauge */}
            <Card className="flex min-w-0 flex-col gap-5 p-5 lg:col-span-4">
              <SectionTitle
                hint="Verified £ recovered against everything still open"
                actions={
                  <Badge variant={data.autopilot?.paused === false ? 'medium' : 'muted'}>
                    {data.autopilot?.paused === false ? 'Auto-Pilot' : 'Human Inbox'}
                  </Badge>
                }
              >
                Recovery efficiency
              </SectionTitle>

              <div className="my-auto">
                <RecoveryArcGauge percent={gaugeMetrics.pct} />
                <p className="mt-2 text-center text-[11px] text-zinc-400">
                  <span className="font-mono tabular-nums text-zinc-200">{gaugeMetrics.executedCount}</span> executed ·{' '}
                  <span className="font-mono tabular-nums text-zinc-200">{gaugeMetrics.resolvedCount}</span> resolved
                </p>
              </div>

              <dl className="divide-y divide-white/[0.06] border-t border-white/[0.06] text-xs">
                {[
                  { label: 'Overdue', value: data.pulse.cash_at_risk, tone: 'text-white' },
                  { label: 'Dormant', value: data.pulse.dormant_at_risk, tone: 'text-white' },
                  { label: 'Recovered', value: data.pulse.verified_recovered_total, tone: 'text-emerald-300' },
                ].map((row) => (
                  <div key={row.label} className="flex items-center justify-between gap-3 py-2.5 last:pb-0">
                    <dt className="text-zinc-400">{row.label}</dt>
                    <dd className={`font-mono font-medium tabular-nums ${row.tone}`}>{formatMoney(row.value)}</dd>
                  </div>
                ))}
              </dl>
            </Card>
          </div>

          {/* 3-COLUMN BENTO KPI STRIP */}
          <div className="yastr-stagger grid grid-cols-1 gap-5 md:grid-cols-3">
            {/* KPI 1: Open Decisions */}
            <Card className="flex min-w-0 flex-col gap-3 p-5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs font-medium text-zinc-400">
                  <CheckCircle2 className="h-4 w-4 text-zinc-500" />
                  <span>Open decisions</span>
                </div>
                <TextLink onClick={onOpenTasks} className="text-xs">
                  {data.pulse.open_tasks_count} task{data.pulse.open_tasks_count === 1 ? '' : 's'}
                </TextLink>
              </div>
              <div className="flex items-baseline gap-2">
                <span className="font-mono text-2xl font-semibold text-white tabular-nums">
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
              <div className="mt-auto flex items-center justify-between gap-3 text-[11px] text-zinc-500">
                <span>Ranked by £ impact</span>
                <button
                  type="button"
                  onClick={() => onOpenInbox()}
                  className="yastr-focus yastr-hit shrink-0 rounded font-medium text-zinc-300 transition-colors hover:text-white cursor-pointer"
                >
                  Open Inbox →
                </button>
              </div>
            </Card>

            {/* KPI 2: Operator Approval Rate */}
            <Card className="flex min-w-0 flex-col gap-3 p-5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs font-medium text-zinc-400">
                  <TrendingUp className="h-4 w-4 text-zinc-500" />
                  <span>Approval rate</span>
                </div>
              </div>
              <div className="flex items-baseline gap-2">
                <span className="font-mono text-2xl font-semibold text-white tabular-nums">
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
                  className="yastr-bar-grow h-full rounded-full bg-zinc-100"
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
              <div className="mt-auto flex items-center justify-between gap-3 text-[11px] text-zinc-500">
                <span>Edit telemetry feeds Rule PRs</span>
                <button
                  type="button"
                  onClick={onOpenRules}
                  className="yastr-focus yastr-hit shrink-0 rounded font-medium text-zinc-300 transition-colors hover:text-white cursor-pointer"
                >
                  Rule PRs →
                </button>
              </div>
            </Card>

            {/* KPI 3: Compiled Playbook £ Mix */}
            <Card className="flex min-w-0 flex-col gap-3 p-5">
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
                <span className="font-mono text-2xl font-semibold text-white tabular-nums">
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
              <div className="mt-auto flex items-center justify-between gap-3 text-[11px] text-zinc-500">
                <span>
                  {data.loops.map((l) => l.short_label ?? l.name.split(' ')[0]).join(' · ')}
                </span>
                <button
                  type="button"
                  onClick={onOpenRules}
                  className="yastr-focus yastr-hit shrink-0 rounded font-medium text-zinc-300 transition-colors hover:text-white cursor-pointer"
                >
                  Rules →
                </button>
              </div>
            </Card>
          </div>

          {/* Compiler pipeline, one equal cell per stage */}
          <Card className="p-5">
            <SectionTitle>Compiler pipeline</SectionTitle>
            <div className="mt-3 flex flex-wrap gap-2">
              {data.compiler_pipeline.stages.map((st) => (
                <div key={st.id} className="yastr-glass-soft min-w-0 flex-[1_1_10.5rem] rounded-xl px-3 py-2.5">
                  <div className="flex items-center gap-2 text-xs font-medium text-zinc-200">
                    <span
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                        st.status === 'ok'
                          ? 'bg-emerald-400'
                          : st.status === 'error'
                            ? 'bg-rose-400'
                            : st.status === 'warn'
                              ? 'bg-amber-400'
                              : 'bg-zinc-500'
                      }`}
                    />
                    <span className="truncate">{st.label}</span>
                  </div>
                  <div className="mt-1 break-words font-mono text-[11px] tabular-nums leading-snug text-zinc-500">{st.metric}</div>
                </div>
              ))}
            </div>
          </Card>

          {/* Main 2-Column Operational Command Surface */}
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            {/* Left 7 cols: Priority Decision Stream */}
            <div className="min-w-0 space-y-3 lg:col-span-7">
              <SectionTitle
                hint="Ranked by £ impact. Review opens the draft in the Inbox."
                actions={
                  <Button variant="outline" size="sm" onClick={() => onOpenInbox()}>
                    Full Inbox
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Button>
                }
              >
                Priority decisions
              </SectionTitle>

              {filteredDecisions.length === 0 ? (
                <Card>
                  <EmptyState icon={CheckCircle2} title="No open decisions here">
                    Sync an accounting provider, import a CSV, or compile playbooks to look for new ones.
                  </EmptyState>
                </Card>
              ) : (
                <div key={selectedLoopFilter} className="yastr-stagger space-y-2.5">
                  {visibleDecisions.map((item) => (
                    <Card key={item.id} interactive className="space-y-2.5 p-4">
                      <div className="flex items-start justify-between gap-4">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge variant={item.urgency}>{item.urgency}</Badge>
                            <Badge variant="muted">{playbookLabel(item.playbook)}</Badge>
                            <span className="font-mono text-[11px] text-zinc-500">{item.rep_code}</span>
                          </div>
                          <div className="mt-2 text-sm font-semibold leading-snug text-white">{item.title}</div>
                          {isCustomerPlaybook(item.playbook) ? (
                            <TextLink onClick={() => onOpenCustomer(item.subject_id)} className="mt-1 text-xs">
                              {item.subject_name}
                            </TextLink>
                          ) : (
                            <div className="mt-1 text-xs text-zinc-400">{item.subject_name}</div>
                          )}
                        </div>

                        <div className="shrink-0 text-right">
                          <div className="font-mono text-base font-semibold tabular-nums text-white">
                            {formatMoney(item.impact)}
                          </div>
                          {item.status !== 'open' && (
                            <div className="mt-0.5 text-[11px] text-zinc-500">{item.status}</div>
                          )}
                        </div>
                      </div>

                      {item.provenance && (
                        <div className="text-[11px] leading-relaxed text-zinc-500" title={item.provenance.dq_run_id ?? undefined}>
                          {item.provenance.summary}
                        </div>
                      )}

                      <div className="flex flex-wrap items-end justify-between gap-2 border-t border-white/[0.06] pt-3">
                        <div className="flex min-w-0 flex-1 flex-wrap gap-1.5">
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
                        <Button variant="outline" size="sm" onClick={() => onOpenInbox(item.id)}>
                          {item.can_approve ? 'Review' : 'View'}
                          <ArrowRight className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </Card>
                  ))}
                  {filteredDecisions.length > STREAM_PREVIEW && (
                    <Button
                      variant="subtle"
                      size="sm"
                      className="w-full"
                      aria-expanded={showAllDecisions}
                      onClick={() => setShowAllDecisions((v) => !v)}
                    >
                      {showAllDecisions ? 'Show fewer' : `Show all ${filteredDecisions.length}`}
                    </Button>
                  )}
                </div>
              )}
            </div>

            {/* Right 5 cols: Compiled Feedback Loops + Payment Drift + Live Lineage Feed */}
            <div className="min-w-0 space-y-5 lg:col-span-5">
              {data.payment_drift && (data.payment_drift.total > 0 || (data.trends?.points.length ?? 0) > 0) && (
                <PaymentDriftCard drift={data.payment_drift} onOpenCustomer={onOpenCustomer} />
              )}

              {/* Compiled Feedback Loops */}
              <div className="space-y-3">
                <SectionTitle
                  actions={
                    <TextLink onClick={onOpenRules} className="text-xs">
                      Configure rules
                    </TextLink>
                  }
                >
                  Playbook results
                </SectionTitle>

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

                    <div className="grid grid-cols-[1fr_1fr_1fr_auto] gap-2 text-xs">
                      <div>
                        <div className="text-[10px] text-zinc-500">Open</div>
                        <div className="font-mono font-medium tabular-nums text-white">{loop.open_count}</div>
                      </div>
                      <div>
                        <div className="text-[10px] text-zinc-500">Resolved</div>
                        <div className="font-mono font-medium tabular-nums text-white">{loop.resolved_count}</div>
                      </div>
                      <div>
                        <div className="text-[10px] text-zinc-500">Approval</div>
                        <div className="font-mono font-medium tabular-nums text-zinc-200">
                          {(loop.approved_count ?? 0) + (loop.dismissed_count ?? 0) > 0
                            ? `${Math.round(loop.approval_rate * 100)}%`
                            : '—'}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-zinc-500">Verified £</div>
                        <div className="font-mono font-medium tabular-nums text-emerald-300">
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
                  <h2 className="text-sm font-semibold text-white">Recent activity</h2>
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
                            <span className="font-medium text-zinc-200">{ev.title}</span>
                          </div>
                          <div className="ml-3.5 mt-0.5 text-[11px] leading-relaxed text-zinc-500">
                            {ev.detail.replace(/([a-z])_(?=[a-z])/g, '$1 ')}
                            <div>{formatDateTime(ev.timestamp)}</div>
                          </div>
                        </div>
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
