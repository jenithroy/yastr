import type {
  ButtonHTMLAttributes,
  HTMLAttributes,
  InputHTMLAttributes,
  ReactNode,
  TextareaHTMLAttributes,
} from 'react';
import { cn } from '../lib/utils';

type ButtonVariant = 'default' | 'secondary' | 'outline' | 'destructive' | 'ghost';
type ButtonSize = 'sm' | 'md';

const buttonVariants: Record<ButtonVariant, string> = {
  default:
    'yastr-accent-primary hover:brightness-110 border border-blue-400/25',
  secondary:
    'bg-emerald-500/15 text-emerald-200 border border-emerald-400/25 hover:bg-emerald-500/25',
  outline:
    'border border-white/12 bg-white/[0.04] text-zinc-100 hover:bg-white/[0.09] hover:border-white/20 backdrop-blur-md',
  destructive:
    'bg-rose-600/90 text-white hover:bg-rose-500 border border-rose-400/25',
  ghost: 'text-zinc-400 hover:bg-white/[0.06] hover:text-white',
};

const buttonSizes: Record<ButtonSize, string> = {
  sm: 'h-8 px-3.5 text-xs rounded-full',
  md: 'h-9 px-4 text-sm rounded-full',
};

export function Button({
  className,
  variant = 'default',
  size = 'md',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
}) {
  return (
    <button
      className={cn(
        'inline-flex items-center justify-center gap-1.5 font-medium transition-all duration-150 active:scale-[0.98] disabled:pointer-events-none disabled:opacity-45 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/60',
        buttonVariants[variant],
        buttonSizes[size],
        className,
      )}
      {...props}
    />
  );
}

export function Card({
  className,
  interactive = false,
  ...props
}: HTMLAttributes<HTMLDivElement> & { interactive?: boolean }) {
  return (
    <div
      className={cn(
        'yastr-glass rounded-2xl',
        interactive && 'yastr-glass-interactive',
        className,
      )}
      {...props}
    />
  );
}

type BadgeVariant = 'default' | 'high' | 'medium' | 'low' | 'success' | 'muted' | 'info';

const badgeStyles: Record<BadgeVariant, string> = {
  default: 'bg-white/[0.06] text-zinc-200 border-white/12',
  high: 'bg-rose-500/12 text-rose-300 border-rose-400/25',
  medium: 'bg-amber-500/12 text-amber-300 border-amber-400/25',
  low: 'bg-zinc-500/15 text-zinc-300 border-white/12',
  success: 'bg-emerald-500/12 text-emerald-300 border-emerald-400/25',
  muted: 'bg-white/[0.04] text-zinc-400 border-white/10',
  info: 'bg-blue-500/12 text-blue-300 border-blue-400/25',
};

export function Badge({
  className,
  variant = 'default',
  ...props
}: HTMLAttributes<HTMLSpanElement> & { variant?: BadgeVariant }) {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-medium tracking-wide',
        badgeStyles[variant],
        className,
      )}
      {...props}
    />
  );
}

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={cn(
        'flex h-9 w-full rounded-xl border border-white/12 bg-white/[0.04] px-3 py-1 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-blue-500/60 focus:outline-none focus:ring-2 focus:ring-blue-500/20 transition-colors',
        className,
      )}
      {...props}
    />
  );
}

export function Textarea({ className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      className={cn(
        'flex w-full rounded-xl border border-white/12 bg-white/[0.04] px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-blue-500/60 focus:outline-none focus:ring-2 focus:ring-blue-500/20 transition-colors',
        className,
      )}
      {...props}
    />
  );
}

export function Skeleton({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('yastr-shimmer rounded-xl', className)} {...props} />;
}

export function PageHeader({
  eyebrow,
  title,
  subtitle,
  actions,
}: {
  eyebrow?: string;
  title: string;
  subtitle?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div>
        {eyebrow && (
          <div className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-500">
            {eyebrow}
          </div>
        )}
        <h1 className="font-editorial mt-0.5 text-3xl leading-none text-white sm:text-4xl">
          {title}
        </h1>
        {subtitle && <p className="mt-1.5 text-xs text-zinc-400">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
