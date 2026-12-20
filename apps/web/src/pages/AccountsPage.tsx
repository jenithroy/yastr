import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Building2,
  CheckCircle2,
  CreditCard,
  FileText,
  PauseCircle,
  PlayCircle,
  Plus,
  Search,
  ShoppingCart,
  UserPlus,
} from 'lucide-react';
import {
  api,
  ApiError,
  type CrmAccountDetailPayload,
  type CrmAccountSummary,
} from '../lib/api';
import { formatDateTime, formatMoney } from '../lib/utils';
import { Badge, Button, Card, Input } from '../components/ui';
import { AccountHistoryPanel } from '../components/AccountHistoryPanel';

interface AccountsPageProps {
  initialAccountId: string | null;
  onSelectAccountId: (id: string | null) => void;
}

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

export function AccountsPage({ initialAccountId, onSelectAccountId }: AccountsPageProps) {
  const [accounts, setAccounts] = useState<CrmAccountSummary[]>([]);
  const [search, setSearch] = useState('');
  const [loadingList, setLoadingList] = useState(true);
  const [showNewAccount, setShowNewAccount] = useState(false);

  // New Account form
  const [newName, setNewName] = useState('');
  const [newPostcode, setNewPostcode] = useState('');
  const [newTerms, setNewTerms] = useState('30');
  const [newCredit, setNewCredit] = useState('10000');
  const [newContactName, setNewContactName] = useState('');
  const [newContactEmail, setNewContactEmail] = useState('');

  // Selected Account Detail
  const [selectedId, setSelectedId] = useState<string | null>(initialAccountId);
  const [detail, setDetail] = useState<CrmAccountDetailPayload | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Detail sub-forms
  const [showInvoiceForm, setShowInvoiceForm] = useState(false);
  const [invNumber, setInvNumber] = useState('');
  const [invDate, setInvDate] = useState(todayIso());
  const [invDueDate, setInvDueDate] = useState(todayIso());
  const [invAmount, setInvAmount] = useState('');

  const [showOrderForm, setShowOrderForm] = useState(false);
  const [ordNumber, setOrdNumber] = useState('');
  const [ordDate, setOrdDate] = useState(todayIso());
  const [ordAmount, setOrdAmount] = useState('');

  const [showContactForm, setShowContactForm] = useState(false);
  const [cntPerson, setCntPerson] = useState('');
  const [cntEmail, setCntEmail] = useState('');
  const [cntPhone, setCntPhone] = useState('');

  const [taskTitle, setTaskTitle] = useState('');
  const [noteBody, setNoteBody] = useState('');

  const [payingInvoiceId, setPayingInvoiceId] = useState<string | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payRef, setPayRef] = useState('');

  const [disputeReasonInput, setDisputeReasonInput] = useState('');

  useEffect(() => {
    setSelectedId(initialAccountId);
  }, [initialAccountId]);

  const loadAccounts = useCallback(async (q?: string) => {
    setLoadingList(true);
    setError(null);
    try {
      const res = await api.listCrmAccounts(q);
      setAccounts(res.data.items);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load accounts');
    } finally {
      setLoadingList(false);
    }
  }, []);

  const loadDetail = useCallback(async (id: string) => {
    setLoadingDetail(true);
    setError(null);
    try {
      const res = await api.getCrmAccountDetail(id);
      setDetail(res.data);
      setDisputeReasonInput(res.data.account.dispute_reason ?? '');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load account detail');
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  useEffect(() => {
    void loadAccounts(search);
  }, [loadAccounts, search]);

  useEffect(() => {
    if (selectedId) {
      void loadDetail(selectedId);
    } else {
      setDetail(null);
    }
  }, [selectedId, loadDetail]);

  async function handleCreateAccount(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const res = await api.createCrmAccount({
        name: newName,
        postcode: newPostcode,
        terms_days: Number.parseInt(newTerms, 10) || 30,
        credit_limit_gbp: Number.parseFloat(newCredit) || 0,
        contact_person: newContactName.trim() || undefined,
        contact_email: newContactEmail.trim() || undefined,
      });
      setNewName('');
      setNewPostcode('');
      setNewContactName('');
      setNewContactEmail('');
      setShowNewAccount(false);
      await loadAccounts(search);
      setSelectedId(res.data.id);
      onSelectAccountId(res.data.id);
      setBanner(`Created native account "${res.data.name}"`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create account');
    }
  }

  async function handleToggleDispute() {
    if (!detail) return;
    setError(null);
    const nextPaused = !detail.account.dispute_paused;
    try {
      await api.toggleAccountDispute(detail.account.id, {
        dispute_paused: nextPaused,
        dispute_reason: nextPaused ? disputeReasonInput.trim() || 'Active dispute' : null,
        customer_name: detail.account.name,
        rep_code: detail.account.rep_code,
      });
      await loadDetail(detail.account.id);
      await loadAccounts(search);
      setBanner(nextPaused ? 'Automated chases paused on account' : 'Automated chases resumed');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update dispute status');
    }
  }

  async function handleCreateInvoice(e: FormEvent) {
    e.preventDefault();
    if (!detail) return;
    setError(null);
    try {
      const res = await api.createCrmInvoice(detail.account.id, {
        invoice_number: invNumber.trim() || undefined,
        invoice_date: invDate,
        due_date: invDueDate,
        amount_gbp: Number.parseFloat(invAmount),
      });
      setInvNumber('');
      setInvAmount('');
      setShowInvoiceForm(false);
      await loadDetail(detail.account.id);
      await loadAccounts(search);
      setBanner(
        res.data.generated_action_id
          ? `Invoice ${res.data.invoice_number} created — overdue chase surfaced in Inbox`
          : `Invoice ${res.data.invoice_number} created`,
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create invoice');
    }
  }

  async function handleRecordPayment(e: FormEvent) {
    e.preventDefault();
    if (!detail || !payingInvoiceId) return;
    setError(null);
    try {
      const res = await api.recordCrmPayment(payingInvoiceId, {
        payment_date: todayIso(),
        amount_gbp: Number.parseFloat(payAmount),
        reference: payRef.trim() || undefined,
      });
      setPayingInvoiceId(null);
      setPayAmount('');
      setPayRef('');
      await loadDetail(detail.account.id);
      await loadAccounts(search);
      setBanner(
        res.data.recovered_action_id
          ? 'Payment recorded & verified £ recovery logged on Inbox action'
          : 'Payment recorded',
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to record payment');
    }
  }

  async function handleCreateOrder(e: FormEvent) {
    e.preventDefault();
    if (!detail) return;
    setError(null);
    try {
      await api.createCrmOrder(detail.account.id, {
        order_number: ordNumber.trim() || undefined,
        order_date: ordDate,
        total_gbp: Number.parseFloat(ordAmount),
      });
      setOrdNumber('');
      setOrdAmount('');
      setShowOrderForm(false);
      await loadDetail(detail.account.id);
      setBanner('Order recorded');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create order');
    }
  }

  async function handleAddContact(e: FormEvent) {
    e.preventDefault();
    if (!detail) return;
    setError(null);
    try {
      await api.addCrmContact(detail.account.id, {
        person: cntPerson,
        email: cntEmail,
        phone: cntPhone.trim() || undefined,
        is_primary: detail.contacts.length === 0,
      });
      setCntPerson('');
      setCntEmail('');
      setCntPhone('');
      setShowContactForm(false);
      await loadDetail(detail.account.id);
      setBanner('Contact added');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to add contact');
    }
  }

  async function handleAddTask(e: FormEvent) {
    e.preventDefault();
    if (!detail || !taskTitle.trim()) return;
    setError(null);
    try {
      await api.createCrmTask({
        customer_id: detail.account.id,
        customer_name: detail.account.name,
        title: taskTitle.trim(),
      });
      setTaskTitle('');
      await loadDetail(detail.account.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create task');
    }
  }

  async function handleAddNote(e: FormEvent) {
    e.preventDefault();
    if (!detail || !noteBody.trim()) return;
    setError(null);
    try {
      await api.addCustomerNote(detail.account.id, noteBody.trim());
      setNoteBody('');
      await loadDetail(detail.account.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to add note');
    }
  }

  // ==================== ACCOUNT DETAIL VIEW ====================
  if (selectedId) {
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setSelectedId(null);
              onSelectAccountId(null);
              setBanner(null);
            }}
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            All Accounts
          </Button>
          {detail && (
            <div className="flex items-center gap-2">
              <Badge variant={detail.account.source_system === 'yastr' ? 'info' : 'default'}>
                {detail.account.source_system === 'yastr' ? 'Native yastr' : 'ERP Synced'}
              </Badge>
              <Badge variant="muted">Rep: {detail.account.rep_code}</Badge>
            </div>
          )}
        </div>

        {banner && (
          <div className="rounded-md border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs text-emerald-800">
            {banner}
          </div>
        )}
        {error && (
          <div className="rounded-md border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs text-rose-700">
            {error}
          </div>
        )}

        {loadingDetail || !detail ? (
          <Card className="p-8 text-center text-xs text-slate-500">Loading account...</Card>
        ) : (
          <>
            {/* Account Header + Dispute Pause Control */}
            <Card className="p-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-lg font-semibold text-slate-900">{detail.account.name}</h2>
                    {detail.account.dispute_paused && (
                      <Badge variant="high">
                        <AlertTriangle className="mr-1 h-3 w-3" />
                        Chases Paused
                      </Badge>
                    )}
                  </div>
                  <p className="mt-1 text-xs text-slate-500">
                    {detail.account.postcode ? `${detail.account.postcode} · ` : ''}
                    Terms: {detail.account.terms_days} days
                    {detail.account.credit_limit
                      ? ` · Credit Limit: ${formatMoney(detail.account.credit_limit)}`
                      : ''}
                  </p>
                  {detail.account.dispute_paused && detail.account.dispute_reason && (
                    <p className="mt-1.5 text-xs text-rose-700">
                      Dispute reason: {detail.account.dispute_reason}
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {!detail.account.dispute_paused && (
                    <Input
                      className="h-8 w-48 text-xs"
                      placeholder="Dispute reason (optional)"
                      value={disputeReasonInput}
                      onChange={(e) => setDisputeReasonInput(e.target.value)}
                    />
                  )}
                  <Button
                    variant={detail.account.dispute_paused ? 'default' : 'outline'}
                    size="sm"
                    onClick={() => void handleToggleDispute()}
                  >
                    {detail.account.dispute_paused ? (
                      <>
                        <PlayCircle className="h-3.5 w-3.5" />
                        Resume Chases
                      </>
                    ) : (
                      <>
                        <PauseCircle className="h-3.5 w-3.5" />
                        Pause for Dispute
                      </>
                    )}
                  </Button>
                </div>
              </div>
            </Card>

            <AccountHistoryPanel customerId={detail.account.id} refreshKey={detail} />

            {/* 2-Column Grid: Invoices/Orders + Contacts/Tasks/Notes */}
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              {/* Left 7 cols: Ledger (Invoices, Payments, Orders) */}
              <div className="space-y-4 lg:col-span-7">
                {/* Invoices */}
                <Card className="p-5">
                  <div className="mb-3 flex items-center justify-between">
                    <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                      <FileText className="h-4 w-4 text-slate-500" />
                      Invoices ({detail.invoices.length})
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setShowInvoiceForm((v) => !v)}
                    >
                      <Plus className="h-3.5 w-3.5" />
                      New Invoice
                    </Button>
                  </div>

                  {showInvoiceForm && (
                    <form
                      onSubmit={(e) => void handleCreateInvoice(e)}
                      className="mb-4 grid grid-cols-1 gap-2 rounded-md border border-slate-200 bg-slate-50 p-3 sm:grid-cols-4"
                    >
                      <Input
                        placeholder="INV-1001"
                        value={invNumber}
                        onChange={(e) => setInvNumber(e.target.value)}
                      />
                      <Input
                        type="date"
                        value={invDate}
                        onChange={(e) => setInvDate(e.target.value)}
                        required
                      />
                      <Input
                        type="date"
                        value={invDueDate}
                        onChange={(e) => setInvDueDate(e.target.value)}
                        required
                      />
                      <Input
                        type="number"
                        step="0.01"
                        min="0.01"
                        placeholder="Amount (£)"
                        value={invAmount}
                        onChange={(e) => setInvAmount(e.target.value)}
                        required
                      />
                      <div className="sm:col-span-4 flex justify-end gap-2">
                        <Button type="button" variant="ghost" size="sm" onClick={() => setShowInvoiceForm(false)}>
                          Cancel
                        </Button>
                        <Button type="submit" size="sm">
                          Create Invoice
                        </Button>
                      </div>
                    </form>
                  )}

                  {detail.invoices.length === 0 ? (
                    <p className="text-xs text-slate-400">No invoices yet.</p>
                  ) : (
                    <div className="divide-y divide-slate-100">
                      {detail.invoices.map((inv) => {
                        const isOverdue = inv.open_balance.amount > 0 && inv.due_date < todayIso();
                        return (
                          <div key={inv.id} className="py-2.5 text-xs">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div>
                                <span className="font-mono font-semibold text-slate-800">
                                  {inv.invoice_number}
                                </span>
                                <span className="ml-2 text-slate-500">Due {inv.due_date}</span>
                              </div>
                              <div className="flex items-center gap-2">
                                <span className="font-medium text-slate-900">
                                  {formatMoney(inv.amount)}
                                </span>
                                {inv.open_balance.amount > 0 ? (
                                  <Badge variant={isOverdue ? 'high' : 'medium'}>
                                    Open {formatMoney(inv.open_balance)}
                                  </Badge>
                                ) : (
                                  <Badge variant="success">Paid</Badge>
                                )}
                                {inv.source_system === 'yastr' && inv.open_balance.amount > 0 && (
                                  <Button
                                    variant="outline"
                                    size="sm"
                                    onClick={() => {
                                      setPayingInvoiceId(inv.id);
                                      setPayAmount(inv.open_balance.amount.toFixed(2));
                                    }}
                                  >
                                    <CreditCard className="h-3 w-3" />
                                    Pay
                                  </Button>
                                )}
                              </div>
                            </div>

                            {payingInvoiceId === inv.id && (
                              <form
                                onSubmit={(e) => void handleRecordPayment(e)}
                                className="mt-2 flex flex-wrap items-center gap-2 rounded bg-slate-50 p-2"
                              >
                                <Input
                                  type="number"
                                  step="0.01"
                                  min="0.01"
                                  className="h-7 w-28 text-xs"
                                  value={payAmount}
                                  onChange={(e) => setPayAmount(e.target.value)}
                                  required
                                />
                                <Input
                                  className="h-7 flex-1 text-xs"
                                  placeholder="Reference (e.g. BACS)"
                                  value={payRef}
                                  onChange={(e) => setPayRef(e.target.value)}
                                />
                                <Button type="submit" size="sm">
                                  Record
                                </Button>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => setPayingInvoiceId(null)}
                                >
                                  Cancel
                                </Button>
                              </form>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </Card>

                {/* Orders */}
                <Card className="p-5">
                  <div className="mb-3 flex items-center justify-between">
                    <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                      <ShoppingCart className="h-4 w-4 text-slate-500" />
                      Orders ({detail.orders.length})
                    </div>
                    <Button variant="outline" size="sm" onClick={() => setShowOrderForm((v) => !v)}>
                      <Plus className="h-3.5 w-3.5" />
                      New Order
                    </Button>
                  </div>

                  {showOrderForm && (
                    <form
                      onSubmit={(e) => void handleCreateOrder(e)}
                      className="mb-4 grid grid-cols-1 gap-2 rounded-md border border-slate-200 bg-slate-50 p-3 sm:grid-cols-3"
                    >
                      <Input
                        placeholder="ORD-1001"
                        value={ordNumber}
                        onChange={(e) => setOrdNumber(e.target.value)}
                      />
                      <Input
                        type="date"
                        value={ordDate}
                        onChange={(e) => setOrdDate(e.target.value)}
                        required
                      />
                      <Input
                        type="number"
                        step="0.01"
                        min="0.01"
                        placeholder="Total (£)"
                        value={ordAmount}
                        onChange={(e) => setOrdAmount(e.target.value)}
                        required
                      />
                      <div className="sm:col-span-3 flex justify-end gap-2">
                        <Button type="button" variant="ghost" size="sm" onClick={() => setShowOrderForm(false)}>
                          Cancel
                        </Button>
                        <Button type="submit" size="sm">
                          Save Order
                        </Button>
                      </div>
                    </form>
                  )}

                  {detail.orders.length === 0 ? (
                    <p className="text-xs text-slate-400">No orders recorded yet.</p>
                  ) : (
                    <div className="divide-y divide-slate-100 text-xs">
                      {detail.orders.map((ord) => (
                        <div key={ord.id} className="flex items-center justify-between py-2">
                          <div>
                            <span className="font-mono font-semibold text-slate-800">
                              {ord.order_number}
                            </span>
                            <span className="ml-2 text-slate-500">{ord.order_date}</span>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="font-medium text-slate-900">
                              {formatMoney(ord.total_amount)}
                            </span>
                            <Badge variant="muted">{ord.status}</Badge>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </Card>
              </div>

              {/* Right 5 cols: Contacts, Tasks, Notes */}
              <div className="space-y-4 lg:col-span-5">
                {/* Contacts */}
                <Card className="p-5">
                  <div className="mb-3 flex items-center justify-between">
                    <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                      <UserPlus className="h-4 w-4 text-slate-500" />
                      Contacts ({detail.contacts.length})
                    </div>
                    <Button variant="outline" size="sm" onClick={() => setShowContactForm((v) => !v)}>
                      <Plus className="h-3.5 w-3.5" />
                      Add
                    </Button>
                  </div>

                  {showContactForm && (
                    <form
                      onSubmit={(e) => void handleAddContact(e)}
                      className="mb-3 space-y-2 rounded-md border border-slate-200 bg-slate-50 p-3"
                    >
                      <Input
                        placeholder="Full name"
                        value={cntPerson}
                        onChange={(e) => setCntPerson(e.target.value)}
                        required
                      />
                      <Input
                        type="email"
                        placeholder="email@company.co.uk"
                        value={cntEmail}
                        onChange={(e) => setCntEmail(e.target.value)}
                        required
                      />
                      <Input
                        placeholder="Phone (optional)"
                        value={cntPhone}
                        onChange={(e) => setCntPhone(e.target.value)}
                      />
                      <div className="flex justify-end gap-2">
                        <Button type="button" variant="ghost" size="sm" onClick={() => setShowContactForm(false)}>
                          Cancel
                        </Button>
                        <Button type="submit" size="sm">
                          Save Contact
                        </Button>
                      </div>
                    </form>
                  )}

                  {detail.contacts.length === 0 ? (
                    <p className="text-xs text-slate-400">No contacts yet.</p>
                  ) : (
                    <div className="space-y-2 text-xs">
                      {detail.contacts.map((ct) => (
                        <div
                          key={ct.id}
                          className="rounded-md border border-slate-100 bg-slate-50/70 px-3 py-2"
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-medium text-slate-900">{ct.person}</span>
                            {ct.is_primary && <Badge variant="info">Primary</Badge>}
                          </div>
                          <div className="text-slate-600">{ct.email}</div>
                          {ct.phone && <div className="text-slate-400">{ct.phone}</div>}
                        </div>
                      ))}
                    </div>
                  )}
                </Card>

                {/* Follow-up Tasks */}
                <Card className="p-5">
                  <div className="mb-3 text-sm font-semibold text-slate-900">
                    Follow-up Tasks ({detail.tasks.length})
                  </div>
                  <form onSubmit={(e) => void handleAddTask(e)} className="mb-3 flex gap-2">
                    <Input
                      placeholder="Add follow-up task..."
                      value={taskTitle}
                      onChange={(e) => setTaskTitle(e.target.value)}
                    />
                    <Button type="submit" size="sm">
                      Add
                    </Button>
                  </form>
                  <div className="space-y-1.5 text-xs">
                    {detail.tasks.map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() =>
                          void api
                            .updateCrmTask(t.id, t.status === 'open' ? 'done' : 'open')
                            .then(() => loadDetail(detail.account.id))
                        }
                        className="flex w-full items-center justify-between rounded border border-slate-100 px-2.5 py-2 text-left hover:bg-slate-50 cursor-pointer"
                      >
                        <span className={t.status === 'done' ? 'line-through text-slate-400' : 'text-slate-800'}>
                          {t.title}
                        </span>
                        <CheckCircle2
                          className={`h-4 w-4 ${t.status === 'done' ? 'text-emerald-600' : 'text-slate-300'}`}
                        />
                      </button>
                    ))}
                  </div>
                </Card>

                {/* Notes */}
                <Card className="p-5">
                  <div className="mb-3 text-sm font-semibold text-slate-900">
                    Activity Notes ({detail.notes.length})
                  </div>
                  <form onSubmit={(e) => void handleAddNote(e)} className="mb-3 flex gap-2">
                    <Input
                      placeholder="Log a call or account note..."
                      value={noteBody}
                      onChange={(e) => setNoteBody(e.target.value)}
                    />
                    <Button type="submit" size="sm">
                      Log
                    </Button>
                  </form>
                  <div className="space-y-2 text-xs">
                    {detail.notes.map((n) => (
                      <div key={n.id} className="rounded border border-slate-100 p-2.5">
                        <p className="text-slate-800">{n.body}</p>
                        <p className="mt-1 text-[11px] text-slate-400">
                          {n.author_name} · {formatDateTime(n.created_at)}
                        </p>
                      </div>
                    ))}
                  </div>
                </Card>
              </div>
            </div>
          </>
        )}
      </div>
    );
  }

  // ==================== ACCOUNTS DIRECTORY VIEW ====================
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-slate-900">Accounts</h1>
          <p className="text-xs text-slate-500">
            Unified directory across synced ERP accounts and native yastr CRM records.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-400" />
            <Input
              className="h-9 w-56 pl-8 text-xs"
              placeholder="Search accounts or postcode..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <Button size="sm" onClick={() => setShowNewAccount((v) => !v)}>
            <Plus className="h-3.5 w-3.5" />
            New Account
          </Button>
        </div>
      </div>

      {error && (
        <div className="rounded-md border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs text-rose-700">
          {error}
        </div>
      )}

      {showNewAccount && (
        <Card className="p-5">
          <h2 className="mb-3 text-sm font-semibold text-slate-900">Create Native Account</h2>
          <form onSubmit={(e) => void handleCreateAccount(e)} className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Input
              placeholder="Company name *"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              required
            />
            <Input
              placeholder="Postcode (e.g. RG1 4AB)"
              value={newPostcode}
              onChange={(e) => setNewPostcode(e.target.value)}
            />
            <Input
              type="number"
              placeholder="Terms (days)"
              value={newTerms}
              onChange={(e) => setNewTerms(e.target.value)}
            />
            <Input
              type="number"
              placeholder="Credit limit (£)"
              value={newCredit}
              onChange={(e) => setNewCredit(e.target.value)}
            />
            <Input
              placeholder="Primary contact name"
              value={newContactName}
              onChange={(e) => setNewContactName(e.target.value)}
            />
            <Input
              type="email"
              placeholder="Primary contact email"
              value={newContactEmail}
              onChange={(e) => setNewContactEmail(e.target.value)}
            />
            <div className="sm:col-span-3 flex justify-end gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={() => setShowNewAccount(false)}>
                Cancel
              </Button>
              <Button type="submit" size="sm">
                Create Account
              </Button>
            </div>
          </form>
        </Card>
      )}

      <Card className="overflow-hidden">
        {loadingList ? (
          <div className="p-8 text-center text-xs text-slate-500">Loading accounts...</div>
        ) : accounts.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No accounts found. Create your first native account or run an ERP sync.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-4 py-3">Account</th>
                  <th className="px-4 py-3">Source</th>
                  <th className="px-4 py-3">Rep</th>
                  <th className="px-4 py-3">Open Balance</th>
                  <th className="px-4 py-3">Tasks</th>
                  <th className="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {accounts.map((acct) => (
                  <tr
                    key={acct.id}
                    onClick={() => {
                      setSelectedId(acct.id);
                      onSelectAccountId(acct.id);
                    }}
                    className="cursor-pointer transition hover:bg-slate-50"
                  >
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2 font-medium text-slate-900">
                        <Building2 className="h-3.5 w-3.5 text-slate-400" />
                        {acct.name}
                      </div>
                      {acct.postcode && <div className="text-[11px] text-slate-400">{acct.postcode}</div>}
                    </td>
                    <td className="px-4 py-3">
                      <Badge variant={acct.source_system === 'yastr' ? 'info' : 'default'}>
                        {acct.source_system === 'yastr' ? 'yastr' : 'ERP'}
                      </Badge>
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-600">{acct.rep_code}</td>
                    <td className="px-4 py-3 font-medium text-slate-900">
                      {formatMoney(acct.native_open_balance)}
                      {acct.native_overdue_count > 0 && (
                        <span className="ml-1.5 text-[11px] text-rose-600">
                          ({acct.native_overdue_count} overdue)
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-slate-600">{acct.open_tasks_count}</td>
                    <td className="px-4 py-3">
                      {acct.dispute_paused ? (
                        <Badge variant="high">Dispute Paused</Badge>
                      ) : (
                        <Badge variant="success">Active</Badge>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
