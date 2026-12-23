import { useCallback, useEffect, useState } from 'react';
import { Code2, Eye, PauseCircle, Pencil, PlayCircle, RefreshCw, Save, ShieldAlert, ShieldCheck, X, Zap } from 'lucide-react';
import type { AutonomyTier, PlaybookName, Role } from '@yastr/ontology';
import {
  api,
  ApiError,
  describeFrozenCompile,
  type CompilePreviewItem,
  type CrmRulesPayload,
} from '../lib/api';
import { formatDateTime, formatMoney } from '../lib/utils';
import { CatalogPanel } from '../components/CatalogPanel';
import { CrosswalkPanel } from '../components/CrosswalkPanel';
import { CsvImporter } from '../components/CsvImporter';
import { RulePrPanel } from '../components/RulePrPanel';
import { Badge, Button, Card, Input, PageHeader, Skeleton, Textarea } from '../components/ui';

type RulesTab = 'playbooks' | 'prs' | 'catalog' | 'ingest';

type RuleItem = CrmRulesPayload['rules'][number];

interface RuleEditDraft {
  enabled: boolean;
  autonomy_tier: AutonomyTier;
  max_auto_impact_pence: number;
  max_auto_daily: number;
  config: Record<string, number>;
  subject_template: string;
  body_template: string;
}

function autonomyLabel(tier: AutonomyTier): string {
  if (tier === 0) return 'Tier 0 · Observe';
  if (tier === 2) return 'Tier 2 · Bounded Auto-Pilot';
  return 'Tier 1 · Draft & Approve';
}

function templateVariablesHint(playbook: PlaybookName): string {
  switch (playbook) {
    case 'overdue_invoices':
      return 'Variables: {{contact_name}}, {{customer_name}}, {{invoice_number}}, {{due_date}}, {{days_overdue}}, {{amount_gbp}}';
    case 'dormant_accounts':
      return 'Variables: {{contact_name}}, {{customer_name}}, {{last_order_date}}, {{days_silent}}, {{avg_order_gbp}}';
    case 'credit_limit_breach':
      return 'Variables: {{contact_name}}, {{customer_name}}, {{credit_limit_gbp}}, {{exposure_gbp}}, {{utilization_pct}}';
    case 'stockout_risk':
      return 'Variables: {{supplier_name}}, {{sku}}, {{product_description}}, {{stock_qty}}, {{reorder_point}}, {{reorder_qty}}, {{lead_time_days}}';
    case 'margin_erosion':
      return 'Variables: {{contact_name}}, {{sku}}, {{product_description}}, {{sell_price_gbp}}, {{cost_gbp}}, {{margin_pct}}, {{min_margin_pct}}, {{suggested_price_gbp}}';
  }
}

export function RulesPage({ role }: { role: Role }) {
  const canEdit = role === 'owner' || role === 'admin';
  const isOwner = role === 'owner';
  const canSeeCatalog = role === 'owner' || role === 'sales_rep';
  const [activeTab, setActiveTab] = useState<RulesTab>('playbooks');
  const [data, setData] = useState<CrmRulesPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [compiling, setCompiling] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [autopilotBusy, setAutopilotBusy] = useState(false);
  const [previewItems, setPreviewItems] = useState<CompilePreviewItem[] | null>(null);
  const [editingPlaybook, setEditingPlaybook] = useState<PlaybookName | null>(null);
  const [editDraft, setEditDraft] = useState<RuleEditDraft | null>(null);
  const [savingRule, setSavingRule] = useState(false);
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

  function startEdit(rule: RuleItem) {
    setEditingPlaybook(rule.id);
    setEditDraft({
      enabled: rule.enabled,
      autonomy_tier: rule.autonomy_tier,
      max_auto_impact_pence: rule.max_auto_impact_pence,
      max_auto_daily: rule.max_auto_daily,
      config: { ...rule.config },
      subject_template: rule.subject_template,
      body_template: rule.body_template,
    });
    setError(null);
    setBanner(null);
  }

  async function handleSaveRule(playbook: PlaybookName) {
    if (!editDraft) return;
    setSavingRule(true);
    setError(null);
    setBanner(null);
    try {
      await api.updateCrmRule(playbook, {
        enabled: editDraft.enabled,
        autonomy_tier: editDraft.autonomy_tier,
        max_auto_impact_pence: editDraft.max_auto_impact_pence,
        max_auto_daily: editDraft.max_auto_daily,
        config: editDraft.config,
        subject_template: editDraft.subject_template,
        body_template: editDraft.body_template,
      });
      setEditingPlaybook(null);
      setEditDraft(null);
      await loadRules();
      setBanner(`Saved ${playbook} rule configuration. Re-compile or preview to apply to open Inbox items.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save rule');
    } finally {
      setSavingRule(false);
    }
  }

  async function handleToggleAutopilot(nextPaused: boolean) {
    setAutopilotBusy(true);
    setError(null);
    setBanner(null);
    try {
      await api.toggleAutopilot(nextPaused);
      await loadRules();
      setBanner(
        nextPaused
          ? 'Bounded Auto-Pilot PAUSED globally. All actions will wait in the Human Inbox.'
          : 'Bounded Auto-Pilot ARMED. Tier 2 playbooks within £ and daily caps will auto-execute on schedule (guarded by DQ gates & dispute pauses).',
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to toggle auto-pilot');
    } finally {
      setAutopilotBusy(false);
    }
  }

  async function handleRunAutopilot() {
    setAutopilotBusy(true);
    setError(null);
    setBanner(null);
    try {
      const res = await api.runAutopilot();
      await loadRules();
      const s = res.data;
      if (s.paused) {
        setBanner('Auto-pilot is currently paused globally; no actions executed.');
      } else if (s.dq_frozen) {
        setError('Auto-pilot blocked: Data Quality circuit breaker is tripped.');
      } else {
        setBanner(
          `Auto-pilot tick complete: ${s.executed} auto-executed, ${s.escalated_impact_cap} escalated (above £ cap), ${s.escalated_daily_cap} escalated (daily cap), ${s.skipped_disputed} skipped (disputed).`,
        );
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to run auto-pilot');
    } finally {
      setAutopilotBusy(false);
    }
  }

  async function handlePreview() {
    setPreviewing(true);
    setBanner(null);
    setError(null);
    try {
      const res = await api.compileNativePlaybooks({ dry_run: true });
      setPreviewItems(res.data.preview ?? []);
      setBanner(
        `Dry-run preview: ${res.data.overdue_actions_upserted} new overdue, ${res.data.overdue_actions_updated} updated overdue, ${res.data.dormant_actions_upserted} new dormant, ${res.data.resolved_actions} to resolve (no database changes made).${res.data.frozen ? ' Note: generation is currently frozen by DQ gates, so a real compile would write nothing.' : ''}`,
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to preview playbooks');
    } finally {
      setPreviewing(false);
    }
  }

  async function handleCompile() {
    setCompiling(true);
    setBanner(null);
    setError(null);
    try {
      const res = await api.compileNativePlaybooks();
      setPreviewItems(null);
      await loadRules();
      const frozenMsg = describeFrozenCompile(res.data);
      if (frozenMsg) {
        setError(frozenMsg);
        return;
      }
      setBanner(
        `Compiled native playbooks: ${res.data.overdue_actions_upserted} overdue, ${res.data.dormant_actions_upserted} dormant, ${res.data.credit_breach_actions_upserted ?? 0} credit breach, ${res.data.stockout_actions_upserted ?? 0} stockout, ${res.data.margin_erosion_actions_upserted ?? 0} margin erosion added; ${res.data.resolved_actions} resolved (${res.data.skipped_disputed} paused for dispute).`,
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to compile playbooks');
    } finally {
      setCompiling(false);
    }
  }

  const tabs: Array<{ id: RulesTab; label: string }> = [
    { id: 'playbooks', label: 'Playbooks & Auto-Pilot' },
    { id: 'prs', label: 'Rule PRs & History' },
    ...(canSeeCatalog ? [{ id: 'catalog' as const, label: 'Catalog & Inventory' }] : []),
    { id: 'ingest', label: 'CSV & Crosswalk' },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="SPEC 01–04 // OPERATIONS COMPILER"
        title="Rules & Data Governance"
        subtitle="Configure compiled playbooks, review governed Rule PRs, manage inventory catalog, and run CSV/Crosswalk DQ gates."
        actions={
          <div className="inline-flex flex-wrap items-center gap-1 rounded-full border border-white/10 bg-white/[0.03] p-1 text-xs">
            {tabs.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveTab(t.id)}
                className={`rounded-full px-3.5 py-1.5 font-medium transition-all duration-150 cursor-pointer ${
                  activeTab === t.id
                    ? 'yastr-light-surface bg-white text-zinc-950 font-semibold'
                    : 'text-zinc-400 hover:text-white'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        }
      />

      {activeTab === 'ingest' && (
        <div key="tab-ingest" className="yastr-screen-enter space-y-6">
          <CsvImporter onImported={() => void loadRules()} />
          <CrosswalkPanel canManage={canEdit} canOverride={role === 'owner'} />
        </div>
      )}

      {activeTab === 'prs' && (
        <div key="tab-prs" className="yastr-screen-enter">
          <RulePrPanel canManage={canEdit} onRuleChanged={() => void loadRules()} />
        </div>
      )}

      {activeTab === 'catalog' && canSeeCatalog && (
        <div key="tab-catalog" className="yastr-screen-enter">
          <CatalogPanel role={role} onChanged={() => void loadRules()} />
        </div>
      )}

      {activeTab === 'playbooks' && (
        <div key="tab-playbooks" className="yastr-screen-enter space-y-5">
      {/* Global Bounded Auto-Pilot Kill-Switch (SPEC 04) */}
      {data && (
        <Card
          className={`p-4 flex flex-wrap items-center justify-between gap-3 ${
            data.autopilot_paused
              ? 'border-white/10'
              : 'border-amber-400/30 bg-amber-500/[0.06]'
          }`}
        >
          <div className="flex items-start gap-2.5">
            {data.autopilot_paused ? (
              <ShieldCheck className="mt-0.5 h-4 w-4 text-slate-500" />
            ) : (
              <ShieldAlert className="mt-0.5 h-4 w-4 text-amber-600" />
            )}
            <div>
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
                <span>Bounded Auto-Pilot Global Kill-Switch</span>
                <Badge variant={data.autopilot_paused ? 'muted' : 'medium'}>
                  {data.autopilot_paused ? 'PAUSED (Human Inbox Only)' : 'ARMED (Tier 2 Active)'}
                </Badge>
              </div>
              <p className="mt-0.5 text-[11px] text-slate-600">
                Only Tier 2 playbooks within their £ impact cap, daily limit, clean DQ gate, and non-disputed status auto-execute. Higher-impact items always escalate to the Human Inbox.
              </p>
            </div>
          </div>

          {isOwner && (
            <div className="flex items-center gap-2">
              {!data.autopilot_paused && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={autopilotBusy}
                  onClick={() => void handleRunAutopilot()}
                >
                  <Zap className="h-3.5 w-3.5" />
                  Run Auto-Pilot Tick
                </Button>
              )}
              <Button
                variant={data.autopilot_paused ? 'default' : 'outline'}
                size="sm"
                disabled={autopilotBusy}
                onClick={() => void handleToggleAutopilot(!data.autopilot_paused)}
              >
                {data.autopilot_paused ? (
                  <>
                    <PlayCircle className="h-3.5 w-3.5" />
                    Arm Auto-Pilot
                  </>
                ) : (
                  <>
                    <PauseCircle className="h-3.5 w-3.5" />
                    Emergency Pause
                  </>
                )}
              </Button>
            </div>
          )}
        </Card>
      )}

      {/* Compiled Playbook Rules */}
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="text-lg font-semibold text-slate-900">Compiled Playbook Rules</h1>
            <p className="text-xs text-slate-500">
              Configurable deterministic rules compiling synced ERP snapshots and native yastr/CSV records into governed Inbox actions.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {data && <Badge variant="info">Schema v{data.schema_version}</Badge>}
            {data?.last_sync_run && (
              <Badge variant={data.last_sync_run.status === 'succeeded' ? 'success' : 'high'}>
                Last sync: {data.last_sync_run.run_id}
              </Badge>
            )}
            <Button variant="outline" size="sm" disabled={previewing || compiling} onClick={() => void handlePreview()}>
              <Eye className="h-3.5 w-3.5" />
              {previewing ? 'Previewing...' : 'Dry-Run Preview'}
            </Button>
            <Button variant="default" size="sm" disabled={compiling || previewing} onClick={() => void handleCompile()}>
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

        {previewItems && (
          <Card className="p-4 space-y-3 border-indigo-200 bg-indigo-50/30">
            <div className="flex items-center justify-between">
              <div className="text-xs font-semibold text-slate-900">
                Dry-Run Preview ({previewItems.length} prospective changes)
              </div>
              <button
                type="button"
                onClick={() => setPreviewItems(null)}
                className="text-xs text-slate-500 hover:text-slate-800 cursor-pointer"
              >
                Dismiss
              </button>
            </div>
            {previewItems.length === 0 ? (
              <p className="text-xs text-slate-500">All native Inbox actions are already up to date.</p>
            ) : (
              <div className="space-y-2 max-h-64 overflow-y-auto">
                {previewItems.map((item) => (
                  <div
                    key={item.action_id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200 bg-white px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-slate-900">{item.title}</div>
                      <div className="truncate text-[11px] text-slate-500">
                        To: {item.draft.to} · Subject: {item.draft.subject}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Badge variant={item.operation === 'insert' ? 'success' : 'info'}>
                        {item.operation}
                      </Badge>
                      <Badge variant={item.urgency}>{item.urgency}</Badge>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        )}

        {loading || !data ? (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <Card className="p-5 space-y-3">
              <Skeleton className="h-4 w-40" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-12 w-full" />
            </Card>
            <Card className="p-5 space-y-3">
              <Skeleton className="h-4 w-40" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-12 w-full" />
            </Card>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {data.rules.map((rule) => {
                const isEditing = editingPlaybook === rule.id && editDraft !== null;
                return (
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
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant={rule.enabled ? 'success' : 'muted'}>
                          {rule.enabled ? 'Active' : 'Paused'}
                        </Badge>
                        <Badge variant={rule.autonomy_tier === 2 ? 'medium' : 'info'}>
                          {autonomyLabel(rule.autonomy_tier)}
                        </Badge>
                        {canEdit && !isEditing && (
                          <Button variant="outline" size="sm" onClick={() => startEdit(rule)}>
                            <Pencil className="h-3 w-3" />
                            Edit
                          </Button>
                        )}
                      </div>
                    </div>

                    {rule.autonomy_tier === 2 && (
                      <div className="rounded-md border border-amber-200 bg-amber-50/60 px-3 py-1.5 font-mono text-[11px] text-amber-900">
                        Guardrails: max £{(rule.max_auto_impact_pence / 100).toLocaleString('en-GB')} / action · max {rule.max_auto_daily} auto-sends / day
                      </div>
                    )}

                    <div className="rounded-md border border-slate-200 bg-slate-50 p-3 font-mono text-[11px] text-slate-700">
                      {rule.trigger}
                    </div>

                    {isEditing && editDraft ? (
                      <div className="space-y-3 rounded-md border border-slate-200 bg-slate-50/70 p-3.5 text-xs">
                        <label className="flex items-center gap-2 font-medium text-slate-800">
                          <input
                            type="checkbox"
                            checked={editDraft.enabled}
                            onChange={(e) => setEditDraft({ ...editDraft, enabled: e.target.checked })}
                            className="h-4 w-4 rounded border-slate-300"
                          />
                          Playbook enabled
                        </label>

                        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3 border-t border-slate-200 pt-2.5">
                          <div>
                            <label className="block text-[11px] text-slate-500 mb-1">Autonomy tier</label>
                            <select
                              value={editDraft.autonomy_tier}
                              onChange={(e) =>
                                setEditDraft({
                                  ...editDraft,
                                  autonomy_tier: Number(e.target.value) as AutonomyTier,
                                })
                              }
                              className="h-8 w-full rounded-md border border-slate-200 bg-white px-2 text-xs text-slate-700"
                            >
                              <option value={0}>0 · Observe only</option>
                              <option value={1}>1 · Draft &amp; Approve</option>
                              <option value={2} disabled={!isOwner}>
                                2 · Bounded Auto-Pilot {!isOwner ? '(Owner only)' : ''}
                              </option>
                            </select>
                          </div>
                          <div>
                            <label className="block text-[11px] text-slate-500 mb-1">Max auto £ / action</label>
                            <Input
                              type="number"
                              min={1}
                              step="50"
                              value={Math.round(editDraft.max_auto_impact_pence / 100)}
                              onChange={(e) =>
                                setEditDraft({
                                  ...editDraft,
                                  max_auto_impact_pence: Math.max(100, Math.round((Number(e.target.value) || 0) * 100)),
                                })
                              }
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] text-slate-500 mb-1">Max auto / day</label>
                            <Input
                              type="number"
                              min={1}
                              max={500}
                              value={editDraft.max_auto_daily}
                              onChange={(e) =>
                                setEditDraft({
                                  ...editDraft,
                                  max_auto_daily: Math.max(1, Number(e.target.value) || 1),
                                })
                              }
                            />
                          </div>
                        </div>

                        {rule.id === 'overdue_invoices' ? (
                          <div className="grid grid-cols-2 gap-2.5">
                            <div>
                              <label className="block text-[11px] text-slate-500 mb-1">Min days overdue</label>
                              <Input
                                type="number"
                                min={1}
                                max={365}
                                value={editDraft.config.min_days_overdue ?? 1}
                                onChange={(e) =>
                                  setEditDraft({
                                    ...editDraft,
                                    config: { ...editDraft.config, min_days_overdue: Number(e.target.value) || 1 },
                                  })
                                }
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] text-slate-500 mb-1">High urgency (days)</label>
                              <Input
                                type="number"
                                min={1}
                                max={365}
                                value={editDraft.config.high_urgency_days ?? 14}
                                onChange={(e) =>
                                  setEditDraft({
                                    ...editDraft,
                                    config: { ...editDraft.config, high_urgency_days: Number(e.target.value) || 14 },
                                  })
                                }
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] text-slate-500 mb-1">Min balance (£)</label>
                              <Input
                                type="number"
                                min={0.01}
                                step="1"
                                value={Math.round((editDraft.config.min_balance_pence ?? 1) / 100)}
                                onChange={(e) =>
                                  setEditDraft({
                                    ...editDraft,
                                    config: {
                                      ...editDraft.config,
                                      min_balance_pence: Math.max(1, Math.round((Number(e.target.value) || 0) * 100)),
                                    },
                                  })
                                }
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] text-slate-500 mb-1">High urgency (£)</label>
                              <Input
                                type="number"
                                min={1}
                                step="10"
                                value={Math.round((editDraft.config.high_urgency_pence ?? 200_000) / 100)}
                                onChange={(e) =>
                                  setEditDraft({
                                    ...editDraft,
                                    config: {
                                      ...editDraft.config,
                                      high_urgency_pence: Math.max(100, Math.round((Number(e.target.value) || 0) * 100)),
                                    },
                                  })
                                }
                              />
                            </div>
                          </div>
                        ) : rule.id === 'dormant_accounts' ? (
                          <div className="grid grid-cols-3 gap-2.5">
                            <div>
                              <label className="block text-[11px] text-slate-500 mb-1">Min days silent</label>
                              <Input
                                type="number"
                                min={7}
                                max={365}
                                value={editDraft.config.min_days_silent ?? 45}
                                onChange={(e) =>
                                  setEditDraft({
                                    ...editDraft,
                                    config: { ...editDraft.config, min_days_silent: Number(e.target.value) || 45 },
                                  })
                                }
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] text-slate-500 mb-1">High urgency (days)</label>
                              <Input
                                type="number"
                                min={7}
                                max={365}
                                value={editDraft.config.high_urgency_days ?? 75}
                                onChange={(e) =>
                                  setEditDraft({
                                    ...editDraft,
                                    config: { ...editDraft.config, high_urgency_days: Number(e.target.value) || 75 },
                                  })
                                }
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] text-slate-500 mb-1">Min avg order (£)</label>
                              <Input
                                type="number"
                                min={0}
                                step="10"
                                value={Math.round((editDraft.config.min_avg_order_pence ?? 0) / 100)}
                                onChange={(e) =>
                                  setEditDraft({
                                    ...editDraft,
                                    config: {
                                      ...editDraft.config,
                                      min_avg_order_pence: Math.max(0, Math.round((Number(e.target.value) || 0) * 100)),
                                    },
                                  })
                                }
                              />
                            </div>
                          </div>
                        ) : rule.id === 'credit_limit_breach' ? (
                          <div className="grid grid-cols-3 gap-2.5">
                            <div>
                              <label className="block text-[11px] text-slate-500 mb-1">Min utilisation (%)</label>
                              <Input
                                type="number"
                                min={50}
                                max={200}
                                value={editDraft.config.min_utilization_pct ?? 90}
                                onChange={(e) =>
                                  setEditDraft({
                                    ...editDraft,
                                    config: { ...editDraft.config, min_utilization_pct: Number(e.target.value) || 90 },
                                  })
                                }
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] text-slate-500 mb-1">High urgency (%)</label>
                              <Input
                                type="number"
                                min={50}
                                max={300}
                                value={editDraft.config.high_urgency_pct ?? 100}
                                onChange={(e) =>
                                  setEditDraft({
                                    ...editDraft,
                                    config: { ...editDraft.config, high_urgency_pct: Number(e.target.value) || 100 },
                                  })
                                }
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] text-slate-500 mb-1">Min exposure (£)</label>
                              <Input
                                type="number"
                                min={0}
                                step="50"
                                value={Math.round((editDraft.config.min_exposure_pence ?? 50_000) / 100)}
                                onChange={(e) =>
                                  setEditDraft({
                                    ...editDraft,
                                    config: {
                                      ...editDraft.config,
                                      min_exposure_pence: Math.max(0, Math.round((Number(e.target.value) || 0) * 100)),
                                    },
                                  })
                                }
                              />
                            </div>
                          </div>
                        ) : rule.id === 'stockout_risk' ? (
                          <div className="grid grid-cols-3 gap-2.5">
                            <div>
                              <label className="block text-[11px] text-slate-500 mb-1">Min reorder gap</label>
                              <Input
                                type="number"
                                min={0}
                                value={editDraft.config.min_reorder_gap ?? 1}
                                onChange={(e) =>
                                  setEditDraft({
                                    ...editDraft,
                                    config: { ...editDraft.config, min_reorder_gap: Number(e.target.value) || 0 },
                                  })
                                }
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] text-slate-500 mb-1">High urgency qty</label>
                              <Input
                                type="number"
                                min={0}
                                value={editDraft.config.high_urgency_qty ?? 0}
                                onChange={(e) =>
                                  setEditDraft({
                                    ...editDraft,
                                    config: { ...editDraft.config, high_urgency_qty: Number(e.target.value) || 0 },
                                  })
                                }
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] text-slate-500 mb-1">PO multiplier (x)</label>
                              <Input
                                type="number"
                                min={1}
                                max={10}
                                value={editDraft.config.reorder_multiplier ?? 2}
                                onChange={(e) =>
                                  setEditDraft({
                                    ...editDraft,
                                    config: { ...editDraft.config, reorder_multiplier: Math.max(1, Number(e.target.value) || 2) },
                                  })
                                }
                              />
                            </div>
                          </div>
                        ) : (
                          <div className="grid grid-cols-3 gap-2.5">
                            <div>
                              <label className="block text-[11px] text-slate-500 mb-1">Min margin (%)</label>
                              <Input
                                type="number"
                                min={1}
                                max={95}
                                value={editDraft.config.min_margin_pct ?? 20}
                                onChange={(e) =>
                                  setEditDraft({
                                    ...editDraft,
                                    config: { ...editDraft.config, min_margin_pct: Number(e.target.value) || 20 },
                                  })
                                }
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] text-slate-500 mb-1">High urgency (%)</label>
                              <Input
                                type="number"
                                min={0}
                                max={90}
                                value={editDraft.config.high_urgency_margin_pct ?? 10}
                                onChange={(e) =>
                                  setEditDraft({
                                    ...editDraft,
                                    config: { ...editDraft.config, high_urgency_margin_pct: Number(e.target.value) || 10 },
                                  })
                                }
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] text-slate-500 mb-1">Min sell price (£)</label>
                              <Input
                                type="number"
                                min={1}
                                value={Math.round((editDraft.config.min_sell_price_pence ?? 100) / 100)}
                                onChange={(e) =>
                                  setEditDraft({
                                    ...editDraft,
                                    config: {
                                      ...editDraft.config,
                                      min_sell_price_pence: Math.max(1, Math.round((Number(e.target.value) || 1) * 100)),
                                    },
                                  })
                                }
                              />
                            </div>
                          </div>
                        )}

                        <div>
                          <label className="block text-[11px] text-slate-500 mb-1">Email subject template</label>
                          <Input
                            value={editDraft.subject_template}
                            onChange={(e) => setEditDraft({ ...editDraft, subject_template: e.target.value })}
                          />
                        </div>

                        <div>
                          <label className="block text-[11px] text-slate-500 mb-1">Email body template</label>
                          <Textarea
                            rows={5}
                            value={editDraft.body_template}
                            onChange={(e) => setEditDraft({ ...editDraft, body_template: e.target.value })}
                          />
                          <p className="mt-1 font-mono text-[10px] text-slate-400">
                            {templateVariablesHint(rule.id)}
                          </p>
                        </div>

                        <div className="flex items-center justify-end gap-2 pt-1">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              setEditingPlaybook(null);
                              setEditDraft(null);
                            }}
                          >
                            <X className="h-3.5 w-3.5" />
                            Cancel
                          </Button>
                          <Button
                            variant="default"
                            size="sm"
                            disabled={savingRule}
                            onClick={() => void handleSaveRule(rule.id)}
                          >
                            <Save className="h-3.5 w-3.5" />
                            {savingRule ? 'Saving...' : 'Save Rule'}
                          </Button>
                        </div>
                      </div>
                    ) : null}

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
                );
              })}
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
      )}
    </div>
  );
}
