import { and, desc, eq, inArray, or } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { z } from 'zod';
import {
  canApprovePlaybook,
  canReadObjectType,
  EmailDraftSchema,
  getRowFilter,
  IsoDateSchema,
  penceToGbp,
  ROLE_POLICIES,
  type OntologyObjectType,
  type Principal,
} from '@yastr/ontology';
import {
  actionDecisions,
  actions,
  crmCustomers,
  crmInvoices,
  crmProducts,
  crmSuppliers,
  crmTasks,
  ontologyLinks,
  ontologyPropertyValues,
} from '../db/schema.js';
import type { Env } from '../env.js';
import { randomId } from '../lib/crypto.js';
import { writeAuditEvent } from '../middleware/audit.js';
import { claimActionForSend, releaseClaimedAction } from './action-dispatcher.js';
import { getNativeDqFreezeState } from './dq-gates.js';
import { DailySendLimitError, sendApprovedEmail } from './mailer.js';
import { createOntologyGraphStore } from './ontology-graph.js';
import {
  listPropertyDefs,
  setEntityCustomProperty,
  type CustomPropertyScalar,
  type ExtensibleObjectType,
} from './ontology-properties.js';
import {
  evaluateDerivedFunctionsForEntity,
  listDerivedFunctions,
  type DerivedFunctionRecord,
} from './ontology-functions.js';
import { computeDecisionEditDelta } from './rule-pr-engine.js';

export const QueryObjectTypeSchema = z.enum([
  'customer',
  'product',
  'supplier',
  'invoice',
  'action',
]);

export const QueryFilterOpSchema = z.enum([
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'contains',
  'in',
]);

export const QueryFilterSchema = z.object({
  field: z.string().trim().min(1).max(64),
  op: QueryFilterOpSchema,
  value: z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.array(z.union([z.string(), z.number()])).min(1).max(50),
  ]),
});

export const OntologyQueryInputSchema = z.object({
  object_type: QueryObjectTypeSchema,
  filters: z.array(QueryFilterSchema).max(12).optional().default([]),
  include_links: z.boolean().optional().default(false),
  include_custom_properties: z.boolean().optional().default(true),
  order_by: z
    .object({
      field: z.string().trim().min(1).max(64),
      direction: z.enum(['asc', 'desc']).optional().default('desc'),
    })
    .optional(),
  limit: z.number().int().min(1).max(100).optional().default(25),
});

export type OntologyQueryInput = z.infer<typeof OntologyQueryInputSchema>;

export const ExecuteOntologyActionSchema = z.discriminatedUnion('action_type', [
  z.object({
    action_type: z.literal('approve_action'),
    action_id: z.string().trim().min(1).max(120),
    note: z.string().trim().max(500).optional(),
    draft: EmailDraftSchema.optional(),
    dry_run: z.boolean().optional().default(false),
  }),
  z.object({
    action_type: z.literal('dismiss_action'),
    action_id: z.string().trim().min(1).max(120),
    reason: z.string().trim().min(3).max(500),
    dry_run: z.boolean().optional().default(false),
  }),
  z.object({
    action_type: z.literal('set_dispute_pause'),
    customer_id: z.string().trim().min(1).max(80),
    dispute_paused: z.boolean(),
    reason: z.string().trim().max(300).optional(),
    dry_run: z.boolean().optional().default(false),
  }),
  z.object({
    action_type: z.literal('set_custom_property'),
    object_type: z.enum(['customer', 'product', 'supplier']),
    object_id: z.string().trim().min(1).max(80),
    key: z.string().trim().min(1).max(48),
    value: z.union([z.string(), z.number(), z.boolean(), z.null()]),
    dry_run: z.boolean().optional().default(false),
  }),
  z.object({
    action_type: z.literal('create_task'),
    title: z.string().trim().min(2).max(200),
    customer_id: z.string().trim().min(1).max(80).optional(),
    due_date: IsoDateSchema.optional(),
    dry_run: z.boolean().optional().default(false),
  }),
]);

export type ExecuteOntologyActionInput = z.infer<typeof ExecuteOntologyActionSchema>;

interface QueryResultItem {
  id: string;
  object_type: string;
  properties: Record<string, unknown>;
  custom_properties?: Record<string, CustomPropertyScalar | null>;
  derived_values?: Record<string, number | null>;
  links?: Array<{
    link_type: string;
    direction: 'out' | 'in';
    target_type: string;
    target_id: string;
    kind: 'compiled' | 'custom';
  }>;
}

function safeParseScalar(raw: string): CustomPropertyScalar | null {
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed === 'string' || typeof parsed === 'number' || typeof parsed === 'boolean') {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function extractFieldValue(item: QueryResultItem, field: string): unknown {
  if (field.startsWith('custom.')) {
    const key = field.slice('custom.'.length);
    return item.custom_properties?.[key] ?? null;
  }
  if (field.startsWith('derived.')) {
    const key = field.slice('derived.'.length);
    return item.derived_values?.[key] ?? null;
  }
  const direct = item.properties[field];
  if (direct && typeof direct === 'object' && 'amount' in (direct as Record<string, unknown>)) {
    return Number((direct as { amount: number }).amount);
  }
  return direct;
}

function matchesFilter(actual: unknown, op: z.infer<typeof QueryFilterOpSchema>, expected: unknown): boolean {
  if (actual === null || actual === undefined) {
    return op === 'neq';
  }
  if (op === 'in') {
    if (!Array.isArray(expected)) return false;
    return expected.some((v) => String(v).toLowerCase() === String(actual).toLowerCase());
  }
  if (op === 'contains') {
    return String(actual).toLowerCase().includes(String(expected).toLowerCase());
  }
  if (op === 'eq' || op === 'neq') {
    const same =
      typeof actual === 'number' && typeof expected === 'number'
        ? actual === expected
        : typeof actual === 'boolean' && typeof expected === 'boolean'
          ? actual === expected
          : String(actual).toLowerCase() === String(expected).toLowerCase();
    return op === 'eq' ? same : !same;
  }
  const aNum = Number(actual);
  const eNum = Number(expected);
  if (Number.isFinite(aNum) && Number.isFinite(eNum)) {
    if (op === 'gt') return aNum > eNum;
    if (op === 'gte') return aNum >= eNum;
    if (op === 'lt') return aNum < eNum;
    return aNum <= eNum;
  }
  const aStr = String(actual);
  const eStr = String(expected);
  if (op === 'gt') return aStr > eStr;
  if (op === 'gte') return aStr >= eStr;
  if (op === 'lt') return aStr < eStr;
  return aStr <= eStr;
}

function isHiddenBuiltInField(role: Principal['role'], field: string): boolean {
  const hidden = ROLE_POLICIES[role].hiddenFields;
  if (hidden.includes(field)) return true;
  if (field === 'credit_limit_gbp' && hidden.includes('credit_limit')) return true;
  if (field === 'cost_gbp' && hidden.includes('cost')) return true;
  return false;
}

export async function runGovernedOntologyQuery(
  d1: D1Database,
  principal: Principal,
  input: OntologyQueryInput,
  actorMeta?: { apiKeyId?: string; apiKeyName?: string },
): Promise<
  | {
      ok: true;
      data: {
        object_type: string;
        role: Principal['role'];
        row_scoped_to_rep: boolean;
        total_matched: number;
        returned: number;
        items: QueryResultItem[];
        query_ms: number;
      };
    }
  | { ok: false; status: 400 | 403; error: string }
> {
  const startedAt = Date.now();
  const objectType = input.object_type;
  const rowFilter = getRowFilter(principal);
  const policy = ROLE_POLICIES[principal.role];

  if (objectType !== 'action' && !canReadObjectType(principal.role, objectType as OntologyObjectType)) {
    return {
      ok: false,
      status: 403,
      error: `Forbidden: role "${principal.role}" cannot query object type "${objectType}"`,
    };
  }
  if (objectType === 'action' && policy.allowedPlaybooksRead.length === 0) {
    return {
      ok: false,
      status: 403,
      error: `Forbidden: role "${principal.role}" cannot query actions`,
    };
  }

  // Anti-inference RBAC guard: block filtering or sorting on any hidden built-in, masked custom, or restricted derived field!
  const extensible = objectType === 'customer' || objectType === 'product' || objectType === 'supplier';
  const visibleCustomKeys = new Set<string>();
  const allCustomKeys = new Set<string>();
  let visibleDerivedFns: DerivedFunctionRecord[] = [];
  let allDerivedKeys = new Set<string>();

  if (extensible) {
    const [visibleDefs, allDefs, derivedRes] = await Promise.all([
      listPropertyDefs(d1, principal.company_id, principal.role, objectType as ExtensibleObjectType),
      listPropertyDefs(d1, principal.company_id, 'owner', objectType as ExtensibleObjectType),
      listDerivedFunctions(d1, principal.company_id, principal.role, objectType as ExtensibleObjectType),
    ]);
    for (const d of visibleDefs.visible) visibleCustomKeys.add(d.key);
    for (const d of allDefs.visible) allCustomKeys.add(d.key);
    visibleDerivedFns = derivedRes.visible;
    allDerivedKeys = derivedRes.allKeysByType[objectType as ExtensibleObjectType];
  }
  const visibleDerivedKeys = new Set(visibleDerivedFns.map((f) => f.key));

  const referencedFields = [
    ...input.filters.map((f) => f.field),
    ...(input.order_by ? [input.order_by.field] : []),
  ];
  for (const field of referencedFields) {
    if (field.startsWith('custom.')) {
      const key = field.slice('custom.'.length);
      if (allCustomKeys.has(key) && !visibleCustomKeys.has(key)) {
        return {
          ok: false,
          status: 403,
          error: `Forbidden: cannot filter or sort on restricted custom property "${field}"`,
        };
      }
    } else if (field.startsWith('derived.')) {
      const key = field.slice('derived.'.length);
      if (allDerivedKeys.has(key) && !visibleDerivedKeys.has(key)) {
        return {
          ok: false,
          status: 403,
          error: `Forbidden: cannot filter or sort on restricted derived function "${field}"`,
        };
      }
    } else if (isHiddenBuiltInField(principal.role, field)) {
      return {
        ok: false,
        status: 403,
        error: `Forbidden: cannot filter or sort on restricted field "${field}"`,
      };
    }
  }

  const db = drizzle(d1);
  let items: QueryResultItem[] = [];

  if (objectType === 'customer') {
    const conds = [eq(crmCustomers.companyId, rowFilter.company_id)];
    if (rowFilter.rep_code) conds.push(eq(crmCustomers.repCode, rowFilter.rep_code));
    const rows = await db
      .select()
      .from(crmCustomers)
      .where(and(...conds))
      .orderBy(desc(crmCustomers.updatedAt));

    items = rows.map((r) => {
      const props: Record<string, unknown> = {
        id: r.id,
        name: r.name,
        postcode: r.postcode,
        terms_days: r.termsDays,
        rep_code: r.repCode,
        dispute_paused: r.disputePaused,
        source_system: r.sourceSystem,
        updated_at: r.updatedAt,
      };
      if (!policy.hiddenFields.includes('credit_limit')) {
        props.credit_limit = penceToGbp(r.creditLimitPence);
        props.credit_limit_gbp = Number((r.creditLimitPence / 100).toFixed(2));
      }
      return { id: r.id, object_type: 'customer', properties: props };
    });
  } else if (objectType === 'product') {
    const rows = await db
      .select()
      .from(crmProducts)
      .where(eq(crmProducts.companyId, rowFilter.company_id))
      .orderBy(desc(crmProducts.updatedAt));

    items = rows.map((r) => {
      const marginPct =
        r.sellPricePence > 0
          ? Number((((r.sellPricePence - r.costPence) / r.sellPricePence) * 100).toFixed(1))
          : 0;
      const props: Record<string, unknown> = {
        id: r.id,
        sku: r.sku,
        description: r.description,
        category: r.category,
        sell_price: penceToGbp(r.sellPricePence),
        sell_price_gbp: Number((r.sellPricePence / 100).toFixed(2)),
        stock_qty: r.stockQty,
        reorder_point: r.reorderPoint,
        supplier_id: r.supplierId,
      };
      if (!policy.hiddenFields.includes('cost')) {
        props.cost = penceToGbp(r.costPence);
        props.cost_gbp = Number((r.costPence / 100).toFixed(2));
      }
      if (!policy.hiddenFields.includes('gross_margin_12m')) {
        props.gross_margin_12m = marginPct;
      }
      return { id: r.id, object_type: 'product', properties: props };
    });
  } else if (objectType === 'supplier') {
    const rows = await db
      .select()
      .from(crmSuppliers)
      .where(eq(crmSuppliers.companyId, rowFilter.company_id))
      .orderBy(desc(crmSuppliers.updatedAt));

    items = rows.map((r) => ({
      id: r.id,
      object_type: 'supplier',
      properties: {
        id: r.id,
        code: r.code,
        name: r.name,
        email: r.email,
        lead_time_days: r.leadTimeDays,
        source_system: r.sourceSystem,
      },
    }));
  } else if (objectType === 'invoice') {
    const custConds = [eq(crmCustomers.companyId, rowFilter.company_id)];
    if (rowFilter.rep_code) custConds.push(eq(crmCustomers.repCode, rowFilter.rep_code));
    const allowedCusts = await db
      .select({ id: crmCustomers.id, name: crmCustomers.name, repCode: crmCustomers.repCode })
      .from(crmCustomers)
      .where(and(...custConds));
    const custMap = new Map(allowedCusts.map((c) => [c.id, c]));

    const invRows =
      allowedCusts.length > 0
        ? await db
            .select()
            .from(crmInvoices)
            .where(
              and(
                eq(crmInvoices.companyId, rowFilter.company_id),
                inArray(crmInvoices.customerId, [...custMap.keys()]),
              ),
            )
            .orderBy(desc(crmInvoices.dueDate))
        : [];

    items = invRows.map((inv) => ({
      id: inv.id,
      object_type: 'invoice',
      properties: {
        id: inv.id,
        invoice_number: inv.invoiceNumber,
        customer_id: inv.customerId,
        customer_name: custMap.get(inv.customerId)?.name ?? null,
        rep_code: custMap.get(inv.customerId)?.repCode ?? null,
        invoice_date: inv.invoiceDate,
        due_date: inv.dueDate,
        amount: penceToGbp(inv.amountPence),
        amount_gbp: Number((inv.amountPence / 100).toFixed(2)),
        open_balance: penceToGbp(inv.openBalancePence),
        open_balance_gbp: Number((inv.openBalancePence / 100).toFixed(2)),
        status: inv.status,
      },
    }));
  } else {
    // action
    const allowedPlaybooks = [...policy.allowedPlaybooksRead];
    const conds = [
      eq(actions.companyId, rowFilter.company_id),
      inArray(actions.playbook, allowedPlaybooks),
    ];
    if (rowFilter.rep_code) conds.push(eq(actions.repCode, rowFilter.rep_code));
    const rows = await db
      .select()
      .from(actions)
      .where(and(...conds))
      .orderBy(desc(actions.impactPence), desc(actions.updatedAt));

    items = rows.map((a) => ({
      id: a.id,
      object_type: 'action',
      properties: {
        id: a.id,
        playbook: a.playbook,
        action_type: a.actionType,
        subject_type: a.subjectType,
        subject_id: a.subjectId,
        subject_name: a.subjectName,
        rep_code: a.repCode,
        title: a.title,
        impact: penceToGbp(a.impactPence),
        impact_gbp: Number((a.impactPence / 100).toFixed(2)),
        urgency: a.urgency,
        status: a.status,
        can_approve: canApprovePlaybook(principal.role, a.playbook),
        updated_at: a.updatedAt,
      },
    }));
  }

  // Attach visible custom properties before filtering so filters on `custom.<key>` work seamlessly
  if (extensible && (input.include_custom_properties || input.filters.some((f) => f.field.startsWith('custom.')))) {
    const valRows = await db
      .select()
      .from(ontologyPropertyValues)
      .where(
        and(
          eq(ontologyPropertyValues.companyId, principal.company_id),
          eq(ontologyPropertyValues.objectType, objectType as ExtensibleObjectType),
        ),
      );
    const byObj = new Map<string, Record<string, CustomPropertyScalar | null>>();
    for (const r of valRows) {
      if (!visibleCustomKeys.has(r.propertyKey)) continue;
      const bag = byObj.get(r.objectId) ?? {};
      bag[r.propertyKey] = safeParseScalar(r.valueJson);
      byObj.set(r.objectId, bag);
    }
    for (const item of items) {
      const bag: Record<string, CustomPropertyScalar | null> = {};
      const existing = byObj.get(item.id) ?? {};
      for (const k of visibleCustomKeys) {
        bag[k] = k in existing ? existing[k]! : null;
      }
      item.custom_properties = bag;
    }
  }

  // Evaluate visible company-defined derived functions on extensible objects before filtering/sorting
  if (extensible && visibleDerivedFns.length > 0) {
    const invSummaryByCust = new Map<string, { openPence: number; overduePence: number; openCount: number }>();
    const prodCountBySup = new Map<string, number>();

    if (objectType === 'customer' && items.length > 0) {
      const todayIso = new Date().toISOString().slice(0, 10);
      const invs = await db
        .select({
          customerId: crmInvoices.customerId,
          openBalancePence: crmInvoices.openBalancePence,
          dueDate: crmInvoices.dueDate,
          status: crmInvoices.status,
        })
        .from(crmInvoices)
        .where(eq(crmInvoices.companyId, principal.company_id));
      for (const inv of invs) {
        if ((inv.status === 'open' || inv.status === 'partial') && inv.openBalancePence > 0) {
          const prev = invSummaryByCust.get(inv.customerId) ?? {
            openPence: 0,
            overduePence: 0,
            openCount: 0,
          };
          prev.openPence += inv.openBalancePence;
          prev.openCount += 1;
          if (inv.dueDate < todayIso) prev.overduePence += inv.openBalancePence;
          invSummaryByCust.set(inv.customerId, prev);
        }
      }
    } else if (objectType === 'supplier' && items.length > 0) {
      const prods = await db
        .select({ supplierId: crmProducts.supplierId })
        .from(crmProducts)
        .where(eq(crmProducts.companyId, principal.company_id));
      for (const p of prods) {
        if (p.supplierId) {
          prodCountBySup.set(p.supplierId, (prodCountBySup.get(p.supplierId) ?? 0) + 1);
        }
      }
    }

    for (const item of items) {
      const scope: Record<string, number | boolean | null> = {};
      for (const [k, v] of Object.entries(item.properties)) {
        if (typeof v === 'number' || typeof v === 'boolean') scope[k] = v;
      }
      if (objectType === 'customer') {
        const s = invSummaryByCust.get(item.id) ?? { openPence: 0, overduePence: 0, openCount: 0 };
        scope.open_balance_gbp = Number((s.openPence / 100).toFixed(2));
        scope.overdue_balance_gbp = Number((s.overduePence / 100).toFixed(2));
        scope.open_invoices_count = s.openCount;
      } else if (objectType === 'product') {
        const sell = typeof scope.sell_price_gbp === 'number' ? scope.sell_price_gbp : null;
        const cost = typeof scope.cost_gbp === 'number' ? scope.cost_gbp : null;
        if (sell !== null && cost !== null) {
          scope.unit_profit_gbp = Number((sell - cost).toFixed(2));
        }
      } else if (objectType === 'supplier') {
        scope.products_count = prodCountBySup.get(item.id) ?? 0;
      }
      for (const [ck, cv] of Object.entries(item.custom_properties ?? {})) {
        if (typeof cv === 'number' || typeof cv === 'boolean') scope[`custom.${ck}`] = cv;
      }

      const evaluated = evaluateDerivedFunctionsForEntity(visibleDerivedFns, scope);
      const derivedBag: Record<string, number | null> = {};
      for (const ev of evaluated) derivedBag[ev.key] = ev.value;
      item.derived_values = derivedBag;
    }
  }

  // Apply structured filters
  const filtered = items.filter((item) =>
    input.filters.every((f) => matchesFilter(extractFieldValue(item, f.field), f.op, f.value)),
  );

  // Apply optional deterministic sorting
  if (input.order_by) {
    const { field, direction } = input.order_by;
    const mul = direction === 'asc' ? 1 : -1;
    filtered.sort((a, b) => {
      const av = extractFieldValue(a, field);
      const bv = extractFieldValue(b, field);
      if (av === bv) return 0;
      if (av === null || av === undefined) return 1;
      if (bv === null || bv === undefined) return -1;
      const an = Number(av);
      const bn = Number(bv);
      if (Number.isFinite(an) && Number.isFinite(bn)) return (an - bn) * mul;
      return String(av).localeCompare(String(bv)) * mul;
    });
  }

  const sliced = filtered.slice(0, input.limit);

  // Optionally attach 1-hop graph links (compiled + custom ontology_links)
  if (input.include_links && sliced.length > 0) {
    const ids = sliced.map((i) => i.id);
    const linksById = new Map<string, NonNullable<QueryResultItem['links']>>();
    const pushLink = (
      id: string,
      link: NonNullable<QueryResultItem['links']>[number],
    ) => {
      const arr = linksById.get(id) ?? [];
      arr.push(link);
      linksById.set(id, arr);
    };

    if (extensible) {
      const customEdges = await db
        .select()
        .from(ontologyLinks)
        .where(
          and(
            eq(ontologyLinks.companyId, principal.company_id),
            or(
              and(eq(ontologyLinks.fromType, objectType), inArray(ontologyLinks.fromId, ids)),
              and(eq(ontologyLinks.toType, objectType), inArray(ontologyLinks.toId, ids)),
            ),
          ),
        );
      for (const e of customEdges) {
        if (e.fromType === objectType && ids.includes(e.fromId) && canReadObjectType(principal.role, e.toType as OntologyObjectType)) {
          pushLink(e.fromId, {
            link_type: e.linkType,
            direction: 'out',
            target_type: e.toType,
            target_id: e.toId,
            kind: 'custom',
          });
        }
        if (e.toType === objectType && ids.includes(e.toId) && canReadObjectType(principal.role, e.fromType as OntologyObjectType)) {
          pushLink(e.toId, {
            link_type: e.linkType,
            direction: 'in',
            target_type: e.fromType,
            target_id: e.fromId,
            kind: 'custom',
          });
        }
      }
    }

    if (objectType === 'customer') {
      const [invs, acts] = await Promise.all([
        canReadObjectType(principal.role, 'invoice')
          ? db
              .select({ id: crmInvoices.id, customerId: crmInvoices.customerId })
              .from(crmInvoices)
              .where(
                and(
                  eq(crmInvoices.companyId, principal.company_id),
                  inArray(crmInvoices.customerId, ids),
                ),
              )
          : Promise.resolve([]),
        policy.allowedPlaybooksRead.length > 0
          ? db
              .select({ id: actions.id, subjectId: actions.subjectId })
              .from(actions)
              .where(
                and(
                  eq(actions.companyId, principal.company_id),
                  inArray(actions.subjectId, ids),
                  inArray(actions.playbook, [...policy.allowedPlaybooksRead]),
                ),
              )
          : Promise.resolve([]),
      ]);
      for (const inv of invs) {
        pushLink(inv.customerId, {
          link_type: 'BILLED_BY',
          direction: 'out',
          target_type: 'invoice',
          target_id: inv.id,
          kind: 'compiled',
        });
      }
      for (const act of acts) {
        pushLink(act.subjectId, {
          link_type: 'TRIGGERED_ACTION',
          direction: 'out',
          target_type: 'action',
          target_id: act.id,
          kind: 'compiled',
        });
      }
    } else if (objectType === 'product' && canReadObjectType(principal.role, 'supplier')) {
      for (const item of sliced) {
        const supId = item.properties.supplier_id;
        if (typeof supId === 'string' && supId) {
          pushLink(item.id, {
            link_type: 'SUPPLIED_BY',
            direction: 'out',
            target_type: 'supplier',
            target_id: supId,
            kind: 'compiled',
          });
        }
      }
    } else if (objectType === 'action') {
      for (const item of sliced) {
        const subId = item.properties.subject_id;
        const subType = item.properties.subject_type;
        if (typeof subId === 'string' && typeof subType === 'string') {
          pushLink(item.id, {
            link_type: 'TARGETS',
            direction: 'out',
            target_type: subType,
            target_id: subId,
            kind: 'compiled',
          });
        }
      }
    }

    for (const item of sliced) {
      item.links = linksById.get(item.id) ?? [];
    }
  }

  // Strip custom_properties if caller explicitly set include_custom_properties: false
  if (!input.include_custom_properties) {
    for (const item of sliced) {
      delete item.custom_properties;
    }
  }

  await writeAuditEvent(d1, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'ontology_query',
    resourceType: objectType,
    metadata: {
      filters_count: input.filters.length,
      include_links: input.include_links,
      total_matched: filtered.length,
      returned: sliced.length,
      ...(actorMeta?.apiKeyId ? { api_key_id: actorMeta.apiKeyId, api_key_name: actorMeta.apiKeyName } : {}),
    },
  });

  return {
    ok: true,
    data: {
      object_type: objectType,
      role: principal.role,
      row_scoped_to_rep: Boolean(rowFilter.rep_code),
      total_matched: filtered.length,
      returned: sliced.length,
      items: sliced,
      query_ms: Math.max(1, Date.now() - startedAt),
    },
  };
}

export async function executeGovernedOntologyAction(
  env: Env,
  principal: Principal,
  input: ExecuteOntologyActionInput,
  actorMeta?: { apiKeyId?: string; apiKeyName?: string },
): Promise<
  | { ok: true; status?: 200 | 201; data: Record<string, unknown> }
  | { ok: false; status: 400 | 403 | 404 | 409 | 429; error: string }
> {
  const db = drizzle(env.DB);
  const rowFilter = getRowFilter(principal);
  const viaMeta = actorMeta?.apiKeyId
    ? { via_api_key_id: actorMeta.apiKeyId, via_api_key_name: actorMeta.apiKeyName }
    : {};

  if (input.action_type === 'approve_action') {
    const conds = [eq(actions.companyId, rowFilter.company_id), eq(actions.id, input.action_id)];
    if (rowFilter.rep_code) conds.push(eq(actions.repCode, rowFilter.rep_code));
    const [existing] = await db
      .select()
      .from(actions)
      .where(and(...conds))
      .limit(1);
    if (!existing) return { ok: false, status: 404, error: 'Action not found' };

    if (!canApprovePlaybook(principal.role, existing.playbook)) {
      return {
        ok: false,
        status: 403,
        error: `Forbidden: role ${principal.role} cannot approve ${existing.playbook} actions`,
      };
    }
    if (existing.status !== 'open' && existing.status !== 'scheduled') {
      return { ok: false, status: 409, error: `Action is already ${existing.status}` };
    }

    const freeze = await getNativeDqFreezeState(env.DB, principal.company_id);
    if (freeze.frozen) {
      return {
        ok: false,
        status: 409,
        error: 'Action execution blocked: company DQ circuit breaker is frozen',
      };
    }

    const storedDraft = EmailDraftSchema.parse(JSON.parse(existing.draftJson));
    const finalDraft = input.draft ? EmailDraftSchema.parse(input.draft) : storedDraft;

    if (input.dry_run) {
      return {
        ok: true,
        data: {
          dry_run: true,
          eligible: true,
          action_type: 'approve_action',
          action_id: existing.id,
          playbook: existing.playbook,
          subject_name: existing.subjectName,
          impact: penceToGbp(existing.impactPence),
          recipient: finalDraft.to,
        },
      };
    }

    const previousStatus: 'open' | 'scheduled' = existing.status;
    const claimed = await claimActionForSend(
      env.DB,
      principal.company_id,
      existing.id,
      ['open', 'scheduled'],
      new Date().toISOString(),
    );
    if (!claimed) {
      return { ok: false, status: 409, error: 'Action was already claimed by another request' };
    }

    const decisionId = randomId('dec');
    let delivery;
    try {
      delivery = await sendApprovedEmail(env, principal.company_id, finalDraft, {
        actionId: existing.id,
        decisionId,
        attemptNumber: Number(existing.retryCount ?? 0) + 1,
      });
    } catch (err) {
      await releaseClaimedAction(
        env.DB,
        principal.company_id,
        existing.id,
        previousStatus,
        new Date().toISOString(),
      );
      if (err instanceof DailySendLimitError) {
        return { ok: false, status: 429, error: err.message };
      }
      throw err;
    }

    const now = new Date().toISOString();
    const editDelta = computeDecisionEditDelta({ originalDraft: storedDraft, finalDraft, nowIso: now });
    const noteText =
      input.note ??
      (actorMeta?.apiKeyName ? `Executed via Ontology API key "${actorMeta.apiKeyName}"` : null);

    await db.insert(actionDecisions).values({
      id: decisionId,
      companyId: principal.company_id,
      actionId: existing.id,
      userId: principal.user_id,
      decision: 'approve',
      editedDraftJson: JSON.stringify(finalDraft),
      editDeltaJson: JSON.stringify(editDelta),
      note: noteText,
      emailMessageId: delivery.message_id,
      deliveryMode: delivery.delivery_mode,
      createdAt: now,
    });

    await db
      .update(actions)
      .set({ status: 'done', draftJson: JSON.stringify(finalDraft), updatedAt: now })
      .where(and(eq(actions.companyId, principal.company_id), eq(actions.id, existing.id)));

    await writeAuditEvent(env.DB, {
      companyId: principal.company_id,
      userId: principal.user_id,
      role: principal.role,
      eventType: 'ontology_action_executed',
      resourceType: 'action',
      resourceId: existing.id,
      metadata: {
        action_type: 'approve_action',
        playbook: existing.playbook,
        decision_id: decisionId,
        delivery_mode: delivery.delivery_mode,
        ...viaMeta,
      },
    });

    return {
      ok: true,
      data: {
        dry_run: false,
        executed: true,
        action_type: 'approve_action',
        action_id: existing.id,
        status: 'done',
        decision_id: decisionId,
        delivery,
      },
    };
  }

  if (input.action_type === 'dismiss_action') {
    const conds = [eq(actions.companyId, rowFilter.company_id), eq(actions.id, input.action_id)];
    if (rowFilter.rep_code) conds.push(eq(actions.repCode, rowFilter.rep_code));
    const [existing] = await db
      .select()
      .from(actions)
      .where(and(...conds))
      .limit(1);
    if (!existing) return { ok: false, status: 404, error: 'Action not found' };

    if (!canApprovePlaybook(principal.role, existing.playbook)) {
      return {
        ok: false,
        status: 403,
        error: `Forbidden: role ${principal.role} cannot dismiss ${existing.playbook} actions`,
      };
    }
    if (existing.status === 'done' || existing.status === 'resolved') {
      return { ok: false, status: 409, error: `Cannot dismiss action in status ${existing.status}` };
    }
    if (input.dry_run) {
      return {
        ok: true,
        data: {
          dry_run: true,
          eligible: true,
          action_type: 'dismiss_action',
          action_id: existing.id,
          current_status: existing.status,
        },
      };
    }

    const now = new Date().toISOString();
    const decisionId = randomId('dec');
    const delta = computeDecisionEditDelta({ dismissReason: input.reason, nowIso: now });
    await db.insert(actionDecisions).values({
      id: decisionId,
      companyId: principal.company_id,
      actionId: existing.id,
      userId: principal.user_id,
      decision: 'dismiss',
      editedDraftJson: null,
      editDeltaJson: JSON.stringify(delta),
      note: input.reason,
      emailMessageId: null,
      deliveryMode: null,
      createdAt: now,
    });
    await db
      .update(actions)
      .set({ status: 'dismissed', updatedAt: now })
      .where(and(eq(actions.companyId, principal.company_id), eq(actions.id, existing.id)));

    await writeAuditEvent(env.DB, {
      companyId: principal.company_id,
      userId: principal.user_id,
      role: principal.role,
      eventType: 'ontology_action_executed',
      resourceType: 'action',
      resourceId: existing.id,
      metadata: { action_type: 'dismiss_action', reason: input.reason, decision_id: decisionId, ...viaMeta },
    });

    return {
      ok: true,
      data: {
        dry_run: false,
        executed: true,
        action_type: 'dismiss_action',
        action_id: existing.id,
        status: 'dismissed',
        decision_id: decisionId,
      },
    };
  }

  if (input.action_type === 'set_dispute_pause') {
    if (!canReadObjectType(principal.role, 'customer')) {
      return { ok: false, status: 403, error: 'Forbidden: cannot modify customer dispute status' };
    }
    const conds = [
      eq(crmCustomers.companyId, rowFilter.company_id),
      eq(crmCustomers.id, input.customer_id),
    ];
    if (rowFilter.rep_code) conds.push(eq(crmCustomers.repCode, rowFilter.rep_code));
    const [cust] = await db
      .select()
      .from(crmCustomers)
      .where(and(...conds))
      .limit(1);
    if (!cust) return { ok: false, status: 404, error: 'Customer not found' };

    if (input.dry_run) {
      return {
        ok: true,
        data: {
          dry_run: true,
          eligible: true,
          action_type: 'set_dispute_pause',
          customer_id: cust.id,
          customer_name: cust.name,
          before: cust.disputePaused,
          after: input.dispute_paused,
        },
      };
    }

    const now = new Date().toISOString();
    await db
      .update(crmCustomers)
      .set({
        disputePaused: input.dispute_paused,
        disputeReason: input.dispute_paused ? (input.reason ?? 'Paused via Ontology API') : null,
        updatedAt: now,
      })
      .where(and(eq(crmCustomers.companyId, principal.company_id), eq(crmCustomers.id, cust.id)));

    await writeAuditEvent(env.DB, {
      companyId: principal.company_id,
      userId: principal.user_id,
      role: principal.role,
      eventType: 'ontology_action_executed',
      resourceType: 'customer',
      resourceId: cust.id,
      metadata: {
        action_type: 'set_dispute_pause',
        dispute_paused: input.dispute_paused,
        reason: input.reason ?? null,
        ...viaMeta,
      },
    });

    return {
      ok: true,
      data: {
        dry_run: false,
        executed: true,
        action_type: 'set_dispute_pause',
        customer_id: cust.id,
        dispute_paused: input.dispute_paused,
        updated_at: now,
      },
    };
  }

  if (input.action_type === 'set_custom_property') {
    if (input.dry_run) {
      return {
        ok: true,
        data: {
          dry_run: true,
          eligible: true,
          action_type: 'set_custom_property',
          object_type: input.object_type,
          object_id: input.object_id,
          key: input.key,
          proposed_value: input.value,
        },
      };
    }
    const res = await setEntityCustomProperty(
      env.DB,
      principal,
      input.object_type,
      input.object_id,
      input.key,
      input.value,
    );
    if (!res.ok) return res;
    return {
      ok: true,
      data: {
        dry_run: false,
        executed: true,
        action_type: 'set_custom_property',
        object_type: input.object_type,
        object_id: input.object_id,
        key: res.key,
        value: res.value,
        updated_at: res.updated_at,
      },
    };
  }

  // create_task
  let customerName: string | null = null;
  let assignedRep = principal.rep_code ?? 'HOUSE';
  if (input.customer_id) {
    const conds = [
      eq(crmCustomers.companyId, rowFilter.company_id),
      eq(crmCustomers.id, input.customer_id),
    ];
    if (rowFilter.rep_code) conds.push(eq(crmCustomers.repCode, rowFilter.rep_code));
    const [cust] = await db
      .select({ id: crmCustomers.id, name: crmCustomers.name, repCode: crmCustomers.repCode })
      .from(crmCustomers)
      .where(and(...conds))
      .limit(1);
    if (!cust) return { ok: false, status: 404, error: 'Customer not found' };
    customerName = cust.name;
    assignedRep = cust.repCode;
  }

  if (input.dry_run) {
    return {
      ok: true,
      data: {
        dry_run: true,
        eligible: true,
        action_type: 'create_task',
        title: input.title,
        customer_id: input.customer_id ?? null,
        customer_name: customerName,
      },
    };
  }

  const taskId = randomId('tsk');
  const now = new Date().toISOString();
  await db.insert(crmTasks).values({
    id: taskId,
    companyId: principal.company_id,
    customerId: input.customer_id ?? null,
    customerName,
    assignedRepCode: assignedRep,
    title: input.title,
    dueDate: input.due_date ?? null,
    status: 'open',
    createdBy: principal.user_id,
    createdAt: now,
    completedAt: null,
  });

  await writeAuditEvent(env.DB, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'ontology_action_executed',
    resourceType: 'task',
    resourceId: taskId,
    metadata: {
      action_type: 'create_task',
      customer_id: input.customer_id ?? null,
      title: input.title,
      ...viaMeta,
    },
  });

  return {
    ok: true,
    status: 201,
    data: {
      dry_run: false,
      executed: true,
      action_type: 'create_task',
      task_id: taskId,
      title: input.title,
      customer_id: input.customer_id ?? null,
      customer_name: customerName,
      created_at: now,
    },
  };
}

/**
 * Generates a machine-readable, role-scoped Ontology & Action Manifest for AI Agents,
 * MCP servers, and SDK clients.
 */
export async function buildOntologyManifest(envOrD1: Env | D1Database, principal: Principal) {
  const env: Env = 'DB' in envOrD1 ? envOrD1 : { DB: envOrD1 };
  const store = createOntologyGraphStore(env);
  const graph = await store.getSchemaGraph(principal);
  const policy = ROLE_POLICIES[principal.role];

  return {
    schema_version: 'yastr.ontology.v1',
    storage_engine: graph.storage_engine,
    graph_capabilities: graph.graph_capabilities,
    auth: {
      header: 'Authorization: Bearer yst_<key>',
      scopes: {
        read: 'ontology:read',
        execute: 'ontology:execute',
      },
      role: principal.role,
      row_scoped_to_rep: graph.row_scoped_to_rep,
    },
    endpoints: {
      manifest: 'GET /api/v1/ontology/manifest',
      schema_graph: 'GET /api/v1/ontology/graph',
      traverse: 'GET /api/v1/ontology/traverse/:type/:id?hops=1..4',
      graph_path: 'POST /api/v1/ontology/graph/path',
      graph_cypher: 'POST /api/v1/ontology/graph/cypher',
      query: 'POST /api/v1/ontology/query',
      execute_action: 'POST /api/v1/ontology/actions/execute',
    },
    objects: graph.nodes.map((n) => ({
      type: n.type,
      label: n.label,
      domain: n.domain,
      live_count: n.count,
      queryable: ['customer', 'product', 'supplier', 'invoice', 'action'].includes(n.type),
      traversable: n.traversable,
      visible_fields: n.visible_fields,
      custom_properties: n.custom_properties.map((cp) => ({
        key: cp.key,
        filter_field: `custom.${cp.key}`,
        template_var: cp.template_var,
        value_type: cp.value_type,
        enum_options: cp.enum_options,
      })),
      custom_derived_functions: n.custom_derived_functions.map((df) => ({
        key: df.key,
        label: df.label,
        expression: df.expression,
        output_unit: df.output_unit,
        filter_field: df.filter_field,
        template_var: df.template_var,
      })),
      derived_functions: n.derived_functions,
    })),
    relations: graph.edges.map((e) => ({
      from: e.from,
      to: e.to,
      link_type: e.link_type,
      cardinality: e.cardinality,
    })),
    executable_actions: [
      {
        action_type: 'approve_action',
        description: 'Approve and dispatch an open or scheduled playbook action (respects DQ freeze & daily email cap).',
        allowed_playbooks: [...policy.allowedPlaybooksApprove],
        required_params: ['action_id'],
        optional_params: ['note', 'draft', 'dry_run'],
      },
      {
        action_type: 'dismiss_action',
        description: 'Dismiss an open playbook action with an audited rationale.',
        allowed_playbooks: [...policy.allowedPlaybooksApprove],
        required_params: ['action_id', 'reason'],
        optional_params: ['dry_run'],
      },
      {
        action_type: 'set_dispute_pause',
        description: 'Pause or resume automated chasing for a customer account.',
        required_params: ['customer_id', 'dispute_paused'],
        optional_params: ['reason', 'dry_run'],
      },
      {
        action_type: 'set_custom_property',
        description: 'Set or clear a strictly typed custom property on a customer, product, or supplier.',
        required_params: ['object_type', 'object_id', 'key', 'value'],
        optional_params: ['dry_run'],
      },
      {
        action_type: 'create_task',
        description: 'Create a follow-up operational task optionally linked to a customer.',
        required_params: ['title'],
        optional_params: ['customer_id', 'due_date', 'dry_run'],
      },
    ],
  };
}
