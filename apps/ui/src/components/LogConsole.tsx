// The daemon's log at the bottom of the app.
import type { LogEntry } from '@pwt/shared';
import { ChevronDown, ChevronUp, Terminal, Trash2 } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api } from '../lib/api.ts';
import { clockTime, sourceColor } from '../lib/format.ts';
import { followPointer } from '../lib/pointer.ts';
import { loadJsonPref, saveJsonPref } from '../lib/prefs.ts';
import { logStore, useStore } from '../lib/store.ts';
import { Badge, Button, cx } from './ui.tsx';

const HEIGHT_KEY = 'pwt.console.height';
const OPEN_KEY = 'pwt.console.open';


/** Bottom panel with every log line: daemon, services, browsers. */
export function LogConsole() {
  const logs = useStore(logStore);
  // Open by default with all pages; testers open it when they want it.
  const [open, setOpen] = useState(() => loadJsonPref(OPEN_KEY, false));
  const [height, setHeight] = useState(() => loadJsonPref(HEIGHT_KEY, 220));
  const [source, setSource] = useState('all');
  const [level, setLevel] = useState<'all' | 'problems'>('all');

  const sources = useMemo(() => [...new Set(logs.map((l) => l.source))].sort(), [logs]);
  const visible = useMemo(
    () =>
      logs.filter(
        (l) =>
          (source === 'all' || l.source === source || l.source.startsWith(`${source}:`)) &&
          (level === 'all' || l.level === 'warn' || l.level === 'error'),
      ),
    [logs, source, level],
  );
  const errors = useMemo(() => logs.filter((l) => l.level === 'error').length, [logs]);

  useEffect(() => saveJsonPref(OPEN_KEY, open), [open]);
  useEffect(() => saveJsonPref(HEIGHT_KEY, height), [height]);

  return (
    <section className={cx('console', !open && 'console--collapsed')}>
      {open && <ResizeHandle height={height} onResize={setHeight} />}
      <header className="console__head">
        <Button variant="ghost" size="sm" icon={open ? ChevronDown : ChevronUp} onClick={() => setOpen(!open)} aria-label="Toggle console" />
        <Terminal size={14} className="faint" />
        <strong style={{ fontSize: 'var(--text-sm)' }}>Console</strong>
        {errors > 0 && <Badge tone="err">{errors} error{errors > 1 ? 's' : ''}</Badge>}
        <div className="grow" />
        {open && (
          <>
            <select className="select select--sm" value={source} onChange={(e) => setSource(e.target.value)}>
              <option value="all">All sources</option>
              {sources.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
            <select className="select select--sm" value={level} onChange={(e) => setLevel(e.target.value as 'all' | 'problems')}>
              <option value="all">All levels</option>
              <option value="problems">Warnings & errors</option>
            </select>
            <Button
              variant="ghost"
              size="sm"
              icon={Trash2}
              title="Clear console"
              onClick={() => {
                logStore.set([]);
                void api.clearLogs();
              }}
            />
          </>
        )}
      </header>
      {open && <LogLines entries={visible} height={height} />}
    </section>
  );
}

function LogLines({ entries, height }: { entries: LogEntry[]; height: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  useLayoutEffect(() => {
    if (stick.current && ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [entries]);

  // Rendering is capped; the store keeps more for filtering.
  const shown = entries.length > 1500 ? entries.slice(-1500) : entries;

  return (
    <div
      ref={ref}
      className="console__body"
      style={{ height }}
      onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      }}
    >
      {shown.length === 0 && <div className="faint" style={{ padding: '4px 12px' }}>No output yet.</div>}
      {shown.map((l) => (
        <div key={l.id} className={`log-line log-line--${l.level}`}>
          <span className="log-line__time">{clockTime(l.ts)}</span>
          <span className="log-line__src" style={{ color: sourceColor(l.source) }} title={l.source}>
            {l.source}
          </span>
          <span className="log-line__text">{l.text}</span>
        </div>
      ))}
    </div>
  );
}

function ResizeHandle({ height, onResize }: { height: number; onResize: (h: number) => void }) {
  const [dragging, setDragging] = useState(false);
  return (
    <div
      className={cx('console__resize', dragging && 'dragging')}
      onPointerDown={(e) => {
        const startY = e.clientY;
        const startH = height;
        setDragging(true);
        followPointer(
          (ev) => onResize(Math.max(80, Math.min(window.innerHeight * 0.75, startH + (startY - ev.clientY)))),
          () => setDragging(false),
        );
      }}
    />
  );
}
