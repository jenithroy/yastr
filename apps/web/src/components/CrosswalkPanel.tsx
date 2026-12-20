import { useCallback, useEffect, useState } from 'react';
import { GitMerge, KeyRound, RefreshCw, ShieldAlert, ShieldCheck, ShieldQuestion } from 'lucide-react';
import { api, ApiError, type CrosswalkPayload, type CrosswalkRekeySummary } from '../lib/api';
import { formatDateTime } from '../lib/utils';
import { Badge, Button, Card, Input } from './ui';

export function CrosswalkPanel({ canManage, canOverride = false }: { canManage: boolean; canOverride?: boolean }) {
  const [data, setData] = useState<CrosswalkPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);
  const [merging, setMerging] = useState(false);
  const [fromId, setFromId] = useState('');
  const [toId, setToId] = useState('');
  const [reason, setReason] = useState('');
  const [banner, setBanner] = useState<string | null>(null);
  const [overrideReason, setOverrideReason] = useState('');
  const [overriding, setOverriding] = useState(false);
  const [rekeying, setRekeying] = useState(false);
  const [rekeyPreview, setRekeyPreview] = useState<CrosswalkRekeySummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!canManage) {
      setLoading(false);
      return;
    }
    setError(null);
    try {
      const res = await api.getCrosswalk();
      setData(res.data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load crosswalk');
    } finally {
      setLoading(false);
    }
  }, [canManage]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!canManage) return null;

  async function handleRunDq() {
    setChecking(true);
    setBanner(null);
    setError(null);
    try {
      const res = await api.runDqCheck();
      await load();
      if (res.data.passed) {
        setBanner(
          res.data.waived_gates.length > 0
            ? `DQ gates passed with owner override: ${res.data.waived_gates.join(', ')} waived. Playbook compilation is unblocked.`
            : `DQ circuit breakers passed (${res.data.checks.length}/${res.data.checks.length}). Playbook compilation is unblocked.`,
        );
      } else {
        setError(`DQ circuit breaker TRIPPED: ${res.data.failed_gates.join(', ')}. Action generation is frozen until resolved.`);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to run DQ checks');
    } finally {
      setChecking(false);
    }
  }

  async function handleOverride(e: React.FormEvent) {
    e.preventDefault();
    setOverriding(true);
    setBanner(null);
    setError(null);
    try {
      const res = await api.applyDqOverride(overrideReason.trim());
      setOverrideReason('');
      await load();
      setBanner(
        `Override applied until ${formatDateTime(res.data.expires_at)}. Action generation is unfrozen; runs no worse than the accepted values will be recorded as waived.`,
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to apply override');
    } finally {
      setOverriding(false);
    }
  }

  async function handleRevoke(id: string) {
    setBanner(null);
    setError(null);
    try {
      const res = await api.revokeDqOverride(id);
      await load();
      setBanner(
        res.data.frozen
          ? 'Override revoked. The latest run had tripped, so action generation is frozen again.'
          : 'Override revoked.',
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to revoke override');
    }
  }

  async function handleRekey(dryRun: boolean) {
    setRekeying(true);
    setBanner(null);
    setError(null);
    try {
      const res = await api.rekeyCrosswalk(dryRun);
      if (dryRun) {
        setRekeyPreview(res.data);
      } else {
        setRekeyPreview(null);
        await load();
        setBanner(
          `Re-keyed ${res.data.rekeyed} legacy match key(s)${res.data.unresolved.length > 0 ? `; ${res.data.unresolved.length} could not be resolved (no name on record)` : ''}. Golden IDs are unchanged.`,
        );
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to re-key crosswalk');
    } finally {
      setRekeying(false);
    }
  }

  async function handleMerge(e: React.FormEvent) {
    e.preventDefault();
    setMerging(true);
    setBanner(null);
    setError(null);
    try {
      const res = await api.mergeEntities({
        from_golden_id: fromId.trim(),
        to_golden_id: toId.trim(),
        reason: reason.trim(),
      });
      setFromId('');
      setToId('');
      setReason('');
      await load();
      setBanner(
        `Merged ${res.data.from_golden_id} → ${res.data.to_golden_id} (redirect ${res.data.redirect_id}; historical outcomes preserved).`,
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to merge entities');
    } finally {
      setMerging(false);
    }
  }

  const isTripped = Boolean(data?.dq_status.frozen);
  const activeOverride = data?.dq_status.override ?? null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Identity Crosswalk &amp; DQ Circuit Breakers
          </h2>
          <p className="text-xs text-slate-500">
            SPEC 03 — Immutable golden IDs, explicit merge redirects, and data-quality gates that freeze action generation on corrupt syncs.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {data && (
            <Badge variant={isTripped ? 'high' : activeOverride ? 'medium' : 'success'}>
              {isTripped ? 'Circuit Breaker Tripped' : activeOverride ? 'Overridden by owner' : `DQ Status: ${data.dq_status.status}`}
            </Badge>
          )}
          <Button variant="outline" size="sm" disabled={checking} onClick={() => void handleRunDq()}>
            <RefreshCw className={`h-3.5 w-3.5 ${checking ? 'animate-spin' : ''}`} />
            {checking ? 'Checking...' : 'Run DQ Gates'}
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
        <Card className="p-6 text-center text-xs text-slate-500">Loading crosswalk &amp; DQ gates...</Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {/* DQ Gates Card */}
          <Card className="p-5 space-y-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              {isTripped ? (
                <ShieldAlert className="h-4 w-4 text-rose-600" />
              ) : activeOverride ? (
                <ShieldQuestion className="h-4 w-4 text-amber-600" />
              ) : (
                <ShieldCheck className="h-4 w-4 text-emerald-600" />
              )}
              Data-Quality Circuit Breakers
            </div>
            {data.dq_status.error_message && (
              <div
                className={`rounded border px-3 py-2 text-xs ${
                  isTripped ? 'border-rose-200 bg-rose-50 text-rose-700' : 'border-amber-200 bg-amber-50 text-amber-800'
                }`}
              >
                {data.dq_status.error_message}
              </div>
            )}
            {activeOverride && (
              <div className="flex flex-wrap items-start justify-between gap-2 rounded border border-amber-200 bg-amber-50/60 px-3 py-2 text-xs text-amber-900">
                <div className="min-w-0">
                  <div className="font-medium">
                    Owner override active until {formatDateTime(activeOverride.expires_at)}
                  </div>
                  <div className="text-amber-800">
                    {activeOverride.reason} · accepted{' '}
                    {Object.entries(activeOverride.accepted)
                      .map(([k, v]) => `${k} ≤ ${v}`)
                      .join(', ')}
                  </div>
                </div>
                {canOverride && (
                  <button
                    type="button"
                    className="font-medium underline cursor-pointer"
                    onClick={() => void handleRevoke(activeOverride.id)}
                  >
                    Revoke
                  </button>
                )}
              </div>
            )}
            {isTripped && canOverride && (
              <form onSubmit={(e) => void handleOverride(e)} className="space-y-1.5 rounded border border-slate-200 p-2.5">
                <div className="text-[11px] text-slate-500">
                  Checked the data and it is genuinely correct (e.g. a deliberate bulk clean-up)? Accept the current
                  values to unfreeze. This is audited and expires after {data.dq_status.thresholds.override_ttl_days} day(s).
                </div>
                <div className="flex gap-2">
                  <Input
                    required
                    minLength={10}
                    placeholder="Why is this safe? (min 10 characters)"
                    value={overrideReason}
                    onChange={(e) => setOverrideReason(e.target.value)}
                  />
                  <Button type="submit" size="sm" variant="outline" disabled={overriding}>
                    {overriding ? 'Applying...' : 'Override'}
                  </Button>
                </div>
              </form>
            )}
            {data.dq_status.checks.length === 0 ? (
              <p className="text-xs text-slate-400">
                No DQ gate checks recorded yet. Click &ldquo;Run DQ Gates&rdquo; to evaluate the ledger.
              </p>
            ) : (
              <div className="space-y-2">
                {data.dq_status.checks.map((chk) => (
                  <div
                    key={chk.check_name}
                    className="flex items-center justify-between rounded-md border border-slate-200 px-3 py-2 text-xs"
                  >
                    <span className="font-mono text-slate-800">{chk.check_name}</span>
                    <Badge variant={chk.passed ? 'success' : chk.waived ? 'medium' : 'high'}>
                      {chk.actual_value} ({chk.threshold}){chk.waived ? ' · waived' : ''}
                    </Badge>
                  </div>
                ))}
              </div>
            )}
            {data.dq_status.checked_at && (
              <p className="text-[11px] text-slate-400">
                Last evaluated: {formatDateTime(data.dq_status.checked_at)} ({data.dq_status.latest_run_id})
              </p>
            )}
          </Card>

          {/* Entity Merge / Redirects Card */}
          <Card className="p-5 space-y-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <GitMerge className="h-4 w-4 text-slate-500" />
              Merge Duplicate Golden IDs
            </div>
            <form onSubmit={(e) => void handleMerge(e)} className="space-y-2.5">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <Input
                  required
                  placeholder="From golden_id (duplicate)"
                  value={fromId}
                  onChange={(e) => setFromId(e.target.value)}
                />
                <Input
                  required
                  placeholder="To golden_id (canonical)"
                  value={toId}
                  onChange={(e) => setToId(e.target.value)}
                />
              </div>
              <div className="flex gap-2">
                <Input
                  required
                  placeholder="Merge reason (e.g. Same company in Sage and Xero)"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
                <Button type="submit" size="sm" disabled={merging}>
                  {merging ? 'Merging...' : 'Merge'}
                </Button>
              </div>
            </form>

            {data.duplicate_candidates.length > 0 && (
              <div className="space-y-1.5 border-t border-slate-100 pt-2.5">
                <div className="text-[11px] font-medium uppercase tracking-wider text-amber-700">
                  Duplicate Candidates ({data.duplicate_candidates.length})
                </div>
                {data.duplicate_candidates.slice(0, 6).map((grp) => (
                  <div
                    key={grp.customers.map((c) => c.id).join('|')}
                    className="flex flex-wrap items-center justify-between gap-2 rounded border border-amber-200 bg-amber-50/50 px-2.5 py-1.5 text-[11px]"
                  >
                    <span className="min-w-0 flex-1 truncate font-mono text-amber-900" title={grp.reasons.join(' · ')}>
                      <span className="mr-1.5 rounded bg-amber-100 px-1 py-px text-[10px] font-semibold">
                        {Math.round(grp.score * 100)}%
                      </span>
                      {grp.customers.map((c) => `${c.name} (${c.id.slice(0, 10)})`).join(' ↔ ')}
                      <span className="ml-1.5 text-amber-700/80">· {grp.reasons.join(' · ')}</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setFromId(grp.customers[1]!.id);
                        setToId(grp.customers[0]!.id);
                        setReason(`Duplicate match (${Math.round(grp.score * 100)}%): ${grp.reasons.join(', ')}`);
                      }}
                      className="font-medium text-amber-900 underline cursor-pointer"
                    >
                      Prefill merge
                    </button>
                  </div>
                ))}
              </div>
            )}

            {data.redirects.length > 0 && (
              <div className="space-y-1 border-t border-slate-100 pt-2.5">
                <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
                  Recorded Redirects ({data.redirects.length})
                </div>
                {data.redirects.slice(0, 4).map((r) => (
                  <div key={r.id} className="font-mono text-[10px] text-slate-600 truncate">
                    {r.from_golden_id.slice(0, 14)} → {r.to_golden_id.slice(0, 14)} · {r.reason}
                  </div>
                ))}
              </div>
            )}
          </Card>

          {/* Minted Crosswalk Mappings */}
          <Card className="p-5 space-y-3 lg:col-span-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900">
                Crosswalk Registry ({data.mappings.length} source mappings)
              </h3>
              <Button variant="outline" size="sm" disabled={rekeying} onClick={() => void handleRekey(true)}>
                <KeyRound className="h-3.5 w-3.5" />
                {rekeying ? 'Scanning...' : 'Check legacy match keys'}
              </Button>
            </div>
            {rekeyPreview && (
              <div className="space-y-1.5 rounded border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
                <div>
                  Scanned {rekeyPreview.scanned} mappings: {rekeyPreview.legacy_rows} use the pre-B2.1 engine key format,{' '}
                  {rekeyPreview.rekeyed} would be re-keyed
                  {rekeyPreview.unresolved.length > 0 ? `, ${rekeyPreview.unresolved.length} have no name on record` : ''}.
                </div>
                {rekeyPreview.samples.slice(0, 3).map((smp) => (
                  <div key={`${smp.golden_id}:${smp.from}`} className="font-mono text-[11px] text-slate-500 truncate">
                    {smp.from} → {smp.to}
                  </div>
                ))}
                <div className="flex gap-3">
                  {rekeyPreview.rekeyed > 0 && (
                    <button
                      type="button"
                      className="font-medium text-slate-900 underline cursor-pointer"
                      disabled={rekeying}
                      onClick={() => void handleRekey(false)}
                    >
                      Apply re-key
                    </button>
                  )}
                  <button type="button" className="text-slate-500 underline cursor-pointer" onClick={() => setRekeyPreview(null)}>
                    Close
                  </button>
                </div>
              </div>
            )}
            {data.mappings.length === 0 ? (
              <p className="text-xs text-slate-400">
                No cross-system identity mappings minted yet. Sync Xero, QuickBooks, or Sage to populate the crosswalk.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 text-[11px] uppercase text-slate-400">
                    <tr>
                      <th className="py-2 pr-3 font-medium">Source System</th>
                      <th className="py-2 px-2 font-medium">Source ID</th>
                      <th className="py-2 px-2 font-medium">Golden ID</th>
                      <th className="py-2 px-2 font-medium">Match Key</th>
                      <th className="py-2 pl-2 font-medium">First Seen</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.mappings.slice(0, 15).map((m) => (
                      <tr key={`${m.source_system}:${m.entity_type}:${m.source_id}`}>
                        <td className="py-2 pr-3">
                          <Badge variant="muted">{m.source_system}</Badge>
                        </td>
                        <td className="py-2 px-2 font-mono text-slate-600">{m.source_id}</td>
                        <td className="py-2 px-2 font-mono font-semibold text-slate-900">{m.golden_id}</td>
                        <td className="py-2 px-2 font-mono text-slate-500">{m.match_key}</td>
                        <td className="py-2 pl-2 font-mono text-[11px] text-slate-400">{m.first_seen_run_id}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}
