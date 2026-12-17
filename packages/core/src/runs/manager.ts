// Routine runs: Playwright Test with one project per device, its live feed,
// and its results.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Worker } from 'node:worker_threads';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  readableError,
  variantPlan,
  fillInputs,
  usernamesOn,
  runCode,
  WORKING_COPY,
  type CreateRunRequest,
  type InvariantFinding,
  type InvariantsConfig,
  type A11yScreen,
  type DeviceStep,
  type KeyboardAction,
  type LogLevel,
  type ResolvedDevice,
  type RunDevice,
  type RunInfo,
  type RunPath,
  type RunReportEvent,
  type RunTest,
  type TestStatus,
} from '@pwt/shared';
import type { WebSocket } from 'ws';
import { classifyFindings, effectiveInvariants } from './findings.ts';
import type { Workspace } from '../config/workspace.ts';
import type { ScreenHub } from '../devices/screen-hub.ts';
import type { Emulators } from '../devices/android/emulator.ts';
import { workingState } from '../env/git.ts';
import type { EnvironmentOrchestrator } from '../env/orchestrator.ts';
import type { ManagedProcess, ProcessRegistry } from '../env/proc.ts';
import type { EventBus } from '../events.ts';
import type { LogHub, Logger } from '../logs.ts';
import type { Paths } from '../paths.ts';
import type { SecretStore } from '../secrets.ts';
import { devicePath } from './device-path.ts';
import { buildRunPath } from './path.ts';
import { SessionShare } from './session-share.ts';
import { SnapshotRenderer, type SnapshotJob } from './snapshots.ts';
import type { TraceBrowser } from './trace-browser.ts';
import { BadRequestError, ConflictError, NotFoundError } from '../errors.ts';
import { timeId } from '../ids.ts';

const require = createRequire(import.meta.url);
/** Live screens of a finished run stay open this long (the UI switches to the final screenshot). */
const STREAM_LINGER_MS = 60_000;

interface Deps {
  paths: Paths;
  workspace: () => Workspace;
  orchestrator: EnvironmentOrchestrator;
  procs: ProcessRegistry;
  hub: ScreenHub;
  bus: EventBus;
  logs: LogHub;
  secrets: SecretStore;
  daemonUrl: string;
  /** Renders the Path's exact snapshots. */
  traces: TraceBrowser;
  /** Android emulators, for runs on Android sizes. */
  emulators?: Emulators;
}

/**
 * Runs routines: generates a Playwright config per run (one project per
 * device), starts the Playwright Test CLI, and folds the reporter's events
 * and the workers' screen feeds into a RunInfo the UI can follow live.
 */
export class RunManager {
  private runs = new Map<string, RunInfo>();
  /** The Playwright process each running run runs in. */
  private processes = new Map<string, Pick<ManagedProcess, 'kill'>>();
  private saveTimers = new Map<string, NodeJS.Timeout>();
  private pathBuilds = new Map<string, Promise<RunPath>>();
  /** Traces being scrubbed of secret values; paths wait for these. */
  private redactions = new Map<string, Promise<void>>();
  /** Callers waiting for a run to end (test plans). */
  private waiters = new Map<string, ((run: RunInfo) => void)[]>();
  /** Invariant levels each running run was started with. */
  private invariantConfigs = new Map<string, InvariantsConfig>();
  private snapshots: SnapshotRenderer;
  /** Signed-in sessions the runs of a test run share (one 2FA code per account, site and input). */
  readonly shared = new SessionShare();
  private log: Logger;
  private runsDir: string;

  constructor(private deps: Deps) {
    this.log = deps.logs.scoped('runs');
    this.snapshots = new SnapshotRenderer(deps.traces, this.log);
    this.runsDir = path.join(deps.paths.data, 'runs');
    mkdirSync(this.runsDir, { recursive: true });
    this.load();
  }

  list(): RunInfo[] {
    return [...this.runs.values()].sort((a, b) => b.createdAt - a.createdAt);
  }

  get(id: string): RunInfo {
    const run = this.runs.get(id);
    if (!run) throw new NotFoundError(`no run "${id}"`);
    return run;
  }

  runDir(id: string) {
    return path.join(this.runsDir, id);
  }

  async create(req: CreateRunRequest): Promise<RunInfo> {
    const ws = this.deps.workspace();
    const routine = ws.routines.find((r) => r.id === req.routineId);
    if (!routine) throw new NotFoundError(`unknown routine "${req.routineId}"`);
    const devices = req.deviceIds.map((id) => {
      const d = ws.devices.get(id);
      if (!d) throw new NotFoundError(`unknown device "${id}"`);
      return d;
    });
    if (devices.length === 0) throw new ConflictError('pick at least one device');
    // An Android emulator runs as a size of its own, by touch only (a real screen, its own keyboard).
    const android = devices.find((d) => d.android);
    if (android && devices.length > 1) throw new ConflictError(`${android.name} is an Android emulator: it runs as a size of its own`);
    if (android && !this.deps.emulators) throw new ConflictError('Android emulators aren’t available here');
    const input = android ? 'touch' : req.input === 'keyboard' || req.input === 'touch' ? req.input : undefined;
    const noTouch = input === 'touch' ? devices.filter((d) => !d.hasTouch) : [];
    if (noTouch.length) throw new BadRequestError(`touch runs need touch screens: ${noTouch.map((d) => d.name).join(', ')} ${noTouch.length === 1 ? 'has' : 'have'} none`);

    const envState = this.deps.orchestrator.getState();
    const env = envState.envId ? ws.environments.get(envState.envId) : undefined;
    if (!env || envState.status !== 'running') throw new ConflictError('start an environment first');

    const flow = routine.kind === 'flow' ? ws.flows.get(routine.flowId!)?.flow : undefined;
    // One of its variants: the steps to the first making one of its requests, its changes from there, then its own checks.
    const variant = req.variant !== undefined ? flow?.variants?.find((v) => v.id === req.variant) : undefined;
    if (req.variant !== undefined && !variant) throw new NotFoundError(`"${routine.name}" has no variant "${req.variant}"`);
    let plan: ReturnType<typeof variantPlan> | undefined;
    if (variant && flow) {
      try {
        plan = variantPlan(flow, variant);
      } catch (err) {
        throw new ConflictError((err as Error).message);
      }
    }
    // A variant's run has its changes as its only overrides.
    const overrides = plan?.overrides ?? null;
    // What fills placeholders ({run}, {date}, {anna.username}…); an account's password and 2FA code are filled when typed.
    const context = { run: req.runCode ?? runCode(), at: new Date(), usernames: usernamesOn(ws.accounts.values(), env.id) };
    const inputs = req.inputs ?? (flow?.inputs?.length ? fillInputs(flow.inputs, context) : undefined);

    if (req.reset) {
      const hasHooks = envState.checkouts.some((c) => ws.projects.get(c.projectId)?.hooks.reset);
      if (hasHooks) await this.deps.orchestrator.reset();
    }

    // Working copies change between runs: record what this run actually tests.
    const checkouts = await Promise.all(
      envState.checkouts.map(async (c) => (c.branch === WORKING_COPY ? { ...c, ...(await workingState(c.path)) } : c)),
    );

    const id = timeId();
    const dir = this.runDir(id);
    mkdirSync(dir, { recursive: true });

    const run: RunInfo = {
      id,
      app: ws.app.id,
      routineId: routine.id,
      routineName: routine.name,
      envId: env.id,
      baseUrl: env.entryUrl,
      ...(variant ? { variant: { id: variant.id, name: variant.name } } : {}),
      ...(req.detail === 'compact' ? { detail: 'compact' as const } : {}),
      slowMo: Math.max(0, Math.min(2000, req.slowMo ?? 0)),
      ...(input ? { input } : {}),
      ...(inputs ? { inputs } : {}),
      checkouts,
      status: 'running',
      createdAt: Date.now(),
      devices: devices.map((device) => ({
        device,
        status: 'pending',
        tests: [],
        streamKey: `run-${id}-${device.id}`,
      })),
      ...(req.checkRunId ? { checkRunId: req.checkRunId } : {}),
    };
    this.runs.set(id, run);
    for (const d of run.devices) this.deps.hub.open(d.streamKey);

    const configPath = path.join(dir, 'playwright.config.mjs');
    // Code routines run their spec file; recorded flows get a generated one-line spec
    // (with the flow inlined, so the run keeps exactly the steps it ran).
    let specFile = routine.file;
    if (routine.kind === 'flow') {
      if (!flow) throw new NotFoundError(`no flow "${routine.flowId}"`);
      specFile = path.join(dir, 'flow.spec.ts');
      // As a variant: its steps.
      const ran = plan ? { ...flow, steps: plan.steps } : flow;
      writeFileSync(
        specFile,
        `// Generated by PlaywriteTester for run ${id}: recorded flow "${flow.name}"${variant ? ` as the variant "${variant.name}"` : ''}
` +
          `import { defineFlowTest } from '@pwt/routine/flow';

` +
          `defineFlowTest(${JSON.stringify(ran, null, 2)}, { filesDir: ${JSON.stringify(path.join(ws.root, 'flows'))} });
`,
      );
    }
    writeFileSync(configPath, this.playwrightConfig(run, specFile, devices));
    const invariants = effectiveInvariants(req.invariants);
    this.invariantConfigs.set(id, invariants);

    const cli = require.resolve('@playwright/test/cli');
    // Starts Playwright (on Android: once its emulator is ready, PWT_ANDROID).
    const launch = (onAndroid?: { serial: string; adb: string; ports: number[]; landscape: boolean }) => {
    if (run.status !== 'running') return;
    const proc = this.deps.procs.spawn(process.execPath, [cli, 'test', '--config', configPath], {
      cwd: this.deps.paths.repoRoot,
      source: `run:${id}`,
      stderrLevel: 'warn',
      env: {
        PWT_RUN_ID: id,
        // Code routines import @pwt/routine from wherever the workspace is (a release, a team repository's clone).
        NODE_PATH: [this.deps.paths.modules, process.env.NODE_PATH].filter(Boolean).join(path.delimiter),
        PWT_DAEMON: this.deps.daemonUrl,
        PWT_OVERRIDES: overrides ? JSON.stringify(overrides) : '',
        // Values for flows' secret steps and secret() in code routines; never written to disk.
        PWT_SECRETS: JSON.stringify(this.deps.secrets.all()),
        // Names stored by another user or PC: their steps say so instead of "no value".
        PWT_SECRETS_UNREADABLE: JSON.stringify(this.deps.secrets.unreadable()),
        PWT_WORKSPACE: ws.root,
        // What the fixture collects (page errors, console errors, failed requests).
        PWT_INVARIANTS: JSON.stringify(invariants),
        // A variant's run: how the page looked at the end (an error message, blank, a spinner).
        PWT_END_STATE: variant ? '1' : '',
        // Keyboard: clicks become Tab + Enter/Space; touch: taps (see @pwt/routine keyboard.ts, touch.ts).
        PWT_INPUT: input ?? '',
        PWT_INPUTS: inputs ? JSON.stringify(inputs) : '',
        // Compact: no screen recording; the final picture at 1× (see @pwt/routine).
        PWT_DETAIL: run.detail ?? 'full',
        // Each screen checked for accessibility (not by keyboard: the same screens as the click pass).
        PWT_A11Y: req.a11y && input !== 'keyboard' ? '1' : '',
        // The runs of one test run on one site, with one input, share a sign-in's 2FA code (not a variant changing the sign-in).
        PWT_SESSION_SCOPE: req.checkRunId && plan?.sharesSignIn !== false ? `${req.checkRunId}|${env.id}|${input ?? 'mouse'}` : '',
        // Placeholders in typed text; passwords come from the secrets, 2FA codes from the daemon.
        PWT_PLACEHOLDERS: JSON.stringify({ ...context, at: context.at.getTime() }),
        // An Android run: the emulator, adb, and the site's ports it reaches as localhost.
        PWT_ANDROID: onAndroid ? JSON.stringify(onAndroid) : '',
      },
    });
    this.processes.set(id, proc);
    proc.exited.then((code) => this.finish(id, code));
    };
    if (android) void this.onEmulator(run, android, launch);
    else launch();

    this.log.info(
      `run ${id}: ${routine.name} on ${devices.map((d) => d.name).join(', ')}${overrides ? ` with "${overrides.name}"` : ''}${input ? `, ${input} only` : ''}`,
    );
    this.changed(run);
    return run;
  }

  /** One run per emulator at a time: each waits for the one before it to end. */
  private emulatorTurns = new Map<string, Promise<void>>();

  /** An Android run: its turn on the emulator, the emulator ready, then Playwright; the turn ends with the run. */
  private async onEmulator(run: RunInfo, device: ResolvedDevice, launch: (onAndroid: { serial: string; adb: string; ports: number[]; landscape: boolean }) => void) {
    const emulators = this.deps.emulators!;
    const avd = device.android!.avd;
    const before = this.emulatorTurns.get(avd) ?? Promise.resolve();
    let release!: () => void;
    const mine = before.then(() => new Promise<void>((r) => (release = r)));
    this.emulatorTurns.set(avd, mine);
    try {
      this.setWaiting(run.id, device.id, { text: `Waiting for ${device.name}: another run is on it`, until: Date.now() + 120_000 });
      await before;
      if (run.status !== 'running') return;
      this.setWaiting(run.id, device.id, { text: `Starting ${device.name}`, until: Date.now() + 60_000 });
      const adb = await emulators.ready(device);
      emulators.claim(device);
      this.setWaiting(run.id, device.id, undefined);
      // The site's own ports (localhost) reach this computer from the emulator.
      const url = run.baseUrl ? new URL(run.baseUrl) : undefined;
      const ports = url && /^(localhost|127\.0\.0\.1)$/.test(url.hostname) ? [Number(url.port || (url.protocol === 'https:' ? 443 : 80))] : [];
      launch({ serial: adb.serial, adb: emulators.tools().adb, ports, landscape: device.android!.landscape });
      await this.waitFor(run.id);
    } catch (err) {
      if (run.status === 'running') {
        run.status = 'error';
        run.error = `Android: ${(err as Error).message}`;
        this.finish(run.id, null);
      }
    } finally {
      emulators.free(device);
      release?.();
      if (this.emulatorTurns.get(avd) === mine) this.emulatorTurns.delete(avd);
    }
  }

  /** What a size of a running run waits for (an account's next 2FA code); undefined when it goes on. */
  setWaiting(id: string, deviceId: string, waiting: RunDevice['waiting'] | undefined) {
    const run = this.get(id);
    const device = run.devices.find((d) => d.device.id === deviceId);
    if (!device) return;
    if (waiting) device.waiting = waiting;
    else delete device.waiting;
    this.changed(run);
  }

  /** Resolves when the run has ended (immediately if it already has). */
  waitFor(id: string): Promise<RunInfo> {
    const run = this.get(id);
    if (run.status !== 'running' && !this.processes.has(id)) return this.scrubbed(id).then(() => run);
    return new Promise((resolve) => this.waiters.set(id, [...(this.waiters.get(id) ?? []), resolve]));
  }

  /** Resolves once secret values are out of the run's traces (what reads them comes after). */
  private scrubbed(id: string): Promise<void> {
    const dir = this.runDir(id) + path.sep;
    return Promise.all([...this.redactions].filter(([file]) => file.startsWith(dir)).map(([, job]) => job)).then(() => {});
  }

  async cancel(id: string) {
    const run = this.get(id);
    const proc = this.processes.get(id);
    if (run.status !== 'running') return;
    // Still waiting for its emulator: it never starts.
    if (!proc) {
      run.status = 'cancelled';
      return this.finish(id, null);
    }
    run.status = 'cancelled';
    await proc.kill();
    this.changed(run);
  }

  /** Applies an event from the reporter running inside Playwright Test. */
  report(id: string, event: RunReportEvent) {
    const run = this.get(id);
    event = this.redactEvent(event);
    if (event.type === 'end') return; // the process exit finalizes the run

    const device = run.devices.find((d) => d.device.id === event.device);
    if (!device) return;
    const test = (): RunTest | undefined => device.tests.find((t) => t.id === event.testId);

    switch (event.type) {
      case 'testBegin':
        device.tests.push({ id: event.testId, title: event.title, status: 'running', steps: [] });
        break;
      case 'stepBegin':
        test()?.steps.push({ id: event.stepId, title: event.title, depth: event.depth, status: 'running' });
        break;
      case 'stepEnd': {
        const step = test()?.steps.find((s) => s.id === event.stepId);
        if (step) Object.assign(step, { status: event.error ? 'failed' : 'passed', durationMs: event.durationMs, error: event.error });
        break;
      }
      case 'testEnd': {
        const t = test();
        if (!t) break;
        t.status = event.status;
        t.durationMs = event.durationMs;
        t.error = event.error;
        const rel = (name: string) => {
          const a = event.attachments.find((x) => x.name === name);
          return a ? path.relative(this.runDir(id), a.path).replace(/\\/g, '/') : undefined;
        };
        t.trace = rel('trace');
        if (t.trace) this.redactTrace(this.resolveFile(id, t.trace));
        t.screenshot = rel('screenshot');
        const findings = event.attachments.find((a) => a.name === 'pwt-invariants');
        if (findings) t.invariants = this.readFindings(id, findings.path);
        const keyboard = event.attachments.find((a) => a.name === 'pwt-keyboard');
        if (keyboard) {
          try {
            t.keyboard = (JSON.parse(readFileSync(keyboard.path, 'utf8')) as KeyboardAction[]).map((a) => ({
              ...a,
              target: this.deps.secrets.redact(a.target),
              ...(a.problem ? { problem: this.deps.secrets.redact(a.problem) } : {}),
            }));
          } catch {
            /* unreadable: no keyboard record */
          }
        }
        const a11y = event.attachments.find((a) => a.name === 'pwt-a11y');
        if (a11y) {
          try {
            // The elements' HTML can hold what was typed: secret values replaced.
            t.a11y = (JSON.parse(this.deps.secrets.redact(readFileSync(a11y.path, 'utf8'))) as A11yScreen[]).map((s) =>
              // Android pictures: files of the run, by their place in its folder.
              s.picture ? { ...s, picture: path.relative(this.runDir(id), s.picture).replace(/\\/g, '/') } : s,
            );
          } catch {
            /* unreadable: no accessibility record */
          }
        }
        const deviceSteps = event.attachments.find((a) => a.name === 'pwt-device-steps');
        if (deviceSteps) {
          try {
            // Android: the pictures after each step, files of the run (the errors' secret values replaced).
            t.deviceSteps = (JSON.parse(this.deps.secrets.redact(readFileSync(deviceSteps.path, 'utf8'))) as DeviceStep[]).map((s) => ({
              ...s,
              picture: path.relative(this.runDir(id), s.picture).replace(/\\/g, '/'),
            }));
          } catch {
            /* unreadable: no step pictures */
          }
        }
        const end = event.attachments.find((a) => a.name === 'pwt-end-state');
        if (end) {
          try {
            const state = JSON.parse(readFileSync(end.path, 'utf8')) as RunTest['endState'] & object;
            t.endState = { ...state, ...(state.message ? { message: this.deps.secrets.redact(state.message) } : {}) };
          } catch {
            /* unreadable: no end state */
          }
        }
        // Steps still "running" were cut short by the failure.
        for (const s of t.steps) if (s.status === 'running') s.status = 'failed';
        break;
      }
    }
    device.status = aggregate(device);
    this.changed(run);
  }

  /** A test worker's live feed: binary frames + JSON console messages. */
  attachFeed(id: string, deviceId: string, ws: WebSocket) {
    const run = this.runs.get(id);
    const device = run?.devices.find((d) => d.device.id === deviceId);
    if (!run || !device) {
      ws.close(4404, 'unknown run or device');
      return;
    }
    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        this.deps.hub.publish(device.streamKey, data as Buffer);
        return;
      }
      try {
        const msg = JSON.parse(data.toString()) as { type: 'console'; level: LogLevel; text: string };
        if (msg.type === 'console') this.deps.logs.write(`run:${id}:${deviceId}`, msg.level, msg.text);
      } catch {
        /* ignore */
      }
    });
  }

  /**
   * The visual path of one test on one device (actions, clicks, before/after
   * images), built from its trace on first request and cached in the run folder.
   */
  path(id: string, deviceId: string, testId: string): Promise<RunPath> {
    const run = this.get(id);
    const device = run.devices.find((d) => d.device.id === deviceId);
    const index = device?.tests.findIndex((t) => t.id === testId) ?? -1;
    const test = device?.tests[index];
    if (!device || !test) throw new NotFoundError('no such test');
    // An Android run: its path from the device's own pictures (the same shape, the same pages).
    if (device.device.android && test.deviceSteps?.length) return Promise.resolve(devicePath(test.deviceSteps, (rel) => this.resolveFile(id, rel)));
    if (!test.trace) throw new ConflictError(test.status === 'running' ? 'the test is still running' : 'this test has no trace');

    const rel = `paths/${deviceId}-${index}`;
    const dir = path.join(this.runDir(id), rel);
    // Bump the version when the path format or image selection changes.
    const cache = path.join(dir, 'path-v7.json');
    if (existsSync(cache)) return Promise.resolve(JSON.parse(readFileSync(cache, 'utf8')) as RunPath);

    // Several viewers may ask at once; build only once.
    let building = this.pathBuilds.get(cache);
    if (!building) {
      building = (async () => {
        await this.redactions.get(this.resolveFile(id, test.trace!));
        const result = buildRunPath(this.resolveFile(id, test.trace!), dir, rel);
        await this.useExactSnapshots(result, `/api/runs/${id}/files/${test.trace}`, dir, rel);
        writeFileSync(cache, JSON.stringify(result));
        return result;
      })().finally(() => this.pathBuilds.delete(cache));
      this.pathBuilds.set(cache, building);
    }
    return building;
  }

  /**
   * Replaces screen-recording frames with exact DOM snapshots where possible:
   * the moment an interaction acted (with the element under the pointer), and
   * the moment an assertion passed.
   */
  private async useExactSnapshots(result: RunPath, traceUrl: string, dir: string, rel: string) {
    const entries = result.steps.flatMap((s) => s.entries);
    const jobs = entries.flatMap((e): SnapshotJob[] => {
      if (e.kind === 'interaction') return [{ callId: e.id, phase: 'action' }];
      if (e.kind === 'assertion') return [{ callId: e.id, phase: 'after' }];
      return [];
    });
    const rendered = await this.snapshots.render(traceUrl, result.viewport, jobs, dir, 'snap-');
    const snap = (id: string) => (rendered.has(id) ? `${rel}/${rendered.get(id)}` : undefined);

    for (const [i, e] of entries.entries()) {
      // "After" an interaction or navigation = how the page looked once its result
      // had settled: the exact moment the routine's next action acted, or else the
      // last check that passed before it. Screen-recording frames stay as fallback.
      if (e.kind === 'interaction' || e.kind === 'navigation') {
        const rest = entries.slice(i + 1);
        const nextAction = rest.find((n) => n.kind === 'interaction' || n.kind === 'navigation');
        const checks = rest.slice(0, nextAction ? rest.indexOf(nextAction) : undefined).filter((n) => n.kind === 'assertion');
        e.after = (nextAction && snap(nextAction.id)) ?? snap(checks.at(-1)?.id ?? '') ?? e.after;
      }
      const own = snap(e.id);
      if (!own) continue;
      if (e.kind === 'interaction') e.before = own;
      else e.after = own;
      e.exact = true;
    }
  }

  async dispose() {
    await Promise.all(this.redactions.values());
  }

  private readFindings(id: string, file: string): InvariantFinding[] | undefined {
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as Omit<InvariantFinding, 'level'>[];
      const config = this.invariantConfigs.get(id) ?? effectiveInvariants();
      return classifyFindings(raw, config, (text) => this.deps.secrets.redact(text));
    } catch (err) {
      this.log.warn(`run ${id}: could not read the page findings: ${(err as Error).message}`);
      return undefined;
    }
  }

  /** Secret values must not end up in the run folder: scrub the trace in the background. */
  private redactTrace(file: string) {
    if (this.redactions.has(file) || Object.keys(this.deps.secrets.all()).length === 0) return;
    // On a worker thread: the app's main thread stays free while traces finish side by side.
    const job = new Promise<number>((resolve, reject) => {
      const worker = new Worker(new URL(`./redact-worker${path.extname(fileURLToPath(import.meta.url))}`, import.meta.url), { workerData: { file, variants: this.deps.secrets.redactionVariants() } });
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', (code) => (code ? reject(new Error(`the trace worker stopped (${code})`)) : undefined));
    })
      .then((changed) => {
        if (changed) this.log.info(`removed secret values from ${changed} trace entr${changed === 1 ? 'y' : 'ies'} (${path.basename(path.dirname(file))})`);
      })
      .catch((err) => this.log.warn(`could not redact secrets from a trace: ${(err as Error).message}`))
      .finally(() => this.redactions.delete(file));
    this.redactions.set(file, job);
  }

  private redactEvent(event: RunReportEvent): RunReportEvent {
    const r = (text: string | undefined) => (text === undefined ? text : this.deps.secrets.redact(text));
    if (event.type === 'stepBegin') return { ...event, title: r(event.title)! };
    // Errors in a few words (the full call log stays in the trace).
    if (event.type === 'stepEnd' || event.type === 'testEnd') return { ...event, error: r(readableError(event.error)) };
    return event;
  }

  /** Resolves a path inside a run's folder, refusing anything outside it. */
  resolveFile(id: string, relPath: string): string {
    const dir = this.runDir(this.get(id).id);
    const file = path.resolve(dir, relPath);
    if (!file.startsWith(dir + path.sep) || !existsSync(file)) throw new NotFoundError('file not found');
    return file;
  }

  // ── internals ────────────────────────────────────────────────────────────

  private playwrightConfig(run: RunInfo, routineFile: string, devices: ResolvedDevice[]): string {
    const dir = this.runDir(run.id);
    const config = {
      testDir: path.dirname(routineFile),
      testMatch: `**/${path.basename(routineFile)}`,
      outputDir: path.join(dir, 'results'),
      // An emulator is slower, and its typing goes key by key.
      timeout: devices.some((d) => d.android) ? 180_000 : 60_000,
      expect: { timeout: 7_000 },
      retries: 0,
      // One worker per device: devices run side by side, each in its own browser context.
      workers: devices.length,
      fullyParallel: false,
      reporter: [['list'], [require.resolve('@pwt/routine/reporter'), { runId: run.id, daemon: this.deps.daemonUrl }]],
      use: {
        baseURL: run.baseUrl,
        // Compact: the page snapshots (what the path draws from) without the screen recording or the
        // sources; the final picture is the fixture's own, at 1×.
        trace: run.detail === 'compact' ? { mode: 'on', screenshots: false, snapshots: true, sources: false } : 'on',
        screenshot: run.detail === 'compact' ? 'off' : 'on',
        serviceWorkers: 'block',
        actionTimeout: 10_000,
        launchOptions: { slowMo: run.slowMo },
      },
      projects: devices.map((d) => ({
        name: d.id,
        // An emulator: Chrome on Android (the fixture connects to it; no desktop browser starts).
        use: d.android ? { isMobile: true, hasTouch: true } : {
          // Chromium as installed by Playwright.
          browserName: 'chromium',
          channel: 'chromium',
          viewport: d.viewport,
          deviceScaleFactor: d.deviceScaleFactor,
          isMobile: d.isMobile,
          hasTouch: d.hasTouch,
          ...(d.userAgent ? { userAgent: d.userAgent } : {}),
        },
      })),
    };
    return `// Generated by PlaywriteTester for run ${run.id}\nexport default ${JSON.stringify(config, null, 2)};\n`;
  }

  private finish(id: string, code: number | null) {
    this.processes.delete(id);
    this.shared.runEnded(id);
    this.invariantConfigs.delete(id);
    const run = this.runs.get(id);
    if (!run) return;
    for (const d of run.devices) {
      delete d.waiting;
      for (const t of d.tests) if (t.status === 'running') t.status = 'interrupted';
      if (d.status === 'running' || d.status === 'pending') d.status = d.tests.length ? aggregate(d) : 'skipped';
    }
    if (run.status === 'running') {
      const tests = run.devices.flatMap((d) => d.tests);
      if (tests.length === 0) {
        run.status = 'error';
        run.error = `Playwright exited with code ${code} before running any test; see the console for details`;
      } else {
        run.status = tests.every((t) => t.status === 'passed' || t.status === 'skipped') ? 'passed' : 'failed';
      }
    }
    run.endedAt = Date.now();
    this.log.info(`run ${id}: ${run.status}`);
    this.changed(run, true);
    const linger = setTimeout(() => {
      if (this.runs.get(id) === run) for (const d of run.devices) this.deps.hub.close(d.streamKey);
    }, STREAM_LINGER_MS);
    linger.unref();
    // Test plans go on once its traces' secret values are out.
    const waiters = this.waiters.get(id) ?? [];
    this.waiters.delete(id);
    void this.scrubbed(id).then(() => {
      for (const resolve of waiters) resolve(run);
    });
  }

  private changed(run: RunInfo, flush = false) {
    this.deps.bus.emit({ type: 'run.updated', run });
    clearTimeout(this.saveTimers.get(run.id));
    const save = () => {
      this.saveTimers.delete(run.id);
      try {
        writeFileSync(path.join(this.runDir(run.id), 'run.json'), JSON.stringify(run, null, 2));
      } catch {
        /* run folder removed */
      }
    };
    if (flush) save();
    else this.saveTimers.set(run.id, setTimeout(save, 500));
  }

  private load() {
    for (const id of readdirSync(this.runsDir)) {
      const file = path.join(this.runsDir, id, 'run.json');
      if (!existsSync(file)) continue;
      try {
        const run = JSON.parse(readFileSync(file, 'utf8')) as RunInfo;
        if (run.status === 'running') {
          run.status = 'error';
          run.error = 'the daemon stopped while this run was in progress';
          // It may have stopped before its traces' secret values were scrubbed.
          const dir = path.join(this.runsDir, id);
          for (const rel of readdirSync(dir, { recursive: true, encoding: 'utf8' })) if (rel.endsWith('trace.zip')) this.redactTrace(path.join(dir, rel));
        }
        this.runs.set(run.id, run);
      } catch {
        /* skip corrupt runs */
      }
    }
  }

  /** Removes a run and its files (only ever on the user's request). */
  delete(id: string) {
    const run = this.get(id);
    if (run.status === 'running') throw new ConflictError('the run is still running');
    this.runs.delete(id);
    for (const d of run.devices) this.deps.hub.close(d.streamKey);
    rmSync(this.runDir(id), { recursive: true, force: true });
  }

}

function aggregate(device: RunDevice): TestStatus {
  const statuses = device.tests.map((t) => t.status);
  if (statuses.length === 0) return 'pending';
  if (statuses.includes('running')) return 'running';
  if (statuses.some((s) => s === 'failed' || s === 'timedOut' || s === 'interrupted')) return 'failed';
  if (statuses.every((s) => s === 'skipped')) return 'skipped';
  return 'passed';
}

