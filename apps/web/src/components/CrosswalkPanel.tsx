import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { GitMerge, KeyRound, Link2, ShieldAlert, ShieldCheck, ShieldQuestion } from 'lucide-react';
import { api, ApiError, type CrosswalkPayload, type CrosswalkRekeySummary } from '../lib/api';
import { cn, formatDateTime } from '../lib/utils';
import {
  Badge,
  Banner,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  Panel,
  Reveal,
  SectionTitle,
  Skeleton,
  TextLink,
} from './ui';

const MAPPINGS_SHOWN = 15;
const DUPLICATES_SHOWN = 6;
const REDIRECTS_SHOWN = 4;

export function CrosswalkPanel({ canManage, canOverride = false }: { canManage: boolean; canOverride?: boolean }) {
  const [data, setData] = useState<CrosswalkPayload | null>(null);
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
    if (!canManage) return;
    setError(null);
    try {
      const res = await api.getCrosswalk();
      setData(res.data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load crosswalk');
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
            ? `Checks passed with an owner override (${res.data.waived_gates.join(', ')}). Playbooks can compile.`
            : `All ${res.data.checks.length} checks passed. Playbooks can compile.`,
        );
      } else {
        setError(`Failed: ${res.data.failed_gates.join(', ')}. No new actions will be created until this is fixed.`);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to run the data-quality checks');
    } finally {
      setChecking(false);
    }
  }

  async function handleOverride(e: FormEvent) {
    e.preventDefault();
    setOverriding(true);
    setBanner(null);
    setError(null);
    try {
      const res = await api.applyDqOverride(overrideReason.trim());
      setOverrideReason('');
      await load();
      setBanner(
        `Override applied until ${formatDateTime(res.data.expires_at)}. New actions can be created again, as long as the data gets no worse.`,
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
          ? 'Override revoked. The latest check had failed, so no new actions will be created.'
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
          `Updated ${res.data.rekeyed} match keys.${res.data.unresolved.length > 0 ? ` ${res.data.unresolved.length} have no name on record and were left alone.` : ''} Golden IDs are unchanged.`,
        );
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to re-key crosswalk');
    } finally {
      setRekeying(false);
    }
  }

  async function handleMerge(e: FormEvent) {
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
        `Merged ${res.data.from_golden_id} into ${res.data.to_golden_id}. Its history is kept.`,
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to merge entities');
    } finally {
      setMerging(false);
    }
  }

  const isTripped = Boolean(data?.dq_status.frozen);
  const activeOverride = data?.dq_status.override ?? null;

  const StatusIcon = isTripped ? ShieldAlert : activeOverride ? ShieldQuestion : ShieldCheck;

  return (
    <div className="space-y-5">
      {banner && (
        <Banner tone="success" onDismiss={() => setBanner(null)}>
          {banner}
        </Banner>
      )}
      {error && (
        <Banner tone="error" onDismiss={() => setError(null)}>
          {error}
        </Banner>
      )}

      {!data ? (
        !error && (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2" role="status" aria-label="Loading crosswalk">
            <Skeleton className="h-64 rounded-2xl" />
            <Skeleton className="h-64 rounded-2xl" />
          </div>
        )
      ) : (
        <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-2">
          {/* Data quality */}
          <Card className="min-w-0 space-y-4 p-5">
            <SectionTitle
              hint="If a check fails, yastr stops creating actions until the data is fixed."
              actions={
                <Button variant="outline" size="sm" loading={checking} onClick={() => void handleRunDq()}>
                  Run checks
                </Button>
              }
            >
              <StatusIcon
                className={cn(
                  'h-4 w-4 shrink-0',
                  isTripped ? 'text-rose-300' : activeOverride ? 'text-amber-300' : 'text-emerald-300',
                )}
              />
              Data quality
            </SectionTitle>

            {data.dq_status.error_message && (
              <Banner tone={isTripped ? 'error' : 'warning'}>{data.dq_status.error_message}</Banner>
            )}
            {activeOverride && (
              <Banner tone="warning">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="font-medium">Overridden until {formatDateTime(activeOverride.expires_at)}</div>
                    <div className="mt-0.5">
                      {activeOverride.reason}. Accepted{' '}
                      {Object.entries(activeOverride.accepted)
                        .map(([k, v]) => `${k} ≤ ${v}`)
                        .join(', ')}
                    </div>
                  </div>
                  {canOverride && (
                    <TextLink className="shrink-0" onClick={() => void handleRevoke(activeOverride.id)}>
                      Revoke
                    </TextLink>
                  )}
                </div>
              </Banner>
            )}
            {isTripped && canOverride && (
              <Panel>
                <form onSubmit={(e) => void handleOverride(e)} className="space-y-3">
                  <Field
                    label="Is the data right anyway? Say why"
                    hint={`At least 10 characters. Logged, and expires after ${data.dq_status.thresholds.override_ttl_days} day${data.dq_status.thresholds.override_ttl_days === 1 ? '' : 's'}.`}
                  >
                    <Input
                      required
                      minLength={10}
                      placeholder="e.g. A planned bulk clean-up of old accounts"
                      value={overrideReason}
                      onChange={(e) => setOverrideReason(e.target.value)}
                    />
                  </Field>
                  <div className="flex justify-end">
                    <Button type="submit" size="sm" variant="outline" loading={overriding}>
                      Override the check
                    </Button>
                  </div>
                </form>
              </Panel>
            )}

            {data.dq_status.checks.length === 0 ? (
              <p className="text-xs text-zinc-500">No checks have run yet.</p>
            ) : (
              <div className="divide-y divide-white/[0.06] text-xs">
                {data.dq_status.checks.map((chk) => (
                  <div key={chk.check_name} className="flex items-center justify-between gap-3 py-2.5">
                    <span className="min-w-0 break-words text-zinc-200">{chk.check_name.replace(/_/g, ' ')}</span>
                    <Badge variant={chk.passed ? 'success' : chk.waived ? 'medium' : 'high'}>
                      <span className="font-mono tabular-nums">{chk.actual_value}</span>&nbsp;
                      <span className="opacity-80">({chk.threshold})</span>
                      {chk.waived ? ' waived' : ''}
                    </Badge>
                  </div>
                ))}
              </div>
            )}
            {data.dq_status.checked_at && (
              <p className="text-[11px] text-zinc-500">
                Last checked {formatDateTime(data.dq_status.checked_at)} (
                <span className="break-all font-mono">{data.dq_status.latest_run_id}</span>)
              </p>
            )}
          </Card>

          {/* Merge */}
          <Card className="min-w-0 space-y-4 p-5">
            <SectionTitle icon={GitMerge} hint="Joins two records for the same customer. The duplicate's history moves across.">
              Merge duplicates
            </SectionTitle>
            <form onSubmit={(e) => void handleMerge(e)} className="space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label="Duplicate ID">
                  <Input required className="font-mono text-xs" value={fromId} onChange={(e) => setFromId(e.target.value)} />
                </Field>
                <Field label="ID to keep">
                  <Input required className="font-mono text-xs" value={toId} onChange={(e) => setToId(e.target.value)} />
                </Field>
              </div>
              <Field label="Reason">
                <Input
                  required
                  placeholder="e.g. Same company in Sage and Xero"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </Field>
              <div className="flex justify-end">
                <Button type="submit" variant="outline" size="sm" loading={merging}>
                  Merge records
                </Button>
              </div>
            </form>

            {data.duplicate_candidates.length > 0 && (
              <div className="border-t border-white/[0.06] pt-4">
                <h3 className="text-xs font-medium text-zinc-300">
                  Possible duplicates
                  <span className="font-normal text-zinc-500">
                    {' '}
                    ({Math.min(DUPLICATES_SHOWN, data.duplicate_candidates.length)} of {data.duplicate_candidates.length})
                  </span>
                </h3>
                <div className="mt-1 divide-y divide-white/[0.06] text-xs">
                  {data.duplicate_candidates.slice(0, DUPLICATES_SHOWN).map((grp) => (
                    <div
                      key={grp.customers.map((c) => c.id).join('|')}
                      className="flex items-start justify-between gap-3 py-2.5"
                    >
                      <div className="min-w-0">
                        <div className="text-zinc-100">{grp.customers.map((c) => c.name).join(' and ')}</div>
                        <div className="mt-0.5 text-[11px] text-zinc-500">
                          <span className="font-mono tabular-nums text-amber-300">{Math.round(grp.score * 100)}%</span>{' '}
                          match: {grp.reasons.join(', ')}
                        </div>
                      </div>
                      <TextLink
                        className="shrink-0"
                        onClick={() => {
                          setFromId(grp.customers[1]!.id);
                          setToId(grp.customers[0]!.id);
                          setReason(`Duplicate match (${Math.round(grp.score * 100)}%): ${grp.reasons.join(', ')}`);
                        }}
                      >
                        Fill in
                      </TextLink>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {data.redirects.length > 0 && (
              <div className="border-t border-white/[0.06] pt-4">
                <h3 className="text-xs font-medium text-zinc-300">
                  Past merges
                  <span className="font-normal text-zinc-500">
                    {' '}
                    ({Math.min(REDIRECTS_SHOWN, data.redirects.length)} of {data.redirects.length})
                  </span>
                </h3>
                <div className="mt-1 divide-y divide-white/[0.06] text-[11px]">
                  {data.redirects.slice(0, REDIRECTS_SHOWN).map((r) => (
                    <div key={r.id} className="py-2">
                      <div className="break-all font-mono text-zinc-300">
                        {r.from_golden_id} → {r.to_golden_id}
                      </div>
                      <div className="text-zinc-500">{r.reason}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </Card>

          {/* Registry */}
          <Card className="min-w-0 overflow-hidden lg:col-span-2">
            <div className="space-y-4 p-5">
              <SectionTitle
                icon={Link2}
                hint="Which record in each accounting system belongs to which yastr customer."
                actions={
                  <Button variant="outline" size="sm" loading={rekeying && !rekeyPreview} onClick={() => void handleRekey(true)}>
                    <KeyRound className="h-3.5 w-3.5" />
                    Check old match keys
                  </Button>
                }
              >
                Identity crosswalk ({data.mappings.length})
              </SectionTitle>
              <Reveal open={rekeyPreview !== null}>
                {rekeyPreview && (
                  <Panel className="space-y-2.5 text-xs text-zinc-300">
                    <p>
                      Scanned {rekeyPreview.scanned}: {rekeyPreview.legacy_rows} use the old key format,{' '}
                      {rekeyPreview.rekeyed} can be updated
                      {rekeyPreview.unresolved.length > 0 && <>, {rekeyPreview.unresolved.length} have no name on record</>}.
                    </p>
                    {rekeyPreview.samples.slice(0, 3).map((smp) => (
                      <div key={`${smp.golden_id}:${smp.from}`} className="break-all font-mono text-[11px] text-zinc-400">
                        {smp.from} → {smp.to}
                      </div>
                    ))}
                    <div className="flex justify-end gap-2">
                      <Button variant="ghost" size="sm" onClick={() => setRekeyPreview(null)}>
                        Close
                      </Button>
                      {rekeyPreview.rekeyed > 0 && (
                        <Button variant="outline" size="sm" loading={rekeying} onClick={() => void handleRekey(false)}>
                          Update {rekeyPreview.rekeyed} keys
                        </Button>
                      )}
                    </div>
                  </Panel>
                )}
              </Reveal>
            </div>
            {data.mappings.length === 0 ? (
              <EmptyState icon={Link2} title="No linked records yet">
                Sync Xero, QuickBooks or Sage and yastr will match their records to your customers.
              </EmptyState>
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="yastr-table yastr-table-flush">
                    <thead>
                      <tr>
                        <th>System</th>
                        <th>Source ID</th>
                        <th>Golden ID</th>
                        <th>Match key</th>
                        <th>First seen in run</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.mappings.slice(0, MAPPINGS_SHOWN).map((m) => (
                        <tr key={`${m.source_system}:${m.entity_type}:${m.source_id}`} className="whitespace-nowrap">
                          <td>
                            <Badge variant="muted">{m.source_system}</Badge>
                          </td>
                          <td className="font-mono">{m.source_id}</td>
                          <td className="font-mono text-white!">{m.golden_id}</td>
                          <td className="font-mono">{m.match_key}</td>
                          <td className="font-mono text-zinc-500!">{m.first_seen_run_id}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {data.mappings.length > MAPPINGS_SHOWN && (
                  <p className="border-t border-white/[0.06] px-5 py-3 text-[11px] text-zinc-500">
                    First {MAPPINGS_SHOWN} of {data.mappings.length}.
                  </p>
                )}
              </>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}
