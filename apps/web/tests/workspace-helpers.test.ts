import { describe, expect, it } from 'vitest';
import { describeDue, fillMissingWeeks, nextWorkingMorning } from '../src/lib/dates.js';
import { isCustomerPlaybook, playbookLabel } from '../src/lib/playbooks.js';
import { describeCompile, describeRuleConfig, fromFieldText, toFieldText } from '../src/lib/rule-settings.js';
import { getInitials, roleLabel } from '../src/lib/utils.js';

describe('dates', () => {
  it('schedules for the next weekday at 09:00, skipping the weekend', () => {
    expect(nextWorkingMorning(new Date(2026, 11, 23, 18, 30))).toBe('2026-12-24T09:00');
    expect(nextWorkingMorning(new Date(2026, 11, 25, 8, 0))).toBe('2026-12-28T09:00');
    expect(nextWorkingMorning(new Date(2026, 11, 31, 8, 0))).toBe('2027-01-01T09:00');
  });

  it('describes due dates by calendar day, whatever the time of day', () => {
    const now = new Date(2026, 11, 24, 23, 59);
    expect(describeDue('2026-12-23', now)).toEqual({ label: '1 day overdue', state: 'overdue' });
    expect(describeDue('2026-12-20', now)).toEqual({ label: '4 days overdue', state: 'overdue' });
    expect(describeDue('2026-12-24', now)).toEqual({ label: 'Due today', state: 'today' });
    expect(describeDue('2026-12-25', now)).toEqual({ label: 'Due tomorrow', state: 'soon' });
    expect(describeDue('2027-01-20', now).state).toBe('later');
    expect(describeDue('not a date', now)).toEqual({ label: 'not a date', state: 'later' });
  });

  it('puts missing weeks back as gaps instead of closing them up', () => {
    const rows = [
      { week_start: '2026-04-06', total: 2 },
      { week_start: '2026-03-16', total: 1 },
    ];
    expect(fillMissingWeeks(rows).map((w) => [w.week_start, w.row?.total ?? null])).toEqual([
      ['2026-03-16', 1],
      ['2026-03-23', null],
      ['2026-03-30', null],
      ['2026-04-06', 2],
    ]);
    expect(fillMissingWeeks([])).toEqual([]);
  });
});

describe('labels', () => {
  it('names every playbook and never passes an unknown one off as another', () => {
    expect(playbookLabel('margin_erosion')).toBe('Margin Erosion');
    expect(playbookLabel('custom_trigger_check')).toBe('Custom Trigger Check');
    expect(isCustomerPlaybook('stockout_risk')).toBe(false);
    expect(isCustomerPlaybook('overdue_invoices')).toBe(true);
  });

  it('builds initials without counting bracketed notes', () => {
    expect(getInitials('Ada Lovelace')).toBe('AL');
    expect(getInitials('Ada Lovelace (Owner)')).toBe('AL');
    expect(getInitials('Ada')).toBe('AD');
    expect(getInitials('  ')).toBe('YS');
  });

  it('names roles in words', () => {
    expect(roleLabel('sales_rep')).toBe('Sales rep');
    expect(roleLabel('field_agent')).toBe('field agent');
  });
});

describe('rule settings', () => {
  const money = { money: true };

  it('keeps pennies when money goes from pence to a field and back', () => {
    expect(toFieldText(money, 1)).toBe('0.01');
    expect(fromFieldText(money, '0.01')).toBe(1);
    expect(fromFieldText(money, '19.99')).toBe(1999);
    expect(toFieldText({}, 0)).toBe('0');
    expect(toFieldText({}, undefined)).toBe('');
  });

  it('describes a saved config in pounds', () => {
    expect(describeRuleConfig({ min_days_overdue: 1, min_balance_pence: 150_000 })).toBe(
      'min days overdue 1 · min balance £1,500',
    );
  });

  it('counts all five playbooks in a compile, including updates', () => {
    const text = describeCompile({
      overdue_actions_upserted: 2,
      overdue_actions_updated: 1,
      dormant_actions_upserted: 0,
      dormant_actions_updated: 0,
      credit_breach_actions_upserted: 1,
      stockout_actions_upserted: 3,
      margin_erosion_actions_upserted: 0,
      margin_erosion_actions_updated: 4,
      resolved_actions: 1,
      skipped_disputed: 1,
    } as Parameters<typeof describeCompile>[0]);
    expect(text).toBe(
      '6 new (2 overdue, 1 credit limit, 3 stockout), 5 updated, 1 resolved, 1 skipped because the account is in dispute',
    );
  });
});
