import { and, desc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import {
  canAuthorOntology,
  canReadObjectType,
  getOntologyMetadataForRole,
  getRowFilter,
  penceToGbp,
  ROLE_POLICIES,
  type OntologyObjectType,
  type PlaybookName,
  type Principal,
} from '@yastr/ontology';
import {
  actions,
  crmContacts,
  crmCustomers,
  crmInvoices,
  crmOrders,
  crmPayments,
  crmProducts,
  crmSuppliers,
  identityCrosswalk,
  ontologyLinks,
} from '../db/schema.js';
import type { Env } from '../env.js';
import { randomId } from '../lib/crypto.js';
import {
  engineGraphCypher,
  engineGraphPath,
  engineGraphSync,
  engineGraphTraverse,
  EngineHttpError,
  hasLiveEngine,
  type EngineGraphSnapshotEdge,
  type EngineGraphSnapshotNode,
} from './engine-client.js';
import {
  getEntityCustomProperties,
  listPropertyDefs,
  type EntityCustomPropertyEntry,
  type ExtensibleObjectType,
  type PropertyDefRecord,
} from './ontology-properties.js';
import {
  evaluateDerivedFunctionsForEntity,
  listDerivedFunctions,
  type DerivedFunctionRecord,
  type EvaluatedDerivedFunction,
} from './ontology-functions.js';

export type TraversableEntityType = 'customer' | 'product' | 'supplier';
export type GraphStorageEngine = 'ladybugdb' | 'd1_property_graph';

export class GraphStoreError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'GraphStoreError';
  }
}

export interface SchemaGraphNode {
  type: OntologyObjectType | 'action';
  label: string;
  domain: 'commercial' | 'financial' | 'supply' | 'execution';
  count: number;
  visible_fields: string[];
  hidden_fields_count: number;
  custom_properties: PropertyDefRecord[];
  custom_derived_functions: DerivedFunctionRecord[];
  derived_functions: Array<{ name: string; description: string }>;
  bound_playbooks: PlaybookName[];
  traversable: boolean;
  /** Normalized canvas coordinates (0..1000 x 0..520) for deterministic graph layout */
  x: number;
  y: number;
}

export interface SchemaGraphEdge {
  id: string;
  from: OntologyObjectType | 'action';
  to: OntologyObjectType | 'action';
  link_type: string;
  cardinality: '1:N' | 'N:1' | 'N:M';
}

export interface OntologySchemaGraph {
  storage_engine: GraphStorageEngine;
  graph_capabilities: {
    multi_hop: boolean;
    shortest_path: boolean;
    cypher: boolean;
    max_hops: number;
  };
  role: Principal['role'];
  row_scoped_to_rep: boolean;
  rep_code: string | null;
  total_objects: number;
  custom_links_count: number;
  nodes: SchemaGraphNode[];
  edges: SchemaGraphEdge[];
}

export interface TraversalNode {
  id: string;
  type: string;
  label: string;
  subtitle: string;
  badge?: string;
  status?: string;
  traversable: boolean;
  hop_distance?: number;
  properties: Record<string, unknown>;
}

export interface TraversalEdge {
  id: string;
  from_id: string;
  to_id: string;
  link_type: string;
  kind: 'compiled' | 'custom';
}

export interface EntityTraversalResult {
  engine: GraphStorageEngine;
  engine_version?: string;
  max_hops: number;
  root: TraversalNode;
  custom_properties: EntityCustomPropertyEntry[];
  derived_values: EvaluatedDerivedFunction[];
  nodes: TraversalNode[];
  edges: TraversalEdge[];
  summary: {
    connected_nodes: number;
    compiled_edges: number;
    custom_edges: number;
  };
}

export interface ShortestPathResult {
  engine: GraphStorageEngine;
  engine_version?: string;
  found: boolean;
  hop_count: number;
  nodes: TraversalNode[];
  edges: TraversalEdge[];
}

export interface CypherQueryResult {
  engine: 'ladybugdb';
  engine_version: string;
  columns: string[];
  rows: Record<string, unknown>[];
  row_count: number;
  truncated: boolean;
  query_ms: number;
}

export interface SelectableEntityItem {
  id: string;
  type: TraversableEntityType;
  label: string;
  subtitle: string;
  badge?: string;
}

/**
 * Storage-agnostic Ontology Graph Store contract.
 * Routes multi-hop traversals, SHORTEST paths, and read-only openCypher queries to
 * embedded LadybugDB (`@ladybugdb/core`) in `apps/engine` whenever a live engine is
 * attached, with transparent D1 property-graph BFS fallback on Cloudflare Free Tier.
 */
export interface OntologyGraphStore {
  getSchemaGraph(principal: Principal): Promise<OntologySchemaGraph>;
  listSelectableEntities(
    principal: Principal,
    entityType: TraversableEntityType,
    search?: string,
  ): Promise<SelectableEntityItem[]>;
  traverseEntity(
    principal: Principal,
    entityType: TraversableEntityType,
    entityId: string,
    maxHops?: number,
  ): Promise<EntityTraversalResult | null>;
  findShortestPath(
    principal: Principal,
    input: { from_id: string; to_id: string; max_hops?: number },
  ): Promise<ShortestPathResult>;
  runCypherQuery(
    principal: Principal,
    cypher: string,
    limit?: number,
  ): Promise<CypherQueryResult>;
  createCustomLink(
    principal: Principal,
    input: {
      from_type: string;
      from_id: string;
      link_type: string;
      to_type: string;
      to_id: string;
      metadata?: Record<string, unknown>;
    },
  ): Promise<{ id: string; created_at: string }>;
  deleteCustomLink(principal: Principal, linkId: string): Promise<boolean>;
}

const NODE_LAYOUT: Record<
  OntologyObjectType | 'action',
  {
    label: string;
    domain: 'commercial' | 'financial' | 'supply' | 'execution';
    x: number;
    y: number;
    traversable: boolean;
    boundPlaybooks: PlaybookName[];
  }
> = {
  supplier: { label: 'Supplier', domain: 'supply', x: 110, y: 110, traversable: true, boundPlaybooks: [] },
  product: {
    label: 'Product',
    domain: 'supply',
    x: 110,
    y: 280,
    traversable: true,
    boundPlaybooks: ['stockout_risk', 'margin_erosion'],
  },
  rep: { label: 'Sales Rep', domain: 'commercial', x: 350, y: 80, traversable: false, boundPlaybooks: [] },
  customer: {
    label: 'Customer',
    domain: 'commercial',
    x: 380,
    y: 245,
    traversable: true,
    boundPlaybooks: ['overdue_invoices', 'dormant_accounts', 'credit_limit_breach'],
  },
  contact: { label: 'Contact', domain: 'commercial', x: 350, y: 420, traversable: false, boundPlaybooks: [] },
  account: { label: 'ERP Account', domain: 'commercial', x: 170, y: 420, traversable: false, boundPlaybooks: [] },
  order: { label: 'Order', domain: 'financial', x: 640, y: 120, traversable: false, boundPlaybooks: ['dormant_accounts'] },
  order_line: { label: 'Order Line', domain: 'financial', x: 490, y: 110, traversable: false, boundPlaybooks: [] },
  invoice: {
    label: 'Invoice',
    domain: 'financial',
    x: 660,
    y: 265,
    traversable: false,
    boundPlaybooks: ['overdue_invoices', 'credit_limit_breach'],
  },
  payment: { label: 'Payment', domain: 'financial', x: 650, y: 415, traversable: false, boundPlaybooks: [] },
  action: {
    label: 'Action',
    domain: 'execution',
    x: 890,
    y: 245,
    traversable: false,
    boundPlaybooks: [
      'overdue_invoices',
      'dormant_accounts',
      'credit_limit_breach',
      'stockout_risk',
      'margin_erosion',
    ],
  },
};

const SCHEMA_EDGES: SchemaGraphEdge[] = [
  { id: 'e_sup_prod', from: 'supplier', to: 'product', link_type: 'SUPPLIES', cardinality: '1:N' },
  { id: 'e_rep_cust', from: 'rep', to: 'customer', link_type: 'MANAGES', cardinality: '1:N' },
  { id: 'e_cust_acc', from: 'customer', to: 'account', link_type: 'RESOLVED_FROM', cardinality: '1:N' },
  { id: 'e_cust_cnt', from: 'customer', to: 'contact', link_type: 'HAS_CONTACT', cardinality: '1:N' },
  { id: 'e_cust_ord', from: 'customer', to: 'order', link_type: 'PLACED', cardinality: '1:N' },
  { id: 'e_ord_inv', from: 'order', to: 'invoice', link_type: 'BILLED_AS', cardinality: '1:N' },
  { id: 'e_cust_inv', from: 'customer', to: 'invoice', link_type: 'OWES', cardinality: '1:N' },
  { id: 'e_inv_pay', from: 'invoice', to: 'payment', link_type: 'SETTLED_BY', cardinality: '1:N' },
  { id: 'e_inv_act', from: 'invoice', to: 'action', link_type: 'COMPILES_TO', cardinality: '1:N' },
  { id: 'e_cust_act', from: 'customer', to: 'action', link_type: 'TRIGGERS', cardinality: '1:N' },
  { id: 'e_prod_act', from: 'product', to: 'action', link_type: 'TRIGGERS', cardinality: '1:N' },
];

const REP_SCOPED_TYPES = new Set([
  'customer',
  'contact',
  'account',
  'order',
  'order_line',
  'invoice',
  'payment',
  'action',
]);

function getAllowedEntityTypes(role: Principal['role']): string[] {
  const allTypes: OntologyObjectType[] = [
    'customer',
    'account',
    'contact',
    'rep',
    'product',
    'supplier',
    'order',
    'order_line',
    'invoice',
    'payment',
  ];
  const allowed: string[] = allTypes.filter((t) => canReadObjectType(role, t));
  if (ROLE_POLICIES[role].allowedPlaybooksRead.length > 0) {
    allowed.push('action');
  }
  return allowed;
}

/**
 * Compiles a company's full D1 operational ontology into a property-graph snapshot
 * (`nodes` + `edges`) suitable for syncing into embedded LadybugDB or running
 * multi-hop BFS / shortest-path fallback on Free Tier.
 */
async function buildCompanyGraphSnapshot(
  d1: D1Database,
  companyId: string,
): Promise<{ nodes: EngineGraphSnapshotNode[]; edges: EngineGraphSnapshotEdge[] }> {
  const db = drizzle(d1);

  const [
    customers,
    suppliers,
    products,
    contacts,
    orders,
    invoices,
    payments,
    actionRows,
    crosswalks,
    customLinks,
  ] = await Promise.all([
    db.select().from(crmCustomers).where(eq(crmCustomers.companyId, companyId)),
    db.select().from(crmSuppliers).where(eq(crmSuppliers.companyId, companyId)),
    db.select().from(crmProducts).where(eq(crmProducts.companyId, companyId)),
    db.select().from(crmContacts).where(eq(crmContacts.companyId, companyId)),
    db
      .select()
      .from(crmOrders)
      .where(eq(crmOrders.companyId, companyId))
      .orderBy(desc(crmOrders.orderDate)),
    db
      .select()
      .from(crmInvoices)
      .where(eq(crmInvoices.companyId, companyId))
      .orderBy(desc(crmInvoices.dueDate)),
    db
      .select()
      .from(crmPayments)
      .where(eq(crmPayments.companyId, companyId))
      .orderBy(desc(crmPayments.paymentDate)),
    db
      .select()
      .from(actions)
      .where(eq(actions.companyId, companyId))
      .orderBy(desc(actions.updatedAt)),
    db.select().from(identityCrosswalk).where(eq(identityCrosswalk.companyId, companyId)),
    db.select().from(ontologyLinks).where(eq(ontologyLinks.companyId, companyId)),
  ]);

  const nodes: EngineGraphSnapshotNode[] = [];
  const edges: EngineGraphSnapshotEdge[] = [];
  const seenNodeIds = new Set<string>();
  const seenEdgeIds = new Set<string>();

  const addNode = (node: EngineGraphSnapshotNode) => {
    if (!node.id || seenNodeIds.has(node.id)) return;
    seenNodeIds.add(node.id);
    nodes.push(node);
  };

  const addEdge = (edge: EngineGraphSnapshotEdge) => {
    if (!edge.edge_id || seenEdgeIds.has(edge.edge_id)) return;
    if (!seenNodeIds.has(edge.from_id) || !seenNodeIds.has(edge.to_id)) return;
    seenEdgeIds.add(edge.edge_id);
    edges.push(edge);
  };

  const customerRepMap = new Map<string, string>();
  for (const cust of customers) {
    customerRepMap.set(cust.id, cust.repCode);
    addNode({
      id: cust.id,
      entity_type: 'customer',
      label: cust.name,
      subtitle: `${cust.postcode || 'No postcode'} · ${cust.repCode}`,
      badge: cust.disputePaused ? 'dispute_paused' : 'golden_customer',
      rep_code: cust.repCode,
      traversable: true,
      properties: {
        id: cust.id,
        postcode: cust.postcode,
        terms_days: cust.termsDays,
        credit_limit: penceToGbp(cust.creditLimitPence),
        rep_code: cust.repCode,
        source_system: cust.sourceSystem,
        dispute_paused: cust.disputePaused,
      },
    });
  }

  for (const sup of suppliers) {
    addNode({
      id: sup.id,
      entity_type: 'supplier',
      label: sup.name,
      subtitle: `${sup.code} · ${sup.leadTimeDays}d lead time`,
      badge: 'supplier',
      traversable: true,
      properties: { code: sup.code, email: sup.email, lead_time_days: sup.leadTimeDays },
    });
  }

  for (const prod of products) {
    const marginPct =
      prod.sellPricePence > 0
        ? Math.round(((prod.sellPricePence - prod.costPence) / prod.sellPricePence) * 1000) / 10
        : 0;
    addNode({
      id: prod.id,
      entity_type: 'product',
      label: `${prod.sku} — ${prod.description}`,
      subtitle: `Stock ${prod.stockQty} / Reorder ${prod.reorderPoint}`,
      badge: prod.stockQty <= prod.reorderPoint ? 'low_stock' : prod.category || 'product',
      traversable: true,
      properties: {
        sku: prod.sku,
        category: prod.category,
        sell_price: penceToGbp(prod.sellPricePence),
        cost: penceToGbp(prod.costPence),
        gross_margin_12m: marginPct,
        stock_qty: prod.stockQty,
        reorder_point: prod.reorderPoint,
      },
    });
    if (prod.supplierId) {
      addEdge({
        edge_id: `e_${prod.supplierId}_${prod.id}`,
        from_id: prod.supplierId,
        to_id: prod.id,
        link_type: 'SUPPLIES',
        kind: 'compiled',
      });
    }
  }

  for (const ct of contacts) {
    addNode({
      id: ct.id,
      entity_type: 'contact',
      label: ct.person,
      subtitle: ct.email,
      badge: ct.isPrimary ? 'primary' : 'contact',
      rep_code: customerRepMap.get(ct.customerId) ?? '',
      traversable: false,
      properties: { email: ct.email, phone: ct.phone, is_primary: ct.isPrimary },
    });
    addEdge({
      edge_id: `e_${ct.customerId}_${ct.id}`,
      from_id: ct.customerId,
      to_id: ct.id,
      link_type: 'HAS_CONTACT',
      kind: 'compiled',
    });
  }

  for (const ord of orders) {
    addNode({
      id: ord.id,
      entity_type: 'order',
      label: ord.orderNumber,
      subtitle: `${ord.orderDate} · £${(ord.totalPence / 100).toLocaleString('en-GB')}`,
      status: ord.status,
      rep_code: customerRepMap.get(ord.customerId) ?? '',
      traversable: false,
      properties: { order_date: ord.orderDate, total: penceToGbp(ord.totalPence), status: ord.status },
    });
    addEdge({
      edge_id: `e_${ord.customerId}_${ord.id}`,
      from_id: ord.customerId,
      to_id: ord.id,
      link_type: 'PLACED',
      kind: 'compiled',
    });
  }

  const invIds = new Set<string>();
  for (const inv of invoices) {
    invIds.add(inv.id);
    addNode({
      id: inv.id,
      entity_type: 'invoice',
      label: inv.invoiceNumber,
      subtitle: `Due ${inv.dueDate} · Open £${(inv.openBalancePence / 100).toLocaleString('en-GB')}`,
      status: inv.status,
      rep_code: customerRepMap.get(inv.customerId) ?? '',
      traversable: false,
      properties: {
        due_date: inv.dueDate,
        amount: penceToGbp(inv.amountPence),
        open_balance: penceToGbp(inv.openBalancePence),
        status: inv.status,
      },
    });
    addEdge({
      edge_id: `e_${inv.customerId}_${inv.id}`,
      from_id: inv.customerId,
      to_id: inv.id,
      link_type: 'OWES',
      kind: 'compiled',
    });
  }

  for (const pay of payments) {
    addNode({
      id: pay.id,
      entity_type: 'payment',
      label: pay.reference || pay.id,
      subtitle: `${pay.paymentDate} · £${(pay.amountPence / 100).toLocaleString('en-GB')}`,
      status: 'settled',
      rep_code: customerRepMap.get(pay.customerId) ?? '',
      traversable: false,
      properties: { payment_date: pay.paymentDate, amount: penceToGbp(pay.amountPence) },
    });
    if (invIds.has(pay.invoiceId)) {
      addEdge({
        edge_id: `e_${pay.invoiceId}_${pay.id}`,
        from_id: pay.invoiceId,
        to_id: pay.id,
        link_type: 'SETTLED_BY',
        kind: 'compiled',
      });
    }
    addEdge({
      edge_id: `e_${pay.customerId}_${pay.id}`,
      from_id: pay.customerId,
      to_id: pay.id,
      link_type: 'MADE_PAYMENT',
      kind: 'compiled',
    });
  }

  for (const act of actionRows) {
    addNode({
      id: act.id,
      entity_type: 'action',
      label: act.title,
      subtitle: `${act.playbook} · £${(act.impactPence / 100).toLocaleString('en-GB')}`,
      badge: act.urgency,
      status: act.status,
      rep_code: act.repCode,
      traversable: false,
      properties: {
        playbook: act.playbook,
        impact: penceToGbp(act.impactPence),
        urgency: act.urgency,
        status: act.status,
      },
    });
    addEdge({
      edge_id: `e_${act.subjectId}_${act.id}`,
      from_id: act.subjectId,
      to_id: act.id,
      link_type: 'TRIGGERS',
      kind: 'compiled',
    });
  }

  for (const cw of crosswalks) {
    const cwNodeId = `src_${cw.sourceSystem}_${cw.sourceId}`;
    addNode({
      id: cwNodeId,
      entity_type: 'account',
      label: `${cw.sourceSystem}:${cw.sourceId}`,
      subtitle: `Match key: ${cw.matchKey}`,
      badge: 'crosswalk',
      rep_code: customerRepMap.get(cw.goldenId) ?? '',
      traversable: false,
      properties: { source_system: cw.sourceSystem, source_id: cw.sourceId, match_key: cw.matchKey },
    });
    addEdge({
      edge_id: `e_${cw.goldenId}_${cwNodeId}`,
      from_id: cw.goldenId,
      to_id: cwNodeId,
      link_type: 'RESOLVED_FROM',
      kind: 'compiled',
    });
  }

  // Merge explicit user-authored ontology_links (materializing placeholder nodes if an endpoint is external)
  for (const link of customLinks) {
    if (!seenNodeIds.has(link.fromId)) {
      addNode({
        id: link.fromId,
        entity_type: link.fromType,
        label: link.fromId,
        subtitle: `${link.fromType} (custom link)`,
        badge: 'custom_link',
        traversable: link.fromType === 'customer' || link.fromType === 'product' || link.fromType === 'supplier',
        properties: { link_id: link.id },
      });
    }
    if (!seenNodeIds.has(link.toId)) {
      addNode({
        id: link.toId,
        entity_type: link.toType,
        label: link.toId,
        subtitle: `${link.toType} (custom link)`,
        badge: 'custom_link',
        traversable: link.toType === 'customer' || link.toType === 'product' || link.toType === 'supplier',
        properties: { link_id: link.id },
      });
    }
    addEdge({
      edge_id: link.id,
      from_id: link.fromId,
      to_id: link.toId,
      link_type: link.linkType,
      kind: 'custom',
    });
  }

  return { nodes, edges };
}

function isSnapshotNodeVisibleToPrincipal(
  node: EngineGraphSnapshotNode,
  allowedTypes: Set<string>,
  allowedPlaybooks: Set<PlaybookName>,
  repCode: string | null,
): boolean {
  if (!allowedTypes.has(node.entity_type)) return false;
  if (node.entity_type === 'action') {
    const pb = node.properties.playbook as PlaybookName | undefined;
    if (!pb || !allowedPlaybooks.has(pb)) return false;
  }
  if (repCode && REP_SCOPED_TYPES.has(node.entity_type)) {
    if (node.rep_code && node.rep_code !== repCode) return false;
  }
  return true;
}

function snapshotNodeToTraversalNode(
  node: EngineGraphSnapshotNode,
  hopDistance?: number,
): TraversalNode {
  return {
    id: node.id,
    type: node.entity_type,
    label: node.label,
    subtitle: node.subtitle,
    ...(node.badge ? { badge: node.badge } : {}),
    ...(node.status ? { status: node.status } : {}),
    traversable: node.traversable,
    ...(hopDistance !== undefined ? { hop_distance: hopDistance } : {}),
    properties: { ...node.properties },
  };
}

/**
 * Deterministic in-memory BFS multi-hop traversal fallback used on Cloudflare Free Tier
 * when `ENGINE_URL`/`ENGINE_CONTAINER` is not attached.
 */
function bfsTraverseSnapshot(
  snapshot: { nodes: EngineGraphSnapshotNode[]; edges: EngineGraphSnapshotEdge[] },
  principal: Principal,
  entityType: TraversableEntityType,
  entityId: string,
  maxHops: number,
  maxNodes = 60,
): { root: TraversalNode; nodes: TraversalNode[]; edges: TraversalEdge[] } | null {
  const allowedTypes = new Set(getAllowedEntityTypes(principal.role));
  const allowedPlaybooks = new Set(ROLE_POLICIES[principal.role].allowedPlaybooksRead);
  const repCode = getRowFilter(principal).rep_code ?? null;

  const visibleNodes = new Map<string, EngineGraphSnapshotNode>();
  for (const n of snapshot.nodes) {
    if (isSnapshotNodeVisibleToPrincipal(n, allowedTypes, allowedPlaybooks, repCode)) {
      visibleNodes.set(n.id, n);
    }
  }

  const rootSnap = visibleNodes.get(entityId);
  if (!rootSnap || rootSnap.entity_type !== entityType) return null;

  const adjacency = new Map<string, Array<{ neighborId: string; edge: EngineGraphSnapshotEdge }>>();
  for (const e of snapshot.edges) {
    if (!visibleNodes.has(e.from_id) || !visibleNodes.has(e.to_id)) continue;
    const listA = adjacency.get(e.from_id) ?? [];
    listA.push({ neighborId: e.to_id, edge: e });
    adjacency.set(e.from_id, listA);

    const listB = adjacency.get(e.to_id) ?? [];
    listB.push({ neighborId: e.from_id, edge: e });
    adjacency.set(e.to_id, listB);
  }

  const dist = new Map<string, number>([[entityId, 0]]);
  const queue: string[] = [entityId];
  let head = 0;

  while (head < queue.length) {
    const curr = queue[head++]!;
    const currDist = dist.get(curr) ?? 0;
    if (currDist >= maxHops) continue;
    for (const { neighborId } of adjacency.get(curr) ?? []) {
      if (!dist.has(neighborId)) {
        dist.set(neighborId, currDist + 1);
        queue.push(neighborId);
      }
    }
  }

  const connectedNodes: TraversalNode[] = [];
  for (const [id, hop] of dist.entries()) {
    if (id === entityId) continue;
    const snap = visibleNodes.get(id);
    if (snap) connectedNodes.push(snapshotNodeToTraversalNode(snap, hop));
  }

  connectedNodes.sort((a, b) => {
    const hopDiff = (a.hop_distance ?? 99) - (b.hop_distance ?? 99);
    if (hopDiff !== 0) return hopDiff;
    const typeDiff = a.type.localeCompare(b.type);
    if (typeDiff !== 0) return typeDiff;
    return a.label.localeCompare(b.label);
  });

  const cappedNodes = connectedNodes.slice(0, maxNodes);
  const includedIds = new Set<string>([entityId, ...cappedNodes.map((n) => n.id)]);

  const edges: TraversalEdge[] = [];
  for (const e of snapshot.edges) {
    if (includedIds.has(e.from_id) && includedIds.has(e.to_id)) {
      edges.push({
        id: e.edge_id,
        from_id: e.from_id,
        to_id: e.to_id,
        link_type: e.link_type,
        kind: e.kind,
      });
    }
  }

  return {
    root: snapshotNodeToTraversalNode(rootSnap, 0),
    nodes: cappedNodes,
    edges,
  };
}

function bfsShortestPathSnapshot(
  snapshot: { nodes: EngineGraphSnapshotNode[]; edges: EngineGraphSnapshotEdge[] },
  principal: Principal,
  fromId: string,
  toId: string,
  maxHops: number,
): ShortestPathResult {
  const allowedTypes = new Set(getAllowedEntityTypes(principal.role));
  const allowedPlaybooks = new Set(ROLE_POLICIES[principal.role].allowedPlaybooksRead);
  const repCode = getRowFilter(principal).rep_code ?? null;

  const visibleNodes = new Map<string, EngineGraphSnapshotNode>();
  for (const n of snapshot.nodes) {
    if (isSnapshotNodeVisibleToPrincipal(n, allowedTypes, allowedPlaybooks, repCode)) {
      visibleNodes.set(n.id, n);
    }
  }

  const startNode = visibleNodes.get(fromId);
  const endNode = visibleNodes.get(toId);
  if (!startNode || !endNode) {
    return { engine: 'd1_property_graph', found: false, hop_count: 0, nodes: [], edges: [] };
  }
  if (fromId === toId) {
    return {
      engine: 'd1_property_graph',
      found: true,
      hop_count: 0,
      nodes: [snapshotNodeToTraversalNode(startNode, 0)],
      edges: [],
    };
  }

  const adjacency = new Map<string, Array<{ neighborId: string; edge: EngineGraphSnapshotEdge }>>();
  for (const e of snapshot.edges) {
    if (!visibleNodes.has(e.from_id) || !visibleNodes.has(e.to_id)) continue;
    const listA = adjacency.get(e.from_id) ?? [];
    listA.push({ neighborId: e.to_id, edge: e });
    adjacency.set(e.from_id, listA);

    const listB = adjacency.get(e.to_id) ?? [];
    listB.push({ neighborId: e.from_id, edge: e });
    adjacency.set(e.to_id, listB);
  }

  const parent = new Map<string, { prevId: string; edge: EngineGraphSnapshotEdge }>();
  const depth = new Map<string, number>([[fromId, 0]]);
  const queue: string[] = [fromId];
  let head = 0;
  let found = false;

  while (head < queue.length) {
    const curr = queue[head++]!;
    const currDepth = depth.get(curr) ?? 0;
    if (currDepth >= maxHops) continue;
    for (const { neighborId, edge } of adjacency.get(curr) ?? []) {
      if (depth.has(neighborId)) continue;
      depth.set(neighborId, currDepth + 1);
      parent.set(neighborId, { prevId: curr, edge });
      if (neighborId === toId) {
        found = true;
        break;
      }
      queue.push(neighborId);
    }
    if (found) break;
  }

  if (!found) {
    return { engine: 'd1_property_graph', found: false, hop_count: 0, nodes: [], edges: [] };
  }

  const pathNodeIds: string[] = [];
  const pathEdges: TraversalEdge[] = [];
  let cursor = toId;
  while (cursor !== fromId) {
    pathNodeIds.push(cursor);
    const step = parent.get(cursor)!;
    pathEdges.push({
      id: step.edge.edge_id,
      from_id: step.edge.from_id,
      to_id: step.edge.to_id,
      link_type: step.edge.link_type,
      kind: step.edge.kind,
    });
    cursor = step.prevId;
  }
  pathNodeIds.push(fromId);
  pathNodeIds.reverse();
  pathEdges.reverse();

  return {
    engine: 'd1_property_graph',
    found: true,
    hop_count: pathEdges.length,
    nodes: pathNodeIds.map((id, idx) => snapshotNodeToTraversalNode(visibleNodes.get(id)!, idx)),
    edges: pathEdges,
  };
}

async function computeEntityCustomAndDerived(
  d1: D1Database,
  principal: Principal,
  entityType: TraversableEntityType,
  entityId: string,
): Promise<{
  customProperties: EntityCustomPropertyEntry[];
  derivedValues: EvaluatedDerivedFunction[];
}> {
  const db = drizzle(d1);
  const companyId = principal.company_id;

  const [customProperties, derivedFnRes] = await Promise.all([
    getEntityCustomProperties(d1, principal, entityType, entityId),
    listDerivedFunctions(d1, companyId, principal.role, entityType),
  ]);

  const evalScope: Record<string, number | boolean | null> = {};
  for (const cp of customProperties) {
    if (typeof cp.value === 'number' || typeof cp.value === 'boolean') {
      evalScope[`custom.${cp.key}`] = cp.value;
    }
  }

  if (entityType === 'customer') {
    const [custRow] = await db
      .select()
      .from(crmCustomers)
      .where(and(eq(crmCustomers.companyId, companyId), eq(crmCustomers.id, entityId)))
      .limit(1);
    const [custInvs, custOrds] = await Promise.all([
      db
        .select({
          openBalancePence: crmInvoices.openBalancePence,
          dueDate: crmInvoices.dueDate,
          status: crmInvoices.status,
        })
        .from(crmInvoices)
        .where(and(eq(crmInvoices.companyId, companyId), eq(crmInvoices.customerId, entityId))),
      db
        .select({ id: crmOrders.id })
        .from(crmOrders)
        .where(and(eq(crmOrders.companyId, companyId), eq(crmOrders.customerId, entityId))),
    ]);
    const todayIso = new Date().toISOString().slice(0, 10);
    let openPence = 0;
    let overduePence = 0;
    let openCount = 0;
    for (const inv of custInvs) {
      if ((inv.status === 'open' || inv.status === 'partial') && inv.openBalancePence > 0) {
        openPence += inv.openBalancePence;
        openCount += 1;
        if (inv.dueDate < todayIso) overduePence += inv.openBalancePence;
      }
    }
    if (custRow) {
      evalScope.terms_days = custRow.termsDays;
      evalScope.credit_limit_gbp = Number((custRow.creditLimitPence / 100).toFixed(2));
      evalScope.open_balance_gbp = Number((openPence / 100).toFixed(2));
      evalScope.overdue_balance_gbp = Number((overduePence / 100).toFixed(2));
      evalScope.open_invoices_count = openCount;
      evalScope.orders_count = custOrds.length;
      evalScope.dispute_paused = custRow.disputePaused ? 1 : 0;
    }
  } else if (entityType === 'product') {
    const [prodRow] = await db
      .select()
      .from(crmProducts)
      .where(and(eq(crmProducts.companyId, companyId), eq(crmProducts.id, entityId)))
      .limit(1);
    if (prodRow) {
      const sell = Number((prodRow.sellPricePence / 100).toFixed(2));
      const cost = Number((prodRow.costPence / 100).toFixed(2));
      evalScope.sell_price_gbp = sell;
      evalScope.cost_gbp = cost;
      evalScope.unit_profit_gbp = Number((sell - cost).toFixed(2));
      evalScope.gross_margin_12m =
        prodRow.sellPricePence > 0
          ? Number((((prodRow.sellPricePence - prodRow.costPence) / prodRow.sellPricePence) * 100).toFixed(1))
          : 0;
      evalScope.stock_qty = prodRow.stockQty;
      evalScope.reorder_point = prodRow.reorderPoint;
    }
  } else if (entityType === 'supplier') {
    const [supRow] = await db
      .select()
      .from(crmSuppliers)
      .where(and(eq(crmSuppliers.companyId, companyId), eq(crmSuppliers.id, entityId)))
      .limit(1);
    const supProds = await db
      .select({ id: crmProducts.id })
      .from(crmProducts)
      .where(and(eq(crmProducts.companyId, companyId), eq(crmProducts.supplierId, entityId)));
    if (supRow) {
      evalScope.lead_time_days = supRow.leadTimeDays;
      evalScope.products_count = supProds.length;
    }
  }

  const derivedValues = evaluateDerivedFunctionsForEntity(derivedFnRes.visible, evalScope);
  return { customProperties, derivedValues };
}

export function createOntologyGraphStore(env: Env): OntologyGraphStore {
  const d1 = env.DB;
  const db = drizzle(d1);
  const useLadybug = hasLiveEngine(env);

  return {
    async getSchemaGraph(principal: Principal): Promise<OntologySchemaGraph> {
      const meta = getOntologyMetadataForRole(principal.role);
      const policy = ROLE_POLICIES[principal.role];
      const rowFilter = getRowFilter(principal);
      const companyId = rowFilter.company_id;
      const repCode = rowFilter.rep_code ?? null;

      const custRows = await db
        .select({ id: crmCustomers.id, repCode: crmCustomers.repCode })
        .from(crmCustomers)
        .where(
          repCode
            ? and(eq(crmCustomers.companyId, companyId), eq(crmCustomers.repCode, repCode))
            : eq(crmCustomers.companyId, companyId),
        );
      const allowedCustIds = new Set(custRows.map((c) => c.id));
      const repSet = new Set(custRows.map((c) => c.repCode).filter(Boolean));

      const [
        contactsAll,
        ordersAll,
        invoicesAll,
        paymentsAll,
        productsAll,
        suppliersAll,
        actionsAll,
        crosswalkAll,
        customLinksAll,
        customPropDefs,
        customDerivedFns,
      ] = await Promise.all([
        db.select({ customerId: crmContacts.customerId }).from(crmContacts).where(eq(crmContacts.companyId, companyId)),
        db.select({ customerId: crmOrders.customerId }).from(crmOrders).where(eq(crmOrders.companyId, companyId)),
        db.select({ customerId: crmInvoices.customerId }).from(crmInvoices).where(eq(crmInvoices.companyId, companyId)),
        db.select({ customerId: crmPayments.customerId }).from(crmPayments).where(eq(crmPayments.companyId, companyId)),
        db.select({ id: crmProducts.id }).from(crmProducts).where(eq(crmProducts.companyId, companyId)),
        db.select({ id: crmSuppliers.id }).from(crmSuppliers).where(eq(crmSuppliers.companyId, companyId)),
        db
          .select({ playbook: actions.playbook, repCode: actions.repCode })
          .from(actions)
          .where(eq(actions.companyId, companyId)),
        db.select({ goldenId: identityCrosswalk.goldenId }).from(identityCrosswalk).where(eq(identityCrosswalk.companyId, companyId)),
        db.select({ id: ontologyLinks.id }).from(ontologyLinks).where(eq(ontologyLinks.companyId, companyId)),
        listPropertyDefs(d1, companyId, principal.role),
        listDerivedFunctions(d1, companyId, principal.role),
      ]);

      const scopedCount = (rows: Array<{ customerId: string }>) =>
        repCode ? rows.filter((r) => allowedCustIds.has(r.customerId)).length : rows.length;

      const allowedPlaybooksSet = new Set(policy.allowedPlaybooksRead);
      const visibleActionsCount = actionsAll.filter(
        (a) => allowedPlaybooksSet.has(a.playbook) && (!repCode || a.repCode === repCode),
      ).length;

      const countsByType: Record<OntologyObjectType | 'action', number> = {
        customer: custRows.length,
        account: repCode
          ? crosswalkAll.filter((x) => allowedCustIds.has(x.goldenId)).length
          : crosswalkAll.length,
        contact: scopedCount(contactsAll),
        rep: repSet.size,
        product: productsAll.length,
        supplier: suppliersAll.length,
        order: scopedCount(ordersAll),
        order_line: 0,
        invoice: scopedCount(invoicesAll),
        payment: scopedCount(paymentsAll),
        action: visibleActionsCount,
      };

      const fullFieldCounts: Record<OntologyObjectType, number> = {
        customer: 8,
        account: 5,
        contact: 8,
        rep: 4,
        product: 9,
        supplier: 5,
        order: 6,
        order_line: 11,
        invoice: 8,
        payment: 6,
      };

      const nodes: SchemaGraphNode[] = meta.object_types
        .filter((o) => o.type !== 'order_line')
        .map((obj) => {
          const layout = NODE_LAYOUT[obj.type];
          const isExtensible = obj.type === 'customer' || obj.type === 'product' || obj.type === 'supplier';
          const nodeCustomProps = isExtensible
            ? customPropDefs.visible.filter((p) => p.object_type === obj.type)
            : [];
          const nodeCustomFns = isExtensible
            ? customDerivedFns.visible.filter((f) => f.object_type === obj.type)
            : [];
          const customHidden = isExtensible
            ? customPropDefs.hiddenCountByType[obj.type as ExtensibleObjectType] +
              customDerivedFns.hiddenCountByType[obj.type as ExtensibleObjectType]
            : 0;
          return {
            type: obj.type,
            label: layout.label,
            domain: layout.domain,
            count: countsByType[obj.type] ?? 0,
            visible_fields: obj.fields,
            hidden_fields_count: Math.max(0, fullFieldCounts[obj.type] - obj.fields.length) + customHidden,
            custom_properties: nodeCustomProps,
            custom_derived_functions: nodeCustomFns,
            derived_functions: meta.derived_functions
              .filter((f) => f.object === obj.type)
              .map(({ name, description }) => ({ name, description })),
            bound_playbooks: layout.boundPlaybooks.filter((pb) => allowedPlaybooksSet.has(pb)),
            traversable: layout.traversable,
            x: layout.x,
            y: layout.y,
          };
        });

      if (policy.allowedPlaybooksRead.length > 0) {
        const actLayout = NODE_LAYOUT.action;
        nodes.push({
          type: 'action',
          label: actLayout.label,
          domain: actLayout.domain,
          count: countsByType.action,
          visible_fields: ['id', 'playbook', 'title', 'impact', 'urgency', 'status', 'provenance'],
          hidden_fields_count: 0,
          custom_properties: [],
          custom_derived_functions: [],
          derived_functions: [],
          bound_playbooks: [...policy.allowedPlaybooksRead],
          traversable: false,
          x: actLayout.x,
          y: actLayout.y,
        });
      }

      const visibleTypes = new Set(nodes.map((n) => n.type));
      const edges = SCHEMA_EDGES.filter((e) => visibleTypes.has(e.from) && visibleTypes.has(e.to));
      const totalObjects = nodes.reduce((sum, n) => sum + n.count, 0);

      return {
        storage_engine: useLadybug ? 'ladybugdb' : 'd1_property_graph',
        graph_capabilities: {
          multi_hop: true,
          shortest_path: true,
          cypher: useLadybug,
          max_hops: 4,
        },
        role: principal.role,
        row_scoped_to_rep: policy.requireRepFilter,
        rep_code: repCode,
        total_objects: totalObjects,
        custom_links_count: customLinksAll.length,
        nodes,
        edges,
      };
    },

    async listSelectableEntities(
      principal: Principal,
      entityType: TraversableEntityType,
      search?: string,
    ): Promise<SelectableEntityItem[]> {
      if (!canReadObjectType(principal.role, entityType)) return [];
      const rowFilter = getRowFilter(principal);
      const q = (search ?? '').trim().toLowerCase();

      if (entityType === 'customer') {
        const rows = await db
          .select()
          .from(crmCustomers)
          .where(
            rowFilter.rep_code
              ? and(eq(crmCustomers.companyId, rowFilter.company_id), eq(crmCustomers.repCode, rowFilter.rep_code))
              : eq(crmCustomers.companyId, rowFilter.company_id),
          )
          .orderBy(desc(crmCustomers.updatedAt))
          .limit(80);
        return rows
          .filter((r) => !q || `${r.name} ${r.postcode} ${r.repCode}`.toLowerCase().includes(q))
          .map((r) => ({
            id: r.id,
            type: 'customer',
            label: r.name,
            subtitle: [r.postcode, r.repCode].filter(Boolean).join(' · '),
            badge: r.disputePaused ? 'disputed' : r.sourceSystem,
          }));
      }

      if (entityType === 'product') {
        const rows = await db
          .select()
          .from(crmProducts)
          .where(eq(crmProducts.companyId, rowFilter.company_id))
          .orderBy(desc(crmProducts.updatedAt))
          .limit(80);
        return rows
          .filter((r) => !q || `${r.sku} ${r.description} ${r.category}`.toLowerCase().includes(q))
          .map((r) => ({
            id: r.id,
            type: 'product',
            label: `${r.sku} — ${r.description}`,
            subtitle: `Stock: ${r.stockQty} (min ${r.reorderPoint})`,
            badge: r.category || 'SKU',
          }));
      }

      const rows = await db
        .select()
        .from(crmSuppliers)
        .where(eq(crmSuppliers.companyId, rowFilter.company_id))
        .orderBy(desc(crmSuppliers.updatedAt))
        .limit(80);
      return rows
        .filter((r) => !q || `${r.code} ${r.name}`.toLowerCase().includes(q))
        .map((r) => ({
          id: r.id,
          type: 'supplier',
          label: r.name,
          subtitle: `${r.code} · ${r.leadTimeDays}d lead time`,
          badge: r.sourceSystem,
        }));
    },

    async traverseEntity(
      principal: Principal,
      entityType: TraversableEntityType,
      entityId: string,
      maxHops = 1,
    ): Promise<EntityTraversalResult | null> {
      if (!canReadObjectType(principal.role, entityType)) return null;
      const safeHops = Math.min(Math.max(Math.trunc(maxHops), 1), 4);
      const rowFilter = getRowFilter(principal);
      const companyId = rowFilter.company_id;
      const allowedTypes = getAllowedEntityTypes(principal.role);
      const allowedPlaybooks = new Set(ROLE_POLICIES[principal.role].allowedPlaybooksRead);

      const snapshot = await buildCompanyGraphSnapshot(d1, companyId);

      let engine: GraphStorageEngine = 'd1_property_graph';
      let engineVersion: string | undefined;
      let root: TraversalNode;
      let nodes: TraversalNode[];
      let edges: TraversalEdge[];

      if (useLadybug) {
        try {
          await engineGraphSync(env, {
            company_id: companyId,
            nodes: snapshot.nodes,
            edges: snapshot.edges,
          });
          const lbugRes = await engineGraphTraverse(env, {
            company_id: companyId,
            entity_id: entityId,
            max_hops: safeHops,
            allowed_types: allowedTypes,
            rep_code: rowFilter.rep_code ?? null,
            max_nodes: 60,
          });
          if (!lbugRes || lbugRes.root.type !== entityType) return null;

          // Enforce playbook-level RBAC on action nodes returned from LadybugDB
          const allowedNodeIds = new Set<string>([lbugRes.root.id]);
          const filteredNodes = lbugRes.nodes.filter((n) => {
            if (n.type === 'action') {
              const pb = n.properties.playbook as PlaybookName | undefined;
              if (!pb || !allowedPlaybooks.has(pb)) return false;
            }
            allowedNodeIds.add(n.id);
            return true;
          });
          const filteredEdges = lbugRes.edges.filter(
            (e) => allowedNodeIds.has(e.from_id) && allowedNodeIds.has(e.to_id),
          );

          engine = 'ladybugdb';
          engineVersion = lbugRes.engine_version;
          root = lbugRes.root;
          nodes = filteredNodes;
          edges = filteredEdges;
        } catch (err) {
          // Graceful resilience: if a remote tunnel/engine host is temporarily unreachable, fall back to D1 BFS
          console.warn('LadybugDB traverse unavailable, falling back to D1 property graph:', err);
          const bfsRes = bfsTraverseSnapshot(snapshot, principal, entityType, entityId, safeHops);
          if (!bfsRes) return null;
          root = bfsRes.root;
          nodes = bfsRes.nodes;
          edges = bfsRes.edges;
        }
      } else {
        const bfsRes = bfsTraverseSnapshot(snapshot, principal, entityType, entityId, safeHops);
        if (!bfsRes) return null;
        root = bfsRes.root;
        nodes = bfsRes.nodes;
        edges = bfsRes.edges;
      }

      const { customProperties, derivedValues } = await computeEntityCustomAndDerived(
        d1,
        principal,
        entityType,
        entityId,
      );
      for (const cp of customProperties) {
        if (cp.value !== null) {
          root.properties[`custom:${cp.key}`] = cp.value;
        }
      }

      const customEdgeCount = edges.filter((e) => e.kind === 'custom').length;
      return {
        engine,
        ...(engineVersion ? { engine_version: engineVersion } : {}),
        max_hops: safeHops,
        root,
        custom_properties: customProperties,
        derived_values: derivedValues,
        nodes,
        edges,
        summary: {
          connected_nodes: nodes.length,
          compiled_edges: edges.length - customEdgeCount,
          custom_edges: customEdgeCount,
        },
      };
    },

    async findShortestPath(
      principal: Principal,
      input: { from_id: string; to_id: string; max_hops?: number },
    ): Promise<ShortestPathResult> {
      const safeHops = Math.min(Math.max(Math.trunc(input.max_hops ?? 4), 1), 6);
      const rowFilter = getRowFilter(principal);
      const companyId = rowFilter.company_id;
      const allowedTypes = getAllowedEntityTypes(principal.role);
      const allowedPlaybooks = new Set(ROLE_POLICIES[principal.role].allowedPlaybooksRead);

      const snapshot = await buildCompanyGraphSnapshot(d1, companyId);

      if (useLadybug) {
        try {
          await engineGraphSync(env, {
            company_id: companyId,
            nodes: snapshot.nodes,
            edges: snapshot.edges,
          });
          const lbugRes = await engineGraphPath(env, {
            company_id: companyId,
            from_id: input.from_id,
            to_id: input.to_id,
            max_hops: safeHops,
            allowed_types: allowedTypes,
            rep_code: rowFilter.rep_code ?? null,
          });

          // Verify no disallowed-playbook action sits on the path
          if (lbugRes.found) {
            const hasForbiddenAction = lbugRes.nodes.some((n) => {
              if (n.type !== 'action') return false;
              const pb = n.properties.playbook as PlaybookName | undefined;
              return !pb || !allowedPlaybooks.has(pb);
            });
            if (hasForbiddenAction) {
              return {
                engine: 'ladybugdb',
                engine_version: lbugRes.engine_version,
                found: false,
                hop_count: 0,
                nodes: [],
                edges: [],
              };
            }
          }

          return {
            engine: 'ladybugdb',
            engine_version: lbugRes.engine_version,
            found: lbugRes.found,
            hop_count: lbugRes.hop_count,
            nodes: lbugRes.nodes,
            edges: lbugRes.edges,
          };
        } catch (err) {
          console.warn('LadybugDB shortest-path unavailable, falling back to D1 property graph:', err);
          return bfsShortestPathSnapshot(snapshot, principal, input.from_id, input.to_id, safeHops);
        }
      }

      return bfsShortestPathSnapshot(snapshot, principal, input.from_id, input.to_id, safeHops);
    },

    async runCypherQuery(
      principal: Principal,
      cypher: string,
      limit = 50,
    ): Promise<CypherQueryResult> {
      if (!canAuthorOntology(principal.role)) {
        throw new GraphStoreError(403, 'Forbidden: executing Cypher queries requires owner role');
      }
      if (!useLadybug) {
        throw new GraphStoreError(
          503,
          'Live openCypher queries require the LadybugDB engine (configure ENGINE_URL or Cloudflare Containers). Multi-hop traversal and shortest-path queries remain available via the D1 property-graph fallback.',
        );
      }

      const companyId = principal.company_id;
      const snapshot = await buildCompanyGraphSnapshot(d1, companyId);

      try {
        await engineGraphSync(env, {
          company_id: companyId,
          nodes: snapshot.nodes,
          edges: snapshot.edges,
        });
        return await engineGraphCypher(env, {
          company_id: companyId,
          cypher,
          limit,
        });
      } catch (err) {
        if (err instanceof EngineHttpError) {
          if (err.status >= 500) {
            throw new GraphStoreError(
              503,
              'LadybugDB engine is temporarily unreachable (check your local engine & Cloudflare Tunnel).',
            );
          }
          throw new GraphStoreError(err.status, err.message);
        }
        throw new GraphStoreError(
          503,
          'LadybugDB engine is temporarily unreachable (check your local engine & Cloudflare Tunnel).',
        );
      }
    },

    async createCustomLink(principal, input) {
      const id = randomId('lnk');
      const now = new Date().toISOString();
      await d1
        .prepare(
          `INSERT INTO ontology_links
           (id, company_id, from_type, from_id, link_type, to_type, to_id, metadata_json, created_by, created_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`,
        )
        .bind(
          id,
          principal.company_id,
          input.from_type,
          input.from_id,
          input.link_type.toUpperCase().replace(/[^A-Z0-9_]/g, '_'),
          input.to_type,
          input.to_id,
          input.metadata ? JSON.stringify(input.metadata) : null,
          principal.user_id,
          now,
        )
        .run();
      return { id, created_at: now };
    },

    async deleteCustomLink(principal, linkId) {
      const res = await d1
        .prepare(`DELETE FROM ontology_links WHERE company_id = ?1 AND id = ?2`)
        .bind(principal.company_id, linkId)
        .run();
      return Number(res.meta?.changes ?? 0) === 1;
    },
  };
}

/** Backwards-compatible helper for callers that only have a D1Database handle. */
export function createD1OntologyGraphStore(d1: D1Database): OntologyGraphStore {
  return createOntologyGraphStore({ DB: d1 });
}
