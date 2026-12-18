export interface ParsedCsv {
  headers: string[];
  rows: string[][];
}

/**
 * Lightweight RFC-4180 CSV parser supporting quoted fields, escaped quotes (""),
 * embedded commas/newlines, and UTF-8 BOM stripping.
 */
export function parseCsv(rawText: string): ParsedCsv {
  const text = rawText.replace(/^\uFEFF/, '');
  const records: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) {
        records.push(row);
      }
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell.length > 0)) {
      records.push(row);
    }
  }

  const headers = records[0] ?? [];
  const rows = records.slice(1);
  return { headers, rows };
}

/**
 * Normalizes currency strings like "£1,250.50" or "1250" into a finite number.
 */
export function parseGbpNumber(raw: string | undefined): number | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[£$€,\s]/g, '');
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

/**
 * Normalizes ISO (YYYY-MM-DD) or UK (DD/MM/YYYY) dates into YYYY-MM-DD.
 */
export function normalizeIsoDate(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;

  const uk = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(trimmed);
  if (uk) {
    const dd = uk[1]!.padStart(2, '0');
    const mm = uk[2]!.padStart(2, '0');
    const yyyy = uk[3]!;
    return `${yyyy}-${mm}-${dd}`;
  }
  return null;
}

/**
 * Auto-detects the best header index for a field based on common ERP/Excel aliases.
 */
export function guessColumnIndex(headers: string[], aliases: readonly string[]): number {
  const normalized = headers.map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ''));
  for (const alias of aliases) {
    const normAlias = alias.toLowerCase().replace(/[^a-z0-9]/g, '');
    const exactIdx = normalized.indexOf(normAlias);
    if (exactIdx !== -1) return exactIdx;
  }
  for (const alias of aliases) {
    const normAlias = alias.toLowerCase().replace(/[^a-z0-9]/g, '');
    const partialIdx = normalized.findIndex((h) => h.includes(normAlias));
    if (partialIdx !== -1) return partialIdx;
  }
  return -1;
}

export const SAMPLE_CUSTOMERS_CSV = [
  'Customer Name,Postcode,Terms Days,Credit Limit,Rep Code,Contact Name,Contact Email,Phone',
  'Harbour Hardware Ltd,SO14 2AQ,30,15000,REP_A,Claire Mills,accounts@harbourhardware.test,023 8000 1122',
  'Midlands Plumbing Co,B1 1TB,45,25000,REP_B,David Patel,finance@midlandsplumbing.test,0121 400 5588',
  'Cotswold Timber Supply,GL50 1PR,30,12000,REP_A,Hannah Reid,ap@cotswoldtimber.test,01242 500 910',
].join('\n');

export const SAMPLE_INVOICES_CSV = [
  'Customer Name,Invoice Number,Invoice Date,Due Date,Amount,Open Balance,Contact Email,Rep Code',
  'Harbour Hardware Ltd,INV-2041,2026-10-15,2026-11-14,3450.00,3450.00,accounts@harbourhardware.test,REP_A',
  'Midlands Plumbing Co,INV-2042,2026-10-20,2026-11-19,1890.50,1890.50,finance@midlandsplumbing.test,REP_B',
  'Cotswold Timber Supply,INV-2043,2026-12-10,2027-01-09,920.00,920.00,ap@cotswoldtimber.test,REP_A',
].join('\n');
