import { useCallback, useEffect, useMemo, useState } from 'react';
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
  Play,
  Plus,
  RefreshCw,
  Shield,
  SlidersHorizontal,
  Terminal,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import type { Money, Role } from '@yastr/ontology';
import {
  api,
  ApiError,
  type OntologyEntityCustomProperty,
  type OntologyManifestPayload,
  type OntologyQueryPayload,
  type OntologySchemaGraphPayload,
  type OntologySelectableEntity,
  type OntologyTraversalNode,
  type OntologyTraversalPayload,
  type OntologyTriggerItem,
  type OntologyTriggerRunPayload,
} from '../lib/api';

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
import { formatMoney } from '../lib/utils';
import { useToast } from '../components/Toast';
import { Badge, Button, Card, Input, PageHeader, Skeleton } from '../components/ui';

type ExplorerMode = 'schema' | 'traverse' | 'api' | 'triggers';
type TraversableType = 'customer' | 'product' | 'supplier';

const DOMAIN_COLORS: Record<string, { dot: string; label: string }> = {
  supply: { dot: 'bg-amber-400', label: 'Supply & Inventory' },
  commercial: { dot: 'bg-blue-400', label: 'Commercial' },
  financial: { dot: 'bg-emerald-400', label: 'Financial Ledger' },
  execution: { dot: 'bg-rose-400', label: 'Executable Actions' },
};

function renderPropValue(val: unknown): string {
  if (val === null || val === undefined || val === '') return '—';
  if (typeof val === 'boolean') return val ? 'Yes' : 'No';
  if (typeof val === 'object' && 'amount' in (val as Record<string, unknown>)) {
    return formatMoney(val as Money);
  }
  return String(val);
}

function SchemaGraphCanvas({
  graph,
  selectedType,
  onSelectType,
}: {
  graph: OntologySchemaGraphPayload;
  selectedType: string | null;
  onSelectType: (type: string) => void;
}) {
  const nodeMap = useMemo(() => new Map(graph.nodes.map((n) => [n.type, n])), [graph.nodes]);

  return (
    <div className="relative w-full overflow-x-auto">
      <svg
        viewBox="0 0 1000 500"
        className="h-[460px] w-full min-w-[740px]"
        role="img"
        aria-label="Compiled business ontology schema graph"
      >
        <defs>
          <marker
            id="ontArrow"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="rgba(255,255,255,0.28)" />
          </marker>
          <marker
            id="ontArrowActive"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#60a5fa" />
          </marker>
        </defs>

        {/* Directional Schema Edges */}
        {graph.edges.map((edge) => {
          const from = nodeMap.get(edge.from);
          const to = nodeMap.get(edge.to);
          if (!from || !to) return null;
          const isHighlighted = selectedType === edge.from || selectedType === edge.to;
          const dx = to.x - from.x;
          const dy = to.y - from.y;
          const dist = Math.max(1, Math.hypot(dx, dy));
          const sx = from.x + (dx / dist) * 66;
          const sy = from.y + (dy / dist) * 26;
          const tx = to.x - (dx / dist) * 68;
          const ty = to.y - (dy / dist) * 28;
          const mx = (sx + tx) / 2;
          const my = (sy + ty) / 2 - 12;

          return (
            <g key={edge.id}>
              <path
                d={`M ${sx.toFixed(1)} ${sy.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)}, ${tx.toFixed(1)} ${ty.toFixed(1)}`}
                fill="none"
                stroke={isHighlighted ? '#60a5fa' : 'rgba(255, 255, 255, 0.14)'}
                strokeWidth={isHighlighted ? 1.8 : 1.1}
                strokeDasharray={isHighlighted ? '5 4' : undefined}
                className={isHighlighted ? 'schematic-flow' : undefined}
                markerEnd={isHighlighted ? 'url(#ontArrowActive)' : 'url(#ontArrow)'}
              />
              <text
                x={mx}
                y={my - 2}
                textAnchor="middle"
                fill={isHighlighted ? '#93c5fd' : '#71717a'}
                fontSize="9"
                fontFamily="ui-monospace, SFMono-Regular, monospace"
              >
                {edge.link_type}
              </text>
            </g>
          );
        })}

        {/* Object Type Nodes */}
        {graph.nodes.map((node) => {
          const isSelected = selectedType === node.type;
          const domainDotFill =
            node.domain === 'supply'
              ? '#fbbf24'
              : node.domain === 'financial'
                ? '#34d399'
                : node.domain === 'execution'
                  ? '#fb7185'
                  : '#60a5fa';
          return (
            <g
              key={node.type}
              transform={`translate(${node.x - 74}, ${node.y - 28})`}
              onClick={() => onSelectType(node.type)}
              className="cursor-pointer"
            >
              <rect
                width="148"
                height="56"
                rx="14"
                fill={isSelected ? 'rgba(37, 99, 235, 0.22)' : 'rgba(14, 17, 24, 0.92)'}
                stroke={isSelected ? '#60a5fa' : 'rgba(255, 255, 255, 0.14)'}
                strokeWidth={isSelected ? 1.8 : 1}
              />
              <circle cx="16" cy="20" r="4" fill={domainDotFill} />
              <text
                x="28"
                y="24"
                fill="#ffffff"
                fontSize="12"
                fontWeight="600"
                fontFamily="Inter, sans-serif"
              >
                {node.label}
              </text>
              <text
                x="16"
                y="43"
                fill="#a1a1aa"
                fontSize="10"
                fontFamily="ui-monospace, SFMono-Regular, monospace"
              >
                {node.count} {node.count === 1 ? 'record' : 'records'}
              </text>
              {node.hidden_fields_count > 0 && (
                <text
                  x="136"
                  y="43"
                  textAnchor="end"
                  fill="#fbbf24"
                  fontSize="9"
                  fontFamily="ui-monospace, SFMono-Regular, monospace"
                >
                  -{node.hidden_fields_count}f
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function EntityTraversalCanvas({
  traversal,
  selectedNodeId,
  onSelectNode,
}: {
  traversal: OntologyTraversalPayload;
  selectedNodeId: string;
  onSelectNode: (node: OntologyTraversalNode) => void;
}) {
  const cx = 440;
  const cy = 240;

  const positionedNodes = useMemo(() => {
    const outer = traversal.nodes.slice(0, 14);
    const total = Math.max(1, outer.length);
    return outer.map((node, i) => {
      const angle = (i / total) * Math.PI * 2 - Math.PI / 2;
      const rx = total > 8 ? 310 : 275;
      const ry = total > 8 ? 175 : 158;
      return {
        node,
        x: cx + Math.cos(angle) * rx,
        y: cy + Math.sin(angle) * ry,
      };
    });
  }, [traversal.nodes]);

  const posMap = useMemo(() => {
    const m = new Map<string, { x: number; y: number }>();
    m.set(traversal.root.id, { x: cx, y: cy });
    for (const p of positionedNodes) m.set(p.node.id, { x: p.x, y: p.y });
    return m;
  }, [traversal.root.id, positionedNodes]);

  const typeAccent = (t: string) => {
    if (t === 'invoice' || t === 'payment') return '#34d399';
    if (t === 'action') return '#fb7185';
    if (t === 'product' || t === 'supplier') return '#fbbf24';
    if (t === 'account') return '#a78bfa';
    return '#60a5fa';
  };

  return (
    <div className="relative w-full overflow-x-auto">
      <svg
        viewBox="0 0 880 480"
        className="h-[460px] w-full min-w-[680px]"
        role="img"
        aria-label={`Live entity graph centered on ${traversal.root.label}`}
      >
        {/* Edges */}
        {traversal.edges.map((edge) => {
          const a = posMap.get(edge.from_id);
          const b = posMap.get(edge.to_id);
          if (!a || !b) return null;
          const isSelected = selectedNodeId === edge.from_id || selectedNodeId === edge.to_id;
          const mx = (a.x + b.x) / 2;
          const my = (a.y + b.y) / 2;
          return (
            <g key={edge.id}>
              <line
                x1={a.x}
                y1={a.y}
                x2={b.x}
                y2={b.y}
                stroke={
                  edge.kind === 'custom'
                    ? '#60a5fa'
                    : isSelected
                      ? 'rgba(255,255,255,0.45)'
                      : 'rgba(255,255,255,0.14)'
                }
                strokeWidth={edge.kind === 'custom' || isSelected ? 1.8 : 1.1}
                strokeDasharray={edge.kind === 'custom' ? '5 3' : undefined}
              />
              <text
                x={mx}
                y={my - 4}
                textAnchor="middle"
                fill={edge.kind === 'custom' ? '#93c5fd' : '#71717a'}
                fontSize="8.5"
                fontFamily="ui-monospace, SFMono-Regular, monospace"
              >
                {edge.link_type}
              </text>
            </g>
          );
        })}

        {/* Orbiting Connected Nodes */}
        {positionedNodes.map(({ node, x, y }) => {
          const isSelected = selectedNodeId === node.id;
          const shortLabel = node.label.length > 20 ? `${node.label.slice(0, 19)}…` : node.label;
          return (
            <g
              key={node.id}
              transform={`translate(${x - 74}, ${y - 24})`}
              onClick={() => onSelectNode(node)}
              className="cursor-pointer"
            >
              <rect
                width="148"
                height="48"
                rx="12"
                fill={isSelected ? 'rgba(37, 99, 235, 0.22)' : 'rgba(13, 16, 23, 0.94)'}
                stroke={isSelected ? '#60a5fa' : 'rgba(255, 255, 255, 0.14)'}
                strokeWidth={isSelected ? 1.7 : 1}
              />
              <circle cx="14" cy="17" r="3.5" fill={typeAccent(node.type)} />
              <text
                x="24"
                y="20"
                fill="#ffffff"
                fontSize="10.5"
                fontWeight="600"
                fontFamily="Inter, sans-serif"
              >
                {shortLabel}
              </text>
              <text
                x="14"
                y="36"
                fill="#a1a1aa"
                fontSize="9"
                fontFamily="ui-monospace, SFMono-Regular, monospace"
              >
                {node.type.toUpperCase()}
                {node.status ? ` · ${node.status}` : ''}
              </text>
            </g>
          );
        })}

        {/* Center Root Golden Entity */}
        <g
          transform={`translate(${cx - 94}, ${cy - 34})`}
          onClick={() => onSelectNode(traversal.root)}
          className="cursor-pointer"
        >
          <rect
            width="188"
            height="68"
            rx="16"
            fill="rgba(22, 34, 62, 0.95)"
            stroke={selectedNodeId === traversal.root.id ? '#60a5fa' : 'rgba(96, 165, 250, 0.55)'}
            strokeWidth="2"
          />
          <text
            x="94"
            y="22"
            textAnchor="middle"
            fill="#93c5fd"
            fontSize="9"
            fontWeight="600"
            fontFamily="ui-monospace, SFMono-Regular, monospace"
          >
            {traversal.root.type.toUpperCase()} // ROOT
          </text>
          <text
            x="94"
            y="42"
            textAnchor="middle"
            fill="#ffffff"
            fontSize="12.5"
            fontWeight="600"
            fontFamily="Inter, sans-serif"
          >
            {traversal.root.label.length > 22
              ? `${traversal.root.label.slice(0, 21)}…`
              : traversal.root.label}
          </text>
          <text
            x="94"
            y="57"
            textAnchor="middle"
            fill="#a1a1aa"
            fontSize="9.5"
            fontFamily="ui-monospace, SFMono-Regular, monospace"
          >
            {traversal.root.subtitle.slice(0, 28)}
          </text>
        </g>
      </svg>
    </div>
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
  const canEditLinks = role === 'owner' || role === 'admin';
  const [mode, setMode] = useState<ExplorerMode>('schema');
  const [graph, setGraph] = useState<OntologySchemaGraphPayload | null>(null);
  const [selectedSchemaType, setSelectedSchemaType] = useState<string>('customer');
  const [loadingGraph, setLoadingGraph] = useState(true);

  // Traversal state
  const [entityType, setEntityType] = useState<TraversableType>('customer');
  const [entities, setEntities] = useState<OntologySelectableEntity[]>([]);
  const [selectedEntityId, setSelectedEntityId] = useState<string>('');
  const [traversal, setTraversal] = useState<OntologyTraversalPayload | null>(null);
  const [inspectedNode, setInspectedNode] = useState<OntologyTraversalNode | null>(null);
  const [loadingTraversal, setLoadingTraversal] = useState(false);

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

  // Pillar 6: Declarative Triggers state
  const [triggers, setTriggers] = useState<OntologyTriggerItem[]>([]);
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
  const [trgDueDays, setTrgDueDays] = useState(3);
  const [trgPropKey, setTrgPropKey] = useState('');
  const [trgPropVal, setTrgPropVal] = useState('');
  const [savingTrigger, setSavingTrigger] = useState(false);
  const [runningTriggerId, setRunningTriggerId] = useState<string | null>(null);
  const [lastTriggerRun, setLastTriggerRun] = useState<OntologyTriggerRunPayload | null>(null);

  const loadGraph = useCallback(async () => {
    setLoadingGraph(true);
    try {
      const res = await api.getOntologyGraph();
      setGraph(res.data);
      if (res.data.nodes.length > 0 && !res.data.nodes.some((n) => n.type === selectedSchemaType)) {
        setSelectedSchemaType(res.data.nodes[0]!.type);
      }
    } catch (err) {
      pushToast('error', err instanceof ApiError ? err.message : 'Failed to load ontology graph');
    } finally {
      setLoadingGraph(false);
    }
  }, [pushToast, selectedSchemaType]);

  useEffect(() => {
    void loadGraph();
  }, [loadGraph]);

  const loadEntitiesForType = useCallback(
    async (t: TraversableType, preferredId?: string) => {
      try {
        const res = await api.listOntologyEntities(t);
        setEntities(res.data.items);
        const nextId =
          preferredId && res.data.items.some((i) => i.id === preferredId)
            ? preferredId
            : (res.data.items[0]?.id ?? '');
        setSelectedEntityId(nextId);
      } catch {
        setEntities([]);
        setSelectedEntityId('');
      }
    },
    [],
  );

  useEffect(() => {
    if (mode === 'traverse') {
      void loadEntitiesForType(entityType);
    }
  }, [mode, entityType, loadEntitiesForType]);

  const buildCurrentQueryPayload = useCallback(() => {
    const trimmedVal = queryValue.trim();
    let typedVal: string | number | boolean = trimmedVal;
    if (trimmedVal === 'true') typedVal = true;
    else if (trimmedVal === 'false') typedVal = false;
    else if (trimmedVal !== '' && !Number.isNaN(Number(trimmedVal)) && ['gt', 'gte', 'lt', 'lte'].includes(queryOp)) {
      typedVal = Number(trimmedVal);
    }
    return {
      object_type: queryObjType,
      filters:
        queryField && trimmedVal !== ''
          ? [{ field: queryField, op: queryOp, value: typedVal }]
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
      setMcpHandshake({
        protocolVersion: initRes.result?.protocolVersion ?? '2025-03-26',
        serverName: initRes.result?.serverInfo?.name ?? 'yastr-ontology-mcp',
        tools: (toolsRes.result?.tools ?? []).map((t) => t.name),
      });
      pushToast('success', 'Live MCP handshake & tool discovery succeeded.');
    } catch (err) {
      pushToast('error', err instanceof ApiError ? err.message : 'MCP handshake failed');
    } finally {
      setTestingMcp(false);
    }
  }, [pushToast]);

  useEffect(() => {
    if (mode !== 'api') return;
    api
      .getOntologyManifest()
      .then((res) => setManifest(res.data))
      .catch(() => {});
    if (!queryResult) {
      void runPlaygroundQuery();
    }
  }, [mode, queryResult, runPlaygroundQuery]);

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

  async function handleCreateTrigger(e: React.FormEvent) {
    e.preventDefault();
    if (!trgName.trim() || !trgField.trim() || trgValue.trim() === '') return;
    let typedVal: string | number | boolean = trgValue.trim();
    if (typedVal === 'true') typedVal = true;
    else if (typedVal === 'false') typedVal = false;
    else if (!Number.isNaN(Number(typedVal)) && ['gt', 'gte', 'lt', 'lte'].includes(trgOp)) {
      typedVal = Number(typedVal);
    }

    const effect =
      trgEffectType === 'create_task'
        ? {
            effect_type: 'create_task' as const,
            title_template: trgTitleTemplate.trim(),
            due_in_days: Number(trgDueDays) || 3,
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
      await api.createOntologyTrigger({
        name: trgName.trim(),
        object_type: trgObjType,
        conditions: [{ field: trgField, op: trgOp, value: typedVal }],
        effect,
      });
      pushToast('success', `Created declarative trigger "${trgName.trim()}".`);
      setTrgName('');
      await loadTriggers();
    } catch (err) {
      pushToast('error', err instanceof ApiError ? err.message : 'Failed to create trigger');
    } finally {
      setSavingTrigger(false);
    }
  }

  async function handleRunTrigger(id: string, dryRun: boolean) {
    setRunningTriggerId(id);
    try {
      const res = await api.runOntologyTrigger(id, dryRun);
      setLastTriggerRun(res.data);
      pushToast(
        dryRun ? 'info' : 'success',
        dryRun
          ? `Dry-run matched ${res.data.matched_count} ${res.data.object_type}(s).`
          : `Executed trigger: ${res.data.fired_count} fired, ${res.data.skipped_already_fired} skipped (idempotent).`,
      );
      if (!dryRun) await loadTriggers();
    } catch (err) {
      pushToast('error', err instanceof ApiError ? err.message : 'Trigger execution failed');
    } finally {
      setRunningTriggerId(null);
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
      pushToast('info', 'Declarative trigger removed.');
      if (lastTriggerRun?.trigger_id === id) setLastTriggerRun(null);
      await loadTriggers();
    } catch (err) {
      pushToast('error', err instanceof ApiError ? err.message : 'Failed to delete trigger');
    }
  }

  const runTraversal = useCallback(
    async (t: TraversableType, id: string) => {
      if (!id) {
        setTraversal(null);
        setInspectedNode(null);
        return;
      }
      setLoadingTraversal(true);
      try {
        const res = await api.traverseOntologyEntity(t, id);
        setTraversal(res.data);
        setInspectedNode(res.data.root);
        const drafts: Record<string, string> = {};
        for (const cp of res.data.custom_properties ?? []) {
          drafts[cp.key] = cp.value === null || cp.value === undefined ? '' : String(cp.value);
        }
        setPropDrafts(drafts);
      } catch (err) {
        setTraversal(null);
        pushToast('error', err instanceof ApiError ? err.message : 'Unable to traverse entity');
      } finally {
        setLoadingTraversal(false);
      }
    },
    [pushToast],
  );

  useEffect(() => {
    if (mode === 'traverse' && selectedEntityId) {
      void runTraversal(entityType, selectedEntityId);
    }
  }, [mode, entityType, selectedEntityId, runTraversal]);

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

  async function handleCreateLink(e: React.FormEvent) {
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
      pushToast('success', `Linked ${traversal.root.label} —[${linkLabel.trim().toUpperCase()}]→ target.`);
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
      pushToast('info', 'Custom ontology link removed.');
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

  async function handleCreatePropertyDef(e: React.FormEvent) {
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
      pushToast('success', `Defined {{custom_${key}}} on ${selectedSchemaNode.label}.`);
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
      pushToast('info', `Removed custom property "${key}".`);
      await loadGraph();
    } catch (err) {
      pushToast('error', err instanceof ApiError ? err.message : 'Failed to delete property');
    }
  }

  async function handleCreateDerivedFn(e: React.FormEvent) {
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
      pushToast('success', `Compiled derived function ${fnKey.trim()}() on ${selectedSchemaNode.label}.`);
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
      pushToast('info', `Removed derived function "${key}()".`);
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
        pushToast('error', `"${prop.label}" requires a valid number.`);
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
          ? `Cleared ${prop.label}.`
          : `Saved ${prop.label} = ${String(payloadValue)}.`,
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

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="SPEC 01 & 03 // COMPILED BUSINESS ONTOLOGY"
        title="Ontology Explorer"
        subtitle="Inspect typed objects, RBAC field masks, derived functions, and traverse live entity subgraphs backed by the D1 Property Graph."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-full border border-white/10 bg-white/[0.03] p-1 text-xs">
              <button
                type="button"
                onClick={() => setMode('schema')}
                className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 font-medium transition-all duration-150 cursor-pointer ${
                  mode === 'schema'
                    ? 'yastr-light-surface bg-white text-zinc-950 font-semibold'
                    : 'text-zinc-400 hover:text-white'
                }`}
              >
                <Network className="h-3.5 w-3.5" />
                Schema &amp; Lineage
              </button>
              <button
                type="button"
                onClick={() => setMode('traverse')}
                className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 font-medium transition-all duration-150 cursor-pointer ${
                  mode === 'traverse'
                    ? 'yastr-light-surface bg-white text-zinc-950 font-semibold'
                    : 'text-zinc-400 hover:text-white'
                }`}
              >
                <GitBranch className="h-3.5 w-3.5" />
                Entity Traversal
              </button>
              <button
                type="button"
                onClick={() => setMode('api')}
                className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 font-medium transition-all duration-150 cursor-pointer ${
                  mode === 'api'
                    ? 'yastr-light-surface bg-white text-zinc-950 font-semibold'
                    : 'text-zinc-400 hover:text-white'
                }`}
              >
                <Terminal className="h-3.5 w-3.5" />
                Query &amp; Agent API
              </button>
              {canEditLinks && (
                <button
                  type="button"
                  onClick={() => setMode('triggers')}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 font-medium transition-all duration-150 cursor-pointer ${
                    mode === 'triggers'
                      ? 'yastr-light-surface bg-white text-zinc-950 font-semibold'
                      : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  <Zap className="h-3.5 w-3.5" />
                  Declarative Triggers
                </button>
              )}
            </div>
            <Button variant="outline" size="sm" onClick={() => void loadGraph()}>
              <RefreshCw className={`h-3.5 w-3.5 ${loadingGraph ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
          </div>
        }
      />

      {loadingGraph || !graph ? (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          <Card className="lg:col-span-8 p-6">
            <Skeleton className="h-[440px] w-full" />
          </Card>
          <Card className="lg:col-span-4 p-6 space-y-3">
            <Skeleton className="h-5 w-36" />
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-32 w-full" />
          </Card>
        </div>
      ) : mode === 'schema' ? (
        <div key="mode-schema" className="yastr-screen-enter grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* Left 8 cols: Interactive Schema Graph */}
          <Card className="lg:col-span-8 p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-3 text-[11px] text-zinc-400">
                {Object.entries(DOMAIN_COLORS).map(([k, v]) => (
                  <span key={k} className="inline-flex items-center gap-1.5">
                    <span className={`h-2 w-2 rounded-full ${v.dot}`} />
                    {v.label}
                  </span>
                ))}
              </div>
              <div className="flex items-center gap-2 font-mono text-[10px] text-zinc-500">
                <span>{graph.total_objects} live objects</span>
                <span>·</span>
                <span>{graph.custom_links_count} custom links</span>
                <span>·</span>
                <span>{graph.storage_engine}</span>
              </div>
            </div>

            <SchemaGraphCanvas
              graph={graph}
              selectedType={selectedSchemaNode?.type ?? null}
              onSelectType={(t) => {
                setSelectedSchemaType(t);
                setShowPropForm(false);
                setShowFnForm(false);
              }}
            />
          </Card>

          {/* Right 4 cols: Object Type Inspector */}
          <Card className="lg:col-span-4 p-5 space-y-4">
            {selectedSchemaNode ? (
              <>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                      OBJECT TYPE // {selectedSchemaNode.domain}
                    </div>
                    <h2 className="mt-0.5 text-lg font-semibold text-white">
                      {selectedSchemaNode.label}
                    </h2>
                  </div>
                  <Badge variant="info">{selectedSchemaNode.count} live</Badge>
                </div>

                {/* RBAC Field Visibility */}
                <div className="rounded-xl border border-white/[0.08] bg-white/[0.03] p-3 space-y-2">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="flex items-center gap-1.5 font-medium text-zinc-200">
                      <Shield className="h-3.5 w-3.5 text-zinc-400" />
                      Visible Properties ({graph.role})
                    </span>
                    {selectedSchemaNode.hidden_fields_count > 0 && (
                      <Badge variant="medium">
                        {selectedSchemaNode.hidden_fields_count} stripped
                      </Badge>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {selectedSchemaNode.visible_fields.map((f) => (
                      <span
                        key={f}
                        className="rounded-md border border-white/10 bg-white/[0.04] px-2 py-0.5 font-mono text-[10px] text-zinc-300"
                      >
                        {f}
                      </span>
                    ))}
                  </div>
                </div>

                {/* Derived Functions (Built-in + Pillar 5 Company Formulas) */}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                      <Calculator className="h-3 w-3 text-zinc-400" />
                      Derived Functions (
                      {selectedSchemaNode.derived_functions.length +
                        (selectedSchemaNode.custom_derived_functions?.length ?? 0)}
                      )
                    </span>
                    {canEditLinks && selectedSchemaNode.traversable && (
                      <button
                        type="button"
                        onClick={() => setShowFnForm((v) => !v)}
                        className="inline-flex items-center gap-1 rounded-full border border-white/12 bg-white/[0.04] px-2.5 py-1 text-[11px] font-medium text-zinc-200 hover:bg-white/[0.08] cursor-pointer"
                      >
                        <Plus className="h-3 w-3" />
                        Formula
                      </button>
                    )}
                  </div>

                  {showFnForm && canEditLinks && selectedSchemaNode.traversable && (
                    <form
                      onSubmit={(e) => void handleCreateDerivedFn(e)}
                      className="rounded-xl border border-white/10 bg-white/[0.03] p-3 space-y-2.5 text-xs"
                    >
                      {/* One-click presets */}
                      <div className="flex flex-wrap gap-1.5">
                        {DERIVED_FORMULA_PRESETS[selectedSchemaNode.type as TraversableType].map(
                          (preset) => (
                            <button
                              key={preset.key}
                              type="button"
                              onClick={() => {
                                setFnLabel(preset.label);
                                setFnKey(preset.key);
                                setFnKeyTouched(true);
                                setFnExpr(preset.expression);
                                setFnUnit(preset.unit);
                              }}
                              className="rounded-full border border-blue-500/25 bg-blue-500/[0.08] px-2.5 py-0.5 text-[10px] text-blue-200 hover:bg-blue-500/20 cursor-pointer"
                            >
                              + {preset.label}
                            </button>
                          ),
                        )}
                      </div>

                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="mb-1 block text-[10px] text-zinc-400">Label</label>
                          <Input
                            value={fnLabel}
                            onChange={(e) => {
                              const v = e.target.value;
                              setFnLabel(v);
                              if (!fnKeyTouched) setFnKey(slugifyKey(v));
                            }}
                            placeholder="Credit Utilization %"
                            required
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[10px] text-zinc-400">Key</label>
                          <Input
                            value={fnKey}
                            onChange={(e) => {
                              setFnKeyTouched(true);
                              setFnKey(e.target.value.toLowerCase());
                            }}
                            placeholder="credit_util_pct"
                            pattern="^[a-z][a-z0-9_]{1,40}$"
                            required
                          />
                        </div>
                      </div>

                      <div>
                        <label className="mb-1 block text-[10px] text-zinc-400">
                          Formula Expression (arithmetic + min/max/round/clamp/coalesce)
                        </label>
                        <Input
                          value={fnExpr}
                          onChange={(e) => setFnExpr(e.target.value)}
                          placeholder="round((open_balance_gbp / credit_limit_gbp) * 100, 1)"
                          className="font-mono text-[11px]"
                          required
                        />
                      </div>

                      <div>
                        <label className="mb-1 block text-[10px] text-zinc-400">Output Unit</label>
                        <select
                          value={fnUnit}
                          onChange={(e) => setFnUnit(e.target.value as DerivedUnitType)}
                          className="h-9 w-full rounded-xl border border-white/12 bg-white/[0.04] px-3 text-xs text-zinc-100"
                        >
                          <option value="pct">Percentage (%)</option>
                          <option value="gbp">Currency (£ GBP)</option>
                          <option value="ratio">Ratio (x)</option>
                          <option value="days">Days (d)</option>
                          <option value="number">Plain Number</option>
                        </select>
                      </div>

                      <div className="flex items-center gap-2 pt-0.5">
                        <Button type="submit" size="sm" disabled={savingFnDef}>
                          {savingFnDef ? 'Compiling...' : 'Save Formula'}
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => setShowFnForm(false)}
                        >
                          Cancel
                        </Button>
                      </div>
                    </form>
                  )}

                  {selectedSchemaNode.derived_functions.length === 0 &&
                  (selectedSchemaNode.custom_derived_functions?.length ?? 0) === 0 ? (
                    <p className="text-xs text-zinc-500">No derived metrics attached to this object.</p>
                  ) : (
                    <div className="space-y-1.5">
                      {selectedSchemaNode.derived_functions.map((fn) => (
                        <div
                          key={fn.name}
                          className="rounded-xl border border-white/[0.07] bg-white/[0.025] px-3 py-2 text-xs"
                        >
                          <div className="font-mono font-medium text-blue-300">{fn.name}()</div>
                          <div className="mt-0.5 text-[11px] text-zinc-400">{fn.description}</div>
                        </div>
                      ))}
                      {(selectedSchemaNode.custom_derived_functions ?? []).map((cf) => (
                        <div
                          key={cf.id}
                          className="rounded-xl border border-emerald-500/20 bg-emerald-500/[0.04] px-3 py-2 text-xs space-y-1"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <span className="font-medium text-zinc-100">{cf.label}</span>
                              <span className="ml-2 rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[9.5px] uppercase text-emerald-300">
                                {cf.output_unit}
                              </span>
                            </div>
                            {canEditLinks && (
                              <button
                                type="button"
                                onClick={() => void handleDeleteDerivedFn(cf.id, cf.key)}
                                className="text-zinc-500 hover:text-rose-300 cursor-pointer"
                                title="Delete derived function"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                          <div className="font-mono text-[10px] text-zinc-300 break-all">
                            = {cf.expression}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 font-mono text-[9.5px]">
                            <span className="text-blue-300">{cf.template_var}</span>
                            <span className="text-zinc-500">·</span>
                            <span className="text-zinc-400">{cf.filter_field}</span>
                            {cf.auto_masked_roles.length > 0 && (
                              <span className="inline-flex items-center gap-1 rounded bg-amber-500/10 px-1.5 py-0.5 text-amber-300">
                                <Lock className="h-2.5 w-2.5" />
                                auto-masked: {cf.auto_masked_roles.join(', ')}
                              </span>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Bound Playbooks */}
                {selectedSchemaNode.bound_playbooks.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                      Bound Executable Playbooks
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {selectedSchemaNode.bound_playbooks.map((pb) => (
                        <Badge key={pb} variant="default">
                          {pb}
                        </Badge>
                      ))}
                    </div>
                  </div>
                )}

                {/* Pillar 2: Extensible Custom Properties Designer */}
                {selectedSchemaNode.traversable && (
                  <div className="space-y-2.5 border-t border-white/[0.07] pt-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                        <SlidersHorizontal className="h-3 w-3 text-zinc-400" />
                        Custom Properties ({selectedSchemaNode.custom_properties?.length ?? 0})
                      </span>
                      {canEditLinks && (
                        <button
                          type="button"
                          onClick={() => setShowPropForm((v) => !v)}
                          className="inline-flex items-center gap-1 rounded-full border border-white/12 bg-white/[0.04] px-2.5 py-1 text-[11px] font-medium text-zinc-200 hover:bg-white/[0.08] cursor-pointer"
                        >
                          <Plus className="h-3 w-3" />
                          Define
                        </button>
                      )}
                    </div>

                    {showPropForm && canEditLinks && (
                      <form
                        onSubmit={(e) => void handleCreatePropertyDef(e)}
                        className="rounded-xl border border-white/10 bg-white/[0.03] p-3 space-y-2.5 text-xs"
                      >
                        <div className="grid grid-cols-2 gap-2">
                          <div>
                            <label className="mb-1 block text-[10px] text-zinc-400">Label</label>
                            <Input
                              value={propLabel}
                              onChange={(e) => {
                                const val = e.target.value;
                                setPropLabel(val);
                                if (!propKeyTouched) setPropKey(slugifyKey(val));
                              }}
                              placeholder="Account Tier"
                              required
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-[10px] text-zinc-400">Key (snake_case)</label>
                            <Input
                              value={propKey}
                              onChange={(e) => {
                                setPropKeyTouched(true);
                                setPropKey(e.target.value.toLowerCase());
                              }}
                              placeholder="account_tier"
                              pattern="^[a-z][a-z0-9_]{1,40}$"
                              required
                            />
                          </div>
                        </div>

                        <div>
                          <label className="mb-1 block text-[10px] text-zinc-400">Data Type</label>
                          <select
                            value={propType}
                            onChange={(e) => setPropType(e.target.value as CustomPropValueType)}
                            className="h-9 w-full rounded-xl border border-white/12 bg-white/[0.04] px-3 text-xs text-zinc-100"
                          >
                            <option value="enum">Enum (allowed values)</option>
                            <option value="string">Text (string)</option>
                            <option value="number">Number</option>
                            <option value="boolean">Boolean (Yes / No)</option>
                            <option value="date">Date (YYYY-MM-DD)</option>
                          </select>
                        </div>

                        {propType === 'enum' && (
                          <div>
                            <label className="mb-1 block text-[10px] text-zinc-400">
                              Options (comma-separated)
                            </label>
                            <Input
                              value={propEnumRaw}
                              onChange={(e) => setPropEnumRaw(e.target.value)}
                              placeholder="VIP, Standard, Wholesale"
                              required
                            />
                          </div>
                        )}

                        <div className="space-y-1">
                          <div className="text-[10px] text-zinc-400">RBAC Mask (hide from roles)</div>
                          <div className="flex flex-wrap gap-3 text-[11px] text-zinc-300">
                            <label className="inline-flex items-center gap-1.5 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={propHideSalesRep}
                                onChange={(e) => setPropHideSalesRep(e.target.checked)}
                                className="rounded border-white/20 bg-transparent"
                              />
                              sales_rep
                            </label>
                            <label className="inline-flex items-center gap-1.5 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={propHideCreditControl}
                                onChange={(e) => setPropHideCreditControl(e.target.checked)}
                                className="rounded border-white/20 bg-transparent"
                              />
                              credit_control
                            </label>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 pt-1">
                          <Button type="submit" size="sm" disabled={savingPropDef}>
                            {savingPropDef ? 'Saving...' : 'Save Property'}
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => setShowPropForm(false)}
                          >
                            Cancel
                          </Button>
                        </div>
                      </form>
                    )}

                    {!selectedSchemaNode.custom_properties ||
                    selectedSchemaNode.custom_properties.length === 0 ? (
                      <p className="text-[11px] text-zinc-500">
                        No custom properties yet. Define typed fields to use in playbooks via{' '}
                        <code className="font-mono text-zinc-300">{'{{custom_key}}'}</code>.
                      </p>
                    ) : (
                      <div className="space-y-1.5">
                        {selectedSchemaNode.custom_properties.map((cp) => (
                          <div
                            key={cp.id}
                            className="rounded-xl border border-white/[0.08] bg-white/[0.025] px-3 py-2 text-xs"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="min-w-0">
                                <span className="font-medium text-zinc-100">{cp.label}</span>
                                <span className="ml-2 rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[9.5px] uppercase text-zinc-400">
                                  {cp.value_type}
                                </span>
                              </div>
                              {canEditLinks && (
                                <button
                                  type="button"
                                  onClick={() => void handleDeletePropertyDef(cp.id, cp.key)}
                                  className="text-zinc-500 hover:text-rose-300 cursor-pointer"
                                  title="Delete property definition"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
                              <span className="text-blue-300">{cp.template_var}</span>
                              {cp.hidden_roles.length > 0 && (
                                <span className="inline-flex items-center gap-1 rounded bg-amber-500/10 px-1.5 py-0.5 text-amber-300">
                                  <Lock className="h-2.5 w-2.5" />
                                  masked: {cp.hidden_roles.join(', ')}
                                </span>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {selectedSchemaNode.traversable && (
                  <Button
                    variant="default"
                    size="sm"
                    className="w-full"
                    onClick={() => {
                      setEntityType(selectedSchemaNode.type as TraversableType);
                      setMode('traverse');
                    }}
                  >
                    Traverse Live {selectedSchemaNode.label}s
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Button>
                )}
              </>
            ) : (
              <p className="text-xs text-zinc-500">Select any object node to inspect its schema.</p>
            )}
          </Card>
        </div>
      ) : mode === 'traverse' ? (
        <div key="mode-traverse" className="yastr-screen-enter space-y-4">
          {/* Traversal Control Bar */}
          <Card className="p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-full border border-white/10 bg-white/[0.03] p-1 text-xs">
                {allowedTraversableTypes.map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setEntityType(t)}
                    className={`rounded-full px-3 py-1 capitalize font-medium transition cursor-pointer ${
                      entityType === t
                        ? 'yastr-accent-primary'
                        : 'text-zinc-400 hover:text-white'
                    }`}
                  >
                    {t}
                  </button>
                ))}
              </div>

              <select
                aria-label="Select entity to traverse"
                value={selectedEntityId}
                onChange={(e) => setSelectedEntityId(e.target.value)}
                className="h-9 min-w-[240px] rounded-xl border border-white/12 bg-white/[0.04] px-3 text-xs text-zinc-100"
              >
                {entities.length === 0 ? (
                  <option value="">No live {entityType}s yet</option>
                ) : (
                  entities.map((ent) => (
                    <option key={ent.id} value={ent.id}>
                      {ent.label} {ent.subtitle ? `(${ent.subtitle})` : ''}
                    </option>
                  ))
                )}
              </select>
            </div>

            {canEditLinks && traversal && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setShowLinkForm((v) => !v)}
              >
                <Plus className="h-3.5 w-3.5" />
                Add Custom Link
              </Button>
            )}
          </Card>

          {/* Optional Custom Link Form */}
          {showLinkForm && traversal && (
            <Card className="p-4">
              <form
                onSubmit={(e) => void handleCreateLink(e)}
                className="grid grid-cols-1 gap-2.5 sm:grid-cols-4 items-end text-xs"
              >
                <div>
                  <label className="mb-1 block text-[11px] text-zinc-400">Link Type</label>
                  <Input
                    value={linkLabel}
                    onChange={(e) => setLinkLabel(e.target.value)}
                    placeholder="e.g. PARENT_ACCOUNT"
                    required
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-zinc-400">Target Object Type</label>
                  <select
                    value={targetType}
                    onChange={(e) => setTargetType(e.target.value as TraversableType)}
                    className="h-9 w-full rounded-xl border border-white/12 bg-white/[0.04] px-3 text-xs text-zinc-100"
                  >
                    {allowedTraversableTypes.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-zinc-400">Target Entity</label>
                  <select
                    value={targetId}
                    onChange={(e) => setTargetId(e.target.value)}
                    className="h-9 w-full rounded-xl border border-white/12 bg-white/[0.04] px-3 text-xs text-zinc-100"
                  >
                    {targetEntities.map((te) => (
                      <option key={te.id} value={te.id}>
                        {te.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex items-center gap-2">
                  <Button type="submit" size="sm" disabled={savingLink || !targetId}>
                    <Link2 className="h-3.5 w-3.5" />
                    {savingLink ? 'Linking...' : 'Create Link'}
                  </Button>
                  <Button type="button" variant="ghost" size="sm" onClick={() => setShowLinkForm(false)}>
                    Cancel
                  </Button>
                </div>
              </form>
            </Card>
          )}

          {/* Live Traversal Canvas + Node Inspector */}
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <Card className="lg:col-span-8 p-5">
              {loadingTraversal ? (
                <Skeleton className="h-[460px] w-full" />
              ) : !traversal ? (
                <div className="flex h-[420px] flex-col items-center justify-center text-center">
                  <Database className="h-6 w-6 text-zinc-500" />
                  <p className="mt-2 text-xs font-medium text-zinc-200">
                    No {entityType} entities available to traverse
                  </p>
                  <p className="mt-1 max-w-md text-[11px] text-zinc-500">
                    Load the sample UK wholesale dataset from Overview or import a CSV to explore live entity relationships.
                  </p>
                </div>
              ) : (
                <>
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] text-zinc-500">
                    <span>
                      {traversal.summary.connected_nodes} connected nodes · {traversal.summary.compiled_edges} compiled edges · {traversal.summary.custom_edges} custom links
                    </span>
                    <span>Click any node to inspect</span>
                  </div>
                  <EntityTraversalCanvas
                    traversal={traversal}
                    selectedNodeId={inspectedNode?.id ?? traversal.root.id}
                    onSelectNode={setInspectedNode}
                  />
                </>
              )}
            </Card>

            <Card className="lg:col-span-4 p-5 space-y-4">
              {inspectedNode && traversal ? (
                <>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                        {inspectedNode.type}
                      </div>
                      <h3 className="mt-0.5 truncate text-base font-semibold text-white">
                        {inspectedNode.label}
                      </h3>
                      <p className="text-xs text-zinc-400">{inspectedNode.subtitle}</p>
                    </div>
                    {inspectedNode.status && <Badge variant="muted">{inspectedNode.status}</Badge>}
                  </div>

                  {/* Real RBAC-governed properties */}
                  <div className="rounded-xl border border-white/[0.08] bg-white/[0.025] divide-y divide-white/[0.06] text-xs">
                    {Object.entries(inspectedNode.properties)
                      .filter(([k]) => !k.startsWith('custom:'))
                      .map(([k, v]) => (
                        <div key={k} className="flex items-center justify-between gap-2 px-3 py-2">
                          <span className="font-mono text-[11px] text-zinc-500">{k}</span>
                          <span className="font-mono text-zinc-200 truncate">{renderPropValue(v)}</span>
                        </div>
                      ))}
                  </div>

                  {/* Pillar 5: Live Evaluated Derived Functions (on root entity) */}
                  {inspectedNode.id === traversal.root.id &&
                    traversal.derived_values &&
                    traversal.derived_values.length > 0 && (
                      <div className="space-y-2 border-t border-white/[0.07] pt-3">
                        <div className="flex items-center justify-between">
                          <span className="font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                            Computed Derived Metrics
                          </span>
                          <span className="font-mono text-[9.5px] text-emerald-400">live AST</span>
                        </div>
                        <div className="space-y-1.5">
                          {traversal.derived_values.map((dv) => (
                            <div
                              key={dv.key}
                              className="flex items-center justify-between gap-2 rounded-xl border border-emerald-500/20 bg-emerald-500/[0.04] px-3 py-2 text-xs"
                            >
                              <div className="min-w-0">
                                <div className="font-medium text-zinc-100">{dv.label}</div>
                                <div className="truncate font-mono text-[9.5px] text-zinc-500">
                                  {dv.expression}
                                </div>
                              </div>
                              <span className="font-mono text-sm font-semibold text-emerald-300 shrink-0">
                                {dv.formatted}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                  {/* Pillar 2: Live Entity Custom Properties Editor (on root entity) */}
                  {inspectedNode.id === traversal.root.id &&
                    traversal.custom_properties &&
                    traversal.custom_properties.length > 0 && (
                      <div className="space-y-2.5 border-t border-white/[0.07] pt-3">
                        <div className="flex items-center justify-between">
                          <span className="font-mono text-[10px] uppercase tracking-wider text-zinc-400">
                            Custom Properties
                          </span>
                          <span className="font-mono text-[9.5px] text-zinc-500">
                            interpolated in playbooks
                          </span>
                        </div>
                        <div className="space-y-2">
                          {traversal.custom_properties.map((cp) => {
                            const draft = propDrafts[cp.key] ?? '';
                            const savedStr =
                              cp.value === null || cp.value === undefined ? '' : String(cp.value);
                            const isDirty = draft !== savedStr;
                            const isBusy = savingPropKey === cp.key;

                            return (
                              <div
                                key={cp.key}
                                className="rounded-xl border border-white/[0.08] bg-white/[0.025] p-2.5 space-y-1.5"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <label className="text-[11px] font-medium text-zinc-200">
                                    {cp.label}
                                  </label>
                                  <span className="font-mono text-[9.5px] text-zinc-500">
                                    {`{{custom_${cp.key}}}`}
                                  </span>
                                </div>
                                <div className="flex items-center gap-1.5">
                                  {cp.value_type === 'enum' ? (
                                    <select
                                      aria-label={cp.label}
                                      value={draft}
                                      disabled={isBusy}
                                      onChange={(e) => {
                                        const v = e.target.value;
                                        setPropDrafts((prev) => ({ ...prev, [cp.key]: v }));
                                        void handleSaveEntityProperty(cp, v);
                                      }}
                                      className="h-8 flex-1 rounded-lg border border-white/12 bg-white/[0.04] px-2.5 text-xs text-zinc-100"
                                    >
                                      <option value="">— Unset —</option>
                                      {cp.enum_options.map((opt) => (
                                        <option key={opt} value={opt}>
                                          {opt}
                                        </option>
                                      ))}
                                    </select>
                                  ) : cp.value_type === 'boolean' ? (
                                    <select
                                      aria-label={cp.label}
                                      value={draft}
                                      disabled={isBusy}
                                      onChange={(e) => {
                                        const v = e.target.value;
                                        setPropDrafts((prev) => ({ ...prev, [cp.key]: v }));
                                        void handleSaveEntityProperty(cp, v);
                                      }}
                                      className="h-8 flex-1 rounded-lg border border-white/12 bg-white/[0.04] px-2.5 text-xs text-zinc-100"
                                    >
                                      <option value="">— Unset —</option>
                                      <option value="true">Yes</option>
                                      <option value="false">No</option>
                                    </select>
                                  ) : (
                                    <>
                                      <input
                                        aria-label={cp.label}
                                        type={
                                          cp.value_type === 'number'
                                            ? 'number'
                                            : cp.value_type === 'date'
                                              ? 'date'
                                              : 'text'
                                        }
                                        step={cp.value_type === 'number' ? 'any' : undefined}
                                        value={draft}
                                        disabled={isBusy}
                                        onChange={(e) =>
                                          setPropDrafts((prev) => ({
                                            ...prev,
                                            [cp.key]: e.target.value,
                                          }))
                                        }
                                        placeholder={`Enter ${cp.value_type}...`}
                                        className="h-8 flex-1 rounded-lg border border-white/12 bg-white/[0.04] px-2.5 text-xs text-zinc-100 placeholder:text-zinc-500"
                                      />
                                      {isDirty && (
                                        <button
                                          type="button"
                                          disabled={isBusy}
                                          onClick={() => void handleSaveEntityProperty(cp, draft)}
                                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-blue-600 text-white hover:bg-blue-500 cursor-pointer"
                                          title="Save value"
                                        >
                                          <Check className="h-3.5 w-3.5" />
                                        </button>
                                      )}
                                      {savedStr !== '' && !isDirty && (
                                        <button
                                          type="button"
                                          disabled={isBusy}
                                          onClick={() => {
                                            setPropDrafts((prev) => ({ ...prev, [cp.key]: '' }));
                                            void handleSaveEntityProperty(cp, '');
                                          }}
                                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 text-zinc-400 hover:text-white cursor-pointer"
                                          title="Clear value"
                                        >
                                          <X className="h-3.5 w-3.5" />
                                        </button>
                                      )}
                                    </>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}

                  {/* Quick Actions on Inspected Node */}
                  <div className="flex flex-wrap gap-2">
                    {inspectedNode.traversable && inspectedNode.id !== traversal.root.id && (
                      <Button
                        variant="default"
                        size="sm"
                        onClick={() => {
                          const nextType = inspectedNode.type as TraversableType;
                          setEntityType(nextType);
                          void loadEntitiesForType(nextType, inspectedNode.id);
                        }}
                      >
                        Traverse From Here
                        <ArrowRight className="h-3.5 w-3.5" />
                      </Button>
                    )}
                    {inspectedNode.type === 'customer' && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => onOpenCustomer(inspectedNode.id)}
                      >
                        Open Account Ledger
                      </Button>
                    )}
                  </div>

                  {/* Custom Edges List (with delete for owners/admins) */}
                  {traversal.edges.some((e) => e.kind === 'custom') && (
                    <div className="space-y-2 border-t border-white/[0.07] pt-3">
                      <div className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                        Explicit Custom Links
                      </div>
                      {traversal.edges
                        .filter((e) => e.kind === 'custom')
                        .map((e) => (
                          <div
                            key={e.id}
                            className="flex items-center justify-between gap-2 rounded-xl border border-blue-500/20 bg-blue-500/[0.06] px-3 py-2 text-[11px]"
                          >
                            <span className="font-mono text-blue-300 truncate">{e.link_type}</span>
                            {canEditLinks && (
                              <button
                                type="button"
                                onClick={() => void handleDeleteCustomLink(e.id)}
                                className="text-zinc-400 hover:text-rose-300 cursor-pointer"
                                title="Delete custom link"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        ))}
                    </div>
                  )}
                </>
              ) : (
                <p className="text-xs text-zinc-500">Select an entity to inspect its live subgraph.</p>
              )}
            </Card>
          </div>
        </div>
      ) : mode === 'api' ? (
        <div key="mode-api" className="yastr-screen-enter grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* Left 7 cols: Structured Governed Query Builder + Live Results */}
          <Card className="lg:col-span-7 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                  POST /api/v1/ontology/query
                </div>
                <h2 className="mt-0.5 text-base font-semibold text-white">
                  Governed Ontology Query Playground
                </h2>
              </div>
              {queryResult && (
                <div className="flex items-center gap-2 font-mono text-[10px] text-zinc-400">
                  <Badge variant="info">
                    {queryResult.returned} / {queryResult.total_matched} matched
                  </Badge>
                  <span>{queryResult.query_ms}ms</span>
                </div>
              )}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void runPlaygroundQuery();
              }}
              className="rounded-xl border border-white/[0.08] bg-white/[0.025] p-3.5 space-y-3 text-xs"
            >
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-4">
                <div>
                  <label className="mb-1 block text-[10px] text-zinc-400">Object Type</label>
                  <select
                    aria-label="Query object type"
                    value={queryObjType}
                    onChange={(e) => {
                      setQueryObjType(e.target.value as QueryObjectType);
                      setQueryField('');
                      setQueryValue('');
                    }}
                    className="h-9 w-full rounded-xl border border-white/12 bg-white/[0.04] px-2.5 text-xs text-zinc-100"
                  >
                    {(['customer', 'product', 'supplier', 'invoice', 'action'] as QueryObjectType[])
                      .filter((t) => graph.nodes.some((n) => n.type === t))
                      .map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-[10px] text-zinc-400">Filter Field (optional)</label>
                  <select
                    aria-label="Filter field"
                    value={queryField}
                    onChange={(e) => setQueryField(e.target.value)}
                    className="h-9 w-full rounded-xl border border-white/12 bg-white/[0.04] px-2.5 text-xs text-zinc-100"
                  >
                    <option value="">— No filter —</option>
                    {(graph.nodes.find((n) => n.type === queryObjType)?.visible_fields ?? []).map((f) => (
                      <option key={f} value={f}>
                        {f}
                      </option>
                    ))}
                    {(graph.nodes.find((n) => n.type === queryObjType)?.custom_properties ?? []).map((cp) => (
                      <option key={`custom.${cp.key}`} value={`custom.${cp.key}`}>
                        custom.{cp.key}
                      </option>
                    ))}
                    {(graph.nodes.find((n) => n.type === queryObjType)?.custom_derived_functions ?? []).map((df) => (
                      <option key={`derived.${df.key}`} value={`derived.${df.key}`}>
                        derived.{df.key}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-[10px] text-zinc-400">Operator</label>
                  <select
                    aria-label="Filter operator"
                    value={queryOp}
                    onChange={(e) => setQueryOp(e.target.value as QueryOp)}
                    disabled={!queryField}
                    className="h-9 w-full rounded-xl border border-white/12 bg-white/[0.04] px-2.5 text-xs text-zinc-100 disabled:opacity-40"
                  >
                    <option value="contains">contains</option>
                    <option value="eq">eq (=)</option>
                    <option value="neq">neq (!=)</option>
                    <option value="gt">gt (&gt;)</option>
                    <option value="gte">gte (&gt;=)</option>
                    <option value="lt">lt (&lt;)</option>
                    <option value="lte">lte (&lt;=)</option>
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-[10px] text-zinc-400">Value</label>
                  <Input
                    value={queryValue}
                    onChange={(e) => setQueryValue(e.target.value)}
                    disabled={!queryField}
                    placeholder="e.g. VIP, open, 1000"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="flex items-center gap-4">
                  <label className="inline-flex items-center gap-1.5 text-[11px] text-zinc-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={queryIncludeLinks}
                      onChange={(e) => setQueryIncludeLinks(e.target.checked)}
                    />
                    Include 1-hop graph links
                  </label>
                  <label className="inline-flex items-center gap-1.5 text-[11px] text-zinc-400 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={showRawJson}
                      onChange={(e) => setShowRawJson(e.target.checked)}
                    />
                    Raw JSON
                  </label>
                </div>
                <Button type="submit" size="sm" disabled={runningQuery}>
                  <Play className="h-3.5 w-3.5" />
                  {runningQuery ? 'Querying...' : 'Run Query'}
                </Button>
              </div>
            </form>

            {/* Query Results */}
            {!queryResult ? (
              <Skeleton className="h-64 w-full" />
            ) : showRawJson ? (
              <pre className="max-h-[420px] overflow-auto rounded-xl border border-white/[0.08] bg-black/50 p-3.5 font-mono text-[11px] text-zinc-300">
                {JSON.stringify(queryResult, null, 2)}
              </pre>
            ) : queryResult.items.length === 0 ? (
              <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-8 text-center text-xs text-zinc-400">
                No {queryResult.object_type} objects matched your filter criteria under role{' '}
                <span className="font-mono text-zinc-200">{queryResult.role}</span>.
              </div>
            ) : (
              <div className="max-h-[440px] space-y-2 overflow-y-auto pr-1">
                {queryResult.items.map((item) => {
                  const title =
                    String(
                      item.properties.name ??
                        item.properties.title ??
                        item.properties.sku ??
                        item.properties.invoice_number ??
                        item.id,
                    );
                  const customEntries = Object.entries(item.custom_properties ?? {}).filter(
                    ([, v]) => v !== null && v !== undefined,
                  );
                  return (
                    <div
                      key={item.id}
                      className="rounded-xl border border-white/[0.08] bg-white/[0.025] p-3 space-y-2 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <span className="font-semibold text-white">{title}</span>
                          <span className="ml-2 font-mono text-[10px] text-zinc-500">{item.id}</span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          {item.links && item.links.length > 0 && (
                            <Badge variant="muted">{item.links.length} links</Badge>
                          )}
                          {item.object_type === 'customer' && (
                            <button
                              type="button"
                              onClick={() => onOpenCustomer(item.id)}
                              className="text-[11px] text-blue-400 hover:text-blue-300 cursor-pointer"
                            >
                              Open →
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-[10.5px] text-zinc-400">
                        {Object.entries(item.properties)
                          .filter(([k]) => !['id', 'name', 'title', 'updated_at'].includes(k))
                          .slice(0, 6)
                          .map(([k, v]) => (
                            <span key={k}>
                              <span className="text-zinc-500">{k}:</span>{' '}
                              <span className="text-zinc-200">{renderPropValue(v)}</span>
                            </span>
                          ))}
                      </div>

                      {customEntries.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-0.5">
                          {customEntries.map(([k, v]) => (
                            <span
                              key={k}
                              className="rounded-md border border-blue-500/20 bg-blue-500/[0.07] px-2 py-0.5 font-mono text-[10px] text-blue-200"
                            >
                              custom.{k} = {String(v)}
                            </span>
                          ))}
                        </div>
                      )}

                      {item.derived_values && Object.keys(item.derived_values).length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-0.5">
                          {Object.entries(item.derived_values)
                            .filter(([, v]) => v !== null)
                            .map(([k, v]) => (
                              <span
                                key={k}
                                className="rounded-md border border-emerald-500/20 bg-emerald-500/[0.07] px-2 py-0.5 font-mono text-[10px] text-emerald-200"
                              >
                                derived.{k} = {String(v)}
                              </span>
                            ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </Card>

          {/* Right 5 cols: Native MCP Server, Agent Snippets & Executable Action Catalog */}
          <div className="lg:col-span-5 space-y-5">
            {/* Pillar 4: Native Remote MCP Server Config & Live Handshake */}
            <Card className="p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Terminal className="h-4 w-4 text-blue-400" />
                  <h3 className="text-sm font-semibold text-white">Native MCP Server</h3>
                </div>
                <Badge variant="success">POST /api/v1/mcp</Badge>
              </div>
              <p className="text-xs text-zinc-400">
                Plug Claude Desktop, Cursor, Antigravity, or enterprise agents directly into your company&apos;s live Ontology via Streamable HTTP MCP.
              </p>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[10px] font-mono uppercase tracking-wider text-zinc-500">
                  <span>mcpServers JSON</span>
                  <button
                    type="button"
                    onClick={() => {
                      const cfg = JSON.stringify(
                        {
                          mcpServers: {
                            yastr: {
                              type: 'http',
                              url: `${window.location.origin}/api/v1/mcp`,
                              headers: { Authorization: 'Bearer yst_YOUR_API_KEY' },
                            },
                          },
                        },
                        null,
                        2,
                      );
                      void navigator.clipboard.writeText(cfg);
                      pushToast('success', 'Copied MCP server config JSON.');
                    }}
                    className="inline-flex items-center gap-1 text-zinc-400 hover:text-white cursor-pointer"
                  >
                    <Copy className="h-3 w-3" /> Copy Config
                  </button>
                </div>
                <pre className="overflow-x-auto rounded-xl border border-white/[0.08] bg-black/50 p-3 font-mono text-[10.5px] text-zinc-300 leading-relaxed">
{JSON.stringify(
  {
    mcpServers: {
      yastr: {
        type: 'http',
        url: `${window.location.origin}/api/v1/mcp`,
        headers: { Authorization: 'Bearer yst_YOUR_API_KEY' },
      },
    },
  },
  null,
  2,
)}
                </pre>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={testingMcp}
                  onClick={() => void runMcpHandshakeTest()}
                >
                  <Play className="h-3.5 w-3.5" />
                  {testingMcp ? 'Testing...' : 'Test Live MCP Handshake'}
                </Button>
                {mcpHandshake && (
                  <span className="font-mono text-[10px] text-emerald-400">
                    {mcpHandshake.serverName} · v{mcpHandshake.protocolVersion}
                  </span>
                )}
              </div>

              {mcpHandshake && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {mcpHandshake.tools.map((t) => (
                    <span
                      key={t}
                      className="rounded-md border border-emerald-500/20 bg-emerald-500/[0.08] px-2 py-0.5 font-mono text-[10px] text-emerald-300"
                    >
                      {t}()
                    </span>
                  ))}
                </div>
              )}
            </Card>

            <Card className="p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Code2 className="h-4 w-4 text-blue-400" />
                  <h3 className="text-sm font-semibold text-white">REST &amp; SDK Snippets</h3>
                </div>
                <Badge variant="info">yst_ Bearer</Badge>
              </div>
              <p className="text-xs text-zinc-400">
                Create an API key with <code className="font-mono text-zinc-200">ontology:read</code> /{' '}
                <code className="font-mono text-zinc-200">ontology:execute</code> in{' '}
                <span className="text-zinc-200">System → Workspace</span>. Every external call enforces RBAC field stripping, DQ circuit breakers, and full audit logging.
              </p>

              {/* Live Query cURL */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[10px] font-mono uppercase tracking-wider text-zinc-500">
                  <span>1. Structured Query</span>
                  <button
                    type="button"
                    onClick={() => {
                      const snippet = `curl -X POST ${window.location.origin}/api/v1/ontology/query \\\n  -H "Authorization: Bearer $YASTR_API_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d '${JSON.stringify(buildCurrentQueryPayload())}'`;
                      void navigator.clipboard.writeText(snippet);
                      pushToast('success', 'Copied query cURL command.');
                    }}
                    className="inline-flex items-center gap-1 text-zinc-400 hover:text-white cursor-pointer"
                  >
                    <Copy className="h-3 w-3" /> Copy
                  </button>
                </div>
                <pre className="overflow-x-auto rounded-xl border border-white/[0.08] bg-black/50 p-3 font-mono text-[10.5px] text-zinc-300 leading-relaxed">
{`curl -X POST ${window.location.origin}/api/v1/ontology/query \\
  -H "Authorization: Bearer $YASTR_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '${JSON.stringify(buildCurrentQueryPayload())}'`}
                </pre>
              </div>

              {/* Action Execution cURL */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[10px] font-mono uppercase tracking-wider text-zinc-500">
                  <span>2. Governed Action Execution</span>
                  <button
                    type="button"
                    onClick={() => {
                      const snippet = `curl -X POST ${window.location.origin}/api/v1/ontology/actions/execute \\\n  -H "Authorization: Bearer $YASTR_API_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d '{"action_type":"approve_action","action_id":"act_...","dry_run":true}'`;
                      void navigator.clipboard.writeText(snippet);
                      pushToast('success', 'Copied action execution cURL command.');
                    }}
                    className="inline-flex items-center gap-1 text-zinc-400 hover:text-white cursor-pointer"
                  >
                    <Copy className="h-3 w-3" /> Copy
                  </button>
                </div>
                <pre className="overflow-x-auto rounded-xl border border-white/[0.08] bg-black/50 p-3 font-mono text-[10.5px] text-zinc-300 leading-relaxed">
{`curl -X POST ${window.location.origin}/api/v1/ontology/actions/execute \\
  -H "Authorization: Bearer $YASTR_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"action_type":"approve_action","action_id":"act_...","dry_run":true}'`}
                </pre>
              </div>
            </Card>

            {/* Executable Actions Manifest */}
            <Card className="p-5 space-y-3">
              <div className="flex items-center justify-between">
                <div className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                  GET /api/v1/ontology/manifest
                </div>
                <Badge variant="muted">{manifest?.schema_version ?? 'yastr.ontology.v1'}</Badge>
              </div>
              <div className="space-y-2">
                {(manifest?.executable_actions ?? []).map((act) => (
                  <div
                    key={act.action_type}
                    className="rounded-xl border border-white/[0.08] bg-white/[0.025] px-3 py-2 text-xs"
                  >
                    <div className="font-mono font-medium text-blue-300">{act.action_type}</div>
                    <p className="mt-0.5 text-[11px] text-zinc-400">{act.description}</p>
                    <div className="mt-1 font-mono text-[10px] text-zinc-500">
                      params: {act.required_params.join(', ')}
                    </div>
                  </div>
                ))}
              </div>
            </Card>
          </div>
        </div>
      ) : (
        <div key="mode-triggers" className="yastr-screen-enter grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* Left 5 cols: Create Declarative Trigger Rule */}
          <Card className="lg:col-span-5 p-5 space-y-4">
            <div>
              <div className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                BUSINESS-AS-CODE // RULE COMPILER
              </div>
              <h2 className="mt-0.5 text-base font-semibold text-white">New Declarative Trigger</h2>
              <p className="mt-1 text-xs text-zinc-400">
                Bind automated tasks or state transitions directly to built-in fields,{' '}
                <code className="font-mono text-zinc-200">custom.*</code>, or{' '}
                <code className="font-mono text-zinc-200">derived.*</code> formulas. Runs are idempotent and DQ-gated.
              </p>
            </div>

            <form onSubmit={(e) => void handleCreateTrigger(e)} className="space-y-3 text-xs">
              <div>
                <label className="mb-1 block text-[10px] text-zinc-400">Rule Name</label>
                <Input
                  value={trgName}
                  onChange={(e) => setTrgName(e.target.value)}
                  placeholder="e.g. High Credit Utilization Review"
                  required
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-[10px] text-zinc-400">Target Object</label>
                  <select
                    value={trgObjType}
                    onChange={(e) => {
                      const t = e.target.value as TraversableType;
                      setTrgObjType(t);
                      const firstField =
                        graph.nodes.find((n) => n.type === t)?.visible_fields[0] ?? 'name';
                      setTrgField(firstField);
                      if (t !== 'customer' && trgEffectType === 'set_dispute_pause') {
                        setTrgEffectType('create_task');
                      }
                    }}
                    className="h-9 w-full rounded-xl border border-white/12 bg-white/[0.04] px-2.5 text-xs text-zinc-100"
                  >
                    <option value="customer">customer</option>
                    <option value="product">product</option>
                    <option value="supplier">supplier</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[10px] text-zinc-400">IF Field</label>
                  <select
                    value={trgField}
                    onChange={(e) => setTrgField(e.target.value)}
                    className="h-9 w-full rounded-xl border border-white/12 bg-white/[0.04] px-2.5 text-xs text-zinc-100"
                  >
                    {(graph.nodes.find((n) => n.type === trgObjType)?.visible_fields ?? []).map((f) => (
                      <option key={f} value={f}>
                        {f}
                      </option>
                    ))}
                    {(graph.nodes.find((n) => n.type === trgObjType)?.custom_properties ?? []).map((cp) => (
                      <option key={`custom.${cp.key}`} value={`custom.${cp.key}`}>
                        custom.{cp.key}
                      </option>
                    ))}
                    {(graph.nodes.find((n) => n.type === trgObjType)?.custom_derived_functions ?? []).map(
                      (df) => (
                        <option key={`derived.${df.key}`} value={`derived.${df.key}`}>
                          derived.{df.key}
                        </option>
                      ),
                    )}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-[10px] text-zinc-400">Operator</label>
                  <select
                    value={trgOp}
                    onChange={(e) => setTrgOp(e.target.value as QueryOp)}
                    className="h-9 w-full rounded-xl border border-white/12 bg-white/[0.04] px-2.5 text-xs text-zinc-100"
                  >
                    <option value="gte">&gt;= (gte)</option>
                    <option value="gt">&gt; (gt)</option>
                    <option value="lte">&lt;= (lte)</option>
                    <option value="lt">&lt; (lt)</option>
                    <option value="eq">= (eq)</option>
                    <option value="neq">!= (neq)</option>
                    <option value="contains">contains</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[10px] text-zinc-400">Threshold / Value</label>
                  <Input
                    value={trgValue}
                    onChange={(e) => setTrgValue(e.target.value)}
                    placeholder="e.g. 85 or VIP"
                    required
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-[10px] text-zinc-400">THEN Action Effect</label>
                <select
                  value={trgEffectType}
                  onChange={(e) =>
                    setTrgEffectType(
                      e.target.value as 'create_task' | 'set_dispute_pause' | 'set_custom_property',
                    )
                  }
                  className="h-9 w-full rounded-xl border border-white/12 bg-white/[0.04] px-2.5 text-xs text-zinc-100"
                >
                  <option value="create_task">Create Follow-up Task</option>
                  {trgObjType === 'customer' && (
                    <option value="set_dispute_pause">Pause Automated Chasing (Dispute)</option>
                  )}
                  <option value="set_custom_property">Set Custom Property Value</option>
                </select>
              </div>

              {trgEffectType === 'create_task' && (
                <div className="grid grid-cols-4 gap-2">
                  <div className="col-span-3">
                    <label className="mb-1 block text-[10px] text-zinc-400">
                      Task Title Template ({'{{name}}'}, {'{{derived_*}}'})
                    </label>
                    <Input
                      value={trgTitleTemplate}
                      onChange={(e) => setTrgTitleTemplate(e.target.value)}
                      required
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[10px] text-zinc-400">Due (d)</label>
                    <Input
                      type="number"
                      min={0}
                      max={90}
                      value={trgDueDays}
                      onChange={(e) => setTrgDueDays(Number(e.target.value) || 0)}
                    />
                  </div>
                </div>
              )}

              {trgEffectType === 'set_dispute_pause' && (
                <div>
                  <label className="mb-1 block text-[10px] text-zinc-400">Dispute Reason Template</label>
                  <Input
                    value={trgTitleTemplate}
                    onChange={(e) => setTrgTitleTemplate(e.target.value)}
                    placeholder="Auto-paused by rule for {{name}}"
                  />
                </div>
              )}

              {trgEffectType === 'set_custom_property' && (
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-1 block text-[10px] text-zinc-400">Custom Property Key</label>
                    <Input
                      value={trgPropKey}
                      onChange={(e) => setTrgPropKey(e.target.value)}
                      placeholder="e.g. account_tier"
                      required
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[10px] text-zinc-400">Target Value</label>
                    <Input
                      value={trgPropVal}
                      onChange={(e) => setTrgPropVal(e.target.value)}
                      placeholder="e.g. VIP"
                      required
                    />
                  </div>
                </div>
              )}

              <Button type="submit" size="sm" disabled={savingTrigger} className="w-full">
                <Zap className="h-3.5 w-3.5" />
                {savingTrigger ? 'Saving Trigger...' : 'Create Declarative Trigger'}
              </Button>
            </form>
          </Card>

          {/* Right 7 cols: Active Triggers + Dry-Run / Live Results */}
          <div className="lg:col-span-7 space-y-5">
            <Card className="p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-white">
                  Compiled Declarative Triggers ({triggers.length})
                </h2>
                <Button variant="outline" size="sm" onClick={() => void loadTriggers()}>
                  <RefreshCw className={`h-3.5 w-3.5 ${loadingTriggers ? 'animate-spin' : ''}`} />
                  Refresh
                </Button>
              </div>

              {loadingTriggers ? (
                <Skeleton className="h-40 w-full" />
              ) : triggers.length === 0 ? (
                <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-8 text-center text-xs text-zinc-400">
                  No declarative triggers defined yet. Create a rule on the left to bind live tasks or state updates to your ontology.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {triggers.map((trg) => (
                    <div
                      key={trg.id}
                      className="rounded-xl border border-white/[0.08] bg-white/[0.025] p-3.5 space-y-2.5 text-xs"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-white">{trg.name}</span>
                            <Badge variant={trg.enabled ? 'success' : 'muted'}>
                              {trg.enabled ? 'Active' : 'Paused'}
                            </Badge>
                            <Badge variant="info">{trg.object_type}</Badge>
                          </div>
                          <div className="mt-1.5 flex flex-wrap gap-1.5 font-mono text-[10px]">
                            {trg.conditions.map((c, idx) => (
                              <span
                                key={idx}
                                className="rounded bg-white/[0.06] px-2 py-0.5 text-zinc-300"
                              >
                                IF {c.field} {c.op} {String(c.value)}
                              </span>
                            ))}
                            <span className="rounded bg-blue-500/15 px-2 py-0.5 text-blue-300">
                              THEN {trg.effect_type}
                            </span>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5">
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={runningTriggerId === trg.id}
                            onClick={() => void handleRunTrigger(trg.id, true)}
                          >
                            Dry-Run
                          </Button>
                          <Button
                            size="sm"
                            disabled={runningTriggerId === trg.id || !trg.enabled}
                            onClick={() => void handleRunTrigger(trg.id, false)}
                          >
                            <Play className="h-3 w-3" />
                            Run
                          </Button>
                          <button
                            type="button"
                            onClick={() => void handleToggleTrigger(trg)}
                            className="rounded-lg border border-white/10 px-2 py-1 text-[10px] text-zinc-400 hover:text-white cursor-pointer"
                          >
                            {trg.enabled ? 'Pause' : 'Enable'}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteTrigger(trg.id)}
                            className="p-1 text-zinc-500 hover:text-rose-300 cursor-pointer"
                            title="Delete trigger"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>

                      <div className="font-mono text-[10px] text-zinc-500">
                        {trg.fired_count} entity execution(s) recorded
                        {trg.last_run_at ? ` · last matched ${trg.last_matched_count}` : ' · never executed'}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Card>

            {lastTriggerRun && (
              <Card className="p-5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                      {lastTriggerRun.dry_run ? 'DRY-RUN PREVIEW' : 'LIVE EXECUTION LOG'}
                    </div>
                    <h3 className="text-sm font-semibold text-white">{lastTriggerRun.trigger_name}</h3>
                  </div>
                  <Badge variant={lastTriggerRun.dry_run ? 'info' : 'success'}>
                    {lastTriggerRun.matched_count} matched · {lastTriggerRun.fired_count} fired ·{' '}
                    {lastTriggerRun.skipped_already_fired} skipped
                  </Badge>
                </div>
                {lastTriggerRun.results.length === 0 ? (
                  <p className="text-xs text-zinc-400">No entities matched the trigger conditions.</p>
                ) : (
                  <div className="space-y-1.5 text-xs">
                    {lastTriggerRun.results.map((r) => (
                      <div
                        key={r.object_id}
                        className="flex items-center justify-between gap-2 rounded-xl border border-white/[0.07] bg-white/[0.025] px-3 py-2"
                      >
                        <div className="min-w-0">
                          <span className="font-medium text-zinc-100">{r.object_label}</span>
                          <span className="ml-2 text-[11px] text-zinc-400">{r.detail}</span>
                        </div>
                        <Badge
                          variant={
                            r.status === 'fired'
                              ? 'success'
                              : r.status === 'would_fire'
                                ? 'info'
                                : 'muted'
                          }
                        >
                          {r.status}
                        </Badge>
                      </div>
                    ))}
                  </div>
                )}
              </Card>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
