// Formatting: statuses as tones and labels, times, sizes, names.
import type { CheckRunInfo, EnvStatus, RunInfo, RunStatus, TestStatus } from '@pwt/shared';

export type Tone = 'ok' | 'warn' | 'err' | 'info' | 'neutral' | 'accent';

export function envTone(status: EnvStatus): { tone: Tone; pulse: boolean; label: string } {
  switch (status) {
    case 'idle':
      return { tone: 'neutral', pulse: false, label: 'Idle' };
    case 'starting':
      return { tone: 'info', pulse: true, label: 'Starting' };
    case 'running':
      return { tone: 'ok', pulse: false, label: 'Running' };
    case 'degraded':
      return { tone: 'warn', pulse: false, label: 'Degraded' };
    case 'stopping':
      return { tone: 'warn', pulse: true, label: 'Stopping' };
    case 'failed':
      return { tone: 'err', pulse: false, label: 'Failed' };
  }
}

export function clockTime(ts: number): string {
  const d = new Date(ts);
  return `${d.toLocaleTimeString([], { hour12: false })}.${String(d.getMilliseconds()).padStart(3, '0')}`;
}

export function duration(ms?: number): string {
  if (ms === undefined) return '';
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(2)} s`;
}

/** A longer time, rounded to the second: "35 s", "4 min 5 s". */
export function timeSpan(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ''}`;
}

/** Stable color per log source so services are easy to tell apart. */
export function sourceColor(source: string): string {
  let h = 0;
  for (const c of source) h = (h * 31 + c.charCodeAt(0)) % 360;
  return `hsl(${h} 60% 62%)`;
}

export function runTone(status: RunStatus): { tone: Tone; pulse: boolean; label: string } {
  switch (status) {
    case 'running':
      return { tone: 'info', pulse: true, label: 'Running' };
    case 'passed':
      return { tone: 'ok', pulse: false, label: 'Passed' };
    case 'failed':
      return { tone: 'err', pulse: false, label: 'Failed' };
    case 'cancelled':
      return { tone: 'neutral', pulse: false, label: 'Cancelled' };
    case 'error':
      return { tone: 'err', pulse: false, label: 'Error' };
  }
}

export function testTone(status: TestStatus): { tone: Tone; pulse: boolean; label: string } {
  switch (status) {
    case 'pending':
      return { tone: 'neutral', pulse: false, label: 'Waiting' };
    case 'running':
      return { tone: 'info', pulse: true, label: 'Running' };
    case 'passed':
      return { tone: 'ok', pulse: false, label: 'Passed' };
    case 'skipped':
      return { tone: 'neutral', pulse: false, label: 'Skipped' };
    case 'timedOut':
      return { tone: 'err', pulse: false, label: 'Timed out' };
    case 'interrupted':
      return { tone: 'warn', pulse: false, label: 'Interrupted' };
    case 'failed':
      return { tone: 'err', pulse: false, label: 'Failed' };
  }
}

export function relativeTime(ts: number): string {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(ts).toLocaleDateString();
}

/** An id from a name: "Weekend sale (EU)" → "weekend-sale-eu"; accents dropped. */
export function slugify(name: string, max = 60): string {
  return name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max);
}

/** Where a test run is: how many of its runs are done, the one running now and what it's doing, and about how long is left. */
export function testRunProgress(record: CheckRunInfo, runOf: (id: string) => RunInfo | undefined, now: number) {
  const total = record.items.length;
  const done = record.items.filter((i) => !['pending', 'running', 'resetting'].includes(i.status)).length;
  const active = record.items.filter((i) => i.status === 'running' || i.status === 'resetting');
  const current = active[0];
  const run = current?.runId ? runOf(current.runId) : undefined;
  let doing: string | undefined;
  if (record.status === 'waiting') doing = 'waiting for another test plan to finish';
  else if (current?.status === 'resetting') doing = 'resetting the data';
  else if (run) {
    doing = run.devices
      .map((d) => {
        const step = d.tests.flatMap((t) => t.steps).findLast((s) => s.status === 'running' && s.depth === 0);
        const what = d.waiting
          ? `${d.waiting.text}, ready in ${Math.max(0, Math.ceil((d.waiting.until - now) / 1000))} s`
          : step
            ? `step “${step.title}”`
            : d.tests.length
              ? 'finishing'
              : 'opening the browser';
        return `${d.device.name}: ${what}`;
      })
      .join(' · ');
  }
  // About how long is left: at the pace so far (runs go side by side).
  const elapsed = now - (record.startedAt ?? record.createdAt);
  const left = done > 0 ? Math.max(0, ((total - done) * elapsed) / done) : undefined;
  return { total, done, current, running: active.length, doing, elapsed, left };
}
