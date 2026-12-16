import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type SnapshotWave = 'day_1' | 'day_2';

export interface RawSnapshotTables {
  accounts: Record<string, string | number | boolean | null>[];
  contacts: Record<string, string | number | boolean | null>[];
  reps: Record<string, string | number | boolean | null>[];
  suppliers: Record<string, string | number | boolean | null>[];
  products: Record<string, string | number | boolean | null>[];
  orders: Record<string, string | number | boolean | null>[];
  order_lines: Record<string, string | number | boolean | null>[];
  invoices: Record<string, string | number | boolean | null>[];
  payments: Record<string, string | number | boolean | null>[];
}

function addDays(isoDate: string, deltaDays: number): string {
  const dt = new Date(`${isoDate}T00:00:00.000Z`);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

function csvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

const TABLE_HEADERS: Record<keyof RawSnapshotTables, string[]> = {
  accounts: ['source_system', 'source_id', 'erp_account_no', 'customer_name', 'postcode', 'terms_days', 'credit_limit', 'max_discount', 'rep_code', 'synced_at'],
  contacts: ['source_system', 'source_id', 'account_source_id', 'person', 'email', 'phone', 'notes', 'is_primary', 'synced_at'],
  reps: ['source_system', 'source_id', 'code', 'name', 'user_id', 'synced_at'],
  suppliers: ['source_system', 'source_id', 'code', 'name', 'lead_time_days', 'synced_at'],
  products: ['source_system', 'source_id', 'sku', 'description', 'category', 'sell_price', 'cost', 'stock_qty', 'supplier_source_id', 'synced_at'],
  orders: ['source_system', 'source_id', 'account_source_id', 'order_number', 'order_date', 'total_amount', 'synced_at'],
  order_lines: ['source_system', 'source_id', 'order_source_id', 'account_source_id', 'product_source_id', 'sku', 'qty', 'unit_price', 'discount_pct', 'cost_at_sale', 'line_total', 'synced_at'],
  invoices: ['source_system', 'source_id', 'account_source_id', 'invoice_number', 'invoice_date', 'due_date', 'amount', 'open_balance', 'synced_at'],
  payments: ['source_system', 'source_id', 'invoice_source_id', 'account_source_id', 'payment_date', 'amount', 'synced_at'],
};

export function rowsToCsv(
  rows: Record<string, string | number | boolean | null>[],
  explicitHeaders?: string[],
): string {
  const headers = explicitHeaders ?? (rows[0] ? Object.keys(rows[0]) : []);
  if (headers.length === 0) return '';
  const lines = [headers.join(',')];
  for (const row of rows) {
    lines.push(headers.map((h) => csvCell(row[h])).join(','));
  }
  return `${lines.join('\n')}\n`;
}

export function buildThamesSnapshot(wave: SnapshotWave): {
  asOfDate: string;
  syncedAt: string;
  tables: RawSnapshotTables;
} {
  const asOfDate = wave === 'day_1' ? '2026-12-16' : '2026-12-17';
  const syncedAt = `${asOfDate}T02:00:00.000Z`;

  const reps = [
    { source_system: 'sage50', source_id: 'REP_A', code: 'REP_A', name: 'Alice Patel', user_id: 'usr_thames_alice', synced_at: syncedAt },
    { source_system: 'sage50', source_id: 'REP_B', code: 'REP_B', name: 'Bob Turner', user_id: 'usr_thames_bob', synced_at: syncedAt },
  ];

  const suppliers = [
    { source_system: 'sage50', source_id: 'SUP-01', code: 'SUP-01', name: 'Midlands Fasteners Ltd', lead_time_days: 5, synced_at: syncedAt },
    { source_system: 'sage50', source_id: 'SUP-02', code: 'SUP-02', name: 'Severn Electrical Co', lead_time_days: 10, synced_at: syncedAt },
    { source_system: 'sage50', source_id: 'SUP-03', code: 'SUP-03', name: 'Cotswold Timber & Board', lead_time_days: 7, synced_at: syncedAt },
  ];

  const products = [
    { source_system: 'sage50', source_id: 'PRD-01', sku: 'FST-M10-100', description: 'M10 Hex Bolts Galvanised (Box 100)', category: 'Fasteners', sell_price: 24.5, cost: 14.2, stock_qty: 420, supplier_source_id: 'SUP-01', synced_at: syncedAt },
    { source_system: 'sage50', source_id: 'PRD-02', sku: 'FST-ANC-50', description: 'Heavy Duty Sleeve Anchors (Box 50)', category: 'Fasteners', sell_price: 38.0, cost: 22.8, stock_qty: 185, supplier_source_id: 'SUP-01', synced_at: syncedAt },
    { source_system: 'sage50', source_id: 'PRD-03', sku: 'ELC-CAB-25', description: '2.5mm Twin & Earth Cable 100m Drum', category: 'Electrical', sell_price: 96.0, cost: 64.0, stock_qty: 74, supplier_source_id: 'SUP-02', synced_at: syncedAt },
    { source_system: 'sage50', source_id: 'PRD-04', sku: 'ELC-CU-12W', description: '12-Way Dual RCD Consumer Unit', category: 'Electrical', sell_price: 145.0, cost: 92.0, stock_qty: 36, supplier_source_id: 'SUP-02', synced_at: syncedAt },
    { source_system: 'sage50', source_id: 'PRD-05', sku: 'TMB-PLY-18', description: '18mm Structural Hardwood Ply 2440x1220', category: 'Timber', sell_price: 44.0, cost: 29.5, stock_qty: 260, supplier_source_id: 'SUP-03', synced_at: syncedAt },
    { source_system: 'sage50', source_id: 'PRD-06', sku: 'TMB-CLS-38', description: 'C16 Treated CLS Timber 38x63mm 2.4m (Pack 10)', category: 'Timber', sell_price: 52.0, cost: 34.0, stock_qty: 190, supplier_source_id: 'SUP-03', synced_at: syncedAt },
    { source_system: 'sage50', source_id: 'PRD-07', sku: 'SAF-CON-10', description: 'High-Vis Road Cones 750mm (Pack 10)', category: 'Site Safety', sell_price: 88.0, cost: 51.0, stock_qty: 65, supplier_source_id: 'SUP-01', synced_at: syncedAt },
    { source_system: 'sage50', source_id: 'PRD-08', sku: 'ELC-LED-50W', description: '50W IP65 LED Site Floodlight', category: 'Electrical', sell_price: 34.0, cost: 19.5, stock_qty: 140, supplier_source_id: 'SUP-02', synced_at: syncedAt },
  ];

  // 12 golden customers represented by 14 raw accounts (2 intentional cross-system duplicates)
  const accounts = [
    // REP_A customers (6 golden)
    { source_system: 'sage50', source_id: 'SAGE-1042', erp_account_no: 'OAK001', customer_name: 'Oakwood Builders Ltd', postcode: 'RG1 4AB', terms_days: 30, credit_limit: 25000, max_discount: 10, rep_code: 'REP_A', synced_at: syncedAt },
    // Intentional duplicate in legacy_csv that resolves to Oakwood Builders Ltd golden_id
    { source_system: 'legacy_csv', source_id: 'CSV-OAK01', erp_account_no: 'LEG-OAK', customer_name: 'Oakwood Builders Ltd.', postcode: 'rg14ab', terms_days: 30, credit_limit: 25000, max_discount: 10, rep_code: 'REP_A', synced_at: syncedAt },
    { source_system: 'sage50', source_id: 'SAGE-1043', erp_account_no: 'RCP002', customer_name: 'Reading Commercial Plumbing', postcode: 'RG2 0TD', terms_days: 30, credit_limit: 15000, max_discount: 8, rep_code: 'REP_A', synced_at: syncedAt },
    { source_system: 'sage50', source_id: 'SAGE-1044', erp_account_no: 'WCS003', customer_name: 'Windsor Construction Services', postcode: 'SL4 1EZ', terms_days: 30, credit_limit: 40000, max_discount: 12, rep_code: 'REP_A', synced_at: syncedAt },
    { source_system: 'sage50', source_id: 'SAGE-1045', erp_account_no: 'MPM004', customer_name: 'Maidenhead Property Maintenance', postcode: 'SL6 1QR', terms_days: 30, credit_limit: 18000, max_discount: 8, rep_code: 'REP_A', synced_at: syncedAt },
    { source_system: 'sage50', source_id: 'SAGE-1046', erp_account_no: 'BRK005', customer_name: 'Bracknell Joinery Works', postcode: 'RG12 1AA', terms_days: 30, credit_limit: 22000, max_discount: 10, rep_code: 'REP_A', synced_at: syncedAt },
    { source_system: 'sage50', source_id: 'SAGE-1047', erp_account_no: 'WOK006', customer_name: 'Wokingham Roofing & Cladding', postcode: 'RG40 1XS', terms_days: 30, credit_limit: 20000, max_discount: 10, rep_code: 'REP_A', synced_at: syncedAt },

    // REP_B customers (6 golden)
    { source_system: 'sage50', source_id: 'SAGE-2019', erp_account_no: 'BEC007', customer_name: 'Berkshire Electrical Contractors', postcode: 'SL1 2PQ', terms_days: 30, credit_limit: 35000, max_discount: 12, rep_code: 'REP_B', synced_at: syncedAt },
    // Intentional duplicate in legacy_csv that resolves to Berkshire Electrical Contractors golden_id
    { source_system: 'legacy_csv', source_id: 'CSV-BERK02', erp_account_no: 'LEG-BEC', customer_name: 'Berkshire Electrical Contractors', postcode: 'sl1 2pq', terms_days: 30, credit_limit: 35000, max_discount: 12, rep_code: 'REP_B', synced_at: syncedAt },
    { source_system: 'sage50', source_id: 'SAGE-2020', erp_account_no: 'HFG008', customer_name: 'Henley Fit-Out Group', postcode: 'RG9 1AT', terms_days: 30, credit_limit: 15000, max_discount: 7, rep_code: 'REP_B', synced_at: syncedAt },
    { source_system: 'sage50', source_id: 'SAGE-2021', erp_account_no: 'OCG009', customer_name: 'Oxfordshire Civils & Groundworks', postcode: 'OX1 1DP', terms_days: 30, credit_limit: 45000, max_discount: 12, rep_code: 'REP_B', synced_at: syncedAt },
    { source_system: 'sage50', source_id: 'SAGE-2022', erp_account_no: 'NWB010', customer_name: 'Newbury Mechanical Services', postcode: 'RG14 5EN', terms_days: 30, credit_limit: 30000, max_discount: 10, rep_code: 'REP_B', synced_at: syncedAt },
    { source_system: 'sage50', source_id: 'SAGE-2023', erp_account_no: 'ABG011', customer_name: 'Abingdon Interiors Ltd', postcode: 'OX14 3HG', terms_days: 30, credit_limit: 16000, max_discount: 8, rep_code: 'REP_B', synced_at: syncedAt },
    { source_system: 'sage50', source_id: 'SAGE-2024', erp_account_no: 'DID012', customer_name: 'Didcot Solar & Renewables', postcode: 'OX11 7WB', terms_days: 30, credit_limit: 28000, max_discount: 10, rep_code: 'REP_B', synced_at: syncedAt },
  ];

  const contacts = [
    { source_system: 'sage50', source_id: 'CNT-01', account_source_id: 'SAGE-1042', person: 'Hannah Brooks', email: 'accounts@oakwoodbuilders.example', phone: '0118 900 1001', notes: 'Prefers consolidated invoice PDFs', is_primary: true, synced_at: syncedAt },
    { source_system: 'sage50', source_id: 'CNT-02', account_source_id: 'SAGE-1043', person: 'Liam Walsh', email: 'finance@readingplumbing.example', phone: '0118 900 1002', notes: 'Accounts payable Tue/Thu', is_primary: true, synced_at: syncedAt },
    { source_system: 'sage50', source_id: 'CNT-03', account_source_id: 'SAGE-1044', person: 'David Miller', email: 'purchasing@windsorconstruction.example', phone: '01753 900 1003', notes: 'Monthly site supply buyer', is_primary: true, synced_at: syncedAt },
    { source_system: 'sage50', source_id: 'CNT-04', account_source_id: 'SAGE-1045', person: 'Sophie Grant', email: 'orders@maidenheadprop.example', phone: '01628 900 1004', notes: 'Maintenance contracts lead', is_primary: true, synced_at: syncedAt },
    { source_system: 'sage50', source_id: 'CNT-05', account_source_id: 'SAGE-1046', person: 'Tom Ellis', email: 'tom@bracknelljoinery.example', phone: '01344 900 1005', notes: '', is_primary: true, synced_at: syncedAt },
    { source_system: 'sage50', source_id: 'CNT-06', account_source_id: 'SAGE-1047', person: 'Rachel Cooper', email: 'rachel@wokinghamroofing.example', phone: '0118 900 1006', notes: '', is_primary: true, synced_at: syncedAt },
    { source_system: 'sage50', source_id: 'CNT-07', account_source_id: 'SAGE-2019', person: 'Paul Jenkins', email: 'ap@berkshireelectrical.example', phone: '01753 900 2001', notes: 'Requires PO number on chase emails', is_primary: true, synced_at: syncedAt },
    { source_system: 'sage50', source_id: 'CNT-08', account_source_id: 'SAGE-2020', person: 'Chloe Ward', email: 'accounts@henleyfitout.example', phone: '01491 900 2002', notes: '', is_primary: true, synced_at: syncedAt },
    { source_system: 'sage50', source_id: 'CNT-09', account_source_id: 'SAGE-2021', person: 'Mark Davies', email: 'procurement@oxcivils.example', phone: '01865 900 2003', notes: 'Key account buyer', is_primary: true, synced_at: syncedAt },
    { source_system: 'sage50', source_id: 'CNT-10', account_source_id: 'SAGE-2022', person: 'Emma Hughes', email: 'emma@newburymech.example', phone: '01635 900 2004', notes: '', is_primary: true, synced_at: syncedAt },
    { source_system: 'sage50', source_id: 'CNT-11', account_source_id: 'SAGE-2023', person: 'Oliver Scott', email: 'oliver@abingdoninteriors.example', phone: '01235 900 2005', notes: '', is_primary: true, synced_at: syncedAt },
    { source_system: 'sage50', source_id: 'CNT-12', account_source_id: 'SAGE-2024', person: 'Priya Nair', email: 'priya@didcotsolar.example', phone: '01235 900 2006', notes: '', is_primary: true, synced_at: syncedAt },
  ];

  const orders: Record<string, string | number | boolean | null>[] = [];
  const order_lines: Record<string, string | number | boolean | null>[] = [];
  let ordCounter = 1000;
  let lineCounter = 5000;

  const addOrder = (
    sourceSystem: string,
    accountSourceId: string,
    orderDate: string,
    items: Array<{ productIdx: number; qty: number; discountPct?: number }>,
    explicitOrderNo?: string,
  ) => {
    ordCounter += 1;
    const orderId = explicitOrderNo ?? `ORD-${ordCounter}`;
    let total = 0;
    for (const item of items) {
      lineCounter += 1;
      const prod = products[item.productIdx]!;
      const disc = item.discountPct ?? 0;
      const lineTotal = Math.round(prod.sell_price * (1 - disc / 100) * item.qty * 100) / 100;
      total = Math.round((total + lineTotal) * 100) / 100;
      order_lines.push({
        source_system: sourceSystem,
        source_id: `LN-${lineCounter}`,
        order_source_id: orderId,
        account_source_id: accountSourceId,
        product_source_id: prod.source_id,
        sku: prod.sku,
        qty: item.qty,
        unit_price: prod.sell_price,
        discount_pct: disc,
        cost_at_sale: prod.cost,
        line_total: lineTotal,
        synced_at: syncedAt,
      });
    }
    orders.push({
      source_system: sourceSystem,
      source_id: orderId,
      account_source_id: accountSourceId,
      order_number: orderId,
      order_date: orderDate,
      total_amount: total,
      synced_at: syncedAt,
    });
    return { orderId, total };
  };

  // --- Dormant Account #1: Windsor Construction Services (REP_A) ---
  // 10 historical orders every ~21 days, last order 68 days before 2026-12-16 (~£32k 12m revenue)
  for (let i = 9; i >= 0; i--) {
    const daysAgo = 68 + i * 21;
    addOrder('sage50', 'SAGE-1044', addDays('2026-12-16', -daysAgo), [
      { productIdx: 4, qty: 40, discountPct: 5 },
      { productIdx: 5, qty: 30, discountPct: 5 },
    ]);
  }

  // --- Dormant Account #2: Maidenhead Property Maintenance (REP_A) ---
  // 7 historical orders every ~25 days, last order 58 days ago (~£14.5k 12m revenue)
  for (let i = 6; i >= 0; i--) {
    const daysAgo = 58 + i * 25;
    addOrder('sage50', 'SAGE-1045', addDays('2026-12-16', -daysAgo), [
      { productIdx: 0, qty: 30 },
      { productIdx: 1, qty: 20 },
      { productIdx: 7, qty: 18 },
    ]);
  }

  // --- Dormant Account #3: Oxfordshire Civils & Groundworks (REP_B) ---
  // 9 historical orders every ~20 days, last order 72 days ago (~£28k 12m revenue)
  for (let i = 8; i >= 0; i--) {
    const daysAgo = 72 + i * 20;
    addOrder('sage50', 'SAGE-2021', addDays('2026-12-16', -daysAgo), [
      { productIdx: 6, qty: 20, discountPct: 5 },
      { productIdx: 4, qty: 35, discountPct: 5 },
    ]);
  }

  // --- Active customers with recent orders (including Oakwood via BOTH sage50 & legacy_csv) ---
  for (let i = 5; i >= 0; i--) {
    const daysAgo = 10 + i * 24;
    const src = i % 2 === 0 ? 'sage50' : 'legacy_csv';
    const acct = i % 2 === 0 ? 'SAGE-1042' : 'CSV-OAK01';
    addOrder(src, acct, addDays('2026-12-16', -daysAgo), [
      { productIdx: 4, qty: 30 },
      { productIdx: 0, qty: 25 },
    ]);
  }

  for (const [acct, p1, p2] of [
    ['SAGE-1043', 1, 7],
    ['SAGE-1046', 4, 5],
    ['SAGE-1047', 0, 5],
    ['SAGE-2019', 2, 3],
    ['SAGE-2020', 3, 7],
    ['SAGE-2022', 2, 1],
    ['SAGE-2023', 4, 7],
    ['SAGE-2024', 2, 3],
  ] as const) {
    for (let i = 4; i >= 0; i--) {
      const daysAgo = 8 + i * 28;
      addOrder('sage50', acct, addDays('2026-12-16', -daysAgo), [
        { productIdx: p1, qty: 18 },
        { productIdx: p2, qty: 12 },
      ]);
    }
  }

  // Day 2 wave: Windsor Construction Services reorders (£3,100) after reactivation email!
  if (wave === 'day_2') {
    addOrder(
      'sage50',
      'SAGE-1044',
      '2026-12-17',
      [
        { productIdx: 4, qty: 50, discountPct: 0 }, // 50 * 44 = 2200
        { productIdx: 2, qty: 9, discountPct: 0 }, // 9 * 96 = 864
        { productIdx: 1, qty: 1, discountPct: 5.263 }, // ~36
      ],
      'ORD-9999',
    );
  }

  // --- Invoices & Payments ---
  const oakwoodPaidOnDay2 = wave === 'day_2';

  const invoices: Record<string, string | number | boolean | null>[] = [
    // Overdue #1: Oakwood Builders Ltd (REP_A) — £4,250 overdue across 2 invoices (one from legacy_csv!)
    {
      source_system: 'sage50',
      source_id: 'INV-9001',
      account_source_id: 'SAGE-1042',
      invoice_number: 'INV-9001',
      invoice_date: addDays('2026-12-16', -68),
      due_date: addDays('2026-12-16', -38),
      amount: 2850.0,
      open_balance: oakwoodPaidOnDay2 ? 0.0 : 2850.0,
      synced_at: syncedAt,
    },
    {
      source_system: 'legacy_csv',
      source_id: 'INV-9002',
      account_source_id: 'CSV-OAK01',
      invoice_number: 'INV-9002',
      invoice_date: addDays('2026-12-16', -49),
      due_date: addDays('2026-12-16', -19),
      amount: 1400.0,
      open_balance: oakwoodPaidOnDay2 ? 0.0 : 1400.0,
      synced_at: syncedAt,
    },
    // Overdue #2: Reading Commercial Plumbing (REP_A) — £1,650, 22 days overdue
    {
      source_system: 'sage50',
      source_id: 'INV-9010',
      account_source_id: 'SAGE-1043',
      invoice_number: 'INV-9010',
      invoice_date: addDays('2026-12-16', -52),
      due_date: addDays('2026-12-16', -22),
      amount: 1650.0,
      open_balance: 1650.0,
      synced_at: syncedAt,
    },
    // Overdue #3: Berkshire Electrical Contractors (REP_B) — £7,600 across 2 invoices
    {
      source_system: 'sage50',
      source_id: 'INV-9021',
      account_source_id: 'SAGE-2019',
      invoice_number: 'INV-9021',
      invoice_date: addDays('2026-12-16', -64),
      due_date: addDays('2026-12-16', -34),
      amount: 6400.0,
      open_balance: 6400.0,
      synced_at: syncedAt,
    },
    {
      source_system: 'legacy_csv',
      source_id: 'INV-9022',
      account_source_id: 'CSV-BERK02',
      invoice_number: 'INV-9022',
      invoice_date: addDays('2026-12-16', -41),
      due_date: addDays('2026-12-16', -11),
      amount: 1200.0,
      open_balance: 1200.0,
      synced_at: syncedAt,
    },
    // Overdue #4: Henley Fit-Out Group (REP_B) — £820, 10 days overdue
    {
      source_system: 'sage50',
      source_id: 'INV-9030',
      account_source_id: 'SAGE-2020',
      invoice_number: 'INV-9030',
      invoice_date: addDays('2026-12-16', -40),
      due_date: addDays('2026-12-16', -10),
      amount: 820.0,
      open_balance: 820.0,
      synced_at: syncedAt,
    },
    // Current (not yet due) & Paid invoices for healthy accounts
    {
      source_system: 'sage50',
      source_id: 'INV-9040',
      account_source_id: 'SAGE-1046',
      invoice_number: 'INV-9040',
      invoice_date: addDays('2026-12-16', -10),
      due_date: addDays('2026-12-16', 20),
      amount: 2100.0,
      open_balance: 2100.0,
      synced_at: syncedAt,
    },
    {
      source_system: 'sage50',
      source_id: 'INV-9041',
      account_source_id: 'SAGE-1044',
      invoice_number: 'INV-9041',
      invoice_date: addDays('2026-12-16', -95),
      due_date: addDays('2026-12-16', -65),
      amount: 3400.0,
      open_balance: 0.0,
      synced_at: syncedAt,
    },
    {
      source_system: 'sage50',
      source_id: 'INV-9042',
      account_source_id: 'SAGE-2021',
      invoice_number: 'INV-9042',
      invoice_date: addDays('2026-12-16', -102),
      due_date: addDays('2026-12-16', -72),
      amount: 3150.0,
      open_balance: 0.0,
      synced_at: syncedAt,
    },
    {
      source_system: 'sage50',
      source_id: 'INV-9043',
      account_source_id: 'SAGE-2022',
      invoice_number: 'INV-9043',
      invoice_date: addDays('2026-12-16', -45),
      due_date: addDays('2026-12-16', -15),
      amount: 1890.0,
      open_balance: 0.0,
      synced_at: syncedAt,
    },
  ];

  const payments: Record<string, string | number | boolean | null>[] = [
    {
      source_system: 'sage50',
      source_id: 'PAY-5001',
      invoice_source_id: 'INV-9041',
      account_source_id: 'SAGE-1044',
      payment_date: addDays('2026-12-16', -67),
      amount: 3400.0,
      synced_at: syncedAt,
    },
    {
      source_system: 'sage50',
      source_id: 'PAY-5002',
      invoice_source_id: 'INV-9042',
      account_source_id: 'SAGE-2021',
      payment_date: addDays('2026-12-16', -70),
      amount: 3150.0,
      synced_at: syncedAt,
    },
    {
      source_system: 'sage50',
      source_id: 'PAY-5003',
      invoice_source_id: 'INV-9043',
      account_source_id: 'SAGE-2022',
      payment_date: addDays('2026-12-16', -18),
      amount: 1890.0,
      synced_at: syncedAt,
    },
  ];

  // Day 2 wave: Oakwood Builders Ltd settles both overdue invoices (£4,250 total)!
  if (oakwoodPaidOnDay2) {
    payments.push(
      {
        source_system: 'sage50',
        source_id: 'PAY-5090',
        invoice_source_id: 'INV-9001',
        account_source_id: 'SAGE-1042',
        payment_date: '2026-12-17',
        amount: 2850.0,
        synced_at: syncedAt,
      },
      {
        source_system: 'legacy_csv',
        source_id: 'PAY-5091',
        invoice_source_id: 'INV-9002',
        account_source_id: 'CSV-OAK01',
        payment_date: '2026-12-17',
        amount: 1400.0,
        synced_at: syncedAt,
      },
    );
  }

  return {
    asOfDate,
    syncedAt,
    tables: {
      accounts,
      contacts,
      reps,
      suppliers,
      products,
      orders,
      order_lines,
      invoices,
      payments,
    },
  };
}

export function buildNorthSnapshot(): {
  asOfDate: string;
  syncedAt: string;
  tables: RawSnapshotTables;
} {
  const asOfDate = '2026-12-16';
  const syncedAt = `${asOfDate}T02:00:00.000Z`;

  return {
    asOfDate,
    syncedAt,
    tables: {
      reps: [
        { source_system: 'xero', source_id: 'REP_N1', code: 'REP_N1', name: 'Claire North', user_id: null, synced_at: syncedAt },
      ],
      suppliers: [
        { source_system: 'xero', source_id: 'NSUP-01', code: 'NSUP-01', name: 'Pennine Steel Co', lead_time_days: 6, synced_at: syncedAt },
      ],
      products: [
        { source_system: 'xero', source_id: 'NPRD-01', sku: 'STL-BAR-20', description: '20mm Mild Steel Bar', category: 'Steel', sell_price: 50.0, cost: 32.0, stock_qty: 100, supplier_source_id: 'NSUP-01', synced_at: syncedAt },
      ],
      accounts: [
        { source_system: 'xero', source_id: 'XERO-N1', erp_account_no: 'YOR001', customer_name: 'Yorkshire Fabrications Ltd', postcode: 'LS1 4AP', terms_days: 30, credit_limit: 20000, max_discount: 10, rep_code: 'REP_N1', synced_at: syncedAt },
        { source_system: 'xero', source_id: 'XERO-N2', erp_account_no: 'MAN002', customer_name: 'Manchester Site Works', postcode: 'M1 2WD', terms_days: 30, credit_limit: 15000, max_discount: 10, rep_code: 'REP_N1', synced_at: syncedAt },
      ],
      contacts: [
        { source_system: 'xero', source_id: 'NCNT-01', account_source_id: 'XERO-N1', person: 'Ben Taylor', email: 'ap@yorkshirefab.example', phone: '0113 900 1001', notes: '', is_primary: true, synced_at: syncedAt },
        { source_system: 'xero', source_id: 'NCNT-02', account_source_id: 'XERO-N2', person: 'Sara Bell', email: 'ap@manchestersite.example', phone: '0161 900 1002', notes: '', is_primary: true, synced_at: syncedAt },
      ],
      orders: [
        { source_system: 'xero', source_id: 'NORD-01', account_source_id: 'XERO-N1', order_number: 'NORD-01', order_date: addDays(asOfDate, -20), total_amount: 1950.0, synced_at: syncedAt },
      ],
      order_lines: [
        { source_system: 'xero', source_id: 'NLN-01', order_source_id: 'NORD-01', account_source_id: 'XERO-N1', product_source_id: 'NPRD-01', sku: 'STL-BAR-20', qty: 39, unit_price: 50.0, discount_pct: 0, cost_at_sale: 32.0, line_total: 1950.0, synced_at: syncedAt },
      ],
      invoices: [
        { source_system: 'xero', source_id: 'INV-N100', account_source_id: 'XERO-N1', invoice_number: 'INV-N100', invoice_date: addDays(asOfDate, -55), due_date: addDays(asOfDate, -25), amount: 1950.0, open_balance: 1950.0, synced_at: syncedAt },
      ],
      payments: [],
    },
  };
}

export function writeSnapshotToLocalDir(
  storageRoot: string,
  companyId: string,
  runId: string,
  tables: RawSnapshotTables,
): string {
  const rawDir = join(storageRoot, companyId, 'raw', runId);
  mkdirSync(rawDir, { recursive: true });

  for (const [tableName, rows] of Object.entries(tables) as Array<[keyof RawSnapshotTables, Record<string, string | number | boolean | null>[]]>) {
    const csv = rowsToCsv(rows, TABLE_HEADERS[tableName]);
    writeFileSync(join(rawDir, `${tableName}.csv`), csv, 'utf8');
  }

  return rawDir;
}
