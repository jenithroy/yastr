import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import type { Money, Role } from '@yastr/ontology';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatMoney(money?: Money | null): string {
  if (!money) return '—';
  return `£${money.amount.toLocaleString('en-GB', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function formatShortDate(iso?: string | null): string {
  if (!iso) return '—';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

/** A YYYY-MM-DD calendar date as "24 Dec", for chart axes. */
export function formatDayMonth(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  if (!y || !m || !d) return date;
  return new Date(y, m - 1, d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

export function formatDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** Auto-compact GBP for tiles and tooltips: £840, £12.9K, £4.2M. */
export function formatCompactGbp(amount: number): string {
  const abs = Math.abs(amount);
  const sign = amount < 0 ? '−' : '';
  if (abs >= 1_000_000) return `${sign}£${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 10_000) return `${sign}£${(abs / 1_000).toFixed(1)}K`;
  return `${sign}£${Math.round(abs).toLocaleString('en-GB')}`;
}

export function formatDays(days: number): string {
  return `${Math.round(days * 10) / 10} days`;
}

/** Initials for an avatar, ignoring a bracketed role such as "Claire Bennett (Owner)". */
export function getInitials(name: string): string {
  const parts = name
    .replace(/\([^)]*\)/g, ' ')
    .split(/\s+/)
    .filter((p) => /[\p{L}\p{N}]/u.test(p));
  const first = parts[0];
  if (!first) return 'YS';
  const last = parts.length > 1 ? parts[parts.length - 1]! : null;
  return (last ? `${first[0]}${last[0]}` : first.slice(0, 2)).toUpperCase();
}

const ROLE_LABELS: Record<Role, string> = {
  owner: 'Owner',
  admin: 'Admin',
  sales_rep: 'Sales rep',
  credit_control: 'Credit control',
};

export function roleLabel(role: string): string {
  return ROLE_LABELS[role as Role] ?? role.replace(/_/g, ' ');
}
