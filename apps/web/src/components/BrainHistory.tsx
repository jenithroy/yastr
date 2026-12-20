import { useState } from 'react';
import { History, TrendingDown } from 'lucide-react';
import { api, ApiError, type CompanyTrendsPayload, type PaymentDriftPayload } from '../lib/api';
import { formatCompactGbp, formatDays, formatShortDate } from '../lib/utils';
import { StatTile, type SparkPoint } from './Sparkline';
import { Button, Card } from './ui';

function moneyDelta(change: { current: { amount: number }; previous: { amount: number } | null } | undefined) {
  if (!change || !change.previous) return null;
  return change.current.amount - change.previous.amount;
}

/** Company trend tiles (Phase B3). Credit tiles disappear for roles whose payload omits credit_used. */
export function TrendsCard({
  trends,
  canRebuild,
  onRebuilt,
}: {
  trends: CompanyTrendsPayload;
  canRebuild: boolean;
  onRebuilt: () => void;
}) {
  const [rebuilding, setRebuilding] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const pts = trends.points;
  const change = trends.change_30d;
  const deltaLabel = trends.compared_to ? `vs ${formatShortDate(trends.compared_to)}` : 'vs 30 days ago';

  const series = (pick: (p: CompanyTrendsPayload['points'][number]) => number | null): SparkPoint[] =>
    pts.map((p) => ({ date: p.date, value: pick(p) }));

  async function handleRebuild() {
    setRebuilding(true);
    setMessage(null);
    try {
      const res = await api.rebuildCustomerHistory();
      setMessage(
        `Rebuilt history for ${res.data.customers} customers (${res.data.backfill_rows} weekly points from the ledger).`,
      );
      onRebuilt();
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : 'Failed to rebuild history');
    } finally {
      setRebuilding(false);
    }
  }

  const showCredit = Boolean(change?.credit_used) && pts.every((p) => p.credit_used !== undefined);

  return (
    <Card className="space-y-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <History className="h-4 w-4 text-slate-500" />
          <h2 className="text-sm font-semibold text-slate-900">Trends (last 6 months)</h2>
          {trends.latest_date && (
            <span className="text-[11px] text-slate-400">as of {formatShortDate(trends.latest_date)}</span>
          )}
        </div>
        {canRebuild && (
          <Button variant="outline" size="sm" disabled={rebuilding} onClick={() => void handleRebuild()}>
            {rebuilding ? 'Rebuilding...' : 'Rebuild from ledger'}
          </Button>
        )}
      </div>
      {message && <div className="text-[11px] text-slate-600">{message}</div>}

      {pts.length === 0 || !change ? (
        <p className="text-xs text-slate-400">
          No history yet. Snapshots are written automatically after the next ledger change
          {canRebuild ? ', or rebuild them now from the dated ledger' : ''}.
        </p>
      ) : (
        <div className={`grid grid-cols-1 gap-3 sm:grid-cols-2 ${showCredit ? 'lg:grid-cols-4' : 'lg:grid-cols-3'}`}>
          <StatTile
            label="Revenue, trailing 12 months"
            value={formatCompactGbp(change.revenue_12m.current.amount)}
            delta={moneyDelta(change.revenue_12m)}
            deltaLabel={deltaLabel}
            upIsGood
            formatDelta={formatCompactGbp}
            trend={series((p) => p.revenue_12m.amount)}
            formatTrend={formatCompactGbp}
          />
          {showCredit && change.credit_used && (
            <StatTile
              label="Credit used"
              value={formatCompactGbp(change.credit_used.current.amount)}
              delta={moneyDelta(change.credit_used)}
              deltaLabel={deltaLabel}
              upIsGood={false}
              formatDelta={formatCompactGbp}
              trend={series((p) => p.credit_used?.amount ?? null)}
              formatTrend={formatCompactGbp}
            />
          )}
          <StatTile
            label="Overdue balance"
            value={formatCompactGbp(change.overdue_balance.current.amount)}
            delta={moneyDelta(change.overdue_balance)}
            deltaLabel={deltaLabel}
            upIsGood={false}
            formatDelta={formatCompactGbp}
            trend={series((p) => p.overdue_balance.amount)}
            formatTrend={formatCompactGbp}
          />
          <StatTile
            label="Average days late"
            value={change.days_late_avg.current === null ? '—' : formatDays(change.days_late_avg.current)}
            delta={
              change.days_late_avg.current !== null && change.days_late_avg.previous !== null
                ? Math.round((change.days_late_avg.current - change.days_late_avg.previous) * 10) / 10
                : null
            }
            deltaLabel={deltaLabel}
            upIsGood={false}
            formatDelta={formatDays}
            trend={series((p) => p.days_late_avg)}
            formatTrend={formatDays}
          />
        </div>
      )}
    </Card>
  );
}

/** Customers paying clearly later than their own usual pattern (Phase B3 early warning). */
export function PaymentDriftCard({
  drift,
  onOpenCustomer,
}: {
  drift: PaymentDriftPayload;
  onOpenCustomer: (customerId: string) => void;
}) {
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
          <TrendingDown className="h-4 w-4 text-amber-600" />
          Payment Drift
        </h2>
        <span className="text-[11px] text-slate-500">
          {drift.total} customer{drift.total === 1 ? '' : 's'}
          {drift.credit_used ? ` · ${formatCompactGbp(drift.credit_used.amount)} exposed` : ''}
        </span>
      </div>
      <Card className="divide-y divide-slate-100 p-0">
        {drift.items.length === 0 ? (
          <p className="px-4 py-3 text-xs text-slate-400">
            No customer is paying clearly later than their usual pattern.
          </p>
        ) : (
          drift.items.map((d) => (
            <button
              key={d.customer_id}
              type="button"
              onClick={() => onOpenCustomer(d.customer_id)}
              className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-2.5 text-left hover:bg-slate-50"
            >
              <div className="min-w-0">
                <div className="truncate text-xs font-semibold text-slate-900">{d.customer_name}</div>
                <div className="text-[11px] text-slate-500">
                  Usually {formatDays(d.days_late_baseline)} late → recently {formatDays(d.days_late_recent)}
                </div>
              </div>
              <div className="shrink-0 text-right">
                <div className="text-xs font-semibold text-rose-700">▲ +{formatDays(d.increase_days)}</div>
                <div className="font-mono text-[10px] text-slate-400">
                  {d.credit_used ? formatCompactGbp(d.credit_used.amount) : d.rep_code}
                </div>
              </div>
            </button>
          ))
        )}
      </Card>
    </div>
  );
}
