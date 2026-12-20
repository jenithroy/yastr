import { useEffect, useState } from 'react';
import { History, TrendingDown } from 'lucide-react';
import { api, ApiError, type CustomerHistoryPayload } from '../lib/api';
import { formatCompactGbp, formatDays, formatShortDate } from '../lib/utils';
import { StatTile, type SparkPoint } from './Sparkline';
import { Card } from './ui';

/**
 * Customer metrics over time (Phase B3): payment-drift banner, trend tiles with 30-day change, and a
 * table view of every point. Credit tiles/columns disappear when the role's payload omits credit_used.
 */
export function AccountHistoryPanel({ customerId, refreshKey }: { customerId: string; refreshKey: unknown }) {
  const [data, setData] = useState<CustomerHistoryPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showTable, setShowTable] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    api
      .getCustomerHistory(customerId)
      .then((res) => {
        if (!cancelled) setData(res.data);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof ApiError ? err.message : 'Failed to load history');
      });
    return () => {
      cancelled = true;
    };
  }, [customerId, refreshKey]);

  if (error) {
    return <Card className="p-4 text-xs text-rose-700">{error}</Card>;
  }
  if (!data) {
    return <Card className="p-4 text-xs text-slate-400">Loading history...</Card>;
  }
  if (!data.available || !data.current) {
    return null;
  }

  const pts = data.points;
  const cur = data.current;
  const prev = data.change_30d;
  const deltaLabel = prev ? `vs ${formatShortDate(prev.compared_to)}` : 'vs 30 days ago';
  const showCredit = cur.credit_used !== undefined;
  const series = (pick: (p: CustomerHistoryPayload['points'][number]) => number | null): SparkPoint[] =>
    pts.map((p) => ({ date: p.date, value: pick(p) }));
  const drift = data.payment_drift;

  return (
    <Card className="space-y-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <History className="h-4 w-4 text-slate-500" />
          <h3 className="text-sm font-semibold text-slate-900">History</h3>
          <span className="text-[11px] text-slate-400">
            {pts.length} point{pts.length === 1 ? '' : 's'} since {formatShortDate(pts[0]?.date)}
          </span>
        </div>
        <button
          type="button"
          className="cursor-pointer text-[11px] text-slate-500 underline underline-offset-2 hover:text-slate-900"
          onClick={() => setShowTable((v) => !v)}
        >
          {showTable ? 'Hide table' : 'Show table'}
        </button>
      </div>

      {drift &&
        (drift.drifting ? (
          <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            <TrendingDown className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <div>
              <span className="font-semibold">Payment drift: </span>
              {drift.reason}. This is an early warning, before invoices go badly overdue.
            </div>
          </div>
        ) : (
          <div className="text-[11px] text-slate-500">Payment pattern: {drift.reason}.</div>
        ))}

      <div className={`grid grid-cols-1 gap-3 sm:grid-cols-2 ${showCredit ? 'xl:grid-cols-4' : 'xl:grid-cols-3'}`}>
        <StatTile
          label="Average days late"
          value={cur.days_late_avg === null ? '—' : formatDays(cur.days_late_avg)}
          delta={
            cur.days_late_avg !== null && prev && prev.days_late_avg !== null
              ? Math.round((cur.days_late_avg - prev.days_late_avg) * 10) / 10
              : null
          }
          deltaLabel={deltaLabel}
          upIsGood={false}
          formatDelta={formatDays}
          trend={series((p) => p.days_late_avg)}
          formatTrend={formatDays}
        />
        <StatTile
          label="Overdue balance"
          value={formatCompactGbp(cur.overdue_balance.amount)}
          delta={prev ? cur.overdue_balance.amount - prev.overdue_balance.amount : null}
          deltaLabel={deltaLabel}
          upIsGood={false}
          formatDelta={formatCompactGbp}
          trend={series((p) => p.overdue_balance.amount)}
          formatTrend={formatCompactGbp}
        />
        {showCredit && cur.credit_used && (
          <StatTile
            label="Credit used"
            value={formatCompactGbp(cur.credit_used.amount)}
            delta={prev?.credit_used ? cur.credit_used.amount - prev.credit_used.amount : null}
            deltaLabel={deltaLabel}
            upIsGood={false}
            formatDelta={formatCompactGbp}
            trend={series((p) => p.credit_used?.amount ?? null)}
            formatTrend={formatCompactGbp}
          />
        )}
        <StatTile
          label="Revenue, trailing 12 months"
          value={formatCompactGbp(cur.revenue_12m.amount)}
          delta={prev ? cur.revenue_12m.amount - prev.revenue_12m.amount : null}
          deltaLabel={deltaLabel}
          upIsGood
          formatDelta={formatCompactGbp}
          trend={series((p) => p.revenue_12m.amount)}
          formatTrend={formatCompactGbp}
        />
      </div>

      <div className="text-[11px] text-slate-500">
        {cur.days_since_last_order === null
          ? 'No purchases recorded yet.'
          : `Last ${cur.purchase_source === 'orders' ? 'order' : 'invoice'} ${cur.days_since_last_order} days ago${
              cur.order_gap_median !== null ? ` · usually every ${formatDays(cur.order_gap_median)}` : ''
            }.`}
      </div>

      {showTable && (
        <div className="max-h-64 overflow-auto">
          <table className="w-full text-left text-[11px]">
            <thead className="sticky top-0 border-b border-slate-200 bg-white text-slate-400">
              <tr>
                <th className="py-1.5 pr-2 font-medium">Date</th>
                <th className="px-2 py-1.5 font-medium">Source</th>
                <th className="px-2 py-1.5 font-medium">Days late</th>
                <th className="px-2 py-1.5 font-medium">Overdue</th>
                {showCredit && <th className="px-2 py-1.5 font-medium">Credit used</th>}
                <th className="px-2 py-1.5 font-medium">Revenue 12m</th>
                <th className="py-1.5 pl-2 font-medium">Since last purchase</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700">
              {[...pts].reverse().map((p) => (
                <tr key={p.date}>
                  <td className="py-1.5 pr-2">{formatShortDate(p.date)}</td>
                  <td className="px-2 py-1.5 text-slate-400">{p.source}</td>
                  <td className="px-2 py-1.5">
                    {p.days_late_avg === null ? '—' : formatDays(p.days_late_avg)}
                    {p.payment_drift ? ' · drift' : ''}
                  </td>
                  <td className="px-2 py-1.5">{formatCompactGbp(p.overdue_balance.amount)}</td>
                  {showCredit && <td className="px-2 py-1.5">{p.credit_used ? formatCompactGbp(p.credit_used.amount) : '—'}</td>}
                  <td className="px-2 py-1.5">{formatCompactGbp(p.revenue_12m.amount)}</td>
                  <td className="py-1.5 pl-2">{p.days_since_last_order === null ? '—' : `${p.days_since_last_order} days`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
