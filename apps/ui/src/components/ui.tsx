// The basic pieces every page uses: buttons, badges, panels, headers, fields.
import { LoaderCircle, type LucideIcon } from 'lucide-react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import type { Tone } from '../lib/format.ts';

const cx = (...parts: (string | false | undefined | null)[]) => parts.filter(Boolean).join(' ');

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'sm' | 'md';
  icon?: LucideIcon;
  loading?: boolean;
}

export function Button({ variant = 'secondary', size = 'md', icon: Icon, loading, children, className, ...rest }: ButtonProps) {
  const iconSize = size === 'sm' ? 13 : 15;
  return (
    <button
      className={cx('btn', `btn--${variant}`, size === 'sm' && 'btn--sm', !children && 'btn--icon', className)}
      disabled={rest.disabled || loading}
      {...rest}
    >
      {loading ? <LoaderCircle size={iconSize} className="spin" /> : Icon && <Icon size={iconSize} />}
      {children}
    </button>
  );
}

export function Badge({ tone = 'neutral', children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  return (
    <span className={`badge tone-${tone}`} title={title}>
      {children}
    </span>
  );
}

export function StatusDot({ tone, pulse }: { tone: Tone; pulse?: boolean }) {
  return <span className={cx('dot', `tone-${tone}`, pulse && 'dot--pulse')} />;
}

export function Panel({
  title,
  actions,
  children,
  padded = true,
  className,
}: {
  title?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  padded?: boolean;
  className?: string;
}) {
  return (
    <section className={cx('panel', className)}>
      {(title || actions) && (
        <header className="panel__head">
          <div className="panel__title grow">{title}</div>
          {actions}
        </header>
      )}
      {padded ? <div className="panel__body">{children}</div> : children}
    </section>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="page-header">
      <div className="grow">
        <h1 className="page-header__title">{title}</h1>
        {subtitle && <p className="page-header__sub">{subtitle}</p>}
      </div>
      {actions && <div className="row">{actions}</div>}
    </header>
  );
}

export function EmptyState({
  icon: Icon,
  title,
  children,
  action,
}: {
  icon: LucideIcon;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="empty">
      <div className="empty__icon">
        <Icon size={22} />
      </div>
      <div className="empty__title">{title}</div>
      {children && <div className="empty__body">{children}</div>}
      {action && <div style={{ marginTop: 6 }}>{action}</div>}
    </div>
  );
}

export function Callout({ tone = 'info', icon: Icon, children }: { tone?: Tone; icon: LucideIcon; children: ReactNode }) {
  return (
    <div className={`callout tone-${tone}`}>
      <Icon size={16} />
      <div className="grow">{children}</div>
    </div>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field__label">{label}</span>
      {children}
    </label>
  );
}

export { cx };
