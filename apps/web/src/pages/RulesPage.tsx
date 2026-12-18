import { useCallback, useEffect, useState } from 'react';
import { Code2, RefreshCw, ShieldCheck } from 'lucide-react';
import { api, ApiError, type CrmRulesPayload } from '../lib/api';
import { formatDateTime, formatMoney } from '../lib/utils';
import { CsvImporter } from '../components/CsvImporter';
import { Badge, Button, Card } from '../components/ui';

export function RulesPage() {
  const [data, setData] = useState<CrmRulesPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [compiling, setCompiling] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadRules = useCallback(async () => {
    setError(null);
    try {
      const res = await api.getCrmRules();
      setData(res.data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load rules');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadRules();
  }, [loadRules]);

  async function handleCompile() {
    setCompiling(true);
    setBanner(null);
    setError(null);
    try {
      const res = await api.compileNativePlaybooks();
      await loadRules();
      setBanner(
        `Compiled native playbooks: ${res.data.overdue_actions_upserted} overdue chases and ${res.data.dormant_actions_upserted} dormant reactivations added to Inbox (${res.data.skipped_disputed} paused for dispute).`,
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to compile playbooks');
    } finally {
      setCompiling(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* CSV Importer */}
      <CsvImporter onImported={() => void loadRules()} />

      {/* Compiled Playbook Rules */}
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="text-lg font-semibold text-slate-900">Compiled Playbook Rules</h1>
            <p className="text-xs text-slate-500">
              Deterministic rules compiling synced ERP snapshots and native yastr/CSV records into governed Inbox actions.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {data && <Badge variant="info">Schema v{data.schema_version}</Badge>}
            {data?.last_sync_run && (
              <Badge variant={data.last_sync_run.status === 'succeeded' ? 'success' : 'high'}>
                Last sync: {data.last_sync_run.run_id}
              </Badge>
            )}
            <Button variant="outline" size="sm" disabled={compiling} onClick={() => void handleCompile()}>
              <RefreshCw className={`h-3.5 w-3.5 ${compiling ? 'animate-spin' : ''}`} />
              {compiling ? 'Compiling...' : 'Re-compile Native Playbooks'}
            </Button>
          </div>
        </div>

        {banner && (
          <div className="rounded-md border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs text-emerald-800">
            {banner}
          </div>
        )}

        {error && (
          <div className="rounded-md border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700">
            {error}
          </div>
        )}

        {loading || !data ? (
          <Card className="p-8 text-center text-xs text-slate-500">Loading compiled rules...</Card>
        ) : (
          <>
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
          </>
        )}
      </div>
    </div>
  );
}
