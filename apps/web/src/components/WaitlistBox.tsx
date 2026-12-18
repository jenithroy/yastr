import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, ApiError } from '../lib/api';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const TURNSTILE_SITE_KEY = import.meta.env.VITE_TURNSTILE_SITE_KEY?.trim() || '';

interface TurnstileApi {
  render(
    container: HTMLElement,
    options: {
      sitekey: string;
      theme?: 'light' | 'dark' | 'auto';
      appearance?: 'always' | 'execute' | 'interaction-only';
      callback?: (token: string) => void;
      'expired-callback'?: () => void;
      'error-callback'?: () => void;
    },
  ): string;
  reset(widgetId?: string): void;
  remove(widgetId?: string): void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

interface WaitlistBoxProps {
  source?: string;
  variant?: 'hero' | 'compact';
  onSubmittingPulse?: () => void;
  inputRefExternal?: React.RefObject<HTMLInputElement | null>;
}

export function WaitlistBox({
  source = 'landing',
  variant = 'hero',
  onSubmittingPulse,
  inputRefExternal,
}: WaitlistBoxProps) {
  const [email, setEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [turnstileToken, setTurnstileToken] = useState<string | undefined>(undefined);

  const localInputRef = useRef<HTMLInputElement | null>(null);
  const inputRef = inputRefExternal ?? localInputRef;
  const turnstileContainerRef = useRef<HTMLDivElement | null>(null);
  const turnstileWidgetIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!TURNSTILE_SITE_KEY || !turnstileContainerRef.current || confirmed) return;

    let cancelled = false;
    const mountWidget = () => {
      if (cancelled || !window.turnstile || !turnstileContainerRef.current) return;
      if (turnstileWidgetIdRef.current !== null) return;
      turnstileWidgetIdRef.current = window.turnstile.render(turnstileContainerRef.current, {
        sitekey: TURNSTILE_SITE_KEY,
        theme: 'dark',
        appearance: 'interaction-only',
        callback: (token) => setTurnstileToken(token),
        'expired-callback': () => setTurnstileToken(undefined),
        'error-callback': () => setTurnstileToken(undefined),
      });
    };

    if (window.turnstile) {
      mountWidget();
    } else {
      const existingScript = document.querySelector<HTMLScriptElement>(
        'script[src^="https://challenges.cloudflare.com/turnstile/v0/api.js"]',
      );
      if (existingScript) {
        existingScript.addEventListener('load', mountWidget);
      } else {
        const script = document.createElement('script');
        script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
        script.async = true;
        script.defer = true;
        script.addEventListener('load', mountWidget);
        document.head.appendChild(script);
      }
    }

    return () => {
      cancelled = true;
      if (window.turnstile && turnstileWidgetIdRef.current !== null) {
        window.turnstile.remove(turnstileWidgetIdRef.current);
        turnstileWidgetIdRef.current = null;
      }
    };
  }, [confirmed]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = email.trim();

    if (!EMAIL_REGEX.test(trimmed)) {
      setFormError('PLEASE ENTER A VALID WORK EMAIL ADDRESS');
      inputRef.current?.focus();
      return;
    }

    if (TURNSTILE_SITE_KEY && !turnstileToken) {
      setFormError('PLEASE COMPLETE THE HUMAN VERIFICATION CHECK');
      return;
    }

    setFormError(null);
    setSubmitting(true);
    onSubmittingPulse?.();

    const startedAt = Date.now();
    try {
      await api.joinWaitlist(trimmed, source, turnstileToken);
      const elapsed = Date.now() - startedAt;
      if (elapsed < 450) {
        await new Promise((r) => setTimeout(r, 450 - elapsed));
      }
      setConfirmed(true);
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? err.message.toUpperCase()
          : 'UNABLE TO REGISTER RIGHT NOW — PLEASE TRY AGAIN';
      setFormError(msg);
      if (TURNSTILE_SITE_KEY && window.turnstile && turnstileWidgetIdRef.current !== null) {
        window.turnstile.reset(turnstileWidgetIdRef.current);
        setTurnstileToken(undefined);
      }
      inputRef.current?.focus();
    } finally {
      setSubmitting(false);
    }
  }

  function handleReset() {
    setConfirmed(false);
    setEmail('');
    setFormError(null);
    setTimeout(() => inputRef.current?.focus(), 0);
  }

  const isCompact = variant === 'compact';

  return (
    <div>
      <div className="corner-brackets p-[4px] border border-hairline bg-surface/85">
        <div className="corner-brackets-inner">
          {!confirmed ? (
            <form
              onSubmit={(e) => void handleSubmit(e)}
              noValidate
              className={`flex items-stretch gap-2 ${
                isCompact ? 'flex-col' : 'flex-col sm:flex-row'
              }`}
            >
              <label htmlFor={`waitlist-email-${source}`} className="sr-only">
                Work Email
              </label>
              <input
                ref={inputRef}
                id={`waitlist-email-${source}`}
                type="email"
                autoComplete="email"
                value={email}
                disabled={submitting}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (formError) setFormError(null);
                }}
                placeholder="ENTER YOUR WORK EMAIL"
                className={`yastr-input flex-1 min-h-[44px] bg-obsidian border border-white/25 px-3.5 sm:px-4 font-mono text-base sm:text-[13px] tracking-wider text-white placeholder:text-xs sm:placeholder:text-[13px] placeholder:text-muted transition-colors rounded-none ${
                  isCompact ? 'py-2.5' : 'py-3 sm:py-3.5'
                }`}
                required
              />
              <button
                type="submit"
                disabled={submitting}
                className={`min-h-[44px] bg-white hover:bg-silver active:scale-[0.99] text-black font-mono font-semibold text-xs sm:text-[13px] tracking-[0.1em] px-5 uppercase transition-all flex items-center justify-center gap-2 shrink-0 cursor-pointer rounded-none disabled:opacity-80 ${
                  isCompact ? 'py-2.5' : 'py-3 sm:py-3.5'
                }`}
              >
                <span>{submitting ? 'COMPILING...' : isCompact ? 'JOIN WAITLIST' : 'REQUEST ACCESS'}</span>
                <span aria-hidden="true">{submitting ? '◌' : '↗'}</span>
              </button>
            </form>
          ) : (
            <div className="bg-obsidian border border-white/40 px-4 py-3.5 flex flex-col sm:flex-row items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 font-mono text-xs tracking-wider text-white">
                <span className="font-bold">✓</span>
                <span>REGISTERED — IN QUEUE</span>
              </div>
              <button
                type="button"
                onClick={handleReset}
                className="font-mono text-[10px] tracking-[0.12em] uppercase text-subtext hover:text-white underline underline-offset-4 transition-colors cursor-pointer"
              >
                USE ANOTHER
              </button>
            </div>
          )}
        </div>
      </div>

      {formError && (
        <p role="alert" className="mt-2 font-mono text-[11px] tracking-wider text-silver text-left pl-1">
          ! {formError}
        </p>
      )}

      {TURNSTILE_SITE_KEY && !confirmed && (
        <div ref={turnstileContainerRef} className="mt-2 flex justify-center" />
      )}
    </div>
  );
}
