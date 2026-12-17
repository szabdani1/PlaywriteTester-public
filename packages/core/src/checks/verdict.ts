// From runs to an answer: a test plan's verdict over its runs (failures, and the
// findings at their levels).
import type { CheckProblem, CheckRunItem, CheckStatus, RunInfo } from '@pwt/shared';

export interface Verdict {
  status: CheckStatus;
  problems: CheckProblem[];
}

/**
 * A test run's verdict over its routines: failed routines, and what the page
 * did unasked by level. `ended` says how running them ended.
 */
export function verdictOf(items: CheckRunItem[], runOf: (id: string) => RunInfo | undefined, ended: 'done' | 'cancelled' | 'error' = 'done'): Verdict {
  const problems: CheckProblem[] = [];
  for (const item of items) {
    const run = item.runId ? runOf(item.runId) : undefined;
    const base = {
      routineId: item.routineId,
      routineName: item.routineName,
      ...(run ? { runId: run.id } : {}),
      ...(run?.input ? { input: run.input } : {}),
      ...(item.variant ? { variant: item.variant.name } : {}),
    };
    if (item.status === 'failed' || item.status === 'error') {
      const failing = run?.devices.flatMap((d) => d.tests.filter((t) => t.status !== 'passed' && t.status !== 'skipped').map((t) => ({ d, t }))) ?? [];
      if (failing.length === 0) {
        problems.push({ ...base, severity: 'fail', kind: 'run', message: item.error ?? run?.error ?? `${item.routineName} ${item.status}` });
      }
      // The same failure on several devices is one problem.
      const grouped = new Map<string, CheckProblem>();
      for (const { d, t } of failing) {
        const message = firstLine(t.error) ?? (t.status === 'interrupted' ? 'interrupted' : t.status === 'timedOut' ? 'timed out' : 'failed');
        const step = t.steps.find((s) => s.status === 'failed' && !t.steps.some((c) => c.depth > s.depth && c.status === 'failed'));
        const key = `${message}\n${step?.title ?? ''}`;
        const existing = grouped.get(key);
        if (existing) existing.devices!.push(d.device.name);
        else grouped.set(key, { ...base, severity: 'fail', kind: 'run', message, devices: [d.device.name], ...(step ? { detail: `step: ${step.title}` } : {}) });
      }
      problems.push(...grouped.values());
    }
    if (!run) continue;
    const findings = new Map<string, CheckProblem>();
    for (const d of run.devices) {
      for (const t of d.tests) {
        for (const f of t.invariants ?? []) {
          const key = `${f.kind}\n${f.message}\n${f.detail ?? ''}`;
          const existing = findings.get(key);
          if (existing) {
            existing.count = (existing.count ?? 0) + f.count;
            if (!existing.devices!.includes(d.device.name)) existing.devices!.push(d.device.name);
            continue;
          }
          const detail = [f.url && `on ${f.url}`, f.detail].filter(Boolean).join(' · ');
          findings.set(key, { ...base, severity: f.level, kind: f.kind, message: f.message, count: f.count, devices: [d.device.name], ...(detail ? { detail } : {}) });
        }
      }
    }
    problems.push(...findings.values());
  }
  problems.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'fail' ? -1 : 1));

  let status: CheckStatus;
  if (ended === 'cancelled') status = 'cancelled';
  else if (ended === 'error' && !problems.length) status = 'error';
  else if (problems.some((p) => p.severity === 'fail')) status = 'failed';
  else if (problems.length) status = 'warning';
  else status = 'passed';
  return { status, problems };
}

function firstLine(text: string | undefined): string | undefined {
  const line = text?.split('\n').find((l) => l.trim())?.trim();
  return line && line.length > 300 ? `${line.slice(0, 299)}…` : line;
}
