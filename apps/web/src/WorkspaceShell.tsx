import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  BarChart3,
  Bell,
  Building2,
  CheckSquare,
  ChevronRight,
  Code2,
  Cpu,
  Download,
  Inbox,
  LogOut,
  Menu,
  Network,
  Plus,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  X,
  Zap,
} from 'lucide-react';
import {
  api,
  type CrmAccountSummary,
  type DataCheckItem,
  type MePayload,
  type PipelineRunItem,
} from './lib/api';
import { formatDateTime } from './lib/utils';
import { ToastProvider } from './components/Toast';
import { Badge, Card, Skeleton } from './components/ui';
import { BrainDashboardPage } from './pages/BrainDashboardPage';
import { LoginPage } from './pages/LoginPage';

const InboxPage = lazy(() =>
  import('./pages/InboxPage').then((m) => ({ default: m.InboxPage })),
);
const AccountsPage = lazy(() =>
  import('./pages/AccountsPage').then((m) => ({ default: m.AccountsPage })),
);
const TasksPage = lazy(() =>
  import('./pages/TasksPage').then((m) => ({ default: m.TasksPage })),
);
const RulesPage = lazy(() =>
  import('./pages/RulesPage').then((m) => ({ default: m.RulesPage })),
);
const AnalyticsPage = lazy(() =>
  import('./pages/AnalyticsPage').then((m) => ({ default: m.AnalyticsPage })),
);
const SettingsPage = lazy(() =>
  import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })),
);
const OntologyPage = lazy(() =>
  import('./pages/OntologyPage').then((m) => ({ default: m.OntologyPage })),
);

type Screen = 'brain' | 'ontology' | 'inbox' | 'accounts' | 'tasks' | 'rules' | 'analytics' | 'settings';

const SCREEN_META: Record<Screen, { label: string; railLabel: string }> = {
  brain: { label: 'Overview', railLabel: 'OVERVIEW' },
  ontology: { label: 'Ontology Explorer', railLabel: 'ONTOLOGY' },
  inbox: { label: 'Action Inbox', railLabel: 'INBOX' },
  accounts: { label: 'Accounts', railLabel: 'ACCOUNTS' },
  tasks: { label: 'Tasks', railLabel: 'TASKS' },
  rules: { label: 'Rules & Code', railLabel: 'RULES' },
  analytics: { label: 'Analytics', railLabel: 'ANALYTICS' },
  settings: { label: 'System Settings', railLabel: 'SYSTEM' },
};

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'YS';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ''}${parts[parts.length - 1]![0] ?? ''}`.toUpperCase();
}

function formatClockPill(date: Date): string {
  const dayPart = date.toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  });
  const timePart = date.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
  });
  return `${dayPart} · ${timePart}`;
}

function ScreenFallback() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-10 w-64" />
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Card className="p-6 space-y-3">
          <Skeleton className="h-4 w-36" />
          <Skeleton className="h-24 w-full" />
        </Card>
        <Card className="p-6 space-y-3">
          <Skeleton className="h-4 w-36" />
          <Skeleton className="h-24 w-full" />
        </Card>
      </div>
    </div>
  );
}

function AdminOpsReadOnly() {
  const [runs, setRuns] = useState<PipelineRunItem[]>([]);
  const [checks, setChecks] = useState<DataCheckItem[]>([]);

  useEffect(() => {
    void Promise.all([api.listRuns(), api.listChecks()]).then(([r, c]) => {
      setRuns(r.data);
      setChecks(c.data);
    });
  }, []);

  return (
    <div className="space-y-4">
      <Card className="p-5">
        <div className="flex items-center gap-2 text-sm font-semibold text-white">
          <Activity className="h-4 w-4 text-zinc-400" />
          Pipeline Health &amp; Data Quality Checks (Read-Only Ops View)
        </div>
        <p className="mt-1 text-xs text-zinc-400">
          Admin accounts are restricted to configuration and pipeline observability; operational customer data and approvals are hidden.
        </p>

        <div className="mt-4 space-y-2">
          {runs.length === 0 ? (
            <p className="text-xs text-zinc-500">No pipeline runs recorded yet.</p>
          ) : (
            runs.map((r) => (
              <div
                key={r.run_id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.08] bg-white/[0.03] p-3 text-xs"
              >
                <div>
                  <span className="font-mono font-semibold text-white">{r.run_id}</span>
                  <span className="ml-2 text-zinc-400">v{r.transform_version}</span>
                </div>
                <div className="flex items-center gap-2">
                  <Badge variant={r.status === 'succeeded' ? 'success' : 'high'}>{r.status}</Badge>
                  <span className="text-zinc-500">{formatDateTime(r.finished_at ?? r.started_at)}</span>
                </div>
              </div>
            ))
          )}
        </div>
      </Card>

      {checks.length > 0 && (
        <Card className="p-5">
          <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-zinc-400">
            Latest Data Quality Checks
          </h3>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {checks.map((chk) => (
              <div
                key={chk.id}
                className="flex items-center justify-between rounded-xl border border-white/[0.08] bg-white/[0.03] px-3 py-2 text-xs"
              >
                <span className="font-mono text-zinc-200">{chk.check_name}</span>
                <Badge variant={chk.passed ? 'success' : 'high'}>
                  {chk.actual_value} ({chk.threshold})
                </Badge>
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}

function CommandPaletteModal({
  open,
  onClose,
  screens,
  onNavigate,
  onOpenAccount,
}: {
  open: boolean;
  onClose: () => void;
  screens: Array<{ id: Screen; label: string; hint: string }>;
  onNavigate: (s: Screen) => void;
  onOpenAccount: (id: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [accounts, setAccounts] = useState<CrmAccountSummary[]>([]);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    api
      .listCrmAccounts()
      .then((res) => setAccounts(res.data.items.slice(0, 40)))
      .catch(() => setAccounts([]));
  }, [open]);

  const q = query.trim().toLowerCase();
  const filteredScreens = useMemo(
    () => screens.filter((s) => !q || `${s.label} ${s.hint}`.toLowerCase().includes(q)),
    [screens, q],
  );
  const filteredAccounts = useMemo(
    () =>
      accounts
        .filter((a) => !q || `${a.name} ${a.postcode} ${a.rep_code}`.toLowerCase().includes(q))
        .slice(0, 6),
    [accounts, q],
  );

  if (!open) return null;

  return (
    <div
      className="yastr-modal-backdrop fixed inset-0 z-50 flex items-start justify-center bg-black/70 px-4 pt-20 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="yastr-modal-panel yastr-glass w-full max-w-lg overflow-hidden rounded-2xl border border-white/14 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 border-b border-white/[0.08] px-4 py-3">
          <Search className="h-4 w-4 text-zinc-400" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to workspace view or search accounts..."
            className="w-full bg-transparent text-sm text-white placeholder:text-zinc-500 focus:outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-zinc-400 hover:bg-white/[0.08] hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-80 overflow-y-auto p-2.5 space-y-3">
          {filteredScreens.length > 0 && (
            <div>
              <div className="px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                Navigation
              </div>
              <div className="space-y-0.5">
                {filteredScreens.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => {
                      onNavigate(s.id);
                      onClose();
                    }}
                    className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs text-zinc-200 transition-colors hover:bg-white/[0.08] hover:text-white cursor-pointer"
                  >
                    <span className="font-medium">{s.label}</span>
                    <span className="text-[11px] text-zinc-500">{s.hint}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {filteredAccounts.length > 0 && (
            <div>
              <div className="px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                Accounts
              </div>
              <div className="space-y-0.5">
                {filteredAccounts.map((acc) => (
                  <button
                    key={acc.id}
                    type="button"
                    onClick={() => {
                      onOpenAccount(acc.id);
                      onClose();
                    }}
                    className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-xs text-zinc-200 transition-colors hover:bg-white/[0.08] hover:text-white cursor-pointer"
                  >
                    <span className="font-medium">{acc.name}</span>
                    <span className="font-mono text-[11px] text-zinc-500">{acc.rep_code}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {filteredScreens.length === 0 && filteredAccounts.length === 0 && (
            <div className="py-6 text-center text-xs text-zinc-500">
              No matching views or accounts.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function WorkspaceShell() {
  const [me, setMe] = useState<MePayload | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [screen, setScreen] = useState<Screen>('brain');
  const [selectedCustomerId, setSelectedCustomerId] = useState<string | null>(null);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [clockLabel, setClockLabel] = useState(() => formatClockPill(new Date()));
  const [navCounts, setNavCounts] = useState<{
    openActions: number;
    openTasks: number;
    openAlerts: number;
    pipelineStatus: 'healthy' | 'degraded';
    autopilotPaused: boolean;
    tier2Playbooks: number;
  }>({
    openActions: 0,
    openTasks: 0,
    openAlerts: 0,
    pipelineStatus: 'healthy',
    autopilotPaused: true,
    tier2Playbooks: 0,
  });

  useEffect(() => {
    document.title = 'yastr — Company Brain';
    api
      .me()
      .then((res) => setMe(res.data))
      .catch(() => setMe(null))
      .finally(() => setCheckingAuth(false));
  }, []);

  useEffect(() => {
    const id = window.setInterval(() => setClockLabel(formatClockPill(new Date())), 30_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen((prev) => !prev);
      } else if (e.key === 'Escape') {
        setCmdOpen(false);
        setMobileNavOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const refreshNavCounts = useCallback(async (role: MePayload['principal']['role']) => {
    if (role === 'admin') return;
    try {
      const [pulseRes, alertRes] = await Promise.all([
        api.getBrainPulse().catch(() => null),
        role === 'owner' ? api.listAlerts('active').catch(() => null) : Promise.resolve(null),
      ]);
      if (pulseRes?.data) {
        setNavCounts({
          openActions: pulseRes.data.pulse.open_actions_count,
          openTasks: pulseRes.data.pulse.open_tasks_count,
          openAlerts: alertRes?.data.open_count ?? pulseRes.data.compiler_pipeline.open_alerts_count ?? 0,
          pipelineStatus: pulseRes.data.compiler_pipeline.status,
          autopilotPaused: pulseRes.data.autopilot?.paused ?? true,
          tier2Playbooks: pulseRes.data.autopilot?.tier2_playbooks ?? 0,
        });
      }
    } catch {
      // ignore badge fetch errors
    }
  }, []);

  useEffect(() => {
    if (me) {
      void refreshNavCounts(me.principal.role);
    }
  }, [me, screen, refreshNavCounts]);

  async function handleLogout() {
    await api.logout().catch(() => {});
    setMe(null);
  }

  if (checkingAuth) {
    return (
      <div className="yastr-workspace flex min-h-screen items-center justify-center text-sm text-zinc-400">
        <div className="flex items-center gap-2.5">
          <span className="h-2 w-2 rounded-full bg-blue-500 animate-pulse" />
          Initializing Company Brain...
        </div>
      </div>
    );
  }

  if (!me) {
    return <LoginPage onSignedIn={(payload) => setMe(payload)} />;
  }

  const isAdmin = me.principal.role === 'admin';
  const canManageSettings = me.principal.role === 'owner' || me.principal.role === 'admin';
  const initials = getInitials(me.principal.name);

  type NavItem = {
    id: Screen;
    label: string;
    hint: string;
    icon: typeof Cpu;
    badge?: number;
  };

  const navItems: NavItem[] = isAdmin
    ? [
        { id: 'inbox', label: 'Pipeline Ops', hint: 'Runs & DQ gates', icon: Activity },
        { id: 'settings', label: 'System', hint: 'Team, API keys & audit', icon: Settings },
      ]
    : [
        { id: 'brain', label: 'Overview', hint: 'Brain pulse & KPIs', icon: Cpu },
        { id: 'ontology', label: 'Ontology', hint: 'Schema graph & traversal', icon: Network },
        {
          id: 'inbox',
          label: 'Inbox',
          hint: 'Approve & send decisions',
          icon: Inbox,
          badge: navCounts.openActions,
        },
        { id: 'accounts', label: 'Accounts', hint: 'CRM & credit ledger', icon: Building2 },
        {
          id: 'tasks',
          label: 'Tasks',
          hint: 'Follow-ups & reminders',
          icon: CheckSquare,
          badge: navCounts.openTasks,
        },
        { id: 'rules', label: 'Rules & Code', hint: 'Playbooks, Rule PRs & CSV', icon: Code2 },
        { id: 'analytics', label: 'Analytics', hint: 'Verified £ recovery', icon: BarChart3 },
        ...(canManageSettings
          ? [{ id: 'settings' as const, label: 'System', hint: 'Team, OAuth & keys', icon: Settings }]
          : []),
      ];

  const activeScreenMeta = isAdmin && screen !== 'settings'
    ? { label: 'Pipeline Ops', railLabel: 'OPS' }
    : SCREEN_META[screen];

  function selectScreen(next: Screen) {
    setScreen(next);
    setMobileNavOpen(false);
  }

  const sidebarContent = (
    <div className="flex h-full w-[272px] overflow-hidden rounded-[24px] yastr-sidebar-shell">
      {/* Left Outer Frosted Glass Utility Rail */}
      <div className="yastr-rail-glass flex w-12 shrink-0 flex-col items-center justify-between py-4">
        <div className="flex flex-col items-center gap-3">
          <button
            type="button"
            onClick={() => selectScreen(isAdmin ? 'inbox' : 'brain')}
            title="Company Brain Overview"
            className="flex h-8 w-8 items-center justify-center rounded-full yastr-accent-primary transition hover:scale-105 cursor-pointer"
          >
            <Cpu className="h-4 w-4" />
          </button>

          {!isAdmin && (
            <>
              <button
                type="button"
                onClick={() => selectScreen('accounts')}
                title="Add / inspect accounts"
                className="flex h-8 w-8 items-center justify-center rounded-full border border-transparent text-zinc-400 transition hover:border-white/15 hover:bg-white/[0.08] hover:text-white cursor-pointer"
              >
                <Plus className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => selectScreen('rules')}
                title="Compiled Rules & Auto-Pilot"
                className="flex h-8 w-8 items-center justify-center rounded-full border border-transparent text-zinc-400 transition hover:border-white/15 hover:bg-white/[0.08] hover:text-white cursor-pointer"
              >
                <Zap className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => selectScreen('analytics')}
                title="Verified £ Recovery Analytics"
                className="flex h-8 w-8 items-center justify-center rounded-full border border-transparent text-zinc-400 transition hover:border-white/15 hover:bg-white/[0.08] hover:text-white cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" />
              </button>
            </>
          )}
        </div>

        <div
          className="select-none font-mono text-[10px] font-semibold tracking-[0.22em] text-zinc-500"
          style={{ writingMode: 'vertical-rl', transform: 'rotate(180deg)' }}
        >
          {activeScreenMeta.railLabel}
        </div>
      </div>

      {/* Main Frosted Glass Navigation Column */}
      <div className="flex flex-1 flex-col justify-between p-3.5 min-w-0">
        <div className="space-y-5">
          <div className="flex items-center justify-between gap-2 px-1">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-white/15 bg-white/[0.08] text-white backdrop-blur-md">
                <ShieldCheck className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <div className="truncate text-sm font-semibold tracking-tight text-white">yastr</div>
                <div className="truncate text-[11px] text-zinc-400">{me.company.name}</div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setMobileNavOpen(false)}
              className="rounded-full border border-white/12 bg-white/[0.06] p-1 text-zinc-400 hover:text-white lg:hidden cursor-pointer"
              aria-label="Close menu"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <nav className="space-y-1.5" aria-label="Primary">
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive = isAdmin
                ? (item.id === 'settings' ? screen === 'settings' : screen !== 'settings')
                : screen === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => selectScreen(item.id)}
                  className={
                    isActive
                      ? 'flex w-full items-center justify-between rounded-full border border-white/20 bg-white/[0.13] px-3.5 py-2.5 text-xs font-semibold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_6px_18px_-6px_rgba(0,0,0,0.5)] backdrop-blur-md transition-all duration-150 cursor-pointer'
                      : 'flex w-full items-center justify-between rounded-full border border-transparent bg-white/[0.025] px-3.5 py-2.5 text-xs font-medium text-zinc-400 transition-all duration-150 hover:border-white/12 hover:bg-white/[0.07] hover:text-white cursor-pointer'
                  }
                >
                  <span className="flex items-center gap-2.5 truncate">
                    <Icon
                      className={`h-4 w-4 shrink-0 transition-colors ${
                        isActive ? 'text-blue-400' : 'text-zinc-500'
                      }`}
                    />
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.badge !== undefined && item.badge > 0 && (
                    <span
                      className={
                        isActive
                          ? 'rounded-full bg-blue-500 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-white'
                          : 'rounded-full bg-amber-400/90 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-zinc-950'
                      }
                    >
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="space-y-2.5 pt-4">
          <div className="rounded-2xl border border-white/[0.10] bg-white/[0.04] p-3 backdrop-blur-md">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-white/15 bg-white/[0.07] text-zinc-300">
                  <Sparkles className="h-3.5 w-3.5" />
                </div>
                <div className="min-w-0">
                  <div className="truncate text-xs font-semibold text-white">
                    {navCounts.autopilotPaused ? 'Human Inbox' : `Auto-Pilot (${navCounts.tier2Playbooks})`}
                  </div>
                  <div className="truncate text-[10px] text-zinc-400 capitalize">
                    {me.principal.role.replace('_', ' ')}
                    {me.principal.rep_code ? ` · ${me.principal.rep_code}` : ''}
                  </div>
                </div>
              </div>
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                  navCounts.pipelineStatus === 'healthy'
                    ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-400/25'
                    : 'bg-rose-500/15 text-rose-300 border border-rose-400/25'
                }`}
              >
                {navCounts.pipelineStatus === 'healthy' ? 'Live' : 'Frozen'}
              </span>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 rounded-2xl border border-white/[0.09] bg-white/[0.035] px-2.5 py-2 backdrop-blur-md">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/[0.10] border border-white/15 text-xs font-semibold text-white">
                {initials}
                <span className="absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-[#0a0c11] bg-emerald-400" />
              </div>
              <div className="min-w-0">
                <div className="truncate text-xs font-semibold text-white">{me.principal.name}</div>
                <div className="truncate text-[10px] text-zinc-500">{me.principal.email}</div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void handleLogout()}
              title="Sign out"
              className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-rose-500/15 hover:text-rose-300 cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <ToastProvider>
      <div className="yastr-workspace min-h-screen w-full">
        <div className="flex min-h-screen w-full gap-4 p-3 sm:p-4 lg:gap-6 lg:p-4">
          <aside className="hidden lg:block lg:sticky lg:top-4 lg:h-[calc(100vh-2rem)] lg:shrink-0">
            {sidebarContent}
          </aside>

          {mobileNavOpen && (
            <div
              className="yastr-modal-backdrop fixed inset-0 z-40 flex bg-black/70 p-3 backdrop-blur-sm lg:hidden"
              onClick={() => setMobileNavOpen(false)}
            >
              <div className="yastr-drawer-enter h-full" onClick={(e) => e.stopPropagation()}>
                {sidebarContent}
              </div>
            </div>
          )}

          <div className="mx-auto flex min-w-0 w-full max-w-[1440px] flex-1 flex-col lg:pr-2">
            <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => setMobileNavOpen(true)}
                  className="flex h-9 w-9 items-center justify-center rounded-full border border-white/12 bg-white/[0.04] text-zinc-300 hover:bg-white/[0.08] hover:text-white lg:hidden cursor-pointer"
                  aria-label="Open navigation"
                >
                  <Menu className="h-4 w-4" />
                </button>
                <span className="font-medium text-zinc-400">yastr</span>
                <ChevronRight className="h-3.5 w-3.5 text-zinc-600" />
                <span className="font-semibold text-white">{activeScreenMeta.label}</span>
              </div>

              <button
                type="button"
                onClick={() => setCmdOpen(true)}
                className="flex flex-1 sm:flex-none sm:w-full max-w-md items-center justify-between gap-3 rounded-full border border-white/10 bg-white/[0.04] px-4 py-2 text-xs text-zinc-400 backdrop-blur-md transition-all duration-150 hover:border-white/20 hover:bg-white/[0.06] hover:text-zinc-200 cursor-pointer"
              >
                <span className="flex items-center gap-2 truncate">
                  <Search className="h-3.5 w-3.5 text-zinc-500 shrink-0" />
                  <span className="truncate">Search accounts, playbooks, actions...</span>
                </span>
                <kbd className="hidden sm:inline rounded-md border border-white/12 bg-white/[0.05] px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                  Ctrl K
                </kbd>
              </button>

              <div className="flex items-center gap-2">
                <div className="hidden xl:flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] px-3.5 py-1.5 text-[11px] text-zinc-300 backdrop-blur-md">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                  <span className="font-medium text-zinc-300">{clockLabel}</span>
                </div>

                {!isAdmin && (
                  <button
                    type="button"
                    onClick={() => selectScreen('brain')}
                    title="Alerts & Pulse"
                    className="relative flex h-9 w-9 items-center justify-center rounded-full border border-white/10 bg-white/[0.04] text-zinc-300 transition hover:border-white/20 hover:text-white cursor-pointer"
                  >
                    <Bell className="h-4 w-4" />
                    {navCounts.openAlerts > 0 && (
                      <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-500 px-1 font-mono text-[9px] font-bold text-white">
                        {navCounts.openAlerts}
                      </span>
                    )}
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => selectScreen(canManageSettings ? 'settings' : 'brain')}
                  title={`${me.principal.name} (${me.principal.role})`}
                  className="flex h-9 w-9 items-center justify-center rounded-full border border-white/15 bg-white/[0.08] text-xs font-semibold text-white transition hover:bg-white/[0.14] cursor-pointer"
                >
                  {initials}
                </button>
              </div>
            </header>

            <main className="flex-1 pb-8">
              <div key={screen} className="yastr-screen-enter">
                <Suspense fallback={<ScreenFallback />}>
                  {isAdmin ? (
                    screen === 'settings' ? (
                      <SettingsPage
                        currentUserId={me.principal.user_id}
                        onCompanyNameChanged={(name) =>
                          setMe((prev) => (prev ? { ...prev, company: { ...prev.company, name } } : prev))
                        }
                      />
                    ) : (
                      <AdminOpsReadOnly />
                    )
                  ) : screen === 'brain' ? (
                    <BrainDashboardPage
                      role={me.principal.role}
                      userName={me.principal.name}
                      onDataChanged={() => void refreshNavCounts(me.principal.role)}
                      onOpenInbox={() => selectScreen('inbox')}
                      onOpenCustomer={(customerId) => {
                        setSelectedCustomerId(customerId);
                        selectScreen('accounts');
                      }}
                      onOpenRules={() => selectScreen('rules')}
                      onOpenTasks={() => selectScreen('tasks')}
                      onOpenSettings={canManageSettings ? () => selectScreen('settings') : undefined}
                    />
                  ) : screen === 'ontology' ? (
                    <OntologyPage
                      role={me.principal.role}
                      onOpenCustomer={(customerId) => {
                        setSelectedCustomerId(customerId);
                        selectScreen('accounts');
                      }}
                    />
                  ) : screen === 'inbox' ? (
                    <InboxPage
                      role={me.principal.role}
                      onOpenCustomer={(customerId) => {
                        setSelectedCustomerId(customerId);
                        selectScreen('accounts');
                      }}
                    />
                  ) : screen === 'accounts' ? (
                    <AccountsPage
                      initialAccountId={selectedCustomerId}
                      onSelectAccountId={(id) => setSelectedCustomerId(id)}
                    />
                  ) : screen === 'tasks' ? (
                    <TasksPage
                      onOpenAccount={(accountId) => {
                        setSelectedCustomerId(accountId);
                        selectScreen('accounts');
                      }}
                    />
                  ) : screen === 'rules' ? (
                    <RulesPage role={me.principal.role} />
                  ) : screen === 'analytics' ? (
                    <AnalyticsPage />
                  ) : canManageSettings ? (
                    <SettingsPage
                      currentUserId={me.principal.user_id}
                      onCompanyNameChanged={(name) =>
                        setMe((prev) => (prev ? { ...prev, company: { ...prev.company, name } } : prev))
                      }
                    />
                  ) : (
                    <InboxPage
                      role={me.principal.role}
                      onOpenCustomer={(customerId) => {
                        setSelectedCustomerId(customerId);
                        selectScreen('accounts');
                      }}
                    />
                  )}
                </Suspense>
              </div>
            </main>
          </div>
        </div>

        <CommandPaletteModal
          open={cmdOpen}
          onClose={() => setCmdOpen(false)}
          screens={navItems.map(({ id, label, hint }) => ({ id, label, hint }))}
          onNavigate={selectScreen}
          onOpenAccount={(id) => {
            setSelectedCustomerId(id);
            selectScreen('accounts');
          }}
        />
      </div>
    </ToastProvider>
  );
}
