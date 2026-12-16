import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Building2, Database, FileText, Search, Shield } from 'lucide-react';
import {
  api,
  ApiError,
  type CustomerProfilePayload,
  type CustomerSummaryItem,
} from '../lib/api';
import { formatDateTime, formatMoney, formatShortDate } from '../lib/utils';
import { Badge, Button, Card, Input } from '../components/ui';

type ProfileTab = 'invoices' | 'orders' | 'payments' | 'contacts' | 'actions' | 'notes';

export function ProfilePage({
  initialCustomerId,
  onSelectCustomerId,
}: {
  initialCustomerId: string | null;
  onSelectCustomerId: (id: string) => void;
}) {
  const [search, setSearch] = useState('');
  const [customers, setCustomers] = useState<CustomerSummaryItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(initialCustomerId);
  const [profile, setProfile] = useState<CustomerProfilePayload | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<ProfileTab>('invoices');
  const [noteBody, setNoteBody] = useState('');
  const [loadingList, setLoadingList] = useState(true);
  const [loadingProfile, setLoadingProfile] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (initialCustomerId) {
      setSelectedId(initialCustomerId);
    }
  }, [initialCustomerId]);

  const loadCustomers = useCallback(async (q: string) => {
    setLoadingList(true);
    setError(null);
    try {
      const res = await api.listCustomers(q.trim() || undefined);
      setCustomers(res.data.items);
      setRunId(res.run_id);
      setSelectedId((prev) => {
        if (prev && res.data.items.some((c) => c.id === prev)) return prev;
        return res.data.items[0]?.id ?? null;
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load customers');
    } finally {
      setLoadingList(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadCustomers(search);
    }, 150);
    return () => clearTimeout(timer);
  }, [search, loadCustomers]);

  const loadProfile = useCallback(async (id: string) => {
    setLoadingProfile(true);
    setError(null);
    try {
      const res = await api.getCustomerProfile(id);
      setProfile(res.data);
      setRunId(res.run_id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load profile');
      setProfile(null);
    } finally {
      setLoadingProfile(false);
    }
  }, []);

  useEffect(() => {
    if (selectedId) {
      void loadProfile(selectedId);
    } else {
      setProfile(null);
    }
  }, [selectedId, loadProfile]);

  async function handleAddNote(e: FormEvent) {
    e.preventDefault();
    if (!selectedId || !noteBody.trim()) return;
    try {
      await api.addCustomerNote(selectedId, noteBody.trim());
      setNoteBody('');
      await loadProfile(selectedId);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save note');
    }
  }

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
      {/* Left: Governed Customer Directory */}
      <div className="space-y-3 lg:col-span-4">
        <div className="relative">
          <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-400" />
          <Input
            className="pl-9"
            placeholder="Search customers by name or postcode..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>

        <div className="space-y-1.5">
          {loadingList && customers.length === 0 ? (
            <Card className="p-6 text-center text-xs text-slate-500">Loading customers...</Card>
          ) : customers.length === 0 ? (
            <Card className="p-6 text-center text-xs text-slate-500">No accessible customers found.</Card>
          ) : (
            customers.map((c) => {
              const isSelected = c.id === selectedId;
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => {
                    setSelectedId(c.id);
                    onSelectCustomerId(c.id);
                  }}
                  className={`w-full rounded-lg border p-3 text-left transition cursor-pointer ${
                    isSelected
                      ? 'border-slate-900 bg-white ring-1 ring-slate-900'
                      : 'border-slate-200 bg-white hover:border-slate-300'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-medium text-slate-900">{c.name}</span>
                    <span className="shrink-0 text-xs font-semibold text-slate-700">
                      {formatMoney(c.metrics.revenue_12m)}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center justify-between text-[11px] text-slate-500">
                    <span>
                      {c.postcode} · {c.rep_code}
                    </span>
                    <span>
                      {c.sources.length} ERP source{c.sources.length === 1 ? '' : 's'}
                    </span>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Right: Customer Golden Record Profile */}
      <div className="space-y-4 lg:col-span-8">
        {error && (
          <div className="rounded-md border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700">
            {error}
          </div>
        )}

        {loadingProfile && !profile ? (
          <Card className="p-10 text-center text-sm text-slate-500">Loading customer profile...</Card>
        ) : !profile ? (
          <Card className="p-10 text-center text-sm text-slate-500">
            Select a customer to view derived metrics, linked records, and source traceability.
          </Card>
        ) : (
          <>
            {/* Golden Record Header */}
            <Card className="p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <Building2 className="h-4 w-4 text-slate-400" />
                    <h2 className="text-lg font-semibold text-slate-900">{profile.object.name}</h2>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    <span>{profile.object.postcode}</span>
                    <span>·</span>
                    <span>Terms: {profile.object.terms_days} days</span>
                    <span>·</span>
                    <span>
                      Rep: <strong>{profile.linked.rep?.name ?? profile.object.rep_code}</strong> ({profile.object.rep_code})
                    </span>
                    <span>·</span>
                    <span>Max discount: {profile.object.max_discount}%</span>
                  </div>
                </div>

                <div className="text-right">
                  <div className="font-mono text-[11px] text-slate-500">
                    Golden ID: {profile.object.id}
                  </div>
                  <div className="mt-1 font-mono text-[11px] text-slate-400">
                    Run: {runId ?? '—'}
                  </div>
                </div>
              </div>

              {/* Derived Functions Grid (role-stripped fields omitted automatically) */}
              <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3">
                <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
                  <div className="text-[11px] font-medium text-slate-500">Revenue (12m)</div>
                  <div className="mt-0.5 text-base font-semibold text-slate-900">
                    {formatMoney(profile.metrics.revenue_12m)}
                  </div>
                </div>

                {profile.metrics.gross_margin_12m !== undefined && (
                  <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
                    <div className="text-[11px] font-medium text-slate-500">Gross Margin (12m)</div>
                    <div className="mt-0.5 text-base font-semibold text-slate-900">
                      {formatMoney(profile.metrics.gross_margin_12m)}
                    </div>
                  </div>
                )}

                {profile.metrics.credit_used !== undefined && (
                  <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
                    <div className="text-[11px] font-medium text-slate-500">Credit Used / Limit</div>
                    <div className="mt-0.5 text-base font-semibold text-slate-900">
                      {formatMoney(profile.metrics.credit_used)}
                      {profile.object.credit_limit && (
                        <span className="text-xs font-normal text-slate-500">
                          {' '}/ {formatMoney(profile.object.credit_limit)}
                        </span>
                      )}
                    </div>
                  </div>
                )}

                <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
                  <div className="text-[11px] font-medium text-slate-500">Avg Days Late</div>
                  <div className="mt-0.5 text-base font-semibold text-slate-900">
                    {profile.metrics.days_late_avg} d
                  </div>
                </div>

                <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
                  <div className="text-[11px] font-medium text-slate-500">Median Order Gap</div>
                  <div className="mt-0.5 text-base font-semibold text-slate-900">
                    {profile.metrics.order_gap_median !== null
                      ? `${profile.metrics.order_gap_median} d`
                      : '—'}
                  </div>
                </div>

                <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
                  <div className="text-[11px] font-medium text-slate-500">Days Since Last Order</div>
                  <div className="mt-0.5 text-base font-semibold text-slate-900">
                    {profile.metrics.days_since_last_order !== null
                      ? `${profile.metrics.days_since_last_order} d`
                      : '—'}
                  </div>
                </div>
              </div>

              {(profile.metrics.gross_margin_12m === undefined ||
                profile.metrics.credit_used === undefined) && (
                <div className="mt-3 flex items-center gap-1.5 text-[11px] text-slate-400">
                  <Shield className="h-3.5 w-3.5" />
                  Sensitive fields restricted by your role policy are stripped server-side.
                </div>
              )}

              {/* Source Traceability */}
              <div className="mt-5 border-t border-slate-100 pt-4">
                <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500">
                  <Database className="h-3.5 w-3.5" />
                  Immutable Crosswalk &amp; ERP Source Accounts ({profile.linked.accounts.length})
                </div>
                <div className="flex flex-wrap gap-2">
                  {profile.linked.accounts.map((acc) => (
                    <div
                      key={acc.id}
                      className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                    >
                      <span className="font-semibold text-slate-800">{acc.source_system}</span>
                      <span className="mx-1.5 text-slate-300">|</span>
                      <span className="font-mono text-slate-700">{acc.erp_account_no}</span>
                      <span className="ml-1.5 font-mono text-[11px] text-slate-400">
                        ({acc.source.source_id})
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </Card>

            {/* Linked Records Tabs */}
            <Card className="overflow-hidden">
              <div className="flex flex-wrap gap-1 border-b border-slate-200 bg-slate-50 px-4 py-2">
                {(
                  [
                    ['invoices', `Invoices (${profile.linked.invoices.length})`],
                    ['orders', `Orders (${profile.linked.orders.length})`],
                    ['payments', `Payments (${profile.linked.payments.length})`],
                    ['contacts', `Contacts (${profile.linked.contacts.length})`],
                    ['actions', `Actions (${profile.actions.length})`],
                    ['notes', `Notes (${profile.notes.length})`],
                  ] as const
                ).map(([tabKey, label]) => (
                  <button
                    key={tabKey}
                    type="button"
                    onClick={() => setActiveTab(tabKey)}
                    className={`rounded-md px-3 py-1.5 text-xs font-medium transition cursor-pointer ${
                      activeTab === tabKey
                        ? 'bg-slate-900 text-white'
                        : 'text-slate-600 hover:bg-slate-200/60'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="p-4">
                {activeTab === 'invoices' && (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-slate-200 text-slate-500">
                        <tr>
                          <th className="py-2 pr-3">Invoice</th>
                          <th className="py-2 pr-3">Date</th>
                          <th className="py-2 pr-3">Due Date</th>
                          <th className="py-2 pr-3 text-right">Amount</th>
                          <th className="py-2 pr-3 text-right">Open Balance</th>
                          <th className="py-2">Source</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {profile.linked.invoices.map((inv) => (
                          <tr key={inv.id}>
                            <td className="py-2 pr-3 font-mono font-medium text-slate-800">
                              {inv.invoice_number}
                            </td>
                            <td className="py-2 pr-3 text-slate-600">{formatShortDate(inv.invoice_date)}</td>
                            <td className="py-2 pr-3 text-slate-600">{formatShortDate(inv.due_date)}</td>
                            <td className="py-2 pr-3 text-right font-medium">{formatMoney(inv.amount)}</td>
                            <td className="py-2 pr-3 text-right font-semibold">
                              <span className={inv.open_balance.amount > 0 ? 'text-rose-700' : 'text-emerald-700'}>
                                {formatMoney(inv.open_balance)}
                              </span>
                            </td>
                            <td className="py-2 font-mono text-[11px] text-slate-400">
                              {inv.source.source_system}:{inv.source.source_id}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {activeTab === 'orders' && (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-slate-200 text-slate-500">
                        <tr>
                          <th className="py-2 pr-3">Order</th>
                          <th className="py-2 pr-3">Date</th>
                          <th className="py-2 pr-3 text-right">Total</th>
                          <th className="py-2">Source</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {profile.linked.orders.map((ord) => (
                          <tr key={ord.id}>
                            <td className="py-2 pr-3 font-mono font-medium text-slate-800">
                              {ord.order_number}
                            </td>
                            <td className="py-2 pr-3 text-slate-600">{formatShortDate(ord.order_date)}</td>
                            <td className="py-2 pr-3 text-right font-medium">{formatMoney(ord.total_amount)}</td>
                            <td className="py-2 font-mono text-[11px] text-slate-400">
                              {ord.source.source_system}:{ord.source.source_id}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {activeTab === 'payments' && (
                  <div className="overflow-x-auto">
                    {profile.linked.payments.length === 0 ? (
                      <p className="py-4 text-center text-xs text-slate-400">No recorded payments.</p>
                    ) : (
                      <table className="w-full text-left text-xs">
                        <thead className="border-b border-slate-200 text-slate-500">
                          <tr>
                            <th className="py-2 pr-3">Payment Date</th>
                            <th className="py-2 pr-3 text-right">Amount</th>
                            <th className="py-2">Source</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {profile.linked.payments.map((pay) => (
                            <tr key={pay.id}>
                              <td className="py-2 pr-3 text-slate-700">{formatShortDate(pay.payment_date)}</td>
                              <td className="py-2 pr-3 text-right font-semibold text-emerald-700">
                                {formatMoney(pay.amount)}
                              </td>
                              <td className="py-2 font-mono text-[11px] text-slate-400">
                                {pay.source.source_system}:{pay.source.source_id}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                )}

                {activeTab === 'contacts' && (
                  <div className="space-y-2">
                    {profile.linked.contacts.map((ct) => (
                      <div
                        key={ct.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200 p-3 text-xs"
                      >
                        <div>
                          <div className="font-medium text-slate-900">
                            {ct.person}{' '}
                            {ct.is_primary && <Badge variant="info">Primary</Badge>}
                          </div>
                          <div className="mt-0.5 text-slate-600">
                            {ct.email} {ct.phone ? `· ${ct.phone}` : ''}
                          </div>
                          {ct.notes && <div className="mt-0.5 text-slate-400">{ct.notes}</div>}
                        </div>
                        <span className="font-mono text-[11px] text-slate-400">
                          {ct.source.source_system}:{ct.source.source_id}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {activeTab === 'actions' && (
                  <div className="space-y-2">
                    {profile.actions.length === 0 ? (
                      <p className="py-4 text-center text-xs text-slate-400">No actions for this customer.</p>
                    ) : (
                      profile.actions.map((act) => (
                        <div
                          key={act.id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200 p-3 text-xs"
                        >
                          <div>
                            <div className="flex items-center gap-1.5">
                              <Badge>{act.status}</Badge>
                              <span className="font-medium text-slate-900">{act.title}</span>
                            </div>
                            <div className="mt-1 text-slate-400">
                              Updated {formatDateTime(act.updated_at)}
                            </div>
                          </div>
                          <div className="text-right">
                            <div className="font-semibold text-slate-900">{formatMoney(act.impact)}</div>
                            {act.recovered.amount > 0 && (
                              <div className="font-semibold text-emerald-700">
                                Recovered {formatMoney(act.recovered)}
                              </div>
                            )}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                )}

                {activeTab === 'notes' && (
                  <div className="space-y-3">
                    <form onSubmit={handleAddNote} className="flex gap-2">
                      <Input
                        placeholder="Add an operational note on this golden customer record..."
                        value={noteBody}
                        onChange={(e) => setNoteBody(e.target.value)}
                      />
                      <Button type="submit" size="sm" disabled={!noteBody.trim()}>
                        <FileText className="h-3.5 w-3.5" />
                        Add Note
                      </Button>
                    </form>

                    {profile.notes.length === 0 ? (
                      <p className="py-3 text-center text-xs text-slate-400">No notes yet.</p>
                    ) : (
                      profile.notes.map((n) => (
                        <div
                          key={n.id}
                          className="rounded-md border border-slate-200 bg-slate-50 p-3 text-xs"
                        >
                          <div className="text-slate-800">{n.body}</div>
                          <div className="mt-1 text-[11px] text-slate-400">
                            {n.author_name} · {formatDateTime(n.created_at)}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            </Card>
          </>
        )}
      </div>
    </div>
  );
}
