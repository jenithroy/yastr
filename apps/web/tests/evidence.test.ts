import { describe, expect, it } from 'vitest';
import { toEvidenceView } from '../src/lib/evidence';

describe('toEvidenceView', () => {
  it('keeps fields and source metadata for engine-synced rows', () => {
    const view = toEvidenceView({
      label: 'Invoice INV-1',
      fields: { days_overdue: 12, balance: { amount: 100, currency: 'GBP' } },
      source_system: 'erp',
      source_id: 'INV-1',
      synced_at: '2026-12-01T00:00:00Z',
    });
    expect(view.fields).toEqual([
      ['days_overdue', 12],
      ['balance', { amount: 100, currency: 'GBP' }],
    ]);
    expect(view.source).toBe('erp:INV-1');
    expect(view.syncedAt).toBe('2026-12-01T00:00:00Z');
  });

  it('accepts natively compiled rows that have no fields (used to blank the app)', () => {
    const view = toEvidenceView({ label: 'Credit limit', value: '£10,000.00' });
    expect(view).toEqual({
      label: 'Credit limit',
      value: '£10,000.00',
      fields: [],
      source: null,
      syncedAt: null,
    });
  });

  it('tolerates null fields', () => {
    expect(toEvidenceView({ label: 'Source', fields: null }).fields).toEqual([]);
  });
});
