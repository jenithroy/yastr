import { useCallback, useEffect, useState } from 'react';
import { Code2, Eye, Pencil, RefreshCw, Save, ShieldCheck, X } from 'lucide-react';
import type { PlaybookName, Role } from '@yastr/ontology';
import {
  api,
  ApiError,
  describeFrozenCompile,
  type CompilePreviewItem,
  type CrmRulesPayload,
} from '../lib/api';
import { formatDateTime, formatMoney } from '../lib/utils';
import { CrosswalkPanel } from '../components/CrosswalkPanel';
import { CsvImporter } from '../components/CsvImporter';
import { RulePrPanel } from '../components/RulePrPanel';
import { Badge, Button, Card, Input, Textarea } from '../components/ui';

type RuleItem = CrmRulesPayload['rules'][number];

interface RuleEditDraft {
  enabled: boolean;
  config: Record<string, number>;
  subject_template: string;
  body_template: string;
}

export function RulesPage({ role }: { role: Role }) {
  const canEdit = role === 'owner' || role === 'admin';
  const [data, setData] = useState<CrmRulesPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [compiling, setCompiling] = useState(false);
  const [previewing, setPreviewing] = useState(false);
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
        `Compiled native playbooks: ${res.data.overdue_actions_upserted} overdue added (${res.data.overdue_actions_updated} refreshed), ${res.data.dormant_actions_upserted} dormant added, ${res.data.resolved_actions} resolved (${res.data.skipped_disputed} paused for dispute).`,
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

      {/* Identity Crosswalk & DQ Circuit Breakers (SPEC 03) */}
      <CrosswalkPanel canManage={canEdit} canOverride={role === 'owner'} />

      {/* Governed Rule Pull Requests & Release History (SPEC 02) */}
      <RulePrPanel canManage={canEdit} onRuleChanged={() => void loadRules()} />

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
          <Card className="p-8 text-center text-xs text-slate-500">Loading compiled rules...</Card>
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
                      <div className="flex items-center gap-2">
                        <Badge variant={rule.enabled ? 'success' : 'muted'}>
                          {rule.enabled ? 'Active' : 'Paused'}
                        </Badge>
                        {canEdit && !isEditing && (
                          <Button variant="outline" size="sm" onClick={() => startEdit(rule)}>
                            <Pencil className="h-3 w-3" />
                            Edit
                          </Button>
                        )}
                      </div>
                    </div>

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
                        ) : (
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
                            {rule.id === 'overdue_invoices'
                              ? 'Variables: {{contact_name}}, {{customer_name}}, {{invoice_number}}, {{due_date}}, {{days_overdue}}, {{amount_gbp}}'
                              : 'Variables: {{contact_name}}, {{customer_name}}, {{last_order_date}}, {{days_silent}}, {{avg_order_gbp}}'}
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
  );
}
