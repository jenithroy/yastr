import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  Activity,
  BarChart3,
  Bell,
  Building2,
  CheckSquare,
  ChevronRight,
  Code2,
  Cpu,
  Inbox,
  LogOut,
  Menu,
  Moon,
  Network,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Sun,
  X,
} from 'lucide-react';
import { useWorkspaceTheme } from './hooks/useTheme';
import {
  api,
  ApiError,
  type CrmAccountSummary,
  type DataCheckItem,
  type MePayload,
  type PipelineRunItem,
} from './lib/api';
import { cn, formatDateTime, getInitials } from './lib/utils';
import { ConfirmProvider } from './components/Confirm';
import { ScreenBoundary } from './components/ScreenBoundary';
import { ToastProvider } from './components/Toast';
import {
  Badge,
  Banner,
  Card,
  EmptyState,
  IconButton,
  PageHeader,
  SectionTitle,
  Skeleton,
  SkeletonRows,
  usePresence,
} from './components/ui';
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
const CopilotPage = lazy(() =>
  import('./pages/CopilotPage').then((m) => ({ default: m.CopilotPage })),
);

type Screen = 'brain' | 'copilot' | 'ontology' | 'inbox' | 'accounts' | 'tasks' | 'rules' | 'analytics' | 'settings';

const SCREEN_META: Record<Screen, { label: string; railLabel: string }> = {
  brain: { label: 'Overview', railLabel: 'OVERVIEW' },
  copilot: { label: 'Copilot', railLabel: 'COPILOT' },
  ontology: { label: 'Ontology Explorer', railLabel: 'ONTOLOGY' },
  inbox: { label: 'Action Inbox', railLabel: 'INBOX' },
  accounts: { label: 'Accounts', railLabel: 'ACCOUNTS' },
  tasks: { label: 'Tasks', railLabel: 'TASKS' },
  rules: { label: 'Rules & Code', railLabel: 'RULES' },
  analytics: { label: 'Analytics', railLabel: 'ANALYTICS' },
  settings: { label: 'System Settings', railLabel: 'SYSTEM' },
};

interface NavCounts {
  openActions: number;
  openTasks: number;
  openAlerts: number;
  pipelineStatus: 'healthy' | 'degraded';
  autopilotPaused: boolean;
  tier2Playbooks: number;
}

function formatClock(date: Date): string {
  return date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}

function ScreenFallback() {
  return (
    <div className="space-y-5">
      <Skeleton className="h-10 w-64" />
      <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
        <Card className="p-5 space-y-3">
          <Skeleton className="h-4 w-36" />
          <Skeleton className="h-24 w-full" />
        </Card>
        <Card className="p-5 space-y-3">
          <Skeleton className="h-4 w-36" />
          <Skeleton className="h-24 w-full" />
        </Card>
      </div>
    </div>
  );
}

function AdminOpsReadOnly() {
  const [runs, setRuns] = useState<PipelineRunItem[] | null>(null);
  const [checks, setChecks] = useState<DataCheckItem[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([api.listRuns(), api.listChecks()])
      .then(([r, c]) => {
        setRuns(r.data);
        setChecks(c.data);
      })
      .catch((err: unknown) => {
        setError(err instanceof ApiError ? err.message : 'Failed to load pipeline runs');
      });
  }, []);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Read-only ops view"
        title="Pipeline Ops"
        subtitle="Admin accounts cover configuration and pipeline health. Customer data and approvals are hidden."
      />

      {error && <Banner tone="error">{error}</Banner>}

      <Card className="p-5">
        <SectionTitle icon={Activity}>Pipeline runs</SectionTitle>
        {runs === null ? (
          !error && <SkeletonRows rows={3} className="-mx-5 mt-2" />
        ) : runs.length === 0 ? (
          <EmptyState title="No pipeline runs recorded yet" />
        ) : (
          <div className="yastr-stagger mt-4 space-y-2">
            {runs.map((r) => (
              <div
                key={r.run_id}
                className="yastr-glass-soft flex flex-wrap items-center justify-between gap-2 rounded-xl p-3 text-xs"
              >
                <div className="min-w-0 break-all">
                  <span className="font-mono font-medium text-white">{r.run_id}</span>
                  <span className="ml-2 font-mono text-zinc-400">v{r.transform_version}</span>
                </div>
                <div className="flex items-center gap-2">
                  <Badge variant={r.status === 'succeeded' ? 'success' : 'high'}>{r.status}</Badge>
                  <span className="text-zinc-500">{formatDateTime(r.finished_at ?? r.started_at)}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      {checks.length > 0 && (
        <Card className="p-5">
          <SectionTitle>Latest data quality checks</SectionTitle>
          <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
            {checks.map((chk) => (
              <div
                key={chk.id}
                className="yastr-glass-soft flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs"
              >
                <span className="min-w-0 truncate font-mono text-zinc-200">{chk.check_name}</span>
                <Badge variant={chk.passed ? 'success' : 'high'} className="font-mono">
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

interface PaletteItem {
  key: string;
  group: 'Screens' | 'Accounts';
  label: string;
  hint: string;
  monoHint?: boolean;
  run: () => void;
}

/** Mounted only while open, so every opening starts from a clean query. */
function CommandPalette({
  onClose,
  screens,
  canSearchAccounts,
  onNavigate,
  onOpenAccount,
}: {
  onClose: () => void;
  screens: Array<{ id: Screen; label: string; hint: string }>;
  canSearchAccounts: boolean;
  onNavigate: (s: Screen) => void;
  onOpenAccount: (id: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [accounts, setAccounts] = useState<CrmAccountSummary[] | null>(canSearchAccounts ? null : []);
  const [activeIdx, setActiveIdx] = useState(0);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const highlightRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    dialogRef.current?.showModal();
  }, []);

  useEffect(() => {
    if (!canSearchAccounts) return;
    api
      .listCrmAccounts()
      .then((res) => setAccounts(res.data.items))
      .catch(() => setAccounts([]));
  }, [canSearchAccounts]);

  const q = query.trim().toLowerCase();
  const items = useMemo<PaletteItem[]>(() => {
    const matches = (text: string) => !q || text.toLowerCase().includes(q);
    return [
      ...screens
        .filter((s) => matches(`${s.label} ${s.hint}`))
        .map((s) => ({
          key: `screen-${s.id}`,
          group: 'Screens' as const,
          label: s.label,
          hint: s.hint,
          run: () => onNavigate(s.id),
        })),
      ...(accounts ?? [])
        .filter((a) => matches(`${a.name} ${a.postcode} ${a.rep_code}`))
        .slice(0, 8)
        .map((a) => ({
          key: `account-${a.id}`,
          group: 'Accounts' as const,
          label: a.name,
          hint: a.rep_code,
          monoHint: true,
          run: () => onOpenAccount(a.id),
        })),
    ];
  }, [screens, accounts, q, onNavigate, onOpenAccount]);

  const active = Math.min(activeIdx, items.length - 1);

  // Slide the highlight to the active row
  useLayoutEffect(() => {
    const row = listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    const highlight = highlightRef.current;
    if (!highlight) return;
    highlight.style.opacity = row ? '1' : '0';
    if (!row) return;
    highlight.style.height = `${row.offsetHeight}px`;
    highlight.style.transform = `translateY(${row.offsetTop}px)`;
    row.scrollIntoView({ block: 'nearest' });
  }, [active, items]);

  function run(item: PaletteItem | undefined) {
    if (!item) return;
    item.run();
    onClose();
  }

  function handleKeyDown(e: ReactKeyboardEvent) {
    if (items.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIdx((active + 1) % items.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx((active - 1 + items.length) % items.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      run(items[active]);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      aria-label="Search screens and accounts"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="yastr-dialog yastr-modal-panel yastr-glass-solid !mt-[12vh] w-[calc(100%-2rem)] max-w-lg overflow-hidden rounded-2xl"
    >
      <div className="flex items-center gap-2.5 border-b border-white/[0.08] px-4 py-3">
        <Search className="h-4 w-4 shrink-0 text-zinc-400" />
        <input
          autoFocus
          role="combobox"
          aria-expanded="true"
          aria-controls="yastr-palette-list"
          aria-activedescendant={items[active] ? `palette-${items[active].key}` : undefined}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActiveIdx(0);
          }}
          onKeyDown={handleKeyDown}
          placeholder="Search screens and accounts…"
          className="w-full bg-transparent text-sm text-white placeholder:text-zinc-500 focus:outline-none"
        />
        <IconButton label="Close search" onClick={onClose} className="-mr-1.5">
          <X className="h-4 w-4" />
        </IconButton>
      </div>

      <div
        ref={listRef}
        id="yastr-palette-list"
        role="listbox"
        aria-label="Results"
        className="relative max-h-80 overflow-y-auto p-2"
      >
        <div
          ref={highlightRef}
          aria-hidden
          className="absolute left-2 right-2 top-0 rounded-xl bg-white/[0.09] opacity-0 transition-transform duration-[120ms] ease-out"
        />
        {items.map((item, idx) => (
          <div key={item.key} role="presentation">
            {items[idx - 1]?.group !== item.group && (
              <div role="presentation" className="px-3 pb-1 pt-2 text-[11px] font-medium text-zinc-500">
                {item.group}
              </div>
            )}
            <div
              id={`palette-${item.key}`}
              role="option"
              aria-selected={idx === active}
              onMouseMove={() => setActiveIdx(idx)}
              onClick={() => run(item)}
              className={cn(
                'relative flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-xs transition-colors cursor-pointer',
                idx === active ? 'text-white' : 'text-zinc-300',
              )}
            >
              <span className="truncate font-medium">{item.label}</span>
              <span className={cn('shrink-0 text-[11px] text-zinc-500', item.monoHint && 'font-mono')}>
                {item.hint}
              </span>
            </div>
          </div>
        ))}

        {accounts === null && (
          <div className="space-y-2 px-3 py-2" role="status" aria-label="Loading accounts">
            <Skeleton className="h-3 w-1/2 rounded-full" />
            <Skeleton className="h-3 w-2/5 rounded-full" />
          </div>
        )}
        {items.length === 0 && accounts !== null && (
          <div className="py-6 text-center text-xs text-zinc-500">No matching screens or accounts.</div>
        )}
      </div>

      <div className="hidden items-center gap-4 border-t border-white/[0.08] px-4 py-2 text-[11px] text-zinc-500 sm:flex">
        <span><kbd className="font-mono text-zinc-400">↑↓</kbd> move</span>
        <span><kbd className="font-mono text-zinc-400">Enter</kbd> open</span>
        <span><kbd className="font-mono text-zinc-400">Esc</kbd> close</span>
      </div>
    </dialog>
  );
}

export function WorkspaceShell() {
  const { theme, toggleTheme } = useWorkspaceTheme();
  const [me, setMe] = useState<MePayload | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [screen, setScreen] = useState<Screen>('brain');
  const [selectedCustomerId, setSelectedCustomerId] = useState<string | null>(null);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [clockLabel, setClockLabel] = useState(() => formatClock(new Date()));
  const [selectedActionId, setSelectedActionId] = useState<string | null>(null);
  // null until the first real reading, so the shell never claims a status it has not checked
  const [navCounts, setNavCounts] = useState<NavCounts | null>(null);
  const drawer = usePresence(mobileNavOpen);

  useEffect(() => {
    document.title = 'yastr — Company Brain';
    api
      .me()
      .then((res) => setMe(res.data))
      .catch(() => setMe(null))
      .finally(() => setCheckingAuth(false));
  }, []);

  useEffect(() => {
    const id = window.setInterval(() => setClockLabel(formatClock(new Date())), 30_000);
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
    setNavCounts(null);
    setSelectedCustomerId(null);
    setSelectedActionId(null);
    setScreen('brain');
    setMe(null);
  }

  if (checkingAuth) {
    return (
      <div
        data-theme={theme}
        className="yastr-workspace flex min-h-screen items-center justify-center text-sm text-zinc-400"
      >
        <div className="flex items-center gap-2.5">
          <span className="h-2 w-2 rounded-full bg-blue-500 animate-pulse" />
          Initializing Company Brain...
        </div>
      </div>
    );
  }

  if (!me) {
    return <LoginPage theme={theme} onToggleTheme={toggleTheme} onSignedIn={(payload) => setMe(payload)} />;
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
        { id: 'settings', label: 'System Settings', hint: 'Team, API keys & audit', icon: Settings },
      ]
    : [
        { id: 'brain', label: 'Overview', hint: 'Brain pulse & KPIs', icon: Cpu },
        { id: 'copilot', label: 'Copilot', hint: 'Local AI & dreaming memory', icon: Sparkles },
        { id: 'ontology', label: 'Ontology', hint: 'Schema graph & traversal', icon: Network },
        {
          id: 'inbox',
          label: 'Inbox',
          hint: 'Approve & send decisions',
          icon: Inbox,
          badge: navCounts?.openActions,
        },
        { id: 'accounts', label: 'Accounts', hint: 'CRM & credit ledger', icon: Building2 },
        {
          id: 'tasks',
          label: 'Tasks',
          hint: 'Follow-ups & reminders',
          icon: CheckSquare,
          badge: navCounts?.openTasks,
        },
        { id: 'rules', label: 'Rules & Code', hint: 'Playbooks, Rule PRs & CSV', icon: Code2 },
        { id: 'analytics', label: 'Analytics', hint: 'Verified £ recovery', icon: BarChart3 },
        ...(canManageSettings
          ? [{ id: 'settings' as const, label: 'System Settings', hint: 'Team, OAuth & keys', icon: Settings }]
          : []),
      ];

  const activeScreenMeta = isAdmin && screen !== 'settings'
    ? { label: 'Pipeline Ops', railLabel: 'OPS' }
    : SCREEN_META[screen];

  function selectScreen(next: Screen) {
    setScreen(next);
    setMobileNavOpen(false);
    window.scrollTo(0, 0);
  }

  // Navigation always lands on the screen itself, not on whatever record was open last time
  function navigate(next: Screen) {
    setSelectedCustomerId(null);
    setSelectedActionId(null);
    selectScreen(next);
  }

  function openCustomer(customerId: string) {
    setSelectedCustomerId(customerId);
    selectScreen('accounts');
  }

  function openInbox(actionId?: string) {
    setSelectedActionId(actionId ?? null);
    selectScreen('inbox');
  }

  const railLinks: Array<{ id: Screen; label: string; icon: typeof Cpu }> = [
    { id: 'accounts', label: 'Accounts', icon: Building2 },
    { id: 'rules', label: 'Rules & Code', icon: Code2 },
    { id: 'analytics', label: 'Analytics', icon: BarChart3 },
  ];

  const sidebarContent = (
    <div className="flex h-full w-[272px] overflow-hidden rounded-[24px] yastr-sidebar-shell">
      {/* Left Outer Frosted Glass Utility Rail */}
      <div className="yastr-rail-glass flex w-12 shrink-0 flex-col items-center justify-between py-4">
        <div className="flex flex-col items-center gap-3">
          <button
            type="button"
            onClick={() => navigate(isAdmin ? 'inbox' : 'brain')}
            title={isAdmin ? 'Pipeline Ops' : 'Overview'}
            aria-label={isAdmin ? 'Pipeline Ops' : 'Overview'}
            className="yastr-btn yastr-focus yastr-accent-primary flex h-8 w-8 items-center justify-center rounded-full cursor-pointer"
          >
            <Cpu className="h-4 w-4" />
          </button>

          {!isAdmin &&
            railLinks.map(({ id, label, icon: Icon }) => (
              <IconButton
                key={id}
                label={label}
                aria-current={screen === id ? 'page' : undefined}
                className={screen === id ? 'border-white/15 bg-white/[0.12] text-white' : undefined}
                onClick={() => navigate(id)}
              >
                <Icon className="h-4 w-4" />
              </IconButton>
            ))}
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
            <IconButton
              label="Close menu"
              onClick={() => setMobileNavOpen(false)}
              className="border-white/12 bg-white/[0.06] lg:hidden"
            >
              <X className="h-3.5 w-3.5" />
            </IconButton>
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
                  onClick={() => navigate(item.id)}
                  aria-current={isActive ? 'page' : undefined}
                  className={
                    isActive
                      ? 'yastr-btn yastr-focus yastr-nav-active flex w-full items-center justify-between rounded-full border border-white/20 bg-white/[0.13] px-3.5 py-2.5 text-xs font-semibold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_6px_18px_-6px_rgba(0,0,0,0.5)] cursor-pointer'
                      : 'yastr-btn yastr-focus flex w-full items-center justify-between rounded-full border border-transparent bg-white/[0.025] px-3.5 py-2.5 text-xs font-medium text-zinc-400 hover:border-white/12 hover:bg-white/[0.07] hover:text-white cursor-pointer'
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
                    <span className="min-w-5 rounded-full bg-amber-400/90 px-1.5 py-0.5 text-center font-mono text-[10px] font-semibold tabular-nums text-slate-950">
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
                    {isAdmin
                      ? 'Admin access'
                      : navCounts === null
                        ? 'Approval mode'
                        : navCounts.autopilotPaused
                          ? 'Human Inbox'
                          : `Auto-Pilot (${navCounts.tier2Playbooks})`}
                  </div>
                  <div className="truncate text-[10px] text-zinc-400 capitalize">
                    {me.principal.role.replace('_', ' ')}
                    {me.principal.rep_code ? ` · ${me.principal.rep_code}` : ''}
                  </div>
                </div>
              </div>
              {!isAdmin && (
                <Badge
                  variant={
                    navCounts === null ? 'muted' : navCounts.pipelineStatus === 'healthy' ? 'success' : 'high'
                  }
                  className="px-2 text-[10px]"
                  title={navCounts === null ? 'Pipeline status not loaded yet' : 'Pipeline status'}
                >
                  {navCounts === null ? '—' : navCounts.pipelineStatus === 'healthy' ? 'Live' : 'Frozen'}
                </Badge>
              )}
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 rounded-2xl border border-white/[0.09] bg-white/[0.035] px-2.5 py-2 backdrop-blur-md">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/[0.10] border border-white/15 text-xs font-semibold text-white">
                {initials}
              </div>
              <div className="min-w-0">
                <div className="truncate text-xs font-semibold text-white" title={me.principal.name}>
                  {me.principal.name}
                </div>
                <div className="truncate text-[10px] text-zinc-500" title={me.principal.email}>
                  {me.principal.email}
                </div>
              </div>
            </div>
            <IconButton label="Sign out" onClick={() => void handleLogout()}>
              <LogOut className="h-3.5 w-3.5" />
            </IconButton>
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <div data-theme={theme} className="yastr-workspace min-h-screen w-full">
      <ToastProvider>
        <ConfirmProvider>
          <div className="flex min-h-screen w-full gap-4 p-3 sm:p-4 lg:gap-6 lg:p-4">
            <aside className="hidden lg:block lg:sticky lg:top-4 lg:h-[calc(100vh-2rem)] lg:shrink-0">
              {sidebarContent}
            </aside>

            {drawer.mounted && (
              <div
                role="dialog"
                aria-modal="true"
                aria-label="Navigation"
                data-state={drawer.state}
                className="yastr-modal-backdrop fixed inset-0 z-40 flex bg-black/70 p-3 backdrop-blur-sm lg:hidden"
                onClick={() => setMobileNavOpen(false)}
              >
                <div className="yastr-drawer-enter h-full" onClick={(e) => e.stopPropagation()}>
                  {sidebarContent}
                </div>
              </div>
            )}

            <div className="mx-auto flex min-w-0 w-full max-w-[1440px] flex-1 flex-col lg:pr-2">
              <header className="mb-6 flex items-center justify-between gap-2.5 sm:gap-4">
                <div className="flex min-w-0 flex-1 items-center gap-2 text-xs sm:flex-none">
                  <IconButton
                    label="Open navigation"
                    onClick={() => setMobileNavOpen(true)}
                    className="h-9 w-9 border-white/12 bg-white/[0.04] text-zinc-300 lg:hidden"
                  >
                    <Menu className="h-4 w-4" />
                  </IconButton>
                  <span className="hidden font-medium text-zinc-400 sm:inline">yastr</span>
                  <ChevronRight className="hidden h-3.5 w-3.5 shrink-0 text-zinc-600 sm:inline" />
                  <span className="truncate font-semibold text-white">{activeScreenMeta.label}</span>
                </div>

                <button
                  type="button"
                  onClick={() => setCmdOpen(true)}
                  className="yastr-btn yastr-focus hidden min-w-0 max-w-md flex-1 items-center justify-between gap-3 rounded-full border border-white/10 bg-white/[0.04] px-4 py-2 text-xs text-zinc-400 hover:border-white/20 hover:bg-white/[0.06] hover:text-zinc-200 sm:flex cursor-pointer"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <Search className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                    <span className="truncate">{isAdmin ? 'Search screens…' : 'Search screens and accounts…'}</span>
                  </span>
                  <kbd className="shrink-0 rounded-md border border-white/12 bg-white/[0.05] px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                    Ctrl K
                  </kbd>
                </button>

                <div className="flex shrink-0 items-center gap-2">
                  <span className="hidden px-1 font-mono text-[11px] tabular-nums text-zinc-400 xl:inline">
                    {clockLabel}
                  </span>

                  <IconButton
                    label={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
                    onClick={toggleTheme}
                    className="h-9 w-9 border-white/10 bg-white/[0.04] text-zinc-300"
                  >
                    {theme === 'light' ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
                  </IconButton>

                  <IconButton
                    label="Search"
                    onClick={() => setCmdOpen(true)}
                    className="h-9 w-9 border-white/10 bg-white/[0.04] text-zinc-300 sm:hidden"
                  >
                    <Search className="h-4 w-4" />
                  </IconButton>

                  {!isAdmin && (
                    <IconButton
                      label={
                        navCounts && navCounts.openAlerts > 0
                          ? `${navCounts.openAlerts} open alerts, shown on Overview`
                          : 'Alerts, shown on Overview'
                      }
                      onClick={() => navigate('brain')}
                      className="relative h-9 w-9 border-white/10 bg-white/[0.04] text-zinc-300"
                    >
                      <Bell className="h-4 w-4" />
                      {navCounts !== null && navCounts.openAlerts > 0 && (
                        <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-500 px-1 font-mono text-[9px] font-bold text-white">
                          {navCounts.openAlerts}
                        </span>
                      )}
                    </IconButton>
                  )}

                  <IconButton
                    label={`${me.principal.name} (${me.principal.role.replace('_', ' ')})`}
                    onClick={() => navigate(canManageSettings ? 'settings' : 'brain')}
                    className="h-9 w-9 border-white/15 bg-white/[0.08] text-xs font-semibold text-white"
                  >
                    {initials}
                  </IconButton>
                </div>
              </header>

              <main className="flex-1 pb-8">
                <div key={screen} className="yastr-screen-enter">
                  <ScreenBoundary>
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
                          onOpenInbox={openInbox}
                          onOpenCustomer={openCustomer}
                          onOpenRules={() => navigate('rules')}
                          onOpenTasks={() => navigate('tasks')}
                          onOpenSettings={canManageSettings ? () => navigate('settings') : undefined}
                        />
                      ) : screen === 'copilot' ? (
                        <CopilotPage role={me.principal.role} />
                      ) : screen === 'ontology' ? (
                        <OntologyPage
                          role={me.principal.role}
                          onOpenCustomer={openCustomer}
                        />
                      ) : screen === 'inbox' ? (
                        <InboxPage
                          role={me.principal.role}
                          initialActionId={selectedActionId}
                          onDataChanged={() => void refreshNavCounts(me.principal.role)}
                          onOpenCustomer={openCustomer}
                        />
                      ) : screen === 'accounts' ? (
                        <AccountsPage
                          selectedId={selectedCustomerId}
                          onSelectAccountId={setSelectedCustomerId}
                        />
                      ) : screen === 'tasks' ? (
                        <TasksPage
                          onOpenAccount={openCustomer}
                          onDataChanged={() => void refreshNavCounts(me.principal.role)}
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
                          initialActionId={selectedActionId}
                          onDataChanged={() => void refreshNavCounts(me.principal.role)}
                          onOpenCustomer={openCustomer}
                        />
                      )}
                    </Suspense>
                  </ScreenBoundary>
                </div>
              </main>
            </div>
          </div>
        </ConfirmProvider>

        {cmdOpen && (
          <CommandPalette
            onClose={() => setCmdOpen(false)}
            screens={navItems.map(({ id, label, hint }) => ({ id, label, hint }))}
            canSearchAccounts={!isAdmin}
            onNavigate={navigate}
            onOpenAccount={openCustomer}
          />
        )}
      </ToastProvider>
    </div>
  );
}
