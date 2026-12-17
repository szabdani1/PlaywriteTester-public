// Pieces shared by the Path views (storyboard, step-through, zoom viewer).
import type { PathEntry, PathStep } from '@pwt/shared';
import {
  CircleCheck,
  CircleX,
  Cog,
  Globe,
  Keyboard,
  ListFilter,
  MousePointerClick,
  SquareCheck,
  type LucideIcon,
} from 'lucide-react';
import { useParams } from 'react-router';
import { api } from '../../lib/api.ts';

/** One entry with its position in the whole path, for numbering and navigation. */
export interface Item {
  entry: PathEntry;
  step: PathStep;
  index: number;
}

export type Side = 'moment' | 'after';

/** Whether an entry has a "moment it acted" image (interactions, navigations). */
export const hasMoment = (entry: PathEntry) => entry.kind !== 'assertion' && !!entry.before;

export function sideLabel(entry: PathEntry, side: Side): string {
  if (side === 'moment') return entry.exact ? 'The exact moment it acted' : 'Just before';
  if (entry.kind === 'assertion') return entry.exact ? 'The exact moment the check passed' : 'When checked';
  return 'After, once the screen settled';
}

/** A frame with the click point and target element drawn on top (viewport coordinates → %). */
function Shot({
  runFile,
  viewport,
  point,
  box,
  size,
}: {
  /** Explicit pixel size; otherwise the shot fills its container's width. */
  size?: { width: number; height: number };
  runFile?: string;
  viewport: { width: number; height: number };
  point?: { x: number; y: number };
  box?: { x: number; y: number; width: number; height: number };
}) {
  const { id = '' } = useParams();
  const pct = (v: number, total: number) => `${(v / total) * 100}%`;
  return (
    <div className="shot" style={size ?? { aspectRatio: `${viewport.width} / ${viewport.height}` }}>
      {runFile ? (
        <img src={api.runFileUrl(id, runFile)} alt="" loading="lazy" draggable={false} />
      ) : (
        <div className="shot__empty">No screenshot</div>
      )}
      {box && (
        <div
          className="shot__box"
          style={{
            left: pct(box.x, viewport.width),
            top: pct(box.y, viewport.height),
            width: pct(box.width, viewport.width),
            height: pct(box.height, viewport.height),
          }}
        />
      )}
      {point && <div className="shot__point" style={{ left: pct(point.x, viewport.width), top: pct(point.y, viewport.height) }} />}
    </div>
  );
}

/** The image for one side of an entry, with the click overlay on the "moment" side. */
export function EntryShot({
  entry,
  side,
  viewport,
  size,
}: {
  entry: PathEntry;
  side: Side;
  viewport: { width: number; height: number };
  size?: { width: number; height: number };
}) {
  const moment = side === 'moment';
  return (
    <Shot
      size={size}
      runFile={moment ? entry.before : entry.after}
      viewport={viewport}
      point={moment && entry.kind === 'interaction' ? entry.point : undefined}
      box={moment && entry.kind === 'interaction' ? entry.box : undefined}
    />
  );
}

export function entryIcon(entry: PathEntry): LucideIcon {
  if (entry.kind === 'assertion') return entry.error ? CircleX : CircleCheck;
  if (entry.kind === 'navigation') return Globe;
  if (entry.kind === 'other') return Cog;
  const t = entry.title.toLowerCase();
  if (t.startsWith('fill') || t.startsWith('type') || t.startsWith('press')) return Keyboard;
  if (t.startsWith('select')) return ListFilter;
  if (t.startsWith('check') || t.startsWith('uncheck')) return SquareCheck;
  return MousePointerClick;
}

/** The new path when an action navigated somewhere, e.g. "/product/1". */
export function urlChange(entry: PathEntry): string | undefined {
  if (!entry.urlAfter || entry.urlAfter === entry.urlBefore) return undefined;
  try {
    const u = new URL(entry.urlAfter);
    return u.pathname + u.search;
  } catch {
    return entry.urlAfter;
  }
}

export function firstLine(text: string) {
  return text.split('\n')[0];
}
