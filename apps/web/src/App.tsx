import { useEffect, useState } from 'react';
import {
  Activity,
  BarChart3,
  Building2,
  CheckSquare,
  Code2,
  Cpu,
  Inbox,
  LogOut,
  Settings,
  ShieldCheck,
} from 'lucide-react';
import {
  api,
  type DataCheckItem,
  type MePayload,
  type PipelineRunItem,
} from './lib/api';
import { formatDateTime } from './lib/utils';
import { Badge, Button, Card } from './components/ui';
import { AccountsPage } from './pages/AccountsPage';
import { AnalyticsPage } from './pages/AnalyticsPage';
import { BlogPage } from './pages/BlogPage';
import { BlogPostPage } from './pages/BlogPostPage';
import { BrainDashboardPage } from './pages/BrainDashboardPage';
import { InboxPage } from './pages/InboxPage';
import { LandingPage } from './pages/LandingPage';
import { LoginPage } from './pages/LoginPage';
import { RulesPage } from './pages/RulesPage';
import { SettingsPage } from './pages/SettingsPage';
import { TasksPage } from './pages/TasksPage';

type Screen = 'brain' | 'inbox' | 'accounts' | 'tasks' | 'rules' | 'analytics' | 'settings';

function isAppRoute(pathname: string): boolean {
  return pathname === '/app' || pathname.startsWith('/app/') || pathname === '/login';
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
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
          <Activity className="h-4 w-4 text-slate-500" />
          Pipeline Health &amp; Data Quality Checks (Read-Only Ops View)
        </div>
        <p className="mt-1 text-xs text-slate-500">
          Admin accounts in the MVP are restricted to configuration and pipeline observability; operational customer data and approvals are hidden.
        </p>

        <div className="mt-4 space-y-2">
          {runs.length === 0 ? (
            <p className="text-xs text-slate-400">No pipeline runs recorded yet.</p>
          ) : (
            runs.map((r) => (
              <div
                key={r.run_id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200 p-3 text-xs"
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
            ))
          )}
        </div>
      </Card>

      {checks.length > 0 && (
        <Card className="p-5">
          <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-500">
            Latest Data Quality Checks
          </h3>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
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
        </Card>
      )}
    </div>
  );
}

function MvpWorkspaceApp() {
  const [me, setMe] = useState<MePayload | null>(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [screen, setScreen] = useState<Screen>('brain');
  const [selectedCustomerId, setSelectedCustomerId] = useState<string | null>(null);

  useEffect(() => {
    document.title = 'yastr — Company Brain';
    api
      .me()
      .then((res) => setMe(res.data))
      .catch(() => setMe(null))
      .finally(() => setCheckingAuth(false));
  }, []);

  async function handleLogout() {
    await api.logout().catch(() => {});
    setMe(null);
  }

  if (checkingAuth) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-500">
        Checking session...
      </div>
    );
  }

  if (!me) {
    return <LoginPage onSignedIn={(payload) => setMe(payload)} />;
  }

  const isAdmin = me.principal.role === 'admin';
  const canManageSettings = me.principal.role === 'owner' || me.principal.role === 'admin';

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="sticky top-0 z-10 border-b border-slate-200 bg-white">
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between px-4 sm:px-6">
          <div className="flex items-center gap-6">
            <div className="flex items-center gap-2">
              <div className="flex h-7 w-7 items-center justify-center rounded-md bg-slate-900 text-white">
                <ShieldCheck className="h-4 w-4" />
              </div>
              <span className="text-sm font-semibold tracking-tight text-slate-900">yastr</span>
              <span className="hidden text-xs text-slate-400 sm:inline">· {me.company.name}</span>
            </div>

            {isAdmin ? (
              <nav className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setScreen('inbox')}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition cursor-pointer ${
                    screen !== 'settings'
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  <Activity className="h-3.5 w-3.5" />
                  Ops
                </button>
                <button
                  type="button"
                  onClick={() => setScreen('settings')}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition cursor-pointer ${
                    screen === 'settings'
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  <Settings className="h-3.5 w-3.5" />
                  Settings
                </button>
              </nav>
            ) : (
              <nav className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setScreen('brain')}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition cursor-pointer ${
                    screen === 'brain'
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  <Cpu className="h-3.5 w-3.5" />
                  Brain
                </button>
                <button
                  type="button"
                  onClick={() => setScreen('inbox')}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition cursor-pointer ${
                    screen === 'inbox'
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  <Inbox className="h-3.5 w-3.5" />
                  Inbox
                </button>
                <button
                  type="button"
                  onClick={() => setScreen('accounts')}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition cursor-pointer ${
                    screen === 'accounts'
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  <Building2 className="h-3.5 w-3.5" />
                  Accounts
                </button>
                <button
                  type="button"
                  onClick={() => setScreen('tasks')}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition cursor-pointer ${
                    screen === 'tasks'
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  <CheckSquare className="h-3.5 w-3.5" />
                  Tasks
                </button>
                <button
                  type="button"
                  onClick={() => setScreen('rules')}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition cursor-pointer ${
                    screen === 'rules'
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  <Code2 className="h-3.5 w-3.5" />
                  Rules &amp; Imports
                </button>
                <button
                  type="button"
                  onClick={() => setScreen('analytics')}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition cursor-pointer ${
                    screen === 'analytics'
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  <BarChart3 className="h-3.5 w-3.5" />
                  Analytics
                </button>
                {canManageSettings && (
                  <button
                    type="button"
                    onClick={() => setScreen('settings')}
                    className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition cursor-pointer ${
                      screen === 'settings'
                        ? 'bg-slate-900 text-white'
                        : 'text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    <Settings className="h-3.5 w-3.5" />
                    Settings
                  </button>
                )}
              </nav>
            )}
          </div>

          <div className="flex items-center gap-3">
            <div className="hidden text-right sm:block">
              <div className="text-xs font-medium text-slate-800">{me.principal.name}</div>
              <div className="text-[11px] text-slate-500">
                {me.principal.role}
                {me.principal.rep_code ? ` · ${me.principal.rep_code}` : ''}
              </div>
            </div>
            <Button variant="outline" size="sm" onClick={() => void handleLogout()}>
              <LogOut className="h-3.5 w-3.5" />
              Sign out
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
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
            onOpenInbox={() => setScreen('inbox')}
            onOpenCustomer={(customerId) => {
              setSelectedCustomerId(customerId);
              setScreen('accounts');
            }}
            onOpenRules={() => setScreen('rules')}
            onOpenTasks={() => setScreen('tasks')}
          />
        ) : screen === 'inbox' ? (
          <InboxPage
            role={me.principal.role}
            onOpenCustomer={(customerId) => {
              setSelectedCustomerId(customerId);
              setScreen('accounts');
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
              setScreen('accounts');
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
              setScreen('accounts');
            }}
          />
        )}
      </main>
    </div>
  );
}

export function App() {
  const [pathname, setPathname] = useState(() => window.location.pathname);

  useEffect(() => {
    const onPopState = () => setPathname(window.location.pathname);
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  if (isAppRoute(pathname)) {
    return <MvpWorkspaceApp />;
  }

  const normalizedPath = pathname.replace(/\/+$/, '') || '/';
  if (normalizedPath === '/blog') {
    return <BlogPage initialCategory="All" />;
  }
  if (normalizedPath === '/research') {
    return <BlogPage initialCategory="Research" />;
  }
  if (normalizedPath.startsWith('/blog/')) {
    const slug = decodeURIComponent(normalizedPath.slice('/blog/'.length));
    return <BlogPostPage slug={slug} />;
  }

  return <LandingPage />;
}
