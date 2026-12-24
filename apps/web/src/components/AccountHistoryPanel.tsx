import { useEffect, useState } from 'react';
import { History, TrendingDown } from 'lucide-react';
import { api, ApiError, type CustomerHistoryPayload } from '../lib/api';
import { formatCompactGbp, formatDays, formatShortDate } from '../lib/utils';
import { StatTile, type SparkPoint } from './Sparkline';
import { Banner, Card, Reveal, SectionTitle, Skeleton, TextLink } from './ui';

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
    return <Banner tone="error">{error}</Banner>;
  }
  if (!data) {
    return (
      <Card className="space-y-4 p-5" role="status" aria-label="Loading history">
        <Skeleton className="h-4 w-40" />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-32" />
          ))}
        </div>
      </Card>
    );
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
    <Card className="space-y-4 p-5">
      <SectionTitle
        icon={History}
        hint={`${pts.length} snapshot${pts.length === 1 ? '' : 's'} since ${formatShortDate(pts[0]?.date)}`}
        actions={
          <TextLink aria-expanded={showTable} className="text-xs" onClick={() => setShowTable((v) => !v)}>
            {showTable ? 'Hide table' : 'Show table'}
          </TextLink>
        }
      >
        History
      </SectionTitle>

      {drift &&
        (drift.drifting ? (
          <Banner tone="warning">
            <span className="inline-flex items-center gap-1 font-semibold">
              <TrendingDown className="h-3.5 w-3.5" />
              Payment drift:
            </span>{' '}
            {drift.reason}. This is an early warning, before invoices go badly overdue.
          </Banner>
        ) : (
          <p className="text-xs text-zinc-400">Payment pattern: {drift.reason}.</p>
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

      <div className="text-xs text-zinc-400">
        {cur.days_since_last_order === null
          ? 'No purchases recorded yet.'
          : `Last ${cur.purchase_source === 'orders' ? 'order' : 'invoice'} ${cur.days_since_last_order} days ago${
              cur.order_gap_median !== null ? ` · usually every ${formatDays(cur.order_gap_median)}` : ''
            }.`}
      </div>

      <Reveal open={showTable}>
        <div className="max-h-72 overflow-auto rounded-xl border border-white/[0.07]">
          <table className="yastr-table yastr-table-flush">
            <thead className="sticky top-0 bg-[#12151c]">
              <tr>
                <th>Date</th>
                <th>Source</th>
                <th className="text-right!">Days late</th>
                <th className="text-right!">Overdue</th>
                {showCredit && <th className="text-right!">Credit used</th>}
                <th className="text-right!">Revenue 12m</th>
                <th className="text-right!">Since last purchase</th>
              </tr>
            </thead>
            <tbody>
              {[...pts].reverse().map((p) => (
                <tr key={p.date}>
                  <td className="whitespace-nowrap">{formatShortDate(p.date)}</td>
                  <td>{p.source}</td>
                  <td className="yastr-table-num">
                    {p.days_late_avg === null ? '—' : formatDays(p.days_late_avg)}
                    {p.payment_drift ? ' · drift' : ''}
                  </td>
                  <td className="yastr-table-num">{formatCompactGbp(p.overdue_balance.amount)}</td>
                  {showCredit && (
                    <td className="yastr-table-num">
                      {p.credit_used ? formatCompactGbp(p.credit_used.amount) : '—'}
                    </td>
                  )}
                  <td className="yastr-table-num">{formatCompactGbp(p.revenue_12m.amount)}</td>
                  <td className="yastr-table-num">
                    {p.days_since_last_order === null ? '—' : `${p.days_since_last_order} days`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Reveal>
    </Card>
  );
}
