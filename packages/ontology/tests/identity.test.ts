import { describe, expect, it } from 'vitest';
import {
  buildCustomerMatchKey,
  entityNameSimilarity,
  findDuplicateCandidates,
  mintGoldenCustomerId,
  scoreDuplicatePair,
} from '../src/index.js';

describe('shared identity rules (SPEC 03)', () => {
  it('builds one match key regardless of casing, punctuation, and legal suffix', () => {
    expect(buildCustomerMatchKey('Oakwood Builders Ltd', 'OX1 2AB')).toBe('oakwood builders|ox12ab');
    expect(buildCustomerMatchKey('OAKWOOD BUILDERS LIMITED', 'ox12ab')).toBe('oakwood builders|ox12ab');
    expect(buildCustomerMatchKey('Oakwood Builders', '')).toBe('oakwood builders');
  });

  it('mints identical golden IDs for the same match key from any source system', async () => {
    const key = buildCustomerMatchKey('Oakwood Builders Ltd', 'OX1 2AB');
    const fromXero = await mintGoldenCustomerId('comp_a', key, { sourceSystem: 'xero', sourceId: 'x1' });
    const fromSage = await mintGoldenCustomerId('comp_a', key, { sourceSystem: 'sage', sourceId: 's9' });
    const otherCompany = await mintGoldenCustomerId('comp_b', key, { sourceSystem: 'xero', sourceId: 'x1' });

    expect(fromXero).toMatch(/^cust_[0-9a-f]{24}$/);
    expect(fromSage).toBe(fromXero);
    expect(otherCompany).not.toBe(fromXero);
  });

  it('falls back to source identity when the record has no usable name', async () => {
    const a = await mintGoldenCustomerId('comp_a', '', { sourceSystem: 'xero', sourceId: 'x1' });
    const b = await mintGoldenCustomerId('comp_a', '', { sourceSystem: 'xero', sourceId: 'x2' });
    expect(a).not.toBe(b);
  });

  it('scores abbreviations, typos and spacing as likely duplicates', () => {
    expect(scoreDuplicatePair({ name: 'Oakwood Builders', postcode: 'OX1 2AB' }, { name: 'Oakwood Bldrs Ltd', postcode: 'OX12AB' }).score).toBe(1);
    expect(entityNameSimilarity('Thames Caterng', 'Thames Catering Ltd')).toBeGreaterThanOrEqual(0.9);
    expect(entityNameSimilarity('Oak Wood Timber', 'Oakwood Timber')).toBeGreaterThanOrEqual(0.9);
    expect(entityNameSimilarity('Smith & Sons', 'Smith and Sons')).toBe(1);
  });

  it('does not flag different businesses that merely share words', () => {
    const north = scoreDuplicatePair({ name: 'North Supplies', postcode: 'RG1 1AA' }, { name: 'South Supplies', postcode: 'RG1 1AA' });
    expect(north.score).toBeLessThan(0.75);
    const branch = scoreDuplicatePair({ name: 'Acme Hardware', postcode: 'SL1 1AA' }, { name: 'Acme Hardware', postcode: 'M1 1AA' });
    expect(branch.reasons).toContain('different postcodes (possible branch)');
  });

  it('returns ranked pairs with the oldest record suggested as merge target', () => {
    const pairs = findDuplicateCandidates([
      { id: 'c2', name: 'Oakwood Bldrs', postcode: 'OX1 2AB', source_system: 'xero', created_at: '2026-02-01' },
      { id: 'c1', name: 'Oakwood Builders Ltd', postcode: 'OX1 2AB', source_system: 'yastr', created_at: '2026-01-01' },
      { id: 'c3', name: 'Windsor Fixings', postcode: 'SL4 1AA', source_system: 'yastr', created_at: '2026-01-05' },
    ]);
    expect(pairs).toHaveLength(1);
    expect(pairs[0]!.customers.map((c) => c.id)).toEqual(['c1', 'c2']);
    expect(pairs[0]!.score).toBe(1);
  });
});
