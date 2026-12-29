import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  Activity,
  ChevronRight,
  Copy,
  KeyRound,
  Landmark,
  Lock,
  Mail,
  RefreshCw,
  ScrollText,
  Send,
  Settings,
  UserPlus,
  Users,
} from 'lucide-react';
import type { Role } from '@yastr/ontology';
import {
  api,
  ApiError,
  type AccountingIntegrationsPayload,
  type AccountingProvider,
  type ApiKeyItem,
  type AuditEventItem,
  type CompanySettingsPayload,
  type DqThresholds,
  type DataCheckItem,
  type EmailIntegrationPayload,
  type HealthPayload,
  type PipelineRunItem,
  type TeamPayload,
} from '../lib/api';
import { cn, formatDateTime, roleLabel } from '../lib/utils';
import { useConfirm } from '../components/Confirm';
import { useToast } from '../components/Toast';
import {
  Badge,
  Banner,
  Button,
  Card,
  Checkbox,
  EmptyState,
  Field,
  Input,
  PageHeader,
  Panel,
  RefreshButton,
  Reveal,
  SectionTitle,
  Segmented,
  Select,
  Skeleton,
  SkeletonRows,
  TextLink,
} from '../components/ui';

type SettingsTab = 'team' | 'accounting' | 'email' | 'workspace' | 'audit' | 'health';
type ApiKeyScope = 'sync:write' | 'ontology:read' | 'ontology:execute';
type MailProvider = 'graph' | 'gmail';

const TABS = [
  { id: 'team', label: 'Team', icon: Users },
  { id: 'accounting', label: 'Accounting', icon: Landmark },
  { id: 'email', label: 'Email', icon: Mail },
  { id: 'workspace', label: 'Workspace & API Keys', icon: Settings },
  { id: 'audit', label: 'Audit Log', icon: ScrollText },
  { id: 'health', label: 'Health & Security', icon: Activity },
] as const;

const ACCOUNTING_LABELS: Record<AccountingProvider, { title: string; subtitle: string }> = {
  xero: { title: 'Xero', subtitle: 'Brings in contacts, sales invoices and payments.' },
  quickbooks: { title: 'QuickBooks Online', subtitle: 'Brings in customers, invoices and linked payments.' },
  sage: {
    title: 'Sage Business Cloud',
    subtitle: 'Brings in UK customer contacts, sales invoices and payments.',
  },
};

const MAIL_LABELS: Record<MailProvider, string> = {
  graph: 'Microsoft 365',
  gmail: 'Google Workspace',
};

const KEY_SCOPES: ReadonlyArray<{ id: ApiKeyScope; note: string }> = [
  { id: 'ontology:read', note: 'query and traverse the graph' },
  { id: 'ontology:execute', note: 'run governed actions' },
  { id: 'sync:write', note: 'upload ERP data' },
];

const DQ_FIELDS: ReadonlyArray<{
  key: keyof DqThresholds;
  label: string;
  hint: string;
  min: number;
  max: number;
}> = [
  {
    key: 'max_drop_pct',
    label: 'Largest drop in rows (%)',
    hint: 'How far customer or invoice counts can fall since the last accepted run.',
    min: 5,
    max: 95,
  },
  {
    key: 'drop_min_prior_rows',
    label: 'Check for drops from (rows)',
    hint: 'Smaller ledgers skip the drop check.',
    min: 1,
    max: 1_000_000,
  },
  {
    key: 'max_orphan_invoices',
    label: 'Orphan invoices allowed',
    hint: 'Open invoices with no matching customer.',
    min: 0,
    max: 1_000_000,
  },
  {
    key: 'max_bad_balances',
    label: 'Bad balances allowed',
    hint: 'Invoices with a negative balance, or one above the invoice amount.',
    min: 0,
    max: 1_000_000,
  },
  {
    key: 'override_ttl_days',
    label: 'Owner override lasts (days)',
    hint: 'A fully clean run also clears it.',
    min: 1,
    max: 30,
  },
];

function toDrafts(thresholds: DqThresholds): Record<keyof DqThresholds, string> {
  return {
    max_drop_pct: String(thresholds.max_drop_pct),
    drop_min_prior_rows: String(thresholds.drop_min_prior_rows),
    max_orphan_invoices: String(thresholds.max_orphan_invoices),
    max_bad_balances: String(thresholds.max_bad_balances),
    override_ttl_days: String(thresholds.override_ttl_days),
  };
}

/** A value that is only ever shown once, with a copy button. */
function OneTimeSecret({ label, value, onCopy }: { label: string; value: string; onCopy: () => void }) {
  return (
    <Banner tone="warning">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="font-medium">{label}</div>
          <div className="mt-0.5 break-all font-mono text-amber-100">{value}</div>
        </div>
        <Button variant="outline" size="sm" onClick={onCopy}>
          <Copy className="h-3.5 w-3.5" />
          Copy
        </Button>
      </div>
    </Banner>
  );
}

function describeMetaValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

function AuditRow({ event }: { event: AuditEventItem }) {
  const [open, setOpen] = useState(false);
  const details: Array<[string, string]> = [
    ['Resource', event.resource_id ? `${event.resource_type}: ${event.resource_id}` : event.resource_type],
    ...(event.user_id ? [['User', event.user_id] as [string, string]] : []),
    ...Object.entries(event.metadata ?? {}).map(
      ([key, value]) => [key.replace(/_/g, ' '), describeMetaValue(value)] as [string, string],
    ),
  ];

  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="grid w-full cursor-pointer grid-cols-[1rem_1fr_auto] items-center gap-x-3 gap-y-1 px-5 py-3 text-left text-xs transition-colors hover:bg-white/[0.03] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-blue-400 md:grid-cols-[1rem_10rem_minmax(0,1fr)_minmax(0,1fr)_auto]"
      >
        <ChevronRight
          className={cn('h-3.5 w-3.5 text-zinc-500 transition-transform duration-150', open && 'rotate-90')}
        />
        <span className="hidden text-zinc-400 md:block">{formatDateTime(event.created_at)}</span>
        <span className="min-w-0 truncate font-mono text-zinc-100">{event.event_type}</span>
        <span className="hidden min-w-0 truncate font-mono text-zinc-500 md:block">
          {event.resource_type}
          {event.resource_id ? `: ${event.resource_id}` : ''}
        </span>
        <Badge variant="muted">{event.role ? roleLabel(event.role) : 'System'}</Badge>
        <span className="col-start-2 text-[11px] text-zinc-500 md:hidden">{formatDateTime(event.created_at)}</span>
      </button>
      <Reveal open={open} className="px-5 pb-4 pl-12">
        <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-xs sm:grid-cols-[10rem_minmax(0,1fr)]">
          {details.map(([key, value], idx) => (
            <div key={`${key}-${idx}`} className="contents">
              <dt className="text-zinc-500 first-letter:uppercase">{key}</dt>
              <dd className="break-all font-mono text-[11px] leading-relaxed text-zinc-200 max-sm:mb-1">{value}</dd>
            </div>
          ))}
        </dl>
      </Reveal>
    </div>
  );
}

function HealthStat({ label, value, alert }: { label: string; value: number | undefined; alert?: boolean }) {
  return (
    <Panel>
      <div className="text-[11px] text-zinc-400">{label}</div>
      <div
        className={cn(
          'mt-1 font-mono text-lg font-semibold tabular-nums',
          alert && (value ?? 0) > 0 ? 'text-rose-300' : 'text-white',
        )}
      >
        {value ?? '—'}
      </div>
    </Panel>
  );
}

export function SettingsPage({
  currentUserId,
  onCompanyNameChanged,
}: {
  currentUserId: string;
  onCompanyNameChanged?: (name: string) => void;
}) {
  const confirm = useConfirm();
  const { pushToast } = useToast();
  const [tab, setTab] = useState<SettingsTab>('team');
  const [banner, setBanner] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Which control is working, so only that one shows a spinner. */
  const [busy, setBusy] = useState<string | null>(null);

  // Team
  const [team, setTeam] = useState<TeamPayload | null>(null);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<Role>('sales_rep');
  const [inviteRepCode, setInviteRepCode] = useState('');
  const [latestInvite, setLatestInvite] = useState<{ email: string; token: string } | null>(null);

  // Accounting and email
  const [accountingInfo, setAccountingInfo] = useState<AccountingIntegrationsPayload | null>(null);
  const [emailInfo, setEmailInfo] = useState<EmailIntegrationPayload | null>(null);
  const [testRecipient, setTestRecipient] = useState('');

  // Workspace and API keys
  const [company, setCompany] = useState<CompanySettingsPayload | null>(null);
  const [companyName, setCompanyName] = useState('');
  const [dailyLimit, setDailyLimit] = useState('');
  const [dqDrafts, setDqDrafts] = useState<Record<keyof DqThresholds, string> | null>(null);
  const [apiKeys, setApiKeys] = useState<ApiKeyItem[] | null>(null);
  const [newKeyName, setNewKeyName] = useState('');
  const [newKeyScopes, setNewKeyScopes] = useState<ApiKeyScope[]>(['ontology:read', 'ontology:execute']);
  const [newKeyRole, setNewKeyRole] = useState<'' | 'credit_control' | 'sales_rep'>('');
  const [newKeyRepCode, setNewKeyRepCode] = useState('');
  const [createdKeySecret, setCreatedKeySecret] = useState<string | null>(null);

  // Audit log
  const [auditItems, setAuditItems] = useState<AuditEventItem[] | null>(null);
  const [auditCursor, setAuditCursor] = useState<string | null>(null);
  const [auditFilter, setAuditFilter] = useState('');
  const [appliedFilter, setAppliedFilter] = useState('');
  const [loadingAudit, setLoadingAudit] = useState(false);
  const auditRequest = useRef(0);

  // Health and security
  const [health, setHealth] = useState<HealthPayload | null>(null);
  const [runs, setRuns] = useState<PipelineRunItem[]>([]);
  const [checks, setChecks] = useState<DataCheckItem[]>([]);
  const [loadingHealth, setLoadingHealth] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');

  const loadTeam = useCallback(async () => {
    try {
      const res = await api.listTeam();
      setTeam(res.data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load team');
    }
  }, []);

  const loadEmail = useCallback(async () => {
    try {
      const res = await api.getEmailIntegration();
      setEmailInfo(res.data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load email integration');
    }
  }, []);

  const loadAccounting = useCallback(async () => {
    try {
      const res = await api.getAccountingIntegrations();
      setAccountingInfo(res.data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load accounting integrations');
    }
  }, []);

  const loadCompany = useCallback(async () => {
    try {
      const res = await api.getCompanySettings();
      setCompany(res.data);
      setCompanyName(res.data.name);
      setDailyLimit(String(res.data.daily_email_limit));
      setDqDrafts(toDrafts(res.data.dq_thresholds));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load workspace settings');
    }
  }, []);

  const loadApiKeys = useCallback(async () => {
    try {
      const res = await api.listApiKeys();
      setApiKeys(res.data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load API keys');
    }
  }, []);

  const loadAudit = useCallback(async (eventType: string, cursor: string | null) => {
    const request = ++auditRequest.current;
    setLoadingAudit(true);
    try {
      const res = await api.listAuditEvents({
        event_type: eventType || undefined,
        cursor: cursor ?? undefined,
        limit: 25,
      });
      if (request !== auditRequest.current) return;
      setAuditItems((prev) => (cursor && prev ? [...prev, ...res.data.items] : res.data.items));
      setAuditCursor(res.data.next_cursor);
      setAppliedFilter(eventType);
    } catch (err) {
      if (request !== auditRequest.current) return;
      setError(err instanceof ApiError ? err.message : 'Failed to load audit log');
    } finally {
      if (request === auditRequest.current) setLoadingAudit(false);
    }
  }, []);

  const loadHealth = useCallback(async () => {
    setLoadingHealth(true);
    try {
      const [hRes, rRes, cRes] = await Promise.all([api.getHealth(), api.listRuns(), api.listChecks()]);
      setHealth(hRes.data);
      setRuns(rRes.data);
      setChecks(cRes.data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load system health');
    } finally {
      setLoadingHealth(false);
    }
  }, []);

  useEffect(() => {
    setError(null);
    setBanner(null);
    if (tab === 'team') void loadTeam();
    if (tab === 'accounting') void loadAccounting();
    if (tab === 'email') void loadEmail();
    if (tab === 'workspace') {
      void loadCompany();
      void loadApiKeys();
    }
    if (tab === 'audit') {
      setAuditFilter('');
      void loadAudit('', null);
    }
    if (tab === 'health') void loadHealth();
  }, [tab, loadTeam, loadAccounting, loadEmail, loadCompany, loadApiKeys, loadAudit, loadHealth]);

  /** Runs one change at a time per control: clears old messages, shows progress, reports failures. */
  async function run(key: string, fallback: string, work: () => Promise<void>) {
    setBusy(key);
    setError(null);
    setBanner(null);
    try {
      await work();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : fallback);
    } finally {
      setBusy((current) => (current === key ? null : current));
    }
  }

  async function copyText(text: string, message: string) {
    try {
      await navigator.clipboard.writeText(text);
      pushToast('success', message);
    } catch {
      pushToast('error', 'Your browser blocked the copy. Select the text and copy it instead.');
    }
  }

  function handleInvite(e: FormEvent) {
    e.preventDefault();
    setLatestInvite(null);
    void run('invite', 'Failed to create invite', async () => {
      const res = await api.createInvite({
        email: inviteEmail.trim(),
        role: inviteRole,
        rep_code: inviteRole === 'sales_rep' ? inviteRepCode.trim() : null,
      });
      setLatestInvite({ email: res.data.email, token: res.data.invite_token });
      setInviteEmail('');
      setInviteRepCode('');
      await loadTeam();
    });
  }

  async function handleRevokeInvite(invite: TeamPayload['pending_invitations'][number]) {
    const ok = await confirm({
      title: 'Revoke this invitation?',
      body: `The invite token for ${invite.email} stops working. You can invite them again later.`,
      confirmLabel: 'Revoke invitation',
      tone: 'destructive',
    });
    if (!ok) return;
    await run(`invite:${invite.id}`, 'Failed to revoke invite', async () => {
      await api.revokeInvite(invite.id);
      await loadTeam();
      setBanner(`Invitation for ${invite.email} revoked.`);
    });
  }

  async function handleToggleUserActive(user: TeamPayload['users'][number]) {
    const nextActive = !user.active;
    if (!nextActive) {
      const ok = await confirm({
        title: `Deactivate ${user.name}?`,
        body: 'They are signed out everywhere and cannot sign in until you reactivate them.',
        confirmLabel: 'Deactivate',
        tone: 'destructive',
      });
      if (!ok) return;
    }
    await run(`user:${user.id}`, 'Failed to update user', async () => {
      const res = await api.updateTeamUser(user.id, { active: nextActive });
      await loadTeam();
      const ended = res.data.sessions_revoked;
      setBanner(
        nextActive
          ? `${user.name} can sign in again.`
          : `${user.name} is deactivated. ${ended} open session${ended === 1 ? ' was' : 's were'} ended.`,
      );
    });
  }

  function handleConnectAccounting(provider: AccountingProvider) {
    void run(`connect:${provider}`, `Failed to connect ${ACCOUNTING_LABELS[provider].title}`, async () => {
      const res = await api.connectAccountingProvider(provider);
      window.location.href = res.data.authorize_url;
    });
  }

  function handleSyncAccounting(provider: AccountingProvider) {
    void run(`sync:${provider}`, `Failed to sync ${ACCOUNTING_LABELS[provider].title}`, async () => {
      const res = await api.syncAccountingProvider(provider);
      await loadAccounting();
      const s = res.data;
      setBanner(
        `Synced ${ACCOUNTING_LABELS[provider].title}: ${s.customers_synced} customers, ${s.invoices_synced} invoices, ${s.payments_synced} payments. ${s.outcomes_recovered} recoveries found.`,
      );
    });
  }

  function handleToggleAccountingSync(provider: AccountingProvider, nextEnabled: boolean) {
    void run(`schedule:${provider}`, 'Failed to update sync setting', async () => {
      await api.toggleAccountingSync(provider, nextEnabled);
      await loadAccounting();
      setBanner(
        `Scheduled sync for ${ACCOUNTING_LABELS[provider].title} is ${nextEnabled ? 'on' : 'paused'}.`,
      );
    });
  }

  async function handleDisconnectAccounting(provider: AccountingProvider) {
    const { title } = ACCOUNTING_LABELS[provider];
    const ok = await confirm({
      title: `Disconnect ${title}?`,
      body: 'Syncing stops and the saved access tokens are deleted. Reconnecting means signing in again.',
      confirmLabel: 'Disconnect',
      tone: 'destructive',
    });
    if (!ok) return;
    await run(`disconnect:${provider}`, `Failed to disconnect ${title}`, async () => {
      await api.disconnectAccountingProvider(provider);
      await loadAccounting();
      setBanner(`${title} disconnected.`);
    });
  }

  function handleConnectMail(provider: MailProvider) {
    void run(`connect:${provider}`, `Failed to connect ${MAIL_LABELS[provider]}`, async () => {
      const res = await api.connectEmailProvider(provider);
      window.location.href = res.data.authorize_url;
    });
  }

  function handleTestEmail(e: FormEvent) {
    e.preventDefault();
    void run('test-email', 'Test email failed', async () => {
      const res = await api.testEmailIntegration(testRecipient.trim() || undefined);
      const { to, delivery_mode, message_id } = res.data.delivery;
      await loadEmail();
      setBanner(
        delivery_mode === 'dry_run'
          ? `Dry run: the test email to ${to} was recorded, not sent.`
          : `Test email sent to ${to} (${message_id}).`,
      );
    });
  }

  async function handleDisconnectEmail() {
    const ok = await confirm({
      title: 'Disconnect email?',
      body: 'The saved access tokens are deleted and yastr goes back to dry run: approved emails are recorded but not sent.',
      confirmLabel: 'Disconnect',
      tone: 'destructive',
    });
    if (!ok) return;
    await run('disconnect-email', 'Failed to disconnect email', async () => {
      await api.disconnectEmailIntegration();
      await loadEmail();
      setBanner('Email disconnected. yastr is in dry run.');
    });
  }

  function handleSaveCompany(e: FormEvent) {
    e.preventDefault();
    void run('company', 'Failed to save workspace settings', async () => {
      const res = await api.updateCompanySettings({
        name: companyName.trim(),
        daily_email_limit: Number(dailyLimit),
      });
      setCompany(res.data);
      onCompanyNameChanged?.(res.data.name);
      setBanner('Company settings saved.');
    });
  }

  function handleSaveDqThresholds(e: FormEvent) {
    e.preventDefault();
    if (!dqDrafts) return;
    void run('dq', 'Failed to save data-quality limits', async () => {
      const res = await api.updateCompanySettings({
        dq_thresholds: {
          max_drop_pct: Number(dqDrafts.max_drop_pct),
          drop_min_prior_rows: Number(dqDrafts.drop_min_prior_rows),
          max_orphan_invoices: Number(dqDrafts.max_orphan_invoices),
          max_bad_balances: Number(dqDrafts.max_bad_balances),
          override_ttl_days: Number(dqDrafts.override_ttl_days),
        },
      });
      setCompany(res.data);
      setDqDrafts(toDrafts(res.data.dq_thresholds));
      setBanner('Data-quality limits saved. They apply from the next check.');
    });
  }

  function handleCreateApiKey(e: FormEvent) {
    e.preventDefault();
    if (!newKeyName.trim() || newKeyScopes.length === 0) return;
    if (newKeyRole === 'sales_rep' && !newKeyRepCode.trim()) return;
    setCreatedKeySecret(null);
    void run('create-key', 'Failed to create API key', async () => {
      const res = await api.createApiKey(newKeyName.trim(), newKeyScopes, {
        acting_role: newKeyRole || null,
        acting_rep_code: newKeyRole === 'sales_rep' ? newKeyRepCode.trim() : null,
      });
      setCreatedKeySecret(res.data.api_key);
      setNewKeyName('');
      setNewKeyRole('');
      setNewKeyRepCode('');
      await loadApiKeys();
    });
  }

  function toggleKeyScope(scope: ApiKeyScope) {
    setNewKeyScopes((prev) => (prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope]));
  }

  async function handleRevokeApiKey(key: ApiKeyItem) {
    const ok = await confirm({
      title: `Revoke ${key.name}?`,
      body: 'Anything using this key loses access straight away. This cannot be undone.',
      confirmLabel: 'Revoke key',
      tone: 'destructive',
    });
    if (!ok) return;
    await run(`key:${key.id}`, 'Failed to revoke API key', async () => {
      await api.revokeApiKey(key.id);
      await loadApiKeys();
      setBanner(`${key.name} revoked.`);
    });
  }

  function handleChangePassword(e: FormEvent) {
    e.preventDefault();
    void run('password', 'Failed to change password', async () => {
      await api.changePassword({ current_password: currentPassword, new_password: newPassword });
      setCurrentPassword('');
      setNewPassword('');
      setBanner('Password changed. Your other sessions have been signed out.');
    });
  }

  const accountingLinked = accountingInfo?.connections.some((c) => c.status !== 'disconnected') ?? false;
  const mail = emailInfo?.connection;
  const mailProvider = mail && mail.provider !== 'dry_run' ? mail.provider : null;
  const seenEventTypes = [...new Set(auditItems?.map((ev) => ev.event_type) ?? [])].sort();

  return (
    <div className="space-y-5">
      <PageHeader
        title="System Settings"
        subtitle="Team access, connected services, API keys and the audit trail."
      />

      <Segmented ariaLabel="Settings sections" value={tab} onChange={setTab} options={TABS} />

      {banner && (
        <Banner tone="success" onDismiss={() => setBanner(null)}>
          {banner}
        </Banner>
      )}
      {error && (
        <Banner tone="error" onDismiss={() => setError(null)}>
          {error}
        </Banner>
      )}

      {tab === 'team' && (
        <TabBody key="team">
          <Card className="space-y-4 p-5">
            <SectionTitle icon={UserPlus} hint="Creates a one-time token for them to finish signing up with.">
              Invite someone
            </SectionTitle>
            <form
              onSubmit={handleInvite}
              className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2 lg:grid-cols-[2fr_1fr_1fr_auto]"
            >
              <Field label="Work email" className="sm:max-lg:col-span-2">
                <Input
                  type="email"
                  required
                  autoComplete="off"
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                />
              </Field>
              <Field label="Role">
                <Select value={inviteRole} onChange={(e) => setInviteRole(e.target.value as Role)}>
                  {(['sales_rep', 'credit_control', 'owner', 'admin'] as const).map((r) => (
                    <option key={r} value={r}>
                      {roleLabel(r)}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Rep code">
                <Input
                  placeholder={inviteRole === 'sales_rep' ? 'e.g. REP_C' : 'Sales reps only'}
                  required={inviteRole === 'sales_rep'}
                  disabled={inviteRole !== 'sales_rep'}
                  maxLength={32}
                  value={inviteRole === 'sales_rep' ? inviteRepCode : ''}
                  onChange={(e) => setInviteRepCode(e.target.value)}
                />
              </Field>
              <Button type="submit" loading={busy === 'invite'} className="sm:max-lg:col-span-2 sm:max-lg:justify-self-end">
                Create invite
              </Button>
            </form>
            {latestInvite && (
              <OneTimeSecret
                label={`Invite token for ${latestInvite.email}. It is shown once, so share it now.`}
                value={latestInvite.token}
                onCopy={() => void copyText(latestInvite.token, 'Invite token copied')}
              />
            )}
          </Card>

          <Card className="overflow-hidden">
            <SectionTitle icon={Users} className="px-5 pb-3 pt-5">
              Members{team ? ` (${team.users.length})` : ''}
            </SectionTitle>
            {!team ? (
              !error && <SkeletonRows rows={4} />
            ) : (
              <div className="overflow-x-auto">
                <table className="yastr-table yastr-table-flush">
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Role</th>
                      <th className="hidden sm:table-cell">Rep code</th>
                      <th className="hidden sm:table-cell">Status</th>
                      <th>
                        <span className="sr-only">Action</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody className="yastr-stagger">
                    {team.users.map((u) => (
                      <tr key={u.id}>
                        <td>
                          <div className="font-medium text-white">{u.name}</div>
                          <div className="break-all text-zinc-500">{u.email}</div>
                        </td>
                        <td>
                          {roleLabel(u.role)}
                          {!u.active && <div className="text-[11px] text-zinc-500 sm:hidden">Inactive</div>}
                        </td>
                        <td className="hidden font-mono sm:table-cell">{u.rep_code ?? '—'}</td>
                        <td className="hidden sm:table-cell">
                          <Badge variant={u.active ? 'success' : 'muted'}>{u.active ? 'Active' : 'Inactive'}</Badge>
                        </td>
                        <td className="text-right">
                          {u.id === currentUserId ? (
                            <span className="text-[11px] text-zinc-500">You</span>
                          ) : (
                            <Button
                              variant={u.active ? 'ghost' : 'outline'}
                              size="sm"
                              loading={busy === `user:${u.id}`}
                              onClick={() => void handleToggleUserActive(u)}
                            >
                              {u.active ? 'Deactivate' : 'Reactivate'}
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          {team && team.pending_invitations.length > 0 && (
            <Card className="overflow-hidden">
              <SectionTitle className="px-5 pb-3 pt-5">Pending invitations</SectionTitle>
              <div className="divide-y divide-white/[0.06] border-t border-white/[0.06]">
                {team.pending_invitations.map((inv) => (
                  <div key={inv.id} className="flex items-center justify-between gap-3 px-5 py-3 text-xs">
                    <div className="min-w-0">
                      <div className="break-all font-medium text-white">{inv.email}</div>
                      <div className="mt-0.5 text-zinc-500">
                        {roleLabel(inv.role)}
                        {inv.rep_code && <span className="font-mono"> {inv.rep_code}</span>}, expires{' '}
                        {formatDateTime(inv.expires_at)}
                      </div>
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      loading={busy === `invite:${inv.id}`}
                      onClick={() => void handleRevokeInvite(inv)}
                    >
                      Revoke
                    </Button>
                  </div>
                ))}
              </div>
            </Card>
          )}
        </TabBody>
      )}

      {tab === 'accounting' && (
        <TabBody key="accounting">
          {!accountingInfo ? (
            !error && (
              <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3" role="status" aria-label="Loading accounting">
                {[0, 1, 2].map((i) => (
                  <Skeleton key={i} className="h-48 rounded-2xl" />
                ))}
              </div>
            )
          ) : (
            <div className="yastr-stagger grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
              {accountingInfo.connections.map((conn) => {
                const meta = ACCOUNTING_LABELS[conn.provider];
                const linked = conn.status !== 'disconnected';
                const needsSetup = conn.oauth_configured === false;
                return (
                  <Card key={conn.provider} className="flex min-w-0 flex-col justify-between gap-5 p-5">
                    <div className="space-y-3">
                      <div className="flex items-start justify-between gap-3">
                        <h2 className="text-sm font-semibold text-white">{meta.title}</h2>
                        <Badge
                          variant={
                            conn.status === 'connected' ? 'success' : conn.status === 'error' ? 'high' : 'muted'
                          }
                        >
                          {conn.status === 'connected'
                            ? 'Connected'
                            : conn.status === 'error'
                              ? 'Needs attention'
                              : 'Not connected'}
                        </Badge>
                      </div>
                      <p className="text-xs leading-relaxed text-zinc-400">{meta.subtitle}</p>
                      {linked ? (
                        <dl className="space-y-1 text-xs">
                          {conn.tenant_name && (
                            <div className="flex justify-between gap-3">
                              <dt className="text-zinc-500">Organisation</dt>
                              <dd className="min-w-0 truncate text-zinc-200">{conn.tenant_name}</dd>
                            </div>
                          )}
                          <div className="flex justify-between gap-3">
                            <dt className="text-zinc-500">Last sync</dt>
                            <dd className="text-zinc-200">
                              {conn.last_sync_at ? formatDateTime(conn.last_sync_at) : 'Never'}
                            </dd>
                          </div>
                          <div className="flex justify-between gap-3">
                            <dt className="text-zinc-500">Scheduled sync</dt>
                            <dd className="text-zinc-200">{conn.sync_enabled ? 'On' : 'Paused'}</dd>
                          </div>
                        </dl>
                      ) : (
                        <ConnectionSetup
                          needsSetup={needsSetup}
                          redirectUri={conn.redirect_uri}
                          onCopy={(uri) => void copyText(uri, `${meta.title} redirect URI copied`)}
                        />
                      )}
                      {conn.last_error && <Banner tone="error">{conn.last_error}</Banner>}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 border-t border-white/[0.06] pt-4">
                      {!linked ? (
                        <Button
                          size="sm"
                          variant={needsSetup || accountingLinked ? 'outline' : 'default'}
                          loading={busy === `connect:${conn.provider}`}
                          onClick={() => handleConnectAccounting(conn.provider)}
                        >
                          Connect
                        </Button>
                      ) : (
                        <>
                          <Button
                            size="sm"
                            loading={busy === `sync:${conn.provider}`}
                            onClick={() => handleSyncAccounting(conn.provider)}
                          >
                            <RefreshCw className="h-3.5 w-3.5" />
                            Sync now
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            loading={busy === `schedule:${conn.provider}`}
                            onClick={() => handleToggleAccountingSync(conn.provider, !conn.sync_enabled)}
                          >
                            {conn.sync_enabled ? 'Pause schedule' : 'Resume schedule'}
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            loading={busy === `disconnect:${conn.provider}`}
                            onClick={() => void handleDisconnectAccounting(conn.provider)}
                          >
                            Disconnect
                          </Button>
                        </>
                      )}
                    </div>
                  </Card>
                );
              })}
            </div>
          )}

          <Card className="overflow-hidden">
            <SectionTitle className="px-5 pb-3 pt-5">Recent syncs</SectionTitle>
            {!accountingInfo ? (
              !error && <SkeletonRows rows={3} />
            ) : accountingInfo.recent_runs.length === 0 ? (
              <EmptyState icon={Landmark} title="No syncs yet" className="pt-6">
                Connect Xero, QuickBooks Online or Sage and each sync is listed here.
              </EmptyState>
            ) : (
              <div className="overflow-x-auto">
                <table className="yastr-table yastr-table-flush">
                  <thead>
                    <tr>
                      <th>Started</th>
                      <th>System</th>
                      <th>Status</th>
                      <th className="text-right!">Customers</th>
                      <th className="text-right!">Invoices</th>
                      <th className="text-right!">Payments</th>
                      <th className="text-right!">Recoveries</th>
                    </tr>
                  </thead>
                  <tbody>
                    {accountingInfo.recent_runs.map((r) => (
                      <tr key={r.id}>
                        <td className="whitespace-nowrap">
                          {formatDateTime(r.started_at)}
                          <div className="text-[11px] text-zinc-500">{r.trigger === 'cron' ? 'Scheduled' : 'Manual'}</div>
                        </td>
                        <td className="whitespace-nowrap text-white!">{ACCOUNTING_LABELS[r.provider].title}</td>
                        <td>
                          <Badge
                            variant={r.status === 'succeeded' ? 'success' : r.status === 'failed' ? 'high' : 'muted'}
                          >
                            {r.status}
                          </Badge>
                          {r.error_message && (
                            <div className="mt-1 max-w-xs text-[11px] text-rose-300">{r.error_message}</div>
                          )}
                        </td>
                        <td className="yastr-table-num">{r.customers_synced}</td>
                        <td className="yastr-table-num">{r.invoices_synced}</td>
                        <td className="yastr-table-num">{r.payments_synced}</td>
                        <td className="yastr-table-num">{r.outcomes_recovered}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </TabBody>
      )}

      {tab === 'email' && (
        <TabBody key="email">
          <Card className="space-y-4 p-5">
            <SectionTitle
              icon={Mail}
              hint={
                mail && !mailProvider
                  ? 'Approved emails are recorded but not sent until you connect a mailbox.'
                  : 'Approved emails are sent from the connected mailbox. Access tokens are stored encrypted.'
              }
              actions={
                mail && (
                  <Badge
                    variant={
                      !mailProvider ? 'muted' : mail.status === 'connected' ? 'success' : mail.status === 'error' ? 'high' : 'muted'
                    }
                  >
                    {!mailProvider
                      ? 'Dry run, not connected'
                      : `${MAIL_LABELS[mailProvider]}: ${mail.status === 'error' ? 'needs attention' : mail.status}`}
                  </Badge>
                )
              }
            >
              Sending mailbox
            </SectionTitle>

            {mail?.last_error && <Banner tone="error">{mail.last_error}</Banner>}

            {!emailInfo ? (
              !error && <Skeleton className="h-28" />
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {(['graph', 'gmail'] as const).map((p) => {
                  const readiness = emailInfo.providers_readiness?.[p];
                  const needsSetup = readiness?.oauth_configured === false;
                  const active = mailProvider === p;
                  return (
                    <Panel key={p} className="flex min-w-0 flex-col justify-between gap-3">
                      <div className="space-y-2">
                        <h3 className="text-xs font-semibold text-white">{MAIL_LABELS[p]}</h3>
                        {active ? (
                          <p className="break-all text-xs text-zinc-400">
                            {mail?.from_email ?? mail?.account_label ?? 'Connected'}
                          </p>
                        ) : (
                          <ConnectionSetup
                            needsSetup={needsSetup}
                            redirectUri={readiness?.redirect_uri}
                            onCopy={(uri) => void copyText(uri, `${MAIL_LABELS[p]} redirect URI copied`)}
                          />
                        )}
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          size="sm"
                          variant={needsSetup || mailProvider ? 'outline' : 'default'}
                          loading={busy === `connect:${p}`}
                          onClick={() => handleConnectMail(p)}
                        >
                          {active ? 'Reconnect' : 'Connect'}
                        </Button>
                        {active && (
                          <Button
                            variant="ghost"
                            size="sm"
                            loading={busy === 'disconnect-email'}
                            onClick={() => void handleDisconnectEmail()}
                          >
                            Disconnect
                          </Button>
                        )}
                      </div>
                    </Panel>
                  );
                })}
              </div>
            )}

            <form
              onSubmit={handleTestEmail}
              className="flex flex-wrap items-end gap-3 border-t border-white/[0.06] pt-4"
            >
              <Field label="Send a test email to" className="w-full sm:w-80">
                <Input
                  type="email"
                  placeholder="Leave blank to use your own"
                  value={testRecipient}
                  onChange={(e) => setTestRecipient(e.target.value)}
                />
              </Field>
              <Button type="submit" variant="outline" loading={busy === 'test-email'}>
                <Send className="h-3.5 w-3.5" />
                Send test
              </Button>
            </form>
          </Card>

          <Card className="overflow-hidden">
            <SectionTitle className="px-5 pb-3 pt-5">Recent deliveries</SectionTitle>
            {!emailInfo ? (
              !error && <SkeletonRows rows={3} />
            ) : emailInfo.recent_deliveries.length === 0 ? (
              <EmptyState icon={Send} title="Nothing sent yet" className="pt-6">
                Every email yastr sends, or records in dry run, is listed here.
              </EmptyState>
            ) : (
              <div className="overflow-x-auto">
                <table className="yastr-table yastr-table-flush">
                  <thead>
                    <tr>
                      <th>Recipient</th>
                      <th>Status</th>
                      <th className="hidden md:table-cell">Reference</th>
                      <th className="hidden sm:table-cell">Time</th>
                    </tr>
                  </thead>
                  <tbody>
                    {emailInfo.recent_deliveries.map((d) => {
                      const dryRun = d.provider === 'dry_run' && d.status === 'sent';
                      return (
                        <tr key={d.id}>
                          <td>
                            <div className="break-all text-white">{d.recipient}</div>
                            <div className="text-[11px] text-zinc-500 sm:hidden">{formatDateTime(d.created_at)}</div>
                          </td>
                          <td>
                            <Badge variant={dryRun ? 'muted' : d.status === 'sent' ? 'success' : 'high'}>
                              {dryRun ? 'Dry run' : d.status.replace(/_/g, ' ')}
                            </Badge>
                          </td>
                          <td className="hidden break-all font-mono text-[11px] md:table-cell">
                            {d.error_message ?? d.provider_message_id ?? '—'}
                          </td>
                          <td className="hidden whitespace-nowrap sm:table-cell">{formatDateTime(d.created_at)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </TabBody>
      )}

      {tab === 'workspace' && (
        <TabBody key="workspace">
          <Card className="space-y-4 p-5">
            <SectionTitle icon={Settings}>Company</SectionTitle>
            {!company ? (
              !error && <Skeleton className="h-16" />
            ) : (
              <form
                onSubmit={handleSaveCompany}
                className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[2fr_1fr_auto]"
              >
                <Field label="Company name">
                  <Input value={companyName} maxLength={120} onChange={(e) => setCompanyName(e.target.value)} required />
                </Field>
                <Field label="Emails per day, at most">
                  <Input
                    type="number"
                    min={1}
                    max={5000}
                    step={1}
                    value={dailyLimit}
                    onChange={(e) => setDailyLimit(e.target.value)}
                    required
                  />
                </Field>
                <Button type="submit" variant="outline" className="justify-self-end" loading={busy === 'company'}>
                  Save company
                </Button>
              </form>
            )}
          </Card>

          <Card className="space-y-4 p-5">
            <SectionTitle hint="If a sync or import breaks one of these limits, yastr stops creating actions until the data is fixed or an owner overrides it in Rules & Code. Owners are alerted on the Overview and by email.">
              Data-quality limits
            </SectionTitle>
            {!dqDrafts ? (
              !error && <Skeleton className="h-36" />
            ) : (
              <form onSubmit={handleSaveDqThresholds} className="space-y-4">
                <div className="grid grid-cols-1 gap-x-3 gap-y-4 sm:grid-cols-2 xl:grid-cols-3">
                  {DQ_FIELDS.map((f) => (
                    <Field key={f.key} label={f.label} hint={f.hint}>
                      <Input
                        type="number"
                        min={f.min}
                        max={f.max}
                        step={1}
                        value={dqDrafts[f.key]}
                        onChange={(e) => setDqDrafts({ ...dqDrafts, [f.key]: e.target.value })}
                        required
                      />
                    </Field>
                  ))}
                </div>
                <div className="flex justify-end">
                  <Button type="submit" variant="outline" loading={busy === 'dq'}>
                    Save limits
                  </Button>
                </div>
              </form>
            )}
          </Card>

          <Card className="overflow-hidden">
            <div className="space-y-4 p-5">
              <SectionTitle
                icon={KeyRound}
                hint="For AI agents, MCP servers and ERP sync. A key has the same access as you, within the scopes you pick, and every use is audited."
              >
                API keys
              </SectionTitle>
              <form onSubmit={handleCreateApiKey} className="space-y-3.5">
                <div className="flex flex-wrap items-end gap-3">
                  <Field label="Key name" className="w-full sm:w-64">
                    <Input
                      placeholder="e.g. Rep A Copilot MCP"
                      value={newKeyName}
                      onChange={(e) => setNewKeyName(e.target.value)}
                      required
                    />
                  </Field>
                  <Field label="Role ceiling (optional)" className="w-full sm:w-48">
                    <Select
                      value={newKeyRole}
                      onChange={(e) => setNewKeyRole(e.target.value as '' | 'credit_control' | 'sales_rep')}
                    >
                      <option value="">Same as owner</option>
                      <option value="credit_control">Credit control</option>
                      <option value="sales_rep">Sales rep (row-scoped)</option>
                    </Select>
                  </Field>
                  {newKeyRole === 'sales_rep' && (
                    <Field label="Rep code" className="w-full sm:w-32">
                      <Input
                        placeholder="REP_A"
                        value={newKeyRepCode}
                        onChange={(e) => setNewKeyRepCode(e.target.value)}
                        required
                      />
                    </Field>
                  )}
                  <Button
                    type="submit"
                    loading={busy === 'create-key'}
                    disabled={newKeyScopes.length === 0 || (newKeyRole === 'sales_rep' && !newKeyRepCode.trim())}
                  >
                    Create key
                  </Button>
                </div>
                <div className="flex flex-col gap-2.5 md:flex-row md:flex-wrap md:gap-x-6">
                  {KEY_SCOPES.map((s) => (
                    <Checkbox
                      key={s.id}
                      checked={newKeyScopes.includes(s.id)}
                      onChange={() => toggleKeyScope(s.id)}
                      label={
                        <>
                          <span className="font-mono">{s.id}</span>{' '}
                          <span className="font-normal text-zinc-500">{s.note}</span>
                        </>
                      }
                    />
                  ))}
                </div>
              </form>
              {createdKeySecret && (
                <OneTimeSecret
                  label="Your new API key. It is shown once, so copy it now."
                  value={createdKeySecret}
                  onCopy={() => void copyText(createdKeySecret, 'API key copied')}
                />
              )}
            </div>

            {apiKeys === null ? (
              !error && <SkeletonRows rows={2} />
            ) : apiKeys.length === 0 ? (
              <p className="border-t border-white/[0.06] px-5 py-4 text-xs text-zinc-500">No API keys yet.</p>
            ) : (
              <div className="divide-y divide-white/[0.06] border-t border-white/[0.06]">
                {apiKeys.map((k) => (
                  <div
                    key={k.id}
                    className={cn(
                      'flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 py-3 text-xs',
                      k.revoked_at && 'opacity-60',
                    )}
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-white">
                        {k.name} <span className="font-mono font-normal text-zinc-500">{k.key_prefix}…</span>
                      </div>
                      <div className="mt-0.5 text-[11px] text-zinc-500">
                        <span className="font-mono">{k.scopes.join(', ')}</span>
                        {k.acting_role && (
                          <>
                            {' · '}
                            <span className="font-mono text-zinc-300">
                              role:{k.acting_role}
                              {k.acting_rep_code ? ` (${k.acting_rep_code})` : ''}
                            </span>
                          </>
                        )}
                        {' · '}
                        {k.last_used_at ? `last used ${formatDateTime(k.last_used_at)}` : 'never used'}
                      </div>
                    </div>
                    {k.revoked_at ? (
                      <Badge variant="muted">Revoked</Badge>
                    ) : (
                      <Button
                        variant="ghost"
                        size="sm"
                        loading={busy === `key:${k.id}`}
                        onClick={() => void handleRevokeApiKey(k)}
                      >
                        Revoke
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </Card>
        </TabBody>
      )}

      {tab === 'audit' && (
        <TabBody key="audit">
          <Card className="overflow-hidden">
            <SectionTitle
              className="p-5"
              icon={ScrollText}
              hint="Entries can be added but never changed. Open one to see the full record."
              actions={
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void loadAudit(auditFilter.trim(), null);
                  }}
                  className="flex w-full items-center gap-2 sm:w-auto"
                >
                  <Input
                    aria-label="Exact event name"
                    placeholder="Exact event name"
                    list="audit-event-types"
                    value={auditFilter}
                    onChange={(e) => setAuditFilter(e.target.value)}
                    className="sm:w-64"
                  />
                  <datalist id="audit-event-types">
                    {seenEventTypes.map((t) => (
                      <option key={t} value={t} />
                    ))}
                  </datalist>
                  <Button type="submit" variant="outline" disabled={loadingAudit}>
                    Filter
                  </Button>
                </form>
              }
            >
              Audit log
            </SectionTitle>

            {auditItems === null ? (
              !error && <SkeletonRows rows={8} />
            ) : auditItems.length === 0 ? (
              <EmptyState
                icon={ScrollText}
                title={appliedFilter ? `No events named "${appliedFilter}"` : 'No events yet'}
                action={
                  appliedFilter && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setAuditFilter('');
                        void loadAudit('', null);
                      }}
                    >
                      Show all events
                    </Button>
                  )
                }
              />
            ) : (
              <div className="divide-y divide-white/[0.06] border-t border-white/[0.06]">
                {auditItems.map((ev) => (
                  <AuditRow key={ev.id} event={ev} />
                ))}
              </div>
            )}

            {auditCursor && (
              <div className="flex justify-center border-t border-white/[0.06] py-4">
                <Button
                  variant="outline"
                  size="sm"
                  loading={loadingAudit}
                  onClick={() => void loadAudit(appliedFilter, auditCursor)}
                >
                  Load older events
                </Button>
              </div>
            )}
          </Card>
        </TabBody>
      )}

      {tab === 'health' && (
        <TabBody key="health">
          <Card className="space-y-4 p-5">
            <SectionTitle
              icon={Activity}
              actions={
                <>
                  {health && (
                    <Badge variant={health.status === 'ok' ? 'success' : 'high'}>
                      {health.status === 'ok' ? 'Healthy' : 'Degraded'}
                      <span className="ml-1.5 font-mono opacity-80">v{health.version}</span>
                    </Badge>
                  )}
                  <RefreshButton loading={loadingHealth} onClick={() => void loadHealth()} />
                </>
              }
            >
              System health
            </SectionTitle>
            {!health ? (
              !error && <Skeleton className="h-20" />
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <HealthStat label="Actions waiting to send" value={health.unsent_action_queue} />
                <HealthStat label="Failed data-quality checks" value={health.failed_checks} alert />
                <HealthStat label="Scheduled sends given up on" value={health.failed_scheduled_actions} alert />
              </div>
            )}
          </Card>

          <Card className="space-y-4 p-5">
            <SectionTitle icon={Lock} hint="Signs you out everywhere else.">
              Change your password
            </SectionTitle>
            <form
              onSubmit={handleChangePassword}
              className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[1fr_1fr_auto]"
            >
              <Field label="Current password">
                <Input
                  type="password"
                  autoComplete="current-password"
                  required
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                />
              </Field>
              <Field label="New password (10 or more characters)">
                <Input
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={10}
                  maxLength={128}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                />
              </Field>
              <Button type="submit" className="justify-self-end" loading={busy === 'password'}>
                Change password
              </Button>
            </form>
          </Card>

          <Card className="overflow-hidden">
            <SectionTitle className="px-5 pb-3 pt-5">Pipeline runs and checks</SectionTitle>
            {!health ? (
              !error && <SkeletonRows rows={3} />
            ) : (
              <>
                {runs.length === 0 ? (
                  <p className="px-5 pb-5 text-xs text-zinc-500">No batch pipeline runs yet.</p>
                ) : (
                  <div className="divide-y divide-white/[0.06] border-t border-white/[0.06]">
                    {runs.slice(0, 8).map((r) => (
                      <div
                        key={r.run_id}
                        className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 px-5 py-3 text-xs"
                      >
                        <div className="min-w-0">
                          <span className="break-all font-mono text-zinc-100">{r.run_id}</span>{' '}
                          <span className="font-mono text-zinc-500">
                            {/^\d/.test(r.transform_version) ? 'v' : ''}
                            {r.transform_version}
                          </span>
                          {r.error_message && <div className="mt-0.5 text-[11px] text-rose-300">{r.error_message}</div>}
                        </div>
                        <div className="flex items-center gap-3">
                          <span className="text-zinc-500">{formatDateTime(r.finished_at ?? r.started_at)}</span>
                          <Badge variant={r.status === 'succeeded' ? 'success' : 'high'}>{r.status}</Badge>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                {checks.length > 0 && (
                  <div className="grid grid-cols-1 gap-3 border-t border-white/[0.06] p-5 md:grid-cols-2">
                    {checks.map((chk) => (
                      <Panel key={chk.id} className="flex items-center justify-between gap-3 py-2.5 text-xs">
                        <span className="min-w-0 break-words text-zinc-200">{chk.check_name.replace(/_/g, ' ')}</span>
                        <Badge variant={chk.passed ? 'success' : 'high'}>
                          <span className="font-mono tabular-nums">
                            {chk.actual_value} ({chk.threshold})
                          </span>
                        </Badge>
                      </Panel>
                    ))}
                  </div>
                )}
              </>
            )}
          </Card>
        </TabBody>
      )}
    </div>
  );
}

function TabBody({ children }: { children: ReactNode }) {
  return <div className="yastr-screen-enter space-y-5">{children}</div>;
}

/** What still has to be done before a provider can be connected. */
function ConnectionSetup({
  needsSetup,
  redirectUri,
  onCopy,
}: {
  needsSetup: boolean;
  redirectUri: string | undefined;
  onCopy: (uri: string) => void;
}) {
  if (!redirectUri) return null;
  return (
    <p className="text-[11px] leading-relaxed text-zinc-500">
      {needsSetup ? 'Set-up needed: add its OAuth secrets in Cloudflare first. ' : 'OAuth secrets are in place. '}
      <TextLink className="text-[11px]" onClick={() => onCopy(redirectUri)}>
        Copy redirect URI
      </TextLink>
    </p>
  );
}
