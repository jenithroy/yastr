import { useEffect, useState } from 'react';
import { Code2, ShieldCheck } from 'lucide-react';
import { api, ApiError, type CrmRulesPayload } from '../lib/api';
import { formatDateTime, formatMoney } from '../lib/utils';
import { Badge, Card } from '../components/ui';

export function RulesPage() {
  const [data, setData] = useState<CrmRulesPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .getCrmRules()
      .then((res) => setData(res.data))
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Failed to load rules'))
      .finally(() => setLoading(false));
  }, []);

  if (loading) {
    return <Card className="p-8 text-center text-xs text-slate-500">Loading compiled rules...</Card>;
  }

  if (error || !data) {
    return (
      <div className="rounded-md border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700">
        {error ?? 'Unable to load rules'}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-semibold text-slate-900">Compiled Playbook Rules</h1>
          <p className="text-xs text-slate-500">
            Deterministic rules compiling synced ERP snapshots and native yastr records into governed Inbox actions.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant="info">Schema v{data.schema_version}</Badge>
          {data.last_sync_run && (
            <Badge variant={data.last_sync_run.status === 'succeeded' ? 'success' : 'high'}>
              Last sync: {data.last_sync_run.run_id}
            </Badge>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {data.rules.map((rule) => (
          <Card key={rule.id} className="p-5 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <Code2 className="h-4 w-4 text-slate-500" />
                  <h2 className="text-sm font-semibold text-slate-900">{rule.name}</h2>
                </div>
                <div className="mt-1 font-mono text-[11px] text-slate-500">
                  {rule.id} · {rule.version}
                </div>
              </div>
              <Badge variant="success">Active</Badge>
            </div>

            <div className="rounded-md border border-slate-200 bg-slate-50 p-3 font-mono text-[11px] text-slate-700">
              {rule.trigger}
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
              <ShieldCheck className="h-3.5 w-3.5 text-slate-400" />
              <span>Approvers:</span>
              {rule.approvers.map((r) => (
                <Badge key={r} variant="muted">
                  {r}
                </Badge>
              ))}
            </div>

            <div className="grid grid-cols-3 gap-2 border-t border-slate-100 pt-3 text-xs">
              <div>
                <div className="text-[11px] text-slate-400">Open Queue</div>
                <div className="font-semibold text-slate-900">{rule.stats.open}</div>
              </div>
              <div>
                <div className="text-[11px] text-slate-400">Executed</div>
                <div className="font-semibold text-slate-900">{rule.stats.completed}</div>
              </div>
              <div>
                <div className="text-[11px] text-slate-400">Verified £</div>
                <div className="font-semibold text-emerald-700">
                  {formatMoney(rule.stats.recovered)}
                </div>
              </div>
            </div>
          </Card>
        ))}
      </div>

      {data.last_sync_run?.finished_at && (
        <p className="text-[11px] text-slate-400">
          Last ERP batch sync completed {formatDateTime(data.last_sync_run.finished_at)}. Scheduled actions auto-dispatch every 15 minutes via Cloudflare Cron Trigger.
        </p>
      )}
    </div>
  );
}
