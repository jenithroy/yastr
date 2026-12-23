import { and, desc, eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { Hono } from 'hono';
import { z } from 'zod';
import {
  addDaysIso,
  assessPaymentDrift,
  AutonomyTierSchema,
  canAccessOps,
  canReadObjectType,
  canReadPlaybook,
  computeCustomerMetrics,
  getRowFilter,
  IsoDateSchema,
  penceToGbp,
  PlaybookNameSchema,
  type PlaybookName,
} from '@yastr/ontology';
import {
  actionOutcomes,
  actions,
  companies,
  crmContacts,
  crmCustomers,
  crmInvoices,
  crmOrders,
  crmPayments,
  crmProducts,
  crmSuppliers,
  crmTasks,
  notes,
  pipelineRuns,
  users,
} from '../db/schema.js';
import type { AppContextEnv } from '../env.js';
import { randomId, sha256Hex } from '../lib/crypto.js';
import { writeAuditEvent } from '../middleware/audit.js';
import { requireAuth } from '../middleware/auth.js';
import { getPrincipal, sendGovernedJson } from '../middleware/policy.js';
import { runBoundedAutopilot } from '../services/autonomy-engine.js';
import { seedSampleCompanyLedger } from '../services/demo-seeder.js';
import {
  loadCustomerLedgers,
  pointDaysBefore,
} from '../services/customer-history.js';
import { engineGetObjectProfile, engineListObjects } from '../services/engine-client.js';
import { runGatedNativeCompile, summarizeDqGates } from '../services/gated-compile.js';
import {
  compileNativePlaybooks,
  CreditBreachRuleConfigSchema,
  DormantRuleConfigSchema,
  formatGbp,
  formatRuleVersion,
  getEffectivePlaybookRules,
  MarginErosionRuleConfigSchema,
  nativeOverdueActionId,
  OverdueRuleConfigSchema,
  resolveNativeOrderOutcome,
  resolveNativePaymentOutcome,
  StockoutRuleConfigSchema,
  upsertPlaybookRule,
} from '../services/native-compiler.js';
import {
  analyzeAndProposeRulePrs,
  listRulePrs,
  listRuleVersions,
  promoteRulePr,
  rejectRulePr,
  rollbackPlaybookRule,
} from '../services/rule-pr-engine.js';

const RulePrDecisionSchema = z.object({
  note: z.string().trim().max(400).optional(),
});

const RuleRollbackSchema = z.object({
  target_version: z.number().int().min(1),
});

const ImportCustomerRowSchema = z.object({
  name: z.string().trim().min(1).max(160),
  postcode: z.string().trim().max(24).optional().default(''),
  terms_days: z.number().int().min(0).max(365).optional().default(30),
  credit_limit_gbp: z.number().min(0).max(10_000_000).optional().default(0),
  rep_code: z.string().trim().min(1).max(32).optional(),
  contact_person: z.string().trim().max(120).optional(),
  contact_email: z.string().trim().email().max(254).optional(),
  contact_phone: z.string().trim().max(40).optional(),
});

const ImportCustomersBatchSchema = z.object({
  rows: z.array(ImportCustomerRowSchema).min(1).max(500),
});

const ImportInvoiceRowSchema = z.object({
  customer_name: z.string().trim().min(1).max(160),
  invoice_number: z.string().trim().min(1).max(64),
  invoice_date: IsoDateSchema,
  due_date: IsoDateSchema,
  amount_gbp: z.number().positive().max(10_000_000),
  open_balance_gbp: z.number().min(0).max(10_000_000).optional(),
  contact_email: z.string().trim().email().max(254).optional(),
  rep_code: z.string().trim().min(1).max(32).optional(),
});

const ImportInvoicesBatchSchema = z.object({
  rows: z.array(ImportInvoiceRowSchema).min(1).max(500),
  auto_create_customers: z.boolean().optional().default(true),
  as_of_date: IsoDateSchema.optional(),
});

const CompileNativeSchema = z.object({
  as_of_date: IsoDateSchema.optional(),
  dry_run: z.boolean().optional(),
});

const UpdatePlaybookRuleSchema = z
  .object({
    enabled: z.boolean().optional(),
    config: z.record(z.unknown()).optional(),
    subject_template: z.string().trim().min(1).max(240).optional(),
    body_template: z.string().trim().min(1).max(4000).optional(),
    autonomy_tier: AutonomyTierSchema.optional(),
    max_auto_impact_pence: z.number().int().min(100).max(50_000_000).optional(),
    max_auto_daily: z.number().int().min(1).max(500).optional(),
  })
  .refine(
    (d) =>
      d.enabled !== undefined ||
      d.config !== undefined ||
      d.subject_template !== undefined ||
      d.body_template !== undefined ||
      d.autonomy_tier !== undefined ||
      d.max_auto_impact_pence !== undefined ||
      d.max_auto_daily !== undefined,
    { message: 'At least one field to update is required' },
  );

const AutopilotToggleSchema = z.object({
  autopilot_paused: z.boolean(),
});

const CreateSupplierSchema = z.object({
  code: z.string().trim().min(1).max(40),
  name: z.string().trim().min(1).max(160),
  email: z.string().trim().email().max(254).nullable().optional(),
  lead_time_days: z.number().int().min(0).max(365).default(7),
});

const CreateProductSchema = z.object({
  sku: z.string().trim().min(1).max(64),
  description: z.string().trim().min(1).max(240),
  category: z.string().trim().max(80).default(''),
  sell_price_gbp: z.number().positive().max(1_000_000),
  cost_gbp: z.number().min(0).max(1_000_000),
  stock_qty: z.number().int().min(0).max(1_000_000).default(0),
  reorder_point: z.number().int().min(0).max(1_000_000).default(10),
  supplier_id: z.string().trim().min(1).max(80).nullable().optional(),
});

const UpdateProductSchema = z
  .object({
    description: z.string().trim().min(1).max(240).optional(),
    category: z.string().trim().max(80).optional(),
    sell_price_gbp: z.number().positive().max(1_000_000).optional(),
    cost_gbp: z.number().min(0).max(1_000_000).optional(),
    stock_qty: z.number().int().min(0).max(1_000_000).optional(),
    reorder_point: z.number().int().min(0).max(1_000_000).optional(),
    supplier_id: z.string().trim().min(1).max(80).nullable().optional(),
  })
  .refine((d) => Object.values(d).some((v) => v !== undefined), {
    message: 'At least one field to update is required',
  });

const CreateAccountSchema = z.object({
  name: z.string().trim().min(1).max(160),
  postcode: z.string().trim().max(24).default(''),
  terms_days: z.number().int().min(0).max(365).default(30),
  credit_limit_gbp: z.number().min(0).max(10_000_000).default(0),
  max_discount: z.number().int().min(0).max(100).default(0),
  rep_code: z.string().trim().min(1).max(32).optional(),
  contact_person: z.string().trim().max(120).optional(),
  contact_email: z.string().trim().email().max(254).optional(),
  contact_phone: z.string().trim().max(40).optional(),
});

const DisputeToggleSchema = z.object({
  dispute_paused: z.boolean(),
  dispute_reason: z.string().trim().max(300).nullable().optional(),
  customer_name: z.string().trim().max(160).optional(),
  rep_code: z.string().trim().max(32).optional(),
});

const CreateContactSchema = z.object({
  person: z.string().trim().min(1).max(120),
  email: z.string().trim().email().max(254),
  phone: z.string().trim().max(40).nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
  is_primary: z.boolean().default(false),
});

const CreateOrderSchema = z.object({
  order_number: z.string().trim().min(1).max(64).optional(),
  order_date: IsoDateSchema,
  total_gbp: z.number().positive().max(10_000_000),
  status: z.enum(['draft', 'confirmed', 'fulfilled', 'cancelled']).default('confirmed'),
  notes: z.string().trim().max(500).nullable().optional(),
});

const CreateInvoiceSchema = z.object({
  invoice_number: z.string().trim().min(1).max(64).optional(),
  order_id: z.string().trim().max(64).nullable().optional(),
  invoice_date: IsoDateSchema,
  due_date: IsoDateSchema,
  amount_gbp: z.number().positive().max(10_000_000),
});

const RecordPaymentSchema = z.object({
  payment_date: IsoDateSchema,
  amount_gbp: z.number().positive().max(10_000_000),
  reference: z.string().trim().max(120).nullable().optional(),
});

const CreateTaskSchema = z.object({
  customer_id: z.string().trim().min(1).max(80).nullable().optional(),
  customer_name: z.string().trim().min(1).max(160).nullable().optional(),
  assigned_rep_code: z.string().trim().min(1).max(32).optional(),
  title: z.string().trim().min(1).max(240),
  due_date: IsoDateSchema.nullable().optional(),
});

const UpdateTaskSchema = z.object({
  status: z.enum(['open', 'done']),
});

function gbpToPence(amountGbp: number): number {
  return Math.round(amountGbp * 100);
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

async function getLatestSucceededRunId(db: ReturnType<typeof drizzle>, companyId: string): Promise<string | null> {
  const [latest] = await db
    .select({ id: pipelineRuns.id })
    .from(pipelineRuns)
    .where(and(eq(pipelineRuns.companyId, companyId), eq(pipelineRuns.status, 'succeeded')))
    .orderBy(desc(pipelineRuns.startedAt))
    .limit(1);
  return latest?.id ?? null;
}

export const crmRoutes = new Hono<AppContextEnv>();

/**
 * GET /api/v1/crm/accounts
 * Unified customer directory merging native D1 accounts + synced ontology accounts.
 */
crmRoutes.get('/crm/accounts', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canReadObjectType(principal.role, 'customer')) {
    return c.json({ error: `Forbidden: role ${principal.role} cannot access accounts` }, 403);
  }

  const search = c.req.query('search')?.trim().toLowerCase() ?? '';
  const rowFilter = getRowFilter(principal);
  const db = drizzle(c.env.DB);

  const custConditions = [eq(crmCustomers.companyId, rowFilter.company_id)];
  if (rowFilter.rep_code) {
    custConditions.push(eq(crmCustomers.repCode, rowFilter.rep_code));
  }

  const [nativeCustomers, nativeInvoices, openTasks, latestRunId] = await Promise.all([
    db.select().from(crmCustomers).where(and(...custConditions)).orderBy(desc(crmCustomers.updatedAt)),
    db.select().from(crmInvoices).where(eq(crmInvoices.companyId, rowFilter.company_id)),
    db
      .select()
      .from(crmTasks)
      .where(and(eq(crmTasks.companyId, rowFilter.company_id), eq(crmTasks.status, 'open'))),
    getLatestSucceededRunId(db, rowFilter.company_id),
  ]);

  let syncedCustomers: Record<string, unknown>[] = [];
  if (latestRunId) {
    syncedCustomers = await engineListObjects(c.env, {
      company_id: rowFilter.company_id,
      run_id: latestRunId,
      type: 'customer',
      rep_code: rowFilter.rep_code,
      search: search || undefined,
      limit: 200,
    }).catch(() => []);
  }

  const today = todayIso();
  const invStats = new Map<string, { openPence: number; overdueCount: number }>();
  for (const inv of nativeInvoices) {
    if (inv.status === 'void' || inv.openBalancePence <= 0) continue;
    const prev = invStats.get(inv.customerId) ?? { openPence: 0, overdueCount: 0 };
    prev.openPence += inv.openBalancePence;
    if (inv.dueDate < today) prev.overdueCount += 1;
    invStats.set(inv.customerId, prev);
  }

  const taskCounts = new Map<string, number>();
  for (const t of openTasks) {
    if (!t.customerId) continue;
    taskCounts.set(t.customerId, (taskCounts.get(t.customerId) ?? 0) + 1);
  }

  const merged = new Map<string, Record<string, unknown>>();

  for (const sc of syncedCustomers) {
    const id = String(sc.id ?? '');
    if (!id) continue;
    const stats = invStats.get(id) ?? { openPence: 0, overdueCount: 0 };
    merged.set(id, {
      id,
      name: String(sc.name ?? id),
      postcode: String(sc.postcode ?? ''),
      terms_days: Number(sc.terms_days ?? 30),
      credit_limit: sc.credit_limit,
      max_discount: Number(sc.max_discount ?? 0),
      rep_code: String(sc.rep_code ?? 'HOUSE'),
      source_system: 'erp_sync',
      dispute_paused: false,
      dispute_reason: null,
      native_open_balance: penceToGbp(stats.openPence),
      native_overdue_count: stats.overdueCount,
      open_tasks_count: taskCounts.get(id) ?? 0,
      metrics: sc.metrics ?? null,
    });
  }

  for (const nc of nativeCustomers) {
    if (search && !`${nc.name} ${nc.postcode} ${nc.repCode}`.toLowerCase().includes(search)) {
      continue;
    }
    const existing = merged.get(nc.id);
    const stats = invStats.get(nc.id) ?? { openPence: 0, overdueCount: 0 };
    if (existing) {
      existing.dispute_paused = nc.disputePaused;
      existing.dispute_reason = nc.disputeReason;
      existing.native_open_balance = penceToGbp(stats.openPence);
      existing.native_overdue_count = stats.overdueCount;
      existing.open_tasks_count = taskCounts.get(nc.id) ?? 0;
    } else {
      merged.set(nc.id, {
        id: nc.id,
        name: nc.name,
        postcode: nc.postcode,
        terms_days: nc.termsDays,
        credit_limit: penceToGbp(nc.creditLimitPence),
        max_discount: nc.maxDiscount,
        rep_code: nc.repCode,
        source_system: nc.sourceSystem,
        dispute_paused: nc.disputePaused,
        dispute_reason: nc.disputeReason,
        native_open_balance: penceToGbp(stats.openPence),
        native_overdue_count: stats.overdueCount,
        open_tasks_count: taskCounts.get(nc.id) ?? 0,
        metrics: null,
      });
    }
  }

  return sendGovernedJson(c, {
    items: Array.from(merged.values()),
  });
});

/**
 * POST /api/v1/crm/accounts
 * Creates a native customer (source_system = 'yastr') and optional primary contact.
 */
crmRoutes.post('/crm/accounts', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canReadObjectType(principal.role, 'customer')) {
    return c.json({ error: `Forbidden: role ${principal.role} cannot create accounts` }, 403);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = CreateAccountSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid account payload', details: parsed.error.flatten() }, 400);
  }

  const rowFilter = getRowFilter(principal);
  const assignedRep = rowFilter.rep_code ?? parsed.data.rep_code ?? 'HOUSE';
  const now = new Date().toISOString();
  const id = randomId('cust');
  const db = drizzle(c.env.DB);

  await db.insert(crmCustomers).values({
    id,
    companyId: principal.company_id,
    name: parsed.data.name,
    postcode: parsed.data.postcode,
    termsDays: parsed.data.terms_days,
    creditLimitPence: gbpToPence(parsed.data.credit_limit_gbp),
    maxDiscount: parsed.data.max_discount,
    repCode: assignedRep,
    sourceSystem: 'yastr',
    disputePaused: false,
    disputeReason: null,
    createdAt: now,
    updatedAt: now,
  });

  if (parsed.data.contact_person && parsed.data.contact_email) {
    await db.insert(crmContacts).values({
      id: randomId('cnt'),
      companyId: principal.company_id,
      customerId: id,
      person: parsed.data.contact_person,
      email: parsed.data.contact_email.toLowerCase(),
      phone: parsed.data.contact_phone ?? null,
      notes: null,
      isPrimary: true,
      createdAt: now,
    });
  }

  await writeAuditEvent(c.env.DB, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'crm_create_account',
    resourceType: 'customer',
    resourceId: id,
    metadata: { name: parsed.data.name, rep_code: assignedRep },
  });

  return sendGovernedJson(
    c,
    {
      id,
      name: parsed.data.name,
      postcode: parsed.data.postcode,
      terms_days: parsed.data.terms_days,
      credit_limit: penceToGbp(gbpToPence(parsed.data.credit_limit_gbp)),
      max_discount: parsed.data.max_discount,
      rep_code: assignedRep,
      source_system: 'yastr',
      dispute_paused: false,
      dispute_reason: null,
    },
    201,
  );
});

/**
 * GET /api/v1/crm/accounts/:id
 * Unified Account Detail merging native CRM/ledger records + synced ERP profile.
 */
crmRoutes.get('/crm/accounts/:id', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canReadObjectType(principal.role, 'customer')) {
    return c.json({ error: `Forbidden: role ${principal.role} cannot access account details` }, 403);
  }

  const customerId = c.req.param('id');
  const rowFilter = getRowFilter(principal);
  const db = drizzle(c.env.DB);

  const [nativeCustomerRows, latestRunId] = await Promise.all([
    db
      .select()
      .from(crmCustomers)
      .where(and(eq(crmCustomers.companyId, rowFilter.company_id), eq(crmCustomers.id, customerId)))
      .limit(1),
    getLatestSucceededRunId(db, rowFilter.company_id),
  ]);

  const nativeCustomer = nativeCustomerRows[0] ?? null;
  if (nativeCustomer && rowFilter.rep_code && nativeCustomer.repCode !== rowFilter.rep_code) {
    return c.json({ error: 'Account not found' }, 404);
  }

  let syncedProfile: Record<string, unknown> | null = null;
  if (latestRunId) {
    syncedProfile = await engineGetObjectProfile(c.env, {
      company_id: rowFilter.company_id,
      run_id: latestRunId,
      type: 'customer',
      id: customerId,
      rep_code: rowFilter.rep_code,
    }).catch(() => null);
  }

  if (!nativeCustomer && !syncedProfile) {
    return c.json({ error: 'Account not found' }, 404);
  }

  const [contacts, orders, invoices, payments, tasks, noteRows, actionRows] = await Promise.all([
    db
      .select()
      .from(crmContacts)
      .where(and(eq(crmContacts.companyId, rowFilter.company_id), eq(crmContacts.customerId, customerId)))
      .orderBy(desc(crmContacts.isPrimary), desc(crmContacts.createdAt)),
    db
      .select()
      .from(crmOrders)
      .where(and(eq(crmOrders.companyId, rowFilter.company_id), eq(crmOrders.customerId, customerId)))
      .orderBy(desc(crmOrders.orderDate)),
    db
      .select()
      .from(crmInvoices)
      .where(and(eq(crmInvoices.companyId, rowFilter.company_id), eq(crmInvoices.customerId, customerId)))
      .orderBy(desc(crmInvoices.dueDate)),
    db
      .select()
      .from(crmPayments)
      .where(and(eq(crmPayments.companyId, rowFilter.company_id), eq(crmPayments.customerId, customerId)))
      .orderBy(desc(crmPayments.paymentDate)),
    db
      .select()
      .from(crmTasks)
      .where(and(eq(crmTasks.companyId, rowFilter.company_id), eq(crmTasks.customerId, customerId)))
      .orderBy(desc(crmTasks.createdAt)),
    db
      .select({
        id: notes.id,
        body: notes.body,
        createdAt: notes.createdAt,
        authorName: users.name,
      })
      .from(notes)
      .innerJoin(users, eq(notes.userId, users.id))
      .where(
        and(
          eq(notes.companyId, rowFilter.company_id),
          eq(notes.objectType, 'customer'),
          eq(notes.objectId, customerId),
        ),
      )
      .orderBy(desc(notes.createdAt)),
    db
      .select()
      .from(actions)
      .where(and(eq(actions.companyId, rowFilter.company_id), eq(actions.subjectId, customerId)))
      .orderBy(desc(actions.updatedAt)),
  ]);

  const syncedObj = (syncedProfile?.object ?? null) as Record<string, unknown> | null;
  const syncedLinked = (syncedProfile?.linked ?? null) as Record<string, unknown[]> | null;

  const account = {
    id: customerId,
    name: nativeCustomer?.name ?? String(syncedObj?.name ?? customerId),
    postcode: nativeCustomer?.postcode ?? String(syncedObj?.postcode ?? ''),
    terms_days: nativeCustomer?.termsDays ?? Number(syncedObj?.terms_days ?? 30),
    credit_limit:
      nativeCustomer && nativeCustomer.sourceSystem === 'yastr'
        ? penceToGbp(nativeCustomer.creditLimitPence)
        : syncedObj?.credit_limit ?? penceToGbp(0),
    max_discount: nativeCustomer?.maxDiscount ?? Number(syncedObj?.max_discount ?? 0),
    rep_code: nativeCustomer?.repCode ?? String(syncedObj?.rep_code ?? 'HOUSE'),
    source_system: syncedObj ? 'erp_sync' : nativeCustomer?.sourceSystem ?? 'yastr',
    dispute_paused: nativeCustomer?.disputePaused ?? false,
    dispute_reason: nativeCustomer?.disputeReason ?? null,
    metrics: syncedProfile?.metrics ?? null,
  };

  return sendGovernedJson(c, {
    account,
    contacts: [
      ...contacts.map((ct) => ({
        id: ct.id,
        person: ct.person,
        email: ct.email,
        phone: ct.phone,
        notes: ct.notes,
        is_primary: ct.isPrimary,
        source_system: 'yastr',
      })),
      ...((syncedLinked?.contacts ?? []) as Record<string, unknown>[]).map((ct) => ({
        ...ct,
        source_system: 'erp_sync',
      })),
    ],
    orders: [
      ...orders.map((o) => ({
        id: o.id,
        order_number: o.orderNumber,
        order_date: o.orderDate,
        total_amount: penceToGbp(o.totalPence),
        status: o.status,
        notes: o.notes,
        source_system: 'yastr',
      })),
      ...((syncedLinked?.orders ?? []) as Record<string, unknown>[]).map((o) => ({
        ...o,
        status: 'confirmed',
        source_system: 'erp_sync',
      })),
    ],
    invoices: [
      ...invoices.map((inv) => ({
        id: inv.id,
        invoice_number: inv.invoiceNumber,
        invoice_date: inv.invoiceDate,
        due_date: inv.dueDate,
        amount: penceToGbp(inv.amountPence),
        open_balance: penceToGbp(inv.openBalancePence),
        status: inv.status,
        source_system: 'yastr',
      })),
      ...((syncedLinked?.invoices ?? []) as Record<string, unknown>[]).map((inv) => ({
        ...inv,
        status: Number((inv.open_balance as { amount?: number } | undefined)?.amount ?? 0) > 0 ? 'open' : 'paid',
        source_system: 'erp_sync',
      })),
    ],
    payments: [
      ...payments.map((p) => ({
        id: p.id,
        invoice_id: p.invoiceId,
        payment_date: p.paymentDate,
        amount: penceToGbp(p.amountPence),
        reference: p.reference,
        source_system: 'yastr',
      })),
      ...((syncedLinked?.payments ?? []) as Record<string, unknown>[]).map((p) => ({
        ...p,
        source_system: 'erp_sync',
      })),
    ],
    tasks: tasks.map((t) => ({
      id: t.id,
      customer_id: t.customerId,
      customer_name: t.customerName,
      assigned_rep_code: t.assignedRepCode,
      title: t.title,
      due_date: t.dueDate,
      status: t.status,
      created_at: t.createdAt,
      completed_at: t.completedAt,
    })),
    notes: noteRows.map((n) => ({
      id: n.id,
      body: n.body,
      author_name: n.authorName,
      created_at: n.createdAt,
    })),
    actions: actionRows.map((a) => ({
      id: a.id,
      playbook: a.playbook,
      title: a.title,
      status: a.status,
      urgency: a.urgency,
      impact: penceToGbp(a.impactPence),
      updated_at: a.updatedAt,
    })),
  });
});

interface HistoryRow {
  snapshot_date: string;
  source: 'daily' | 'backfill';
  revenue_12m_pence: number;
  credit_used_pence: number;
  overdue_balance_pence: number;
  days_late_avg: number | null;
  days_late_recent: number | null;
  days_late_baseline: number | null;
  order_gap_median: number | null;
  days_since_last_order: number | null;
  payment_drift: number;
}

/**
 * GET /api/v1/crm/accounts/:id/history?days=182
 * Point-in-time metrics for one customer (Phase B3): stored daily/weekly snapshots plus a live point
 * for today computed from the ledger, the 30-day change, and the payment drift assessment.
 * credit_used is stripped for roles that may not see credit (sales_rep, admin).
 */
crmRoutes.get('/crm/accounts/:id/history', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canReadObjectType(principal.role, 'customer')) {
    return c.json({ error: `Forbidden: role ${principal.role} cannot access account history` }, 403);
  }
  const customerId = c.req.param('id');
  const rowFilter = getRowFilter(principal);
  const days = Math.min(400, Math.max(7, Number(c.req.query('days')) || 182));
  const todayIso = new Date().toISOString().slice(0, 10);

  const ledger = (await loadCustomerLedgers(c.env.DB, rowFilter.company_id, customerId)).get(customerId);
  if (ledger && rowFilter.rep_code && ledger.rep_code !== rowFilter.rep_code) {
    return c.json({ error: 'Account not found' }, 404);
  }
  if (!ledger) {
    return sendGovernedJson(c, {
      customer_id: customerId,
      available: false,
      reason: 'History is computed from the native ledger; this account has no native ledger rows yet.',
      points: [],
      current: null,
      change_30d: null,
      payment_drift: null,
    });
  }

  const rows =
    (
      await c.env.DB.prepare(
        `SELECT snapshot_date, source, revenue_12m_pence, credit_used_pence, overdue_balance_pence, days_late_avg,
                days_late_recent, days_late_baseline, order_gap_median, days_since_last_order, payment_drift
         FROM customer_metric_snapshots
         WHERE company_id = ?1 AND customer_id = ?2 AND snapshot_date >= ?3 AND snapshot_date < ?4
         ORDER BY snapshot_date`,
      )
        .bind(rowFilter.company_id, customerId, addDaysIso(todayIso, -days), todayIso)
        .all<HistoryRow>()
    ).results ?? [];

  const live = computeCustomerMetrics(ledger, todayIso, { mode: 'current' });
  const drift = assessPaymentDrift(live);
  const points = [
    ...rows.map((r) => ({
      date: r.snapshot_date,
      source: r.source as 'daily' | 'backfill' | 'live',
      revenue_12m: penceToGbp(r.revenue_12m_pence),
      credit_used: penceToGbp(r.credit_used_pence),
      overdue_balance: penceToGbp(r.overdue_balance_pence),
      days_late_avg: r.days_late_avg,
      days_late_recent: r.days_late_recent,
      days_late_baseline: r.days_late_baseline,
      order_gap_median: r.order_gap_median,
      days_since_last_order: r.days_since_last_order,
      payment_drift: Boolean(r.payment_drift),
    })),
    {
      date: todayIso,
      source: 'live' as const,
      revenue_12m: penceToGbp(live.revenue_12m_pence),
      credit_used: penceToGbp(live.credit_used_pence),
      overdue_balance: penceToGbp(live.overdue_balance_pence),
      days_late_avg: live.days_late_avg,
      days_late_recent: live.days_late_recent,
      days_late_baseline: live.days_late_baseline,
      order_gap_median: live.order_gap_median,
      days_since_last_order: live.days_since_last_order,
      payment_drift: drift.drifting,
    },
  ];
  const prev = pointDaysBefore(points, 30);

  return sendGovernedJson(c, {
    customer_id: customerId,
    available: true,
    points,
    current: {
      revenue_12m: penceToGbp(live.revenue_12m_pence),
      credit_used: penceToGbp(live.credit_used_pence),
      overdue_balance: penceToGbp(live.overdue_balance_pence),
      open_invoices: live.open_invoices,
      overdue_invoices: live.overdue_invoices,
      days_late_avg: live.days_late_avg,
      days_late_recent: live.days_late_recent,
      recent_sample: live.recent_sample,
      days_late_baseline: live.days_late_baseline,
      baseline_sample: live.baseline_sample,
      order_gap_median: live.order_gap_median,
      days_since_last_order: live.days_since_last_order,
      purchase_source: live.purchase_source,
    },
    change_30d: prev
      ? {
          compared_to: prev.date,
          revenue_12m: prev.revenue_12m,
          credit_used: prev.credit_used,
          overdue_balance: prev.overdue_balance,
          days_late_avg: prev.days_late_avg,
        }
      : null,
    payment_drift: drift,
  });
});

/**
 * PATCH /api/v1/crm/accounts/:id/dispute
 * Pauses or resumes automated chases on an account (works for both native and synced ERP accounts).
 */
crmRoutes.patch('/crm/accounts/:id/dispute', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canReadObjectType(principal.role, 'customer')) {
    return c.json({ error: 'Forbidden' }, 403);
  }

  const customerId = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = DisputeToggleSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid dispute payload', details: parsed.error.flatten() }, 400);
  }

  const rowFilter = getRowFilter(principal);
  const db = drizzle(c.env.DB);
  const now = new Date().toISOString();

  const [existing] = await db
    .select()
    .from(crmCustomers)
    .where(and(eq(crmCustomers.companyId, rowFilter.company_id), eq(crmCustomers.id, customerId)))
    .limit(1);

  if (existing) {
    if (rowFilter.rep_code && existing.repCode !== rowFilter.rep_code) {
      return c.json({ error: 'Account not found' }, 404);
    }
    await db
      .update(crmCustomers)
      .set({
        disputePaused: parsed.data.dispute_paused,
        disputeReason: parsed.data.dispute_paused ? (parsed.data.dispute_reason ?? null) : null,
        updatedAt: now,
      })
      .where(and(eq(crmCustomers.companyId, rowFilter.company_id), eq(crmCustomers.id, customerId)));
  } else {
    // Overlay row for an ERP-synced customer
    await db.insert(crmCustomers).values({
      id: customerId,
      companyId: rowFilter.company_id,
      name: parsed.data.customer_name ?? customerId,
      postcode: '',
      termsDays: 30,
      creditLimitPence: 0,
      maxDiscount: 0,
      repCode: rowFilter.rep_code ?? parsed.data.rep_code ?? 'HOUSE',
      sourceSystem: 'erp_sync',
      disputePaused: parsed.data.dispute_paused,
      disputeReason: parsed.data.dispute_paused ? (parsed.data.dispute_reason ?? null) : null,
      createdAt: now,
      updatedAt: now,
    });
  }

  await writeAuditEvent(c.env.DB, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: parsed.data.dispute_paused ? 'crm_pause_dispute' : 'crm_resume_dispute',
    resourceType: 'customer',
    resourceId: customerId,
    metadata: { reason: parsed.data.dispute_reason ?? null },
  });

  return sendGovernedJson(c, {
    customer_id: customerId,
    dispute_paused: parsed.data.dispute_paused,
    dispute_reason: parsed.data.dispute_paused ? (parsed.data.dispute_reason ?? null) : null,
  });
});

/**
 * POST /api/v1/crm/accounts/:id/contacts
 */
crmRoutes.post('/crm/accounts/:id/contacts', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canReadObjectType(principal.role, 'contact')) {
    return c.json({ error: 'Forbidden' }, 403);
  }

  const customerId = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = CreateContactSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid contact payload', details: parsed.error.flatten() }, 400);
  }

  const db = drizzle(c.env.DB);
  const now = new Date().toISOString();
  const id = randomId('cnt');

  await db.insert(crmContacts).values({
    id,
    companyId: principal.company_id,
    customerId,
    person: parsed.data.person,
    email: parsed.data.email.toLowerCase(),
    phone: parsed.data.phone ?? null,
    notes: parsed.data.notes ?? null,
    isPrimary: parsed.data.is_primary,
    createdAt: now,
  });

  await writeAuditEvent(c.env.DB, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'crm_add_contact',
    resourceType: 'contact',
    resourceId: id,
    metadata: { customer_id: customerId },
  });

  return sendGovernedJson(
    c,
    {
      id,
      person: parsed.data.person,
      email: parsed.data.email.toLowerCase(),
      phone: parsed.data.phone ?? null,
      notes: parsed.data.notes ?? null,
      is_primary: parsed.data.is_primary,
      source_system: 'yastr',
    },
    201,
  );
});

/**
 * POST /api/v1/crm/accounts/:id/orders
 */
crmRoutes.post('/crm/accounts/:id/orders', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canReadObjectType(principal.role, 'order')) {
    return c.json({ error: 'Forbidden' }, 403);
  }

  const customerId = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = CreateOrderSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid order payload', details: parsed.error.flatten() }, 400);
  }

  const db = drizzle(c.env.DB);
  const now = new Date().toISOString();
  const id = randomId('ord');
  const orderNumber = parsed.data.order_number ?? `ORD-${Date.now().toString().slice(-6)}`;
  const totalPence = gbpToPence(parsed.data.total_gbp);

  await db.insert(crmOrders).values({
    id,
    companyId: principal.company_id,
    customerId,
    orderNumber,
    orderDate: parsed.data.order_date,
    totalPence,
    status: parsed.data.status,
    notes: parsed.data.notes ?? null,
    createdAt: now,
  });

  const orderOutcome = await resolveNativeOrderOutcome(c.env.DB, {
    companyId: principal.company_id,
    customerId,
    orderId: id,
    orderNumber,
    orderDate: parsed.data.order_date,
    totalPence,
    status: parsed.data.status,
    nowIso: now,
  });

  await writeAuditEvent(c.env.DB, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'crm_create_order',
    resourceType: 'order',
    resourceId: id,
    metadata: {
      customer_id: customerId,
      total_pence: totalPence,
      recovered_action_id: orderOutcome.recoveredActionId,
      resolved_action_id: orderOutcome.resolvedActionId,
    },
  });

  return sendGovernedJson(
    c,
    {
      id,
      order_number: orderNumber,
      order_date: parsed.data.order_date,
      total_amount: penceToGbp(totalPence),
      status: parsed.data.status,
      notes: parsed.data.notes ?? null,
      source_system: 'yastr',
      recovered_action_id: orderOutcome.recoveredActionId,
      resolved_action_id: orderOutcome.resolvedActionId,
    },
    201,
  );
});

/**
 * POST /api/v1/crm/accounts/:id/invoices
 * Creates a native invoice and automatically compiles an overdue_invoices action if already past due.
 */
crmRoutes.post('/crm/accounts/:id/invoices', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canReadObjectType(principal.role, 'invoice')) {
    return c.json({ error: 'Forbidden' }, 403);
  }

  const customerId = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = CreateInvoiceSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid invoice payload', details: parsed.error.flatten() }, 400);
  }

  const db = drizzle(c.env.DB);
  const [invoiceCustomer] = await db
    .select({ id: crmCustomers.id })
    .from(crmCustomers)
    .where(and(eq(crmCustomers.companyId, principal.company_id), eq(crmCustomers.id, customerId)))
    .limit(1);
  if (!invoiceCustomer) {
    return c.json({ error: 'Customer not found' }, 404);
  }

  const now = new Date().toISOString();
  const id = randomId('inv');
  const invoiceNumber = parsed.data.invoice_number ?? `INV-${Date.now().toString().slice(-6)}`;
  const amountPence = gbpToPence(parsed.data.amount_gbp);

  await db.insert(crmInvoices).values({
    id,
    companyId: principal.company_id,
    customerId,
    orderId: parsed.data.order_id ?? null,
    invoiceNumber,
    invoiceDate: parsed.data.invoice_date,
    dueDate: parsed.data.due_date,
    amountPence,
    openBalancePence: amountPence,
    status: 'open',
    createdAt: now,
    updatedAt: now,
  });

  // Compile through the governed native compiler so the invoice honours playbook rules
  // (enabled flag, thresholds, templates), dispute pauses, and the SPEC 03 DQ freeze.
  let generatedActionId: string | null = null;
  let compileFrozen = false;
  if (parsed.data.due_date < todayIso()) {
    const compile = await compileNativePlaybooks(c.env.DB, principal.company_id, todayIso());
    compileFrozen = compile.frozen;
    const actionId = await nativeOverdueActionId(principal.company_id, id);
    const [act] = await db
      .select({ id: actions.id, status: actions.status })
      .from(actions)
      .where(and(eq(actions.companyId, principal.company_id), eq(actions.id, actionId)))
      .limit(1);
    if (act && (act.status === 'open' || act.status === 'scheduled')) {
      generatedActionId = act.id;
    }
  }

  await writeAuditEvent(c.env.DB, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'crm_create_invoice',
    resourceType: 'invoice',
    resourceId: id,
    metadata: {
      customer_id: customerId,
      amount_pence: amountPence,
      generated_action_id: generatedActionId,
      dq_frozen: compileFrozen,
    },
  });

  return sendGovernedJson(
    c,
    {
      id,
      invoice_number: invoiceNumber,
      invoice_date: parsed.data.invoice_date,
      due_date: parsed.data.due_date,
      amount: penceToGbp(amountPence),
      open_balance: penceToGbp(amountPence),
      status: 'open',
      generated_action_id: generatedActionId,
      source_system: 'yastr',
    },
    201,
  );
});

/**
 * POST /api/v1/crm/invoices/:id/payments
 * Records a payment against a native invoice and logs verified £ recovered on related approved/done actions.
 */
crmRoutes.post('/crm/invoices/:id/payments', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canReadObjectType(principal.role, 'payment')) {
    return c.json({ error: 'Forbidden' }, 403);
  }

  const invoiceId = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = RecordPaymentSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid payment payload', details: parsed.error.flatten() }, 400);
  }

  const db = drizzle(c.env.DB);
  const [invoice] = await db
    .select()
    .from(crmInvoices)
    .where(and(eq(crmInvoices.companyId, principal.company_id), eq(crmInvoices.id, invoiceId)))
    .limit(1);

  if (!invoice) {
    return c.json({ error: 'Invoice not found' }, 404);
  }

  const paymentPence = gbpToPence(parsed.data.amount_gbp);
  const appliedPence = Math.min(paymentPence, invoice.openBalancePence);
  const newOpenPence = Math.max(0, invoice.openBalancePence - paymentPence);
  const newStatus: 'open' | 'partial' | 'paid' =
    newOpenPence === 0 ? 'paid' : newOpenPence < invoice.amountPence ? 'partial' : 'open';

  const now = new Date().toISOString();
  const paymentId = randomId('pay');

  await db.insert(crmPayments).values({
    id: paymentId,
    companyId: principal.company_id,
    customerId: invoice.customerId,
    invoiceId: invoice.id,
    paymentDate: parsed.data.payment_date,
    amountPence: paymentPence,
    reference: parsed.data.reference ?? null,
    createdAt: now,
  });

  await db
    .update(crmInvoices)
    .set({
      openBalancePence: newOpenPence,
      status: newStatus,
      updatedAt: now,
    })
    .where(and(eq(crmInvoices.companyId, principal.company_id), eq(crmInvoices.id, invoice.id)));

  // Closed-loop outcome verification & action refresh
  const paymentOutcome = await resolveNativePaymentOutcome(c.env.DB, {
    companyId: principal.company_id,
    invoiceId: invoice.id,
    invoiceNumber: invoice.invoiceNumber,
    customerId: invoice.customerId,
    paymentId,
    paymentDate: parsed.data.payment_date,
    appliedPence,
    newStatus,
    nowIso: now,
  });
  const recoveredActionId = paymentOutcome.recoveredActionId;

  await writeAuditEvent(c.env.DB, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'crm_record_payment',
    resourceType: 'payment',
    resourceId: paymentId,
    metadata: {
      invoice_id: invoice.id,
      amount_pence: paymentPence,
      new_status: newStatus,
      recovered_action_id: recoveredActionId,
      resolved_action_id: paymentOutcome.resolvedActionId,
    },
  });

  return sendGovernedJson(
    c,
    {
      id: paymentId,
      invoice_id: invoice.id,
      payment_date: parsed.data.payment_date,
      amount: penceToGbp(paymentPence),
      invoice_status: newStatus,
      invoice_open_balance: penceToGbp(newOpenPence),
      recovered_action_id: recoveredActionId,
      resolved_action_id: paymentOutcome.resolvedActionId,
    },
    201,
  );
});

/**
 * GET /api/v1/crm/tasks
 */
crmRoutes.get('/crm/tasks', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canReadObjectType(principal.role, 'customer')) {
    return c.json({ error: 'Forbidden' }, 403);
  }

  const statusParam = c.req.query('status');
  const rowFilter = getRowFilter(principal);
  const conditions = [eq(crmTasks.companyId, rowFilter.company_id)];
  if (rowFilter.rep_code) {
    conditions.push(eq(crmTasks.assignedRepCode, rowFilter.rep_code));
  }
  if (statusParam === 'open' || statusParam === 'done') {
    conditions.push(eq(crmTasks.status, statusParam));
  }

  const db = drizzle(c.env.DB);
  const rows = await db
    .select()
    .from(crmTasks)
    .where(and(...conditions))
    .orderBy(desc(crmTasks.createdAt));

  return sendGovernedJson(c, {
    items: rows.map((t) => ({
      id: t.id,
      customer_id: t.customerId,
      customer_name: t.customerName,
      assigned_rep_code: t.assignedRepCode,
      title: t.title,
      due_date: t.dueDate,
      status: t.status,
      created_at: t.createdAt,
      completed_at: t.completedAt,
    })),
  });
});

/**
 * POST /api/v1/crm/tasks
 */
crmRoutes.post('/crm/tasks', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canReadObjectType(principal.role, 'customer')) {
    return c.json({ error: 'Forbidden' }, 403);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = CreateTaskSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid task payload', details: parsed.error.flatten() }, 400);
  }

  const rowFilter = getRowFilter(principal);
  const assignedRep = rowFilter.rep_code ?? parsed.data.assigned_rep_code ?? 'HOUSE';
  const now = new Date().toISOString();
  const id = randomId('tsk');
  const db = drizzle(c.env.DB);

  await db.insert(crmTasks).values({
    id,
    companyId: principal.company_id,
    customerId: parsed.data.customer_id ?? null,
    customerName: parsed.data.customer_name ?? null,
    assignedRepCode: assignedRep,
    title: parsed.data.title,
    dueDate: parsed.data.due_date ?? null,
    status: 'open',
    createdBy: principal.user_id,
    createdAt: now,
    completedAt: null,
  });

  return sendGovernedJson(
    c,
    {
      id,
      customer_id: parsed.data.customer_id ?? null,
      customer_name: parsed.data.customer_name ?? null,
      assigned_rep_code: assignedRep,
      title: parsed.data.title,
      due_date: parsed.data.due_date ?? null,
      status: 'open',
      created_at: now,
      completed_at: null,
    },
    201,
  );
});

/**
 * PATCH /api/v1/crm/tasks/:id
 */
crmRoutes.patch('/crm/tasks/:id', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canReadObjectType(principal.role, 'customer')) {
    return c.json({ error: 'Forbidden' }, 403);
  }

  const taskId = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = UpdateTaskSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid task status payload' }, 400);
  }

  const rowFilter = getRowFilter(principal);
  const conditions = [eq(crmTasks.companyId, rowFilter.company_id), eq(crmTasks.id, taskId)];
  if (rowFilter.rep_code) {
    conditions.push(eq(crmTasks.assignedRepCode, rowFilter.rep_code));
  }

  const db = drizzle(c.env.DB);
  const [existing] = await db.select().from(crmTasks).where(and(...conditions)).limit(1);
  if (!existing) {
    return c.json({ error: 'Task not found' }, 404);
  }

  const completedAt = parsed.data.status === 'done' ? new Date().toISOString() : null;
  await db
    .update(crmTasks)
    .set({ status: parsed.data.status, completedAt })
    .where(and(...conditions));

  return sendGovernedJson(c, {
    id: existing.id,
    status: parsed.data.status,
    completed_at: completedAt,
  });
});

/**
 * GET /api/v1/crm/rules
 * Returns compiled playbook rules, versions, and live recovery telemetry for the workspace.
 */
crmRoutes.get('/crm/rules', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  const db = drizzle(c.env.DB);

  const [companyRow, companyActions, companyOutcomes, latestRun, effectiveRules] = await Promise.all([
    db
      .select({ autopilotPaused: companies.autopilotPaused })
      .from(companies)
      .where(eq(companies.id, principal.company_id))
      .limit(1),
    db.select().from(actions).where(eq(actions.companyId, principal.company_id)),
    db.select().from(actionOutcomes).where(eq(actionOutcomes.companyId, principal.company_id)),
    db
      .select()
      .from(pipelineRuns)
      .where(eq(pipelineRuns.companyId, principal.company_id))
      .orderBy(desc(pipelineRuns.startedAt))
      .limit(1),
    getEffectivePlaybookRules(c.env.DB, principal.company_id),
  ]);

  const recoveredByAction = new Map<string, number>();
  for (const out of companyOutcomes) {
    recoveredByAction.set(out.actionId, (recoveredByAction.get(out.actionId) ?? 0) + out.recoveredPence);
  }

  const summarizePlaybook = (pb: PlaybookName) => {
    const items = companyActions.filter((a) => a.playbook === pb);
    const open = items.filter((a) => a.status === 'open' || a.status === 'scheduled').length;
    const completed = items.filter((a) => a.status === 'done' || a.status === 'resolved').length;
    const recoveredPence = items.reduce((sum, a) => sum + (recoveredByAction.get(a.id) ?? 0), 0);
    return { total: items.length, open, completed, recovered: penceToGbp(recoveredPence) };
  };

  const overdueRule = effectiveRules.overdue_invoices;
  const dormantRule = effectiveRules.dormant_accounts;
  const creditRule = effectiveRules.credit_limit_breach;
  const stockoutRule = effectiveRules.stockout_risk;
  const marginRule = effectiveRules.margin_erosion;

  const allRules = [
    {
      id: 'overdue_invoices' as const,
      name: 'Overdue Invoice Recovery',
      version: formatRuleVersion(overdueRule),
      enabled: overdueRule.enabled,
      autonomy_tier: overdueRule.autonomy_tier,
      max_auto_impact_pence: overdueRule.max_auto_impact_pence,
      max_auto_daily: overdueRule.max_auto_daily,
      trigger: `open_balance >= ${formatGbp(overdueRule.config.min_balance_pence)} AND days_overdue >= ${overdueRule.config.min_days_overdue} AND NOT dispute_paused`,
      approvers: ['owner', 'credit_control'],
      config: overdueRule.config,
      subject_template: overdueRule.subject_template,
      body_template: overdueRule.body_template,
      updated_at: overdueRule.updated_at,
      stats: summarizePlaybook('overdue_invoices'),
    },
    {
      id: 'dormant_accounts' as const,
      name: 'Dormant Account Reactivation',
      version: formatRuleVersion(dormantRule),
      enabled: dormantRule.enabled,
      autonomy_tier: dormantRule.autonomy_tier,
      max_auto_impact_pence: dormantRule.max_auto_impact_pence,
      max_auto_daily: dormantRule.max_auto_daily,
      trigger: `days_since_last_order >= ${dormantRule.config.min_days_silent} AND avg_order >= ${formatGbp(dormantRule.config.min_avg_order_pence)} AND NOT dispute_paused`,
      approvers: ['owner', 'sales_rep'],
      config: dormantRule.config,
      subject_template: dormantRule.subject_template,
      body_template: dormantRule.body_template,
      updated_at: dormantRule.updated_at,
      stats: summarizePlaybook('dormant_accounts'),
    },
    {
      id: 'credit_limit_breach' as const,
      name: 'Credit Limit Breach',
      version: formatRuleVersion(creditRule),
      enabled: creditRule.enabled,
      autonomy_tier: creditRule.autonomy_tier,
      max_auto_impact_pence: creditRule.max_auto_impact_pence,
      max_auto_daily: creditRule.max_auto_daily,
      trigger: `credit_utilisation >= ${creditRule.config.min_utilization_pct}% AND exposure >= ${formatGbp(creditRule.config.min_exposure_pence)} AND NOT dispute_paused`,
      approvers: ['owner', 'credit_control'],
      config: creditRule.config,
      subject_template: creditRule.subject_template,
      body_template: creditRule.body_template,
      updated_at: creditRule.updated_at,
      stats: summarizePlaybook('credit_limit_breach'),
    },
    {
      id: 'stockout_risk' as const,
      name: 'Stockout & Reorder Risk',
      version: formatRuleVersion(stockoutRule),
      enabled: stockoutRule.enabled,
      autonomy_tier: stockoutRule.autonomy_tier,
      max_auto_impact_pence: stockoutRule.max_auto_impact_pence,
      max_auto_daily: stockoutRule.max_auto_daily,
      trigger: `reorder_point - stock_qty >= ${stockoutRule.config.min_reorder_gap} (PO target ${stockoutRule.config.reorder_multiplier}x reorder_point)`,
      approvers: ['owner'],
      config: stockoutRule.config,
      subject_template: stockoutRule.subject_template,
      body_template: stockoutRule.body_template,
      updated_at: stockoutRule.updated_at,
      stats: summarizePlaybook('stockout_risk'),
    },
    {
      id: 'margin_erosion' as const,
      name: 'Margin Erosion Alert',
      version: formatRuleVersion(marginRule),
      enabled: marginRule.enabled,
      autonomy_tier: marginRule.autonomy_tier,
      max_auto_impact_pence: marginRule.max_auto_impact_pence,
      max_auto_daily: marginRule.max_auto_daily,
      trigger: `gross_margin_pct < ${marginRule.config.min_margin_pct}% AND sell_price >= ${formatGbp(marginRule.config.min_sell_price_pence)}`,
      approvers: ['owner'],
      config: marginRule.config,
      subject_template: marginRule.subject_template,
      body_template: marginRule.body_template,
      updated_at: marginRule.updated_at,
      stats: summarizePlaybook('margin_erosion'),
    },
  ];

  const visibleRules = canAccessOps(principal.role)
    ? allRules
    : allRules.filter((r) => canReadPlaybook(principal.role, r.id));

  return sendGovernedJson(c, {
    schema_version: '2.6',
    autopilot_paused: companyRow[0]?.autopilotPaused ?? true,
    last_sync_run: latestRun[0]
      ? {
          run_id: latestRun[0].id,
          status: latestRun[0].status,
          finished_at: latestRun[0].finishedAt,
        }
      : null,
    rules: visibleRules,
  });
});

/**
 * PATCH /api/v1/crm/rules/:playbook
 * Updates per-company playbook thresholds, enabled state, templates, and autonomy guardrails.
 */
crmRoutes.patch('/crm/rules/:playbook', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAccessOps(principal.role)) {
    return c.json({ error: 'Forbidden: updating playbook rules requires owner or admin role' }, 403);
  }

  const parsedPlaybook = PlaybookNameSchema.safeParse(c.req.param('playbook'));
  if (!parsedPlaybook.success) {
    return c.json({ error: 'Invalid playbook name' }, 400);
  }
  const playbook = parsedPlaybook.data;

  const body = await c.req.json().catch(() => null);
  const parsedBody = UpdatePlaybookRuleSchema.safeParse(body);
  if (!parsedBody.success) {
    return c.json({ error: 'Invalid rule update payload', details: parsedBody.error.flatten() }, 400);
  }

  if (parsedBody.data.autonomy_tier === 2 && principal.role !== 'owner') {
    return c.json(
      { error: 'Forbidden: only the company owner can enable Bounded Auto-Pilot (tier 2)' },
      403,
    );
  }

  if (parsedBody.data.config) {
    const configValidation =
      playbook === 'overdue_invoices'
        ? OverdueRuleConfigSchema.partial().strict().safeParse(parsedBody.data.config)
        : playbook === 'dormant_accounts'
          ? DormantRuleConfigSchema.partial().strict().safeParse(parsedBody.data.config)
          : playbook === 'credit_limit_breach'
            ? CreditBreachRuleConfigSchema.partial().strict().safeParse(parsedBody.data.config)
            : playbook === 'stockout_risk'
              ? StockoutRuleConfigSchema.partial().strict().safeParse(parsedBody.data.config)
              : MarginErosionRuleConfigSchema.partial().strict().safeParse(parsedBody.data.config);
    if (!configValidation.success) {
      return c.json(
        { error: 'Invalid playbook config fields', details: configValidation.error.flatten() },
        400,
      );
    }
  }

  const updated = await upsertPlaybookRule(
    c.env.DB,
    principal.company_id,
    playbook,
    parsedBody.data,
    principal.user_id,
  );

  await writeAuditEvent(c.env.DB, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'crm_update_playbook_rule',
    resourceType: 'playbook_rule',
    resourceId: playbook,
    metadata: {
      enabled: updated.enabled,
      autonomy_tier: updated.autonomy_tier,
      max_auto_impact_pence: updated.max_auto_impact_pence,
      max_auto_daily: updated.max_auto_daily,
      config: updated.config,
      updated_templates: Boolean(parsedBody.data.subject_template || parsedBody.data.body_template),
    },
  });

  return sendGovernedJson(c, updated);
});

/**
 * POST /api/v1/crm/imports/customers
 * Self-serve CSV customer importer (idempotent upsert by normalized company_id + name).
 */
crmRoutes.post('/crm/imports/customers', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canReadObjectType(principal.role, 'customer')) {
    return c.json({ error: 'Forbidden' }, 403);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = ImportCustomersBatchSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid customer import payload', details: parsed.error.flatten() }, 400);
  }

  const rowFilter = getRowFilter(principal);
  const db = drizzle(c.env.DB);
  const now = new Date().toISOString();

  const existingCustomers = await db
    .select()
    .from(crmCustomers)
    .where(eq(crmCustomers.companyId, principal.company_id));
  const byName = new Map(existingCustomers.map((cu) => [cu.name.trim().toLowerCase(), cu]));

  const existingContacts = await db
    .select()
    .from(crmContacts)
    .where(eq(crmContacts.companyId, principal.company_id));
  const contactKeySet = new Set(
    existingContacts.map((ct) => `${ct.customerId}:${ct.email.toLowerCase()}`),
  );

  let created = 0;
  let updated = 0;
  let contactsAdded = 0;

  for (const row of parsed.data.rows) {
    const key = row.name.trim().toLowerCase();
    const repCode = rowFilter.rep_code ?? row.rep_code ?? 'HOUSE';
    const existing = byName.get(key);
    let customerId: string;

    if (existing) {
      if (rowFilter.rep_code && existing.repCode !== rowFilter.rep_code) {
        continue;
      }
      customerId = existing.id;
      await db
        .update(crmCustomers)
        .set({
          postcode: row.postcode || existing.postcode,
          termsDays: row.terms_days,
          creditLimitPence:
            row.credit_limit_gbp > 0 ? gbpToPence(row.credit_limit_gbp) : existing.creditLimitPence,
          repCode: rowFilter.rep_code ?? row.rep_code ?? existing.repCode,
          updatedAt: now,
        })
        .where(and(eq(crmCustomers.companyId, principal.company_id), eq(crmCustomers.id, existing.id)));
      updated++;
    } else {
      customerId = randomId('cust');
      const inserted = {
        id: customerId,
        companyId: principal.company_id,
        name: row.name,
        postcode: row.postcode,
        termsDays: row.terms_days,
        creditLimitPence: gbpToPence(row.credit_limit_gbp),
        maxDiscount: 0,
        repCode,
        sourceSystem: 'csv_import',
        disputePaused: false,
        disputeReason: null,
        createdAt: now,
        updatedAt: now,
      };
      await db.insert(crmCustomers).values(inserted);
      byName.set(key, inserted);
      created++;
    }

    if (row.contact_email) {
      const emailLower = row.contact_email.toLowerCase();
      const cKey = `${customerId}:${emailLower}`;
      if (!contactKeySet.has(cKey)) {
        await db.insert(crmContacts).values({
          id: randomId('cnt'),
          companyId: principal.company_id,
          customerId,
          person: row.contact_person?.trim() || 'Accounts Contact',
          email: emailLower,
          phone: row.contact_phone ?? null,
          notes: 'Imported via CSV',
          isPrimary: true,
          createdAt: now,
        });
        contactKeySet.add(cKey);
        contactsAdded++;
      }
    }
  }

  await writeAuditEvent(c.env.DB, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'crm_csv_import_customers',
    resourceType: 'customer',
    metadata: { rows: parsed.data.rows.length, created, updated, contacts_added: contactsAdded },
  });

  return sendGovernedJson(
    c,
    {
      rows_processed: parsed.data.rows.length,
      created,
      updated,
      contacts_added: contactsAdded,
    },
    201,
  );
});

/**
 * POST /api/v1/crm/imports/invoices
 * Self-serve CSV invoice importer: idempotently upserts invoices, optionally creates missing accounts,
 * logs verified £ recovered if an open balance drops on re-upload, and compiles native playbooks.
 */
crmRoutes.post('/crm/imports/invoices', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canReadObjectType(principal.role, 'invoice')) {
    return c.json({ error: 'Forbidden' }, 403);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = ImportInvoicesBatchSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid invoice import payload', details: parsed.error.flatten() }, 400);
  }

  const rowFilter = getRowFilter(principal);
  const db = drizzle(c.env.DB);
  const now = new Date().toISOString();

  const [existingCustomers, existingInvoices, existingContacts] = await Promise.all([
    db.select().from(crmCustomers).where(eq(crmCustomers.companyId, principal.company_id)),
    db.select().from(crmInvoices).where(eq(crmInvoices.companyId, principal.company_id)),
    db.select().from(crmContacts).where(eq(crmContacts.companyId, principal.company_id)),
  ]);

  const custByName = new Map(existingCustomers.map((cu) => [cu.name.trim().toLowerCase(), cu]));
  const invByKey = new Map(
    existingInvoices.map((inv) => [`${inv.customerId}:${inv.invoiceNumber.toLowerCase()}`, inv]),
  );
  const contactKeys = new Set(
    existingContacts.map((ct) => `${ct.customerId}:${ct.email.toLowerCase()}`),
  );

  let customersCreated = 0;
  let invoicesCreated = 0;
  let invoicesUpdated = 0;
  let outcomesRecovered = 0;
  let skippedMissingCustomer = 0;

  for (const row of parsed.data.rows) {
    const custKey = row.customer_name.trim().toLowerCase();
    let cust = custByName.get(custKey);

    if (!cust) {
      if (!parsed.data.auto_create_customers) {
        skippedMissingCustomer++;
        continue;
      }
      const newCust = {
        id: randomId('cust'),
        companyId: principal.company_id,
        name: row.customer_name,
        postcode: '',
        termsDays: 30,
        creditLimitPence: 0,
        maxDiscount: 0,
        repCode: rowFilter.rep_code ?? row.rep_code ?? 'HOUSE',
        sourceSystem: 'csv_import',
        disputePaused: false,
        disputeReason: null,
        createdAt: now,
        updatedAt: now,
      };
      await db.insert(crmCustomers).values(newCust);
      custByName.set(custKey, newCust);
      cust = newCust;
      customersCreated++;
    } else if (rowFilter.rep_code && cust.repCode !== rowFilter.rep_code) {
      continue;
    }

    if (row.contact_email) {
      const emailLower = row.contact_email.toLowerCase();
      const ck = `${cust.id}:${emailLower}`;
      if (!contactKeys.has(ck)) {
        await db.insert(crmContacts).values({
          id: randomId('cnt'),
          companyId: principal.company_id,
          customerId: cust.id,
          person: 'Accounts Payable',
          email: emailLower,
          phone: null,
          notes: 'Imported via invoice CSV',
          isPrimary: true,
          createdAt: now,
        });
        contactKeys.add(ck);
      }
    }

    const amountPence = gbpToPence(row.amount_gbp);
    const openBalancePence =
      row.open_balance_gbp !== undefined ? gbpToPence(row.open_balance_gbp) : amountPence;
    const status: 'open' | 'partial' | 'paid' =
      openBalancePence <= 0 ? 'paid' : openBalancePence < amountPence ? 'partial' : 'open';

    const invKey = `${cust.id}:${row.invoice_number.toLowerCase()}`;
    const existingInv = invByKey.get(invKey);

    if (existingInv) {
      const balanceDropPence = Math.max(0, existingInv.openBalancePence - openBalancePence);
      await db
        .update(crmInvoices)
        .set({
          dueDate: row.due_date,
          amountPence,
          openBalancePence,
          status,
          updatedAt: now,
        })
        .where(and(eq(crmInvoices.companyId, principal.company_id), eq(crmInvoices.id, existingInv.id)));
      invoicesUpdated++;

      // Closed-loop outcome verification on Day-2 CSV re-upload
      if (balanceDropPence > 0) {
        const [relatedAction] = await db
          .select()
          .from(actions)
          .where(
            and(
              eq(actions.companyId, principal.company_id),
              eq(actions.subjectId, cust.id),
              eq(actions.playbook, 'overdue_invoices'),
              inArray(actions.status, ['approved', 'done']),
            ),
          )
          .orderBy(desc(actions.updatedAt))
          .limit(1);

        if (relatedAction) {
          await db.insert(actionOutcomes).values({
            id: randomId('out'),
            companyId: principal.company_id,
            actionId: relatedAction.id,
            outcomeType: 'invoice_paid',
            recoveredPence: balanceDropPence,
            evidenceJson: JSON.stringify({
              invoice_number: row.invoice_number,
              source: 'csv_reupload_delta',
            }),
            detectedRunId: 'csv_import',
            detectedAt: now,
          });
          if (status === 'paid') {
            await db
              .update(actions)
              .set({ status: 'resolved', updatedAt: now })
              .where(and(eq(actions.companyId, principal.company_id), eq(actions.id, relatedAction.id)));
          }
          outcomesRecovered++;
        }
      }
    } else {
      const newInv = {
        id: randomId('inv'),
        companyId: principal.company_id,
        customerId: cust.id,
        orderId: null,
        invoiceNumber: row.invoice_number,
        invoiceDate: row.invoice_date,
        dueDate: row.due_date,
        amountPence,
        openBalancePence,
        status,
        createdAt: now,
        updatedAt: now,
      };
      await db.insert(crmInvoices).values(newInv);
      invByKey.set(invKey, newInv);
      invoicesCreated++;
    }
  }

  const { dq: importDq, compile: compileSummary } = await runGatedNativeCompile(
    c.env.DB,
    principal.company_id,
    parsed.data.as_of_date ?? todayIso(),
    { sourceLabel: 'csv_import_invoices' },
  );

  await writeAuditEvent(c.env.DB, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'crm_csv_import_invoices',
    resourceType: 'invoice',
    metadata: {
      rows: parsed.data.rows.length,
      customers_created: customersCreated,
      invoices_created: invoicesCreated,
      invoices_updated: invoicesUpdated,
      outcomes_recovered: outcomesRecovered,
      actions_compiled: compileSummary.overdue_actions_upserted,
      dq_run_id: importDq.run_id,
      dq_failed_gates: importDq.failed_gates,
    },
  });

  return sendGovernedJson(
    c,
    {
      rows_processed: parsed.data.rows.length,
      customers_created: customersCreated,
      invoices_created: invoicesCreated,
      invoices_updated: invoicesUpdated,
      skipped_missing_customer: skippedMissingCustomer,
      outcomes_recovered: outcomesRecovered,
      compile: compileSummary,
      dq_gates: summarizeDqGates(importDq),
    },
    201,
  );
});

/**
 * POST /api/v1/crm/compile
 * Re-compiles native D1 CRM/ledger state into Action Inbox playbooks on demand.
 */
crmRoutes.post('/crm/compile', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canReadObjectType(principal.role, 'customer')) {
    return c.json({ error: 'Forbidden' }, 403);
  }

  const body = await c.req.json().catch(() => ({}));
  const parsed = CompileNativeSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid compile payload' }, 400);
  }

  const dryRunQuery = c.req.query('dry_run');
  const dryRun = parsed.data.dry_run ?? (dryRunQuery === 'true' || dryRunQuery === '1');

  const asOfDate = parsed.data.as_of_date ?? todayIso();
  if (dryRun) {
    // Read-only preview: no DQ run is recorded; `frozen` reports the current breaker state.
    const preview = await compileNativePlaybooks(c.env.DB, principal.company_id, asOfDate, { dryRun });
    return sendGovernedJson(c, preview);
  }

  const { dq, compile } = await runGatedNativeCompile(c.env.DB, principal.company_id, asOfDate, {
    sourceLabel: 'manual_compile',
  });
  return sendGovernedJson(c, { ...compile, dq_gates: summarizeDqGates(dq) });
});

/**
 * POST /api/v1/crm/rules/analyze (SPEC 02)
 * Analyzes decision/edit/outcome telemetry and proposes diffable, backtested Rule PRs.
 */
crmRoutes.post('/crm/rules/analyze', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAccessOps(principal.role)) {
    return c.json({ error: 'Forbidden: analyzing rule telemetry requires owner or admin role' }, 403);
  }

  const result = await analyzeAndProposeRulePrs(c.env.DB, principal.company_id);
  return sendGovernedJson(c, result);
});

/**
 * GET /api/v1/crm/rule-prs
 * Lists governed Rule Pull Requests for the workspace (optional ?status=open|promoted|rejected|superseded).
 */
crmRoutes.get('/crm/rule-prs', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  const statusParam = c.req.query('status');
  const status =
    statusParam === 'open' ||
    statusParam === 'promoted' ||
    statusParam === 'rejected' ||
    statusParam === 'superseded'
      ? statusParam
      : undefined;

  const items = await listRulePrs(c.env.DB, principal.company_id, status);
  return sendGovernedJson(c, { items });
});

/**
 * POST /api/v1/crm/rule-prs/:id/promote
 * Promotes an open Rule PR into a new versioned playbook release (owner/admin only).
 */
crmRoutes.post('/crm/rule-prs/:id/promote', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAccessOps(principal.role)) {
    return c.json({ error: 'Forbidden: promoting Rule PRs requires owner or admin role' }, 403);
  }

  const body = await c.req.json().catch(() => ({}));
  const parsed = RulePrDecisionSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid promote payload' }, 400);
  }

  const res = await promoteRulePr(
    c.env.DB,
    principal.company_id,
    c.req.param('id'),
    principal.user_id,
    principal.role,
    parsed.data.note,
  );
  if ('error' in res) {
    return c.json({ error: res.error }, res.status);
  }
  return sendGovernedJson(c, { pr_id: res.pr_id, rule: res.rule });
});

/**
 * POST /api/v1/crm/rule-prs/:id/reject
 * Rejects an open Rule PR with an optional note (owner/admin only).
 */
crmRoutes.post('/crm/rule-prs/:id/reject', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAccessOps(principal.role)) {
    return c.json({ error: 'Forbidden: rejecting Rule PRs requires owner or admin role' }, 403);
  }

  const body = await c.req.json().catch(() => ({}));
  const parsed = RulePrDecisionSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid reject payload' }, 400);
  }

  const res = await rejectRulePr(
    c.env.DB,
    principal.company_id,
    c.req.param('id'),
    principal.user_id,
    principal.role,
    parsed.data.note,
  );
  if ('error' in res) {
    return c.json({ error: res.error }, res.status);
  }
  return sendGovernedJson(c, { pr_id: res.pr_id, status: res.pr_status });
});

/**
 * GET /api/v1/crm/rules/:playbook/versions
 * Returns immutable version release history for a playbook.
 */
crmRoutes.get('/crm/rules/:playbook/versions', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  const parsedPlaybook = PlaybookNameSchema.safeParse(c.req.param('playbook'));
  if (!parsedPlaybook.success) {
    return c.json({ error: 'Invalid playbook name' }, 400);
  }

  const items = await listRuleVersions(c.env.DB, principal.company_id, parsedPlaybook.data);
  return sendGovernedJson(c, { playbook: parsedPlaybook.data, items });
});

/**
 * POST /api/v1/crm/rules/:playbook/rollback
 * Rolls a playbook back to any historical snapshot in rule_versions (owner/admin only).
 */
crmRoutes.post('/crm/rules/:playbook/rollback', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canAccessOps(principal.role)) {
    return c.json({ error: 'Forbidden: rolling back playbook rules requires owner or admin role' }, 403);
  }

  const parsedPlaybook = PlaybookNameSchema.safeParse(c.req.param('playbook'));
  if (!parsedPlaybook.success) {
    return c.json({ error: 'Invalid playbook name' }, 400);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = RuleRollbackSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid rollback payload', details: parsed.error.flatten() }, 400);
  }

  const res = await rollbackPlaybookRule(
    c.env.DB,
    principal.company_id,
    parsedPlaybook.data,
    parsed.data.target_version,
    principal.user_id,
    principal.role,
  );
  if ('error' in res) {
    return c.json({ error: res.error }, res.status);
  }
  return sendGovernedJson(c, {
    restored_from_version: res.restored_from_version,
    rule: res.rule,
  });
});

// ============================================================================
// PHASE B4: BOUNDED AUTO-PILOT KILL-SWITCH & NATIVE CATALOG (PRODUCTS / SUPPLIERS)
// ============================================================================

/**
 * GET /api/v1/crm/autopilot
 * Returns global Bounded Auto-Pilot kill-switch state.
 */
crmRoutes.get('/crm/autopilot', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  const db = drizzle(c.env.DB);
  const [row] = await db
    .select({ autopilotPaused: companies.autopilotPaused })
    .from(companies)
    .where(eq(companies.id, principal.company_id))
    .limit(1);

  return sendGovernedJson(c, {
    autopilot_paused: row?.autopilotPaused ?? true,
  });
});

/**
 * PATCH /api/v1/crm/autopilot
 * Owner-only global Bounded Auto-Pilot kill-switch toggle.
 */
crmRoutes.patch('/crm/autopilot', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (principal.role !== 'owner') {
    return c.json(
      { error: 'Forbidden: only the company owner can arm or pause Bounded Auto-Pilot' },
      403,
    );
  }

  const body = await c.req.json().catch(() => null);
  const parsed = AutopilotToggleSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid autopilot payload', details: parsed.error.flatten() }, 400);
  }

  const db = drizzle(c.env.DB);
  await db
    .update(companies)
    .set({ autopilotPaused: parsed.data.autopilot_paused })
    .where(eq(companies.id, principal.company_id));

  await writeAuditEvent(c.env.DB, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: parsed.data.autopilot_paused ? 'autopilot_paused' : 'autopilot_armed',
    resourceType: 'company',
    resourceId: principal.company_id,
    metadata: { autopilot_paused: parsed.data.autopilot_paused },
  });

  return sendGovernedJson(c, {
    autopilot_paused: parsed.data.autopilot_paused,
  });
});

/**
 * POST /api/v1/crm/autopilot/run
 * Owner-only on-demand Bounded Auto-Pilot tick (applies all 5 guardrails).
 */
crmRoutes.post('/crm/autopilot/run', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (principal.role !== 'owner') {
    return c.json(
      { error: 'Forbidden: only the company owner can run Bounded Auto-Pilot' },
      403,
    );
  }

  const summary = await runBoundedAutopilot(c.env, principal.company_id);
  return sendGovernedJson(c, summary);
});

/**
 * GET /api/v1/crm/suppliers
 */
crmRoutes.get('/crm/suppliers', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canReadObjectType(principal.role, 'supplier')) {
    return c.json({ error: `Forbidden: role ${principal.role} cannot access suppliers` }, 403);
  }

  const db = drizzle(c.env.DB);
  const rows = await db
    .select()
    .from(crmSuppliers)
    .where(eq(crmSuppliers.companyId, principal.company_id))
    .orderBy(desc(crmSuppliers.updatedAt));

  return sendGovernedJson(c, {
    items: rows.map((s) => ({
      id: s.id,
      code: s.code,
      name: s.name,
      email: s.email,
      lead_time_days: s.leadTimeDays,
      source_system: s.sourceSystem,
      created_at: s.createdAt,
      updated_at: s.updatedAt,
    })),
  });
});

/**
 * POST /api/v1/crm/suppliers
 */
crmRoutes.post('/crm/suppliers', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (principal.role !== 'owner') {
    return c.json({ error: 'Forbidden: creating suppliers requires owner role' }, 403);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = CreateSupplierSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid supplier payload', details: parsed.error.flatten() }, 400);
  }

  const db = drizzle(c.env.DB);
  const now = new Date().toISOString();
  const id = randomId('sup');

  await db.insert(crmSuppliers).values({
    id,
    companyId: principal.company_id,
    code: parsed.data.code,
    name: parsed.data.name,
    email: parsed.data.email?.toLowerCase() ?? null,
    leadTimeDays: parsed.data.lead_time_days,
    sourceSystem: 'yastr',
    createdAt: now,
    updatedAt: now,
  });

  await writeAuditEvent(c.env.DB, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'crm_create_supplier',
    resourceType: 'supplier',
    resourceId: id,
    metadata: { code: parsed.data.code, name: parsed.data.name },
  });

  return sendGovernedJson(
    c,
    {
      id,
      code: parsed.data.code,
      name: parsed.data.name,
      email: parsed.data.email?.toLowerCase() ?? null,
      lead_time_days: parsed.data.lead_time_days,
      source_system: 'yastr',
      created_at: now,
      updated_at: now,
    },
    201,
  );
});

/**
 * GET /api/v1/crm/products
 * Note: `cost` is automatically stripped by sendGovernedJson for sales_rep and credit_control.
 */
crmRoutes.get('/crm/products', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (!canReadObjectType(principal.role, 'product')) {
    return c.json({ error: `Forbidden: role ${principal.role} cannot access products` }, 403);
  }

  const db = drizzle(c.env.DB);
  const [rows, suppliers] = await Promise.all([
    db
      .select()
      .from(crmProducts)
      .where(eq(crmProducts.companyId, principal.company_id))
      .orderBy(desc(crmProducts.updatedAt)),
    db.select().from(crmSuppliers).where(eq(crmSuppliers.companyId, principal.company_id)),
  ]);

  const supplierMap = new Map(suppliers.map((s) => [s.id, s]));

  return sendGovernedJson(c, {
    items: rows.map((p) => {
      const marginPct =
        p.sellPricePence > 0
          ? Math.round(((p.sellPricePence - p.costPence) / p.sellPricePence) * 1000) / 10
          : 0;
      return {
        id: p.id,
        sku: p.sku,
        description: p.description,
        category: p.category,
        sell_price: penceToGbp(p.sellPricePence),
        cost: penceToGbp(p.costPence),
        gross_margin_12m: marginPct,
        stock_qty: p.stockQty,
        reorder_point: p.reorderPoint,
        supplier_id: p.supplierId,
        supplier_name: p.supplierId ? (supplierMap.get(p.supplierId)?.name ?? null) : null,
        source_system: p.sourceSystem,
        created_at: p.createdAt,
        updated_at: p.updatedAt,
      };
    }),
  });
});

/**
 * POST /api/v1/crm/products
 */
crmRoutes.post('/crm/products', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (principal.role !== 'owner') {
    return c.json({ error: 'Forbidden: creating products requires owner role' }, 403);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = CreateProductSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid product payload', details: parsed.error.flatten() }, 400);
  }

  const db = drizzle(c.env.DB);
  const now = new Date().toISOString();
  const id = randomId('prd');
  const sellPricePence = gbpToPence(parsed.data.sell_price_gbp);
  const costPence = gbpToPence(parsed.data.cost_gbp);

  await db.insert(crmProducts).values({
    id,
    companyId: principal.company_id,
    sku: parsed.data.sku,
    description: parsed.data.description,
    category: parsed.data.category,
    sellPricePence,
    costPence,
    stockQty: parsed.data.stock_qty,
    reorderPoint: parsed.data.reorder_point,
    supplierId: parsed.data.supplier_id ?? null,
    sourceSystem: 'yastr',
    createdAt: now,
    updatedAt: now,
  });

  const compile = await compileNativePlaybooks(c.env.DB, principal.company_id, todayIso());

  await writeAuditEvent(c.env.DB, {
    companyId: principal.company_id,
    userId: principal.user_id,
    role: principal.role,
    eventType: 'crm_create_product',
    resourceType: 'product',
    resourceId: id,
    metadata: { sku: parsed.data.sku, stock_qty: parsed.data.stock_qty },
  });

  return sendGovernedJson(
    c,
    {
      id,
      sku: parsed.data.sku,
      description: parsed.data.description,
      category: parsed.data.category,
      sell_price: penceToGbp(sellPricePence),
      cost: penceToGbp(costPence),
      stock_qty: parsed.data.stock_qty,
      reorder_point: parsed.data.reorder_point,
      supplier_id: parsed.data.supplier_id ?? null,
      compile,
    },
    201,
  );
});

/**
 * PATCH /api/v1/crm/products/:id
 */
crmRoutes.patch('/crm/products/:id', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (principal.role !== 'owner') {
    return c.json({ error: 'Forbidden: updating products requires owner role' }, 403);
  }

  const productId = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = UpdateProductSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'Invalid product update payload', details: parsed.error.flatten() }, 400);
  }

  const db = drizzle(c.env.DB);
  const [existing] = await db
    .select()
    .from(crmProducts)
    .where(and(eq(crmProducts.companyId, principal.company_id), eq(crmProducts.id, productId)))
    .limit(1);

  if (!existing) {
    return c.json({ error: 'Product not found' }, 404);
  }

  const now = new Date().toISOString();
  const nextSell = parsed.data.sell_price_gbp !== undefined ? gbpToPence(parsed.data.sell_price_gbp) : existing.sellPricePence;
  const nextCost = parsed.data.cost_gbp !== undefined ? gbpToPence(parsed.data.cost_gbp) : existing.costPence;
  const nextStock = parsed.data.stock_qty ?? existing.stockQty;
  const nextReorder = parsed.data.reorder_point ?? existing.reorderPoint;

  await db
    .update(crmProducts)
    .set({
      description: parsed.data.description ?? existing.description,
      category: parsed.data.category ?? existing.category,
      sellPricePence: nextSell,
      costPence: nextCost,
      stockQty: nextStock,
      reorderPoint: nextReorder,
      supplierId: parsed.data.supplier_id !== undefined ? parsed.data.supplier_id : existing.supplierId,
      updatedAt: now,
    })
    .where(and(eq(crmProducts.companyId, principal.company_id), eq(crmProducts.id, productId)));

  const compile = await compileNativePlaybooks(c.env.DB, principal.company_id, todayIso());

  return sendGovernedJson(c, {
    id: existing.id,
    sku: existing.sku,
    sell_price: penceToGbp(nextSell),
    cost: penceToGbp(nextCost),
    stock_qty: nextStock,
    reorder_point: nextReorder,
    compile,
  });
});

/**
 * POST /api/v1/crm/demo-seed
 * Owner-only idempotent sample UK wholesale dataset loader for quickstart & evaluation.
 */
crmRoutes.post('/crm/demo-seed', requireAuth, async (c) => {
  const principal = getPrincipal(c);
  if (principal.role !== 'owner') {
    return c.json({ error: 'Forbidden: loading sample data requires owner role' }, 403);
  }

  const summary = await seedSampleCompanyLedger(
    c.env.DB,
    principal.company_id,
    principal.user_id,
    principal.role,
    todayIso(),
  );

  return sendGovernedJson(c, summary, 201);
});
