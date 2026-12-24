import { useRef, useState, type ChangeEvent } from 'react';
import { Download, FileSpreadsheet, Upload } from 'lucide-react';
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
import { Banner, Button, Card, Field, Reveal, SectionTitle, Segmented, Select } from './ui';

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

const IMPORT_MODES = [
  { id: 'invoices', label: 'Invoices' },
  { id: 'customers', label: 'Customers' },
] as const;

function skippedNote(skipped: number, needs: string): string {
  if (skipped === 0) return '';
  return ` ${skipped} row${skipped === 1 ? ' was' : 's were'} skipped for missing ${needs}.`;
}

interface CsvImporterProps {
  onImported?: () => void;
}

export function CsvImporter({ onImported }: CsvImporterProps) {
  const fileRef = useRef<HTMLInputElement>(null);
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
        setError(`Choose the column that holds ${f.label.toLowerCase()}.`);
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
          setError('No rows have a customer name.');
          return;
        }

        const res = await api.importCrmCustomers(rows);
        setResultMsg(
          `Imported ${res.data.rows_processed} customers: ${res.data.created} new, ${res.data.updated} updated, ${res.data.contacts_added} contacts added.${skippedNote(parsed.rows.length - rows.length, 'a name')}`,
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
          setError('No rows could be read. Dates must be YYYY-MM-DD or DD/MM/YYYY, and amounts must be above zero.');
          return;
        }

        const res = await api.importCrmInvoices(rows, true);
        const skipped = skippedNote(parsed.rows.length - rows.length, 'or unreadable details');
        const frozenMsg = describeFrozenCompile(res.data.compile);
        if (frozenMsg) {
          setError(`Imported ${res.data.rows_processed} invoices, but no chases were created.${skipped} ${frozenMsg}`);
          onImported?.();
          return;
        }
        setResultMsg(
          `Imported ${res.data.rows_processed} invoices: ${res.data.invoices_created} new, ${res.data.invoices_updated} updated, ${res.data.customers_created} new accounts. ${res.data.compile.overdue_actions_upserted} new chases are in the Inbox.${res.data.outcomes_recovered > 0 ? ` ${res.data.outcomes_recovered} recoveries logged.` : ''}${skipped}`,
        );
      }
      onImported?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Import failed');
    } finally {
      setSubmitting(false);
    }
  }

  const sample = mode === 'invoices' ? SAMPLE_INVOICES_CSV : SAMPLE_CUSTOMERS_CSV;

  return (
    <Card className="space-y-4 p-5">
      <SectionTitle
        icon={FileSpreadsheet}
        hint="Works with exports from Excel, Sage, Xero or QuickBooks. Overdue invoices go straight to the Inbox as drafts."
        actions={
          <Segmented
            kind="filter"
            ariaLabel="What to import"
            value={mode}
            onChange={(next) => {
              if (next !== mode) handleSwitchMode(next);
            }}
            options={IMPORT_MODES}
          />
        }
      >
        Import a CSV
      </SectionTitle>

      <div className="flex flex-wrap items-center gap-2">
        <input ref={fileRef} type="file" accept=".csv,text/csv" className="hidden" onChange={handleFileChange} />
        <Button variant={parsed ? 'outline' : 'default'} onClick={() => fileRef.current?.click()}>
          <Upload className="h-4 w-4" />
          {parsed ? 'Choose another file' : `Choose ${mode} file`}
        </Button>
        <Button
          variant="ghost"
          onClick={() => loadCsvText(`sample-${mode}.csv`, sample, mode)}
        >
          Try the sample
        </Button>
        <Button variant="ghost" onClick={() => downloadCsv(`yastr-sample-${mode}.csv`, sample)}>
          <Download className="h-4 w-4" />
          Download sample
        </Button>
      </div>

      {error && <Banner tone="error">{error}</Banner>}
      {resultMsg && <Banner tone="success">{resultMsg}</Banner>}

      <Reveal open={parsed !== null}>
        {parsed && (
          <div className="space-y-4 border-t border-white/[0.06] pt-5">
            <SectionTitle
              hint={
                <>
                  <span className="break-all">{fileName}</span>, {parsed.rows.length} row
                  {parsed.rows.length === 1 ? '' : 's'}. Check each field points at the right column.
                </>
              }
            >
              Match your columns
            </SectionTitle>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {fields.map((f) => (
                <Field key={f.key} label={f.required ? f.label : `${f.label} (optional)`}>
                  <Select
                    value={mapping[f.key] ?? -1}
                    onChange={(e) =>
                      setMapping((prev) => ({ ...prev, [f.key]: Number.parseInt(e.target.value, 10) }))
                    }
                  >
                    <option value={-1}>Not in this file</option>
                    {parsed.headers.map((h, idx) => (
                      <option key={`${h}-${idx}`} value={idx}>
                        {h}
                      </option>
                    ))}
                  </Select>
                </Field>
              ))}
            </div>

            <div>
              <div className="overflow-x-auto rounded-xl border border-white/[0.07]">
                <table className="yastr-table yastr-table-flush">
                  <thead>
                    <tr>
                      {parsed.headers.map((h, idx) => (
                        <th key={idx}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {parsed.rows.slice(0, 5).map((r, rIdx) => (
                      <tr key={rIdx}>
                        {parsed.headers.map((_, cIdx) => (
                          <td key={cIdx} className="whitespace-nowrap">
                            {r[cIdx] ?? ''}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {parsed.rows.length > 5 && (
                <p className="mt-1.5 text-[11px] text-zinc-500">First 5 of {parsed.rows.length} rows.</p>
              )}
            </div>

            <div className="flex justify-end gap-2">
              <Button
                variant="ghost"
                onClick={() => {
                  setParsed(null);
                  setFileName(null);
                }}
              >
                Clear
              </Button>
              <Button loading={submitting} onClick={() => void handleImport()}>
                Import {parsed.rows.length} {parsed.rows.length === 1 ? mode.slice(0, -1) : mode}
              </Button>
            </div>
          </div>
        )}
      </Reveal>
    </Card>
  );
}
