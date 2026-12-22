import { describe, expect, it } from 'vitest';
import {
  ApproveActionInputSchema,
  CustomerObjectSchema,
  computeDeterministicActionId,
  gbp,
  gbpToPence,
  getOntologyMetadataForRole,
  getRowFilter,
  penceToGbp,
  stripHiddenFields,
  type Principal,
} from '../src/index.js';

describe('@yastr/ontology', () => {
  it('formats GBP money accurately with pence conversion', () => {
    expect(gbp(1234.567)).toEqual({ amount: 1234.57, currency: 'GBP' });
    expect(gbpToPence(4250.5)).toBe(425050);
    expect(penceToGbp(425050)).toEqual({ amount: 4250.5, currency: 'GBP' });
  });

  it('produces stable deterministic action IDs', async () => {
    const id1 = await computeDeterministicActionId('comp_thames', 'overdue_invoices', 'send_email', 'cust_001');
    const id2 = await computeDeterministicActionId('comp_thames', 'overdue_invoices', 'send_email', 'cust_001');
    const id3 = await computeDeterministicActionId('comp_thames', 'dormant_accounts', 'send_email', 'cust_001');

    expect(id1).toBe(id2);
    expect(id1).toMatch(/^act_[0-9a-f]{24}$/);
    expect(id1).not.toBe(id3);
  });

  it('enforces row-level filtering for sales_rep and rejects missing rep_code', () => {
    const rep: Principal = {
      user_id: 'usr_alice',
      company_id: 'comp_thames',
      email: 'alice@thames.test',
      name: 'Alice',
      role: 'sales_rep',
      rep_code: 'REP_A',
    };
    expect(getRowFilter(rep)).toEqual({ company_id: 'comp_thames', rep_code: 'REP_A' });

    const brokenRep: Principal = { ...rep, rep_code: null };
    expect(() => getRowFilter(brokenRep)).toThrow(/missing rep_code/);

    const owner: Principal = { ...rep, role: 'owner', rep_code: null };
    expect(getRowFilter(owner)).toEqual({ company_id: 'comp_thames' });
  });

  it('strips sensitive fields recursively per role', () => {
    const payload = {
      customer: {
        id: 'cust_1',
        name: 'Oakwood Builders Ltd',
        credit_limit: gbp(25000),
      },
      metrics: {
        revenue_12m: gbp(82000),
        gross_margin_12m: gbp(24600),
        credit_used: gbp(9400),
      },
      lines: [
        { sku: 'SKU-1', unit_price: gbp(50), cost_at_sale: gbp(32) },
      ],
      product: {
        sku: 'SKU-1',
        cost: gbp(30),
        stock_value: gbp(3000),
      },
    };

    const ownerView = stripHiddenFields('owner', payload);
    expect(ownerView.metrics.gross_margin_12m).toEqual(gbp(24600));
    expect(ownerView.customer.credit_limit).toEqual(gbp(25000));
    expect(ownerView.lines[0]?.cost_at_sale).toEqual(gbp(32));

    const creditView = stripHiddenFields('credit_control', payload);
    expect(creditView.metrics.gross_margin_12m).toBeUndefined();
    expect(creditView.product.cost).toBeUndefined();
    expect(creditView.product.stock_value).toBeUndefined();
    expect(creditView.lines[0]?.cost_at_sale).toBeUndefined();
    expect(creditView.customer.credit_limit).toEqual(gbp(25000));
    expect(creditView.metrics.credit_used).toEqual(gbp(9400));

    const repView = stripHiddenFields('sales_rep', payload);
    expect(repView.metrics.gross_margin_12m).toBeUndefined();
    expect(repView.customer.credit_limit).toBeUndefined();
    expect(repView.metrics.credit_used).toBeUndefined();
    expect(repView.product.cost).toBeUndefined();
    expect(repView.metrics.revenue_12m).toEqual(gbp(82000));
  });

  it('filters ontology metadata per role', () => {
    const adminMeta = getOntologyMetadataForRole('admin');
    expect(adminMeta.object_types).toHaveLength(0);
    expect(adminMeta.action_types).toHaveLength(0);

    const creditMeta = getOntologyMetadataForRole('credit_control');
    const fnNames = creditMeta.derived_functions.map((f) => f.name);
    expect(fnNames).toContain('credit_used');
    expect(fnNames).not.toContain('gross_margin_12m');
    expect(creditMeta.action_types).toEqual([
      { playbook: 'overdue_invoices', action_type: 'send_email', can_approve: true },
      { playbook: 'credit_limit_breach', action_type: 'send_email', can_approve: true },
    ]);

    const repMeta = getOntologyMetadataForRole('sales_rep');
    const repCustomerFields = repMeta.object_types.find((o) => o.type === 'customer')?.fields ?? [];
    expect(repCustomerFields).not.toContain('credit_limit');
    expect(repMeta.row_scoped_to_rep).toBe(true);
  });

  it('validates customer and approve action schemas strictly', () => {
    const parsed = CustomerObjectSchema.parse({
      id: 'cust_oakwood',
      company_id: 'comp_thames',
      name: 'Oakwood Builders Ltd',
      postcode: 'RG1 4AB',
      terms_days: 30,
      credit_limit: gbp(25000),
      max_discount: 10,
      rep_code: 'REP_A',
      sources: [
        {
          source_system: 'sage50',
          source_id: 'SAGE-1042',
          synced_at: '2026-12-16T02:00:00.000Z',
        },
      ],
    });
    expect(parsed.id).toBe('cust_oakwood');

    expect(() =>
      ApproveActionInputSchema.parse({
        draft: { to: 'not-an-email', contact_name: 'Jane', subject: 'Hi', body: 'Test' },
      }),
    ).toThrow();
  });
});
