import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type HTMLAttributes,
  type InputHTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Info,
  Loader2,
  RefreshCw,
  X,
  type LucideIcon,
} from 'lucide-react';
import { cn } from '../lib/utils';

/* ------------------------------------------------------------------ Buttons */

type ButtonVariant = 'default' | 'outline' | 'subtle' | 'ghost' | 'destructive';
type ButtonSize = 'sm' | 'md';

const buttonVariants: Record<ButtonVariant, string> = {
  default: 'yastr-accent-primary border border-transparent',
  outline:
    'yastr-raised border border-white/[0.14] bg-white/[0.05] text-zinc-100 hover:bg-white/[0.1] hover:border-white/25',
  subtle:
    'border border-transparent bg-white/[0.06] text-zinc-200 hover:bg-white/[0.11] hover:text-white',
  ghost: 'border border-transparent text-zinc-400 hover:bg-white/[0.06] hover:text-white',
  destructive:
    'yastr-raised border border-rose-400/30 bg-rose-500/12 text-rose-200 hover:bg-rose-500/22 hover:border-rose-400/50',
};

const buttonSizes: Record<ButtonSize, string> = {
  sm: 'h-8 px-3.5 text-xs rounded-full',
  md: 'h-9 px-4 text-sm rounded-full',
};

export function Button({
  className,
  variant = 'default',
  size = 'md',
  loading = false,
  disabled,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Shows a spinner over the label. The label keeps its space, so the width never changes. */
  loading?: boolean;
}) {
  return (
    <button
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cn(
        'yastr-btn yastr-focus relative inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap font-medium cursor-pointer disabled:pointer-events-none',
        !loading && 'disabled:opacity-45',
        buttonVariants[variant],
        buttonSizes[size],
        className,
        loading && '!text-transparent',
      )}
      {...props}
    >
      {children}
      {loading && (
        <span className="yastr-fade-in absolute inset-0 grid place-items-center" aria-hidden>
          <Loader2
            className={cn('h-4 w-4 animate-spin', variant === 'default' ? 'text-white' : 'text-zinc-200')}
          />
        </span>
      )}
    </button>
  );
}

export function IconButton({
  className,
  label,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cn(
        'yastr-btn yastr-focus inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-transparent text-zinc-400 hover:border-white/12 hover:bg-white/[0.07] hover:text-white disabled:pointer-events-none disabled:opacity-45 cursor-pointer',
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}

export function RefreshButton({ loading, onClick }: { loading: boolean; onClick: () => void }) {
  return (
    <Button variant="outline" size="sm" onClick={onClick} disabled={loading}>
      <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
      Refresh
    </Button>
  );
}

export function TextLink({ className, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      className={cn(
        'yastr-focus yastr-hit rounded text-left font-medium text-zinc-300 underline decoration-white/25 underline-offset-[3px] transition-colors hover:text-white hover:decoration-white/60 disabled:opacity-50 cursor-pointer',
        className,
      )}
      {...props}
    />
  );
}

/* ----------------------------------------------------------------- Surfaces */

export function Card({
  className,
  interactive = false,
  ...props
}: HTMLAttributes<HTMLDivElement> & { interactive?: boolean }) {
  return (
    <div
      className={cn('yastr-glass rounded-2xl', interactive && 'yastr-glass-interactive', className)}
      {...props}
    />
  );
}

/** Inner panel that sits inside a Card. */
export function Panel({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('yastr-glass-soft rounded-xl p-3.5', className)} {...props} />;
}

type BadgeVariant = 'default' | 'high' | 'medium' | 'low' | 'success' | 'muted' | 'info';

const badgeStyles: Record<BadgeVariant, string> = {
  default: 'bg-white/[0.06] text-zinc-200 border-white/12',
  high: 'bg-rose-500/12 text-rose-300 border-rose-400/25',
  medium: 'bg-amber-500/12 text-amber-300 border-amber-400/25',
  low: 'bg-zinc-500/15 text-zinc-300 border-white/12',
  success: 'bg-emerald-500/12 text-emerald-300 border-emerald-400/25',
  muted: 'bg-white/[0.04] text-zinc-400 border-white/10',
  info: 'bg-white/[0.09] text-zinc-100 border-white/20',
};

export function Badge({
  className,
  variant = 'default',
  ...props
}: HTMLAttributes<HTMLSpanElement> & { variant?: BadgeVariant }) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[11px] font-medium',
        badgeStyles[variant],
        className,
      )}
      {...props}
    />
  );
}

/* -------------------------------------------------------------------- Forms */

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={cn('yastr-field flex h-9 w-full min-w-0 rounded-xl px-3 py-1 text-sm', className)}
      {...props}
    />
  );
}

export function Textarea({ className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      className={cn('yastr-field flex w-full rounded-xl px-3 py-2 text-sm leading-relaxed', className)}
      {...props}
    />
  );
}

export function Select({ className, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={cn(
        'yastr-field yastr-select h-9 w-full min-w-0 rounded-xl py-1 pl-3 pr-8 text-sm cursor-pointer',
        className,
      )}
      {...props}
    />
  );
}

export function Checkbox({
  label,
  className,
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & { label: ReactNode }) {
  return (
    <label
      className={cn(
        'inline-flex items-center gap-2 text-xs font-medium text-zinc-300 cursor-pointer has-disabled:cursor-not-allowed',
        className,
      )}
    >
      <input type="checkbox" className="yastr-check" {...props} />
      <span>{label}</span>
    </label>
  );
}

/** Label, control and optional hint. The control is wrapped, so the label is always associated. */
export function Field({
  label,
  hint,
  className,
  children,
}: {
  label: ReactNode;
  hint?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <label className={cn('block min-w-0', className)}>
      <span className="mb-1.5 block text-xs font-medium text-zinc-300">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[11px] text-zinc-500">{hint}</span>}
    </label>
  );
}

/* ------------------------------------------------------- Segmented controls */

export interface SegmentedOption<T extends string> {
  id: T;
  label: ReactNode;
  icon?: LucideIcon;
}

/**
 * One tab/toggle style for the whole workspace: a white pill that slides to the active option.
 * `tabs` switches what a page shows (arrow keys move between options); `filter` narrows a view.
 */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  ariaLabel,
  kind = 'tabs',
  size = 'md',
  fill = false,
  className,
}: {
  value: T;
  onChange: (next: T) => void;
  options: ReadonlyArray<SegmentedOption<T>>;
  ariaLabel: string;
  kind?: 'tabs' | 'filter';
  size?: 'sm' | 'md';
  /** Stretch options to share the full width. */
  fill?: boolean;
  className?: string;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const pillRef = useRef<HTMLSpanElement>(null);
  const lastRect = useRef<{ x: number; w: number } | null>(null);

  // Place the pill under the active option, then play the move back from where it was. Only
  // `transform` animates; left/width are set once, before paint.
  useLayoutEffect(() => {
    const track = trackRef.current;
    const pill = pillRef.current;
    if (!track || !pill) return;

    const place = (animate: boolean) => {
      const active = track.querySelector<HTMLElement>('[data-active="true"]');
      if (!active) {
        pill.style.opacity = '0';
        lastRect.current = null;
        return;
      }
      const next = { x: active.offsetLeft, w: active.offsetWidth };
      const prev = lastRect.current;
      pill.style.opacity = '1';
      pill.style.left = `${next.x}px`;
      pill.style.width = `${next.w}px`;
      lastRect.current = next;
      if (
        animate &&
        prev &&
        next.w > 0 &&
        (prev.x !== next.x || prev.w !== next.w) &&
        !window.matchMedia('(prefers-reduced-motion: reduce)').matches
      ) {
        pill.animate(
          [
            { transform: `translateX(${prev.x - next.x}px) scaleX(${prev.w / next.w})` },
            { transform: 'none' },
          ],
          { duration: 180, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' },
        );
      }
      // Keep the active option visible when the strip itself scrolls (never scrolls the page)
      const { scrollLeft, clientWidth } = track;
      if (next.x < scrollLeft) track.scrollLeft = next.x - 24;
      else if (next.x + next.w > scrollLeft + clientWidth) {
        track.scrollLeft = next.x + next.w - clientWidth + 24;
      }
    };

    place(true);
    const observer = new ResizeObserver(() => place(false));
    observer.observe(track);
    return () => observer.disconnect();
  }, [value, options.length]);

  function handleKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    e.stopPropagation();
    const idx = options.findIndex((o) => o.id === value);
    const step = e.key === 'ArrowRight' ? 1 : -1;
    const next = options[(idx + step + options.length) % options.length];
    if (!next) return;
    onChange(next.id);
    trackRef.current?.querySelector<HTMLElement>(`[data-option="${next.id}"]`)?.focus();
  }

  return (
    <div
      className={cn(
        'yastr-segmented-track inline-flex max-w-full min-w-0 overflow-hidden rounded-full border border-white/10 bg-white/[0.03] p-1',
        fill && 'flex w-full',
        className,
      )}
    >
      <div
        ref={trackRef}
        role={kind === 'tabs' ? 'tablist' : 'group'}
        aria-label={ariaLabel}
        onKeyDown={handleKeyDown}
        className="yastr-scroll-x relative flex min-w-0 flex-1 rounded-full"
      >
        <span
          ref={pillRef}
          aria-hidden
          className="yastr-segmented-pill absolute inset-y-0 rounded-full bg-zinc-50 opacity-0 origin-left"
        />
        {options.map((opt) => {
          const active = opt.id === value;
          const Icon = opt.icon;
          return (
            <button
              key={opt.id}
              type="button"
              data-option={opt.id}
              data-active={active}
              role={kind === 'tabs' ? 'tab' : undefined}
              aria-selected={kind === 'tabs' ? active : undefined}
              aria-pressed={kind === 'filter' ? active : undefined}
              tabIndex={active || kind === 'filter' ? 0 : -1}
              onClick={() => onChange(opt.id)}
              className={cn(
                'yastr-segmented-btn relative inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full font-medium transition-colors duration-150 cursor-pointer focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-blue-400',
                size === 'sm' ? 'h-6 px-2.5 text-[11px]' : 'h-7 px-3 text-xs',
                fill && 'flex-1',
                active ? 'text-zinc-950' : 'text-zinc-400 hover:text-white',
              )}
            >
              {Icon && <Icon className="h-3.5 w-3.5 shrink-0" />}
              {opt.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/* ------------------------------------------------------- Feedback and states */

type BannerTone = 'success' | 'error' | 'warning' | 'info';

const bannerTones: Record<BannerTone, { box: string; icon: LucideIcon }> = {
  success: { box: 'border-emerald-400/25 bg-emerald-500/10 text-emerald-200', icon: CheckCircle2 },
  error: { box: 'border-rose-400/25 bg-rose-500/10 text-rose-200', icon: AlertCircle },
  warning: { box: 'border-amber-400/25 bg-amber-500/10 text-amber-200', icon: AlertTriangle },
  info: { box: 'border-white/12 bg-white/[0.04] text-zinc-300', icon: Info },
};

export function Banner({
  tone,
  children,
  onDismiss,
  className,
}: {
  tone: BannerTone;
  children: ReactNode;
  onDismiss?: () => void;
  className?: string;
}) {
  const { box, icon: Icon } = bannerTones[tone];
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={cn(
        'yastr-screen-enter flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs leading-relaxed',
        box,
        className,
      )}
    >
      <Icon className="mt-0.5 h-4 w-4 shrink-0" />
      <div className="min-w-0 flex-1 break-words">{children}</div>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss message"
          className="yastr-focus -m-1 rounded-lg p-1.5 opacity-70 transition-opacity hover:opacity-100 cursor-pointer"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}

export function EmptyState({
  icon: Icon,
  title,
  children,
  action,
  className,
}: {
  icon?: LucideIcon;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-col items-center justify-center px-6 py-10 text-center', className)}>
      {Icon && <Icon className="mb-2.5 h-5 w-5 text-zinc-500" />}
      <p className="text-sm font-medium text-zinc-200">{title}</p>
      {children && <p className="mt-1 max-w-md text-xs leading-relaxed text-zinc-500">{children}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Skeleton({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('yastr-shimmer rounded-xl', className)} {...props} />;
}

/** Placeholder rows shaped like the list they stand in for. */
export function SkeletonRows({ rows = 4, className }: { rows?: number; className?: string }) {
  return (
    <div className={cn('divide-y divide-white/[0.06]', className)} role="status" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center justify-between gap-4 px-5 py-3.5">
          <div className="flex-1 space-y-2">
            <Skeleton className="h-3 w-2/5 rounded-full" />
            <Skeleton className="h-2.5 w-3/5 rounded-full" />
          </div>
          <Skeleton className="h-3 w-16 rounded-full" />
        </div>
      ))}
    </div>
  );
}

/* ----------------------------------------------------------------- Presence */

/** Keeps something mounted just long enough to play its exit animation. */
export function usePresence(open: boolean, exitMs = 140): { mounted: boolean; state: 'open' | 'closed' } {
  const [mounted, setMounted] = useState(open);
  useEffect(() => {
    if (open) {
      setMounted(true);
      return;
    }
    const id = window.setTimeout(() => setMounted(false), exitMs);
    return () => window.clearTimeout(id);
  }, [open, exitMs]);
  return { mounted: open || mounted, state: open ? 'open' : 'closed' };
}

/** Inline form or panel that settles in and fades out. */
export function Reveal({
  open,
  children,
  className,
}: {
  open: boolean;
  children: ReactNode;
  className?: string;
}) {
  const { mounted, state } = usePresence(open, 130);
  const lastChildren = useRef(children);
  useEffect(() => {
    if (open) lastChildren.current = children;
  });
  if (!mounted) return null;
  return (
    <div data-state={state} inert={!open} className={cn('yastr-reveal', className)}>
      {open ? children : lastChildren.current}
    </div>
  );
}

/* ------------------------------------------------------------------ Headers */

export function PageHeader({
  eyebrow,
  title,
  subtitle,
  actions,
}: {
  eyebrow?: string;
  title: string;
  subtitle?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
      <div className="min-w-0">
        {eyebrow && (
          <div className="mb-1 font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-500">
            {eyebrow}
          </div>
        )}
        <h1 className="font-editorial text-3xl leading-none text-white sm:text-4xl">{title}</h1>
        {subtitle && (
          <p className="mt-2 max-w-2xl text-xs leading-relaxed text-zinc-400">{subtitle}</p>
        )}
      </div>
      {actions && <div className="flex min-w-0 flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function SectionTitle({
  icon: Icon,
  children,
  hint,
  actions,
  className,
}: {
  icon?: LucideIcon;
  children: ReactNode;
  hint?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-wrap items-start justify-between gap-x-4 gap-y-2', className)}>
      <div className="min-w-0 flex-[1_1_16rem]">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
          {Icon && <Icon className="h-4 w-4 shrink-0 text-zinc-500" />}
          {children}
        </h2>
        {hint && <p className="mt-0.5 text-xs leading-relaxed text-zinc-400">{hint}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
