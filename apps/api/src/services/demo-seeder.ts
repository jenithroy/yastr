import { addDaysIso } from '@yastr/ontology';
import { writeCompanySnapshots } from './customer-history.js';
import { runGatedNativeCompile, summarizeDqGates } from './gated-compile.js';
import { writeAuditEvent } from '../middleware/audit.js';

export interface DemoSeedSummary {
  customers_seeded: number;
  invoices_seeded: number;
  payments_seeded: number;
  orders_seeded: number;
  products_seeded: number;
  suppliers_seeded: number;
  tasks_seeded: number;
  verified_outcomes_seeded: number;
  history_snapshots: {
    customers: number;
    daily_rows: number;
    backfill_rows: number;
  };
  dq_gates: ReturnType<typeof summarizeDqGates>;
  compile: {
    overdue_actions_upserted: number;
    dormant_actions_upserted: number;
    credit_breach_actions_upserted: number;
    stockout_actions_upserted: number;
    margin_erosion_actions_upserted: number;
    frozen: boolean;
  };
}

/**
 * Idempotently populates a realistic UK wholesale distributor dataset into the native D1 ledger
 * so all 5 playbooks (Overdue, Dormant, Credit Limit Breach, Stockout Risk, Margin Erosion),
 * Payment Drift, 16-week Exposure History, and closed-loop Verified £ Recovery work end-to-end.
 */
export async function seedSampleCompanyLedger(
  d1: D1Database,
  companyId: string,
  userId: string,
  role: string,
  asOfDate: string = new Date().toISOString().slice(0, 10),
): Promise<DemoSeedSummary> {
  const nowIso = new Date().toISOString();
  const id = (suffix: string) => `demo_${companyId.slice(0, 12)}_${suffix}`;

  const customers = [
    {
      id: id('cust_oakwood'),
      name: 'Oakwood Joinery Ltd',
      postcode: 'RG1 4AB',
      terms: 30,
      creditLimit: 1_500_000, // £15,000
      repCode: 'REP_A',
      contact: 'Sarah Jenkins',
      email: 'accounts@oakwoodjoinery.example',
      phone: '0118 900 1101',
    },
    {
      id: id('cust_thames_mech'),
      name: 'Thames Mechanical Services',
      postcode: 'SL1 2CD',
      terms: 30,
      creditLimit: 2_000_000, // £20,000
      repCode: 'REP_A',
      contact: 'David Mercer',
      email: 'finance@thamesmech.example',
      phone: '01753 500 2202',
    },
    {
      id: id('cust_berkshire_civil'),
      name: 'Berkshire Civil Engineering',
      postcode: 'RG14 5EF',
      terms: 30,
      creditLimit: 1_000_000, // £10,000 (will breach at £11,400 = 114%)
      repCode: 'REP_B',
      contact: 'Claire Thornton',
      email: 'ap@berkshirecivil.example',
      phone: '01635 400 3303',
    },
    {
      id: id('cust_henley_plumb'),
      name: 'Henley Plumbing & Heating',
      postcode: 'RG9 1GH',
      terms: 30,
      creditLimit: 800_000, // £8,000
      repCode: 'REP_A',
      contact: 'Tom Patel',
      email: 'buyer@henleyplumbing.example',
      phone: '01491 500 4404',
    },
    {
      id: id('cust_reading_ind'),
      name: 'Reading Industrial Supplies',
      postcode: 'RG2 0JK',
      terms: 30,
      creditLimit: 1_200_000, // £12,000
      repCode: 'REP_B',
      contact: 'Hannah Wright',
      email: 'purchasing@readingindustrial.example',
      phone: '0118 900 5505',
    },
    {
      id: id('cust_windsor_build'),
      name: 'Windsor Building Group',
      postcode: 'SL4 1LM',
      terms: 30,
      creditLimit: 1_800_000, // £18,000
      repCode: 'REP_B',
      contact: 'Marcus Reid',
      email: 'accounts@windsorbuilding.example',
      phone: '01753 800 6606',
    },
  ];

  let customersSeeded = 0;
  for (const c of customers) {
    const res = await d1
      .prepare(
        `INSERT OR IGNORE INTO crm_customers
         (id, company_id, name, postcode, terms_days, credit_limit_pence, max_discount, rep_code, source_system, dispute_paused, dispute_reason, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 10, ?7, 'yastr', 0, NULL, ?8, ?8)`,
      )
      .bind(c.id, companyId, c.name, c.postcode, c.terms, c.creditLimit, c.repCode, nowIso)
      .run();
    if (Number(res.meta?.changes ?? 0) === 1) customersSeeded++;

    await d1
      .prepare(
        `INSERT OR IGNORE INTO crm_contacts
         (id, company_id, customer_id, person, email, phone, notes, is_primary, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'Sample primary contact', 1, ?7)`,
      )
      .bind(id(`cnt_${c.id.slice(-8)}`), companyId, c.id, c.contact, c.email, c.phone, nowIso)
      .run();
  }

  // Suppliers & Products (triggers stockout_risk + margin_erosion + healthy inventory)
  const suppliers = [
    {
      id: id('sup_midlands'),
      code: 'SUP-MID',
      name: 'Midlands Brass Foundry',
      email: 'orders@midlandsbrass.example',
      leadDays: 5,
    },
    {
      id: id('sup_nordic'),
      code: 'SUP-NRD',
      name: 'Nordic Hydronics UK',
      email: 'supply@nordichydronics.example',
      leadDays: 10,
    },
  ];

  let suppliersSeeded = 0;
  for (const s of suppliers) {
    const res = await d1
      .prepare(
        `INSERT OR IGNORE INTO crm_suppliers
         (id, company_id, code, name, email, lead_time_days, source_system, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'yastr', ?7, ?7)`,
      )
      .bind(s.id, companyId, s.code, s.name, s.email, s.leadDays, nowIso)
      .run();
    if (Number(res.meta?.changes ?? 0) === 1) suppliersSeeded++;
  }

  const products = [
    {
      id: id('prd_vlv22'),
      sku: 'VLV-22BR',
      description: '22mm Heavy Brass Ball Valve',
      category: 'Valves',
      sellPence: 2_450, // £24.50
      costPence: 1_450, // £14.50 (40.8% margin - healthy)
      stockQty: 3, // below reorderPoint 20 -> stockout_risk
      reorderPoint: 20,
      supplierId: id('sup_midlands'),
    },
    {
      id: id('prd_pmp400'),
      sku: 'PMP-400X',
      description: 'Commercial Circulator Pump 400W',
      category: 'Pumps',
      sellPence: 14_500, // £145.00
      costPence: 12_800, // £128.00 (11.7% margin < 20% floor -> margin_erosion)
      stockQty: 18,
      reorderPoint: 8,
      supplierId: id('sup_nordic'),
    },
    {
      id: id('prd_cop15'),
      sku: 'COP-15M',
      description: '15mm Copper Pipe Bundle (30m)',
      category: 'Pipework',
      sellPence: 9_800, // £98.00
      costPence: 6_600, // £66.00 (32.7% margin)
      stockQty: 64,
      reorderPoint: 25,
      supplierId: id('sup_midlands'),
    },
    {
      id: id('prd_rad600'),
      sku: 'RAD-600K2',
      description: 'Type 22 Steel Panel Radiator 600x1000',
      category: 'Heating',
      sellPence: 11_200, // £112.00
      costPence: 7_400, // £74.00 (33.9% margin)
      stockQty: 32,
      reorderPoint: 12,
      supplierId: id('sup_nordic'),
    },
  ];

  let productsSeeded = 0;
  for (const p of products) {
    const res = await d1
      .prepare(
        `INSERT OR IGNORE INTO crm_products
         (id, company_id, sku, description, category, sell_price_pence, cost_pence, stock_qty, reorder_point, supplier_id, source_system, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'yastr', ?11, ?11)`,
      )
      .bind(
        p.id,
        companyId,
        p.sku,
        p.description,
        p.category,
        p.sellPence,
        p.costPence,
        p.stockQty,
        p.reorderPoint,
        p.supplierId,
        nowIso,
      )
      .run();
    if (Number(res.meta?.changes ?? 0) === 1) productsSeeded++;
  }

  // Orders (active + 2 dormant accounts silent 68-82 days)
  const orders = [
    { id: id('ord_1'), cust: id('cust_oakwood'), num: 'ORD-2401', daysAgo: 22, total: 420_000 },
    { id: id('ord_2'), cust: id('cust_thames_mech'), num: 'ORD-2402', daysAgo: 15, total: 580_000 },
    { id: id('ord_3'), cust: id('cust_berkshire_civil'), num: 'ORD-2403', daysAgo: 10, total: 640_000 },
    { id: id('ord_4'), cust: id('cust_henley_plumb'), num: 'ORD-2310', daysAgo: 125, total: 210_000 },
    { id: id('ord_5'), cust: id('cust_henley_plumb'), num: 'ORD-2344', daysAgo: 72, total: 245_000 }, // dormant
    { id: id('ord_6'), cust: id('cust_reading_ind'), num: 'ORD-2298', daysAgo: 140, total: 340_000 },
    { id: id('ord_7'), cust: id('cust_reading_ind'), num: 'ORD-2339', daysAgo: 84, total: 310_000 }, // dormant
    { id: id('ord_8'), cust: id('cust_windsor_build'), num: 'ORD-2410', daysAgo: 12, total: 495_000 },
  ];

  let ordersSeeded = 0;
  for (const o of orders) {
    const res = await d1
      .prepare(
        `INSERT OR IGNORE INTO crm_orders
         (id, company_id, customer_id, order_number, order_date, total_pence, status, notes, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'fulfilled', 'Sample wholesale order', ?7)`,
      )
      .bind(o.id, companyId, o.cust, o.num, addDaysIso(asOfDate, -o.daysAgo), o.total, nowIso)
      .run();
    if (Number(res.meta?.changes ?? 0) === 1) ordersSeeded++;
  }

  // Historical paid invoices + open overdue invoices + credit breach invoices
  // Thames Mechanical has clear Payment Drift: early invoices paid 1-2d late, recent 3 paid 20-26d late!
  const invoices: Array<{
    id: string;
    cust: string;
    num: string;
    invDaysAgo: number;
    dueDaysAgo: number;
    amount: number;
    open: number;
    status: 'open' | 'partial' | 'paid';
    paidDaysAgo?: number;
  }> = [
    // Thames Mechanical baseline (paid promptly)
    { id: id('inv_tm_1'), cust: id('cust_thames_mech'), num: 'INV-8801', invDaysAgo: 170, dueDaysAgo: 140, amount: 380_000, open: 0, status: 'paid', paidDaysAgo: 139 },
    { id: id('inv_tm_2'), cust: id('cust_thames_mech'), num: 'INV-8834', invDaysAgo: 150, dueDaysAgo: 120, amount: 410_000, open: 0, status: 'paid', paidDaysAgo: 118 },
    { id: id('inv_tm_3'), cust: id('cust_thames_mech'), num: 'INV-8872', invDaysAgo: 130, dueDaysAgo: 100, amount: 395_000, open: 0, status: 'paid', paidDaysAgo: 99 },
    // Thames Mechanical recent drift (paid 20-25 days late)
    { id: id('inv_tm_4'), cust: id('cust_thames_mech'), num: 'INV-8940', invDaysAgo: 88, dueDaysAgo: 58, amount: 460_000, open: 0, status: 'paid', paidDaysAgo: 36 },
    { id: id('inv_tm_5'), cust: id('cust_thames_mech'), num: 'INV-8978', invDaysAgo: 66, dueDaysAgo: 36, amount: 520_000, open: 0, status: 'paid', paidDaysAgo: 13 },
    { id: id('inv_tm_6'), cust: id('cust_thames_mech'), num: 'INV-9012', invDaysAgo: 52, dueDaysAgo: 22, amount: 490_000, open: 0, status: 'paid', paidDaysAgo: 2 },
    // Thames Mechanical current overdue
    { id: id('inv_tm_open'), cust: id('cust_thames_mech'), num: 'INV-9104', invDaysAgo: 44, dueDaysAgo: 14, amount: 580_000, open: 580_000, status: 'open' },

    // Oakwood Joinery (1 recovered historically + 1 currently overdue)
    { id: id('inv_oak_paid'), cust: id('cust_oakwood'), num: 'INV-8995', invDaysAgo: 62, dueDaysAgo: 32, amount: 245_000, open: 0, status: 'paid', paidDaysAgo: 19 },
    { id: id('inv_oak_open'), cust: id('cust_oakwood'), num: 'INV-9118', invDaysAgo: 51, dueDaysAgo: 21, amount: 420_000, open: 420_000, status: 'open' },

    // Windsor Building (1 recovered recently + 1 current not yet due)
    { id: id('inv_win_paid'), cust: id('cust_windsor_build'), num: 'INV-9030', invDaysAgo: 48, dueDaysAgo: 18, amount: 189_000, open: 0, status: 'paid', paidDaysAgo: 5 },
    { id: id('inv_win_open'), cust: id('cust_windsor_build'), num: 'INV-9142', invDaysAgo: 12, dueDaysAgo: -18, amount: 495_000, open: 495_000, status: 'open' },

    // Berkshire Civil Engineering (Credit Limit Breach: £10k limit vs £11.4k open)
    { id: id('inv_brk_1'), cust: id('cust_berkshire_civil'), num: 'INV-9088', invDaysAgo: 42, dueDaysAgo: 12, amount: 500_000, open: 500_000, status: 'open' },
    { id: id('inv_brk_2'), cust: id('cust_berkshire_civil'), num: 'INV-9131', invDaysAgo: 10, dueDaysAgo: -20, amount: 640_000, open: 640_000, status: 'open' },
  ];

  let invoicesSeeded = 0;
  let paymentsSeeded = 0;
  for (const inv of invoices) {
    const res = await d1
      .prepare(
        `INSERT OR IGNORE INTO crm_invoices
         (id, company_id, customer_id, order_id, invoice_number, invoice_date, due_date, amount_pence, open_balance_pence, status, created_at, updated_at)
         VALUES (?1, ?2, ?3, NULL, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)`,
      )
      .bind(
        inv.id,
        companyId,
        inv.cust,
        inv.num,
        addDaysIso(asOfDate, -inv.invDaysAgo),
        addDaysIso(asOfDate, -inv.dueDaysAgo),
        inv.amount,
        inv.open,
        inv.status,
        nowIso,
      )
      .run();
    if (Number(res.meta?.changes ?? 0) === 1) invoicesSeeded++;

    if (inv.paidDaysAgo !== undefined) {
      const pRes = await d1
        .prepare(
          `INSERT OR IGNORE INTO crm_payments
           (id, company_id, customer_id, invoice_id, payment_date, amount_pence, reference, created_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
        )
        .bind(
          id(`pay_${inv.num}`),
          companyId,
          inv.cust,
          inv.id,
          addDaysIso(asOfDate, -inv.paidDaysAgo),
          inv.amount,
          `BACS-${inv.num}`,
          nowIso,
        )
        .run();
      if (Number(pRes.meta?.changes ?? 0) === 1) paymentsSeeded++;
    }
  }

  // 2 Verified Closed-Loop Resolved Actions + Outcomes across 2 separate weeks (£4,340 verified recovered!)
  const verifiedRecoveries = [
    {
      actionId: id('act_rec_1'),
      outcomeId: id('out_rec_1'),
      decisionId: id('dec_rec_1'),
      custId: id('cust_oakwood'),
      custName: 'Oakwood Joinery Ltd',
      repCode: 'REP_A',
      invNum: 'INV-8995',
      amount: 245_000, // £2,450
      detectedDate: `${addDaysIso(asOfDate, -19)}T11:20:00.000Z`,
    },
    {
      actionId: id('act_rec_2'),
      outcomeId: id('out_rec_2'),
      decisionId: id('dec_rec_2'),
      custId: id('cust_windsor_build'),
      custName: 'Windsor Building Group',
      repCode: 'REP_B',
      invNum: 'INV-9030',
      amount: 189_000, // £1,890
      detectedDate: `${addDaysIso(asOfDate, -5)}T14:05:00.000Z`,
    },
  ];

  let verifiedOutcomesSeeded = 0;
  for (const r of verifiedRecoveries) {
    await d1
      .prepare(
        `INSERT OR IGNORE INTO actions
         (id, company_id, playbook, action_type, subject_type, subject_id, subject_name, rep_code, title, impact_pence, urgency, status, evidence_json, draft_json, scheduled_for, run_id, created_at, updated_at, rule_version)
         VALUES (?1, ?2, 'overdue_invoices', 'send_email', 'customer', ?3, ?4, ?5, ?6, ?7, 'high', 'resolved', ?8, ?9, NULL, 'demo_seed', ?10, ?10, 1)`,
      )
      .bind(
        r.actionId,
        companyId,
        r.custId,
        r.custName,
        r.repCode,
        `Chase overdue invoice ${r.invNum} (£${(r.amount / 100).toLocaleString('en-GB', { minimumFractionDigits: 2 })})`,
        r.amount,
        JSON.stringify([
          { label: 'Invoice', value: r.invNum },
          { label: 'Source', value: 'yastr native ledger' },
        ]),
        JSON.stringify({
          to: 'accounts@customer.example',
          contact_name: 'Accounts Payable',
          subject: `Overdue invoice ${r.invNum}`,
          body: `Reminder for ${r.invNum}.`,
        }),
        r.detectedDate,
      )
      .run();

    await d1
      .prepare(
        `INSERT OR IGNORE INTO action_decisions
         (id, company_id, action_id, user_id, decision, edited_draft_json, note, email_message_id, delivery_mode, created_at)
         VALUES (?1, ?2, ?3, ?4, 'approve', NULL, 'Approved chase', ?5, 'dry_run', ?6)`,
      )
      .bind(r.decisionId, companyId, r.actionId, userId, `msg_${r.invNum}`, r.detectedDate)
      .run();

    const oRes = await d1
      .prepare(
        `INSERT OR IGNORE INTO action_outcomes
         (id, company_id, action_id, outcome_type, recovered_pence, evidence_json, detected_run_id, detected_at)
         VALUES (?1, ?2, ?3, 'invoice_paid', ?4, ?5, 'demo_seed', ?6)`,
      )
      .bind(
        r.outcomeId,
        companyId,
        r.actionId,
        r.amount,
        JSON.stringify({ invoice_number: r.invNum, source: 'bacs_payment' }),
        r.detectedDate,
      )
      .run();
    if (Number(oRes.meta?.changes ?? 0) === 1) verifiedOutcomesSeeded++;
  }

  // 2 Realistic Follow-Up Tasks
  const tasks = [
    {
      id: id('tsk_1'),
      custId: id('cust_berkshire_civil'),
      custName: 'Berkshire Civil Engineering',
      repCode: 'REP_B',
      title: 'Confirm credit limit increase or part-payment before next dispatch',
      dueDate: addDaysIso(asOfDate, 2),
    },
    {
      id: id('tsk_2'),
      custId: id('cust_thames_mech'),
      custName: 'Thames Mechanical Services',
      repCode: 'REP_A',
      title: 'Call Finance Director regarding 22-day payment drift',
      dueDate: addDaysIso(asOfDate, 1),
    },
  ];

  let tasksSeeded = 0;
  for (const t of tasks) {
    const res = await d1
      .prepare(
        `INSERT OR IGNORE INTO crm_tasks
         (id, company_id, customer_id, customer_name, assigned_rep_code, title, due_date, status, created_by, created_at, completed_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'open', ?8, ?9, NULL)`,
      )
      .bind(t.id, companyId, t.custId, t.custName, t.repCode, t.title, t.dueDate, userId, nowIso)
      .run();
    if (Number(res.meta?.changes ?? 0) === 1) tasksSeeded++;
  }

  // Run REAL DQ circuit breakers, REAL 5-playbook compiler, and REAL 16-week metric history backfill
  const { dq, compile } = await runGatedNativeCompile(d1, companyId, asOfDate, {
    sourceLabel: 'demo_seed',
  });
  const history = await writeCompanySnapshots(d1, companyId, {
    asOfDate,
    backfillWeeks: 16,
    rebuildBackfill: true,
  });

  await writeAuditEvent(d1, {
    companyId,
    userId,
    role,
    eventType: 'crm_demo_seed',
    resourceType: 'company',
    resourceId: companyId,
    metadata: {
      customers_seeded: customersSeeded,
      invoices_seeded: invoicesSeeded,
      products_seeded: productsSeeded,
      verified_outcomes_seeded: verifiedOutcomesSeeded,
    },
  });

  return {
    customers_seeded: customersSeeded,
    invoices_seeded: invoicesSeeded,
    payments_seeded: paymentsSeeded,
    orders_seeded: ordersSeeded,
    products_seeded: productsSeeded,
    suppliers_seeded: suppliersSeeded,
    tasks_seeded: tasksSeeded,
    verified_outcomes_seeded: verifiedOutcomesSeeded,
    history_snapshots: {
      customers: history.customers,
      daily_rows: history.daily_rows,
      backfill_rows: history.backfill_rows,
    },
    dq_gates: summarizeDqGates(dq),
    compile: {
      overdue_actions_upserted: compile.overdue_actions_upserted,
      dormant_actions_upserted: compile.dormant_actions_upserted,
      credit_breach_actions_upserted: compile.credit_breach_actions_upserted,
      stockout_actions_upserted: compile.stockout_actions_upserted,
      margin_erosion_actions_upserted: compile.margin_erosion_actions_upserted,
      frozen: compile.frozen,
    },
  };
}
