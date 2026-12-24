import { useCallback, useEffect, useState } from 'react';
import { Check, GitPullRequest, History, RotateCcw, Sparkles } from 'lucide-react';
import type { PlaybookName } from '@yastr/ontology';
import {
  api,
  ApiError,
  type RulePrItem,
  type RuleVersionItem,
} from '../lib/api';
import { playbookLabel } from '../lib/playbooks';
import { describeRuleConfig } from '../lib/rule-settings';
import { formatDateTime } from '../lib/utils';
import {
  Badge,
  Banner,
  Button,
  Card,
  EmptyState,
  Reveal,
  SectionTitle,
  Segmented,
  Select,
  SkeletonRows,
} from './ui';

const CHANGE_SOURCES: Record<RuleVersionItem['change_source'], string> = {
  manual_edit: 'Edited by hand',
  rule_pr_promoted: 'From a rule PR',
  rollback: 'Rolled back',
};

const PR_FILTERS = [
  { id: 'open', label: 'Open' },
  { id: 'all', label: 'All' },
] as const;

interface RulePrPanelProps {
  canManage: boolean;
  /** Every playbook this role can see, for the release history picker. */
  playbooks: ReadonlyArray<{ id: PlaybookName; name: string }>;
  onRuleChanged: () => void;
}

export function RulePrPanel({ canManage, playbooks, onRuleChanged }: RulePrPanelProps) {
  const [prs, setPrs] = useState<RulePrItem[] | null>(null);
  const [filter, setFilter] = useState<'open' | 'all'>('open');
  const [analyzing, setAnalyzing] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [historyPlaybook, setHistoryPlaybook] = useState<PlaybookName>('overdue_invoices');
  const [versions, setVersions] = useState<RuleVersionItem[] | null>(null);
  const [showHistory, setShowHistory] = useState(false);

  const loadPrs = useCallback(async () => {
    try {
      const res = await api.listRulePrs(filter === 'open' ? 'open' : undefined);
      setPrs(res.data.items);
    } catch (err) {
      setPrs((prev) => prev ?? []);
      setError(err instanceof ApiError ? err.message : 'Failed to load Rule PRs');
    }
  }, [filter]);

  const loadVersions = useCallback(async (pb: PlaybookName) => {
    try {
      const res = await api.listRuleVersions(pb);
      setVersions(res.data.items);
    } catch (err) {
      setVersions([]);
      setError(err instanceof ApiError ? err.message : 'Failed to load release history');
    }
  }, []);

  useEffect(() => {
    void loadPrs();
  }, [loadPrs]);

  useEffect(() => {
    if (showHistory) {
      void loadVersions(historyPlaybook);
    }
  }, [showHistory, historyPlaybook, loadVersions]);

  async function handleAnalyze() {
    setAnalyzing(true);
    setBanner(null);
    setError(null);
    try {
      const res = await api.analyzeRulePrs();
      await loadPrs();
      if (res.data.created_prs.length > 0) {
        setBanner(
          `Proposed ${res.data.created_prs.length} rule change${res.data.created_prs.length === 1 ? '' : 's'} from your team's decisions.`,
        );
      } else {
        setBanner(
          `No new changes to suggest yet. ${res.data.open_prs.length} still open.`,
        );
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to analyze rule telemetry');
    } finally {
      setAnalyzing(false);
    }
  }

  async function handlePromote(pr: RulePrItem) {
    setBusyId(`promote_${pr.id}`);
    setBanner(null);
    setError(null);
    try {
      const res = await api.promoteRulePr(pr.id);
      await loadPrs();
      if (showHistory) void loadVersions(historyPlaybook);
      onRuleChanged();
      setBanner(`${playbookLabel(pr.playbook)} is now on v${res.data.rule.version}.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to promote Rule PR');
    } finally {
      setBusyId(null);
    }
  }

  async function handleReject(pr: RulePrItem) {
    setBusyId(`reject_${pr.id}`);
    setBanner(null);
    setError(null);
    try {
      await api.rejectRulePr(pr.id);
      await loadPrs();
      setBanner(`Rejected "${pr.title}".`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to reject Rule PR');
    } finally {
      setBusyId(null);
    }
  }

  async function handleRollback(playbook: PlaybookName, targetVersion: number) {
    setBusyId(`rb_${targetVersion}`);
    setBanner(null);
    setError(null);
    try {
      const res = await api.rollbackRuleVersion(playbook, targetVersion);
      await loadVersions(playbook);
      onRuleChanged();
      setBanner(`${playbookLabel(playbook)} is back on the v${targetVersion} settings, published as v${res.data.rule.version}.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to rollback rule version');
    } finally {
      setBusyId(null);
    }
  }

  const historyName = playbooks.find((p) => p.id === historyPlaybook)?.name ?? playbookLabel(historyPlaybook);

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

      <Card className="overflow-hidden">
        <SectionTitle
          className="p-5"
          icon={GitPullRequest}
          hint="yastr suggests a change when your team's edits and dismissals point to one. Nothing changes until you promote it."
          actions={
            <>
              <Segmented
                kind="filter"
                ariaLabel="Filter rule changes"
                value={filter}
                onChange={(next) => {
                  if (next === filter) return;
                  setPrs(null);
                  setFilter(next);
                }}
                options={PR_FILTERS}
              />
              <Button
                variant="outline"
                size="sm"
                aria-expanded={showHistory}
                onClick={() => {
                  setVersions(null);
                  setShowHistory((v) => !v);
                }}
              >
                <History className="h-3.5 w-3.5" />
                Release history
              </Button>
              {canManage && (
                <Button size="sm" loading={analyzing} onClick={() => void handleAnalyze()}>
                  <Sparkles className="h-3.5 w-3.5" />
                  Look for changes
                </Button>
              )}
            </>
          }
        >
          Rule PRs
        </SectionTitle>

        {prs === null ? (
          <SkeletonRows rows={3} />
        ) : prs.length === 0 ? (
          <EmptyState icon={GitPullRequest} title={filter === 'open' ? 'No open rule changes' : 'No rule changes yet'}>
            As your team approves, edits and dismisses Inbox actions, yastr will have more to learn from.
          </EmptyState>
        ) : (
          <div key={filter} className="yastr-stagger divide-y divide-white/[0.06] border-t border-white/[0.06]">
            {prs.map((pr) => {
              const busy = busyId === `promote_${pr.id}` || busyId === `reject_${pr.id}`;
              return (
                <div key={pr.id} className="space-y-3.5 p-5">
                  <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
                    <div className="min-w-0 max-w-2xl">
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-400">
                        <Badge
                          variant={pr.status === 'promoted' ? 'success' : pr.status === 'open' ? 'info' : 'muted'}
                        >
                          {pr.status}
                        </Badge>
                        {playbookLabel(pr.playbook)}
                        <span className="font-mono">
                          v{pr.base_version} → v{pr.proposed_version}
                        </span>
                      </div>
                      <h3 className="mt-2 text-sm font-semibold text-white">{pr.title}</h3>
                      <p className="mt-1 text-xs leading-relaxed text-zinc-400">{pr.rationale}</p>
                    </div>

                    {canManage && pr.status === 'open' && (
                      <div className="flex items-center gap-2">
                        <Button
                          variant="ghost"
                          size="sm"
                          loading={busyId === `reject_${pr.id}`}
                          disabled={busy}
                          onClick={() => void handleReject(pr)}
                        >
                          Reject
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          loading={busyId === `promote_${pr.id}`}
                          disabled={busy}
                          onClick={() => void handlePromote(pr)}
                        >
                          <Check className="h-3.5 w-3.5" />
                          Promote to v{pr.proposed_version}
                        </Button>
                      </div>
                    )}
                  </div>

                  <div className="overflow-x-auto rounded-xl border border-white/[0.08] bg-black/40 p-3 font-mono text-[11px] leading-relaxed">
                    {pr.diff.map((d, idx) => (
                      <div key={idx}>
                        <div className="text-rose-300">
                          - {d.field}: {String(d.before)}
                          {d.unit ? ` (${d.unit})` : ''}
                        </div>
                        <div className="text-emerald-300">
                          + {d.field}: {String(d.after)}
                          {d.unit ? ` (${d.unit})` : ''}
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[11px] text-zinc-500">
                    <span>
                      Based on {pr.evidence.sample_size} decisions: {pr.evidence.dismiss_rate_pct}% dismissed,{' '}
                      {pr.evidence.edit_rate_pct}% edited
                      {pr.evidence.avg_schedule_delay_days > 0 && (
                        <>, sent {pr.evidence.avg_schedule_delay_days} days later on average</>
                      )}
                      {pr.evidence.estimated_noise_reduction_pct > 0 && (
                        <>. Estimated {pr.evidence.estimated_noise_reduction_pct}% fewer unwanted actions</>
                      )}
                    </span>
                    <span>
                      {pr.decided_at
                        ? `${pr.status}${pr.decided_by_name ? ` by ${pr.decided_by_name}` : ''}, ${formatDateTime(pr.decided_at)}`
                        : formatDateTime(pr.created_at)}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      <Reveal open={showHistory}>
        <Card className="overflow-hidden">
          <SectionTitle
            className="p-5"
            icon={History}
            hint="Every saved version. Rolling back publishes the old settings as a new version."
            actions={
              <Select
                aria-label="Playbook"
                className="w-full sm:w-56"
                value={historyPlaybook}
                onChange={(e) => {
                  setVersions(null);
                  setHistoryPlaybook(e.target.value as PlaybookName);
                }}
              >
                {playbooks.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            }
          >
            Release history
          </SectionTitle>

          {versions === null ? (
            <SkeletonRows rows={2} />
          ) : versions.length === 0 ? (
            <EmptyState title={`${historyName} has never been changed`}>
              It is running on the built-in settings.
            </EmptyState>
          ) : (
            <div className="divide-y divide-white/[0.06] border-t border-white/[0.06] text-xs">
              {versions.map((ver, idx) => (
                <div key={ver.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-5 py-3.5">
                  <div className="min-w-0 max-w-2xl">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-medium text-white">v{ver.version}</span>
                      {idx === 0 && <Badge variant="success">Current</Badge>}
                      <span className="text-zinc-400">{CHANGE_SOURCES[ver.change_source]}</span>
                      <span className="text-[11px] text-zinc-500">
                        {ver.created_by_name ? `${ver.created_by_name}, ` : ''}
                        {formatDateTime(ver.created_at)}
                      </span>
                    </div>
                    <p className="mt-1 leading-relaxed text-zinc-500">{describeRuleConfig(ver.config)}</p>
                  </div>
                  {canManage && idx > 0 && (
                    <Button
                      variant="outline"
                      size="sm"
                      loading={busyId === `rb_${ver.version}`}
                      disabled={busyId !== null}
                      onClick={() => void handleRollback(ver.playbook, ver.version)}
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      Roll back to v{ver.version}
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}
        </Card>
      </Reveal>
    </div>
  );
}
