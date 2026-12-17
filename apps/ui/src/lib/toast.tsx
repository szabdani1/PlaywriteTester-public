// Short messages in the corner: done, or what went wrong.
import { CircleAlert, CircleCheck, X } from 'lucide-react';
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';

/** A button in the toast, e.g. "Undo". */
export interface ToastAction {
  label: string;
  onClick: () => void;
}

interface Toast {
  id: number;
  tone: 'ok' | 'err';
  text: string;
  action?: ToastAction;
}

interface ToastApi {
  success(text: string, action?: ToastAction): void;
  error(text: string): void;
}

const ToastContext = createContext<ToastApi>({ success() {}, error() {} });
export const useToast = () => useContext(ToastContext);

let nextId = 1;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);

  const dismiss = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const push = useCallback(
    (tone: Toast['tone'], text: string, action?: ToastAction) => {
      const id = nextId++;
      setToasts((t) => [...t.slice(-3), { id, tone, text, action }]);
      // Toasts with an action stay longer, so there's time to use it.
      setTimeout(() => dismiss(id), tone === 'err' ? 7000 : action ? 8000 : 3500);
    },
    [dismiss],
  );
  const api = useMemo<ToastApi>(
    () => ({ success: (t, action) => push('ok', t, action), error: (t) => push('err', t) }),
    [push],
  );

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className="toasts" role="status">
        {toasts.map((t) => (
          <div key={t.id} className={`toast tone-${t.tone}`}>
            {t.tone === 'ok' ? <CircleCheck size={16} /> : <CircleAlert size={16} />}
            <span className="grow">{t.text}</span>
            {t.action && (
              <button
                className="btn btn--ghost btn--sm toast__action"
                onClick={() => {
                  dismiss(t.id);
                  t.action!.onClick();
                }}
              >
                {t.action.label}
              </button>
            )}
            <button className="btn btn--ghost btn--icon btn--sm" onClick={() => dismiss(t.id)} aria-label="Dismiss">
              <X size={14} />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
