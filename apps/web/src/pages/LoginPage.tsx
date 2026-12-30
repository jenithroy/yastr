import { useState, type FormEvent } from 'react';
import { Moon, ShieldCheck, Sun } from 'lucide-react';
import type { WorkspaceTheme } from '../hooks/useTheme';
import { api, ApiError, type MePayload } from '../lib/api';
import { Banner, Button, Card, Field, IconButton, Input, Segmented } from '../components/ui';

type AuthMode = 'login' | 'invite' | 'reset';

const DEMO_LOGIN_ENABLED =
  import.meta.env.DEV || import.meta.env.VITE_ENABLE_DEMO_LOGIN === 'true';

const MODES = [
  { id: 'login', label: 'Sign in' },
  { id: 'invite', label: 'Accept invite' },
  { id: 'reset', label: 'Reset password' },
] as const;

const DEV_ACCOUNTS = DEMO_LOGIN_ENABLED
  ? ([
      { label: 'Owner', email: 'owner@thames.test', hint: 'Full visibility & approvals' },
      { label: 'Credit Control', email: 'credit@thames.test', hint: 'Overdue chase · margin hidden' },
      { label: 'Sales Rep (REP_A)', email: 'alice@thames.test', hint: 'REP_A only · margin & credit hidden' },
      { label: 'Sales Rep (REP_B)', email: 'bob@thames.test', hint: 'REP_B only · margin & credit hidden' },
      { label: 'Admin', email: 'admin@thames.test', hint: 'Pipeline ops & settings' },
    ] as const)
  : ([] as const);

export function LoginPage({
  theme = 'light',
  onToggleTheme,
  onSignedIn,
}: {
  theme?: WorkspaceTheme;
  onToggleTheme?: () => void;
  onSignedIn: (me: MePayload) => void;
}) {
  const [mode, setMode] = useState<AuthMode>('login');
  const [email, setEmail] = useState(DEMO_LOGIN_ENABLED ? 'owner@thames.test' : '');
  const [password, setPassword] = useState(DEMO_LOGIN_ENABLED ? 'yastr-dev-password' : '');

  // Accept invite state
  const [inviteToken, setInviteToken] = useState('');
  const [inviteName, setInviteName] = useState('');
  const [invitePassword, setInvitePassword] = useState('');

  // Reset password state
  const [resetEmail, setResetEmail] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [resetNewPassword, setResetNewPassword] = useState('');
  const [resetRequested, setResetRequested] = useState(false);

  const [banner, setBanner] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  function switchMode(next: AuthMode) {
    setMode(next);
    setError(null);
    setBanner(null);
  }

  async function handleLogin(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBanner(null);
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

  async function handleAcceptInvite(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBanner(null);
    setSubmitting(true);
    try {
      const res = await api.acceptInvite({
        token: inviteToken.trim(),
        name: inviteName.trim(),
        password: invitePassword,
      });
      onSignedIn(res.data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to accept invitation');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRequestReset(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBanner(null);
    setSubmitting(true);
    try {
      const res = await api.requestPasswordReset(resetEmail.trim());
      setResetRequested(true);
      if (res.data.dry_run_reset_token) {
        setResetToken(res.data.dry_run_reset_token);
        setBanner('Local dry-run mode: reset token generated and pre-filled below.');
      } else {
        setBanner('If an active account exists for that email, a reset token has been issued.');
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to request password reset');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleConfirmReset(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBanner(null);
    setSubmitting(true);
    try {
      await api.confirmPasswordReset({
        token: resetToken.trim(),
        new_password: resetNewPassword,
      });
      setResetToken('');
      setResetNewPassword('');
      setResetRequested(false);
      setEmail(resetEmail.trim());
      setPassword('');
      setMode('login');
      setBanner('Password updated and previous sessions revoked. Sign in with your new password.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to reset password');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      data-theme={theme}
      className="yastr-workspace flex min-h-screen items-start justify-center px-4 py-[max(1.5rem,12vh)] sm:px-6"
    >
      <Card className="yastr-modal-panel w-full max-w-md p-6 sm:p-7">
        <div className="mb-6 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-full border border-white/15 bg-white/[0.08] text-white">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <h1 className="font-editorial text-2xl leading-none text-white">yastr</h1>
              <p className="mt-1 text-xs text-zinc-400">Company Brain &amp; Governed Operations</p>
            </div>
          </div>
          {onToggleTheme && (
            <IconButton
              label={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
              onClick={onToggleTheme}
              className="h-9 w-9 border-white/10 bg-white/[0.04] text-zinc-300"
            >
              {theme === 'light' ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
            </IconButton>
          )}
        </div>

        <Segmented
          fill
          ariaLabel="Sign-in options"
          value={mode}
          onChange={switchMode}
          options={MODES}
          className="mb-5"
        />

        {banner && (
          <Banner tone="success" className="mb-4">
            {banner}
          </Banner>
        )}
        {error && (
          <Banner tone="error" className="mb-4">
            {error}
          </Banner>
        )}

        <div key={mode} className="yastr-screen-enter">
          {mode === 'login' && (
            <>
              <form onSubmit={(e) => void handleLogin(e)} className="space-y-4">
                <Field label="Work email">
                  <Input
                    id="email"
                    type="email"
                    required
                    autoComplete="email"
                    placeholder="you@company.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </Field>

                <Field label="Password">
                  <Input
                    id="password"
                    type="password"
                    required
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </Field>

                <Button type="submit" className="w-full" loading={submitting}>
                  Sign in
                </Button>
              </form>

              {DEMO_LOGIN_ENABLED && (
                <div className="mt-6 border-t border-white/[0.06] pt-4">
                  <p className="mb-2 text-[11px] font-medium text-zinc-500">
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
                        className="yastr-btn yastr-focus flex items-center justify-between gap-3 rounded-xl border border-white/[0.09] px-3 py-2 text-left text-xs hover:border-white/[0.16] hover:bg-white/[0.05] cursor-pointer"
                      >
                        <span className="font-medium text-zinc-50">{acct.label}</span>
                        <span className="text-[11px] text-zinc-400">{acct.hint}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}

          {mode === 'invite' && (
            <form onSubmit={(e) => void handleAcceptInvite(e)} className="space-y-4">
              <Field label="One-time invite token">
                <Input
                  id="invite-token"
                  required
                  placeholder="Paste invite token from workspace admin"
                  value={inviteToken}
                  onChange={(e) => setInviteToken(e.target.value)}
                />
              </Field>

              <Field label="Full name">
                <Input
                  id="invite-name"
                  required
                  placeholder="Jane Smith"
                  value={inviteName}
                  onChange={(e) => setInviteName(e.target.value)}
                />
              </Field>

              <Field label="Create password (min 10 characters)">
                <Input
                  id="invite-password"
                  type="password"
                  required
                  minLength={10}
                  autoComplete="new-password"
                  value={invitePassword}
                  onChange={(e) => setInvitePassword(e.target.value)}
                />
              </Field>

              <Button type="submit" className="w-full" loading={submitting}>
                Accept Invite &amp; Sign In
              </Button>
            </form>
          )}

          {mode === 'reset' && (
            <div className="space-y-4">
              <form onSubmit={(e) => void handleRequestReset(e)} className="space-y-3">
                <Field label="Account email">
                  <Input
                    id="reset-email"
                    type="email"
                    required
                    placeholder="you@company.com"
                    value={resetEmail}
                    onChange={(e) => setResetEmail(e.target.value)}
                  />
                </Field>
                <Button type="submit" variant="outline" className="w-full" loading={submitting}>
                  Request Reset Token
                </Button>
              </form>

              {(resetRequested || resetToken) && (
                <form
                  onSubmit={(e) => void handleConfirmReset(e)}
                  className="space-y-3 border-t border-white/[0.06] pt-4"
                >
                  <Field label="Reset token">
                    <Input
                      id="reset-token"
                      required
                      placeholder="Paste reset token"
                      value={resetToken}
                      onChange={(e) => setResetToken(e.target.value)}
                    />
                  </Field>

                  <Field label="New password (min 10 characters)">
                    <Input
                      id="reset-pass"
                      type="password"
                      required
                      minLength={10}
                      autoComplete="new-password"
                      value={resetNewPassword}
                      onChange={(e) => setResetNewPassword(e.target.value)}
                    />
                  </Field>

                  <Button type="submit" className="w-full" loading={submitting}>
                    Confirm Password Reset
                  </Button>
                </form>
              )}
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}
