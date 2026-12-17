// Rebuilds the visual "path" of a test from its Playwright trace.zip: which
// checkpoint did what, where it clicked, and what the screen looked like
// before and after. Frames come from the trace's screencast; click points and
// element boxes from its input events.
//
// The trace format is internal to Playwright (this targets version 10, the one
// shipped with 1.64). Everything is read defensively: unknown or missing
// fields only mean fewer details, never a crash.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { PathEntry, PathEntryKind, PathStep, RunPath } from '@pwt/shared';
import { strFromU8, unzipSync } from 'fflate';

const INTERACTIONS = new Set([
  'click',
  'dblclick',
  'tap',
  'fill',
  'press',
  'type',
  'selectOption',
  'check',
  'uncheck',
  'hover',
  'setInputFiles',
  'dragAndDrop',
  'selectText',
  'mouseClick',
  'mouseWheel',
  'keyboardPress',
  'keyboardType',
  'keyboardInsertText',
]);
const NAVIGATIONS = new Set(['goto', 'goBack', 'goForward', 'reload']);
/** Request routing (network overrides, page.route handlers) is plumbing, not a step on the path. */
const ROUTING = new Set(['Route', 'WebSocketRoute']);

const ANSI = /\x1b\[[0-9;]*m/g;

// Loosely typed: these are Playwright's internal trace events.
type TraceEvent = Record<string, any>;

interface TestNode {
  callId: string;
  parentId?: string;
  method: string;
  title: string;
  params: Record<string, unknown>;
  start: number;
  end?: number;
  error?: string;
  /**
   * True when the call came from PlaywriteTester code (fixture, flow runner) rather than
   * the routine itself. Its visual actions are kept (a recorded flow's clicks, the
   * auto-reveal of a menu); its plumbing (visibility checks, evaluations) is dropped.
   */
  fromInstrumentation: boolean;
}

const INSTRUMENTATION = /[\\/]packages[\\/](routine|shared)[\\/]/;

/**
 * All timing below is wall-clock ms. Frames are ordered by when they were
 * painted (frameSwapWallTime), not when they arrived: arrival lags by a frame
 * or two, which would show the page from just before it loaded or scrolled.
 */
interface Frame {
  pageId: string;
  file: string;
  wall: number;
}

interface Snapshot {
  wall: number;
  frameUrl?: string;
  pageId?: string;
}

/**
 * @param zipFile  the test's trace.zip
 * @param outDir   where the used frames are written
 * @param relDir   how outDir is addressed relative to the run folder (for URLs)
 */
export function buildRunPath(zipFile: string, outDir: string, relDir: string): RunPath {
  const files = unzipSync(readFileSync(zipFile));
  const lines = (name: string): TraceEvent[] =>
    strFromU8(files[name]!)
      .split('\n')
      .filter(Boolean)
      .flatMap((l) => {
        try {
          return [JSON.parse(l)];
        } catch {
          return [];
        }
      });

  // ── library traces: action details, click points, DOM snapshot timing, frames ──
  const libBefore = new Map<string, TraceEvent>();
  const inputs = new Map<string, TraceEvent>();
  const snapshots = new Map<string, { before?: Snapshot; action?: Snapshot; after?: Snapshot }>();
  const frames: Frame[] = [];
  let viewport = { width: 1280, height: 720 };
  /** wall - monotonic; trace times are monotonic ms, shared by all trace files of a test. */
  let wallOffset: number | undefined;

  for (const name of Object.keys(files).filter((n) => n.endsWith('.trace') && n !== 'test.trace')) {
    for (const e of lines(name)) {
      switch (e.type) {
        case 'context-options':
          if (e.options?.viewport) viewport = e.options.viewport;
          if (wallOffset === undefined && e.wallTime && e.monotonicTime !== undefined) wallOffset = e.wallTime - e.monotonicTime;
          break;
        case 'before':
          libBefore.set(e.callId, e);
          break;
        case 'input':
          inputs.set(e.callId, e);
          break;
        case 'frame-snapshot': {
          const s = e.snapshot;
          if (!s?.isMainFrame || !s.callId || !['before', 'action', 'after'].includes(s.phase)) break;
          const entry = snapshots.get(s.callId) ?? {};
          entry[s.phase as 'before' | 'action' | 'after'] = { wall: s.wallTime, frameUrl: s.frameUrl, pageId: s.pageId };
          snapshots.set(s.callId, entry);
          break;
        }
        case 'screencast-frame': {
          const file = e.file ?? (e.sha1 ? `resources/${e.sha1}` : undefined);
          if (file && files[file]) frames.push({ pageId: e.pageId, file, wall: e.frameSwapWallTime ?? e.timestamp + (wallOffset ?? 0) });
          break;
        }
      }
    }
  }
  frames.sort((a, b) => a.wall - b.wall);
  const toWall = (monotonic: number) => monotonic + (wallOffset ?? 0);
  const mainPage = frames[0]?.pageId;

  // ── test runner trace: the step tree with readable titles ──
  const nodes = new Map<string, TestNode>();
  if (files['test.trace']) {
    for (const e of lines('test.trace')) {
      if (e.type === 'before') {
        nodes.set(e.callId, {
          callId: e.callId,
          parentId: e.parentId,
          method: e.method,
          title: e.title ?? e.method,
          params: e.params ?? {},
          start: e.startTime,
          fromInstrumentation: Array.isArray(e.stack) && e.stack.some((f: { file?: string }) => INSTRUMENTATION.test(f.file ?? '')),
        });
      } else if (e.type === 'after') {
        const n = nodes.get(e.callId);
        if (n) {
          n.end = e.endTime;
          if (e.error?.message) n.error = String(e.error.message).replace(ANSI, '').trim();
        }
      }
    }
  }
  const ordered = [...nodes.values()].sort((a, b) => a.start - b.start);

  /**
   * The step an action belongs to: its parent test.step, or the test body when
   * it has no parent. Actions inside hooks, fixtures, assertions or other actions
   * are Playwright/fixture internals and are left out (null).
   */
  const stepOf = (node: TestNode): TestNode | 'body' | null => {
    const parent = node.parentId ? nodes.get(node.parentId) : undefined;
    if (!parent) return 'body';
    return parent.method === 'test.step' ? parent : null;
  };

  const stepDepth = (step: TestNode) => {
    let depth = 0;
    for (let p = step.parentId ? nodes.get(step.parentId) : undefined; p; p = p.parentId ? nodes.get(p.parentId) : undefined) {
      if (p.method === 'test.step') depth++;
    }
    return depth;
  };

  const kindOf = (node: TestNode): PathEntryKind => {
    if (node.method === 'expect') return 'assertion';
    const method = libBefore.get(node.callId)?.method as string | undefined;
    if (method && INTERACTIONS.has(method)) return 'interaction';
    if (method && NAVIGATIONS.has(method)) return 'navigation';
    return 'other';
  };

  // Which nodes become entries, and where they belong.
  const items = ordered
    .filter(
      (n) =>
        (n.method === 'pw:api' || n.method === 'expect') &&
        !(n.fromInstrumentation && kindOf(n) === 'other') &&
        !ROUTING.has(libBefore.get(n.callId)?.class),
    )
    .map((node) => ({ node, step: stepOf(node), kind: kindOf(node) }))
    .filter((x): x is { node: TestNode; step: TestNode | 'body'; kind: PathEntryKind } => x.step !== null);

  const steps = ordered.filter((n) => n.method === 'test.step');
  if (steps.length === 0 && items.length === 0) return { viewport, steps: [], durationMs: 0 };
  const t0 = Math.min(...[...steps, ...items.map((i) => i.node)].map((n) => n.start));
  const testEnd = Math.max(...ordered.map((n) => n.end ?? n.start));
  const testEndWall = Math.max(toWall(testEnd), frames.at(-1)?.wall ?? 0);

  // ── frames ──
  mkdirSync(outDir, { recursive: true });
  const written = new Map<string, string>();
  /** The last frame painted at or before a wall-clock moment, copied out of the zip. */
  const frameAt = (wall: number, pageId = mainPage): string | undefined => {
    let found: Frame | undefined;
    for (const f of frames) {
      if (f.wall > wall) break;
      if (!pageId || f.pageId === pageId) found = f;
    }
    if (!found) return undefined;
    let rel = written.get(found.file);
    if (!rel) {
      const name = `frame-${written.size + 1}.jpeg`;
      writeFileSync(path.join(outDir, name), files[found.file]!);
      rel = `${relDir}/${name}`;
      written.set(found.file, rel);
    }
    return rel;
  };

  /**
   * The moment an entry actually acted: for clicks/fills the input snapshot
   * (after waiting for the element and scrolling it into view), otherwise its start.
   */
  const actedAt = (node: TestNode) => {
    const snap = snapshots.get(node.callId);
    return snap?.action?.wall ?? snap?.before?.wall ?? toWall(libBefore.get(node.callId)?.startTime ?? node.start);
  };
  const endedAt = (node: TestNode) => snapshots.get(node.callId)?.after?.wall ?? toWall(node.end ?? node.start);

  // After = how the screen looked once things settled: right when the next
  // interaction or navigation acted (not when it started waiting for its element).
  const visible = items.filter((i) => i.kind === 'interaction' || i.kind === 'navigation');
  const settledAt = (node: TestNode) => {
    const next = visible.find((v) => v.node.start > node.start);
    return Math.max(next ? actedAt(next.node) : testEndWall, endedAt(node));
  };

  const toEntry = ({ node, kind }: (typeof items)[number]): PathEntry => {
    const lib = libBefore.get(node.callId);
    const snap = snapshots.get(node.callId);
    const input = inputs.get(node.callId);
    const pageId = snap?.action?.pageId ?? snap?.before?.pageId ?? mainPage;

    let detail: string | undefined;
    if (typeof node.params.expected === 'string') detail = node.params.expected;
    if (Array.isArray(lib?.params?.options)) {
      detail = lib.params.options.map((o: Record<string, string>) => o.valueOrLabel ?? o.value ?? o.label).join(', ');
    }

    return {
      id: node.callId,
      kind,
      title: node.title,
      target: typeof node.params.locator === 'string' ? node.params.locator : undefined,
      detail,
      startMs: Math.round(node.start - t0),
      durationMs: Math.round((node.end ?? node.start) - node.start),
      error: node.error,
      point: input?.point,
      box: input?.box,
      urlBefore: snap?.before?.frameUrl ?? snap?.action?.frameUrl,
      urlAfter: snap?.after?.frameUrl,
      // The screen recording drops frames (gaps up to ~100 ms), so this frame can
      // predate a load or scroll; the run manager swaps in exact DOM snapshots.
      before: kind === 'assertion' ? undefined : frameAt(actedAt(node), pageId),
      after: frameAt(kind === 'assertion' ? endedAt(node) : settledAt(node), pageId),
    };
  };

  const pathSteps: PathStep[] = steps.map((s) => ({
    id: s.callId,
    title: s.title,
    depth: stepDepth(s),
    status: s.error ? 'failed' : 'passed',
    startMs: Math.round(s.start - t0),
    durationMs: Math.round((s.end ?? s.start) - s.start),
    entries: items.filter((i) => i.step === s).map(toEntry),
  }));

  const loose = items.filter((i) => i.step === 'body');
  if (loose.length) {
    pathSteps.unshift({
      id: 'body',
      title: 'Test body (outside steps)',
      depth: 0,
      status: loose.some((i) => i.node.error) ? 'failed' : 'passed',
      startMs: Math.round(loose[0]!.node.start - t0),
      durationMs: 0,
      entries: loose.map(toEntry),
    });
    pathSteps.sort((a, b) => a.startMs - b.startMs);
  }

  return { viewport, steps: pathSteps, durationMs: Math.round(testEnd - t0) };
}
