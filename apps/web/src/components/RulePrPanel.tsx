import { useCallback, useEffect, useState } from 'react';
import { Check, GitPullRequest, History, RotateCcw, Sparkles, X } from 'lucide-react';
import type { PlaybookName } from '@yastr/ontology';
import {
  api,
  ApiError,
  type RulePrItem,
  type RuleVersionItem,
} from '../lib/api';
import { formatDateTime } from '../lib/utils';
import { Badge, Button, Card } from './ui';

interface RulePrPanelProps {
  canManage: boolean;
  onRuleChanged: () => void;
}

export function RulePrPanel({ canManage, onRuleChanged }: RulePrPanelProps) {
  const [prs, setPrs] = useState<RulePrItem[]>([]);
  const [filter, setFilter] = useState<'open' | 'all'>('open');
  const [loadingPrs, setLoadingPrs] = useState(true);
  const [analyzing, setAnalyzing] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [historyPlaybook, setHistoryPlaybook] = useState<PlaybookName>('overdue_invoices');
  const [versions, setVersions] = useState<RuleVersionItem[]>([]);
  const [showHistory, setShowHistory] = useState(false);

  const loadPrs = useCallback(async () => {
    setLoadingPrs(true);
    setError(null);
    try {
      const res = await api.listRulePrs(filter === 'open' ? 'open' : undefined);
      setPrs(res.data.items);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load Rule PRs');
    } finally {
      setLoadingPrs(false);
    }
  }, [filter]);

  const loadVersions = useCallback(async (pb: PlaybookName) => {
    try {
      const res = await api.listRuleVersions(pb);
      setVersions(res.data.items);
    } catch {
      setVersions([]);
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
          `Proposed ${res.data.created_prs.length} new Rule PR${res.data.created_prs.length === 1 ? '' : 's'} from operator edit & outcome telemetry.`,
        );
      } else {
        setBanner(
          `Telemetry analyzed (${res.data.open_prs.length} open Rule PR${res.data.open_prs.length === 1 ? '' : 's'}). No new threshold changes warranted yet.`,
        );
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to analyze rule telemetry');
    } finally {
      setAnalyzing(false);
    }
  }

  async function handlePromote(pr: RulePrItem) {
    setBusyId(pr.id);
    setBanner(null);
    setError(null);
    try {
      const res = await api.promoteRulePr(pr.id);
      await loadPrs();
      if (showHistory) void loadVersions(historyPlaybook);
      onRuleChanged();
      setBanner(`Promoted ${pr.playbook} to v${res.data.rule.version}.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to promote Rule PR');
    } finally {
      setBusyId(null);
    }
  }

  async function handleReject(pr: RulePrItem) {
    setBusyId(pr.id);
    setBanner(null);
    setError(null);
    try {
      await api.rejectRulePr(pr.id);
      await loadPrs();
      setBanner(`Rejected Rule PR "${pr.title}".`);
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
      setBanner(`Rolled ${playbook} back to v${targetVersion} snapshot (published as v${res.data.rule.version}).`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to rollback rule version');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <Card className="p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <GitPullRequest className="h-4 w-4 text-slate-600" />
            Rule Pull Requests &amp; Release History
            <Badge variant="muted">SPEC 02</Badge>
          </div>
          <p className="mt-0.5 text-xs text-slate-500">
            Self-improving rules without silent mutation — every proposal is backtested on operator edits, dismissals, and £ recoveries.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setFilter('open')}
              className={`rounded px-2.5 py-1 font-medium cursor-pointer ${
                filter === 'open' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-white'
              }`}
            >
              Open
            </button>
            <button
              type="button"
              onClick={() => setFilter('all')}
              className={`rounded px-2.5 py-1 font-medium cursor-pointer ${
                filter === 'all' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-white'
              }`}
            >
              All
            </button>
          </div>

          <Button
            variant="outline"
            size="sm"
            onClick={() => setShowHistory((v) => !v)}
          >
            <History className="h-3.5 w-3.5" />
            {showHistory ? 'Hide Releases' : 'Release History'}
          </Button>

          {canManage && (
            <Button size="sm" disabled={analyzing} onClick={() => void handleAnalyze()}>
              <Sparkles className="h-3.5 w-3.5" />
              {analyzing ? 'Analyzing...' : 'Analyze Telemetry'}
            </Button>
          )}
        </div>
      </div>

      {banner && (
        <div className="rounded-md border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs text-emerald-800">
          {banner}
        </div>
      )}
      {error && (
        <div className="rounded-md border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs text-rose-700">
          {error}
        </div>
      )}

      {loadingPrs ? (
        <p className="text-xs text-slate-400">Loading Rule PRs...</p>
      ) : prs.length === 0 ? (
        <div className="rounded-md border border-dashed border-slate-200 bg-slate-50/70 p-4 text-xs text-slate-500">
          No {filter === 'open' ? 'open ' : ''}Rule PRs yet. As your team approves, edits, schedules, or dismisses Inbox actions, run <strong>Analyze Telemetry</strong> to propose backtested rule diffs.
        </div>
      ) : (
        <div className="space-y-3">
          {prs.map((pr) => (
            <div
              key={pr.id}
              className="rounded-md border border-slate-200 bg-white p-4 space-y-3"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge
                      variant={
                        pr.status === 'promoted'
                          ? 'success'
                          : pr.status === 'open'
                            ? 'info'
                            : 'muted'
                      }
                    >
                      {pr.status}
                    </Badge>
                    <span className="font-mono text-[11px] text-slate-500">
                      {pr.playbook} · v{pr.base_version} → v{pr.proposed_version}
                    </span>
                  </div>
                  <h3 className="mt-1.5 text-sm font-semibold text-slate-900">{pr.title}</h3>
                  <p className="mt-1 text-xs text-slate-600">{pr.rationale}</p>
                </div>

                {canManage && pr.status === 'open' && (
                  <div className="flex items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busyId === pr.id}
                      onClick={() => void handleReject(pr)}
                    >
                      <X className="h-3.5 w-3.5" />
                      Reject
                    </Button>
                    <Button
                      size="sm"
                      disabled={busyId === pr.id}
                      onClick={() => void handlePromote(pr)}
                    >
                      <Check className="h-3.5 w-3.5" />
                      Promote v{pr.proposed_version}
                    </Button>
                  </div>
                )}
              </div>

              {/* Monospace - / + Diff Block */}
              <div className="rounded-md border border-slate-800 bg-slate-950 p-3 font-mono text-[11px] leading-relaxed">
                <div className="mb-1.5 text-[10px] uppercase tracking-wider text-slate-400">
                  rules/{pr.playbook}.diff (v{pr.base_version} → v{pr.proposed_version})
                </div>
                {pr.diff.map((d, idx) => (
                  <div key={idx} className="space-y-0.5">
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

              {/* Evidence Telemetry Chips */}
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                <Badge variant="muted">n={pr.evidence.sample_size} decisions</Badge>
                <Badge variant="muted">Dismiss rate: {pr.evidence.dismiss_rate_pct}%</Badge>
                <Badge variant="muted">Edit rate: {pr.evidence.edit_rate_pct}%</Badge>
                {pr.evidence.avg_schedule_delay_days > 0 && (
                  <Badge variant="muted">Avg delay: {pr.evidence.avg_schedule_delay_days}d</Badge>
                )}
                {pr.evidence.estimated_noise_reduction_pct > 0 && (
                  <Badge variant="success">
                    Est. -{pr.evidence.estimated_noise_reduction_pct}% noise
                  </Badge>
                )}
                <span className="ml-auto text-[11px] text-slate-400">
                  {pr.decided_at
                    ? `${pr.status} by ${pr.decided_by_name ?? 'owner'} · ${formatDateTime(pr.decided_at)}`
                    : formatDateTime(pr.created_at)}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Release History & 1-Click Rollback */}
      {showHistory && (
        <div className="border-t border-slate-200 pt-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-800">
              Immutable Release History (1-Click Rollback)
            </span>
            <div className="flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 p-0.5 text-xs">
              {(['overdue_invoices', 'dormant_accounts'] as const).map((pb) => (
                <button
                  key={pb}
                  type="button"
                  onClick={() => setHistoryPlaybook(pb)}
                  className={`rounded px-2.5 py-1 font-mono text-[11px] cursor-pointer ${
                    historyPlaybook === pb ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-white'
                  }`}
                >
                  {pb}
                </button>
              ))}
            </div>
          </div>

          {versions.length === 0 ? (
            <p className="text-xs text-slate-400">
              No saved release snapshots yet for {historyPlaybook} (currently using built-in v0 defaults).
            </p>
          ) : (
            <div className="divide-y divide-slate-100 rounded-md border border-slate-200 text-xs">
              {versions.map((ver, idx) => (
                <div
                  key={ver.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5"
                >
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-semibold text-slate-900">v{ver.version}</span>
                      {idx === 0 && <Badge variant="success">Current</Badge>}
                      <Badge variant="muted">{ver.change_source}</Badge>
                      <span className="text-[11px] text-slate-400">
                        {ver.created_by_name ?? 'system'} · {formatDateTime(ver.created_at)}
                      </span>
                    </div>
                    <div className="font-mono text-[11px] text-slate-500">
                      {JSON.stringify(ver.config)}
                    </div>
                  </div>

                  {canManage && idx > 0 && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busyId === `rb_${ver.version}`}
                      onClick={() => void handleRollback(ver.playbook, ver.version)}
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      Rollback to v{ver.version}
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
