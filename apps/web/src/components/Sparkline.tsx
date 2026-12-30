import { useId, useMemo, useState } from 'react';
import { useElementWidth } from '../hooks/useElementWidth';
import { formatShortDate } from '../lib/utils';

export interface SparkPoint {
  date: string;
  value: number | null;
}

/**
 * Single-series trend line: 2px de-emphasis line, latest point accented, crosshair + tooltip on
 * hover and keyboard focus (arrow keys move it). Null values break the line instead of reading as 0.
 */
export function Sparkline({
  points,
  format,
  label,
  height = 36,
}: {
  points: SparkPoint[];
  format: (v: number) => string;
  label: string;
  height?: number;
}) {
  const { ref, width } = useElementWidth<HTMLDivElement>(160);
  const [hover, setHover] = useState<number | null>(null);
  const tipId = useId();
  const pad = 4;

  const geometry = useMemo(() => {
    const vals = points.map((p) => p.value).filter((v): v is number => v !== null);
    if (vals.length === 0) return null;
    let min = Math.min(...vals);
    let max = Math.max(...vals);
    if (min === max) {
      min -= 1;
      max += 1;
    }
    const x = (i: number) => (points.length === 1 ? width / 2 : pad + (i * (width - 2 * pad)) / (points.length - 1));
    const y = (v: number) => pad + (1 - (v - min) / (max - min)) * (height - 2 * pad);
    const segments: string[] = [];
    let current = '';
    points.forEach((p, i) => {
      if (p.value === null) {
        if (current) segments.push(current);
        current = '';
        return;
      }
      current += `${current ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`;
    });
    if (current) segments.push(current);
    return { x, y, segments };
  }, [points, width, height]);

  if (!geometry || points.length === 0) {
    return (
      <div ref={ref} className="flex w-full items-center text-[11px] text-zinc-500" style={{ height }}>
        No history yet
      </div>
    );
  }

  const lastIdx = points.map((p) => p.value !== null).lastIndexOf(true);
  const last = points[lastIdx];
  const active = hover !== null ? points[hover] : null;

  function indexFromPointer(clientX: number, rect: DOMRect) {
    const rel = ((clientX - rect.left) / rect.width) * width;
    const i = Math.round(((rel - pad) / (width - 2 * pad)) * (points.length - 1));
    return Math.max(0, Math.min(points.length - 1, i));
  }

  return (
    <div ref={ref} className="relative w-full">
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        tabIndex={0}
        aria-label={`${label}: ${points.length} points, latest ${last?.value !== null && last ? format(last.value!) : 'n/a'}`}
        aria-describedby={active ? tipId : undefined}
        className="yastr-focus block overflow-visible rounded"
        onPointerMove={(e) => setHover(indexFromPointer(e.clientX, e.currentTarget.getBoundingClientRect()))}
        onPointerLeave={() => setHover(null)}
        onFocus={() => setHover(lastIdx)}
        onBlur={() => setHover(null)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') setHover((h) => Math.max(0, (h ?? lastIdx) - 1));
          if (e.key === 'ArrowRight') setHover((h) => Math.min(points.length - 1, (h ?? lastIdx) + 1));
        }}
      >
        {geometry.segments.map((d, i) => (
          <path key={i} d={d} fill="none" stroke="var(--yastr-spark-line)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        ))}
        {hover !== null && (
          <line x1={geometry.x(hover)} x2={geometry.x(hover)} y1={0} y2={height} stroke="var(--yastr-spark-crosshair)" strokeWidth={1} />
        )}
        {active?.value !== null && active && hover !== null && (
          <circle cx={geometry.x(hover)} cy={geometry.y(active.value!)} r={4} fill="var(--yastr-chart-dot)" stroke="var(--yastr-chart-dot-stroke)" strokeWidth={2} />
        )}
        {hover === null && last && last.value !== null && (
          <circle cx={geometry.x(lastIdx)} cy={geometry.y(last.value)} r={4} fill="var(--yastr-chart-dot)" stroke="var(--yastr-chart-dot-stroke)" strokeWidth={2} />
        )}
      </svg>
      {active && hover !== null && (
        <div
          id={tipId}
          role="tooltip"
          className="yastr-glass-solid pointer-events-none absolute -top-8 z-10 whitespace-nowrap rounded-lg px-2 py-0.5 text-[11px] text-zinc-200"
          style={{ left: Math.min(Math.max(geometry.x(hover) - 60, 0), Math.max(0, width - 130)) }}
        >
          <span className="text-zinc-500">{formatShortDate(active.date)}</span>{' '}
          <span className="font-mono font-medium tabular-nums">{active.value === null ? 'n/a' : format(active.value)}</span>
        </div>
      )}
    </div>
  );
}

/**
 * KPI stat tile: label, value, signed delta vs a named period (colour follows whether "up" is good,
 * and the sign/arrow carries direction so it is never colour-alone), optional sparkline.
 */
export function StatTile({
  label,
  value,
  delta,
  deltaLabel,
  upIsGood,
  formatDelta,
  trend,
  formatTrend,
}: {
  label: string;
  value: string;
  delta: number | null;
  deltaLabel: string;
  upIsGood: boolean;
  formatDelta: (v: number) => string;
  trend: SparkPoint[];
  formatTrend: (v: number) => string;
}) {
  const tone =
    delta === null || delta === 0
      ? 'text-zinc-400'
      : (delta > 0) === upIsGood
        ? 'text-emerald-300'
        : 'text-rose-300';
  return (
    <div className="yastr-glass-soft min-w-0 space-y-1.5 rounded-xl p-3.5">
      <div className="text-[11px] text-zinc-400">{label}</div>
      <div className="font-mono text-lg font-semibold tabular-nums text-white">{value}</div>
      <div className={`text-[11px] tabular-nums ${tone}`}>
        {delta === null
          ? `No data ${deltaLabel}`
          : `${delta > 0 ? '▲ +' : delta < 0 ? '▼ −' : ''}${formatDelta(Math.abs(delta))} ${deltaLabel}`}
      </div>
      <Sparkline points={trend} format={formatTrend} label={label} />
    </div>
  );
}
