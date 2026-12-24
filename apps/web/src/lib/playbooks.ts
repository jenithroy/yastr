const PLAYBOOK_LABELS: Record<string, string> = {
  overdue_invoices: 'Overdue Invoices',
  dormant_accounts: 'Dormant Accounts',
  credit_limit_breach: 'Credit Limit Breach',
  stockout_risk: 'Stockout Risk',
  margin_erosion: 'Margin Erosion',
};

/** Human name for a playbook id. Unknown ids are shown readably, never mapped to another playbook. */
export function playbookLabel(id: string): string {
  const known = PLAYBOOK_LABELS[id];
  if (known) return known;
  return id
    .split('_')
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join(' ');
}

/** Stock and margin playbooks are about a product; the rest are about a customer account. */
export function isCustomerPlaybook(id: string): boolean {
  return id !== 'stockout_risk' && id !== 'margin_erosion';
}
