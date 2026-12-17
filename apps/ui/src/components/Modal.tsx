// Dialogs: a modal with a footer, and "are you sure?".
import type { LucideIcon } from 'lucide-react';
import { X } from 'lucide-react';
import { useEffect, type ReactNode } from 'react';
import { Button } from './ui.tsx';

export function Modal({ title, onClose, foot, wide, children }: { title: string; onClose: () => void; foot: ReactNode; wide?: boolean; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={wide ? 'modal modal--wide panel' : 'modal panel'} role="dialog" aria-modal="true" aria-label={title}>
        <header className="panel__head">
          <div className="panel__title grow">{title}</div>
          <Button variant="ghost" size="sm" icon={X} onClick={onClose} aria-label="Close" />
        </header>
        <div className="panel__body stack">{children}</div>
        <footer className="modal__foot">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          {foot}
        </footer>
      </div>
    </div>
  );
}

/** "Are you sure?" with one confirming button. */
export function ConfirmDialog({
  title,
  confirm,
  icon,
  danger,
  busy,
  onConfirm,
  onClose,
  children,
}: {
  title: string;
  confirm: string;
  icon?: LucideIcon;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <Modal
      title={title}
      onClose={onClose}
      foot={
        <Button variant={danger ? 'danger' : 'primary'} icon={icon} loading={busy} onClick={onConfirm} autoFocus>
          {confirm}
        </Button>
      }
    >
      {children}
    </Modal>
  );
}
