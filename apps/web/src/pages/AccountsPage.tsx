import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Building2,
  CheckCircle2,
  Circle,
  CreditCard,
  FileText,
  ListChecks,
  PauseCircle,
  PlayCircle,
  Plus,
  Search,
  ShoppingCart,
  StickyNote,
  UserPlus,
} from 'lucide-react';
import {
  api,
  ApiError,
  type CrmAccountDetailPayload,
  type CrmAccountSummary,
} from '../lib/api';
import { toLocalIsoDate } from '../lib/dates';
import { cn, formatDateTime, formatMoney, formatShortDate } from '../lib/utils';
import {
  Badge,
  Banner,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  PageHeader,
  Panel,
  Reveal,
  SectionTitle,
  Skeleton,
  SkeletonRows,
} from '../components/ui';
import { AccountHistoryPanel } from '../components/AccountHistoryPanel';
import { useToast } from '../components/Toast';

interface AccountsPageProps {
  /** The open account. Null shows the directory. The shell owns this, so navigation can reset it. */
  selectedId: string | null;
  onSelectAccountId: (id: string | null) => void;
}

function todayIso() {
  return toLocalIsoDate(new Date());
}

function FormActions({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('flex justify-end gap-2 pt-1', className)}>{children}</div>;
}

export function AccountsPage({ selectedId, onSelectAccountId }: AccountsPageProps) {
  const { pushToast } = useToast();
  const [accounts, setAccounts] = useState<CrmAccountSummary[] | null>(null);
  const [search, setSearch] = useState('');
  const [showNewAccount, setShowNewAccount] = useState(false);

  // New Account form
  const [newName, setNewName] = useState('');
  const [newPostcode, setNewPostcode] = useState('');
  const [newTerms, setNewTerms] = useState('30');
  const [newCredit, setNewCredit] = useState('10000');
  const [newContactName, setNewContactName] = useState('');
  const [newContactEmail, setNewContactEmail] = useState('');

  // Selected Account Detail
  const [detail, setDetail] = useState<CrmAccountDetailPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Which form is saving, so only its own button shows a spinner. */
  const [saving, setSaving] = useState<string | null>(null);
  const listRequest = useRef(0);
  const detailRequest = useRef(0);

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

  const loadAccounts = useCallback(async (q?: string) => {
    const request = ++listRequest.current;
    try {
      const res = await api.listCrmAccounts(q);
      if (request === listRequest.current) setAccounts(res.data.items);
    } catch (err) {
      if (request !== listRequest.current) return;
      setAccounts((prev) => prev ?? []);
      setError(err instanceof ApiError ? err.message : 'Failed to load accounts');
    }
  }, []);

  const loadDetail = useCallback(async (id: string) => {
    const request = ++detailRequest.current;
    try {
      const res = await api.getCrmAccountDetail(id);
      if (request !== detailRequest.current) return;
      setDetail(res.data);
      setDisputeReasonInput(res.data.account.dispute_reason ?? '');
    } catch (err) {
      if (request !== detailRequest.current) return;
      setError(err instanceof ApiError ? err.message : 'Failed to load account detail');
    }
  }, []);

  useEffect(() => {
    const id = window.setTimeout(() => void loadAccounts(search), search ? 160 : 0);
    return () => window.clearTimeout(id);
  }, [loadAccounts, search]);

  // Moving between accounts, or back to the directory, starts clean: no old record, no old error
  useEffect(() => {
    detailRequest.current++;
    setDetail(null);
    setError(null);
    setShowInvoiceForm(false);
    setShowOrderForm(false);
    setShowContactForm(false);
    setPayingInvoiceId(null);
    if (selectedId) void loadDetail(selectedId);
  }, [selectedId, loadDetail]);

  function openAccount(id: string | null) {
    onSelectAccountId(id);
    window.scrollTo(0, 0);
  }

  async function save(key: string, fallback: string, work: () => Promise<void>) {
    setError(null);
    setSaving(key);
    try {
      await work();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : fallback);
    } finally {
      setSaving(null);
    }
  }

  function handleCreateAccount(e: FormEvent) {
    e.preventDefault();
    void save('account', 'Failed to create account', async () => {
      const res = await api.createCrmAccount({
        name: newName,
        postcode: newPostcode,
        terms_days: Number.parseInt(newTerms, 10),
        credit_limit_gbp: Number.parseFloat(newCredit),
        contact_person: newContactName.trim() || undefined,
        contact_email: newContactEmail.trim() || undefined,
      });
      setNewName('');
      setNewPostcode('');
      setNewContactName('');
      setNewContactEmail('');
      setShowNewAccount(false);
      pushToast('success', `Created account "${res.data.name}"`);
      await loadAccounts(search);
      openAccount(res.data.id);
    });
  }

  function handleToggleDispute() {
    if (!detail) return;
    const { account } = detail;
    const nextPaused = !account.dispute_paused;
    void save('dispute', 'Failed to update dispute status', async () => {
      await api.toggleAccountDispute(account.id, {
        dispute_paused: nextPaused,
        dispute_reason: nextPaused ? disputeReasonInput.trim() || 'Active dispute' : null,
        customer_name: account.name,
        rep_code: account.rep_code,
      });
      await Promise.all([loadDetail(account.id), loadAccounts(search)]);
      pushToast('success', nextPaused ? 'Automated chases paused on account' : 'Automated chases resumed');
    });
  }

  function handleCreateInvoice(e: FormEvent) {
    e.preventDefault();
    if (!detail) return;
    const accountId = detail.account.id;
    void save('invoice', 'Failed to create invoice', async () => {
      const res = await api.createCrmInvoice(accountId, {
        invoice_number: invNumber.trim() || undefined,
        invoice_date: invDate,
        due_date: invDueDate,
        amount_gbp: Number.parseFloat(invAmount),
      });
      setInvNumber('');
      setInvAmount('');
      setShowInvoiceForm(false);
      await Promise.all([loadDetail(accountId), loadAccounts(search)]);
      pushToast(
        'success',
        res.data.generated_action_id
          ? `Invoice ${res.data.invoice_number} created. An overdue chase is ready in the Inbox.`
          : `Invoice ${res.data.invoice_number} created`,
      );
    });
  }

  function handleRecordPayment(e: FormEvent) {
    e.preventDefault();
    if (!detail || !payingInvoiceId) return;
    const accountId = detail.account.id;
    void save('payment', 'Failed to record payment', async () => {
      const res = await api.recordCrmPayment(payingInvoiceId, {
        payment_date: todayIso(),
        amount_gbp: Number.parseFloat(payAmount),
        reference: payRef.trim() || undefined,
      });
      setPayingInvoiceId(null);
      setPayAmount('');
      setPayRef('');
      await Promise.all([loadDetail(accountId), loadAccounts(search)]);
      pushToast(
        'success',
        res.data.recovered_action_id
          ? 'Payment recorded and logged as verified £ recovery on the Inbox action'
          : 'Payment recorded',
      );
    });
  }

  function handleCreateOrder(e: FormEvent) {
    e.preventDefault();
    if (!detail) return;
    const accountId = detail.account.id;
    void save('order', 'Failed to create order', async () => {
      await api.createCrmOrder(accountId, {
        order_number: ordNumber.trim() || undefined,
        order_date: ordDate,
        total_gbp: Number.parseFloat(ordAmount),
      });
      setOrdNumber('');
      setOrdAmount('');
      setShowOrderForm(false);
      await loadDetail(accountId);
      pushToast('success', 'Order recorded');
    });
  }

  function handleAddContact(e: FormEvent) {
    e.preventDefault();
    if (!detail) return;
    const accountId = detail.account.id;
    void save('contact', 'Failed to add contact', async () => {
      await api.addCrmContact(accountId, {
        person: cntPerson,
        email: cntEmail,
        phone: cntPhone.trim() || undefined,
        is_primary: detail.contacts.length === 0,
      });
      setCntPerson('');
      setCntEmail('');
      setCntPhone('');
      setShowContactForm(false);
      await loadDetail(accountId);
      pushToast('success', 'Contact added');
    });
  }

  function handleAddTask(e: FormEvent) {
    e.preventDefault();
    if (!detail || !taskTitle.trim()) return;
    const { account } = detail;
    void save('task', 'Failed to create task', async () => {
      await api.createCrmTask({
        customer_id: account.id,
        customer_name: account.name,
        title: taskTitle.trim(),
      });
      setTaskTitle('');
      await loadDetail(account.id);
    });
  }

  function handleToggleTask(taskId: string, status: 'open' | 'done') {
    if (!detail) return;
    const accountId = detail.account.id;
    void save('task-toggle', 'Failed to update task', async () => {
      await api.updateCrmTask(taskId, status === 'open' ? 'done' : 'open');
      await loadDetail(accountId);
    });
  }

  function handleAddNote(e: FormEvent) {
    e.preventDefault();
    if (!detail || !noteBody.trim()) return;
    const accountId = detail.account.id;
    void save('note', 'Failed to add note', async () => {
      await api.addCustomerNote(accountId, noteBody.trim());
      setNoteBody('');
      await loadDetail(accountId);
    });
  }

  // ==================== ACCOUNT DETAIL VIEW ====================
  if (selectedId) {
    return (
      <div key={selectedId} className="yastr-screen-enter space-y-5">
        <Button variant="outline" size="sm" onClick={() => openAccount(null)}>
          <ArrowLeft className="h-3.5 w-3.5" />
          All accounts
        </Button>

        {error && (
          <Banner tone="error" onDismiss={detail ? () => setError(null) : undefined}>
            {error}
          </Banner>
        )}

        {!detail ? (
          !error && (
            <div className="space-y-5" role="status" aria-label="Loading account">
              <Skeleton className="h-28 rounded-2xl" />
              <Skeleton className="h-56 rounded-2xl" />
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
                <Skeleton className="h-64 rounded-2xl lg:col-span-7" />
                <Skeleton className="h-64 rounded-2xl lg:col-span-5" />
              </div>
            </div>
          )
        ) : (
          <>
            <Card className="p-5">
              <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="muted">{detail.account.source_system === 'yastr' ? 'Held in yastr' : 'ERP synced'}</Badge>
                    <Badge variant="muted" className="font-mono">
                      {detail.account.rep_code}
                    </Badge>
                    {detail.account.dispute_paused && (
                      <Badge variant="high">
                        <AlertTriangle className="mr-1 h-3 w-3" />
                        Chases paused
                      </Badge>
                    )}
                  </div>
                  <h1 className="font-editorial mt-2.5 text-3xl leading-none text-white">{detail.account.name}</h1>
                  <p className="mt-2 text-xs text-zinc-400">
                    {detail.account.postcode ? `${detail.account.postcode} · ` : ''}
                    Terms <span className="font-mono tabular-nums">{detail.account.terms_days}</span> days
                    {detail.account.credit_limit && (
                      <>
                        {' '}
                        · Credit limit{' '}
                        <span className="font-mono tabular-nums">{formatMoney(detail.account.credit_limit)}</span>
                      </>
                    )}
                  </p>
                  {detail.account.dispute_paused && detail.account.dispute_reason && (
                    <p className="mt-1.5 text-xs text-rose-300">Dispute: {detail.account.dispute_reason}</p>
                  )}
                </div>

                <div className="flex w-full flex-wrap items-end gap-2 sm:w-auto">
                  {!detail.account.dispute_paused && (
                    <Field label="Dispute reason (optional)" className="min-w-44 flex-1 sm:w-56">
                      <Input value={disputeReasonInput} onChange={(e) => setDisputeReasonInput(e.target.value)} />
                    </Field>
                  )}
                  <Button variant="outline" loading={saving === 'dispute'} onClick={handleToggleDispute}>
                    {detail.account.dispute_paused ? (
                      <>
                        <PlayCircle className="h-4 w-4" />
                        Resume chases
                      </>
                    ) : (
                      <>
                        <PauseCircle className="h-4 w-4" />
                        Pause chases
                      </>
                    )}
                  </Button>
                </div>
              </div>
            </Card>

            <AccountHistoryPanel customerId={detail.account.id} refreshKey={detail} />

            <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-12">
              <div className="min-w-0 space-y-5 lg:col-span-7">
                {/* Invoices */}
                <Card className="p-5">
                  <SectionTitle
                    icon={FileText}
                    actions={
                      <Button
                        variant="outline"
                        size="sm"
                        aria-expanded={showInvoiceForm}
                        onClick={() => setShowInvoiceForm((v) => !v)}
                      >
                        <Plus className="h-3.5 w-3.5" />
                        New invoice
                      </Button>
                    }
                  >
                    Invoices ({detail.invoices.length})
                  </SectionTitle>

                  <Reveal open={showInvoiceForm} className="mt-4">
                    <Panel>
                      <form onSubmit={handleCreateInvoice} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <Field label="Invoice number (optional)">
                          <Input placeholder="INV-1001" value={invNumber} onChange={(e) => setInvNumber(e.target.value)} />
                        </Field>
                        <Field label="Amount (£)">
                          <Input
                            type="number"
                            step="0.01"
                            min="0.01"
                            value={invAmount}
                            onChange={(e) => setInvAmount(e.target.value)}
                            required
                          />
                        </Field>
                        <Field label="Invoice date">
                          <Input type="date" value={invDate} onChange={(e) => setInvDate(e.target.value)} required />
                        </Field>
                        <Field label="Due date">
                          <Input type="date" value={invDueDate} onChange={(e) => setInvDueDate(e.target.value)} required />
                        </Field>
                        <FormActions className="sm:col-span-2">
                          <Button type="button" variant="ghost" size="sm" onClick={() => setShowInvoiceForm(false)}>
                            Cancel
                          </Button>
                          <Button type="submit" size="sm" loading={saving === 'invoice'}>
                            Create invoice
                          </Button>
                        </FormActions>
                      </form>
                    </Panel>
                  </Reveal>

                  {detail.invoices.length === 0 ? (
                    <p className="mt-3 text-xs text-zinc-500">No invoices yet.</p>
                  ) : (
                    <div className="mt-2 divide-y divide-white/[0.06]">
                      {detail.invoices.map((inv) => {
                        const isOverdue = inv.open_balance.amount > 0 && inv.due_date < todayIso();
                        const canRecord = inv.source_system === 'yastr' && inv.open_balance.amount > 0;
                        return (
                          <div key={inv.id} className="py-3 text-xs">
                            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                              <div className="min-w-0">
                                <div className="font-mono font-medium text-white">{inv.invoice_number}</div>
                                <div className={cn('mt-0.5', isOverdue ? 'text-rose-300' : 'text-zinc-500')}>
                                  Due {formatShortDate(inv.due_date)}
                                </div>
                              </div>
                              <div className="ml-auto flex flex-wrap items-center justify-end gap-2.5">
                                {inv.open_balance.amount > 0 ? (
                                  <Badge variant={isOverdue ? 'high' : 'medium'}>
                                    <span className="font-mono tabular-nums">{formatMoney(inv.open_balance)}</span>
                                    &nbsp;open
                                  </Badge>
                                ) : (
                                  <Badge variant="success">Paid</Badge>
                                )}
                                <span className="font-mono font-medium tabular-nums text-white">
                                  {formatMoney(inv.amount)}
                                </span>
                                {canRecord && (
                                  <Button
                                    variant="subtle"
                                    size="sm"
                                    aria-expanded={payingInvoiceId === inv.id}
                                    onClick={() => {
                                      setPayingInvoiceId(payingInvoiceId === inv.id ? null : inv.id);
                                      setPayAmount(inv.open_balance.amount.toFixed(2));
                                    }}
                                  >
                                    <CreditCard className="h-3.5 w-3.5" />
                                    Record payment
                                  </Button>
                                )}
                              </div>
                            </div>

                            <Reveal open={payingInvoiceId === inv.id} className="mt-3">
                              <Panel>
                                <form onSubmit={handleRecordPayment} className="flex flex-wrap items-end gap-3">
                                  <Field label="Amount received (£)" className="w-36">
                                    <Input
                                      type="number"
                                      step="0.01"
                                      min="0.01"
                                      value={payAmount}
                                      onChange={(e) => setPayAmount(e.target.value)}
                                      required
                                    />
                                  </Field>
                                  <Field label="Reference (optional)" className="min-w-36 flex-1">
                                    <Input placeholder="e.g. BACS" value={payRef} onChange={(e) => setPayRef(e.target.value)} />
                                  </Field>
                                  <div className="ml-auto flex gap-2">
                                    <Button type="button" variant="ghost" onClick={() => setPayingInvoiceId(null)}>
                                      Cancel
                                    </Button>
                                    <Button type="submit" loading={saving === 'payment'}>
                                      Save payment
                                    </Button>
                                  </div>
                                </form>
                              </Panel>
                            </Reveal>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </Card>

                {/* Orders */}
                <Card className="p-5">
                  <SectionTitle
                    icon={ShoppingCart}
                    actions={
                      <Button
                        variant="outline"
                        size="sm"
                        aria-expanded={showOrderForm}
                        onClick={() => setShowOrderForm((v) => !v)}
                      >
                        <Plus className="h-3.5 w-3.5" />
                        New order
                      </Button>
                    }
                  >
                    Orders ({detail.orders.length})
                  </SectionTitle>

                  <Reveal open={showOrderForm} className="mt-4">
                    <Panel>
                      <form onSubmit={handleCreateOrder} className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        <Field label="Order number (optional)">
                          <Input placeholder="ORD-1001" value={ordNumber} onChange={(e) => setOrdNumber(e.target.value)} />
                        </Field>
                        <Field label="Order date">
                          <Input type="date" value={ordDate} onChange={(e) => setOrdDate(e.target.value)} required />
                        </Field>
                        <Field label="Total (£)">
                          <Input
                            type="number"
                            step="0.01"
                            min="0.01"
                            value={ordAmount}
                            onChange={(e) => setOrdAmount(e.target.value)}
                            required
                          />
                        </Field>
                        <FormActions className="sm:col-span-3">
                          <Button type="button" variant="ghost" size="sm" onClick={() => setShowOrderForm(false)}>
                            Cancel
                          </Button>
                          <Button type="submit" size="sm" loading={saving === 'order'}>
                            Save order
                          </Button>
                        </FormActions>
                      </form>
                    </Panel>
                  </Reveal>

                  {detail.orders.length === 0 ? (
                    <p className="mt-3 text-xs text-zinc-500">No orders recorded yet.</p>
                  ) : (
                    <div className="mt-2 divide-y divide-white/[0.06] text-xs">
                      {detail.orders.map((ord) => (
                        <div key={ord.id} className="flex items-center justify-between gap-4 py-3">
                          <div className="min-w-0">
                            <div className="font-mono font-medium text-white">{ord.order_number}</div>
                            <div className="mt-0.5 text-zinc-500">{formatShortDate(ord.order_date)}</div>
                          </div>
                          <div className="flex items-center gap-2.5">
                            <Badge variant="muted">{ord.status}</Badge>
                            <span className="font-mono font-medium tabular-nums text-white">
                              {formatMoney(ord.total_amount)}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </Card>
              </div>

              <div className="min-w-0 space-y-5 lg:col-span-5">
                {/* Contacts */}
                <Card className="p-5">
                  <SectionTitle
                    icon={UserPlus}
                    actions={
                      <Button
                        variant="outline"
                        size="sm"
                        aria-expanded={showContactForm}
                        onClick={() => setShowContactForm((v) => !v)}
                      >
                        <Plus className="h-3.5 w-3.5" />
                        New contact
                      </Button>
                    }
                  >
                    Contacts ({detail.contacts.length})
                  </SectionTitle>

                  <Reveal open={showContactForm} className="mt-4">
                    <Panel>
                      <form onSubmit={handleAddContact} className="space-y-3">
                        <Field label="Full name">
                          <Input value={cntPerson} onChange={(e) => setCntPerson(e.target.value)} required />
                        </Field>
                        <Field label="Email">
                          <Input type="email" value={cntEmail} onChange={(e) => setCntEmail(e.target.value)} required />
                        </Field>
                        <Field label="Phone (optional)">
                          <Input value={cntPhone} onChange={(e) => setCntPhone(e.target.value)} />
                        </Field>
                        <FormActions>
                          <Button type="button" variant="ghost" size="sm" onClick={() => setShowContactForm(false)}>
                            Cancel
                          </Button>
                          <Button type="submit" size="sm" loading={saving === 'contact'}>
                            Save contact
                          </Button>
                        </FormActions>
                      </form>
                    </Panel>
                  </Reveal>

                  {detail.contacts.length === 0 ? (
                    <p className="mt-3 text-xs text-zinc-500">No contacts yet.</p>
                  ) : (
                    <div className="mt-2 divide-y divide-white/[0.06] text-xs">
                      {detail.contacts.map((ct) => (
                        <div key={ct.id} className="flex items-start justify-between gap-3 py-3 last:pb-0">
                          <div className="min-w-0">
                            <div className="font-medium text-white">{ct.person}</div>
                            <div className="mt-0.5 break-all text-zinc-400">{ct.email}</div>
                            {ct.phone && <div className="mt-0.5 font-mono text-zinc-500">{ct.phone}</div>}
                          </div>
                          {ct.is_primary && <Badge variant="muted">Primary</Badge>}
                        </div>
                      ))}
                    </div>
                  )}
                </Card>

                {/* Follow-up tasks */}
                <Card className="p-5">
                  <SectionTitle icon={ListChecks}>Follow-up tasks ({detail.tasks.length})</SectionTitle>
                  <form onSubmit={handleAddTask} className="mt-3 flex gap-2">
                    <Input
                      aria-label="New follow-up task"
                      placeholder="Add a follow-up"
                      value={taskTitle}
                      onChange={(e) => setTaskTitle(e.target.value)}
                    />
                    <Button type="submit" variant="outline" loading={saving === 'task'} disabled={!taskTitle.trim()}>
                      Add
                    </Button>
                  </form>
                  {detail.tasks.length > 0 && (
                    <div className="mt-2 divide-y divide-white/[0.06] text-xs">
                      {detail.tasks.map((t) => {
                        const done = t.status === 'done';
                        return (
                          <button
                            key={t.id}
                            type="button"
                            role="checkbox"
                            aria-checked={done}
                            onClick={() => handleToggleTask(t.id, done ? 'done' : 'open')}
                            className="yastr-focus flex w-full items-center gap-2.5 rounded py-3 text-left text-zinc-500 transition-colors hover:text-white cursor-pointer"
                          >
                            {done ? (
                              <CheckCircle2 className="yastr-pop h-4 w-4 shrink-0 text-emerald-400" />
                            ) : (
                              <Circle className="h-4 w-4 shrink-0" />
                            )}
                            <span className={done ? 'text-zinc-500 line-through' : 'text-zinc-100'}>{t.title}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </Card>

                {/* Notes */}
                <Card className="p-5">
                  <SectionTitle icon={StickyNote}>Notes ({detail.notes.length})</SectionTitle>
                  <form onSubmit={handleAddNote} className="mt-3 flex gap-2">
                    <Input
                      aria-label="New note"
                      placeholder="Log a call or note"
                      value={noteBody}
                      onChange={(e) => setNoteBody(e.target.value)}
                    />
                    <Button type="submit" variant="outline" loading={saving === 'note'} disabled={!noteBody.trim()}>
                      Log
                    </Button>
                  </form>
                  {detail.notes.length > 0 && (
                    <div className="mt-2 divide-y divide-white/[0.06] text-xs">
                      {detail.notes.map((n) => (
                        <div key={n.id} className="py-3 last:pb-0">
                          <p className="whitespace-pre-line break-words leading-relaxed text-zinc-100">{n.body}</p>
                          <p className="mt-1 text-[11px] text-zinc-500">
                            {n.author_name} · {formatDateTime(n.created_at)}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}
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
    <div key="directory" className="yastr-screen-enter space-y-5">
      <PageHeader
        title="Accounts"
        subtitle="Synced ERP accounts and accounts held in yastr, in one directory."
        actions={
          <>
            <div className="relative w-full sm:w-60">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
              <Input
                type="search"
                aria-label="Search accounts"
                className="pl-8.5"
                placeholder="Search name or postcode"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <Button
              variant={showNewAccount ? 'outline' : 'default'}
              aria-expanded={showNewAccount}
              onClick={() => setShowNewAccount((v) => !v)}
            >
              <Plus className="h-4 w-4" />
              New account
            </Button>
          </>
        }
      />

      {error && (
        <Banner tone="error" onDismiss={() => setError(null)}>
          {error}
        </Banner>
      )}

      <Reveal open={showNewAccount}>
        <Card className="p-5">
          <SectionTitle>New account</SectionTitle>
          <form onSubmit={handleCreateAccount} className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Company name">
              <Input value={newName} onChange={(e) => setNewName(e.target.value)} required />
            </Field>
            <Field label="Postcode (optional)">
              <Input placeholder="RG1 4AB" value={newPostcode} onChange={(e) => setNewPostcode(e.target.value)} />
            </Field>
            <Field label="Payment terms (days)">
              <Input
                type="number"
                min="0"
                step="1"
                value={newTerms}
                onChange={(e) => setNewTerms(e.target.value)}
                required
              />
            </Field>
            <Field label="Credit limit (£)">
              <Input
                type="number"
                min="0"
                step="0.01"
                value={newCredit}
                onChange={(e) => setNewCredit(e.target.value)}
                required
              />
            </Field>
            <Field label="Main contact (optional)">
              <Input value={newContactName} onChange={(e) => setNewContactName(e.target.value)} />
            </Field>
            <Field label="Contact email (optional)">
              <Input type="email" value={newContactEmail} onChange={(e) => setNewContactEmail(e.target.value)} />
            </Field>
            <FormActions className="sm:col-span-2 lg:col-span-3">
              <Button type="button" variant="ghost" onClick={() => setShowNewAccount(false)}>
                Cancel
              </Button>
              <Button type="submit" loading={saving === 'account'}>
                Create account
              </Button>
            </FormActions>
          </form>
        </Card>
      </Reveal>

      <Card className="overflow-hidden">
        {accounts === null ? (
          <SkeletonRows rows={6} />
        ) : accounts.length === 0 ? (
          <EmptyState icon={Building2} title={search ? 'No accounts match that search' : 'No accounts yet'}>
            {search
              ? 'Try part of the company name or postcode.'
              : 'Create an account, import a CSV or connect your accounting system.'}
          </EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="yastr-table yastr-table-flush">
              <thead>
                <tr>
                  <th>Account</th>
                  <th className="hidden md:table-cell">Source</th>
                  <th className="hidden sm:table-cell">Rep</th>
                  <th className="hidden text-right! sm:table-cell">Open tasks</th>
                  <th className="hidden sm:table-cell">Chasing</th>
                  <th className="text-right!">Open balance</th>
                </tr>
              </thead>
              <tbody className="yastr-stagger">
                {accounts.map((acct) => (
                  <tr
                    key={acct.id}
                    onClick={() => openAccount(acct.id)}
                    className="cursor-pointer transition-colors hover:bg-white/[0.04]"
                  >
                    <td>
                      {/* The click bubbles to the row; the button makes the row reachable by keyboard */}
                      <button type="button" className="yastr-focus rounded text-left font-medium text-white cursor-pointer">
                        {acct.name}
                      </button>
                      <div className="text-[11px] text-zinc-500">
                        {acct.postcode}
                        {acct.dispute_paused && <span className="text-rose-300 sm:hidden"> Chases paused</span>}
                      </div>
                    </td>
                    <td className="hidden md:table-cell">{acct.source_system === 'yastr' ? 'yastr' : 'ERP'}</td>
                    <td className="hidden font-mono sm:table-cell">{acct.rep_code}</td>
                    <td className="yastr-table-num hidden sm:table-cell">{acct.open_tasks_count}</td>
                    <td className="hidden sm:table-cell">
                      {acct.dispute_paused ? (
                        <Badge variant="high">Paused, dispute</Badge>
                      ) : (
                        <span className="text-zinc-400">Active</span>
                      )}
                    </td>
                    <td className="yastr-table-num">
                      <div className="font-medium text-white">{formatMoney(acct.native_open_balance)}</div>
                      {acct.native_overdue_count > 0 && (
                        <div className="text-[11px] text-rose-300">{acct.native_overdue_count} overdue</div>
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
