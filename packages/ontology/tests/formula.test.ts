import { describe, expect, it } from 'vitest';
import { evaluateFormula, formatDerivedValue, parseFormula } from '../src/formula.js';

describe('Ontology Deterministic Formula Engine', () => {
  it('parses arithmetic expressions, operator precedence, functions, and extracts dependencies', () => {
    const parsed = parseFormula(
      'round((sell_price_gbp - cost_gbp) * stock_qty - coalesce(custom.rebate_gbp, 0), 2)',
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    expect(parsed.dependencies.builtInFields).toEqual(['cost_gbp', 'sell_price_gbp', 'stock_qty']);
    expect(parsed.dependencies.customKeys).toEqual(['rebate_gbp']);

    expect(
      evaluateFormula(parsed.ast, {
        sell_price_gbp: 25,
        cost_gbp: 15,
        stock_qty: 12,
        'custom.rebate_gbp': 10.5,
      }),
    ).toBe(109.5);

    // Missing custom value falls back via coalesce
    expect(
      evaluateFormula(parsed.ast, {
        sell_price_gbp: 25,
        cost_gbp: 15,
        stock_qty: 12,
      }),
    ).toBe(120);
  });

  it('safely returns null on division by zero or missing values and rejects unsafe syntax', () => {
    const ratio = parseFormula('(open_balance_gbp / credit_limit_gbp) * 100');
    expect(ratio.ok).toBe(true);
    if (!ratio.ok) return;

    expect(evaluateFormula(ratio.ast, { open_balance_gbp: 500, credit_limit_gbp: 0 })).toBeNull();
    expect(evaluateFormula(ratio.ast, { open_balance_gbp: 500, credit_limit_gbp: 2000 })).toBe(25);

    // Reject unknown functions / JS injection attempts
    expect(parseFormula('eval(1+1)').ok).toBe(false);
    expect(parseFormula('process.exit(1)').ok).toBe(false);
    expect(parseFormula('min(1)').ok).toBe(false);
    expect(parseFormula('(1 + 2').ok).toBe(false);

    expect(formatDerivedValue(84.25, 'pct')).toBe('84.3%');
    expect(formatDerivedValue(1250.5, 'gbp')).toBe('£1,250.50');
    expect(formatDerivedValue(null, 'ratio')).toBe('—');
  });
});
