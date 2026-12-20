import { useState, type ChangeEvent } from 'react';
import { CheckCircle2, Download, FileSpreadsheet, Upload } from 'lucide-react';
import { api, ApiError, describeFrozenCompile } from '../lib/api';
import {
  guessColumnIndex,
  normalizeIsoDate,
  parseCsv,
  parseGbpNumber,
  SAMPLE_CUSTOMERS_CSV,
  SAMPLE_INVOICES_CSV,
  type ParsedCsv,
} from '../lib/csv';
import { Badge, Button, Card } from './ui';

type ImportMode = 'invoices' | 'customers';

interface FieldSpec {
  key: string;
  label: string;
  required?: boolean;
  aliases: readonly string[];
}

const CUSTOMER_FIELDS: readonly FieldSpec[] = [
  { key: 'name', label: 'Customer Name', required: true, aliases: ['customername', 'company', 'accountname', 'customer', 'name'] },
  { key: 'postcode', label: 'Postcode', aliases: ['postcode', 'zip', 'postalcode'] },
  { key: 'terms_days', label: 'Terms (Days)', aliases: ['termsdays', 'paymentterms', 'terms'] },
  { key: 'credit_limit_gbp', label: 'Credit Limit (£)', aliases: ['creditlimit', 'limit'] },
  { key: 'rep_code', label: 'Rep Code', aliases: ['repcode', 'rep', 'salesrep', 'owner'] },
  { key: 'contact_person', label: 'Contact Name', aliases: ['contactname', 'contact', 'person'] },
  { key: 'contact_email', label: 'Contact Email', aliases: ['contactemail', 'email', 'apemail'] },
  { key: 'contact_phone', label: 'Phone', aliases: ['phone', 'telephone', 'mobile'] },
];

const INVOICE_FIELDS: readonly FieldSpec[] = [
  { key: 'customer_name', label: 'Customer Name', required: true, aliases: ['customername', 'company', 'accountname', 'customer', 'name'] },
  { key: 'invoice_number', label: 'Invoice Number', required: true, aliases: ['invoicenumber', 'invoiceno', 'invno', 'invoice', 'ref'] },
  { key: 'invoice_date', label: 'Invoice Date', required: true, aliases: ['invoicedate', 'date', 'issuedate'] },
  { key: 'due_date', label: 'Due Date', required: true, aliases: ['duedate', 'due'] },
  { key: 'amount_gbp', label: 'Amount (£)', required: true, aliases: ['amount', 'total', 'invoicetotal', 'gross'] },
  { key: 'open_balance_gbp', label: 'Open Balance (£)', aliases: ['openbalance', 'balance', 'amountdue', 'outstanding'] },
  { key: 'contact_email', label: 'Contact Email', aliases: ['contactemail', 'email'] },
  { key: 'rep_code', label: 'Rep Code', aliases: ['repcode', 'rep', 'salesrep'] },
];

function downloadCsv(filename: string, content: string) {
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

interface CsvImporterProps {
  onImported?: () => void;
}

export function CsvImporter({ onImported }: CsvImporterProps) {
  const [mode, setMode] = useState<ImportMode>('invoices');
  const [fileName, setFileName] = useState<string | null>(null);
  const [parsed, setParsed] = useState<ParsedCsv | null>(null);
  const [mapping, setMapping] = useState<Record<string, number>>({});
  const [submitting, setSubmitting] = useState(false);
  const [resultMsg, setResultMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fields = mode === 'invoices' ? INVOICE_FIELDS : CUSTOMER_FIELDS;

  function loadCsvText(name: string, text: string, targetMode: ImportMode) {
    const csv = parseCsv(text);
    const specList = targetMode === 'invoices' ? INVOICE_FIELDS : CUSTOMER_FIELDS;
    const autoMap: Record<string, number> = {};
    for (const f of specList) {
      autoMap[f.key] = guessColumnIndex(csv.headers, f.aliases);
    }
    setFileName(name);
    setParsed(csv);
    setMapping(autoMap);
    setResultMsg(null);
    setError(null);
  }

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      loadCsvText(file.name, String(reader.result ?? ''), mode);
    };
    reader.readAsText(file);
    e.target.value = '';
  }

  function handleSwitchMode(nextMode: ImportMode) {
    setMode(nextMode);
    setParsed(null);
    setFileName(null);
    setMapping({});
    setResultMsg(null);
    setError(null);
  }

  async function handleImport() {
    if (!parsed) return;
    setError(null);
    setResultMsg(null);

    for (const f of fields) {
      if (f.required && (mapping[f.key] ?? -1) < 0) {
        setError(`Please map required column: ${f.label}`);
        return;
      }
    }

    const cell = (row: string[], key: string): string | undefined => {
      const idx = mapping[key] ?? -1;
      return idx >= 0 ? row[idx]?.trim() : undefined;
    };

    setSubmitting(true);
    try {
      if (mode === 'customers') {
        const rows = parsed.rows
          .map((r) => {
            const name = cell(r, 'name');
            if (!name) return null;
            const terms = Number.parseInt(cell(r, 'terms_days') ?? '30', 10);
            const credit = parseGbpNumber(cell(r, 'credit_limit_gbp')) ?? 0;
            const email = cell(r, 'contact_email');
            return {
              name,
              postcode: cell(r, 'postcode') ?? '',
              terms_days: Number.isFinite(terms) ? terms : 30,
              credit_limit_gbp: credit,
              rep_code: cell(r, 'rep_code') || undefined,
              contact_person: cell(r, 'contact_person') || undefined,
              contact_email: email && email.includes('@') ? email : undefined,
              contact_phone: cell(r, 'contact_phone') || undefined,
            };
          })
          .filter((x): x is NonNullable<typeof x> => x !== null);

        if (rows.length === 0) {
          setError('No valid customer rows found in CSV.');
          return;
        }

        const res = await api.importCrmCustomers(rows);
        setResultMsg(
          `Imported ${res.data.rows_processed} rows: ${res.data.created} created, ${res.data.updated} updated, ${res.data.contacts_added} contacts added.`,
        );
      } else {
        const rows = parsed.rows
          .map((r) => {
            const customerName = cell(r, 'customer_name');
            const invoiceNumber = cell(r, 'invoice_number');
            const invoiceDate = normalizeIsoDate(cell(r, 'invoice_date'));
            const dueDate = normalizeIsoDate(cell(r, 'due_date'));
            const amount = parseGbpNumber(cell(r, 'amount_gbp'));
            if (!customerName || !invoiceNumber || !invoiceDate || !dueDate || !amount || amount <= 0) {
              return null;
            }
            const openBal = parseGbpNumber(cell(r, 'open_balance_gbp'));
            const email = cell(r, 'contact_email');
            return {
              customer_name: customerName,
              invoice_number: invoiceNumber,
              invoice_date: invoiceDate,
              due_date: dueDate,
              amount_gbp: amount,
              open_balance_gbp: openBal !== null ? openBal : undefined,
              contact_email: email && email.includes('@') ? email : undefined,
              rep_code: cell(r, 'rep_code') || undefined,
            };
          })
          .filter((x): x is NonNullable<typeof x> => x !== null);

        if (rows.length === 0) {
          setError('No valid invoice rows found. Check that dates are YYYY-MM-DD or DD/MM/YYYY and amounts are positive numbers.');
          return;
        }

        const res = await api.importCrmInvoices(rows, true);
        const frozenMsg = describeFrozenCompile(res.data.compile);
        if (frozenMsg) {
          setError(`Imported ${res.data.rows_processed} invoices, but no chases were compiled. ${frozenMsg}`);
          onImported?.();
          return;
        }
        setResultMsg(
          `Imported ${res.data.rows_processed} invoices (${res.data.invoices_created} new, ${res.data.invoices_updated} updated, ${res.data.customers_created} accounts auto-created) — ${res.data.compile.overdue_actions_upserted} new chases compiled to Inbox${res.data.outcomes_recovered > 0 ? `, ${res.data.outcomes_recovered} £ recoveries logged` : ''}.`,
        );
      }
      onImported?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Import failed');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Card className="p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <FileSpreadsheet className="h-4 w-4 text-slate-500" />
            Self-Serve CSV Importer
          </div>
          <p className="mt-0.5 text-xs text-slate-500">
            Upload any Excel, Sage, or Xero CSV export. Invoices automatically compile overdue chases into the Action Inbox.
          </p>
        </div>

        <div className="flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 p-1">
          <button
            type="button"
            onClick={() => handleSwitchMode('invoices')}
            className={`rounded px-3 py-1 text-xs font-medium transition cursor-pointer ${
              mode === 'invoices' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-white'
            }`}
          >
            Invoices CSV
          </button>
          <button
            type="button"
            onClick={() => handleSwitchMode('customers')}
            className={`rounded px-3 py-1 text-xs font-medium transition cursor-pointer ${
              mode === 'customers' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-white'
            }`}
          >
            Customers CSV
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <label className="inline-flex items-center gap-2 rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 shadow-xs transition hover:bg-slate-50 cursor-pointer">
          <Upload className="h-3.5 w-3.5" />
          <span>{fileName ? `Replace (${fileName})` : `Choose ${mode} CSV`}</span>
          <input type="file" accept=".csv,text/csv" className="hidden" onChange={handleFileChange} />
        </label>

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() =>
            downloadCsv(
              mode === 'invoices' ? 'yastr-sample-invoices.csv' : 'yastr-sample-customers.csv',
              mode === 'invoices' ? SAMPLE_INVOICES_CSV : SAMPLE_CUSTOMERS_CSV,
            )
          }
        >
          <Download className="h-3.5 w-3.5" />
          Download Sample CSV
        </Button>

        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() =>
            loadCsvText(
              mode === 'invoices' ? 'sample-invoices.csv' : 'sample-customers.csv',
              mode === 'invoices' ? SAMPLE_INVOICES_CSV : SAMPLE_CUSTOMERS_CSV,
              mode,
            )
          }
        >
          Load Sample Preview
        </Button>
      </div>

      {error && (
        <div className="rounded-md border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs text-rose-700">
          {error}
        </div>
      )}

      {resultMsg && (
        <div className="flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-800">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
          <span>{resultMsg}</span>
        </div>
      )}

      {parsed && (
        <div className="space-y-4 border-t border-slate-100 pt-4">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-slate-800">
              Column Mapping ({parsed.rows.length} rows detected)
            </span>
            <Badge variant="muted">{fileName}</Badge>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            {fields.map((f) => (
              <label key={f.key} className="block text-[11px] text-slate-600">
                <span className="mb-1 block font-medium">
                  {f.label}
                  {f.required ? ' *' : ''}
                </span>
                <select
                  value={mapping[f.key] ?? -1}
                  onChange={(e) =>
                    setMapping((prev) => ({
                      ...prev,
                      [f.key]: Number.parseInt(e.target.value, 10),
                    }))
                  }
                  className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800"
                >
                  <option value={-1}>— Not mapped —</option>
                  {parsed.headers.map((h, idx) => (
                    <option key={`${h}-${idx}`} value={idx}>
                      {h}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>

          {/* Preview first 5 rows */}
          <div className="overflow-x-auto rounded-md border border-slate-200">
            <table className="w-full text-left text-[11px]">
              <thead className="border-b border-slate-200 bg-slate-50 text-slate-500">
                <tr>
                  {parsed.headers.map((h, idx) => (
                    <th key={idx} className="px-3 py-2 font-medium">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {parsed.rows.slice(0, 5).map((r, rIdx) => (
                  <tr key={rIdx}>
                    {parsed.headers.map((_, cIdx) => (
                      <td key={cIdx} className="px-3 py-1.5 text-slate-700 whitespace-nowrap">
                        {r[cIdx] ?? ''}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setParsed(null);
                setFileName(null);
              }}
            >
              Clear
            </Button>
            <Button type="button" size="sm" disabled={submitting} onClick={() => void handleImport()}>
              {submitting
                ? 'Importing & Compiling...'
                : mode === 'invoices'
                  ? `Import ${parsed.rows.length} Invoices & Compile`
                  : `Import ${parsed.rows.length} Customers`}
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}
