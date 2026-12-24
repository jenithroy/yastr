import { and, desc, eq, inArray, or } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import {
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
import { randomId } from '../lib/crypto.js';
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
  storage_engine: 'd1_property_graph';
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

export interface SelectableEntityItem {
  id: string;
  type: TraversableEntityType;
  label: string;
  subtitle: string;
  badge?: string;
}

/**
 * Storage-agnostic Ontology Graph Store contract.
 * Currently backed by Cloudflare D1 indexed property-graph tables + compiled relations;
 * designed to swap cleanly to KuzuDB / DuckPGQ / Postgres+AGE without API changes.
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
  ): Promise<EntityTraversalResult | null>;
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

export function createD1OntologyGraphStore(d1: D1Database): OntologyGraphStore {
  const db = drizzle(d1);

  return {
    async getSchemaGraph(principal: Principal): Promise<OntologySchemaGraph> {
      const meta = getOntologyMetadataForRole(principal.role);
      const policy = ROLE_POLICIES[principal.role];
      const rowFilter = getRowFilter(principal);
      const companyId = rowFilter.company_id;
      const repCode = rowFilter.rep_code ?? null;

      // Load real live counts strictly scoped by company_id + rep_code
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
        .filter((o) => o.type !== 'order_line') // Keep schema canvas clean (9 core objects + Action = 10 nodes)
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
        storage_engine: 'd1_property_graph',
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
    ): Promise<EntityTraversalResult | null> {
      if (!canReadObjectType(principal.role, entityType)) return null;
      const rowFilter = getRowFilter(principal);
      const companyId = rowFilter.company_id;
      const allowedPlaybooks = new Set(ROLE_POLICIES[principal.role].allowedPlaybooksRead);

      let root: TraversalNode | null = null;
      const nodes: TraversalNode[] = [];
      const edges: TraversalEdge[] = [];
      const seenNodeIds = new Set<string>();

      const addNode = (node: TraversalNode) => {
        if (seenNodeIds.has(node.id)) return;
        seenNodeIds.add(node.id);
        nodes.push(node);
      };

      if (entityType === 'customer') {
        const [cust] = await db
          .select()
          .from(crmCustomers)
          .where(
            rowFilter.rep_code
              ? and(
                  eq(crmCustomers.companyId, companyId),
                  eq(crmCustomers.id, entityId),
                  eq(crmCustomers.repCode, rowFilter.rep_code),
                )
              : and(eq(crmCustomers.companyId, companyId), eq(crmCustomers.id, entityId)),
          )
          .limit(1);
        if (!cust) return null;

        root = {
          id: cust.id,
          type: 'customer',
          label: cust.name,
          subtitle: `${cust.postcode || 'No postcode'} · ${cust.repCode}`,
          badge: cust.disputePaused ? 'dispute_paused' : 'golden_customer',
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
        };
        seenNodeIds.add(root.id);

        const [contacts, orders, invoices, payments, custActions, crosswalks] = await Promise.all([
          db
            .select()
            .from(crmContacts)
            .where(and(eq(crmContacts.companyId, companyId), eq(crmContacts.customerId, cust.id)))
            .limit(8),
          db
            .select()
            .from(crmOrders)
            .where(and(eq(crmOrders.companyId, companyId), eq(crmOrders.customerId, cust.id)))
            .orderBy(desc(crmOrders.orderDate))
            .limit(6),
          db
            .select()
            .from(crmInvoices)
            .where(and(eq(crmInvoices.companyId, companyId), eq(crmInvoices.customerId, cust.id)))
            .orderBy(desc(crmInvoices.dueDate))
            .limit(8),
          db
            .select()
            .from(crmPayments)
            .where(and(eq(crmPayments.companyId, companyId), eq(crmPayments.customerId, cust.id)))
            .orderBy(desc(crmPayments.paymentDate))
            .limit(6),
          db
            .select()
            .from(actions)
            .where(and(eq(actions.companyId, companyId), eq(actions.subjectId, cust.id)))
            .orderBy(desc(actions.updatedAt))
            .limit(6),
          db
            .select()
            .from(identityCrosswalk)
            .where(and(eq(identityCrosswalk.companyId, companyId), eq(identityCrosswalk.goldenId, cust.id)))
            .limit(6),
        ]);

        for (const ct of contacts) {
          addNode({
            id: ct.id,
            type: 'contact',
            label: ct.person,
            subtitle: ct.email,
            badge: ct.isPrimary ? 'primary' : 'contact',
            traversable: false,
            properties: { email: ct.email, phone: ct.phone, is_primary: ct.isPrimary },
          });
          edges.push({
            id: `e_${cust.id}_${ct.id}`,
            from_id: cust.id,
            to_id: ct.id,
            link_type: 'HAS_CONTACT',
            kind: 'compiled',
          });
        }

        for (const ord of orders) {
          addNode({
            id: ord.id,
            type: 'order',
            label: ord.orderNumber,
            subtitle: `${ord.orderDate} · £${(ord.totalPence / 100).toLocaleString('en-GB')}`,
            status: ord.status,
            traversable: false,
            properties: { order_date: ord.orderDate, total: penceToGbp(ord.totalPence), status: ord.status },
          });
          edges.push({
            id: `e_${cust.id}_${ord.id}`,
            from_id: cust.id,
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
            type: 'invoice',
            label: inv.invoiceNumber,
            subtitle: `Due ${inv.dueDate} · Open £${(inv.openBalancePence / 100).toLocaleString('en-GB')}`,
            status: inv.status,
            traversable: false,
            properties: {
              due_date: inv.dueDate,
              amount: penceToGbp(inv.amountPence),
              open_balance: penceToGbp(inv.openBalancePence),
              status: inv.status,
            },
          });
          edges.push({
            id: `e_${cust.id}_${inv.id}`,
            from_id: cust.id,
            to_id: inv.id,
            link_type: 'OWES',
            kind: 'compiled',
          });
        }

        if (canReadObjectType(principal.role, 'payment')) {
          for (const pay of payments) {
            addNode({
              id: pay.id,
              type: 'payment',
              label: pay.reference || pay.id,
              subtitle: `${pay.paymentDate} · £${(pay.amountPence / 100).toLocaleString('en-GB')}`,
              status: 'settled',
              traversable: false,
              properties: { payment_date: pay.paymentDate, amount: penceToGbp(pay.amountPence) },
            });
            edges.push({
              id: `e_${pay.invoiceId}_${pay.id}`,
              from_id: invIds.has(pay.invoiceId) ? pay.invoiceId : cust.id,
              to_id: pay.id,
              link_type: 'SETTLED_BY',
              kind: 'compiled',
            });
          }
        }

        for (const act of custActions) {
          if (!allowedPlaybooks.has(act.playbook)) continue;
          addNode({
            id: act.id,
            type: 'action',
            label: act.title,
            subtitle: `${act.playbook} · £${(act.impactPence / 100).toLocaleString('en-GB')}`,
            badge: act.urgency,
            status: act.status,
            traversable: false,
            properties: {
              playbook: act.playbook,
              impact: penceToGbp(act.impactPence),
              urgency: act.urgency,
              status: act.status,
            },
          });
          edges.push({
            id: `e_${cust.id}_${act.id}`,
            from_id: cust.id,
            to_id: act.id,
            link_type: 'TRIGGERS',
            kind: 'compiled',
          });
        }

        for (const cw of crosswalks) {
          const cwNodeId = `src_${cw.sourceSystem}_${cw.sourceId}`;
          addNode({
            id: cwNodeId,
            type: 'account',
            label: `${cw.sourceSystem}:${cw.sourceId}`,
            subtitle: `Match key: ${cw.matchKey}`,
            badge: 'crosswalk',
            traversable: false,
            properties: { source_system: cw.sourceSystem, source_id: cw.sourceId, match_key: cw.matchKey },
          });
          edges.push({
            id: `e_${cust.id}_${cwNodeId}`,
            from_id: cust.id,
            to_id: cwNodeId,
            link_type: 'RESOLVED_FROM',
            kind: 'compiled',
          });
        }
      } else if (entityType === 'product') {
        const [prod] = await db
          .select()
          .from(crmProducts)
          .where(and(eq(crmProducts.companyId, companyId), eq(crmProducts.id, entityId)))
          .limit(1);
        if (!prod) return null;

        const marginPct =
          prod.sellPricePence > 0
            ? Math.round(((prod.sellPricePence - prod.costPence) / prod.sellPricePence) * 1000) / 10
            : 0;

        root = {
          id: prod.id,
          type: 'product',
          label: `${prod.sku} — ${prod.description}`,
          subtitle: `Stock ${prod.stockQty} / Reorder ${prod.reorderPoint}`,
          badge: prod.category || 'product',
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
        };
        seenNodeIds.add(root.id);

        if (prod.supplierId && canReadObjectType(principal.role, 'supplier')) {
          const [sup] = await db
            .select()
            .from(crmSuppliers)
            .where(and(eq(crmSuppliers.companyId, companyId), eq(crmSuppliers.id, prod.supplierId)))
            .limit(1);
          if (sup) {
            addNode({
              id: sup.id,
              type: 'supplier',
              label: sup.name,
              subtitle: `${sup.code} · ${sup.leadTimeDays}d lead`,
              badge: 'supplier',
              traversable: true,
              properties: { code: sup.code, email: sup.email, lead_time_days: sup.leadTimeDays },
            });
            edges.push({
              id: `e_${sup.id}_${prod.id}`,
              from_id: sup.id,
              to_id: prod.id,
              link_type: 'SUPPLIES',
              kind: 'compiled',
            });
          }
        }

        const prodActions = await db
          .select()
          .from(actions)
          .where(and(eq(actions.companyId, companyId), eq(actions.subjectId, prod.id)))
          .orderBy(desc(actions.updatedAt))
          .limit(8);
        for (const act of prodActions) {
          if (!allowedPlaybooks.has(act.playbook)) continue;
          addNode({
            id: act.id,
            type: 'action',
            label: act.title,
            subtitle: `${act.playbook} · £${(act.impactPence / 100).toLocaleString('en-GB')}`,
            badge: act.urgency,
            status: act.status,
            traversable: false,
            properties: {
              playbook: act.playbook,
              impact: penceToGbp(act.impactPence),
              status: act.status,
            },
          });
          edges.push({
            id: `e_${prod.id}_${act.id}`,
            from_id: prod.id,
            to_id: act.id,
            link_type: 'TRIGGERS',
            kind: 'compiled',
          });
        }
      } else if (entityType === 'supplier') {
        const [sup] = await db
          .select()
          .from(crmSuppliers)
          .where(and(eq(crmSuppliers.companyId, companyId), eq(crmSuppliers.id, entityId)))
          .limit(1);
        if (!sup) return null;

        root = {
          id: sup.id,
          type: 'supplier',
          label: sup.name,
          subtitle: `${sup.code} · ${sup.leadTimeDays}d lead time`,
          badge: 'supplier',
          traversable: true,
          properties: { code: sup.code, email: sup.email, lead_time_days: sup.leadTimeDays },
        };
        seenNodeIds.add(root.id);

        const prods = await db
          .select()
          .from(crmProducts)
          .where(and(eq(crmProducts.companyId, companyId), eq(crmProducts.supplierId, sup.id)))
          .limit(12);

        for (const prod of prods) {
          addNode({
            id: prod.id,
            type: 'product',
            label: `${prod.sku} — ${prod.description}`,
            subtitle: `Stock ${prod.stockQty} / Min ${prod.reorderPoint}`,
            badge: prod.stockQty <= prod.reorderPoint ? 'low_stock' : 'product',
            traversable: true,
            properties: {
              sku: prod.sku,
              sell_price: penceToGbp(prod.sellPricePence),
              cost: penceToGbp(prod.costPence),
              stock_qty: prod.stockQty,
            },
          });
          edges.push({
            id: `e_${sup.id}_${prod.id}`,
            from_id: sup.id,
            to_id: prod.id,
            link_type: 'SUPPLIES',
            kind: 'compiled',
          });
        }
      }

      if (!root) return null;

      // Also merge explicit custom property-graph edges from ontology_links!
      const customRows = await db
        .select()
        .from(ontologyLinks)
        .where(
          and(
            eq(ontologyLinks.companyId, companyId),
            or(
              and(eq(ontologyLinks.fromType, entityType), eq(ontologyLinks.fromId, entityId)),
              and(eq(ontologyLinks.toType, entityType), eq(ontologyLinks.toId, entityId)),
            ),
          ),
        )
        .limit(25);

      // Resolve labels for custom-linked entities when they exist in CRM tables
      const otherIds = new Set<string>();
      for (const link of customRows) {
        const isOutgoing = link.fromType === entityType && link.fromId === entityId;
        const targetId = isOutgoing ? link.toId : link.fromId;
        if (!seenNodeIds.has(targetId)) otherIds.add(targetId);
      }

      const labelLookup = new Map<string, { label: string; subtitle: string }>();
      if (otherIds.size > 0) {
        const ids = Array.from(otherIds);
        const [cRows, pRows, sRows] = await Promise.all([
          db
            .select({ id: crmCustomers.id, name: crmCustomers.name, repCode: crmCustomers.repCode })
            .from(crmCustomers)
            .where(and(eq(crmCustomers.companyId, companyId), inArray(crmCustomers.id, ids))),
          db
            .select({ id: crmProducts.id, sku: crmProducts.sku, description: crmProducts.description })
            .from(crmProducts)
            .where(and(eq(crmProducts.companyId, companyId), inArray(crmProducts.id, ids))),
          db
            .select({ id: crmSuppliers.id, code: crmSuppliers.code, name: crmSuppliers.name })
            .from(crmSuppliers)
            .where(and(eq(crmSuppliers.companyId, companyId), inArray(crmSuppliers.id, ids))),
        ]);
        for (const c of cRows) labelLookup.set(c.id, { label: c.name, subtitle: c.repCode });
        for (const p of pRows) labelLookup.set(p.id, { label: `${p.sku} — ${p.description}`, subtitle: 'SKU' });
        for (const s of sRows) labelLookup.set(s.id, { label: s.name, subtitle: s.code });
      }

      let customEdgeCount = 0;
      for (const link of customRows) {
        const isOutgoing = link.fromType === entityType && link.fromId === entityId;
        const otherType = isOutgoing ? link.toType : link.fromType;
        const otherId = isOutgoing ? link.toId : link.fromId;
        if (
          (otherType === 'customer' || otherType === 'product' || otherType === 'supplier') &&
          !canReadObjectType(principal.role, otherType)
        ) {
          continue;
        }
        const resolved = labelLookup.get(otherId);
        addNode({
          id: otherId,
          type: otherType,
          label: resolved?.label ?? otherId,
          subtitle: resolved?.subtitle ?? `${otherType} (custom link)`,
          badge: 'custom_link',
          traversable: otherType === 'customer' || otherType === 'product' || otherType === 'supplier',
          properties: { link_id: link.id },
        });
        edges.push({
          id: link.id,
          from_id: link.fromId,
          to_id: link.toId,
          link_type: link.linkType,
          kind: 'custom',
        });
        customEdgeCount++;
      }

      const [customProperties, derivedFnRes] = await Promise.all([
        getEntityCustomProperties(d1, principal, entityType, entityId),
        listDerivedFunctions(d1, companyId, principal.role, entityType),
      ]);
      for (const cp of customProperties) {
        if (cp.value !== null) {
          root.properties[`custom:${cp.key}`] = cp.value;
        }
      }

      // Build numeric evaluation scope for company-defined derived functions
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
            .select({ openBalancePence: crmInvoices.openBalancePence, dueDate: crmInvoices.dueDate, status: crmInvoices.status })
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

      return {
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
