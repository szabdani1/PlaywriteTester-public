// Renders exact DOM snapshots from a Playwright trace into images.
//
// The screen recording in a trace drops frames (gaps up to ~100 ms), so a frame
// can show the page just before it loaded or scrolled. The trace also stores a
// DOM snapshot taken at the exact moment of each action; the trace browser
// shows those and we screenshot them. If anything fails, callers keep the
// screen-recording frames.
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Logger } from '../logs.ts';
import type { SnapshotPhase, TraceBrowser } from './trace-browser.ts';

export interface SnapshotJob {
  callId: string;
  phase: SnapshotPhase;
}

export class SnapshotRenderer {
  constructor(
    private traces: TraceBrowser,
    private log: Logger,
  ) {}

  /**
   * Renders each job to `<outDir>/<prefix><n>.jpeg`.
   * Returns callId → file name for the jobs that rendered.
   */
  async render(
    traceRelUrl: string,
    viewport: { width: number; height: number },
    jobs: SnapshotJob[],
    outDir: string,
    prefix: string,
  ): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (jobs.length === 0) return out;
    // 2x pixels so text stays sharp when zooming in on a screenshot.
    const snap = await this.traces.page({ viewport, deviceScaleFactor: 2 }).catch((err: Error) => {
      this.log.warn(`snapshot rendering failed, using screen recording frames: ${err.message}`);
      return undefined;
    });
    if (!snap) return out;
    try {
      for (const [i, job] of jobs.entries()) {
        try {
          await snap.show(traceRelUrl, job.callId, job.phase, 10_000);
        } catch {
          continue; // this one keeps its screen recording frame
        }
        const name = `${prefix}${i + 1}.jpeg`;
        writeFileSync(path.join(outDir, name), await snap.page.screenshot({ type: 'jpeg', quality: 80 }));
        out.set(job.callId, name);
      }
    } catch (err) {
      this.log.warn(`snapshot rendering failed, using screen recording frames: ${(err as Error).message}`);
    } finally {
      await snap.release();
    }
    return out;
  }
}
