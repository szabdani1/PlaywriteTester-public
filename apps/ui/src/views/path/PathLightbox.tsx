// The Path's moment and result pictures, large, with keyboard navigation.
import type { RunPath } from '@pwt/shared';
import { ChevronLeft, ChevronRight, Minus, Plus, Scan, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { Button, cx } from '../../components/ui.tsx';
import { followPointer } from '../../lib/pointer.ts';
import { EntryShot, entryIcon, hasMoment, sideLabel, urlChange, type Item, type Side } from './parts.tsx';

const MAX_SCALE = 4;

interface View {
  scale: number;
  x: number;
  y: number;
}

/**
 * Full-screen zoom viewer for path images: scroll to zoom at the cursor, drag to
 * pan, double-click for 1:1, ←/→ to move through the actions, T to switch
 * between the moment it acted and the result.
 */
export function PathLightbox({
  path,
  items,
  index,
  side,
  onNavigate,
  onClose,
}: {
  path: RunPath;
  items: Item[];
  index: number;
  side: Side;
  onNavigate: (index: number, side: Side) => void;
  onClose: () => void;
}) {
  const item = items[index]!;
  const { entry } = item;
  const { width: vw, height: vh } = path.viewport;
  const canMoment = hasMoment(entry);
  const showing: Side = canMoment ? side : 'after';
  const stageRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>({ scale: 1, x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const fitScale = useRef(1);

  const fit = useCallback(() => {
    const el = stageRef.current;
    if (!el) return;
    const s = Math.min((el.clientWidth - 48) / vw, (el.clientHeight - 48) / vh);
    fitScale.current = s;
    setView({ scale: s, x: (el.clientWidth - vw * s) / 2, y: (el.clientHeight - vh * s) / 2 });
  }, [vw, vh]);

  /** Zooms by `factor`, keeping the point (cx, cy) of the stage where it is. */
  const zoomAt = useCallback((factor: number, cx?: number, cy?: number) => {
    const el = stageRef.current;
    if (!el) return;
    const px = cx ?? el.clientWidth / 2;
    const py = cy ?? el.clientHeight / 2;
    setView((v) => {
      const scale = Math.min(MAX_SCALE, Math.max(fitScale.current * 0.5, v.scale * factor));
      const k = scale / v.scale;
      return { scale, x: px - (px - v.x) * k, y: py - (py - v.y) * k };
    });
  }, []);

  const actualSize = useCallback(
    (cx?: number, cy?: number) => setView((v) => {
      const el = stageRef.current!;
      const px = cx ?? el.clientWidth / 2;
      const py = cy ?? el.clientHeight / 2;
      const k = 1 / v.scale;
      return { scale: 1, x: px - (px - v.x) * k, y: py - (py - v.y) * k };
    }),
    [],
  );

  // Fit when opened and when moving to another action; switching sides keeps the zoom.
  useLayoutEffect(fit, [fit, index]);
  useEffect(() => {
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [fit]);

  const go = useCallback(
    (to: number) => {
      const next = items[to];
      if (next) onNavigate(to, hasMoment(next.entry) ? 'moment' : 'after');
    },
    [items, onNavigate],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const keys: Record<string, () => void> = {
        Escape: onClose,
        ArrowLeft: () => go(index - 1),
        ArrowRight: () => go(index + 1),
        t: () => canMoment && onNavigate(index, showing === 'moment' ? 'after' : 'moment'),
        '+': () => zoomAt(1.25),
        '=': () => zoomAt(1.25),
        '-': () => zoomAt(0.8),
        '0': fit,
        '1': () => actualSize(),
      };
      const action = keys[e.key];
      if (!action) return;
      e.preventDefault();
      e.stopPropagation();
      action();
    };
    // Capture phase so the step-through's own arrow keys don't also fire.
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [index, showing, canMoment, go, onClose, onNavigate, zoomAt, fit, actualSize]);

  // Wheel zoom needs a non-passive listener.
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - rect.left, e.clientY - rect.top);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomAt]);

  const Icon = entryIcon(entry);
  const opened = urlChange(entry);
  const canvasStyle = {
    width: vw,
    height: vh,
    transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
    '--zoom': view.scale,
  } as CSSProperties;

  return (
    <div className="lightbox" role="dialog" aria-modal="true" aria-label="Zoomed screenshot">
      <header className="lightbox__bar">
        <div className="lightbox__title">
          <span className="faint">{item.step.title} ›</span>
          <Icon size={15} />
          <strong>{entry.title}</strong>
          {entry.target && <code className="truncate">{entry.target}</code>}
          {opened && <span className="board-card__url">→ {opened}</span>}
        </div>
        {canMoment ? (
          <div className="segmented segmented--small" role="tablist">
            {(['moment', 'after'] as const).map((s) => (
              <button key={s} role="tab" aria-selected={showing === s} onClick={() => onNavigate(index, s)}>
                {sideLabel(entry, s)}
              </button>
            ))}
          </div>
        ) : (
          <span className="faint" style={{ fontSize: 'var(--text-sm)' }}>
            {sideLabel(entry, 'after')}
          </span>
        )}
        <div className="row" style={{ gap: 2 }}>
          <Button variant="ghost" size="sm" icon={Minus} onClick={() => zoomAt(0.8)} aria-label="Zoom out" />
          <button className="lightbox__pct" onClick={() => actualSize()} title="Actual size (1)">
            {Math.round(view.scale * 100)}%
          </button>
          <Button variant="ghost" size="sm" icon={Plus} onClick={() => zoomAt(1.25)} aria-label="Zoom in" />
          <Button variant="ghost" size="sm" icon={Scan} onClick={fit} title="Fit (0)" aria-label="Fit" />
        </div>
        <div className="row" style={{ gap: 2 }}>
          <Button variant="ghost" size="sm" icon={ChevronLeft} onClick={() => go(index - 1)} disabled={index === 0} aria-label="Previous action" />
          <span className="faint mono" style={{ fontSize: 'var(--text-sm)' }}>
            {index + 1}/{items.length}
          </span>
          <Button
            variant="ghost"
            size="sm"
            icon={ChevronRight}
            onClick={() => go(index + 1)}
            disabled={index === items.length - 1}
            aria-label="Next action"
          />
        </div>
        <Button variant="ghost" icon={X} onClick={onClose} aria-label="Close" />
      </header>

      <div
        ref={stageRef}
        className={cx('lightbox__stage', dragging && 'lightbox__stage--dragging')}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          const start = { px: e.clientX, py: e.clientY, x: view.x, y: view.y };
          e.currentTarget.setPointerCapture(e.pointerId);
          setDragging(true);
          followPointer(
            (ev) => setView((v) => ({ ...v, x: start.x + ev.clientX - start.px, y: start.y + ev.clientY - start.py })),
            () => setDragging(false),
          );
        }}
        onDoubleClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          if (Math.abs(view.scale - 1) < 0.01) fit();
          else actualSize(e.clientX - rect.left, e.clientY - rect.top);
        }}
      >
        <div className="lightbox__canvas" style={canvasStyle}>
          <EntryShot entry={entry} side={showing} viewport={path.viewport} size={{ width: vw, height: vh }} />
        </div>
      </div>

      <footer className="lightbox__hint">
        Scroll to zoom · drag to pan · double-click for 100% · ←/→ previous/next action
        {canMoment && ' · T switch moment/after'} · Esc to close
      </footer>
    </div>
  );
}
