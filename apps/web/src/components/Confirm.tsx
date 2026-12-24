import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Button } from './ui';

interface ConfirmRequest {
  title: string;
  body: ReactNode;
  confirmLabel: string;
  tone?: 'default' | 'destructive';
}

type ConfirmFn = (request: ConfirmRequest) => Promise<boolean>;

const ConfirmContext = createContext<ConfirmFn>(async () => false);

/** `if (!(await confirm({ ... }))) return;` */
export function useConfirm(): ConfirmFn {
  return useContext(ConfirmContext);
}

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<ConfirmRequest | null>(null);
  const resolveRef = useRef<((ok: boolean) => void) | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);

  const confirm = useCallback<ConfirmFn>((next) => {
    resolveRef.current?.(false);
    setRequest(next);
    return new Promise<boolean>((resolve) => {
      resolveRef.current = resolve;
    });
  }, []);

  // A native modal dialog brings the focus trap, Escape handling and focus return with it.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (request && dialog && !dialog.open) dialog.showModal();
  }, [request]);

  function settle(ok: boolean) {
    resolveRef.current?.(ok);
    resolveRef.current = null;
    dialogRef.current?.close();
    setRequest(null);
  }

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {request && (
        <dialog
          ref={dialogRef}
          aria-labelledby="yastr-confirm-title"
          aria-describedby="yastr-confirm-body"
          onCancel={(e) => {
            e.preventDefault();
            settle(false);
          }}
          onClick={(e) => {
            if (e.target === e.currentTarget) settle(false);
          }}
          className="yastr-dialog yastr-modal-panel yastr-glass-solid w-[calc(100%-2rem)] max-w-sm rounded-2xl"
        >
          <div className="p-5">
            <h2 id="yastr-confirm-title" className="text-sm font-semibold text-white">
              {request.title}
            </h2>
            <div id="yastr-confirm-body" className="mt-1.5 text-xs leading-relaxed text-zinc-400">
              {request.body}
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <Button variant="ghost" size="sm" autoFocus onClick={() => settle(false)}>
                Cancel
              </Button>
              <Button variant={request.tone ?? 'default'} size="sm" onClick={() => settle(true)}>
                {request.confirmLabel}
              </Button>
            </div>
          </div>
        </dialog>
      )}
    </ConfirmContext.Provider>
  );
}
