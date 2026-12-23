import type { ButtonHTMLAttributes, HTMLAttributes, InputHTMLAttributes, TextareaHTMLAttributes } from 'react';
import { cn } from '../lib/utils';

type ButtonVariant = 'default' | 'secondary' | 'outline' | 'destructive' | 'ghost';
type ButtonSize = 'sm' | 'md';

const buttonVariants: Record<ButtonVariant, string> = {
  default:
    'bg-gradient-to-r from-blue-600 via-blue-500 to-sky-400 text-white shadow-[0_0_20px_rgba(56,189,248,0.28)] hover:brightness-110 border border-sky-300/25',
  secondary:
    'bg-emerald-500/20 text-emerald-200 border border-emerald-400/30 hover:bg-emerald-500/30',
  outline:
    'border border-blue-400/20 bg-blue-950/35 text-slate-100 hover:bg-blue-900/45 hover:border-sky-400/35 backdrop-blur-md',
  destructive:
    'bg-rose-600/90 text-white hover:bg-rose-500 border border-rose-400/30 shadow-[0_0_16px_rgba(244,63,94,0.25)]',
  ghost: 'text-slate-300 hover:bg-blue-500/15 hover:text-white',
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
        'inline-flex items-center justify-center gap-1.5 font-medium transition-all duration-150 disabled:pointer-events-none disabled:opacity-45 cursor-pointer',
        buttonVariants[variant],
        buttonSizes[size],
        className,
      )}
      {...props}
    />
  );
}

export function Card({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn('yastr-glass rounded-2xl', className)}
      {...props}
    />
  );
}

type BadgeVariant = 'default' | 'high' | 'medium' | 'low' | 'success' | 'muted' | 'info';

const badgeStyles: Record<BadgeVariant, string> = {
  default: 'bg-blue-500/15 text-blue-100 border-blue-400/25',
  high: 'bg-rose-500/15 text-rose-300 border-rose-400/30',
  medium: 'bg-amber-500/15 text-amber-300 border-amber-400/30',
  low: 'bg-sky-500/15 text-sky-300 border-sky-400/30',
  success: 'bg-emerald-500/15 text-emerald-300 border-emerald-400/30',
  muted: 'bg-slate-400/10 text-slate-300 border-slate-400/20',
  info: 'bg-blue-500/20 text-sky-200 border-sky-400/30',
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
        'flex h-9 w-full rounded-xl border border-blue-400/20 bg-[#060e22]/85 px-3 py-1 text-sm text-slate-100 placeholder:text-slate-400/70 focus:border-sky-400/60 focus:outline-none focus:ring-2 focus:ring-sky-400/20 transition-colors',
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
        'flex w-full rounded-xl border border-blue-400/20 bg-[#060e22]/85 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-400/70 focus:border-sky-400/60 focus:outline-none focus:ring-2 focus:ring-sky-400/20 transition-colors',
        className,
      )}
      {...props}
    />
  );
}
