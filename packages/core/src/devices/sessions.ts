// Live browser sessions: opening, closing (also when idle), their recorders,
// the routines' variants shown in them, and a routine's screen replayed for the
// Accessibility tab's inspector.
import { randomUUID } from 'node:crypto';
import { runFlowSteps } from '@pwt/shared/instrument';
import { accountSecret, variantOverrides, variantStart, usernameOn, usernamesOn, fillInputs, fillTyped, runCode, type FlowConfig, type Variant, type FlowStep, type RoutineInput, type RecorderAnswer, type RecorderMode, type RecorderPrompt, type RecorderState, type ResolvedDevice, type SessionInfo } from '@pwt/shared';
import type { Workspace } from '../config/workspace.ts';
import type { EventBus } from '../events.ts';
import type { LogHub } from '../logs.ts';
import type { SecretStore } from '../secrets.ts';
import type { TwoFactorCodes } from '../two-factor.ts';
import type { Emulators } from './android/emulator.ts';
import type { DeviceDriver, DeviceSession } from './driver.ts';
import { Recorder } from './recorder.ts';
import type { ScreenHub } from './screen-hub.ts';
import { ConflictError, NotFoundError } from '../errors.ts';

/** Minutes a session may sit with nobody watching before it's closed (PWT_SESSION_IDLE_MINUTES). */
const IDLE_MINUTES = Number(process.env.PWT_SESSION_IDLE_MINUTES ?? 20);
/** A recording with steps waits longer: its steps would be lost. */
const RECORDING_IDLE_FACTOR = 6;

/** Owns all live (human-driven) device sessions. Their screens go through the ScreenHub. */
export class SessionManager {
  private sessions = new Map<string, DeviceSession>();
  /** Per session: how many screens show it, and when someone last watched or used it. */
  private activity = new Map<string, { viewers: number; lastSeen: number }>();
  private sweeper: NodeJS.Timeout;
  private recorders = new Map<string, { recorder: Recorder; prompt: RecorderPrompt | null }>();

  constructor(
    private deps: {
      driver: DeviceDriver;
      /** Android emulators' live screens, and the emulators (a run on one closes its screen). */
      android?: { driver: DeviceDriver; emulators: Emulators };
      bus: EventBus;
      logs: LogHub;
      hub: ScreenHub;
      workspace: () => Workspace;
      /** Entry URL of the active environment: what recorded URLs are made relative to. */
      baseUrl: () => string | undefined;
      /** The running site: accounts' usernames are its own. */
      site: () => string | null;
      secrets: SecretStore;
      /** workspace/flows: where recorded uploads are stored. */
      filesDir: () => string;
      /** Accounts' 2FA codes, for {<account>.code} in replays. */
      codes: TwoFactorCodes;
    },
  ) {
    // The live browser crashed: drop its sessions (the UI sees them close).
    deps.driver.onCrash = () => void this.closeAll().catch(() => {});
    // Every minute (more often when the limit is shorter, e.g. in tests).
    this.sweeper = setInterval(() => void this.closeIdle(), Math.min(60_000, (IDLE_MINUTES * 60_000) / 2));
    this.sweeper.unref();
  }

  /** Closes sessions nobody has watched for a while, so their browser contexts don't run forever. */
  async closeIdle(now = Date.now()) {
    for (const [id, a] of this.activity) {
      if (a.viewers > 0) continue;
      const recording = this.recorders.get(id)?.recorder.getState();
      const hasSteps = !!recording?.active && recording.steps.length > 1;
      const limit = IDLE_MINUTES * 60_000 * (hasSteps ? RECORDING_IDLE_FACTOR : 1);
      if (now - a.lastSeen < limit) continue;
      const label = this.sessions.get(id)?.info().label;
      this.deps.logs.write('core', 'info', `closed live session ${id}${label ? ` (${label})` : ''}: nobody watched it for ${Math.round(limit / 60_000)} min`);
      await this.close(id).catch(() => {});
    }
  }

  list(): SessionInfo[] {
    return [...this.sessions.values()].map((s) => s.info());
  }

  get(id: string): DeviceSession {
    const session = this.sessions.get(id);
    if (!session) throw new NotFoundError(`no session "${id}"`);
    return session;
  }

  async create(deviceId: string, url?: string, label?: string): Promise<SessionInfo> {
    return this.createWithDevice(this.device(deviceId), url, label);
  }

  /** A session for any device, e.g. an exact size from the responsive profiles. */
  async createWithDevice(device: ResolvedDevice, url?: string, label?: string): Promise<SessionInfo> {
    if (label) {
      const existing = [...this.sessions.values()].find((s) => s.info().label === label);
      if (existing) return existing.info();
    }
    const id = randomUUID().slice(0, 8);
    const { bus, logs, hub } = this.deps;
    const driver = device.android ? this.deps.android?.driver : this.deps.driver;
    if (!driver) throw new ConflictError('Android emulators aren’t available here');
    const session = await driver.createSession({
      id,
      device,
      url,
      label,
      hooks: {
        onUpdate: () => this.sessions.has(id) && bus.emit({ type: 'session.updated', session: session.info() }),
        onConsole: (level, text) => logs.write(`browser:${id}`, level, text),
        onFrame: (jpeg) => hub.publish(id, jpeg),
      },
    });
    // Only stream while someone is watching; input from viewers drives the page.
    this.activity.set(id, { viewers: 0, lastSeen: Date.now() });
    const seen = (viewers?: number) => {
      const a = this.activity.get(id);
      if (!a) return;
      if (viewers !== undefined) a.viewers = viewers;
      a.lastSeen = Date.now();
    };
    hub.open(id, {
      onViewers: (count) => {
        seen(count);
        void (count > 0 ? session.startScreencast() : session.stopScreencast()).catch(() => {});
      },
      onInput: (input) => {
        seen();
        session.input(input);
      },
    });
    this.sessions.set(id, session);
    // A run on its emulator starts Chrome afresh: this screen closes.
    if (device.android) this.deps.android?.emulators.onRun(device, () => void this.close(id));
    const info = session.info();
    bus.emit({ type: 'session.updated', session: info });
    logs.write('core', 'info', `session ${id} opened on ${device.name}`);
    return info;
  }

  setLabel(id: string, label: string | undefined) {
    this.get(id).setLabel?.(label);
  }

  async setDevice(id: string, deviceId: string) {
    await this.get(id).setDevice(this.device(deviceId));
  }

  async close(id: string) {
    const session = this.sessions.get(id);
    if (!session) return;
    this.sessions.delete(id);
    this.recorders.delete(id);
    this.activity.delete(id);
    this.deps.hub.close(id);
    await session.close();
    this.deps.bus.emit({ type: 'session.closed', sessionId: id });
  }

  async closeAll() {
    await Promise.all([...this.sessions.keys()].map((id) => this.close(id)));
  }

  // ── recording ───────────────────────────────────────────────────────────

  recorderState(id: string): RecorderState {
    return this.recorderFor(id).recorder.getState();
  }

  startRecording(id: string, steps?: FlowStep[]) {
    this.recorderFor(id).recorder.start(steps);
  }

  stopRecording(id: string) {
    this.recorders.get(id)?.recorder.stop();
  }

  setRecorderMode(id: string, mode: RecorderMode) {
    this.recorderFor(id).recorder.setMode(mode);
  }

  setRecordedSteps(id: string, steps: FlowStep[]) {
    this.recorderFor(id).recorder.setSteps(steps);
  }

  addCheckpoint(id: string, name: string) {
    this.recorderFor(id).recorder.addCheckpoint(name);
  }

  addUrlCheck(id: string) {
    this.recorderFor(id).recorder.addUrlCheck();
  }

  async answerRecorder(id: string, answer: RecorderAnswer) {
    const slot = this.recorderFor(id);
    await slot.recorder.answer(answer, slot.prompt);
  }

  /**
   * Shows one of a routine's variants (the editor's "Show me"): the browser
   * replays to the first step making one of its requests, its changes in
   * place; checks recorded then are the variant's.
   */
  showVariant(id: string, variant: Variant, inputs: RoutineInput[] = []) {
    const { recorder } = this.recorderFor(id);
    const session = this.get(id);
    void recorder.showVariant({
      variant,
      ...this.replayValues(inputs),
      apply: (on) => session.setOverrides(on ? variantOverrides(variant) : null),
    });
  }

  /** Done showing the variant: the backend answers again; the variant's checks as recorded. */
  async endVariant(id: string): Promise<FlowStep[]> {
    const session = this.get(id);
    return this.recorderFor(id).recorder.endVariant(() => session.setOverrides(null));
  }

  /**
   * The Accessibility tab's inspector: the browser replays a routine (as one of
   * its variants, with its changes from its first step on) up to the screen
   * ending at `step` (an index into what that run plays), from a clean start.
   */
  async showScreen(id: string, opts: { flow: FlowConfig; variant?: Variant; steps: FlowStep[]; step: number }) {
    const session = this.get(id);
    const page = session.playwrightPage();
    const { inputs, fill } = this.replayValues(opts.flow.inputs ?? []);
    await session.setOverrides(null);
    await page.context().clearCookies();
    await page.evaluate(() => (localStorage.clear(), sessionStorage.clear())).catch(() => {}); // about:blank has no storage
    page.setDefaultTimeout(10_000);
    const play = (steps: FlowStep[]) =>
      runFlowSteps(page, steps, { group: async (_name, body) => body(), baseURL: this.deps.baseUrl(), secrets: this.deps.secrets.all(), filesDir: this.deps.filesDir(), inputs, fill });
    // Checks only wait for the screen here: one that doesn't hold (a new {run} code) doesn't stop it.
    const until = opts.steps.slice(0, opts.step + 1).map((s) => (s.action === 'expect' ? { ...s, optional: true } : s));
    // A variant's changes apply from its checkpoint on (the step that makes one of its requests).
    const from = opts.variant ? until.findIndex((s) => s.action === 'checkpoint' && s.name === `Variant: ${opts.variant!.name}`) : -1;
    if (opts.variant && from >= 0 && variantStart(opts.flow, opts.variant) >= 0) {
      await play(until.slice(0, from));
      await session.setOverrides(variantOverrides(opts.variant));
      await play(until.slice(from));
    } else {
      await play(until);
    }
    // Answers arrive a moment after the step that asked.
    await page.waitForLoadState('networkidle', { timeout: 3_000 }).catch(() => {});
  }

  setVariantSteps(id: string, steps: FlowStep[]) {
    this.recorderFor(id).recorder.setVariantSteps(steps);
  }

  /** A replay's values and placeholders, as a run has them: a new {run}, the accounts' usernames, passwords and fresh 2FA codes. */
  private replayValues(inputs: RoutineInput[]) {
    const ctx = { run: runCode(), at: new Date(), usernames: usernamesOn(this.deps.workspace().accounts.values(), this.deps.site()) };
    return {
      inputs: fillInputs(inputs, ctx),
      fill: (text: string) => fillTyped(text, { ...ctx, password: (account) => this.deps.secrets.get(accountSecret(account, 'password')), code: (account) => this.deps.codes.fresh(account) }),
    };
  }

  /** Plays the recorded steps again, with the routine's values (as the editor has them now) filled in. */
  replayRecording(id: string, inputs: RoutineInput[] = []) {
    const { inputs: values, fill } = this.replayValues(inputs);
    void this.recorderFor(id).recorder.replay(values, fill);
  }

  private recorderFor(id: string) {
    let slot = this.recorders.get(id);
    if (slot) return slot;
    const session = this.get(id);
    if (!session.playwrightPage || !session.setInterceptor) throw new Error('this device cannot record');
    const { bus, logs } = this.deps;
    const recorder = new Recorder({
      sessionId: id,
      page: () => session.playwrightPage!(),
      baseUrl: this.deps.baseUrl,
      emit: (state) => bus.emit({ type: 'recorder.updated', state }),
      prompt: (prompt) => {
        if (slot) slot.prompt = prompt;
        bus.emit({ type: 'recorder.prompt', sessionId: id, prompt });
      },
      log: logs.scoped('recorder'),
      secrets: this.deps.secrets,
      filesDir: this.deps.filesDir(),
      fill: (text) => this.replayValues([]).fill(text),
      accounts: () =>
        [...this.deps.workspace().accounts.values()].map((a) => ({
          id: a.id,
          username: usernameOn(a, this.deps.site()),
          password: this.deps.secrets.get(accountSecret(a.id, 'password')),
          recentCodes: () => this.deps.codes.recent(a.id),
          codeTyped: (code) => this.deps.codes.typed(a.id, code),
        })),
    });
    slot = { recorder, prompt: null };
    this.recorders.set(id, slot);
    session.setInterceptor(recorder);
    return slot;
  }

  private device(deviceId: string) {
    const device = this.deps.workspace().devices.get(deviceId);
    if (!device) throw new NotFoundError(`unknown device "${deviceId}"`);
    return device;
  }
}

