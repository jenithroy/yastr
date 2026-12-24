import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { BarChart3 } from 'lucide-react';
import { api, ApiError, type RecoveryAnalyticsPayload } from '../lib/api';
import { fillMissingWeeks } from '../lib/dates';
import { playbookLabel } from '../lib/playbooks';
import { formatMoney, formatShortDate } from '../lib/utils';
import {
  Banner,
  Card,
  EmptyState,
  PageHeader,
  RefreshButton,
  SectionTitle,
  Skeleton,
} from '../components/ui';

type BreakdownRow = Omit<RecoveryAnalyticsPayload['by_rep'][number], 'rep_code'>;

function Kpi({ label, value, note, tone }: { label: string; value: ReactNode; note: ReactNode; tone?: string }) {
  return (
    <Card className="min-w-0 p-5">
      <div className="text-xs text-zinc-400">{label}</div>
      <div className={`mt-2 truncate font-mono text-xl font-semibold tabular-nums sm:text-2xl ${tone ?? 'text-white'}`}>
        {value}
      </div>
      <div className="mt-1.5 text-[11px] text-zinc-500">{note}</div>
    </Card>
  );
}

function Breakdown({
  title,
  heading,
  empty,
  rows,
}: {
  title: string;
  heading: string;
  empty: string;
  rows: Array<{ key: string; name: ReactNode; row: BreakdownRow }>;
}) {
  return (
    <Card className="min-w-0 overflow-hidden">
      <SectionTitle className="px-5 pb-3 pt-5">{title}</SectionTitle>
      {rows.length === 0 ? (
        <p className="px-5 pb-5 text-xs text-zinc-500">{empty}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="yastr-table yastr-table-flush">
            <thead>
              <tr>
                <th>{heading}</th>
                <th className="text-right!">Actions</th>
                <th className="hidden text-right! sm:table-cell">Resolved</th>
                <th className="text-right!">Open</th>
                <th className="text-right!">Recovered</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ key, name, row }) => (
                <tr key={key}>
                  <td className="text-white!">{name}</td>
                  <td className="yastr-table-num">{row.actions_total}</td>
                  <td className="yastr-table-num hidden sm:table-cell">{row.resolved_count}</td>
                  <td className="yastr-table-num">{formatMoney(row.open_impact)}</td>
                  <td className="yastr-table-num">
                    <span className={row.recovered.amount > 0 ? 'font-medium text-emerald-300' : 'text-zinc-500'}>
                      {formatMoney(row.recovered)}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

export function AnalyticsPage() {
  const [data, setData] = useState<RecoveryAnalyticsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getRecoveryAnalytics();
      setData(res.data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load recovery analytics');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const weeks = data ? fillMissingWeeks(data.by_week) : [];
  const maxWeek = Math.max(0, ...weeks.map((w) => w.row?.recovered.amount ?? 0));
  const decisions = data ? data.totals.approved_count + data.totals.dismissed_count : 0;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Recovery Analytics"
        subtitle="Money recovered and still open, limited to what your role can see."
        actions={<RefreshButton loading={loading} onClick={() => void load()} />}
      />

      {error && <Banner tone="error">{error}</Banner>}

      {!data ? (
        loading && (
          <div className="space-y-5" role="status" aria-label="Loading analytics">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:gap-5 xl:grid-cols-4">
              {[0, 1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-28 rounded-2xl" />
              ))}
            </div>
            <Skeleton className="h-64 rounded-2xl" />
          </div>
        )
      ) : (
        <>
          <div className="yastr-stagger grid grid-cols-1 gap-3 sm:grid-cols-2 lg:gap-5 xl:grid-cols-4">
            <Kpi
              label="Verified £ recovered"
              value={formatMoney(data.totals.total_recovered)}
              tone="text-emerald-300"
              note={`${data.totals.resolved_count} resolved action${data.totals.resolved_count === 1 ? '' : 's'}`}
            />
            <Kpi
              label="Open £ at stake"
              value={formatMoney(data.totals.open_impact)}
              note={`${data.totals.actions_total} actions tracked in total`}
            />
            <Kpi
              label="Approval rate"
              value={decisions > 0 ? `${Math.round(data.totals.approval_rate * 100)}%` : '—'}
              note={
                decisions > 0
                  ? `${data.totals.approved_count} approved, ${data.totals.dismissed_count} dismissed`
                  : 'No decisions yet'
              }
            />
            <Kpi
              label="Playbooks with actions"
              value={data.by_playbook.length}
              note={`Across ${data.by_rep.length} rep${data.by_rep.length === 1 ? '' : 's'}`}
            />
          </div>

          <Card className="p-5">
            <SectionTitle hint="Payments and reorders confirmed by a later sync, by week starting.">
              Weekly recovery
            </SectionTitle>
            {weeks.length === 0 ? (
              <EmptyState icon={BarChart3} title="Nothing recovered yet" className="pb-4">
                Weeks appear here once a chased invoice is paid or a dormant account reorders.
              </EmptyState>
            ) : (
              <div className="mt-4 space-y-2.5">
                {weeks.map(({ week_start, row }) => (
                  <div
                    key={week_start}
                    className="grid grid-cols-[4.5rem_1fr_6.5rem] items-center gap-3 text-xs sm:grid-cols-[6rem_1fr_7rem]"
                  >
                    <span className="text-zinc-400">{formatShortDate(week_start)}</span>
                    <div className="h-2.5 overflow-hidden rounded-full bg-white/[0.05]">
                      {row && row.recovered.amount > 0 && (
                        <div
                          className="yastr-bar-grow h-full min-w-[3px] rounded-full bg-emerald-400"
                          style={{ width: `${(row.recovered.amount / maxWeek) * 100}%` }}
                        />
                      )}
                    </div>
                    <span
                      className={
                        row
                          ? 'text-right font-mono font-medium tabular-nums text-white'
                          : 'text-right text-[11px] text-zinc-500'
                      }
                    >
                      {row ? formatMoney(row.recovered) : 'None'}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </Card>

          <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-2">
            <Breakdown
              title="By playbook"
              heading="Playbook"
              empty="No playbook actions yet."
              rows={data.by_playbook.map((row) => ({ key: row.playbook, name: playbookLabel(row.playbook), row }))}
            />
            <Breakdown
              title="By rep"
              heading="Rep"
              empty="No rep activity yet."
              rows={data.by_rep.map((row) => ({
                key: row.rep_code,
                name: <span className="font-mono">{row.rep_code}</span>,
                row,
              }))}
            />
          </div>
        </>
      )}
    </div>
  );
}
