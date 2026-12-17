// An Android run's path, from the device's own pictures: the same shape as a
// web run's (path.ts, from its trace), so the same pages draw it (Storyboard,
// Step through, the lightbox). Each step's "before" is the screen after the
// step before it, its "after" the screen right after it (the keyboard and
// Android's bars in them); where a real tap landed, and the element's box, are
// marked. Points, boxes and the viewport are the screen's pixels.
import { readFileSync } from 'node:fs';
import type { DeviceStep, PathEntry, PathEntryKind, PathStep, RunPath } from '@pwt/shared';

const VERB: Record<DeviceStep['action'], string> = {
  checkpoint: 'Checkpoint',
  goto: 'Go to',
  click: 'Tap',
  hover: 'Hover',
  drag: 'Drag',
  upload: 'Upload',
  fill: 'Type',
  press: 'Press',
  select: 'Choose',
  check: 'Tick',
  expect: 'Check',
  goBack: 'Back',
  reload: 'Reload',
  swipe: 'Swipe',
};

function kindOf(action: DeviceStep['action']): PathEntryKind {
  if (action === 'expect') return 'assertion';
  if (action === 'goto' || action === 'goBack' || action === 'reload') return 'navigation';
  return 'interaction';
}

/** `file`: a file of the run (by its path in the run's folder), to read the screen's size from a picture. */
export function devicePath(steps: DeviceStep[], file: (rel: string) => string): RunPath {
  const start = steps[0]?.startedAt ?? 0;
  const entries: (PathEntry & { checkpoint: string })[] = steps.map((s, i) => {
    const kind = kindOf(s.action);
    const quoted = s.detail && (s.action === 'fill' || s.action === 'select' || s.action === 'press' || s.action === 'expect') ? ` "${s.detail}"` : '';
    return {
      id: `android-${i}`,
      checkpoint: s.checkpoint,
      kind,
      title: `${s.title.startsWith('Double tap') ? 'Double tap' : VERB[s.action]}${quoted}`,
      ...(s.target ? { target: s.target } : {}),
      ...(kind === 'assertion' && s.detail ? { detail: s.detail } : {}),
      ...(s.action === 'goto' && s.detail ? { urlAfter: s.detail } : {}),
      startMs: s.startedAt - start,
      durationMs: Math.max(0, s.at - s.startedAt),
      ...(s.error ? { error: s.error } : {}),
      ...(s.point ? { point: s.point } : {}),
      ...(s.box ? { box: s.box } : {}),
      ...(i > 0 ? { before: steps[i - 1]!.picture } : {}),
      after: s.picture,
      exact: true,
    };
  });

  const groups: PathStep[] = [];
  for (const { checkpoint, ...e } of entries) {
    const last = groups.at(-1);
    if (last?.title === checkpoint) {
      last.entries.push(e);
      continue;
    }
    groups.push({ id: `cp-${groups.length}`, title: checkpoint, depth: 0, status: 'passed', startMs: e.startMs, durationMs: 0, entries: [e] });
  }
  for (const g of groups) {
    const lastEntry = g.entries.at(-1)!;
    g.durationMs = lastEntry.startMs + lastEntry.durationMs - g.startMs;
    if (g.entries.some((e) => e.error)) g.status = 'failed';
  }
  return {
    viewport: pictureSize(steps[0] ? file(steps[0].picture) : undefined),
    steps: groups,
    durationMs: steps.length ? steps.at(-1)!.at - start : 0,
  };
}

/** A PNG's size, from its header (the device's screen as it was turned); a phone's when it can't be read. */
function pictureSize(png: string | undefined): { width: number; height: number } {
  try {
    const head = readFileSync(png!).subarray(0, 24);
    return { width: head.readUInt32BE(16), height: head.readUInt32BE(20) };
  } catch {
    return { width: 1080, height: 2400 };
  }
}
