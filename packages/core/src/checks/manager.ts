// Test plans: routines run in order, by hand.
//
// A test plan runs its routines one after another on its sizes, with its input
// (click, keyboard or both) and, with `variants` (the default), once more per
// variant of each routine (data resets, stop on failure; one
// test plan at a time, the rest wait). Its verdict comes from the runs and what
// the page did unasked. Records stay in .pwt/checks until the user deletes them.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import {
  CheckSchema,
  fillInputs,
  runCode,
  usernamesOn,
  TESTER_INVARIANTS,
  checkRunSummary,
  type CheckConfig,
  type CheckRunSummary,
  type CheckRunInfo,
  type CheckRunItem,
  type CreateCheckRunRequest,
} from '@pwt/shared';
import { z } from 'zod';
import type { Workspace } from '../config/workspace.ts';
import type { EnvironmentOrchestrator } from '../env/orchestrator.ts';
import type { EventBus } from '../events.ts';
import type { LogHub, Logger } from '../logs.ts';
import type { Paths } from '../paths.ts';
import type { RunManager } from '../runs/manager.ts';
import { passesOf, selectRoutines } from './select.ts';
import { verdictOf } from './verdict.ts';
import { BadRequestError, ConflictError, NotFoundError } from '../errors.ts';
import { timeId } from '../ids.ts';

/** How often the UI hears of a test run's changes, and its file is written, at most. */
const EMIT_MS = 300;
const SAVE_MS = 1000;

/** How many runs of a routine go at once: the CPU cores, at most 8 (PWT_PARALLEL). */
const PARALLEL = Math.max(1, Number(process.env.PWT_PARALLEL) || Math.min(8, availableParallelism()));

/** The test plan's items by routine, in the test plan's order (a routine's runs: its sizes, inputs and variants). */
export function stagesOf(items: CheckRunItem[]): CheckRunItem[][] {
  const stages = new Map<string, CheckRunItem[]>();
  for (const item of items) stages.set(item.routineId, [...(stages.get(item.routineId) ?? []), item]);
  return [...stages.values()];
}

/** Runs `work` for every item, at most `limit` at once, starting them in order. */
async function inPool<T>(items: T[], limit: number, work: (item: T) => Promise<void>) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await work(items[next++]!);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

interface Deps {
  paths: Paths;
  workspace: () => Workspace;
  orchestrator: EnvironmentOrchestrator;
  runs: RunManager;
  bus: EventBus;
  logs: LogHub;
}

interface Job {
  record: CheckRunInfo;
  check: CheckConfig;
  abort: AbortController;
}

export class ChecksManager {
  private records = new Map<string, CheckRunInfo>();
  private queue: Job[] = [];
  private current?: Job;
  private pumping = false;
  private dir: string;
  private log: Logger;
  /** Updates of a test run not sent or saved yet. */
  private pending = new Map<string, { emit?: NodeJS.Timeout; save?: NodeJS.Timeout }>();

  constructor(private deps: Deps) {
    this.log = deps.logs.scoped('test plans');
    this.dir = path.join(deps.paths.data, 'checks');
    mkdirSync(this.dir, { recursive: true });
    this.load();
  }

  // ── API ──────────────────────────────────────────────────────────────────

  /** A test plan is running or waiting. */
  busy(): boolean {
    return !!this.current || this.queue.length > 0;
  }

  /** Test runs for lists, newest first: their counts and routines, not their items. */
  list(limit?: number): CheckRunSummary[] {
    const all = [...this.records.values()].sort((a, b) => b.createdAt - a.createdAt);
    return (limit ? all.slice(0, limit) : all).map(checkRunSummary);
  }

  get(id: string): CheckRunInfo {
    const record = this.records.get(id);
    if (!record) throw new NotFoundError(`no check run "${id}"`);
    return record;
  }

  /** Runs a saved test plan, or a one-off one (not saved: a routine's own run). */
  async create(req: CreateCheckRunRequest): Promise<CheckRunInfo> {
    if (req.checkId) {
      const saved = this.deps.workspace().check(req.checkId);
      if (!saved) throw new NotFoundError(`unknown check "${req.checkId}"`);
      return this.runNow(saved, false);
    }
    if (!req.check) throw new BadRequestError('pass checkId or check');
    const parsed = CheckSchema.safeParse({ id: 'one-off', ...req.check });
    if (!parsed.success) throw new BadRequestError(z.prettifyError(parsed.error));
    return this.runNow(parsed.data, true);
  }

  private runNow(check: CheckConfig, oneOff: boolean): CheckRunInfo {
    const env = this.deps.orchestrator.getState();
    if (!env.envId || env.status !== 'running') throw new ConflictError('start an environment first');
    return this.enqueue(check, oneOff).record;
  }

  cancel(id: string) {
    const record = this.get(id);
    if (record.status !== 'waiting' && record.status !== 'running') return;
    const job = this.current?.record.id === id ? this.current : this.queue.find((j) => j.record.id === id);
    if (!job) return;
    if (job === this.current) {
      record.note = 'cancelled';
      job.abort.abort();
    } else {
      // Never started: nothing to keep.
      this.drop(job, 'cancelled before it started');
    }
  }

  /** Removes a test run's record; with `runs`, also the runs it made. */
  delete(id: string, withRuns: boolean) {
    const record = this.get(id);
    if (record.status === 'waiting' || record.status === 'running') throw new ConflictError('the check is still running');
    if (withRuns) {
      for (const item of record.items) {
        if (!item.runId) continue;
        try {
          this.deps.runs.delete(item.runId);
        } catch {
          /* already deleted */
        }
      }
    }
    this.records.delete(id);
    rmSync(path.join(this.dir, `${id}.json`), { force: true });
  }

  dispose() {
    this.current?.abort.abort();
  }

  // ── running ──────────────────────────────────────────────────────────────

  private enqueue(check: CheckConfig, oneOff: boolean): Job {
    const record: CheckRunInfo = {
      id: timeId('c'),
      app: this.deps.workspace().app.id,
      checkId: oneOff ? null : check.id,
      checkName: check.name,
      status: 'waiting',
      items: [],
      problems: [],
      envId: this.deps.orchestrator.getState().envId ?? null,
      passes: passesOf(
        check,
        (id) => !!this.deps.workspace().devices.get(id)?.hasTouch,
        (id) => !!this.deps.workspace().devices.get(id)?.android,
      ),
      slowMo: check.slowMo ?? 0,
      reset: check.reset,
      stopOnFailure: check.stopOnFailure,
      createdAt: Date.now(),
    };
    const job: Job = { record, check, abort: new AbortController() };
    this.records.set(record.id, record);
    this.queue.push(job);
    this.changed(record);
    void this.pump();
    return job;
  }

  /** Removes a queued job that never started (no record kept). */
  private drop(job: Job, why: string) {
    this.queue = this.queue.filter((j) => j !== job);
    job.abort.abort();
    this.records.delete(job.record.id);
    rmSync(path.join(this.dir, `${job.record.id}.json`), { force: true });
    job.record.status = 'cancelled';
    job.record.note = why;
    this.deps.bus.emit({ type: 'check.updated', run: job.record });
  }

  private async pump() {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.queue.length) {
        const job = this.queue.shift()!;
        if (job.abort.signal.aborted) continue;
        this.current = job;
        try {
          await this.execute(job);
        } catch (err) {
          this.finish(job.record, job.abort.signal.aborted ? 'cancelled' : 'error', (err as Error).message);
        } finally {
          this.current = undefined;
        }
      }
    } finally {
      this.pumping = false;
    }
  }

  private async execute(job: Job) {
    const { record, check } = job;
    const signal = job.abort.signal;
    record.startedAt = Date.now();

    const env = this.deps.orchestrator.getState();
    if (!env.envId || env.status !== 'running') return this.finish(record, 'error', 'no environment is running');

    const ws = this.deps.workspace();
    const { selection, unknown } = selectRoutines(ws, check);
    record.envId = env.envId;
    // {run} in the routines' values: one code for the whole test run.
    record.runCode = runCode();
    // Every routine once per pass, pass after pass: as recorded, then as each of its variants.
    const variantsOf = (routineId: string) => {
      if (!check.variants) return [];
      const routine = ws.routines.find((r) => r.id === routineId);
      return (ws.flows.get(routine?.flowId ?? '')?.flow.variants ?? []).map((v) => ({ id: v.id, name: v.name }));
    };
    record.items = record.passes
      .flatMap((_, pass) => selection.flatMap((s) => [undefined, ...variantsOf(s.routineId)].map((variant) => ({ s, pass, variant }))))
      .map(
        ({ s, pass, variant }, i): CheckRunItem => ({
          ...s,
          pass,
          ...(variant ? { variant } : {}),
          reset: s.reset ?? (check.reset === 'before-each' || (check.reset === 'once' && i === 0)),
          status: 'pending',
        }),
      );
    if (unknown.length) record.note = `not found (archived or renamed?): ${unknown.join(', ')}`;
    if (selection.length === 0) return this.finish(record, 'error', record.note ?? 'no routines to run');
    const badDevice = record.passes.flatMap((p) => p.devices).find((d) => !ws.devices.has(d));
    if (badDevice) return this.finish(record, 'error', `unknown size "${badDevice}"`);

    record.status = 'running';
    this.changed(record);

    const ended = await this.runItems(record, check, signal);
    const verdict = verdictOf(record.items, (id) => this.runOf(id), signal.aborted ? 'cancelled' : ended);
    record.problems = verdict.problems;
    this.finish(record, signal.aborted ? 'cancelled' : verdict.status, record.note);
  }

  private runOf(id: string) {
    try {
      return this.deps.runs.get(id);
    } catch {
      return undefined;
    }
  }

  /**
   * Runs the routines in the test plan's order; a routine's runs (its sizes,
   * inputs, variants) side by side, up to `parallel` at once, unless data is
   * reset before each (then one after another). Each is an ordinary run with
   * its own path and trace.
   */
  private async runItems(record: CheckRunInfo, check: CheckConfig, signal: AbortSignal): Promise<'done' | 'error'> {
    let failed = false;
    const running = new Set<string>();
    const stop = () => {
      for (const id of running) void this.deps.runs.cancel(id).catch(() => {});
    };
    signal.addEventListener('abort', stop);
    // A reset right before a run (other than the very first) needs the runs one after another.
    const sequential = record.items.some((item, i) => i > 0 && item.reset);
    const limit = sequential ? 1 : PARALLEL;
    const stages = stagesOf(record.items);

    const runOne = async (item: CheckRunItem) => {
      if (signal.aborted) {
        item.status = 'cancelled';
        return;
      }
      if (item.reset) {
        item.status = 'resetting';
        this.changed(record);
        try {
          await this.deps.orchestrator.reset();
        } catch (err) {
          item.status = 'error';
          item.error = `data reset failed: ${(err as Error).message}`;
          failed = true;
          this.changed(record);
          return;
        }
        if (signal.aborted) {
          item.status = 'cancelled';
          return;
        }
      }
      const pass = record.passes[item.pass]!;
      try {
        const inputs = this.inputsOf(record, check, item.routineId);
        // What the page does unasked is a note, not a failure.
        const invariants = { ...TESTER_INVARIANTS, ...check.invariants };
        const run = await this.deps.runs.create({
          routineId: item.routineId,
          deviceIds: pass.devices,
          slowMo: record.slowMo,
          ...(pass.input !== 'mouse' ? { input: pass.input } : {}),
          detail: check.detail,
          a11y: check.accessibility,
          checkRunId: record.id,
          invariants,
          ...(inputs ? { inputs } : {}),
          ...(record.runCode ? { runCode: record.runCode } : {}),
          ...(item.variant ? { variant: item.variant.id } : {}),
        });
        running.add(run.id);
        item.runId = run.id;
        item.status = 'running';
        this.changed(record);
        const done = await this.deps.runs.waitFor(run.id);
        running.delete(run.id);
        item.status = done.status === 'running' ? 'error' : done.status;
        if (done.error) item.error = done.error;
      } catch (err) {
        item.status = 'error';
        item.error = (err as Error).message;
      }
      if (item.status !== 'passed') failed = true;
      this.changed(record);
    };

    try {
      for (const stage of stages) {
        // Stop on failure: after the routine whose run failed.
        if ((failed && record.stopOnFailure) || signal.aborted) {
          for (const item of stage) item.status = signal.aborted ? 'cancelled' : 'skipped';
          this.changed(record);
          continue;
        }
        await inPool(stage, limit, runOne);
      }
      return 'done';
    } catch (err) {
      record.note = (err as Error).message;
      return 'error';
    } finally {
      signal.removeEventListener('abort', stop);
    }
  }

  /** A routine's values for this test run: the test plan's own by name, else the routine's; {run} the same for all its routines. */
  private inputsOf(record: CheckRunInfo, check: CheckConfig, routineId: string): Record<string, string> | undefined {
    const ws = this.deps.workspace();
    const flow = ws.flows.get(ws.routines.find((r) => r.id === routineId)?.flowId ?? '')?.flow;
    const own = flow?.inputs ?? [];
    if (!own.length) return undefined;
    const shared = new Map((check.inputs ?? []).map((i) => [i.name, i]));
    const usernames = usernamesOn(ws.accounts.values(), record.envId);
    return fillInputs(
      own.map((i) => shared.get(i.name) ?? i),
      { run: record.runCode ?? runCode(), at: new Date(record.startedAt ?? Date.now()), usernames },
    );
  }

  private finish(record: CheckRunInfo, status: CheckRunInfo['status'], note?: string) {
    this.deps.runs.shared.forget(`${record.id}|`);
    record.status = status;
    if (note) record.note = note;
    else delete record.note;
    record.endedAt = Date.now();
    const fails = record.problems.filter((p) => p.severity === 'fail').length;
    const warns = record.problems.length - fails;
    this.log.info(
      `${record.checkName}: ${status}${fails || warns ? ` (${[fails && `${fails} failing`, warns && `${warns} warning${warns === 1 ? '' : 's'}`].filter(Boolean).join(', ')})` : ''}${note ? ` (${note})` : ''}`,
    );
    this.changed(record, true);
  }

  // ── state ────────────────────────────────────────────────────────────────

  /**
   * A test run changed: the UI hears of it at most every EMIT_MS and the file is
   * written at most every SAVE_MS (a big test run changes thousands of times);
   * `now` (it ended) does both right away.
   */
  private changed(record: CheckRunInfo, now = false) {
    const pending = this.pending.get(record.id) ?? {};
    const emit = () => {
      pending.emit = undefined;
      this.deps.bus.emit({ type: 'check.updated', run: record });
    };
    const save = () => {
      pending.save = undefined;
      try {
        writeFileSync(path.join(this.dir, `${record.id}.json`), JSON.stringify(record));
      } catch (err) {
        this.log.warn(`could not save check ${record.id}: ${(err as Error).message}`);
      }
    };
    if (now) {
      clearTimeout(pending.emit);
      clearTimeout(pending.save);
      this.pending.delete(record.id);
      emit();
      save();
      return;
    }
    pending.emit ??= setTimeout(emit, EMIT_MS);
    pending.save ??= setTimeout(save, SAVE_MS);
    this.pending.set(record.id, pending);
  }

  private load() {
    for (const file of readdirSync(this.dir).filter((f) => f.endsWith('.json'))) {
      try {
        const record = JSON.parse(readFileSync(path.join(this.dir, file), 'utf8')) as CheckRunInfo;
        if (record.status === 'waiting' || record.status === 'running') {
          record.status = 'error';
          record.note = 'the app stopped while this check was running';
          record.endedAt ??= Date.now();
          for (const item of record.items ?? []) if (['pending', 'resetting', 'running'].includes(item.status)) item.status = 'cancelled';
        }
        this.records.set(record.id, record);
      } catch {
        /* skip corrupt files */
      }
    }
  }
}
