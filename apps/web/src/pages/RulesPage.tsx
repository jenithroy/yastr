import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Eye, PauseCircle, Pencil, PlayCircle, RefreshCw, ShieldAlert, ShieldCheck, Zap } from 'lucide-react';
import type { AutonomyTier, PlaybookName, Role } from '@yastr/ontology';
import {
  api,
  ApiError,
  describeFrozenCompile,
  type CompilePreviewItem,
  type CrmRulesPayload,
} from '../lib/api';
import {
  describeCompile,
  fromFieldText,
  RULE_SETTINGS,
  TEMPLATE_VARIABLES,
  toFieldText,
} from '../lib/rule-settings';
import { cn, formatDateTime, formatMoney, roleLabel } from '../lib/utils';
import { CatalogPanel } from '../components/CatalogPanel';
import { useConfirm } from '../components/Confirm';
import { CrosswalkPanel } from '../components/CrosswalkPanel';
import { CsvImporter } from '../components/CsvImporter';
import { RulePrPanel } from '../components/RulePrPanel';
import {
  Badge,
  Banner,
  Button,
  Card,
  Checkbox,
  Field,
  Input,
  PageHeader,
  Panel,
  Reveal,
  SectionTitle,
  Segmented,
  Select,
  Skeleton,
  Textarea,
  TextLink,
} from '../components/ui';

type RulesTab = 'playbooks' | 'prs' | 'catalog' | 'ingest';

type RuleItem = CrmRulesPayload['rules'][number];

/** Form fields hold text while they are being edited, so clearing one never snaps to a default. */
interface RuleEditDraft {
  enabled: boolean;
  autonomy_tier: AutonomyTier;
  max_auto_impact: string;
  max_auto_daily: string;
  settings: Record<string, string>;
  subject_template: string;
  body_template: string;
}

const MONEY = { money: true };

const TIER_LABELS: Record<AutonomyTier, string> = {
  0: 'Observe only',
  1: 'Draft & approve',
  2: 'Auto-Pilot',
};

export function RulesPage({ role }: { role: Role }) {
  const confirm = useConfirm();
  const canEdit = role === 'owner' || role === 'admin';
  const isOwner = role === 'owner';
  const canSeeCatalog = role === 'owner' || role === 'sales_rep';
  const [activeTab, setActiveTab] = useState<RulesTab>('playbooks');
  const [data, setData] = useState<CrmRulesPayload | null>(null);
  const [compiling, setCompiling] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [autopilotBusy, setAutopilotBusy] = useState<'toggle' | 'run' | null>(null);
  const [preview, setPreview] = useState<{ summary: string; items: CompilePreviewItem[] } | null>(null);
  const [editing, setEditing] = useState<{ id: PlaybookName; draft: RuleEditDraft } | null>(null);
  const [savingRule, setSavingRule] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadRules = useCallback(async () => {
    try {
      const res = await api.getCrmRules();
      setData(res.data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load rules');
    }
  }, []);

  useEffect(() => {
    void loadRules();
  }, [loadRules]);

  function clearMessages() {
    setError(null);
    setBanner(null);
  }

  function startEdit(rule: RuleItem) {
    clearMessages();
    setEditing({
      id: rule.id,
      draft: {
        enabled: rule.enabled,
        autonomy_tier: rule.autonomy_tier,
        max_auto_impact: toFieldText(MONEY, rule.max_auto_impact_pence),
        max_auto_daily: String(rule.max_auto_daily),
        settings: Object.fromEntries(
          RULE_SETTINGS[rule.id].map((s) => [s.key, toFieldText(s, rule.config[s.key])]),
        ),
        subject_template: rule.subject_template,
        body_template: rule.body_template,
      },
    });
  }

  async function handleSaveRule(e: FormEvent, rule: RuleItem) {
    e.preventDefault();
    if (!editing) return;
    const { draft } = editing;
    clearMessages();
    setSavingRule(true);
    try {
      await api.updateCrmRule(rule.id, {
        enabled: draft.enabled,
        autonomy_tier: draft.autonomy_tier,
        max_auto_impact_pence: fromFieldText(MONEY, draft.max_auto_impact),
        max_auto_daily: Number(draft.max_auto_daily),
        config: {
          ...rule.config,
          ...Object.fromEntries(
            RULE_SETTINGS[rule.id].map((s) => [s.key, fromFieldText(s, draft.settings[s.key] ?? '')]),
          ),
        },
        subject_template: draft.subject_template,
        body_template: draft.body_template,
      });
      setEditing(null);
      await loadRules();
      setBanner(`Saved ${rule.name}. Compile again to apply it to the Inbox.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save rule');
    } finally {
      setSavingRule(false);
    }
  }

  async function handleToggleAutopilot(nextPaused: boolean) {
    if (!data) return;
    if (!nextPaused) {
      const affected = data.rules.filter((r) => r.enabled && r.autonomy_tier === 2).map((r) => r.name);
      const ok = await confirm({
        title: 'Arm Auto-Pilot?',
        body:
          affected.length > 0
            ? `${affected.join(', ')} will send emails without review, within the £ and daily limits you set. You can pause it at any time.`
            : 'No playbook is set to Auto-Pilot yet, so nothing will send until you change one. After that, emails within its £ and daily limits go out without review.',
        confirmLabel: 'Arm Auto-Pilot',
      });
      if (!ok) return;
    }
    clearMessages();
    setAutopilotBusy('toggle');
    try {
      await api.toggleAutopilot(nextPaused);
      await loadRules();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to toggle auto-pilot');
    } finally {
      setAutopilotBusy(null);
    }
  }

  async function handleRunAutopilot() {
    clearMessages();
    setAutopilotBusy('run');
    try {
      const res = await api.runAutopilot();
      await loadRules();
      const s = res.data;
      if (s.paused) {
        setBanner('Auto-Pilot is paused, so nothing was sent.');
      } else if (s.dq_frozen) {
        setError('Auto-Pilot is blocked because a data-quality check has failed. See CSV & Crosswalk.');
      } else {
        setBanner(
          `Auto-Pilot sent ${s.executed}. Left in the Inbox: ${s.escalated_impact_cap} above the £ limit, ${s.escalated_daily_cap} over the daily limit, ${s.skipped_disputed} in dispute.`,
        );
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to run auto-pilot');
    } finally {
      setAutopilotBusy(null);
    }
  }

  async function handlePreview() {
    clearMessages();
    setPreviewing(true);
    try {
      const res = await api.compileNativePlaybooks({ dry_run: true });
      setPreview({
        summary: `${describeCompile(res.data)}. Nothing has been changed.${
          res.data.frozen ? ' A failed data-quality check is blocking real compiles.' : ''
        }`,
        items: res.data.preview ?? [],
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to preview playbooks');
    } finally {
      setPreviewing(false);
    }
  }

  async function handleCompile() {
    clearMessages();
    setCompiling(true);
    try {
      const res = await api.compileNativePlaybooks();
      setPreview(null);
      await loadRules();
      const frozenMsg = describeFrozenCompile(res.data);
      if (frozenMsg) setError(frozenMsg);
      else setBanner(`Compiled: ${describeCompile(res.data)}.`);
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

  const armed = data !== null && !data.autopilot_paused;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Rules & Code"
        subtitle="The rules that turn your ledger into Inbox actions, and the data they run on."
        actions={
          activeTab === 'playbooks' && (
            <>
              <Button variant="outline" loading={previewing} disabled={compiling} onClick={() => void handlePreview()}>
                <Eye className="h-4 w-4" />
                Preview changes
              </Button>
              <Button
                variant={editing ? 'outline' : 'default'}
                loading={compiling}
                disabled={previewing}
                onClick={() => void handleCompile()}
              >
                <RefreshCw className="h-4 w-4" />
                Compile playbooks
              </Button>
            </>
          )
        }
      />

      <Segmented ariaLabel="Rules views" value={activeTab} onChange={setActiveTab} options={tabs} />

      {activeTab === 'ingest' && (
        <div key="tab-ingest" className="yastr-screen-enter space-y-5">
          <CsvImporter onImported={() => void loadRules()} />
          <CrosswalkPanel canManage={canEdit} canOverride={isOwner} />
        </div>
      )}

      {activeTab === 'prs' && (
        <div key="tab-prs" className="yastr-screen-enter">
          <RulePrPanel
            canManage={canEdit}
            playbooks={data?.rules.map((r) => ({ id: r.id, name: r.name })) ?? []}
            onRuleChanged={() => void loadRules()}
          />
        </div>
      )}

      {activeTab === 'catalog' && canSeeCatalog && (
        <div key="tab-catalog" className="yastr-screen-enter">
          <CatalogPanel role={role} onChanged={() => void loadRules()} />
        </div>
      )}

      {activeTab === 'playbooks' && (
        <div key="tab-playbooks" className="yastr-screen-enter space-y-5">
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

          {data && (
            <Card className="relative overflow-hidden">
              {/* The armed tint cross-fades by opacity alone */}
              <div
                aria-hidden
                className={cn(
                  'pointer-events-none absolute inset-0 rounded-2xl bg-amber-500/[0.08] ring-1 ring-inset ring-amber-400/30 transition-opacity duration-200',
                  armed ? 'opacity-100' : 'opacity-0',
                )}
              />
              <div className="relative flex flex-wrap items-center justify-between gap-4 p-5">
                <div className="flex min-w-0 max-w-2xl items-start gap-3">
                  <span key={String(armed)} className="yastr-fade-in mt-0.5 shrink-0">
                    {armed ? (
                      <ShieldAlert className="h-4 w-4 text-amber-300" />
                    ) : (
                      <ShieldCheck className="h-4 w-4 text-zinc-400" />
                    )}
                  </span>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-sm font-semibold text-white">Auto-Pilot</h2>
                      <Badge variant={armed ? 'medium' : 'muted'}>{armed ? 'Armed' : 'Paused'}</Badge>
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-zinc-400">
                      {armed
                        ? 'Playbooks set to Auto-Pilot send within their £ and daily limits. Everything else waits in the Inbox.'
                        : 'Every action waits in the Inbox for a person to approve it.'}
                    </p>
                  </div>
                </div>

                {isOwner && (
                  <div className="flex flex-wrap items-center gap-2">
                    {armed && (
                      <Button
                        variant="outline"
                        size="sm"
                        loading={autopilotBusy === 'run'}
                        disabled={autopilotBusy !== null}
                        onClick={() => void handleRunAutopilot()}
                      >
                        <Zap className="h-3.5 w-3.5" />
                        Run now
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      loading={autopilotBusy === 'toggle'}
                      disabled={autopilotBusy !== null}
                      onClick={() => void handleToggleAutopilot(armed)}
                    >
                      {armed ? (
                        <>
                          <PauseCircle className="h-3.5 w-3.5" />
                          Pause
                        </>
                      ) : (
                        <>
                          <PlayCircle className="h-3.5 w-3.5" />
                          Arm Auto-Pilot
                        </>
                      )}
                    </Button>
                  </div>
                )}
              </div>
            </Card>
          )}

          <Reveal open={preview !== null}>
            {preview && (
              <Card className="p-5">
                <SectionTitle
                  hint={preview.summary}
                  actions={
                    <TextLink className="text-xs" onClick={() => setPreview(null)}>
                      Close
                    </TextLink>
                  }
                >
                  Preview
                </SectionTitle>
                {preview.items.length === 0 ? (
                  <p className="mt-3 text-xs text-zinc-500">The Inbox is already up to date.</p>
                ) : (
                  <div className="mt-3 max-h-72 divide-y divide-white/[0.06] overflow-y-auto">
                    {preview.items.map((item) => (
                      <div key={item.action_id} className="flex items-start justify-between gap-3 py-2.5 text-xs">
                        <div className="min-w-0">
                          <div className="font-medium text-zinc-100">{item.title}</div>
                          <div className="mt-0.5 truncate text-zinc-500">
                            To {item.draft.to}: {item.draft.subject}
                          </div>
                        </div>
                        <div className="flex shrink-0 flex-wrap justify-end gap-1.5">
                          <Badge variant="muted">{item.operation === 'insert' ? 'New' : 'Updated'}</Badge>
                          <Badge variant={item.urgency}>{item.urgency}</Badge>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </Card>
            )}
          </Reveal>

          {!data ? (
            !error && (
              <div className="grid grid-cols-1 gap-5 md:grid-cols-2" role="status" aria-label="Loading rules">
                {[0, 1, 2, 3].map((i) => (
                  <Skeleton key={i} className="h-56 rounded-2xl" />
                ))}
              </div>
            )
          ) : (
            <>
              <div className="yastr-stagger grid grid-cols-1 items-start gap-5 md:grid-cols-2">
                {data.rules.map((rule) => (
                  <Card key={rule.id} className="min-w-0 space-y-4 p-5">
                    <div>
                      <div className="flex items-start justify-between gap-3">
                        <h2 className="min-w-0 text-sm font-semibold leading-8 text-white">{rule.name}</h2>
                        {canEdit && (
                          <Button
                            variant="outline"
                            size="sm"
                            aria-expanded={editing?.id === rule.id}
                            onClick={() => (editing?.id === rule.id ? setEditing(null) : startEdit(rule))}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                            Edit
                          </Button>
                        )}
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        <Badge variant={rule.enabled ? 'success' : 'muted'}>{rule.enabled ? 'On' : 'Off'}</Badge>
                        <Badge variant={rule.autonomy_tier === 2 ? 'medium' : 'muted'}>
                          {TIER_LABELS[rule.autonomy_tier]}
                        </Badge>
                        <span className="font-mono text-[11px] text-zinc-500">{rule.version}</span>
                      </div>
                    </div>

                    <Panel className="break-words py-2.5 font-mono text-[11px] leading-relaxed text-zinc-300">
                      {rule.trigger}
                    </Panel>

                    <p className="text-xs leading-relaxed text-zinc-400">
                      {rule.autonomy_tier === 2 && (
                        <>
                          Sends up to{' '}
                          <span className="font-mono tabular-nums text-zinc-200">
                            £{(rule.max_auto_impact_pence / 100).toLocaleString('en-GB')}
                          </span>{' '}
                          per action, <span className="font-mono tabular-nums text-zinc-200">{rule.max_auto_daily}</span> a
                          day.{' '}
                        </>
                      )}
                      Approved by {rule.approvers.map(roleLabel).join(', ')}.
                    </p>

                    {/* Opens in place, in this card only */}
                    <Reveal open={editing?.id === rule.id}>
                      {editing?.id === rule.id && (
                        <RuleEditor
                          rule={rule}
                          draft={editing.draft}
                          isOwner={isOwner}
                          saving={savingRule}
                          onChange={(draft) => setEditing({ id: rule.id, draft })}
                          onCancel={() => setEditing(null)}
                          onSubmit={(e) => void handleSaveRule(e, rule)}
                        />
                      )}
                    </Reveal>

                    <dl className="grid grid-cols-3 gap-3 border-t border-white/[0.06] pt-4 text-xs">
                      <div>
                        <dt className="text-[11px] text-zinc-500">Open</dt>
                        <dd className="mt-0.5 font-mono font-medium tabular-nums text-white">{rule.stats.open}</dd>
                      </div>
                      <div>
                        <dt className="text-[11px] text-zinc-500">Completed</dt>
                        <dd className="mt-0.5 font-mono font-medium tabular-nums text-white">{rule.stats.completed}</dd>
                      </div>
                      <div className="min-w-0">
                        <dt className="text-[11px] text-zinc-500">Recovered</dt>
                        <dd className="mt-0.5 truncate font-mono font-medium tabular-nums text-emerald-300">
                          {formatMoney(rule.stats.recovered)}
                        </dd>
                      </div>
                    </dl>
                  </Card>
                ))}
              </div>

              <p className="text-[11px] leading-relaxed text-zinc-500">
                Rules schema <span className="font-mono">{data.schema_version}</span>.
                {data.last_sync_run && (
                  <>
                    {' '}
                    Last accounting sync {data.last_sync_run.status}
                    {data.last_sync_run.finished_at && <> on {formatDateTime(data.last_sync_run.finished_at)}</>} (
                    <span className="break-all font-mono">{data.last_sync_run.run_id}</span>).
                  </>
                )}{' '}
                Scheduled actions go out every 15 minutes.
              </p>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function RuleEditor({
  rule,
  draft,
  isOwner,
  saving,
  onChange,
  onCancel,
  onSubmit,
}: {
  rule: RuleItem;
  draft: RuleEditDraft;
  isOwner: boolean;
  saving: boolean;
  onChange: (draft: RuleEditDraft) => void;
  onCancel: () => void;
  onSubmit: (e: FormEvent) => void;
}) {
  return (
    <Panel>
      <form onSubmit={onSubmit} className="space-y-4">
        <Checkbox
          label="Playbook on"
          checked={draft.enabled}
          onChange={(e) => onChange({ ...draft, enabled: e.target.checked })}
        />

        <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2">
          {RULE_SETTINGS[rule.id].map((s) => (
            <Field key={s.key} label={s.label}>
              <Input
                type="number"
                min={s.min}
                max={s.max}
                step={s.money ? 0.01 : 1}
                value={draft.settings[s.key] ?? ''}
                onChange={(e) => onChange({ ...draft, settings: { ...draft.settings, [s.key]: e.target.value } })}
                required
              />
            </Field>
          ))}
        </div>

        <div className="grid grid-cols-1 items-end gap-3 border-t border-white/[0.06] pt-4 sm:grid-cols-2">
          <Field
            label="How it runs"
            className="sm:col-span-2"
            hint={!isOwner ? 'Only an owner can turn on Auto-Pilot.' : undefined}
          >
            <Select
              value={draft.autonomy_tier}
              onChange={(e) => onChange({ ...draft, autonomy_tier: Number(e.target.value) as AutonomyTier })}
            >
              <option value={0}>Observe only</option>
              <option value={1}>Draft &amp; approve</option>
              <option value={2} disabled={!isOwner}>
                Auto-Pilot, within limits
              </option>
            </Select>
          </Field>
          <Field label="Auto-Pilot limit per action (£)">
            <Input
              type="number"
              min={1}
              max={500_000}
              step={0.01}
              value={draft.max_auto_impact}
              onChange={(e) => onChange({ ...draft, max_auto_impact: e.target.value })}
              required
            />
          </Field>
          <Field label="Auto-Pilot sends per day">
            <Input
              type="number"
              min={1}
              max={500}
              step={1}
              value={draft.max_auto_daily}
              onChange={(e) => onChange({ ...draft, max_auto_daily: e.target.value })}
              required
            />
          </Field>
        </div>

        <div className="space-y-3 border-t border-white/[0.06] pt-4">
          <Field label="Email subject">
            <Input
              value={draft.subject_template}
              maxLength={240}
              onChange={(e) => onChange({ ...draft, subject_template: e.target.value })}
              required
            />
          </Field>
          <Field label="Email body">
            <Textarea
              rows={7}
              value={draft.body_template}
              maxLength={4000}
              onChange={(e) => onChange({ ...draft, body_template: e.target.value })}
              required
            />
          </Field>
          <p className="text-[11px] leading-relaxed text-zinc-500">
            You can use{' '}
            <span className="break-words font-mono text-zinc-400">
              {TEMPLATE_VARIABLES[rule.id].map((v) => `{{${v}}}`).join(', ')}
            </span>
          </p>
        </div>

        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" size="sm" loading={saving}>
            Save rule
          </Button>
        </div>
      </form>
    </Panel>
  );
}
