import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';

type ToastKind = 'success' | 'error' | 'info';

interface ToastItem {
  id: string;
  kind: ToastKind;
  message: string;
  leaving?: boolean;
}

interface ToastContextValue {
  pushToast: (kind: ToastKind, message: string) => void;
}

const ToastContext = createContext<ToastContextValue>({
  pushToast: () => {},
});

export function useToast() {
  return useContext(ToastContext);
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const dismiss = useCallback((id: string) => {
    setToasts((prev) => prev.map((t) => (t.id === id ? { ...t, leaving: true } : t)));
    window.setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 160);
  }, []);

  const pushToast = useCallback(
    (kind: ToastKind, message: string) => {
      const id = `t_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev.slice(-3), { id, kind, message }]);
      window.setTimeout(() => {
        dismiss(id);
      }, 4300);
    },
    [dismiss],
  );

  return (
    <ToastContext.Provider value={{ pushToast }}>
      {children}
      {toasts.length > 0 && (
        <div
          aria-live="polite"
          className="pointer-events-none fixed inset-x-4 top-20 z-50 flex flex-col gap-2 sm:left-auto sm:right-5 sm:w-full sm:max-w-sm"
        >
          {toasts.map((t) => (
            <div
              key={t.id}
              data-state={t.leaving ? 'closed' : 'open'}
              className="yastr-toast-enter yastr-glass-solid pointer-events-auto relative overflow-hidden rounded-2xl px-4 py-3 text-xs text-zinc-100"
            >
              <div className="flex items-start gap-2.5">
                {t.kind === 'success' ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                ) : t.kind === 'error' ? (
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                ) : (
                  <Info className="mt-0.5 h-4 w-4 shrink-0 text-zinc-400" />
                )}
                <span className="flex-1 leading-relaxed text-zinc-200">{t.message}</span>
                <button
                  type="button"
                  onClick={() => dismiss(t.id)}
                  className="yastr-focus -m-1 rounded-lg p-1.5 text-zinc-500 transition-colors hover:text-white cursor-pointer"
                  aria-label="Dismiss notification"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <div
                className={`yastr-toast-progress absolute bottom-0 left-0 h-[2px] w-full ${
                  t.kind === 'success'
                    ? 'bg-emerald-400/70'
                    : t.kind === 'error'
                      ? 'bg-rose-400/70'
                      : 'bg-white/40'
                }`}
              />
            </div>
          ))}
        </div>
      )}
    </ToastContext.Provider>
  );
}
