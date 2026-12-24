import type { PlaybookName } from '@yastr/ontology';
import type { NativeCompilePayload } from './api';

export interface RuleSetting {
  key: string;
  label: string;
  /** Money is stored in pence and edited in pounds. */
  money?: boolean;
  min: number;
  max: number;
}

/** Editable thresholds per playbook. Limits match what the API accepts (money limits in pounds). */
export const RULE_SETTINGS: Record<PlaybookName, readonly RuleSetting[]> = {
  overdue_invoices: [
    { key: 'min_days_overdue', label: 'Days overdue, at least', min: 1, max: 365 },
    { key: 'min_balance_pence', label: 'Balance, at least (£)', money: true, min: 0.01, max: 1_000_000 },
    { key: 'high_urgency_days', label: 'High urgency from (days)', min: 1, max: 365 },
    { key: 'high_urgency_pence', label: 'High urgency from (£)', money: true, min: 0.01, max: 1_000_000 },
  ],
  dormant_accounts: [
    { key: 'min_days_silent', label: 'Days silent, at least', min: 7, max: 365 },
    { key: 'min_avg_order_pence', label: 'Average order, at least (£)', money: true, min: 0, max: 1_000_000 },
    { key: 'high_urgency_days', label: 'High urgency from (days)', min: 7, max: 365 },
  ],
  credit_limit_breach: [
    { key: 'min_utilization_pct', label: 'Credit used, at least (%)', min: 50, max: 200 },
    { key: 'min_exposure_pence', label: 'Exposure, at least (£)', money: true, min: 0, max: 1_000_000 },
    { key: 'high_urgency_pct', label: 'High urgency from (%)', min: 50, max: 300 },
  ],
  stockout_risk: [
    { key: 'min_reorder_gap', label: 'Units below reorder point', min: 0, max: 10_000 },
    { key: 'reorder_multiplier', label: 'Order up to (x reorder point)', min: 1, max: 10 },
    { key: 'high_urgency_qty', label: 'High urgency at stock of', min: 0, max: 10_000 },
  ],
  margin_erosion: [
    { key: 'min_margin_pct', label: 'Margin floor (%)', min: 1, max: 95 },
    { key: 'min_sell_price_pence', label: 'Sell price, at least (£)', money: true, min: 0.01, max: 1_000_000 },
    { key: 'high_urgency_margin_pct', label: 'High urgency below (%)', min: 0, max: 90 },
  ],
};

export const TEMPLATE_VARIABLES: Record<PlaybookName, readonly string[]> = {
  overdue_invoices: ['contact_name', 'customer_name', 'invoice_number', 'due_date', 'days_overdue', 'amount_gbp'],
  dormant_accounts: ['contact_name', 'customer_name', 'last_order_date', 'days_silent', 'avg_order_gbp'],
  credit_limit_breach: ['contact_name', 'customer_name', 'credit_limit_gbp', 'exposure_gbp', 'utilization_pct'],
  stockout_risk: [
    'supplier_name',
    'sku',
    'product_description',
    'stock_qty',
    'reorder_point',
    'reorder_qty',
    'lead_time_days',
  ],
  margin_erosion: [
    'contact_name',
    'sku',
    'product_description',
    'sell_price_gbp',
    'cost_gbp',
    'margin_pct',
    'min_margin_pct',
    'suggested_price_gbp',
  ],
};

export function toFieldText(setting: Pick<RuleSetting, 'money'>, stored: number | undefined): string {
  if (stored === undefined) return '';
  return String(setting.money ? stored / 100 : stored);
}

export function fromFieldText(setting: Pick<RuleSetting, 'money'>, text: string): number {
  return setting.money ? Math.round(Number(text) * 100) : Number(text);
}

/** A saved rule config in words, e.g. "min days overdue 1 · min balance £0.01". */
export function describeRuleConfig(config: Record<string, unknown>): string {
  return Object.entries(config)
    .map(([key, value]) => {
      const money = key.endsWith('_pence') && typeof value === 'number';
      const name = key.replace(/_pence$/, '').replace(/_/g, ' ');
      return `${name} ${money ? `£${(value / 100).toLocaleString('en-GB')}` : String(value)}`;
    })
    .join(' · ');
}

/** What a compile did, or would do, across every playbook. */
export function describeCompile(r: NativeCompilePayload): string {
  const added: Array<[string, number]> = [
    ['overdue', r.overdue_actions_upserted],
    ['dormant', r.dormant_actions_upserted],
    ['credit limit', r.credit_breach_actions_upserted ?? 0],
    ['stockout', r.stockout_actions_upserted ?? 0],
    ['margin', r.margin_erosion_actions_upserted ?? 0],
  ];
  const updated =
    r.overdue_actions_updated +
    r.dormant_actions_updated +
    (r.credit_breach_actions_updated ?? 0) +
    (r.stockout_actions_updated ?? 0) +
    (r.margin_erosion_actions_updated ?? 0);
  const total = added.reduce((sum, [, n]) => sum + n, 0);
  const breakdown = added
    .filter(([, n]) => n > 0)
    .map(([name, n]) => `${n} ${name}`)
    .join(', ');
  const parts = [
    `${total} new${breakdown ? ` (${breakdown})` : ''}`,
    `${updated} updated`,
    `${r.resolved_actions} resolved`,
  ];
  if (r.skipped_disputed > 0) parts.push(`${r.skipped_disputed} skipped because the account is in dispute`);
  return parts.join(', ');
}
