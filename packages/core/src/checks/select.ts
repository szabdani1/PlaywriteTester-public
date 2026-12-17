// Which routines a test plan runs, in which order, and how.
import { testerPasses, type CheckConfig, type CheckRunInfo, type CheckSelection } from '@pwt/shared';
import type { Workspace } from '../config/workspace.ts';

export interface Selection {
  selection: CheckSelection[];
  /** Ids in the test plan that match no routine (archived or renamed). */
  unknown: string[];
}

/**
 * The ways a test plan runs its routines: clicks on mouse sizes and taps on touch
 * sizes, the keyboard on all of them, or both; one size at a time, so runs go
 * one after another in a fixed order (never two browsers racing).
 */
export function passesOf(check: Pick<CheckConfig, 'devices' | 'by'>, hasTouch: (deviceId: string) => boolean = () => false, emulator: (deviceId: string) => boolean = () => false): CheckRunInfo['passes'] {
  return testerPasses(check.by, check.devices, hasTouch, emulator).flatMap((pass) => pass.devices.map((d) => ({ input: pass.input, devices: [d] })));
}

/** The test plan's routines in order (alone, or `{ routine, reset }` with a reset of its own); one picked twice runs once, where it's first picked. */
export function selectRoutines(ws: Workspace, check: Pick<CheckConfig, 'routines'>): Selection {
  const byId = new Map(ws.routines.map((r) => [r.id, r]));
  const out = new Map<string, CheckSelection>();
  const unknown: string[] = [];
  for (const entry of check.routines) {
    const id = typeof entry === 'string' ? entry : entry.routine;
    const reset = typeof entry === 'string' ? undefined : entry.reset;
    const routine = byId.get(id);
    if (!routine) {
      if (!unknown.includes(id)) unknown.push(id);
      continue;
    }
    if (!out.has(id)) out.set(id, { routineId: id, routineName: routine.name, ...(reset !== undefined ? { reset } : {}) });
  }
  return { selection: [...out.values()], unknown };
}
