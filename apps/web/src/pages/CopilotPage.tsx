import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import {
  Brain,
  Database,
  Moon,
  Search,
  Send,
  Shield,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { Role } from '@yastr/ontology';
import {
  api,
  ApiError,
  type CopilotChatPayload,
  type CopilotDreamPayload,
  type CopilotRecalledMemory,
  type CopilotStatusPayload,
} from '../lib/api';
import { useToast } from '../components/Toast';
import {
  Badge,
  Banner,
  Button,
  Card,
  Checkbox,
  EmptyState,
  Input,
  PageHeader,
  Panel,
  RefreshButton,
  SectionTitle,
  Select,
  Skeleton,
} from '../components/ui';

interface ChatTurn {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  meta?: {
    model: string;
    latency_ms: number;
    storage_engine: 'ladybugdb' | 'd1_property_graph';
    logged_for_dreaming: boolean;
    grounding: CopilotChatPayload['grounding'];
  };
}

const STARTER_PROMPTS = [
  'Summarize our largest open £ exposure and which actions should be prioritized today.',
  'Which customer accounts are disputed, overdue, or showing risk signals?',
  'What operational preferences or decisions have been recalled from dreamed memory?',
  'Draft a concise, polite overdue invoice follow-up approach for high-value accounts.',
];

export function CopilotPage({ role }: { role: Role }) {
  const { pushToast } = useToast();
  const [status, setStatus] = useState<CopilotStatusPayload | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [selectedModel, setSelectedModel] = useState('llama3.1:8b');
  const [includeMemory, setIncludeMemory] = useState(true);
  const [logConversation, setLogConversation] = useState(true);

  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  // Memory recall search state
  const [memQuery, setMemQuery] = useState('');
  const [searchingMem, setSearchingMem] = useState(false);
  const [memResults, setMemResults] = useState<CopilotRecalledMemory[] | null>(null);

  // Dream cycle state
  const [dreaming, setDreaming] = useState<'dry' | 'live' | null>(null);
  const [lastDream, setLastDream] = useState<CopilotDreamPayload | null>(null);

  const loadStatus = useCallback(async () => {
    setLoadingStatus(true);
    try {
      const res = await api.getCopilotStatus();
      setStatus(res.data);
      setSelectedModel((prev) =>
        res.data.available_models.includes(prev)
          ? prev
          : (res.data.available_models[0] ?? res.data.default_model),
      );
    } catch (err) {
      pushToast('error', err instanceof ApiError ? err.message : 'Failed to check Local AI status');
    } finally {
      setLoadingStatus(false);
    }
  }, [pushToast]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [turns, sending]);

  async function sendPrompt(text: string) {
    const clean = text.trim();
    if (!clean || sending) return;
    setChatError(null);
    const userTurn: ChatTurn = { id: `u_${Date.now()}`, role: 'user', content: clean };
    const nextHistory = turns.slice(-10).map((t) => ({ role: t.role, content: t.content }));
    setTurns((prev) => [...prev, userTurn]);
    setDraft('');
    setSending(true);

    try {
      const res = await api.sendCopilotMessage({
        message: clean,
        history: nextHistory,
        model: selectedModel,
        include_memory: includeMemory,
        log_conversation: logConversation,
      });
      setTurns((prev) => [
        ...prev,
        {
          id: `a_${Date.now()}`,
          role: 'assistant',
          content: res.data.reply,
          meta: {
            model: res.data.model,
            latency_ms: res.data.latency_ms,
            storage_engine: res.data.storage_engine,
            logged_for_dreaming: res.data.logged_for_dreaming,
            grounding: res.data.grounding,
          },
        },
      ]);
      if (res.data.logged_for_dreaming) {
        void loadStatus();
      }
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : 'Copilot request failed';
      setChatError(msg);
      pushToast('error', msg);
    } finally {
      setSending(false);
    }
  }

  function handleComposerKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void sendPrompt(draft);
    }
  }

  async function handleMemorySearch(e: FormEvent) {
    e.preventDefault();
    if (!memQuery.trim()) return;
    setSearchingMem(true);
    try {
      const res = await api.searchCopilotMemories(memQuery.trim(), 8);
      setMemResults(res.data.items);
    } catch (err) {
      pushToast('error', err instanceof ApiError ? err.message : 'Memory search failed');
    } finally {
      setSearchingMem(false);
    }
  }

  async function handleDream(dryRun: boolean) {
    setDreaming(dryRun ? 'dry' : 'live');
    try {
      const res = await api.runCopilotDream(dryRun);
      setLastDream(res.data);
      pushToast(
        dryRun ? 'info' : 'success',
        dryRun
          ? `Dream dry run: ${res.data.episodes_processed} episode(s) analyzed, ${res.data.noop_chunks} no-op.`
          : `Dream complete: ${res.data.counts.new} new, ${res.data.counts.update} updated, ${res.data.counts.extend} extended, ${res.data.counts.derive} derived, ${res.data.counts.forget} forgotten.`,
      );
      if (!dryRun) {
        await loadStatus();
      }
    } catch (err) {
      pushToast('error', err instanceof ApiError ? err.message : 'Dreaming cycle failed');
    } finally {
      setDreaming(null);
    }
  }

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Governed Local AI · Read-Only Advisory"
        title="yastr Copilot"
        subtitle="Ask your live company ontology and dreamed LadybugDB memories using your PC's local Ollama models. Strictly RBAC-scoped — hidden fields never leave the policy gateway."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {status && (
              <>
                <Badge variant={status.online ? 'success' : 'high'}>
                  {status.online ? 'Local AI Online' : 'Local AI Offline'}
                </Badge>
                <Badge variant={status.graph_engine === 'ladybugdb' ? 'info' : 'muted'}>
                  {status.graph_engine === 'ladybugdb' ? 'LadybugDB Live' : 'D1 Graph'}
                </Badge>
              </>
            )}
            <RefreshButton loading={loadingStatus} onClick={() => void loadStatus()} />
          </div>
        }
      />

      {status && !status.online && (
        <Banner tone="warning">
          {status.error ||
            'Your local AI PC is currently unreachable. Ensure Ollama, the Local AI Gateway, and Cloudflare Tunnel are running.'}
        </Banner>
      )}

      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-12">
        {/* Main Copilot Chat Card */}
        <Card className="flex min-h-[600px] flex-col overflow-hidden xl:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] px-5 py-3.5">
            <div className="flex flex-wrap items-center gap-3">
              <div className="w-44">
                <Select
                  aria-label="Local Ollama model"
                  value={selectedModel}
                  disabled={!status || status.available_models.length === 0}
                  onChange={(e) => setSelectedModel(e.target.value)}
                >
                  {(status?.available_models.length ? status.available_models : [selectedModel]).map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </Select>
              </div>
              <Checkbox
                label="Recall memory"
                checked={includeMemory}
                onChange={(e) => setIncludeMemory(e.target.checked)}
              />
              <Checkbox
                label="Log to dreaming"
                checked={logConversation}
                onChange={(e) => setLogConversation(e.target.checked)}
              />
            </div>

            {turns.length > 0 && (
              <Button variant="ghost" size="sm" onClick={() => setTurns([])}>
                <Trash2 className="h-3.5 w-3.5" />
                Clear
              </Button>
            )}
          </div>

          <div className="flex-1 space-y-4 overflow-y-auto p-5">
            {turns.length === 0 ? (
              <div className="space-y-5 py-6">
                <EmptyState
                  icon={Sparkles}
                  title="Ask your Company Brain"
                  className="py-4"
                >
                  Grounded in your live {role.replace('_', ' ')} view of the ontology and your local
                  LadybugDB dreamed memories.
                  {status?.can_run_cypher && (
                    <>
                      {' '}
                      Tip: start with <code className="font-mono">/cypher MATCH ...</code> to explain a live
                      LadybugDB graph query.
                    </>
                  )}
                </EmptyState>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {STARTER_PROMPTS.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      disabled={sending || status?.online === false}
                      onClick={() => void sendPrompt(prompt)}
                      className="yastr-glass-soft yastr-btn yastr-focus rounded-xl p-3.5 text-left text-xs leading-relaxed text-zinc-200 hover:border-white/20 cursor-pointer disabled:opacity-50"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              turns.map((turn) => (
                <div
                  key={turn.id}
                  className={
                    turn.role === 'user'
                      ? 'ml-auto max-w-[85%] rounded-2xl yastr-accent-primary px-4 py-3 text-sm leading-relaxed'
                      : 'yastr-glass-soft max-w-[92%] space-y-2.5 rounded-2xl px-4 py-3.5 text-sm leading-relaxed text-zinc-100'
                  }
                >
                  <div className="whitespace-pre-wrap break-words">{turn.content}</div>
                  {turn.meta && (
                    <div className="space-y-2 border-t border-white/[0.08] pt-2 text-[11px] text-zinc-400">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono">
                        <span>{turn.meta.model}</span>
                        <span>{(turn.meta.latency_ms / 1000).toFixed(1)}s</span>
                        <span>{turn.meta.grounding.customers_loaded} accounts</span>
                        <span>{turn.meta.grounding.actions_loaded} actions</span>
                        <span>{turn.meta.grounding.memories_recalled} memories</span>
                        {turn.meta.logged_for_dreaming && <Badge variant="muted">Logged for dreaming</Badge>}
                      </div>
                      {turn.meta.grounding.recalled_memories.length > 0 && (
                        <details className="text-[11px]">
                          <summary className="cursor-pointer font-medium text-zinc-300">
                            Inspect recalled memories ({turn.meta.grounding.recalled_memories.length})
                          </summary>
                          <div className="mt-1.5 space-y-1.5">
                            {turn.meta.grounding.recalled_memories.map((m) => (
                              <div key={m.id} className="rounded-lg border border-white/[0.08] p-2">
                                <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-zinc-500">
                                  <span>{m.kind}</span>
                                  <span>score {m.score.toFixed(2)}</span>
                                </div>
                                <p className="mt-0.5 text-xs text-zinc-200">{m.content}</p>
                              </div>
                            ))}
                          </div>
                        </details>
                      )}
                    </div>
                  )}
                </div>
              ))
            )}

            {sending && (
              <Panel className="max-w-xs space-y-2">
                <div className="flex items-center gap-2 text-xs text-zinc-400">
                  <Sparkles className="h-3.5 w-3.5 animate-pulse text-blue-400" />
                  Thinking on {selectedModel}…
                </div>
                <Skeleton className="h-3 w-3/4" />
                <Skeleton className="h-3 w-1/2" />
              </Panel>
            )}
            <div ref={bottomRef} />
          </div>

          {chatError && (
            <div className="px-5 pb-2">
              <Banner tone="error" onDismiss={() => setChatError(null)}>
                {chatError}
              </Banner>
            </div>
          )}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void sendPrompt(draft);
            }}
            className="border-t border-white/[0.08] p-4"
          >
            <div className="flex items-end gap-2.5">
              <textarea
                rows={2}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={handleComposerKeyDown}
                disabled={sending || status?.online === false}
                placeholder="Ask about accounts, overdue exposure, draft strategy, or recalled decisions… (Enter to send)"
                className="yastr-field flex-1 resize-none rounded-xl px-3.5 py-2.5 text-sm leading-relaxed"
              />
              <Button
                type="submit"
                loading={sending}
                disabled={!draft.trim() || status?.online === false}
                className="h-10 px-5"
              >
                <Send className="h-4 w-4" />
                Send
              </Button>
            </div>
            <div className="mt-2 flex items-center gap-1.5 text-[11px] text-zinc-500">
              <Shield className="h-3 w-3 shrink-0" />
              Read-only advisory. Hidden fields for <span className="font-mono">{role}</span> are stripped before
              prompting.
            </div>
          </form>
        </Card>

        {/* Right Column: Dreaming Memory & Recall */}
        <div className="space-y-5 xl:col-span-4">
          <Card className="space-y-4 p-5">
            <SectionTitle
              icon={Moon}
              hint="Inbox approvals, draft edits, and dismissals automatically log as raw episodes for 02:30 AM consolidation."
            >
              Outcome Dreaming
            </SectionTitle>

            {loadingStatus && !status ? (
              <div className="grid grid-cols-2 gap-2.5">
                <Skeleton className="h-16" />
                <Skeleton className="h-16" />
              </div>
            ) : status?.memory_stats ? (
              <div className="grid grid-cols-2 gap-2.5 text-xs">
                <Panel className="py-2.5">
                  <div className="text-[11px] text-zinc-500">Active memories</div>
                  <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-white">
                    {status.memory_stats.active}
                  </div>
                </Panel>
                <Panel className="py-2.5">
                  <div className="text-[11px] text-zinc-500">Pending episodes</div>
                  <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-white">
                    {status.memory_stats.pending_episodes}
                  </div>
                </Panel>
                <Panel className="py-2.5">
                  <div className="text-[11px] text-zinc-500">Dreamed episodes</div>
                  <div className="mt-1 font-mono text-base font-semibold tabular-nums text-zinc-200">
                    {status.memory_stats.dreamed_episodes}
                  </div>
                </Panel>
                <Panel className="py-2.5">
                  <div className="text-[11px] text-zinc-500">Graph edges</div>
                  <div className="mt-1 font-mono text-base font-semibold tabular-nums text-zinc-200">
                    {status.memory_stats.edges_total}
                  </div>
                </Panel>
              </div>
            ) : (
              <p className="text-xs text-zinc-500">Connect your Local AI PC to view live memory counts.</p>
            )}

            {status?.can_trigger_dream && (
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  loading={dreaming === 'dry'}
                  disabled={dreaming !== null || !status.online}
                  onClick={() => void handleDream(true)}
                >
                  Dry-run dream
                </Button>
                <Button
                  size="sm"
                  loading={dreaming === 'live'}
                  disabled={dreaming !== null || !status.online}
                  onClick={() => void handleDream(false)}
                >
                  <Brain className="h-3.5 w-3.5" />
                  Dream now
                </Button>
              </div>
            )}

            {lastDream && (
              <Panel className="space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-white">
                    {lastDream.dry_run ? 'Dream preview' : 'Last dream run'}
                  </span>
                  <span className="font-mono text-[11px] text-zinc-500">
                    {(lastDream.duration_ms / 1000).toFixed(1)}s
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5 font-mono text-[11px]">
                  <Badge variant="success">{lastDream.counts.new} new</Badge>
                  <Badge variant="info">{lastDream.counts.update} update</Badge>
                  <Badge variant="default">{lastDream.counts.extend} extend</Badge>
                  <Badge variant="medium">{lastDream.counts.derive} derive</Badge>
                  <Badge variant="muted">{lastDream.counts.forget} forget</Badge>
                  <Badge variant="muted">{lastDream.noop_chunks} no-op</Badge>
                </div>
                {lastDream.applied_operations.slice(0, 4).map((op, idx) => (
                  <div key={idx} className="border-t border-white/[0.06] pt-1.5 text-[11px] text-zinc-300">
                    <span className="font-mono uppercase text-zinc-500">{op.op}:</span> {op.detail}
                  </div>
                ))}
              </Panel>
            )}
          </Card>

          <Card className="space-y-3.5 p-5">
            <SectionTitle icon={Database} hint="Hybrid semantic + lexical recall over memory.lbug.">
              Recall memories
            </SectionTitle>
            <form onSubmit={(e) => void handleMemorySearch(e)} className="flex gap-2">
              <Input
                value={memQuery}
                onChange={(e) => setMemQuery(e.target.value)}
                placeholder="Search decisions, tone, accounts…"
                disabled={!status?.online}
              />
              <Button
                type="submit"
                variant="outline"
                size="sm"
                loading={searchingMem}
                disabled={!memQuery.trim() || !status?.online}
              >
                <Search className="h-3.5 w-3.5" />
              </Button>
            </form>

            {memResults !== null && (
              memResults.length === 0 ? (
                <p className="text-xs text-zinc-500">No active memories matched that query yet.</p>
              ) : (
                <div className="max-h-72 space-y-2 overflow-y-auto">
                  {memResults.map((m) => (
                    <Panel key={m.id} className="space-y-1.5 py-2.5 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <Badge variant="muted">{m.kind}</Badge>
                        <span className="font-mono text-[10px] text-zinc-500">
                          {Math.round(m.score * 100)}% match
                        </span>
                      </div>
                      <p className="leading-relaxed text-zinc-200">{m.content}</p>
                      {m.related && m.related.length > 0 && (
                        <div className="flex flex-wrap gap-1 pt-0.5">
                          {m.related.slice(0, 2).map((rel, i) => (
                            <Badge key={i} variant="info" className="font-mono text-[10px]">
                              {rel.relation}
                            </Badge>
                          ))}
                        </div>
                      )}
                    </Panel>
                  ))}
                </div>
              )
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
