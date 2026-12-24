import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Copy,
  KeyRound,
  Landmark,
  Lock,
  Mail,
  RefreshCw,
  ScrollText,
  Send,
  Settings,
  Trash2,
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
import { formatDateTime } from '../lib/utils';
import { Badge, Button, Card, Input } from '../components/ui';

type SettingsTab = 'team' | 'accounting' | 'email' | 'workspace' | 'audit' | 'health';

const ACCOUNTING_LABELS: Record<AccountingProvider, { title: string; subtitle: string }> = {
  xero: {
    title: 'Xero',
    subtitle: 'Pulls contacts, ACCREC sales invoices, and payments via Xero OAuth 2.0.',
  },
  quickbooks: {
    title: 'QuickBooks Online',
    subtitle: 'Pulls customers, invoices, and linked payments via Intuit QBO API.',
  },
  sage: {
    title: 'Sage Business Cloud',
    subtitle: 'Pulls UK customer contacts, sales invoices, and contact payments via Sage v3.1.',
  },
};

export function SettingsPage({
  currentUserId,
  onCompanyNameChanged,
}: {
  currentUserId: string;
  onCompanyNameChanged?: (name: string) => void;
}) {
  const [tab, setTab] = useState<SettingsTab>('team');
  const [banner, setBanner] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Team state
  const [team, setTeam] = useState<TeamPayload | null>(null);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<Role>('sales_rep');
  const [inviteRepCode, setInviteRepCode] = useState('');
  const [latestInviteToken, setLatestInviteToken] = useState<string | null>(null);
  const [inviting, setInviting] = useState(false);

  // Accounting / ERP state
  const [accountingInfo, setAccountingInfo] = useState<AccountingIntegrationsPayload | null>(null);
  const [syncingProvider, setSyncingProvider] = useState<AccountingProvider | null>(null);

  // Email integration state
  const [emailInfo, setEmailInfo] = useState<EmailIntegrationPayload | null>(null);
  const [testRecipient, setTestRecipient] = useState('');
  const [testingEmail, setTestingEmail] = useState(false);

  // Workspace & API keys state
  const [company, setCompany] = useState<CompanySettingsPayload | null>(null);
  const [companyName, setCompanyName] = useState('');
  const [dailyLimit, setDailyLimit] = useState(50);
  const [savingCompany, setSavingCompany] = useState(false);
  const [dqThresholds, setDqThresholds] = useState<DqThresholds | null>(null);
  const [savingDq, setSavingDq] = useState(false);
  const [apiKeys, setApiKeys] = useState<ApiKeyItem[]>([]);
  const [newKeyName, setNewKeyName] = useState('');
  const [newKeyScopes, setNewKeyScopes] = useState<
    Array<'sync:write' | 'ontology:read' | 'ontology:execute'>
  >(['ontology:read', 'ontology:execute']);
  const [createdKeySecret, setCreatedKeySecret] = useState<string | null>(null);

  // Audit log state
  const [auditItems, setAuditItems] = useState<AuditEventItem[]>([]);
  const [auditCursor, setAuditCursor] = useState<string | null>(null);
  const [auditFilter, setAuditFilter] = useState('');
  const [loadingAudit, setLoadingAudit] = useState(false);

  // System health & security state
  const [health, setHealth] = useState<HealthPayload | null>(null);
  const [runs, setRuns] = useState<PipelineRunItem[]>([]);
  const [checks, setChecks] = useState<DataCheckItem[]>([]);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [changingPassword, setChangingPassword] = useState(false);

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

  const loadWorkspace = useCallback(async () => {
    try {
      const [compRes, keysRes] = await Promise.all([api.getCompanySettings(), api.listApiKeys()]);
      setCompany(compRes.data);
      setCompanyName(compRes.data.name);
      setDailyLimit(compRes.data.daily_email_limit);
      setDqThresholds(compRes.data.dq_thresholds);
      setApiKeys(keysRes.data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load workspace settings');
    }
  }, []);

  const loadAudit = useCallback(
    async (opts?: { append?: boolean; cursor?: string | null; eventType?: string }) => {
      setLoadingAudit(true);
      try {
        const res = await api.listAuditEvents({
          event_type: (opts?.eventType ?? auditFilter).trim() || undefined,
          cursor: opts?.cursor ?? undefined,
          limit: 25,
        });
        setAuditItems((prev) => (opts?.append ? [...prev, ...res.data.items] : res.data.items));
        setAuditCursor(res.data.next_cursor);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Failed to load audit log');
      } finally {
        setLoadingAudit(false);
      }
    },
    [auditFilter],
  );

  const loadHealth = useCallback(async () => {
    try {
      const [hRes, rRes, cRes] = await Promise.all([api.getHealth(), api.listRuns(), api.listChecks()]);
      setHealth(hRes.data);
      setRuns(rRes.data);
      setChecks(cRes.data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load system health');
    }
  }, []);

  useEffect(() => {
    setError(null);
    setBanner(null);
    if (tab === 'team') void loadTeam();
    if (tab === 'accounting') void loadAccounting();
    if (tab === 'email') void loadEmail();
    if (tab === 'workspace') void loadWorkspace();
    if (tab === 'audit') void loadAudit({ append: false, cursor: null });
    if (tab === 'health') void loadHealth();
  }, [tab, loadTeam, loadAccounting, loadEmail, loadWorkspace, loadAudit, loadHealth]);

  async function handleInvite(e: React.FormEvent) {
    e.preventDefault();
    setInviting(true);
    setError(null);
    setBanner(null);
    setLatestInviteToken(null);
    try {
      const res = await api.createInvite({
        email: inviteEmail.trim(),
        role: inviteRole,
        rep_code: inviteRole === 'sales_rep' ? inviteRepCode.trim() : null,
      });
      setLatestInviteToken(res.data.invite_token);
      setInviteEmail('');
      setInviteRepCode('');
      setBanner(`Invitation created for ${res.data.email}. Share the one-time invite token below.`);
      await loadTeam();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create invite');
    } finally {
      setInviting(false);
    }
  }

  async function handleRevokeInvite(id: string) {
    setError(null);
    try {
      await api.revokeInvite(id);
      await loadTeam();
      setBanner('Invitation revoked.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to revoke invite');
    }
  }

  async function handleToggleUserActive(id: string, nextActive: boolean) {
    setError(null);
    try {
      const res = await api.updateTeamUser(id, { active: nextActive });
      await loadTeam();
      setBanner(
        nextActive
          ? 'User re-activated.'
          : `User deactivated (${res.data.sessions_revoked} active session(s) revoked).`,
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update user');
    }
  }

  async function handleConnectAccounting(provider: AccountingProvider) {
    setError(null);
    try {
      const res = await api.connectAccountingProvider(provider);
      window.location.href = res.data.authorize_url;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : `Failed to start ${provider} OAuth`);
    }
  }

  async function handleSyncAccounting(provider: AccountingProvider) {
    setSyncingProvider(provider);
    setError(null);
    setBanner(null);
    try {
      const res = await api.syncAccountingProvider(provider);
      await loadAccounting();
      setBanner(
        `Synced ${ACCOUNTING_LABELS[provider].title}: ${res.data.customers_synced} customers, ${res.data.invoices_synced} invoices, ${res.data.payments_synced} payments (${res.data.outcomes_recovered} £ outcomes recovered).`,
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : `Failed to sync ${provider}`);
    } finally {
      setSyncingProvider(null);
    }
  }

  async function handleToggleAccountingSync(provider: AccountingProvider, nextEnabled: boolean) {
    setError(null);
    try {
      await api.toggleAccountingSync(provider, nextEnabled);
      await loadAccounting();
      setBanner(
        `${ACCOUNTING_LABELS[provider].title} scheduled auto-sync ${nextEnabled ? 'enabled' : 'paused'}.`,
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to update sync setting');
    }
  }

  async function handleDisconnectAccounting(provider: AccountingProvider) {
    setError(null);
    try {
      await api.disconnectAccountingProvider(provider);
      await loadAccounting();
      setBanner(`${ACCOUNTING_LABELS[provider].title} disconnected and tokens cleared.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : `Failed to disconnect ${provider}`);
    }
  }

  async function handleConnectProvider(provider: 'graph' | 'gmail') {
    setError(null);
    try {
      const res = await api.connectEmailProvider(provider);
      window.location.href = res.data.authorize_url;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : `Failed to start ${provider} OAuth`);
    }
  }

  async function handleTestEmail(e: React.FormEvent) {
    e.preventDefault();
    setTestingEmail(true);
    setError(null);
    setBanner(null);
    try {
      const res = await api.testEmailIntegration(testRecipient.trim() || undefined);
      setBanner(
        `Test email sent to ${res.data.delivery.to} via ${res.data.delivery.delivery_mode} (id: ${res.data.delivery.message_id}).`,
      );
      await loadEmail();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Test email failed');
    } finally {
      setTestingEmail(false);
    }
  }

  async function handleDisconnectEmail() {
    setError(null);
    try {
      await api.disconnectEmailIntegration();
      await loadEmail();
      setBanner('Email integration disconnected and tokens cleared.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to disconnect email');
    }
  }

  async function handleSaveCompany(e: React.FormEvent) {
    e.preventDefault();
    setSavingCompany(true);
    setError(null);
    setBanner(null);
    try {
      const res = await api.updateCompanySettings({
        name: companyName.trim(),
        daily_email_limit: Number(dailyLimit),
      });
      setCompany(res.data);
      onCompanyNameChanged?.(res.data.name);
      setBanner('Workspace settings updated.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save workspace settings');
    } finally {
      setSavingCompany(false);
    }
  }

  async function handleSaveDqThresholds(e: React.FormEvent) {
    e.preventDefault();
    if (!dqThresholds) return;
    setSavingDq(true);
    setError(null);
    setBanner(null);
    try {
      const res = await api.updateCompanySettings({ dq_thresholds: dqThresholds });
      setCompany(res.data);
      setDqThresholds(res.data.dq_thresholds);
      setBanner('Data-quality thresholds updated. They apply from the next DQ run.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save data-quality thresholds');
    } finally {
      setSavingDq(false);
    }
  }

  async function handleCreateApiKey(e: React.FormEvent) {
    e.preventDefault();
    if (!newKeyName.trim() || newKeyScopes.length === 0) return;
    setError(null);
    setCreatedKeySecret(null);
    try {
      const res = await api.createApiKey(newKeyName.trim(), newKeyScopes);
      setCreatedKeySecret(res.data.api_key);
      setNewKeyName('');
      await loadWorkspace();
      setBanner(`Created API key "${res.data.name}" (${res.data.scopes.join(', ')}). Copy the secret now — it will not be shown again.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create API key');
    }
  }

  function toggleKeyScope(scope: 'sync:write' | 'ontology:read' | 'ontology:execute') {
    setNewKeyScopes((prev) =>
      prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope],
    );
  }

  async function handleRevokeApiKey(id: string) {
    setError(null);
    try {
      await api.revokeApiKey(id);
      await loadWorkspace();
      setBanner('API key revoked.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to revoke API key');
    }
  }

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    setChangingPassword(true);
    setError(null);
    setBanner(null);
    try {
      await api.changePassword({
        current_password: currentPassword,
        new_password: newPassword,
      });
      setCurrentPassword('');
      setNewPassword('');
      setBanner('Password updated. All other active sessions have been revoked.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to change password');
    } finally {
      setChangingPassword(false);
    }
  }

  function copyText(text: string) {
    void navigator.clipboard?.writeText(text);
    setBanner('Copied to clipboard.');
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-semibold text-slate-900">Workspace Settings</h1>
          <p className="text-xs text-slate-500">
            Manage team access, per-tenant email OAuth delivery, ERP sync API keys, and audit logs.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1 rounded-lg border border-slate-200 bg-white p-1">
          {(
            [
              { id: 'team', label: 'Team & Invites', icon: Users },
              { id: 'accounting', label: 'Accounting / ERP', icon: Landmark },
              { id: 'email', label: 'Email Delivery', icon: Mail },
              { id: 'workspace', label: 'Workspace & API Keys', icon: Settings },
              { id: 'audit', label: 'Audit Log', icon: ScrollText },
              { id: 'health', label: 'Health & Security', icon: Activity },
            ] as const
          ).map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition cursor-pointer ${
                tab === id ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {label}
            </button>
          ))}
        </div>
      </div>

      {banner && (
        <div className="rounded-md border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs text-emerald-800">
          {banner}
        </div>
      )}

      {error && (
        <div className="rounded-md border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700">
          {error}
        </div>
      )}

      {/* TEAM TAB */}
      {tab === 'team' && (
        <div className="space-y-4">
          <Card className="p-5 space-y-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <UserPlus className="h-4 w-4 text-slate-500" />
              Invite Team Member
            </div>
            <form onSubmit={(e) => void handleInvite(e)} className="grid grid-cols-1 gap-3 sm:grid-cols-4">
              <Input
                type="email"
                required
                placeholder="teammate@company.co.uk"
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
              />
              <select
                value={inviteRole}
                onChange={(e) => setInviteRole(e.target.value as Role)}
                className="h-9 rounded-md border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-slate-400 focus:outline-none"
              >
                <option value="sales_rep">sales_rep</option>
                <option value="credit_control">credit_control</option>
                <option value="owner">owner</option>
                <option value="admin">admin</option>
              </select>
              <Input
                placeholder={inviteRole === 'sales_rep' ? 'Rep code (required, e.g. REP_C)' : 'Rep code (optional)'}
                required={inviteRole === 'sales_rep'}
                value={inviteRepCode}
                onChange={(e) => setInviteRepCode(e.target.value)}
              />
              <Button type="submit" disabled={inviting}>
                {inviting ? 'Inviting...' : 'Create Invite'}
              </Button>
            </form>

            {latestInviteToken && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs">
                <div className="min-w-0">
                  <span className="font-semibold text-amber-900">One-time invite token: </span>
                  <span className="font-mono text-amber-800 break-all">{latestInviteToken}</span>
                </div>
                <Button variant="outline" size="sm" onClick={() => copyText(latestInviteToken)}>
                  <Copy className="h-3.5 w-3.5" />
                  Copy
                </Button>
              </div>
            )}
          </Card>

          <Card className="p-5 space-y-3">
            <h2 className="text-sm font-semibold text-slate-900">Active &amp; Deactivated Members</h2>
            {!team ? (
              <p className="text-xs text-slate-400">Loading team...</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 text-[11px] uppercase text-slate-400">
                    <tr>
                      <th className="py-2 pr-3 font-medium">Name</th>
                      <th className="py-2 px-2 font-medium">Email</th>
                      <th className="py-2 px-2 font-medium">Role</th>
                      <th className="py-2 px-2 font-medium">Rep Code</th>
                      <th className="py-2 px-2 font-medium">Status</th>
                      <th className="py-2 pl-2 font-medium text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {team.users.map((u) => (
                      <tr key={u.id}>
                        <td className="py-2.5 pr-3 font-medium text-slate-900">{u.name}</td>
                        <td className="py-2.5 px-2 text-slate-600">{u.email}</td>
                        <td className="py-2.5 px-2">
                          <Badge variant="muted">{u.role}</Badge>
                        </td>
                        <td className="py-2.5 px-2 font-mono text-slate-500">{u.rep_code ?? '—'}</td>
                        <td className="py-2.5 px-2">
                          <Badge variant={u.active ? 'success' : 'high'}>
                            {u.active ? 'Active' : 'Inactive'}
                          </Badge>
                        </td>
                        <td className="py-2.5 pl-2 text-right">
                          {u.id !== currentUserId && (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => void handleToggleUserActive(u.id, !u.active)}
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
            <Card className="p-5 space-y-3">
              <h2 className="text-sm font-semibold text-slate-900">Pending Invitations</h2>
              <div className="space-y-2">
                {team.pending_invitations.map((inv) => (
                  <div
                    key={inv.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200 px-3 py-2 text-xs"
                  >
                    <div>
                      <span className="font-medium text-slate-900">{inv.email}</span>
                      <span className="ml-2 text-slate-500">
                        {inv.role}
                        {inv.rep_code ? ` · ${inv.rep_code}` : ''}
                      </span>
                      <span className="ml-2 text-[11px] text-slate-400">
                        expires {formatDateTime(inv.expires_at)}
                      </span>
                    </div>
                    <Button variant="outline" size="sm" onClick={() => void handleRevokeInvite(inv.id)}>
                      <Trash2 className="h-3.5 w-3.5" />
                      Revoke
                    </Button>
                  </div>
                ))}
              </div>
            </Card>
          )}
        </div>
      )}

      {/* ACCOUNTING / ERP TAB */}
      {tab === 'accounting' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            {(accountingInfo?.connections ?? []).map((conn) => {
              const meta = ACCOUNTING_LABELS[conn.provider];
              const isConnected = conn.status === 'connected' || conn.status === 'error';
              return (
                <Card key={conn.provider} className="p-5 flex flex-col justify-between gap-4">
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <h2 className="text-sm font-semibold text-slate-900">{meta.title}</h2>
                      <Badge
                        variant={
                          conn.status === 'connected'
                            ? 'success'
                            : conn.status === 'error'
                              ? 'high'
                              : 'muted'
                        }
                      >
                        {conn.status}
                      </Badge>
                    </div>
                    <p className="text-xs text-slate-500">{meta.subtitle}</p>
                    {conn.redirect_uri && (
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2 text-[10px]">
                          <span className="font-mono text-slate-400">
                            {conn.oauth_configured ? 'OAuth secrets ready' : 'Needs Cloudflare OAuth secrets'}
                          </span>
                          <button
                            type="button"
                            onClick={() => copyText(conn.redirect_uri!)}
                            className="inline-flex items-center gap-1 font-mono text-blue-400 hover:underline cursor-pointer"
                          >
                            <Copy className="h-2.5 w-2.5" />
                            Copy Redirect URI
                          </button>
                        </div>
                      </div>
                    )}
                    {conn.tenant_name && (
                      <div className="text-[11px] font-medium text-slate-700">
                        Org: {conn.tenant_name}
                      </div>
                    )}
                    {conn.last_sync_at && (
                      <div className="text-[11px] text-slate-400">
                        Last sync: {formatDateTime(conn.last_sync_at)}
                      </div>
                    )}
                    {conn.last_error && (
                      <div className="rounded border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-700">
                        {conn.last_error}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
                    {!isConnected ? (
                      <Button
                        size="sm"
                        onClick={() => void handleConnectAccounting(conn.provider)}
                      >
                        Connect {meta.title}
                      </Button>
                    ) : (
                      <>
                        <Button
                          size="sm"
                          disabled={syncingProvider === conn.provider}
                          onClick={() => void handleSyncAccounting(conn.provider)}
                        >
                          <RefreshCw
                            className={`h-3.5 w-3.5 ${syncingProvider === conn.provider ? 'animate-spin' : ''}`}
                          />
                          {syncingProvider === conn.provider ? 'Syncing...' : 'Sync Now'}
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            void handleToggleAccountingSync(conn.provider, !conn.sync_enabled)
                          }
                        >
                          {conn.sync_enabled ? 'Pause Cron' : 'Resume Cron'}
                        </Button>
                        <Button
                          variant="destructive"
                          size="sm"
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

          <Card className="p-5 space-y-3">
            <h2 className="text-sm font-semibold text-slate-900">Recent Accounting Sync Runs</h2>
            {!accountingInfo || accountingInfo.recent_runs.length === 0 ? (
              <p className="text-xs text-slate-400">
                No accounting sync runs recorded yet. Connect Xero, QuickBooks Online, or Sage to sync customers, invoices, and payments automatically.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 text-[11px] uppercase text-slate-400">
                    <tr>
                      <th className="py-2 pr-3 font-medium">Started</th>
                      <th className="py-2 px-2 font-medium">Provider</th>
                      <th className="py-2 px-2 font-medium">Trigger</th>
                      <th className="py-2 px-2 font-medium">Status</th>
                      <th className="py-2 px-2 font-medium text-right">Customers</th>
                      <th className="py-2 px-2 font-medium text-right">Invoices</th>
                      <th className="py-2 px-2 font-medium text-right">Payments</th>
                      <th className="py-2 pl-2 font-medium text-right">Recovered</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {accountingInfo.recent_runs.map((r) => (
                      <tr key={r.id}>
                        <td className="py-2 pr-3 text-slate-500">{formatDateTime(r.started_at)}</td>
                        <td className="py-2 px-2 font-mono text-slate-800">{r.provider}</td>
                        <td className="py-2 px-2">
                          <Badge variant="muted">{r.trigger}</Badge>
                        </td>
                        <td className="py-2 px-2">
                          <Badge variant={r.status === 'succeeded' ? 'success' : 'high'}>
                            {r.status}
                          </Badge>
                        </td>
                        <td className="py-2 px-2 text-right text-slate-700">{r.customers_synced}</td>
                        <td className="py-2 px-2 text-right text-slate-700">{r.invoices_synced}</td>
                        <td className="py-2 px-2 text-right text-slate-700">{r.payments_synced}</td>
                        <td className="py-2 pl-2 text-right font-semibold text-emerald-700">
                          {r.outcomes_recovered}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      )}

      {/* EMAIL DELIVERY TAB */}
      {tab === 'email' && (
        <div className="space-y-4">
          <Card className="p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">Per-Tenant Email Connection</h2>
                <p className="text-xs text-slate-500">
                  Connect Microsoft 365 (Graph) or Google Workspace (Gmail) with AES-GCM encrypted OAuth tokens.
                </p>
              </div>
              {emailInfo && (
                <Badge
                  variant={
                    emailInfo.connection.status === 'connected'
                      ? 'success'
                      : emailInfo.connection.status === 'error'
                        ? 'high'
                        : 'muted'
                  }
                >
                  {emailInfo.connection.provider} · {emailInfo.connection.status}
                </Badge>
              )}
            </div>

            {emailInfo?.connection.last_error && (
              <div className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
                Last error: {emailInfo.connection.last_error}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <Button variant="default" size="sm" onClick={() => void handleConnectProvider('graph')}>
                Connect Microsoft 365 (Graph)
                {emailInfo?.providers_readiness && !emailInfo.providers_readiness.graph.oauth_configured
                  ? ' · Setup Required'
                  : ''}
              </Button>
              <Button variant="outline" size="sm" onClick={() => void handleConnectProvider('gmail')}>
                Connect Google Workspace (Gmail)
                {emailInfo?.providers_readiness && !emailInfo.providers_readiness.gmail.oauth_configured
                  ? ' · Setup Required'
                  : ''}
              </Button>
              {emailInfo && emailInfo.connection.provider !== 'dry_run' && (
                <Button variant="destructive" size="sm" onClick={() => void handleDisconnectEmail()}>
                  Disconnect
                </Button>
              )}
            </div>

            {emailInfo?.providers_readiness && (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 text-[11px] font-mono">
                {(['graph', 'gmail'] as const).map((p) => {
                  const info = emailInfo.providers_readiness![p];
                  return (
                    <div
                      key={p}
                      className="flex items-center justify-between gap-2 rounded-md border border-slate-200 px-3 py-2"
                    >
                      <span className="truncate text-slate-500">
                        {p === 'graph' ? 'Graph' : 'Gmail'}:{' '}
                        {info.oauth_configured ? 'Secrets Ready' : 'Needs OAuth Secrets'}
                      </span>
                      <button
                        type="button"
                        onClick={() => copyText(info.redirect_uri)}
                        className="inline-flex items-center gap-1 text-blue-500 hover:underline shrink-0 cursor-pointer"
                      >
                        <Copy className="h-3 w-3" />
                        Redirect URI
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            <form onSubmit={(e) => void handleTestEmail(e)} className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-4">
              <Input
                type="email"
                placeholder="Test recipient email (defaults to your account)"
                value={testRecipient}
                onChange={(e) => setTestRecipient(e.target.value)}
                className="max-w-xs"
              />
              <Button type="submit" variant="outline" size="sm" disabled={testingEmail}>
                <Send className="h-3.5 w-3.5" />
                {testingEmail ? 'Sending...' : 'Send Test Email'}
              </Button>
            </form>
          </Card>

          <Card className="p-5 space-y-3">
            <h2 className="text-sm font-semibold text-slate-900">Recent Delivery Attempts</h2>
            {!emailInfo || emailInfo.recent_deliveries.length === 0 ? (
              <p className="text-xs text-slate-400">No email deliveries logged yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 text-[11px] uppercase text-slate-400">
                    <tr>
                      <th className="py-2 pr-3 font-medium">Time</th>
                      <th className="py-2 px-2 font-medium">Recipient</th>
                      <th className="py-2 px-2 font-medium">Provider</th>
                      <th className="py-2 px-2 font-medium">Status</th>
                      <th className="py-2 pl-2 font-medium">Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {emailInfo.recent_deliveries.map((d) => (
                      <tr key={d.id}>
                        <td className="py-2 pr-3 text-slate-500">{formatDateTime(d.created_at)}</td>
                        <td className="py-2 px-2 font-medium text-slate-800">{d.recipient}</td>
                        <td className="py-2 px-2 font-mono text-slate-600">{d.provider}</td>
                        <td className="py-2 px-2">
                          <Badge variant={d.status === 'sent' ? 'success' : 'high'}>{d.status}</Badge>
                        </td>
                        <td className="py-2 pl-2 font-mono text-[11px] text-slate-500">
                          {d.error_message ?? d.provider_message_id ?? '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      )}

      {/* WORKSPACE & API KEYS TAB */}
      {tab === 'workspace' && (
        <div className="space-y-4">
          <Card className="p-5 space-y-4">
            <h2 className="text-sm font-semibold text-slate-900">Company Settings</h2>
            <form onSubmit={(e) => void handleSaveCompany(e)} className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-[11px] text-slate-500">Company Name</label>
                <Input value={companyName} onChange={(e) => setCompanyName(e.target.value)} required />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-slate-500">Daily Email Send Limit</label>
                <Input
                  type="number"
                  min={1}
                  max={5000}
                  value={dailyLimit}
                  onChange={(e) => setDailyLimit(Number(e.target.value) || 1)}
                  required
                />
              </div>
              <div className="flex items-end">
                <Button type="submit" disabled={savingCompany || !company}>
                  {savingCompany ? 'Saving...' : 'Save Settings'}
                </Button>
              </div>
            </form>
          </Card>

          {dqThresholds && (
            <Card className="p-5 space-y-4">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">Data-Quality Circuit Breakers</h2>
                <p className="text-xs text-slate-500">
                  When a sync or import breaks these limits, new actions are frozen until the data is fixed or an owner
                  overrides from the Rules page. Owners are alerted in the Company Brain and by email.
                </p>
              </div>
              <form onSubmit={(e) => void handleSaveDqThresholds(e)} className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-[11px] text-slate-500">Max row drop before tripping (%)</label>
                <Input
                  type="number"
                  min={5}
                  max={95}
                  value={dqThresholds.max_drop_pct}
                  onChange={(e) =>
                    setDqThresholds({ ...dqThresholds, max_drop_pct: Math.max(5, Math.min(95, Number(e.target.value) || 5)) })
                  }
                  required
                />
                <p className="mt-1 text-[10px] text-slate-400">Customer or invoice count may fall by at most this much vs the last accepted run.</p>
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-slate-500">Drop check applies from (rows)</label>
                <Input
                  type="number"
                  min={1}
                  max={1000000}
                  value={dqThresholds.drop_min_prior_rows}
                  onChange={(e) =>
                    setDqThresholds({ ...dqThresholds, drop_min_prior_rows: Math.max(1, Math.min(1000000, Number(e.target.value) || 1)) })
                  }
                  required
                />
                <p className="mt-1 text-[10px] text-slate-400">Ignore the drop check while the ledger is smaller than this.</p>
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-slate-500">Allowed orphan invoices</label>
                <Input
                  type="number"
                  min={0}
                  max={1000000}
                  value={dqThresholds.max_orphan_invoices}
                  onChange={(e) =>
                    setDqThresholds({ ...dqThresholds, max_orphan_invoices: Math.max(0, Math.min(1000000, Number(e.target.value) || 0)) })
                  }
                  required
                />
                <p className="mt-1 text-[10px] text-slate-400">Open invoices with no matching customer.</p>
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-slate-500">Allowed bad balances</label>
                <Input
                  type="number"
                  min={0}
                  max={1000000}
                  value={dqThresholds.max_bad_balances}
                  onChange={(e) =>
                    setDqThresholds({ ...dqThresholds, max_bad_balances: Math.max(0, Math.min(1000000, Number(e.target.value) || 0)) })
                  }
                  required
                />
                <p className="mt-1 text-[10px] text-slate-400">Invoices with negative or over-amount balances.</p>
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-slate-500">Owner override lasts (days)</label>
                <Input
                  type="number"
                  min={1}
                  max={30}
                  value={dqThresholds.override_ttl_days}
                  onChange={(e) =>
                    setDqThresholds({ ...dqThresholds, override_ttl_days: Math.max(1, Math.min(30, Number(e.target.value) || 1)) })
                  }
                  required
                />
                <p className="mt-1 text-[10px] text-slate-400">Overrides are also cleared by the first fully clean run.</p>
              </div>
                <div className="flex items-end">
                  <Button type="submit" disabled={savingDq}>
                    {savingDq ? 'Saving...' : 'Save Thresholds'}
                  </Button>
                </div>
              </form>
            </Card>
          )}

          <Card className="p-5 space-y-4">
            <div>
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <KeyRound className="h-4 w-4 text-slate-500" />
                Ontology &amp; ERP Sync API Keys
              </div>
              <p className="mt-1 text-xs text-slate-500">
                Issue scoped <code className="font-mono">yst_...</code> Bearer tokens for external AI agents, MCP servers, SDKs, or on-prem ERP sync agents. Keys inherit your RBAC role and are fully audited.
              </p>
            </div>

            <form onSubmit={(e) => void handleCreateApiKey(e)} className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  placeholder="Key name (e.g. Ops Agent MCP / Sage Nightly Sync)"
                  value={newKeyName}
                  onChange={(e) => setNewKeyName(e.target.value)}
                  className="max-w-sm"
                  required
                />
                <Button type="submit" size="sm" disabled={newKeyScopes.length === 0}>
                  Create API Key
                </Button>
              </div>
              <div className="flex flex-wrap items-center gap-4 text-xs text-slate-500">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={newKeyScopes.includes('ontology:read')}
                    onChange={() => toggleKeyScope('ontology:read')}
                  />
                  <span className="font-mono">ontology:read</span> (query &amp; traverse graph)
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={newKeyScopes.includes('ontology:execute')}
                    onChange={() => toggleKeyScope('ontology:execute')}
                  />
                  <span className="font-mono">ontology:execute</span> (run governed actions)
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={newKeyScopes.includes('sync:write')}
                    onChange={() => toggleKeyScope('sync:write')}
                  />
                  <span className="font-mono">sync:write</span> (ERP sync upload)
                </label>
              </div>
            </form>

            {createdKeySecret && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs">
                <div className="min-w-0">
                  <span className="font-semibold text-amber-900">Secret API Key (copy once): </span>
                  <span className="font-mono text-amber-800 break-all">{createdKeySecret}</span>
                </div>
                <Button variant="outline" size="sm" onClick={() => copyText(createdKeySecret)}>
                  <Copy className="h-3.5 w-3.5" />
                  Copy
                </Button>
              </div>
            )}

            <div className="space-y-2">
              {apiKeys.length === 0 ? (
                <p className="text-xs text-slate-400">No API keys created yet.</p>
              ) : (
                apiKeys.map((k) => (
                  <div
                    key={k.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200 px-3 py-2 text-xs"
                  >
                    <div>
                      <span className="font-medium text-slate-900">{k.name}</span>
                      <span className="ml-2 font-mono text-slate-500">{k.key_prefix}••••</span>
                      <span className="ml-2 text-[11px] text-slate-400">
                        {k.last_used_at ? `last used ${formatDateTime(k.last_used_at)}` : 'never used'}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge variant={k.revoked_at ? 'high' : 'success'}>
                        {k.revoked_at ? 'Revoked' : k.scopes.join(', ')}
                      </Badge>
                      {!k.revoked_at && (
                        <Button variant="outline" size="sm" onClick={() => void handleRevokeApiKey(k.id)}>
                          Revoke
                        </Button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </Card>
        </div>
      )}

      {/* AUDIT LOG TAB */}
      {tab === 'audit' && (
        <Card className="p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-900">Append-Only Audit Trail</h2>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void loadAudit({ append: false, cursor: null });
              }}
              className="flex items-center gap-2"
            >
              <Input
                placeholder="Filter by event_type (e.g. send_email)"
                value={auditFilter}
                onChange={(e) => setAuditFilter(e.target.value)}
                className="w-60"
              />
              <Button type="submit" variant="outline" size="sm" disabled={loadingAudit}>
                Filter
              </Button>
            </form>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 text-[11px] uppercase text-slate-400">
                <tr>
                  <th className="py-2 pr-3 font-medium">Timestamp</th>
                  <th className="py-2 px-2 font-medium">Event</th>
                  <th className="py-2 px-2 font-medium">Role</th>
                  <th className="py-2 px-2 font-medium">Resource</th>
                  <th className="py-2 pl-2 font-medium">Metadata</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {auditItems.map((ev) => (
                  <tr key={ev.id}>
                    <td className="py-2 pr-3 whitespace-nowrap text-slate-500">
                      {formatDateTime(ev.created_at)}
                    </td>
                    <td className="py-2 px-2 font-mono text-slate-800">{ev.event_type}</td>
                    <td className="py-2 px-2">
                      <Badge variant="muted">{ev.role ?? 'system'}</Badge>
                    </td>
                    <td className="py-2 px-2 font-mono text-slate-600">
                      {ev.resource_type}
                      {ev.resource_id ? `:${ev.resource_id.slice(0, 12)}` : ''}
                    </td>
                    <td className="py-2 pl-2 font-mono text-[11px] text-slate-500 max-w-md truncate">
                      {ev.metadata ? JSON.stringify(ev.metadata) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {auditCursor && (
            <div className="flex justify-center pt-2">
              <Button
                variant="outline"
                size="sm"
                disabled={loadingAudit}
                onClick={() => void loadAudit({ append: true, cursor: auditCursor })}
              >
                {loadingAudit ? 'Loading...' : 'Load Older Events'}
              </Button>
            </div>
          )}
        </Card>
      )}

      {/* SYSTEM HEALTH & SECURITY TAB */}
      {tab === 'health' && (
        <div className="space-y-4">
          <Card className="p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <Activity className="h-4 w-4 text-slate-500" />
                Live Backend Health
              </div>
              <div className="flex items-center gap-2">
                {health && (
                  <Badge variant={health.status === 'ok' ? 'success' : 'high'}>
                    {health.status} · v{health.version}
                  </Badge>
                )}
                <Button variant="outline" size="sm" onClick={() => void loadHealth()}>
                  <RefreshCw className="h-3.5 w-3.5" />
                  Refresh
                </Button>
              </div>
            </div>

            {health && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 text-xs">
                <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
                  <div className="text-[11px] text-slate-500">Unsent Action Queue</div>
                  <div className="mt-1 text-lg font-semibold text-slate-900">
                    {health.unsent_action_queue ?? 0}
                  </div>
                </div>
                <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
                  <div className="text-[11px] text-slate-500">Failed Data Quality Checks</div>
                  <div className="mt-1 text-lg font-semibold text-slate-900">
                    {health.failed_checks ?? 0}
                  </div>
                </div>
                <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
                  <div className="text-[11px] text-slate-500">Exhausted Scheduled Deliveries</div>
                  <div
                    className={`mt-1 text-lg font-semibold ${
                      (health.failed_scheduled_actions ?? 0) > 0 ? 'text-rose-700' : 'text-emerald-700'
                    }`}
                  >
                    {health.failed_scheduled_actions ?? 0}
                  </div>
                </div>
              </div>
            )}
          </Card>

          <Card className="p-5 space-y-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <Lock className="h-4 w-4 text-slate-500" />
              Change Password
            </div>
            <form onSubmit={(e) => void handleChangePassword(e)} className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-[11px] text-slate-500">Current password</label>
                <Input
                  type="password"
                  required
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-slate-500">New password (min 10 chars)</label>
                <Input
                  type="password"
                  required
                  minLength={10}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                />
              </div>
              <div className="flex items-end">
                <Button type="submit" disabled={changingPassword}>
                  {changingPassword ? 'Updating...' : 'Rotate Password'}
                </Button>
              </div>
            </form>
          </Card>

          <Card className="p-5 space-y-3">
            <h2 className="text-sm font-semibold text-slate-900">Recent Pipeline Runs &amp; DQ Checks</h2>
            {runs.length === 0 ? (
              <p className="text-xs text-slate-400">No DuckDB batch pipeline runs recorded yet.</p>
            ) : (
              <div className="space-y-2">
                {runs.slice(0, 8).map((r) => (
                  <div
                    key={r.run_id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200 px-3 py-2 text-xs"
                  >
                    <div>
                      <span className="font-mono font-semibold text-slate-800">{r.run_id}</span>
                      <span className="ml-2 text-slate-500">v{r.transform_version}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge variant={r.status === 'succeeded' ? 'success' : 'high'}>{r.status}</Badge>
                      <span className="text-slate-400">{formatDateTime(r.finished_at ?? r.started_at)}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {checks.length > 0 && (
              <div className="grid grid-cols-1 gap-2 border-t border-slate-100 pt-3 sm:grid-cols-2">
                {checks.map((chk) => (
                  <div
                    key={chk.id}
                    className="flex items-center justify-between rounded-md border border-slate-200 px-3 py-2 text-xs"
                  >
                    <span className="font-mono text-slate-700">{chk.check_name}</span>
                    <Badge variant={chk.passed ? 'success' : 'high'}>
                      {chk.actual_value} ({chk.threshold})
                    </Badge>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}
