import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  ArrowRight,
  Calculator,
  Check,
  Code2,
  Copy,
  Database,
  GitBranch,
  Link2,
  Lock,
  Network,
  Pause,
  Play,
  Plus,
  Shield,
  SlidersHorizontal,
  Terminal,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { canAuthorOntology, type Money, type Role } from '@yastr/ontology';
import {
  api,
  ApiError,
  type OntologyCypherPayload,
  type OntologyEntityCustomProperty,
  type OntologyManifestPayload,
  type OntologyQueryItem,
  type OntologyQueryPayload,
  type OntologySchemaGraphPayload,
  type OntologySchemaNode,
  type OntologySelectableEntity,
  type OntologyShortestPathPayload,
  type OntologyTraversalNode,
  type OntologyTraversalPayload,
  type OntologyTriggerItem,
  type OntologyTriggerRunPayload,
} from '../lib/api';
import { playbookLabel } from '../lib/playbooks';
import { cn, formatDateTime, formatMoney } from '../lib/utils';
import { DOMAINS, RING_LIMIT, SchemaGraph, TraversalGraph } from '../components/OntologyGraphs';
import { useToast } from '../components/Toast';
import {
  Badge,
  Banner,
  Button,
  Card,
  Checkbox,
  EmptyState,
  Field,
  IconButton,
  Input,
  PageHeader,
  Panel,
  RefreshButton,
  Reveal,
  SectionTitle,
  Segmented,
  Select,
  Skeleton,
  SkeletonRows,
  TextLink,
} from '../components/ui';

type ExplorerMode = 'schema' | 'traverse' | 'api' | 'triggers';
type TraversableType = 'customer' | 'product' | 'supplier';
type CustomPropValueType = 'string' | 'number' | 'boolean' | 'enum' | 'date';
type DerivedUnitType = 'number' | 'gbp' | 'pct' | 'days' | 'ratio';
type QueryObjectType = 'customer' | 'product' | 'supplier' | 'invoice' | 'action';
type QueryOp = 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains';

const DERIVED_FORMULA_PRESETS: Record<
  TraversableType,
  Array<{ label: string; key: string; expression: string; unit: DerivedUnitType }>
> = {
  customer: [
    {
      label: 'Credit Utilization %',
      key: 'credit_util_pct',
      expression: 'round((open_balance_gbp / credit_limit_gbp) * 100, 1)',
      unit: 'pct',
    },
    {
      label: 'Credit Headroom (£)',
      key: 'credit_headroom_gbp',
      expression: 'max(credit_limit_gbp - open_balance_gbp, 0)',
      unit: 'gbp',
    },
  ],
  product: [
    {
      label: 'Stock Retail Value',
      key: 'stock_value_gbp',
      expression: 'round(sell_price_gbp * stock_qty, 2)',
      unit: 'gbp',
    },
    {
      label: 'Stock Coverage Ratio',
      key: 'stock_cover_ratio',
      expression: 'round(stock_qty / max(reorder_point, 1), 2)',
      unit: 'ratio',
    },
  ],
  supplier: [
    {
      label: 'Safety Lead Window',
      key: 'safety_lead_days',
      expression: 'lead_time_days + 3',
      unit: 'days',
    },
  ],
};

const CYPHER_PRESETS: Array<{ label: string; cypher: string }> = [
  {
    label: 'Customers & open invoices',
    cypher: `MATCH (c:OntologyNode)-[r:ONTOLOGY_EDGE {link_type: 'OWES'}]->(i:OntologyNode)\nWHERE c.entity_type = 'customer'\nRETURN c.label AS customer, i.label AS invoice, i.status AS status\nLIMIT 25`,
  },
  {
    label: 'Supplier → Product → Action',
    cypher: `MATCH (s:OntologyNode {entity_type: 'supplier'})-[:ONTOLOGY_EDGE]->(p:OntologyNode {entity_type: 'product'})-[:ONTOLOGY_EDGE]->(a:OntologyNode {entity_type: 'action'})\nRETURN s.label AS supplier, p.label AS product, a.label AS action\nLIMIT 25`,
  },
  {
    label: 'Most connected nodes',
    cypher: `MATCH (n:OntologyNode)-[r:ONTOLOGY_EDGE]-(m:OntologyNode)\nRETURN n.entity_type AS type, n.label AS entity, COUNT(r) AS degree\nORDER BY degree DESC\nLIMIT 15`,
  },
];

const HOP_OPTIONS = [
  { id: '1', label: '1 hop' },
  { id: '2', label: '2 hops' },
  { id: '3', label: '3 hops' },
] as const;

const MODES = [
  { id: 'schema', label: 'Schema & Lineage', icon: Network },
  { id: 'traverse', label: 'Entity Traversal', icon: GitBranch },
  { id: 'api', label: 'Query & Agent API', icon: Terminal },
  { id: 'triggers', label: 'Declarative Triggers', icon: Zap },
] as const;

const QUERY_OPS: Array<{ id: QueryOp; label: string }> = [
  { id: 'contains', label: 'contains' },
  { id: 'eq', label: 'is (=)' },
  { id: 'neq', label: 'is not (≠)' },
  { id: 'gt', label: 'more than (>)' },
  { id: 'gte', label: 'at least (≥)' },
  { id: 'lt', label: 'less than (<)' },
  { id: 'lte', label: 'at most (≤)' },
];

/** The operator as it reads mid-sentence: "at least", without the symbol. */
function operatorText(op: string): string {
  return QUERY_OPS.find((o) => o.id === op)?.label.replace(/ \(.+\)$/, '') ?? op;
}

const EFFECT_LABELS: Record<OntologyTriggerItem['effect_type'], string> = {
  create_task: 'Create a follow-up task',
  set_dispute_pause: 'Pause automated chases',
  set_custom_property: 'Set a custom property',
};

const RUN_STATUS_LABELS: Record<OntologyTriggerRunPayload['results'][number]['status'], string> = {
  fired: 'Fired',
  would_fire: 'Would fire',
  skipped_already_fired: 'Already fired',
  error: 'Error',
};

function renderPropValue(val: unknown): string {
  if (val === null || val === undefined || val === '') return '—';
  if (typeof val === 'boolean') return val ? 'Yes' : 'No';
  if (typeof val === 'object' && 'amount' in (val as Record<string, unknown>)) {
    return formatMoney(val as Money);
  }
  return String(val);
}

/** Numbers for numeric comparisons, booleans for true/false, text for everything else. */
function typedFilterValue(raw: string, op: QueryOp): string | number | boolean {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  if (raw !== '' && ['gt', 'gte', 'lt', 'lte'].includes(op) && !Number.isNaN(Number(raw))) return Number(raw);
  return raw;
}

function shellQuote(json: string): string {
  return `'${json.replace(/'/g, `'\\''`)}'`;
}

/** Every field a filter or trigger can use on one record type. */
function FieldOptions({ node }: { node: OntologySchemaNode | undefined }) {
  if (!node) return null;
  return (
    <>
      {node.visible_fields.map((f) => (
        <option key={f} value={f}>
          {f}
        </option>
      ))}
      {(node.custom_properties ?? []).map((cp) => (
        <option key={`custom.${cp.key}`} value={`custom.${cp.key}`}>
          custom.{cp.key}
        </option>
      ))}
      {(node.custom_derived_functions ?? []).map((df) => (
        <option key={`derived.${df.key}`} value={`derived.${df.key}`}>
          derived.{df.key}
        </option>
      ))}
    </>
  );
}

function CodeBlock({ title, code, onCopy }: { title: string; code: string; onCopy: () => void }) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-zinc-300">{title}</span>
        <Button type="button" variant="ghost" size="sm" className="-my-1" onClick={onCopy}>
          <Copy className="h-3.5 w-3.5" />
          Copy
        </Button>
      </div>
      <pre
        tabIndex={0}
        className="yastr-focus overflow-x-auto rounded-xl border border-white/[0.08] bg-black/40 p-3 font-mono text-[11px] leading-relaxed text-zinc-300"
      >
        {code}
      </pre>
    </div>
  );
}

function Tag({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex max-w-full items-center gap-1 break-all rounded-md border border-white/10 bg-white/[0.04] px-2 py-0.5 font-mono text-[11px] text-zinc-300',
        className,
      )}
    >
      {children}
    </span>
  );
}

export function OntologyPage({
  role,
  onOpenCustomer,
}: {
  role: Role;
  onOpenCustomer: (customerId: string) => void;
}) {
  const { pushToast } = useToast();
  const canEditLinks = canAuthorOntology(role);
  const [mode, setMode] = useState<ExplorerMode>('schema');
  const [graph, setGraph] = useState<OntologySchemaGraphPayload | null>(null);
  const [selectedSchemaType, setSelectedSchemaType] = useState<string>('customer');
  const [loadingGraph, setLoadingGraph] = useState(true);
  const [graphError, setGraphError] = useState<string | null>(null);

  // Traversal state
  const [entityType, setEntityType] = useState<TraversableType>('customer');
  const [entities, setEntities] = useState<OntologySelectableEntity[] | null>(null);
  const [selectedEntityId, setSelectedEntityId] = useState<string>('');
  const [traversalHops, setTraversalHops] = useState<'1' | '2' | '3'>('1');
  const [traversal, setTraversal] = useState<OntologyTraversalPayload | null>(null);
  const [inspectedNode, setInspectedNode] = useState<OntologyTraversalNode | null>(null);
  const [loadingTraversal, setLoadingTraversal] = useState(false);
  const entityRequest = useRef(0);
  const traversalRequest = useRef(0);

  // Shortest-path finder state
  const [showPathFinder, setShowPathFinder] = useState(false);
  const [pathTargetType, setPathTargetType] = useState<TraversableType>('customer');
  const [pathTargetEntities, setPathTargetEntities] = useState<OntologySelectableEntity[]>([]);
  const [pathTargetId, setPathTargetId] = useState('');
  const [findingPath, setFindingPath] = useState(false);
  const [shortestPath, setShortestPath] = useState<OntologyShortestPathPayload | null>(null);

  // LadybugDB Cypher console state
  const [cypherText, setCypherText] = useState(CYPHER_PRESETS[0]!.cypher);
  const [runningCypher, setRunningCypher] = useState(false);
  const [cypherResult, setCypherResult] = useState<OntologyCypherPayload | null>(null);
  const [cypherError, setCypherError] = useState<string | null>(null);

  // Custom link creation state
  const [showLinkForm, setShowLinkForm] = useState(false);
  const [linkLabel, setLinkLabel] = useState('RELATED_TO');
  const [targetType, setTargetType] = useState<TraversableType>('customer');
  const [targetEntities, setTargetEntities] = useState<OntologySelectableEntity[]>([]);
  const [targetId, setTargetId] = useState('');
  const [savingLink, setSavingLink] = useState(false);

  // Pillar 2: Custom property schema designer state
  const [showPropForm, setShowPropForm] = useState(false);
  const [propLabel, setPropLabel] = useState('');
  const [propKey, setPropKey] = useState('');
  const [propKeyTouched, setPropKeyTouched] = useState(false);
  const [propType, setPropType] = useState<CustomPropValueType>('enum');
  const [propEnumRaw, setPropEnumRaw] = useState('VIP, Standard, Wholesale');
  const [propHideSalesRep, setPropHideSalesRep] = useState(false);
  const [propHideCreditControl, setPropHideCreditControl] = useState(false);
  const [savingPropDef, setSavingPropDef] = useState(false);

  // Pillar 5: Derived Function Formula Designer state
  const [showFnForm, setShowFnForm] = useState(false);
  const [fnLabel, setFnLabel] = useState('');
  const [fnKey, setFnKey] = useState('');
  const [fnKeyTouched, setFnKeyTouched] = useState(false);
  const [fnExpr, setFnExpr] = useState('');
  const [fnUnit, setFnUnit] = useState<DerivedUnitType>('pct');
  const [savingFnDef, setSavingFnDef] = useState(false);

  // Pillar 2: Entity custom property values editor state
  const [propDrafts, setPropDrafts] = useState<Record<string, string>>({});
  const [savingPropKey, setSavingPropKey] = useState<string | null>(null);

  // Pillar 3: Governed Query & Agent API Playground state
  const [queryObjType, setQueryObjType] = useState<QueryObjectType>('customer');
  const [queryField, setQueryField] = useState<string>('');
  const [queryOp, setQueryOp] = useState<QueryOp>('contains');
  const [queryValue, setQueryValue] = useState<string>('');
  const [queryIncludeLinks, setQueryIncludeLinks] = useState<boolean>(true);
  const [queryResult, setQueryResult] = useState<OntologyQueryPayload | null>(null);
  const [runningQuery, setRunningQuery] = useState(false);
  const [showRawJson, setShowRawJson] = useState(false);
  const [manifest, setManifest] = useState<OntologyManifestPayload | null>(null);
  const [mcpHandshake, setMcpHandshake] = useState<{
    protocolVersion: string;
    serverName: string;
    tools: string[];
  } | null>(null);
  const [testingMcp, setTestingMcp] = useState(false);
  const openedApiTab = useRef(false);

  // Pillar 6: Declarative Triggers state
  const [triggers, setTriggers] = useState<OntologyTriggerItem[] | null>(null);
  const [loadingTriggers, setLoadingTriggers] = useState(false);
  const [trgName, setTrgName] = useState('');
  const [trgObjType, setTrgObjType] = useState<TraversableType>('customer');
  const [trgField, setTrgField] = useState('terms_days');
  const [trgOp, setTrgOp] = useState<QueryOp>('gte');
  const [trgValue, setTrgValue] = useState('30');
  const [trgEffectType, setTrgEffectType] = useState<
    'create_task' | 'set_dispute_pause' | 'set_custom_property'
  >('create_task');
  const [trgTitleTemplate, setTrgTitleTemplate] = useState(
    'Review {{name}} account terms & exposure',
  );
  const [trgDueDays, setTrgDueDays] = useState('3');
  const [trgCooldownDays, setTrgCooldownDays] = useState('');
  const [trgPropKey, setTrgPropKey] = useState('');
  const [trgPropVal, setTrgPropVal] = useState('');
  const [savingTrigger, setSavingTrigger] = useState(false);
  const [runningTrigger, setRunningTrigger] = useState<{ id: string; dryRun: boolean } | null>(null);
  const [lastTriggerRun, setLastTriggerRun] = useState<OntologyTriggerRunPayload | null>(null);

  const loadGraph = useCallback(async () => {
    setLoadingGraph(true);
    setGraphError(null);
    try {
      const res = await api.getOntologyGraph();
      setGraph(res.data);
      setSelectedSchemaType((prev) =>
        res.data.nodes.some((n) => n.type === prev) ? prev : (res.data.nodes[0]?.type ?? prev),
      );
    } catch (err) {
      setGraphError(err instanceof ApiError ? err.message : 'Failed to load the ontology');
    } finally {
      setLoadingGraph(false);
    }
  }, []);

  useEffect(() => {
    void loadGraph();
  }, [loadGraph]);

  /** Switch the record type and pick a record in one step, so a stale id is never requested. */
  const openEntityType = useCallback(async (t: TraversableType, preferredId?: string) => {
    const request = ++entityRequest.current;
    setEntityType(t);
    setEntities(null);
    setSelectedEntityId('');
    setShowLinkForm(false);
    let items: OntologySelectableEntity[] = [];
    try {
      items = (await api.listOntologyEntities(t)).data.items;
    } catch (err) {
      if (request !== entityRequest.current) return;
      pushToast('error', err instanceof ApiError ? err.message : `Failed to load ${t} records`);
    }
    if (request !== entityRequest.current) return;
    setEntities(items);
    const nextId = items.find((i) => i.id === preferredId)?.id ?? items[0]?.id ?? '';
    setSelectedEntityId(nextId);
    if (!nextId) {
      setTraversal(null);
      setInspectedNode(null);
    }
  }, [pushToast]);

  useEffect(() => {
    if (mode === 'traverse' && entities === null && entityRequest.current === 0) {
      void openEntityType(entityType);
    }
  }, [mode, entities, entityType, openEntityType]);

  const buildCurrentQueryPayload = useCallback(() => {
    const trimmedVal = queryValue.trim();
    return {
      object_type: queryObjType,
      filters:
        queryField && trimmedVal !== ''
          ? [{ field: queryField, op: queryOp, value: typedFilterValue(trimmedVal, queryOp) }]
          : [],
      include_links: queryIncludeLinks,
      include_custom_properties: true,
      limit: 25,
    };
  }, [queryObjType, queryField, queryOp, queryValue, queryIncludeLinks]);

  const runPlaygroundQuery = useCallback(async () => {
    setRunningQuery(true);
    try {
      const res = await api.queryOntology(buildCurrentQueryPayload());
      setQueryResult(res.data);
    } catch (err) {
      pushToast('error', err instanceof ApiError ? err.message : 'Ontology query failed');
    } finally {
      setRunningQuery(false);
    }
  }, [buildCurrentQueryPayload, pushToast]);

  const runMcpHandshakeTest = useCallback(async () => {
    setTestingMcp(true);
    try {
      const [initRes, toolsRes] = await Promise.all([
        api.callMcpRpc<{ protocolVersion: string; serverInfo: { name: string } }>('initialize', {
          clientInfo: { name: 'yastr-explorer', version: '0.1.0' },
        }),
        api.callMcpRpc<{ tools: Array<{ name: string }> }>('tools/list'),
      ]);
      const failure = initRes.error ?? toolsRes.error;
      if (failure || !initRes.result || !toolsRes.result) {
        setMcpHandshake(null);
        pushToast('error', failure?.message ?? 'The MCP server replied without a result');
        return;
      }
      setMcpHandshake({
        protocolVersion: initRes.result.protocolVersion,
        serverName: initRes.result.serverInfo.name,
        tools: toolsRes.result.tools.map((t) => t.name),
      });
      pushToast('success', 'MCP handshake and tool discovery succeeded');
    } catch (err) {
      pushToast('error', err instanceof ApiError ? err.message : 'MCP handshake failed');
    } finally {
      setTestingMcp(false);
    }
  }, [pushToast]);

  // First visit to the API tab: fetch the manifest and show an unfiltered query
  useEffect(() => {
    if (mode !== 'api' || openedApiTab.current) return;
    openedApiTab.current = true;
    api
      .getOntologyManifest()
      .then((res) => setManifest(res.data))
      .catch((err) => {
        pushToast('error', err instanceof ApiError ? err.message : 'Failed to load the API manifest');
      });
    void runPlaygroundQuery();
  }, [mode, runPlaygroundQuery, pushToast]);

  const loadTriggers = useCallback(async () => {
    if (!canEditLinks) return;
    setLoadingTriggers(true);
    try {
      const res = await api.listOntologyTriggers();
      setTriggers(res.data.items);
    } catch (err) {
      pushToast('error', err instanceof ApiError ? err.message : 'Failed to load triggers');
    } finally {
      setLoadingTriggers(false);
    }
  }, [canEditLinks, pushToast]);

  useEffect(() => {
    if (mode === 'triggers') {
      void loadTriggers();
    }
  }, [mode, loadTriggers]);

  async function handleCreateTrigger(e: FormEvent) {
    e.preventDefault();
    if (!trgName.trim() || !trgField.trim() || trgValue.trim() === '') return;
    const effect =
      trgEffectType === 'create_task'
        ? {
            effect_type: 'create_task' as const,
            title_template: trgTitleTemplate.trim(),
            due_in_days: Number(trgDueDays),
          }
        : trgEffectType === 'set_dispute_pause'
          ? {
              effect_type: 'set_dispute_pause' as const,
              dispute_paused: true,
              reason_template: trgTitleTemplate.trim() || `Triggered by ${trgName.trim()}`,
            }
          : {
              effect_type: 'set_custom_property' as const,
              property_key: trgPropKey.trim(),
              value: trgPropVal.trim(),
            };

    setSavingTrigger(true);
    try {
      const parsedCooldown =
        trgCooldownDays.trim() === '' ? null : Number.parseInt(trgCooldownDays.trim(), 10);
      await api.createOntologyTrigger({
        name: trgName.trim(),
        object_type: trgObjType,
        cooldown_days:
          parsedCooldown && Number.isFinite(parsedCooldown) && parsedCooldown > 0
            ? parsedCooldown
            : null,
        conditions: [{ field: trgField, op: trgOp, value: typedFilterValue(trgValue.trim(), trgOp) }],
        effect,
      });
      pushToast('success', `Created trigger "${trgName.trim()}"`);
      setTrgName('');
      setTrgCooldownDays('');
      await loadTriggers();
    } catch (err) {
      pushToast('error', err instanceof ApiError ? err.message : 'Failed to create trigger');
    } finally {
      setSavingTrigger(false);
    }
  }

  async function handleRunTrigger(id: string, dryRun: boolean) {
    setRunningTrigger({ id, dryRun });
    try {
      const res = await api.runOntologyTrigger(id, dryRun);
      setLastTriggerRun(res.data);
      pushToast(
        dryRun ? 'info' : 'success',
        dryRun
          ? `Dry run matched ${res.data.matched_count} ${res.data.object_type} record${res.data.matched_count === 1 ? '' : 's'}. Nothing was changed.`
          : `Trigger run: ${res.data.fired_count} fired, ${res.data.skipped_already_fired} had already fired`,
      );
      if (!dryRun) await loadTriggers();
    } catch (err) {
      pushToast('error', err instanceof ApiError ? err.message : 'Trigger execution failed');
    } finally {
      setRunningTrigger(null);
    }
  }

  async function handleToggleTrigger(trg: OntologyTriggerItem) {
    try {
      await api.updateOntologyTrigger(trg.id, { enabled: !trg.enabled });
      await loadTriggers();
    } catch (err) {
      pushToast('error', err instanceof ApiError ? err.message : 'Failed to update trigger');
    }
  }

  async function handleDeleteTrigger(id: string) {
    try {
      await api.deleteOntologyTrigger(id);
      pushToast('info', 'Trigger deleted');
      if (lastTriggerRun?.trigger_id === id) setLastTriggerRun(null);
      await loadTriggers();
    } catch (err) {
      pushToast('error', err instanceof ApiError ? err.message : 'Failed to delete trigger');
    }
  }

  async function handleResetTriggerHistory(trg: OntologyTriggerItem) {
    try {
      const res = await api.resetOntologyTriggerHistory(trg.id);
      pushToast('info', `Cleared ${res.data.cleared} execution record${res.data.cleared === 1 ? '' : 's'} for "${trg.name}"`);
      await loadTriggers();
    } catch (err) {
      pushToast('error', err instanceof ApiError ? err.message : 'Failed to reset trigger history');
    }
  }

  const runTraversal = useCallback(
    async (t: TraversableType, id: string, hops = Number(traversalHops)) => {
      const request = ++traversalRequest.current;
      setLoadingTraversal(true);
      try {
        const res = await api.traverseOntologyEntity(t, id, hops);
        if (request !== traversalRequest.current) return;
        setTraversal(res.data);
        setInspectedNode(res.data.root);
        const drafts: Record<string, string> = {};
        for (const cp of res.data.custom_properties ?? []) {
          drafts[cp.key] = cp.value === null || cp.value === undefined ? '' : String(cp.value);
        }
        setPropDrafts(drafts);
      } catch (err) {
        if (request !== traversalRequest.current) return;
        setTraversal(null);
        setInspectedNode(null);
        pushToast('error', err instanceof ApiError ? err.message : 'Unable to load that record');
      } finally {
        if (request === traversalRequest.current) setLoadingTraversal(false);
      }
    },
    [pushToast, traversalHops],
  );

  useEffect(() => {
    if (mode === 'traverse' && selectedEntityId) {
      void runTraversal(entityType, selectedEntityId, Number(traversalHops));
    }
  }, [mode, entityType, selectedEntityId, traversalHops, runTraversal]);

  useEffect(() => {
    if (!showPathFinder) return;
    api
      .listOntologyEntities(pathTargetType)
      .then((res) => {
        setPathTargetEntities(res.data.items);
        setPathTargetId(res.data.items[0]?.id ?? '');
      })
      .catch(() => {
        setPathTargetEntities([]);
        setPathTargetId('');
      });
  }, [showPathFinder, pathTargetType]);

  async function handleFindShortestPath(e: FormEvent) {
    e.preventDefault();
    if (!traversal || !pathTargetId) return;
    setFindingPath(true);
    try {
      const res = await api.findOntologyShortestPath({
        from_id: traversal.root.id,
        to_id: pathTargetId,
        max_hops: 5,
      });
      setShortestPath(res.data);
      if (!res.data.found) {
        pushToast('info', 'No path found within 5 hops between those records');
      }
    } catch (err) {
      pushToast('error', err instanceof ApiError ? err.message : 'Shortest-path lookup failed');
    } finally {
      setFindingPath(false);
    }
  }

  async function handleRunCypher(e: FormEvent) {
    e.preventDefault();
    if (!cypherText.trim()) return;
    setRunningCypher(true);
    setCypherError(null);
    try {
      const res = await api.runOntologyCypher({ cypher: cypherText.trim(), limit: 50 });
      setCypherResult(res.data);
    } catch (err) {
      setCypherResult(null);
      setCypherError(err instanceof ApiError ? err.message : 'Cypher query failed');
    } finally {
      setRunningCypher(false);
    }
  }

  useEffect(() => {
    if (!showLinkForm) return;
    api
      .listOntologyEntities(targetType)
      .then((res) => {
        setTargetEntities(res.data.items);
        setTargetId(res.data.items[0]?.id ?? '');
      })
      .catch(() => {
        setTargetEntities([]);
        setTargetId('');
      });
  }, [showLinkForm, targetType]);

  async function handleCreateLink(e: FormEvent) {
    e.preventDefault();
    if (!traversal || !targetId || !linkLabel.trim()) return;
    setSavingLink(true);
    try {
      await api.createOntologyLink({
        from_type: entityType,
        from_id: traversal.root.id,
        link_type: linkLabel.trim(),
        to_type: targetType,
        to_id: targetId,
      });
      pushToast('success', `Linked ${traversal.root.label} as ${linkLabel.trim().toUpperCase()}`);
      setShowLinkForm(false);
      await Promise.all([runTraversal(entityType, traversal.root.id), loadGraph()]);
    } catch (err) {
      pushToast('error', err instanceof ApiError ? err.message : 'Failed to create custom link');
    } finally {
      setSavingLink(false);
    }
  }

  async function handleDeleteCustomLink(linkId: string) {
    if (!traversal) return;
    try {
      await api.deleteOntologyLink(linkId);
      pushToast('info', 'Custom link deleted');
      await Promise.all([runTraversal(entityType, traversal.root.id), loadGraph()]);
    } catch (err) {
      pushToast('error', err instanceof ApiError ? err.message : 'Failed to delete link');
    }
  }

  function slugifyKey(raw: string): string {
    return raw
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .replace(/^[0-9]+/, '')
      .slice(0, 40);
  }

  async function handleCreatePropertyDef(e: FormEvent) {
    e.preventDefault();
    if (!selectedSchemaNode || !selectedSchemaNode.traversable) return;
    const key = propKey.trim();
    const label = propLabel.trim();
    if (!key || !label) return;
    const enumOptions =
      propType === 'enum'
        ? propEnumRaw
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : undefined;
    const hiddenRoles: Array<'sales_rep' | 'credit_control'> = [];
    if (propHideSalesRep) hiddenRoles.push('sales_rep');
    if (propHideCreditControl) hiddenRoles.push('credit_control');

    setSavingPropDef(true);
    try {
      await api.createOntologyProperty({
        object_type: selectedSchemaNode.type as TraversableType,
        key,
        label,
        value_type: propType,
        enum_options: enumOptions,
        hidden_roles: hiddenRoles,
      });
      pushToast('success', `Added ${label} to ${selectedSchemaNode.label}`);
      setPropLabel('');
      setPropKey('');
      setPropKeyTouched(false);
      setPropHideSalesRep(false);
      setPropHideCreditControl(false);
      setShowPropForm(false);
      await loadGraph();
    } catch (err) {
      pushToast('error', err instanceof ApiError ? err.message : 'Failed to define property');
    } finally {
      setSavingPropDef(false);
    }
  }

  async function handleDeletePropertyDef(defId: string, key: string) {
    try {
      await api.deleteOntologyProperty(defId);
      pushToast('info', `Deleted custom property "${key}"`);
      await loadGraph();
    } catch (err) {
      pushToast('error', err instanceof ApiError ? err.message : 'Failed to delete property');
    }
  }

  async function handleCreateDerivedFn(e: FormEvent) {
    e.preventDefault();
    if (!selectedSchemaNode || !selectedSchemaNode.traversable) return;
    if (!fnKey.trim() || !fnLabel.trim() || !fnExpr.trim()) return;
    setSavingFnDef(true);
    try {
      await api.createOntologyDerivedFunction({
        object_type: selectedSchemaNode.type as TraversableType,
        key: fnKey.trim(),
        label: fnLabel.trim(),
        expression: fnExpr.trim(),
        output_unit: fnUnit,
      });
      pushToast('success', `Added formula ${fnLabel.trim()} to ${selectedSchemaNode.label}`);
      setFnLabel('');
      setFnKey('');
      setFnKeyTouched(false);
      setFnExpr('');
      setShowFnForm(false);
      await loadGraph();
    } catch (err) {
      pushToast('error', err instanceof ApiError ? err.message : 'Failed to create derived function');
    } finally {
      setSavingFnDef(false);
    }
  }

  async function handleDeleteDerivedFn(fnId: string, key: string) {
    try {
      await api.deleteOntologyDerivedFunction(fnId);
      pushToast('info', `Deleted formula "${key}"`);
      await loadGraph();
    } catch (err) {
      pushToast('error', err instanceof ApiError ? err.message : 'Failed to delete derived function');
    }
  }

  async function handleSaveEntityProperty(
    prop: OntologyEntityCustomProperty,
    rawString: string,
  ) {
    if (!traversal) return;
    let payloadValue: string | number | boolean | null;
    if (rawString.trim() === '') {
      payloadValue = null;
    } else if (prop.value_type === 'number') {
      const n = Number(rawString);
      if (!Number.isFinite(n)) {
        pushToast('error', `${prop.label} needs a number`);
        return;
      }
      payloadValue = n;
    } else if (prop.value_type === 'boolean') {
      payloadValue = rawString === 'true';
    } else {
      payloadValue = rawString.trim();
    }

    setSavingPropKey(prop.key);
    try {
      await api.setOntologyEntityProperty(entityType, traversal.root.id, prop.key, payloadValue);
      pushToast(
        'success',
        payloadValue === null
          ? `Cleared ${prop.label}`
          : `Saved ${prop.label}`,
      );
      await runTraversal(entityType, traversal.root.id);
    } catch (err) {
      pushToast('error', err instanceof ApiError ? err.message : 'Failed to save custom property');
    } finally {
      setSavingPropKey(null);
    }
  }

  const selectedSchemaNode =
    graph?.nodes.find((n) => n.type === selectedSchemaType) ?? graph?.nodes[0] ?? null;

  const allowedTraversableTypes: TraversableType[] = useMemo(() => {
    const visible = new Set(graph?.nodes.map((n) => n.type) ?? []);
    const all: TraversableType[] = ['customer', 'product', 'supplier'];
    const filtered = all.filter((t) => visible.has(t));
    return filtered.length > 0 ? filtered : ['customer'];
  }, [graph]);

  const nodeOf = (type: string) => graph?.nodes.find((n) => n.type === type);
  const typeLabel = (type: string) => nodeOf(type)?.label ?? type;

  async function copyText(text: string, message: string) {
    try {
      await navigator.clipboard.writeText(text);
      pushToast('success', message);
    } catch {
      pushToast('error', 'Your browser blocked the copy. Select the text and copy it instead.');
    }
  }

  function refresh() {
    void loadGraph();
    if (mode === 'triggers') void loadTriggers();
    if (mode === 'traverse' && selectedEntityId) void runTraversal(entityType, selectedEntityId);
    if (mode === 'api') void runPlaygroundQuery();
  }

  const origin = window.location.origin;
  const mcpConfig = JSON.stringify(
    {
      mcpServers: {
        yastr: {
          type: 'http',
          url: `${origin}/api/v1/mcp`,
          headers: { Authorization: 'Bearer yst_YOUR_API_KEY' },
        },
      },
    },
    null,
    2,
  );
  const curl = (path: string, body: unknown) =>
    [
      `curl -X POST ${origin}${path} \\`,
      '  -H "Authorization: Bearer $YASTR_API_KEY" \\',
      '  -H "Content-Type: application/json" \\',
      `  -d ${shellQuote(JSON.stringify(body))}`,
    ].join('\n');
  const queryCurl = curl('/api/v1/ontology/query', buildCurrentQueryPayload());
  const executeCurl = curl('/api/v1/ontology/actions/execute', {
    action_type: 'approve_action',
    action_id: 'act_...',
    dry_run: true,
  });

  return (
    <div className="space-y-5">
      <PageHeader
        title="Ontology Explorer"
        subtitle="What each record type holds, who can see it, and how your live records connect."
        actions={<RefreshButton loading={loadingGraph || loadingTriggers} onClick={refresh} />}
      />

      <Segmented
        ariaLabel="Ontology views"
        value={mode}
        onChange={setMode}
        options={canEditLinks ? MODES : MODES.filter((m) => m.id !== 'triggers')}
      />

      {graphError && <Banner tone="error">{graphError}</Banner>}

      {!graph ? (
        !graphError && (
          <div className="grid grid-cols-1 gap-5 xl:grid-cols-12" role="status" aria-label="Loading">
            <Skeleton className="h-[500px] rounded-2xl xl:col-span-8" />
            <Skeleton className="h-[500px] rounded-2xl xl:col-span-4" />
          </div>
        )
      ) : mode === 'schema' ? (
        <div key="mode-schema" className="yastr-screen-enter grid grid-cols-1 items-start gap-5 xl:grid-cols-12">
          <Card className="min-w-0 space-y-4 p-5 xl:col-span-8">
            <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 text-[11px] text-zinc-400">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                {Object.entries(DOMAINS).map(([k, v]) => (
                  <span key={k} className="inline-flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full" style={{ backgroundColor: v.fill }} />
                    {v.label}
                  </span>
                ))}
              </div>
              <span className="inline-flex flex-wrap items-center gap-2">
                <Badge variant={graph.storage_engine === 'ladybugdb' ? 'success' : 'muted'}>
                  {graph.storage_engine === 'ladybugdb' ? 'LadybugDB' : 'D1 Graph'}
                </Badge>
                <span>
                  <span className="font-mono tabular-nums text-zinc-200">{graph.total_objects}</span> live records ·{' '}
                  <span className="font-mono tabular-nums text-zinc-200">{graph.custom_links_count}</span> custom links
                </span>
              </span>
            </div>

            <SchemaGraph
              graph={graph}
              selectedType={selectedSchemaNode?.type ?? null}
              onSelectType={(t) => {
                setSelectedSchemaType(t);
                setShowPropForm(false);
                setShowFnForm(false);
              }}
            />
          </Card>

          <Card className="min-w-0 p-5 xl:col-span-4">
            {selectedSchemaNode ? (
              <div key={selectedSchemaNode.type} className="yastr-screen-enter space-y-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="text-lg font-semibold text-white">{selectedSchemaNode.label}</h2>
                    <p className="text-xs text-zinc-400">
                      {DOMAINS[selectedSchemaNode.domain].label} ·{' '}
                      <span className="font-mono tabular-nums">{selectedSchemaNode.count}</span> live
                    </p>
                  </div>
                  {selectedSchemaNode.traversable && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setMode('traverse');
                        void openEntityType(selectedSchemaNode.type as TraversableType);
                      }}
                    >
                      Traverse
                      <ArrowRight className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </div>

                <section className="space-y-2">
                  <SectionTitle
                    icon={Shield}
                    actions={
                      selectedSchemaNode.hidden_fields_count > 0 && (
                        <Badge variant="medium">{selectedSchemaNode.hidden_fields_count} hidden from you</Badge>
                      )
                    }
                  >
                    Fields you can see
                  </SectionTitle>
                  <div className="flex flex-wrap gap-1.5">
                    {selectedSchemaNode.visible_fields.map((f) => (
                      <Tag key={f}>{f}</Tag>
                    ))}
                  </div>
                </section>

                {selectedSchemaNode.bound_playbooks.length > 0 && (
                  <section className="space-y-2">
                    <SectionTitle icon={Zap}>Playbooks that use it</SectionTitle>
                    <div className="flex flex-wrap gap-1.5">
                      {selectedSchemaNode.bound_playbooks.map((pb) => (
                        <Badge key={pb}>{playbookLabel(pb)}</Badge>
                      ))}
                    </div>
                  </section>
                )}

                {/* Derived functions: built in, plus this company's own formulas */}
                <section className="space-y-2.5">
                  <SectionTitle
                    icon={Calculator}
                    actions={
                      canEditLinks &&
                      selectedSchemaNode.traversable && (
                        <Button
                          variant="outline"
                          size="sm"
                          aria-expanded={showFnForm}
                          onClick={() => setShowFnForm((v) => !v)}
                        >
                          <Plus className="h-3.5 w-3.5" />
                          Formula
                        </Button>
                      )
                    }
                  >
                    Derived values (
                    {selectedSchemaNode.derived_functions.length +
                      (selectedSchemaNode.custom_derived_functions?.length ?? 0)}
                    )
                  </SectionTitle>

                  {canEditLinks && selectedSchemaNode.traversable && (
                    <Reveal open={showFnForm}>
                      <Panel>
                        <form onSubmit={(e) => void handleCreateDerivedFn(e)} className="space-y-3">
                          <div>
                            <div className="mb-1.5 text-xs font-medium text-zinc-300">Start from an example</div>
                            <div className="flex flex-wrap gap-1.5">
                              {DERIVED_FORMULA_PRESETS[selectedSchemaNode.type as TraversableType].map((preset) => (
                                <Button
                                  key={preset.key}
                                  type="button"
                                  variant="subtle"
                                  size="sm"
                                  onClick={() => {
                                    setFnLabel(preset.label);
                                    setFnKey(preset.key);
                                    setFnKeyTouched(true);
                                    setFnExpr(preset.expression);
                                    setFnUnit(preset.unit);
                                  }}
                                >
                                  {preset.label}
                                </Button>
                              ))}
                            </div>
                          </div>
                          <Field label="Name">
                            <Input
                              value={fnLabel}
                              onChange={(e) => {
                                setFnLabel(e.target.value);
                                if (!fnKeyTouched) setFnKey(slugifyKey(e.target.value));
                              }}
                              placeholder="Credit utilisation"
                              required
                            />
                          </Field>
                          <Field label="Formula" hint="Arithmetic plus min, max, round, clamp and coalesce.">
                            <Input
                              value={fnExpr}
                              onChange={(e) => setFnExpr(e.target.value)}
                              placeholder="open_balance_gbp / credit_limit_gbp"
                              className="font-mono text-xs"
                              required
                            />
                          </Field>
                          <div className="grid grid-cols-2 gap-3">
                            <Field label="Key">
                              <Input
                                value={fnKey}
                                onChange={(e) => {
                                  setFnKeyTouched(true);
                                  setFnKey(e.target.value.toLowerCase());
                                }}
                                placeholder="credit_util"
                                pattern="^[a-z][a-z0-9_]{1,40}$"
                                title="Lowercase letters, numbers and underscores, starting with a letter"
                                className="font-mono text-xs"
                                required
                              />
                            </Field>
                            <Field label="Shown as">
                              <Select value={fnUnit} onChange={(e) => setFnUnit(e.target.value as DerivedUnitType)}>
                                <option value="pct">Percentage (%)</option>
                                <option value="gbp">Pounds (£)</option>
                                <option value="ratio">Ratio (x)</option>
                                <option value="days">Days</option>
                                <option value="number">Number</option>
                              </Select>
                            </Field>
                          </div>
                          <div className="flex justify-end gap-2">
                            <Button type="button" variant="ghost" size="sm" onClick={() => setShowFnForm(false)}>
                              Cancel
                            </Button>
                            <Button type="submit" size="sm" loading={savingFnDef}>
                              Save formula
                            </Button>
                          </div>
                        </form>
                      </Panel>
                    </Reveal>
                  )}

                  {selectedSchemaNode.derived_functions.length === 0 &&
                  (selectedSchemaNode.custom_derived_functions?.length ?? 0) === 0 ? (
                    <p className="text-xs text-zinc-500">No derived values on this record type.</p>
                  ) : (
                    <div className="space-y-2">
                      {selectedSchemaNode.derived_functions.map((fn) => (
                        <Panel key={fn.name} className="py-2.5 text-xs">
                          <div className="break-all font-mono font-medium text-zinc-100">{fn.name}</div>
                          <div className="mt-0.5 leading-relaxed text-zinc-400">{fn.description}</div>
                        </Panel>
                      ))}
                      {(selectedSchemaNode.custom_derived_functions ?? []).map((cf) => (
                        <Panel key={cf.id} className="space-y-1.5 py-2.5 text-xs">
                          <div className="flex items-center justify-between gap-2">
                            <span className="min-w-0 font-medium text-zinc-100">
                              {cf.label} <span className="font-normal text-zinc-500">({cf.output_unit})</span>
                            </span>
                            {canEditLinks && (
                              <IconButton
                                label={`Delete formula ${cf.label}`}
                                className="-my-1 -mr-2 hover:text-rose-300"
                                onClick={() => void handleDeleteDerivedFn(cf.id, cf.key)}
                              >
                                <Trash2 className="h-4 w-4" />
                              </IconButton>
                            )}
                          </div>
                          <div className="break-all font-mono text-[11px] text-zinc-300">= {cf.expression}</div>
                          <div className="flex flex-wrap gap-1.5">
                            <Tag>{cf.template_var}</Tag>
                            <Tag>{cf.filter_field}</Tag>
                            {cf.auto_masked_roles.length > 0 && (
                              <Badge variant="medium">
                                <Lock className="mr-1 h-3 w-3" />
                                Hidden from {cf.auto_masked_roles.join(', ')}
                              </Badge>
                            )}
                          </div>
                        </Panel>
                      ))}
                    </div>
                  )}
                </section>

                {/* Custom properties */}
                {selectedSchemaNode.traversable && (
                  <section className="space-y-2.5">
                    <SectionTitle
                      icon={SlidersHorizontal}
                      actions={
                        canEditLinks && (
                          <Button
                            variant="outline"
                            size="sm"
                            aria-expanded={showPropForm}
                            onClick={() => setShowPropForm((v) => !v)}
                          >
                            <Plus className="h-3.5 w-3.5" />
                            Define
                          </Button>
                        )
                      }
                    >
                      Custom properties ({selectedSchemaNode.custom_properties?.length ?? 0})
                    </SectionTitle>

                    {canEditLinks && (
                      <Reveal open={showPropForm}>
                        <Panel>
                          <form onSubmit={(e) => void handleCreatePropertyDef(e)} className="space-y-3">
                            <div className="grid grid-cols-2 gap-3">
                              <Field label="Name">
                                <Input
                                  value={propLabel}
                                  onChange={(e) => {
                                    setPropLabel(e.target.value);
                                    if (!propKeyTouched) setPropKey(slugifyKey(e.target.value));
                                  }}
                                  placeholder="Account tier"
                                  required
                                />
                              </Field>
                              <Field label="Key">
                                <Input
                                  value={propKey}
                                  onChange={(e) => {
                                    setPropKeyTouched(true);
                                    setPropKey(e.target.value.toLowerCase());
                                  }}
                                  placeholder="account_tier"
                                  pattern="^[a-z][a-z0-9_]{1,40}$"
                                  title="Lowercase letters, numbers and underscores, starting with a letter"
                                  className="font-mono text-xs"
                                  required
                                />
                              </Field>
                            </div>
                            <Field label="Type">
                              <Select
                                value={propType}
                                onChange={(e) => setPropType(e.target.value as CustomPropValueType)}
                              >
                                <option value="enum">Choice from a list</option>
                                <option value="string">Text</option>
                                <option value="number">Number</option>
                                <option value="boolean">Yes / No</option>
                                <option value="date">Date</option>
                              </Select>
                            </Field>
                            {propType === 'enum' && (
                              <Field label="Choices, separated by commas">
                                <Input value={propEnumRaw} onChange={(e) => setPropEnumRaw(e.target.value)} required />
                              </Field>
                            )}
                            <fieldset>
                              <legend className="mb-1.5 text-xs font-medium text-zinc-300">Hide from</legend>
                              <div className="flex flex-wrap gap-x-5 gap-y-2">
                                <Checkbox
                                  label="Sales reps"
                                  checked={propHideSalesRep}
                                  onChange={(e) => setPropHideSalesRep(e.target.checked)}
                                />
                                <Checkbox
                                  label="Credit control"
                                  checked={propHideCreditControl}
                                  onChange={(e) => setPropHideCreditControl(e.target.checked)}
                                />
                              </div>
                            </fieldset>
                            <div className="flex justify-end gap-2">
                              <Button type="button" variant="ghost" size="sm" onClick={() => setShowPropForm(false)}>
                                Cancel
                              </Button>
                              <Button type="submit" size="sm" loading={savingPropDef}>
                                Save property
                              </Button>
                            </div>
                          </form>
                        </Panel>
                      </Reveal>
                    )}

                    {(selectedSchemaNode.custom_properties?.length ?? 0) === 0 ? (
                      <p className="text-xs leading-relaxed text-zinc-500">
                        None yet. Define one to use it in playbook drafts as{' '}
                        <code className="font-mono text-zinc-400">{'{{custom_key}}'}</code>.
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {selectedSchemaNode.custom_properties!.map((cp) => (
                          <Panel key={cp.id} className="space-y-1.5 py-2.5 text-xs">
                            <div className="flex items-center justify-between gap-2">
                              <span className="min-w-0 font-medium text-zinc-100">
                                {cp.label} <span className="font-normal text-zinc-500">({cp.value_type})</span>
                              </span>
                              {canEditLinks && (
                                <IconButton
                                  label={`Delete property ${cp.label}`}
                                  className="-my-1 -mr-2 hover:text-rose-300"
                                  onClick={() => void handleDeletePropertyDef(cp.id, cp.key)}
                                >
                                  <Trash2 className="h-4 w-4" />
                                </IconButton>
                              )}
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              <Tag>{cp.template_var}</Tag>
                              {cp.hidden_roles.length > 0 && (
                                <Badge variant="medium">
                                  <Lock className="mr-1 h-3 w-3" />
                                  Hidden from {cp.hidden_roles.join(', ')}
                                </Badge>
                              )}
                            </div>
                          </Panel>
                        ))}
                      </div>
                    )}
                  </section>
                )}
              </div>
            ) : (
              <EmptyState icon={Network} title="Select a record type">
                Its fields, derived values and custom properties appear here.
              </EmptyState>
            )}
          </Card>
        </div>
      ) : mode === 'traverse' ? (
        <div key="mode-traverse" className="yastr-screen-enter space-y-5">
          <div className="flex flex-wrap items-end gap-3">
            <Segmented
              kind="filter"
              ariaLabel="Record type"
              value={entityType}
              onChange={(t) => {
                if (t !== entityType) void openEntityType(t);
              }}
              options={allowedTraversableTypes.map((t) => ({ id: t, label: typeLabel(t) }))}
            />
            <Select
              aria-label="Record to explore"
              value={selectedEntityId}
              disabled={!entities || entities.length === 0}
              onChange={(e) => setSelectedEntityId(e.target.value)}
              className="w-full sm:w-80"
            >
              {entities === null ? (
                <option value="">Loading records…</option>
              ) : entities.length === 0 ? (
                <option value="">No records of this type yet</option>
              ) : (
                entities.map((ent) => (
                  <option key={ent.id} value={ent.id}>
                    {ent.label} {ent.subtitle ? `(${ent.subtitle})` : ''}
                  </option>
                ))
              )}
            </Select>
            <Segmented
              kind="filter"
              ariaLabel="Traversal depth"
              value={traversalHops}
              onChange={setTraversalHops}
              options={HOP_OPTIONS}
            />
            <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
              {traversal && (
                <Button
                  variant="outline"
                  aria-expanded={showPathFinder}
                  onClick={() => {
                    setShowPathFinder((v) => !v);
                    setShowLinkForm(false);
                  }}
                >
                  <GitBranch className="h-4 w-4" />
                  Shortest path
                </Button>
              )}
              {canEditLinks && traversal && (
                <Button
                  variant="outline"
                  aria-expanded={showLinkForm}
                  onClick={() => {
                    setShowLinkForm((v) => !v);
                    setShowPathFinder(false);
                  }}
                >
                  <Plus className="h-4 w-4" />
                  Add custom link
                </Button>
              )}
            </div>
          </div>

          {traversal && (
            <Reveal open={showPathFinder}>
              <Card className="space-y-4 p-5">
                <SectionTitle
                  hint={`Shortest relationship path from ${traversal.root.label} via ${graph.storage_engine === 'ladybugdb' ? 'LadybugDB openCypher SHORTEST' : 'D1 property-graph BFS'}.`}
                >
                  Shortest path finder
                </SectionTitle>
                <form
                  onSubmit={(e) => void handleFindShortestPath(e)}
                  className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[1fr_2fr_auto]"
                >
                  <Field label="Target type">
                    <Select
                      value={pathTargetType}
                      onChange={(e) => setPathTargetType(e.target.value as TraversableType)}
                    >
                      {allowedTraversableTypes.map((t) => (
                        <option key={t} value={t}>
                          {typeLabel(t)}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Target record">
                    <Select value={pathTargetId} onChange={(e) => setPathTargetId(e.target.value)}>
                      {pathTargetEntities.map((te) => (
                        <option key={te.id} value={te.id}>
                          {te.label}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Button type="submit" loading={findingPath} disabled={!pathTargetId}>
                    Find path
                  </Button>
                </form>

                {shortestPath && (
                  <Panel className="space-y-2.5 text-xs">
                    {shortestPath.found ? (
                      <>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-medium text-zinc-100">
                            Connected in {shortestPath.hop_count} hop{shortestPath.hop_count === 1 ? '' : 's'}
                          </span>
                          <Badge variant={shortestPath.engine === 'ladybugdb' ? 'success' : 'muted'}>
                            {shortestPath.engine === 'ladybugdb' ? 'LadybugDB' : 'D1 Graph'}
                          </Badge>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          {shortestPath.nodes.map((node, idx) => (
                            <span key={node.id} className="inline-flex items-center gap-2">
                              <span className="rounded-lg border border-white/10 bg-white/[0.05] px-2.5 py-1 text-zinc-100">
                                <span className="mr-1.5 font-mono text-[10px] uppercase text-zinc-400">
                                  {node.type}
                                </span>
                                {node.label}
                              </span>
                              {idx < shortestPath.edges.length && (
                                <span className="inline-flex items-center gap-1 font-mono text-[10px] text-zinc-400">
                                  —{shortestPath.edges[idx]!.link_type}→
                                </span>
                              )}
                            </span>
                          ))}
                        </div>
                      </>
                    ) : (
                      <p className="text-zinc-400">No connecting path found within 5 hops.</p>
                    )}
                  </Panel>
                )}
              </Card>
            </Reveal>
          )}

          {traversal && (
            <Reveal open={showLinkForm}>
              <Card className="p-5">
                <SectionTitle hint={`From ${traversal.root.label} to another record.`}>New custom link</SectionTitle>
                <form
                  onSubmit={(e) => void handleCreateLink(e)}
                  className="mt-4 grid grid-cols-1 items-end gap-3 sm:grid-cols-3 xl:grid-cols-[1fr_1fr_1.5fr_auto]"
                >
                  <Field label="Link name">
                    <Input
                      value={linkLabel}
                      onChange={(e) => setLinkLabel(e.target.value)}
                      placeholder="PARENT_ACCOUNT"
                      className="font-mono text-xs"
                      required
                    />
                  </Field>
                  <Field label="Link to a">
                    <Select value={targetType} onChange={(e) => setTargetType(e.target.value as TraversableType)}>
                      {allowedTraversableTypes.map((t) => (
                        <option key={t} value={t}>
                          {typeLabel(t)}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Record">
                    <Select value={targetId} onChange={(e) => setTargetId(e.target.value)}>
                      {targetEntities.map((te) => (
                        <option key={te.id} value={te.id}>
                          {te.label}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <div className="flex justify-end gap-2 sm:col-span-3 xl:col-span-1">
                    <Button type="button" variant="ghost" onClick={() => setShowLinkForm(false)}>
                      Cancel
                    </Button>
                    <Button type="submit" loading={savingLink} disabled={!targetId}>
                      <Link2 className="h-4 w-4" />
                      Create link
                    </Button>
                  </div>
                </form>
              </Card>
            </Reveal>
          )}

          <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-12">
            <Card className="min-w-0 p-5 xl:col-span-8">
              {traversal ? (
                <div
                  className={cn('space-y-4 transition-opacity duration-150', loadingTraversal && 'opacity-50')}
                  aria-busy={loadingTraversal}
                >
                  <p className="text-[11px] text-zinc-400">
                    {traversal.nodes.length > RING_LIMIT ? (
                      <>
                        <span className="hidden sm:inline">Showing {RING_LIMIT} of </span>
                        <span className="font-mono tabular-nums text-zinc-200">{traversal.nodes.length}</span> connected
                        records
                      </>
                    ) : (
                      <>
                        <span className="font-mono tabular-nums text-zinc-200">{traversal.summary.connected_nodes}</span>{' '}
                        connected records
                      </>
                    )}{' '}
                    · <span className="font-mono tabular-nums text-zinc-200">{traversal.summary.custom_edges}</span> custom
                    links · depth <span className="font-mono tabular-nums text-zinc-200">{traversal.max_hops ?? 1}</span> ·{' '}
                    <span className="font-mono text-zinc-300">
                      {traversal.engine === 'ladybugdb' ? 'LadybugDB' : 'D1 Graph'}
                    </span>
                    . Select one to inspect it.
                  </p>
                  <div key={traversal.root.id} className="yastr-screen-enter">
                    <TraversalGraph
                      traversal={traversal}
                      selectedNodeId={inspectedNode?.id ?? traversal.root.id}
                      onSelectNode={setInspectedNode}
                    />
                  </div>
                </div>
              ) : loadingTraversal || entities === null ? (
                <Skeleton className="h-[480px]" />
              ) : (
                <EmptyState
                  icon={Database}
                  title={`No ${typeLabel(entityType).toLowerCase()} records to explore`}
                  className="py-24"
                >
                  Load the sample dataset from Overview, or import a CSV, to see how records connect.
                </EmptyState>
              )}
            </Card>

            <Card className="min-w-0 p-5 xl:col-span-4">
              {inspectedNode && traversal ? (
                <div key={inspectedNode.id} className="yastr-screen-enter space-y-5">
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant="muted">{typeLabel(inspectedNode.type)}</Badge>
                      {typeof inspectedNode.hop_distance === 'number' && inspectedNode.hop_distance > 0 && (
                        <Badge variant="muted">
                          {inspectedNode.hop_distance} hop{inspectedNode.hop_distance === 1 ? '' : 's'}
                        </Badge>
                      )}
                      {inspectedNode.status && <Badge>{inspectedNode.status}</Badge>}
                    </div>
                    <h2 className="mt-2 break-words text-base font-semibold leading-snug text-white">
                      {inspectedNode.label}
                    </h2>
                    <p className="mt-0.5 text-xs text-zinc-400">{inspectedNode.subtitle}</p>
                    {(inspectedNode.type === 'customer' ||
                      (inspectedNode.traversable && inspectedNode.id !== traversal.root.id)) && (
                      <div className="mt-3 flex flex-wrap gap-2">
                        {inspectedNode.traversable && inspectedNode.id !== traversal.root.id && (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() =>
                              void openEntityType(inspectedNode.type as TraversableType, inspectedNode.id)
                            }
                          >
                            Traverse from here
                            <ArrowRight className="h-3.5 w-3.5" />
                          </Button>
                        )}
                        {inspectedNode.type === 'customer' && (
                          <Button variant="outline" size="sm" onClick={() => onOpenCustomer(inspectedNode.id)}>
                            Open account
                          </Button>
                        )}
                      </div>
                    )}
                  </div>

                  <Panel className="py-1">
                    <dl className="divide-y divide-white/[0.06] text-xs">
                      {Object.entries(inspectedNode.properties)
                        .filter(([k]) => !k.startsWith('custom:'))
                        .map(([k, v]) => (
                          <div key={k} className="flex items-start justify-between gap-4 py-2">
                            <dt className="shrink-0 text-zinc-500">{k.replace(/_/g, ' ')}</dt>
                            <dd className="min-w-0 break-words text-right font-mono tabular-nums text-zinc-100">
                              {renderPropValue(v)}
                            </dd>
                          </div>
                        ))}
                    </dl>
                  </Panel>

                  {inspectedNode.id === traversal.root.id && (traversal.derived_values?.length ?? 0) > 0 && (
                    <section className="space-y-2.5">
                      <SectionTitle icon={Calculator}>Derived values</SectionTitle>
                      <Panel className="py-1">
                        <dl className="divide-y divide-white/[0.06] text-xs">
                          {traversal.derived_values!.map((dv) => (
                            <div key={dv.key} className="flex items-start justify-between gap-4 py-2">
                              <dt className="min-w-0">
                                <div className="text-zinc-200">{dv.label}</div>
                                <div className="mt-0.5 break-all font-mono text-[11px] text-zinc-500">{dv.expression}</div>
                              </dt>
                              <dd className="shrink-0 font-mono font-medium tabular-nums text-white">{dv.formatted}</dd>
                            </div>
                          ))}
                        </dl>
                      </Panel>
                    </section>
                  )}

                  {inspectedNode.id === traversal.root.id && (traversal.custom_properties?.length ?? 0) > 0 && (
                    <section className="space-y-2.5">
                      <SectionTitle icon={SlidersHorizontal}>Custom properties</SectionTitle>
                      {traversal.custom_properties!.map((cp) => {
                        const draft = propDrafts[cp.key] ?? '';
                        const saved = cp.value === null || cp.value === undefined ? '' : String(cp.value);
                        const isBusy = savingPropKey === cp.key;
                        const setDraftValue = (v: string) => setPropDrafts((prev) => ({ ...prev, [cp.key]: v }));
                        const choices =
                          cp.value_type === 'boolean'
                            ? [
                                { value: 'true', label: 'Yes' },
                                { value: 'false', label: 'No' },
                              ]
                            : cp.enum_options.map((o) => ({ value: o, label: o }));

                        return (
                          <Field key={cp.key} label={cp.label}>
                            {cp.value_type === 'enum' || cp.value_type === 'boolean' ? (
                              <Select
                                value={draft}
                                disabled={isBusy}
                                onChange={(e) => {
                                  setDraftValue(e.target.value);
                                  void handleSaveEntityProperty(cp, e.target.value);
                                }}
                              >
                                <option value="">Not set</option>
                                {choices.map((c) => (
                                  <option key={c.value} value={c.value}>
                                    {c.label}
                                  </option>
                                ))}
                              </Select>
                            ) : (
                              <span className="flex items-center gap-1.5">
                                <Input
                                  type={cp.value_type === 'string' ? 'text' : cp.value_type}
                                  step={cp.value_type === 'number' ? 'any' : undefined}
                                  value={draft}
                                  disabled={isBusy}
                                  placeholder="Not set"
                                  onChange={(e) => setDraftValue(e.target.value)}
                                />
                                {draft !== saved ? (
                                  <IconButton
                                    label={`Save ${cp.label}`}
                                    disabled={isBusy}
                                    className="border-white/15 bg-white/[0.08] text-white"
                                    onClick={() => void handleSaveEntityProperty(cp, draft)}
                                  >
                                    <Check className="h-4 w-4" />
                                  </IconButton>
                                ) : (
                                  saved !== '' && (
                                    <IconButton
                                      label={`Clear ${cp.label}`}
                                      disabled={isBusy}
                                      onClick={() => {
                                        setDraftValue('');
                                        void handleSaveEntityProperty(cp, '');
                                      }}
                                    >
                                      <X className="h-4 w-4" />
                                    </IconButton>
                                  )
                                )}
                              </span>
                            )}
                          </Field>
                        );
                      })}
                    </section>
                  )}

                  {traversal.edges.some((e) => e.kind === 'custom') && (
                    <section className="space-y-2.5">
                      <SectionTitle icon={Link2}>Custom links</SectionTitle>
                      <Panel className="divide-y divide-white/[0.06] py-1 text-xs">
                        {traversal.edges
                          .filter((e) => e.kind === 'custom')
                          .map((e) => {
                            const otherId = e.from_id === traversal.root.id ? e.to_id : e.from_id;
                            const other = traversal.nodes.find((n) => n.id === otherId);
                            return (
                              <div key={e.id} className="flex items-center justify-between gap-2 py-1.5">
                                <div className="min-w-0">
                                  <div className="truncate text-zinc-100">{other?.label ?? otherId}</div>
                                  <div className="truncate font-mono text-[11px] text-zinc-500">{e.link_type}</div>
                                </div>
                                {canEditLinks && (
                                  <IconButton
                                    label={`Delete link ${e.link_type}`}
                                    className="-mr-2 hover:text-rose-300"
                                    onClick={() => void handleDeleteCustomLink(e.id)}
                                  >
                                    <Trash2 className="h-4 w-4" />
                                  </IconButton>
                                )}
                              </div>
                            );
                          })}
                      </Panel>
                    </section>
                  )}
                </div>
              ) : loadingTraversal || entities === null ? (
                <div className="space-y-3">
                  <Skeleton className="h-5 w-2/3" />
                  <Skeleton className="h-48" />
                </div>
              ) : (
                <EmptyState title="Nothing selected">Choose a record to see its fields.</EmptyState>
              )}
            </Card>
          </div>
        </div>
      ) : mode === 'api' ? (
        <div key="mode-api" className="yastr-screen-enter grid grid-cols-1 items-start gap-5 xl:grid-cols-12">
          <Card className="min-w-0 space-y-4 p-5 xl:col-span-7">
            <SectionTitle
              hint="Runs under your own role, so hidden fields stay hidden."
              actions={
                queryResult && (
                  <span className="text-[11px] text-zinc-400">
                    <span className="font-mono tabular-nums text-zinc-200">
                      {queryResult.returned} of {queryResult.total_matched}
                    </span>{' '}
                    matched in <span className="font-mono tabular-nums">{queryResult.query_ms}ms</span>
                  </span>
                )
              }
            >
              Query live records
            </SectionTitle>

            <Panel>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void runPlaygroundQuery();
                }}
                className="space-y-3.5"
              >
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label="Record type">
                    <Select
                      value={queryObjType}
                      onChange={(e) => {
                        setQueryObjType(e.target.value as QueryObjectType);
                        setQueryField('');
                        setQueryValue('');
                      }}
                    >
                      {(['customer', 'product', 'supplier', 'invoice', 'action'] as QueryObjectType[])
                        .filter((t) => nodeOf(t))
                        .map((t) => (
                          <option key={t} value={t}>
                            {typeLabel(t)}
                          </option>
                        ))}
                    </Select>
                  </Field>
                  <Field label="Filter by (optional)">
                    <Select value={queryField} onChange={(e) => setQueryField(e.target.value)}>
                      <option value="">No filter</option>
                      <FieldOptions node={nodeOf(queryObjType)} />
                    </Select>
                  </Field>
                </div>
                <Reveal open={queryField !== ''} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label="Condition">
                    <Select value={queryOp} onChange={(e) => setQueryOp(e.target.value as QueryOp)}>
                      {QUERY_OPS.map((op) => (
                        <option key={op.id} value={op.id}>
                          {op.label}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Value">
                    <Input value={queryValue} onChange={(e) => setQueryValue(e.target.value)} />
                  </Field>
                </Reveal>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                    <Checkbox
                      label="Include linked records"
                      checked={queryIncludeLinks}
                      onChange={(e) => setQueryIncludeLinks(e.target.checked)}
                    />
                    <Checkbox
                      label="Show raw JSON"
                      checked={showRawJson}
                      onChange={(e) => setShowRawJson(e.target.checked)}
                    />
                  </div>
                  <Button type="submit" loading={runningQuery}>
                    <Play className="h-3.5 w-3.5" />
                    Run query
                  </Button>
                </div>
              </form>
            </Panel>

            {!queryResult ? (
              runningQuery ? (
                <SkeletonRows rows={5} />
              ) : (
                <EmptyState icon={Database} title="No results yet">
                  Run a query to see matching records.
                </EmptyState>
              )
            ) : showRawJson ? (
              <pre
                tabIndex={0}
                className="yastr-focus max-h-[560px] overflow-auto rounded-xl border border-white/[0.08] bg-black/40 p-3.5 font-mono text-[11px] leading-relaxed text-zinc-300"
              >
                {JSON.stringify(queryResult, null, 2)}
              </pre>
            ) : queryResult.items.length === 0 ? (
              <EmptyState icon={Database} title={`No ${typeLabel(queryResult.object_type).toLowerCase()} records match`}>
                Change the filter, or remove it to see everything your role can read.
              </EmptyState>
            ) : (
              <div
                key={`${queryResult.object_type}-${queryResult.total_matched}-${queryResult.query_ms}`}
                className="yastr-stagger divide-y divide-white/[0.06]"
              >
                {queryResult.items.map((item) => (
                  <QueryResultRow key={item.id} item={item} onOpenCustomer={onOpenCustomer} />
                ))}
              </div>
            )}
          </Card>

          <div className="min-w-0 space-y-5 xl:col-span-5">
            {canEditLinks && (
              <Card className="space-y-4 p-5">
                <SectionTitle
                  icon={Database}
                  hint="Owner-only, read-only openCypher over your isolated OntologyNode / ONTOLOGY_EDGE graph."
                  actions={
                    <Badge variant={graph.storage_engine === 'ladybugdb' ? 'success' : 'muted'}>
                      {graph.storage_engine === 'ladybugdb' ? 'LadybugDB Live' : 'Engine Offline'}
                    </Badge>
                  }
                >
                  LadybugDB Cypher Console
                </SectionTitle>

                {graph.storage_engine !== 'ladybugdb' && (
                  <Banner tone="info">
                    Running on Cloudflare Free Tier D1 fallback. Attach <code className="font-mono">ENGINE_URL</code> or
                    Cloudflare Containers to execute live openCypher queries in embedded LadybugDB; multi-hop traversal and
                    shortest-path queries remain active now.
                  </Banner>
                )}

                <div className="flex flex-wrap gap-1.5">
                  {CYPHER_PRESETS.map((preset) => (
                    <Button
                      key={preset.label}
                      type="button"
                      variant="subtle"
                      size="sm"
                      onClick={() => setCypherText(preset.cypher)}
                    >
                      {preset.label}
                    </Button>
                  ))}
                </div>

                <form onSubmit={(e) => void handleRunCypher(e)} className="space-y-3">
                  <textarea
                    rows={4}
                    value={cypherText}
                    onChange={(e) => setCypherText(e.target.value)}
                    spellCheck={false}
                    className="yastr-focus w-full rounded-xl border border-white/[0.1] bg-black/40 p-3 font-mono text-xs leading-relaxed text-zinc-100 placeholder:text-zinc-500"
                    placeholder="MATCH (n:OntologyNode) RETURN n.entity_type, n.label LIMIT 10"
                  />
                  <div className="flex items-center justify-between gap-3">
                    {cypherResult ? (
                      <span className="text-[11px] text-zinc-400">
                        <span className="font-mono tabular-nums text-zinc-200">{cypherResult.row_count}</span> rows in{' '}
                        <span className="font-mono tabular-nums">{cypherResult.query_ms}ms</span> (LadybugDB v
                        {cypherResult.engine_version})
                      </span>
                    ) : (
                      <span className="text-[11px] text-zinc-500">Write statements (CREATE/DELETE/SET) are blocked.</span>
                    )}
                    <Button type="submit" size="sm" loading={runningCypher}>
                      <Play className="h-3.5 w-3.5" />
                      Run Cypher
                    </Button>
                  </div>
                </form>

                {cypherError && <Banner tone="error">{cypherError}</Banner>}

                {cypherResult && cypherResult.rows.length > 0 && (
                  <div className="max-h-72 overflow-auto rounded-xl border border-white/[0.08] bg-black/30">
                    <table className="w-full text-left font-mono text-[11px]">
                      <thead className="border-b border-white/[0.08] bg-white/[0.03] text-zinc-400">
                        <tr>
                          {cypherResult.columns.map((col) => (
                            <th key={col} className="px-3 py-2 font-medium">
                              {col}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/[0.05] text-zinc-200">
                        {cypherResult.rows.map((row, idx) => (
                          <tr key={idx}>
                            {cypherResult.columns.map((col) => (
                              <td key={col} className="px-3 py-1.5 align-top">
                                {typeof row[col] === 'object' && row[col] !== null
                                  ? JSON.stringify(row[col])
                                  : String(row[col] ?? '—')}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>
            )}

            <Card className="space-y-4 p-5">
              <SectionTitle
                icon={Terminal}
                hint="Connect Claude, Cursor or any MCP client to your live records."
                actions={
                  <Button variant="outline" size="sm" loading={testingMcp} onClick={() => void runMcpHandshakeTest()}>
                    Test connection
                  </Button>
                }
              >
                MCP server
              </SectionTitle>
              <Reveal open={mcpHandshake !== null}>
                {mcpHandshake && (
                  <Banner tone="success">
                    <div>
                      Connected to <span className="font-mono">{mcpHandshake.serverName}</span>, protocol{' '}
                      <span className="font-mono">{mcpHandshake.protocolVersion}</span>, {mcpHandshake.tools.length} tools:
                    </div>
                    <div className="mt-1 break-words font-mono text-[11px]">{mcpHandshake.tools.join(', ')}</div>
                  </Banner>
                )}
              </Reveal>
              <CodeBlock
                title="Client configuration"
                code={mcpConfig}
                onCopy={() => void copyText(mcpConfig, 'Copied the MCP configuration')}
              />
            </Card>

            <Card className="space-y-4 p-5">
              <SectionTitle
                icon={Code2}
                hint={
                  <>
                    Create a key with <code className="font-mono text-zinc-200">ontology:read</code> or{' '}
                    <code className="font-mono text-zinc-200">ontology:execute</code> in System Settings, under
                    Workspace.
                  </>
                }
              >
                REST API
              </SectionTitle>
              <CodeBlock
                title="Run this query"
                code={queryCurl}
                onCopy={() => void copyText(queryCurl, 'Copied the query command')}
              />
              <CodeBlock
                title="Approve an action (dry run)"
                code={executeCurl}
                onCopy={() => void copyText(executeCurl, 'Copied the action command')}
              />
            </Card>

            <Card className="space-y-3 p-5">
              <SectionTitle actions={manifest && <Tag>{manifest.schema_version}</Tag>}>
                Actions an agent can take
              </SectionTitle>
              {manifest ? (
                <div className="divide-y divide-white/[0.06]">
                  {manifest.executable_actions.map((act) => (
                    <div key={act.action_type} className="py-2.5 text-xs last:pb-0">
                      <div className="break-all font-mono font-medium text-zinc-100">{act.action_type}</div>
                      <p className="mt-0.5 leading-relaxed text-zinc-400">{act.description}</p>
                      <p className="mt-1 text-[11px] text-zinc-500">
                        Needs <span className="break-words font-mono">{act.required_params.join(', ')}</span>
                      </p>
                    </div>
                  ))}
                </div>
              ) : (
                <SkeletonRows rows={3} className="-mx-5" />
              )}
            </Card>
          </div>
        </div>
      ) : (
        <div key="mode-triggers" className="yastr-screen-enter grid grid-cols-1 items-start gap-5 xl:grid-cols-12">
          <Card className="min-w-0 space-y-4 p-5 xl:col-span-5">
            <SectionTitle hint="When a record meets the condition, yastr does the task once for that record.">
              New trigger
            </SectionTitle>

            <form onSubmit={(e) => void handleCreateTrigger(e)} className="space-y-3.5">
              <Field label="Name">
                <Input
                  value={trgName}
                  onChange={(e) => setTrgName(e.target.value)}
                  placeholder="High credit use review"
                  required
                />
              </Field>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label="For every">
                  <Select
                    value={trgObjType}
                    onChange={(e) => {
                      const t = e.target.value as TraversableType;
                      setTrgObjType(t);
                      setTrgField(nodeOf(t)?.visible_fields[0] ?? 'name');
                      if (t !== 'customer' && trgEffectType === 'set_dispute_pause') setTrgEffectType('create_task');
                    }}
                  >
                    {allowedTraversableTypes.map((t) => (
                      <option key={t} value={t}>
                        {typeLabel(t)}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="When">
                  <Select value={trgField} onChange={(e) => setTrgField(e.target.value)}>
                    <FieldOptions node={nodeOf(trgObjType)} />
                  </Select>
                </Field>
                <Field label="Condition">
                  <Select value={trgOp} onChange={(e) => setTrgOp(e.target.value as QueryOp)}>
                    {QUERY_OPS.map((op) => (
                      <option key={op.id} value={op.id}>
                        {op.label}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Value">
                  <Input value={trgValue} onChange={(e) => setTrgValue(e.target.value)} required />
                </Field>
              </div>

              <Field label="Then">
                <Select
                  value={trgEffectType}
                  onChange={(e) => setTrgEffectType(e.target.value as OntologyTriggerItem['effect_type'])}
                >
                  <option value="create_task">{EFFECT_LABELS.create_task}</option>
                  {trgObjType === 'customer' && (
                    <option value="set_dispute_pause">{EFFECT_LABELS.set_dispute_pause}</option>
                  )}
                  <option value="set_custom_property">{EFFECT_LABELS.set_custom_property}</option>
                </Select>
              </Field>

              <div key={trgEffectType} className="yastr-screen-enter">
                {trgEffectType === 'create_task' && (
                  <div className="grid grid-cols-[1fr_6.5rem] gap-3">
                    <Field label="Task title" hint={'Use {{name}} or any {{derived_…}} value.'}>
                      <Input value={trgTitleTemplate} onChange={(e) => setTrgTitleTemplate(e.target.value)} required />
                    </Field>
                    <Field label="Due in (days)">
                      <Input
                        type="number"
                        min={0}
                        max={90}
                        step={1}
                        value={trgDueDays}
                        onChange={(e) => setTrgDueDays(e.target.value)}
                        required
                      />
                    </Field>
                  </div>
                )}
                {trgEffectType === 'set_dispute_pause' && (
                  <Field label="Reason shown on the account" hint="Leave blank to use the trigger name.">
                    <Input value={trgTitleTemplate} onChange={(e) => setTrgTitleTemplate(e.target.value)} />
                  </Field>
                )}
                {trgEffectType === 'set_custom_property' && (
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="Property key">
                      <Input
                        value={trgPropKey}
                        onChange={(e) => setTrgPropKey(e.target.value)}
                        placeholder="account_tier"
                        className="font-mono text-xs"
                        required
                      />
                    </Field>
                    <Field label="New value">
                      <Input value={trgPropVal} onChange={(e) => setTrgPropVal(e.target.value)} required />
                    </Field>
                  </div>
                )}
              </div>

              <Field
                label="Repeat cooldown (days)"
                hint="Leave blank to fire at most once per record. Enter e.g. 14 or 30 to allow re-firing after N days."
              >
                <Input
                  type="number"
                  min={1}
                  max={365}
                  step={1}
                  placeholder="Once forever"
                  value={trgCooldownDays}
                  onChange={(e) => setTrgCooldownDays(e.target.value)}
                />
              </Field>

              <div className="flex justify-end pt-1">
                <Button type="submit" loading={savingTrigger}>
                  Create trigger
                </Button>
              </div>
            </form>
          </Card>

          <div className="min-w-0 space-y-5 xl:col-span-7">
            {lastTriggerRun && (
              <Card key={`${lastTriggerRun.trigger_id}-${lastTriggerRun.dry_run}`} className="yastr-screen-enter p-5">
                <SectionTitle
                  hint={
                    <>
                      {lastTriggerRun.matched_count} matched
                      {!lastTriggerRun.dry_run && <>, {lastTriggerRun.fired_count} fired</>},{' '}
                      {lastTriggerRun.skipped_already_fired} already fired
                    </>
                  }
                  actions={
                    <IconButton label="Close results" className="-mr-2 -mt-1" onClick={() => setLastTriggerRun(null)}>
                      <X className="h-4 w-4" />
                    </IconButton>
                  }
                >
                  {lastTriggerRun.dry_run ? 'Dry run' : 'Run'}: {lastTriggerRun.trigger_name}
                </SectionTitle>
                {lastTriggerRun.results.length === 0 ? (
                  <p className="mt-3 text-xs text-zinc-500">No records meet the condition.</p>
                ) : (
                  <div className="mt-2 max-h-80 divide-y divide-white/[0.06] overflow-y-auto text-xs">
                    {lastTriggerRun.results.map((r) => (
                      <div key={r.object_id} className="flex items-start justify-between gap-3 py-2.5">
                        <div className="min-w-0">
                          <div className="font-medium text-zinc-100">{r.object_label}</div>
                          <div className="mt-0.5 break-words text-zinc-400">{r.detail}</div>
                        </div>
                        <Badge
                          variant={
                            r.status === 'fired'
                              ? 'success'
                              : r.status === 'error'
                                ? 'high'
                                : r.status === 'would_fire'
                                  ? 'default'
                                  : 'muted'
                          }
                        >
                          {RUN_STATUS_LABELS[r.status]}
                        </Badge>
                      </div>
                    ))}
                  </div>
                )}
              </Card>
            )}

            <Card className="overflow-hidden">
              <SectionTitle className="px-5 pb-3 pt-5">
                Your triggers{triggers ? ` (${triggers.length})` : ''}
              </SectionTitle>
              {triggers === null ? (
                <SkeletonRows rows={3} />
              ) : triggers.length === 0 ? (
                <EmptyState icon={Zap} title="No triggers yet">
                  Create one to have yastr act on your live records for you.
                </EmptyState>
              ) : (
                <div className="yastr-stagger divide-y divide-white/[0.06]">
                  {triggers.map((trg) => {
                    const busy = runningTrigger?.id === trg.id;
                    return (
                      <div key={trg.id} className="space-y-3 px-5 py-4 text-xs">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="text-sm font-medium text-white">{trg.name}</div>
                            <p className="mt-1 leading-relaxed text-zinc-400">
                              For every {typeLabel(trg.object_type).toLowerCase()} where{' '}
                              {trg.conditions.map((c, idx) => (
                                <span key={idx}>
                                  {idx > 0 && ' and '}
                                  <span className="break-all font-mono text-zinc-200">{c.field}</span>{' '}
                                  {operatorText(c.op)}{' '}
                                  <span className="break-all font-mono text-zinc-200">{String(c.value)}</span>
                                </span>
                              ))}
                              : {EFFECT_LABELS[trg.effect_type].toLowerCase()}
                            </p>
                          </div>
                          <Badge variant={trg.enabled ? 'success' : 'muted'}>{trg.enabled ? 'Active' : 'Paused'}</Badge>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[11px] text-zinc-500">
                            {trg.cooldown_days ? `Cooldown ${trg.cooldown_days}d · ` : 'Once per record · '}
                            {trg.last_run_at
                              ? `Fired ${trg.fired_count} time${trg.fired_count === 1 ? '' : 's'} · last run ${formatDateTime(trg.last_run_at)}, ${trg.last_matched_count} matched`
                              : 'Never run'}
                          </span>
                          <div className="flex items-center gap-1.5">
                            {trg.fired_count > 0 && (
                              <Button
                                variant="ghost"
                                size="sm"
                                disabled={busy}
                                onClick={() => void handleResetTriggerHistory(trg)}
                              >
                                Reset
                              </Button>
                            )}
                            <Button
                              variant="outline"
                              size="sm"
                              loading={busy && runningTrigger.dryRun}
                              disabled={busy}
                              onClick={() => void handleRunTrigger(trg.id, true)}
                            >
                              Dry run
                            </Button>
                            <Button
                              variant="outline"
                              size="sm"
                              loading={busy && !runningTrigger.dryRun}
                              disabled={busy || !trg.enabled}
                              onClick={() => void handleRunTrigger(trg.id, false)}
                            >
                              Run now
                            </Button>
                            <IconButton
                              label={trg.enabled ? `Pause ${trg.name}` : `Resume ${trg.name}`}
                              onClick={() => void handleToggleTrigger(trg)}
                            >
                              {trg.enabled ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                            </IconButton>
                            <IconButton
                              label={`Delete ${trg.name}`}
                              className="hover:text-rose-300"
                              onClick={() => void handleDeleteTrigger(trg.id)}
                            >
                              <Trash2 className="h-4 w-4" />
                            </IconButton>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}

function QueryResultRow({
  item,
  onOpenCustomer,
}: {
  item: OntologyQueryItem;
  onOpenCustomer: (customerId: string) => void;
}) {
  const p = item.properties;
  const title = String(p.name ?? p.title ?? p.sku ?? p.invoice_number ?? item.id);
  const extras = [
    ...Object.entries(item.custom_properties ?? {}).map(([k, v]) => [`custom.${k}`, v] as const),
    ...Object.entries(item.derived_values ?? {}).map(([k, v]) => [`derived.${k}`, v] as const),
  ].filter(([, v]) => v !== null && v !== undefined);

  return (
    <div className="space-y-2 py-3.5 text-xs">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm font-medium text-white">{title}</div>
          <div className="break-all font-mono text-[11px] text-zinc-500">{item.id}</div>
        </div>
        <div className="flex shrink-0 items-center gap-3">
          {item.links && item.links.length > 0 && (
            <span className="text-[11px] text-zinc-500">
              {item.links.length} link{item.links.length === 1 ? '' : 's'}
            </span>
          )}
          {item.object_type === 'customer' && <TextLink onClick={() => onOpenCustomer(item.id)}>Open account</TextLink>}
        </div>
      </div>
      <dl className="flex flex-wrap gap-x-5 gap-y-1">
        {Object.entries(p)
          .filter(([k]) => !['id', 'name', 'title', 'updated_at'].includes(k))
          .slice(0, 6)
          .map(([k, v]) => (
            <div key={k} className="flex min-w-0 gap-1.5">
              <dt className="text-zinc-500">{k.replace(/_/g, ' ')}</dt>
              <dd className="min-w-0 break-words font-mono tabular-nums text-zinc-200">{renderPropValue(v)}</dd>
            </div>
          ))}
      </dl>
      {extras.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {extras.map(([k, v]) => (
            <Tag key={k}>
              {k} = {String(v)}
            </Tag>
          ))}
        </div>
      )}
    </div>
  );
}
