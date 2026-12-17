import { useState, type FormEvent } from 'react';
import { ShieldCheck } from 'lucide-react';
import { api, ApiError, type MePayload } from '../lib/api';
import { Button, Card, Input } from '../components/ui';

const DEMO_LOGIN_ENABLED =
  import.meta.env.DEV || import.meta.env.VITE_ENABLE_DEMO_LOGIN === 'true';

const DEV_ACCOUNTS = DEMO_LOGIN_ENABLED
  ? ([
      { label: 'Owner', email: 'owner@thames.test', hint: 'Full visibility & approvals' },
      { label: 'Credit Control', email: 'credit@thames.test', hint: 'Overdue chase · margin hidden' },
      { label: 'Sales Rep (REP_A)', email: 'alice@thames.test', hint: 'REP_A only · margin & credit hidden' },
      { label: 'Sales Rep (REP_B)', email: 'bob@thames.test', hint: 'REP_B only · margin & credit hidden' },
      { label: 'Admin', email: 'admin@thames.test', hint: 'Pipeline ops only' },
    ] as const)
  : ([] as const);

export function LoginPage({ onSignedIn }: { onSignedIn: (me: MePayload) => void }) {
  const [email, setEmail] = useState(DEMO_LOGIN_ENABLED ? 'owner@thames.test' : '');
  const [password, setPassword] = useState(DEMO_LOGIN_ENABLED ? 'yastr-dev-password' : '');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await api.login(email, password);
      onSignedIn(res.data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to sign in');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6 text-slate-900">
      <Card className="w-full max-w-md p-6">
        <div className="mb-6 flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-slate-900 text-white">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-slate-900">yastr</h1>
            <p className="text-xs text-slate-500">Governed Operations &amp; £ Recovery Inbox</p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700" htmlFor="email">
              Work email
            </label>
            <Input
              id="email"
              type="email"
              required
              autoComplete="email"
              placeholder="you@company.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700" htmlFor="password">
              Password
            </label>
            <Input
              id="password"
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>

          {error && (
            <div className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {error}
            </div>
          )}

          <Button type="submit" className="w-full" disabled={submitting}>
            {submitting ? 'Signing in...' : 'Sign in'}
          </Button>
        </form>

        {DEMO_LOGIN_ENABLED && (
          <div className="mt-6 border-t border-slate-100 pt-4">
            <p className="mb-2 text-[11px] font-medium uppercase tracking-wider text-slate-400">
              Local Pilot Personas (Thames Valley Supplies)
            </p>
            <div className="grid grid-cols-1 gap-1.5">
              {DEV_ACCOUNTS.map((acct) => (
                <button
                  key={acct.email}
                  type="button"
                  onClick={() => {
                    setEmail(acct.email);
                    setPassword('yastr-dev-password');
                  }}
                  className="flex items-center justify-between rounded-md border border-slate-200 px-2.5 py-1.5 text-left text-xs transition hover:border-slate-300 hover:bg-slate-50 cursor-pointer"
                >
                  <span className="font-medium text-slate-800">{acct.label}</span>
                  <span className="text-[11px] text-slate-500">{acct.hint}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}
