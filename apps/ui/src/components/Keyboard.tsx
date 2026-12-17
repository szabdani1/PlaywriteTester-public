// Keyboard-only and touch runs: the badge, and how each mouse action was
// done by keyboard.
import type { InputMode, KeyboardAction } from '@pwt/shared';
import { ChevronRight, CircleCheck, CircleX, Hand, Keyboard } from 'lucide-react';
import { useState } from 'react';
import { Badge } from './ui.tsx';

// The badge on a run that didn't use the mouse; for keyboard-only runs, what
// each mouse action of the routine took by keyboard (Tab presses, then the key
// that did it).

/** How a run worked the page, when it wasn't the mouse. */
export function InputBadge({ input }: { input: InputMode | undefined }) {
  if (input === 'keyboard')
    return (
      <Badge tone="info" title="Ran with the keyboard only: Tab to each element, then Enter or Space; no mouse">
        <Keyboard size={11} /> Keyboard only
      </Badge>
    );
  if (input === 'touch')
    return (
      <Badge tone="info" title="Ran by touch: taps instead of clicks, no hover">
        <Hand size={11} /> Touch
      </Badge>
    );
  return null;
}

const ACTION_LABEL: Record<string, string> = {
  click: 'Click',
  'right-click': 'Right-click',
  fill: 'Fill',
  type: 'Type',
  clear: 'Clear',
  press: 'Press',
  check: 'Check',
  uncheck: 'Uncheck',
  select: 'Select',
  hover: 'Hover',
  upload: 'Upload',
};

/** The keys a keyboard user pressed for one action, e.g. "Tab ×8 · Enter". */
function keysOf(a: KeyboardAction): string {
  const parts: string[] = [];
  if (a.tabs) parts.push(`${a.backwards ? 'Shift+Tab' : 'Tab'}${a.tabs > 1 ? ` ×${a.tabs}` : ''}`);
  if (a.key) parts.push(a.key === 'type' ? 'typed' : a.key);
  return parts.join(' · ') || 'already focused';
}

export function KeyboardList({ actions, failed }: { actions: KeyboardAction[]; failed: boolean }) {
  const stuck = actions.find((a) => !a.ok);
  const [open, setOpen] = useState(!!stuck);
  const tabs = actions.reduce((n, a) => n + a.tabs, 0);
  if (actions.length === 0) return null;
  return (
    <div className={`keyboard-list${stuck ? ' keyboard-list--stuck' : ''}`}>
      <button type="button" className="keyboard-list__head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronRight size={14} className="keyboard-list__chevron" />
        <Keyboard size={14} className="faint" />
        <span className="grow">
          By keyboard <span className="faint">({actions.length} action{actions.length === 1 ? '' : 's'}, {tabs} Tab press{tabs === 1 ? '' : 'es'})</span>
        </span>
        {stuck ? <span className="keyboard-list__verdict">stuck</span> : !failed && <span className="keyboard-list__verdict keyboard-list__verdict--ok">all by keyboard</span>}
      </button>
      {open && (
        <ol className="keyboard-list__items">
          {actions.map((a, i) => (
            <li key={i} className={a.ok ? undefined : 'is-stuck'}>
              {a.ok ? <CircleCheck size={13} className="keyboard-list__icon" /> : <CircleX size={13} className="keyboard-list__icon" />}
              <span className="keyboard-list__action">{ACTION_LABEL[a.action] ?? a.action.charAt(0).toUpperCase() + a.action.slice(1)}</span>
              <code className="keyboard-list__target truncate" title={a.target}>
                {a.target}
              </code>
              <span className="keyboard-list__keys">{a.ok ? keysOf(a) : a.tabs ? `${keysOf(a)} · stuck` : 'stuck'}</span>
              {a.problem && <span className="keyboard-list__why">{a.problem}</span>}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
