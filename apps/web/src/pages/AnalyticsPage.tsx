import { useCallback, useEffect, useState } from 'react';
import { BarChart3, CheckCircle2, PoundSterling, RefreshCw, TrendingUp } from 'lucide-react';
import { api, ApiError, type RecoveryAnalyticsPayload } from '../lib/api';
import { formatMoney } from '../lib/utils';
import { Badge, Button, Card } from '../components/ui';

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

  const maxWeekRecovered = Math.max(
    1,
    ...(data?.by_week.map((w) => w.recovered.amount) ?? [0]),
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-semibold text-slate-900">Recovery Analytics</h1>
          <p className="text-xs text-slate-500">
            Verified £ recovered, open pipeline impact, and approval telemetry scoped to your role.
          </p>
        </div>
        <Button variant="outline" size="sm" disabled={loading} onClick={() => void load()}>
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </Button>
      </div>

      {error && (
        <div className="rounded-md border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700">
          {error}
        </div>
      )}

      {loading || !data ? (
        <Card className="p-8 text-center text-xs text-slate-500">Loading recovery analytics...</Card>
      ) : (
        <>
          {/* KPI Summary */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Card className="p-4">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>Verified £ Recovered</span>
                <PoundSterling className="h-4 w-4 text-emerald-600" />
              </div>
              <div className="mt-2 text-2xl font-semibold tracking-tight text-emerald-700">
                {formatMoney(data.totals.total_recovered)}
              </div>
              <div className="mt-1 text-[11px] text-slate-400">
                {data.totals.resolved_count} resolved actions
              </div>
            </Card>

            <Card className="p-4">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>Open Queue Impact</span>
                <TrendingUp className="h-4 w-4 text-slate-500" />
              </div>
              <div className="mt-2 text-2xl font-semibold tracking-tight text-slate-900">
                {formatMoney(data.totals.open_impact)}
              </div>
              <div className="mt-1 text-[11px] text-slate-400">
                {data.totals.actions_total} total tracked actions
              </div>
            </Card>

            <Card className="p-4">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>Approval Rate</span>
                <CheckCircle2 className="h-4 w-4 text-slate-500" />
              </div>
              <div className="mt-2 text-2xl font-semibold tracking-tight text-slate-900">
                {Math.round(data.totals.approval_rate * 100)}%
              </div>
              <div className="mt-1 text-[11px] text-slate-400">
                {data.totals.approved_count} approved · {data.totals.dismissed_count} dismissed
              </div>
            </Card>

            <Card className="p-4">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>Active Playbooks</span>
                <BarChart3 className="h-4 w-4 text-slate-500" />
              </div>
              <div className="mt-2 text-2xl font-semibold tracking-tight text-slate-900">
                {data.by_playbook.length}
              </div>
              <div className="mt-1 text-[11px] text-slate-400">
                {data.by_rep.length} rep territories tracked
              </div>
            </Card>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* By Playbook */}
            <Card className="p-5 space-y-3">
              <h2 className="text-sm font-semibold text-slate-900">Performance by Playbook</h2>
              {data.by_playbook.length === 0 ? (
                <p className="text-xs text-slate-400">No playbook actions recorded yet.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 text-[11px] uppercase text-slate-400">
                      <tr>
                        <th className="py-2 pr-3 font-medium">Playbook</th>
                        <th className="py-2 px-2 font-medium text-right">Actions</th>
                        <th className="py-2 px-2 font-medium text-right">Resolved</th>
                        <th className="py-2 px-2 font-medium text-right">Open £</th>
                        <th className="py-2 pl-2 font-medium text-right">Recovered £</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {data.by_playbook.map((row) => (
                        <tr key={row.playbook}>
                          <td className="py-2.5 pr-3 font-mono text-slate-800">{row.playbook}</td>
                          <td className="py-2.5 px-2 text-right text-slate-600">{row.actions_total}</td>
                          <td className="py-2.5 px-2 text-right text-slate-600">{row.resolved_count}</td>
                          <td className="py-2.5 px-2 text-right text-slate-700">
                            {formatMoney(row.open_impact)}
                          </td>
                          <td className="py-2.5 pl-2 text-right font-semibold text-emerald-700">
                            {formatMoney(row.recovered)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>

            {/* By Rep */}
            <Card className="p-5 space-y-3">
              <h2 className="text-sm font-semibold text-slate-900">Performance by Rep</h2>
              {data.by_rep.length === 0 ? (
                <p className="text-xs text-slate-400">No rep activity recorded yet.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 text-[11px] uppercase text-slate-400">
                      <tr>
                        <th className="py-2 pr-3 font-medium">Rep Code</th>
                        <th className="py-2 px-2 font-medium text-right">Actions</th>
                        <th className="py-2 px-2 font-medium text-right">Resolved</th>
                        <th className="py-2 px-2 font-medium text-right">Open £</th>
                        <th className="py-2 pl-2 font-medium text-right">Recovered £</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {data.by_rep.map((row) => (
                        <tr key={row.rep_code}>
                          <td className="py-2.5 pr-3">
                            <Badge variant="muted">{row.rep_code}</Badge>
                          </td>
                          <td className="py-2.5 px-2 text-right text-slate-600">{row.actions_total}</td>
                          <td className="py-2.5 px-2 text-right text-slate-600">{row.resolved_count}</td>
                          <td className="py-2.5 px-2 text-right text-slate-700">
                            {formatMoney(row.open_impact)}
                          </td>
                          <td className="py-2.5 pl-2 text-right font-semibold text-emerald-700">
                            {formatMoney(row.recovered)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          </div>

          {/* Weekly Recovery Bars */}
          <Card className="p-5 space-y-3">
            <h2 className="text-sm font-semibold text-slate-900">Weekly Verified Recovery</h2>
            {data.by_week.length === 0 ? (
              <p className="text-xs text-slate-400">
                No verified outcomes recorded yet. Record payments or reorders against chased accounts to populate weekly trends.
              </p>
            ) : (
              <div className="space-y-2.5">
                {data.by_week.map((w) => {
                  const pct = Math.max(4, Math.round((w.recovered.amount / maxWeekRecovered) * 100));
                  return (
                    <div key={w.week_start} className="grid grid-cols-[110px_1fr_110px] items-center gap-3 text-xs">
                      <span className="font-mono text-slate-600">{w.week_start}</span>
                      <div className="h-3 w-full overflow-hidden rounded-full bg-slate-100">
                        <div
                          className="h-full rounded-full bg-emerald-600 transition-all"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <span className="text-right font-semibold text-slate-900">
                        {formatMoney(w.recovered)}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
