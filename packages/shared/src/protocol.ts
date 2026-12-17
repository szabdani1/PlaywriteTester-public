// Runtime state and the wire protocol between the core daemon and its clients.
import type { A11yScreen, VisionSettings } from './a11y.ts';
import type { AndroidDevice, AndroidImage } from './android.ts';
import type {
  AccountConfig,
  CheckConfig,
  CheckInput,
  DataReset,
  DeviceConfig,
  EnvironmentConfig,
  FlowStep,
  InputMode,
  InvariantsConfig,
  ProjectConfig,
  RoutineInput,
  RunInput,
  VariantChange,
} from './config.ts';

/** An Android emulator the app uses, and what it's doing. */
export interface EmulatorInfo {
  deviceId: string;
  name: string;
  /** making: made (once); booting: Android starts (about half a minute); preparing: its settings; ready; stopping. */
  state: 'making' | 'booting' | 'preparing' | 'ready' | 'stopping';
  since: number;
  serial?: string;
  /** Started elsewhere (Android Studio): used, never stopped by the app. */
  adopted?: boolean;
  /** A run uses it now. */
  inRun?: boolean;
}

/** The Android tab: the tools, Android versions, the Android devices and their emulators. */
export interface AndroidState {
  /** Where everything is (PWT_ANDROID_HOME, or the user's folder). */
  home: string;
  /** The tools are complete; else what's missing. */
  ready: boolean;
  missing?: string;
  /** Whether the emulator gets hardware acceleration (unknown before the tools are installed). */
  acceleration?: { ok: boolean; text: string };
  /** Installed and offered versions, newest first. */
  versions: AndroidVersionInfo[];
  /** Google's list of versions could be read (offline: the installed ones and the last list seen). */
  online: boolean;
  devices: AndroidDeviceInfo[];
  /** The install running now, or the last one. */
  job?: AndroidJob;
}

export interface AndroidDeviceInfo {
  id: string;
  name: string;
  android: AndroidDevice;
  /** Its Android version is installed. */
  installed: boolean;
  /** Its emulator, when the app has it running (or starting). */
  emulator?: EmulatorInfo;
}

export interface AndroidVersionInfo extends Pick<AndroidImage, 'version' | 'api'> {
  installed: boolean;
  /** The download, when it's offered. */
  bytes?: number;
  /** Ids of the devices that run it. */
  devices: string[];
}

/** Installing the tools or a version, or asking Windows for its hypervisor: in the background, with progress. */
export interface AndroidJob {
  id: string;
  kind: 'tools' | 'version' | 'hypervisor';
  title: string;
  status: 'running' | 'done' | 'failed';
  step?: string;
  /** How far the step is, 0–100, when the tool says. */
  percent?: number;
  /** The last lines of the tools' output. */
  lines: string[];
  error?: string;
  startedAt: number;
  endedAt?: number;
}

/** A rectangle on the page (CSS pixels). */
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

// ── Workspace ──────────────────────────────────────────────────────────────

export interface ConfigIssue {
  file: string;
  message: string;
}

export interface RoutineInfo {
  id: string;
  name: string;
  file: string;
  /** spec = Playwright code in workspace/routines; flow = recorded steps in workspace/flows. */
  kind: 'spec' | 'flow';
  flowId?: string;
  stepCount?: number;
  /** The sizes and input it runs with on its own (recorded routines). */
  sizes?: string[];
  input?: RunInput;
  /** Its variants (each runs too). */
  variants?: number;
  /** Its values (a test plan shares those with the same name). */
  inputs?: RoutineInput[];
}

/** A routine or check moved to workspace/archive: hidden and not runnable, but restorable. */
export interface ArchivedItem {
  kind: 'flow' | 'spec' | 'check';
  /** The id it had (and gets back when restored), e.g. "flow/menu-sign-in", "shop/checkout", "full-regression". */
  id: string;
  name: string;
  /** Path inside workspace/archive, e.g. "flows/menu-sign-in.yaml"; identifies the item. */
  path: string;
  archivedAt: number;
}

/** An app tested here: workspace/apps/<id>/. */
export interface AppEntry {
  id: string;
  name: string;
}

export interface WorkspaceSnapshot {
  /** The app picked (the pages show its things); and every app. */
  app: AppEntry;
  apps: AppEntry[];
  /** The app's folder. */
  root: string;
  dataDir: string;
  projects: ProjectConfig[];
  environments: EnvironmentConfig[];
  devices: ResolvedDevice[];
  routines: RoutineInfo[];
  /** workspace/plans/*.yaml: the test plans. */
  checks: CheckConfig[];
  archived: ArchivedItem[];
  issues: ConfigIssue[];
  /** workspace/accounts.yaml (passwords and 2FA keys are secrets: GET /api/accounts says whether they're set). */
  accounts: AccountConfig[];
}

/** An account as the UI sees it (GET /api/accounts): never its password or 2FA key, only whether they're set. */
export interface AccountInfo extends AccountConfig {
  /** unreadable: saved by another Windows user or on another PC: enter it again. */
  password: 'set' | 'missing' | 'unreadable';
  twoFactor: 'set' | 'none' | 'unreadable' | 'invalid';
  /** Why the 2FA key can't make codes (twoFactor: invalid). */
  twoFactorError?: string;
  /** Sites with their own values: which ones they have. */
  siteValues?: Record<string, { username?: string; password: boolean; twoFactor: boolean }>;
}

/** An account's current 2FA code, as its authenticator app shows it. */
export interface TwoFactorCode {
  code: string;
  /** How long it still lasts. */
  remainingMs: number;
  periodMs: number;
}

/** The running daemon (GET /api/app). */
export interface AppInfo {
  version: string;
  /** Hash of the code it runs (sources, built UI, package-lock.json). */
  build: string;
  pid: number;
  startedAt: number;
  /** The code on disk changed since it started: a restart runs the new version. */
  outdated: boolean;
  /** Started by the launcher, which starts it again (POST /api/app/restart). */
  restartable: boolean;
}

// ── Environment runtime ────────────────────────────────────────────────────

export type ServiceStatus =
  | 'pending'
  | 'preparing'
  | 'starting'
  | 'healthy'
  | 'running'
  | 'failed'
  | 'stopping'
  | 'stopped';

export type EnvStatus = 'idle' | 'starting' | 'running' | 'degraded' | 'stopping' | 'failed';

export interface ServiceState {
  key: string; // "projectId/serviceId"
  projectId: string;
  serviceId: string;
  name: string;
  runner: 'process' | 'compose';
  status: ServiceStatus;
  message?: string;
  url?: string;
}

export interface ProjectCheckout {
  projectId: string;
  branch: string;
  path: string;
  commit?: string;
  /** For "@working": the branch checked out in the repo when the run started. */
  ref?: string;
  /** For "@working": there were uncommitted changes when the run started. */
  dirty?: boolean;
}

export interface EnvState {
  envId: string | null;
  status: EnvStatus;
  checkouts: ProjectCheckout[];
  services: ServiceState[];
  startedAt?: number;
  error?: string;
  /** True while a data reset is running. */
  resetting?: boolean;
}

export interface ActivateEnvRequest {
  /** Per-project branch overrides for this activation. */
  branches?: Record<string, string>;
}

// ── Logs ───────────────────────────────────────────────────────────────────

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogEntry {
  id: number;
  ts: number;
  /** e.g. "core", "env", "demo-shop/web", "browser" */
  source: string;
  level: LogLevel;
  text: string;
}

// ── Devices & live sessions ────────────────────────────────────────────────

export type DeviceCategory = 'desktop' | 'tablet' | 'phone';

export interface ResolvedDevice {
  id: string;
  name: string;
  category: DeviceCategory;
  viewport: { width: number; height: number };
  deviceScaleFactor: number;
  isMobile: boolean;
  hasTouch: boolean;
  userAgent?: string;
  /** An Android emulator: Chrome on Android, real taps and the real keyboard. */
  android?: AndroidDevice;
  /** Kept for reference: what the user wrote. */
  source?: DeviceConfig;
}

export interface SessionInfo {
  id: string;
  device: ResolvedDevice;
  url: string;
  title: string;
  createdAt: number;
  /** e.g. "editor:checkout" for the routine editor's browser. */
  label?: string;
  /** Low-vision simulation and accessibility settings (the Accessibility tab's inspector); absent: normal. */
  vision?: VisionSettings;
}

export interface CreateSessionRequest {
  deviceId: string;
  url?: string;
  /** Sessions with a label are reused: creating one again returns the existing session. */
  label?: string;
}

/** Messages the UI sends over a session's screen socket. Coordinates are CSS px in the viewport. */
export type ScreenInput =
  | { type: 'mouse'; action: 'move' | 'down' | 'up'; x: number; y: number; button?: 'left' | 'middle' | 'right' }
  | { type: 'wheel'; x: number; y: number; deltaX: number; deltaY: number }
  | { type: 'key'; action: 'down' | 'up'; key: string }
  | { type: 'text'; text: string };

// ── Routine runs ───────────────────────────────────────────────────────────

export type RunStatus = 'running' | 'passed' | 'failed' | 'cancelled' | 'error';
export type TestStatus = 'pending' | 'running' | 'passed' | 'failed' | 'timedOut' | 'skipped' | 'interrupted';

/** One `test.step` of a routine. */
export interface RunStep {
  id: string;
  title: string;
  depth: number;
  status: 'running' | 'passed' | 'failed';
  durationMs?: number;
  error?: string;
}

/** Something the page did that a routine didn't ask for: collected on every run. */
export interface InvariantFinding {
  kind: 'pageError' | 'consoleError' | 'failedRequest' | 'clientError' | 'touch';
  message: string;
  /** Page path where it happened. */
  url?: string;
  /** e.g. the step it happened in. */
  detail?: string;
  count: number;
  /** How much it counts, from the run's invariant levels. */
  level: 'fail' | 'warn';
}

export interface RunTest {
  id: string;
  title: string;
  status: TestStatus;
  durationMs?: number;
  error?: string;
  steps: RunStep[];
  /** Paths relative to the run folder. */
  trace?: string;
  screenshot?: string;
  /** Page errors, console errors, failed requests (see InvariantFinding). */
  invariants?: InvariantFinding[];
  /** A variant's run: how the page looked at the end (its text, a message it showed, a spinner). */
  endState?: { text: number; message?: string; busy: boolean; url?: string };
  /** Keyboard-only runs: how each mouse action of the routine was done by keyboard. */
  keyboard?: KeyboardAction[];
  /** Its screens (recorded routines: each checkpoint, once its steps passed), checked for accessibility. */
  a11y?: A11yScreen[];
  /** An Android run: the whole device screen right after each step (and at the one that failed), the keyboard included. */
  deviceSteps?: DeviceStep[];
}

/** One step of an Android run, and the device's screen right after it. */
export interface DeviceStep {
  /** Its index in what the run played. */
  step: number;
  checkpoint: string;
  /** "Tap getByRole('button', { name: 'Sign in' })" */
  title: string;
  /** What it did (the routine step's action), on what, with what ("{ben.username}", "visible"). */
  action: FlowStep['action'];
  target?: string;
  detail?: string;
  /** Where its real tap landed and the element's box then (screen px). */
  point?: { x: number; y: number };
  box?: Box;
  /** When it started (ms since 1970). */
  startedAt: number;
  status: 'passed' | 'failed';
  error?: string;
  /** A file of the run. */
  picture: string;
  /** When it was taken (ms since 1970). */
  at: number;
}

/** One action of a keyboard-only run (see CreateRunRequest.input). */
export interface KeyboardAction {
  /** click, fill, check, select, hover… */
  action: string;
  /** The routine's locator, e.g. getByRole('button', { name: 'Pay' }). */
  target: string;
  /** Tab presses it took to get there. */
  tabs: number;
  /** They were Shift+Tab (it was above the focus). */
  backwards?: boolean;
  /** The key that did it (Enter, Space, type…), if any. */
  key?: string;
  ok: boolean;
  /** Why a keyboard user gets stuck here. */
  problem?: string;
}

export interface RunDevice {
  device: ResolvedDevice;
  status: TestStatus;
  tests: RunTest[];
  /** Key of the live screen channel (/ws/screen/:key). */
  streamKey: string;
  /** What it waits for before it can go on (an account's next 2FA code), and until when. */
  waiting?: { text: string; until: number };
}

export interface RunInfo {
  id: string;
  /** The app it ran (workspace/apps/<app>/): it shows only there. */
  app: string;
  routineId: string;
  routineName: string;
  envId: string | null;
  baseUrl: string;
  /** Pause (ms) Playwright makes around each input event; see CreateRunRequest.slowMo. */
  slowMo: number;
  /** How the run worked the page (see CreateRunRequest.input); absent: the mouse. */
  input?: 'keyboard' | 'touch';
  /** Exactly which commits were tested. */
  checkouts: ProjectCheckout[];
  status: RunStatus;
  createdAt: number;
  endedAt?: number;
  error?: string;
  devices: RunDevice[];
  /** Set when the run is one routine of a check run. */
  checkRunId?: string;
  /** The values it typed and checked, filled in ({run}…), by name. */
  inputs?: Record<string, string>;
  /** Run as one of its variants. */
  variant?: { id: string; name: string };
  /** What it kept: compact (no screen recording, a 1× final picture); absent: full. */
  detail?: 'compact';
}

/**
 * The visual path of one test on one device, rebuilt from its Playwright trace:
 * every action and assertion with screenshots from right before and after it,
 * and where it clicked.
 */
export interface RunPath {
  /** Viewport in CSS px; points and boxes are in this coordinate space. */
  viewport: { width: number; height: number };
  steps: PathStep[];
  durationMs: number;
}

export interface PathStep {
  id: string;
  title: string;
  depth: number;
  status: 'passed' | 'failed';
  startMs: number;
  durationMs: number;
  entries: PathEntry[];
}

export type PathEntryKind = 'interaction' | 'navigation' | 'assertion' | 'other';

export interface PathEntry {
  id: string;
  kind: PathEntryKind;
  /** e.g. "Click", "Fill \"ada@example.com\"", "Expect \"toBeVisible\"" */
  title: string;
  /** The locator, e.g. "getByRole('button', { name: 'Add to cart' })" */
  target?: string;
  /** Expected value of an assertion, or the chosen option(s) of a select. */
  detail?: string;
  startMs: number;
  durationMs: number;
  error?: string;
  /** Where the pointer went, and the element's box at that moment (viewport px). */
  point?: { x: number; y: number };
  box?: { x: number; y: number; width: number; height: number };
  urlBefore?: string;
  urlAfter?: string;
  /** Image paths relative to the run folder. */
  before?: string;
  after?: string;
  /**
   * True when the main image is an exact DOM snapshot of the moment (the action
   * for interactions, the check for assertions) rather than a screen-recording frame.
   */
  exact?: boolean;
}

export interface CreateRunRequest {
  routineId: string;
  deviceIds: string[];
  /** Run the environment's reset hooks first. */
  reset?: boolean;
  /**
   * Pause (ms) around each mouse/keyboard event. Makes runs easy to follow live,
   * and gives the screen recording time to capture the exact moment of each click.
   */
  slowMo?: number;
  /**
   * How the run works the page (default: the mouse).
   * keyboard: no mouse at all; each click becomes Tab until the element has
   *   focus, then Enter or Space; fields are reached by Tab and typed into. A
   *   step fails where a keyboard user gets stuck.
   * touch (touch devices only): clicks are taps, fields are tapped before
   *   typing, and a step that hovers is a finding (touch users can't hover).
   */
  input?: InputMode;
  /** Internal: the check run this run belongs to. */
  checkRunId?: string;
  /** The levels of what the page does unasked (a test plan's). */
  invariants?: Partial<InvariantsConfig>;
  /** The routine's values, filled in (a test plan fills them once for all its routines); without them, the run fills its routine's own. */
  inputs?: Record<string, string>;
  /** Run as one of its variants (its id): its requests answer that way, and the variant's checks run instead of the rest. */
  variant?: string;
  /** {run} (a test plan's, shared by its routines); without it, the run makes its own. */
  runCode?: string;
  /** What it keeps (a test plan's `detail`); absent: full. */
  detail?: 'compact' | 'full';
  /** Check each screen's accessibility (a test plan's `accessibility`; never by keyboard: the click pass checks the same screens). */
  a11y?: boolean;
}

// ── Test plans (checks) ───────────────────────────────────────────────────────

export interface CheckSelection {
  routineId: string;
  routineName: string;
  /** Its own reset setting from the test plan's routines (overrides the test plan's). */
  reset?: boolean;
}

export type CheckItemStatus = 'pending' | 'resetting' | 'running' | 'passed' | 'failed' | 'skipped' | 'cancelled' | 'error';

/** One routine of a check run. */
export interface CheckRunItem extends CheckSelection {
  /** Which of the check run's passes this is (an index). */
  pass: number;
  /** As one of its variants; absent: the default (as recorded). */
  variant?: { id: string; name: string };
  /** Whether the data is reset right before this routine. */
  reset: boolean;
  status: CheckItemStatus;
  runId?: string;
  error?: string;
}

export interface CheckProblem {
  severity: 'fail' | 'warn';
  kind: 'run' | InvariantFinding['kind'];
  message: string;
  routineId?: string;
  routineName?: string;
  /** Devices it happened on. */
  devices?: string[];
  /** The pass's input, when it isn't the mouse. */
  input?: 'keyboard' | 'touch';
  runId?: string;
  count?: number;
  /** The page path, the failing step, or the element. */
  detail?: string;
  /** The variant its run was. */
  variant?: string;
}

export type CheckStatus = 'waiting' | 'running' | 'passed' | 'warning' | 'failed' | 'cancelled' | 'error';

export interface CheckRunInfo {
  id: string;
  /** The app it ran (workspace/apps/<app>/): it shows only there. */
  app: string;
  /** null: a one-off check (e.g. "Run all" on the Routines page), not saved. */
  checkId: string | null;
  checkName: string;
  status: CheckStatus;
  /** The routines it runs, in order (filled in when it starts). */
  items: CheckRunItem[];
  problems: CheckProblem[];
  /** Why it errored, in words. */
  note?: string;
  envId: string | null;
  /** The ways it runs its routines (click: the mouse, or taps on touch sizes; the keyboard). */
  passes: { input: InputMode; devices: string[] }[];
  slowMo: number;
  reset: DataReset;
  stopOnFailure: boolean;
  /** {run} in its routines' values: the same for all of them. */
  runCode?: string;
  createdAt: number;
  startedAt?: number;
  endedAt?: number;
}

/** A test run for lists (GET /api/check-runs): without its items (a big test plan has thousands), with what lists show of them. */
export type CheckRunSummary = Omit<CheckRunInfo, 'items' | 'problems'> & {
  total: number;
  done: number;
  failed: number;
  /** Its routines, in order. */
  routineIds: string[];
  /** The run going on now (the first, when several are). */
  now?: { routineName: string; variant?: string };
};

export interface CreateCheckRunRequest {
  /** Run a saved check… */
  checkId?: string;
  /** …or a one-off one (id optional; it runs by hand). */
  check?: Omit<CheckInput, 'id'> & { id?: string };
}


/** What the reporter inside the Playwright Test process sends back to the daemon. */
export type RunReportEvent =
  | { type: 'testBegin'; device: string; testId: string; title: string }
  | { type: 'stepBegin'; device: string; testId: string; stepId: string; title: string; depth: number }
  | { type: 'stepEnd'; device: string; testId: string; stepId: string; durationMs: number; error?: string }
  | {
      type: 'testEnd';
      device: string;
      testId: string;
      status: TestStatus;
      durationMs: number;
      error?: string;
      attachments: { name: string; path: string }[];
    }
  | { type: 'end'; status: string };

// ── Recorder ──────────────────────────────────────────────────────────────

export type RecorderMode = 'record' | 'assert' | 'paused';
export type StepRunState = 'running' | 'passed' | 'failed' | 'skipped';

export interface RecorderState {
  sessionId: string;
  active: boolean;
  mode: RecorderMode;
  steps: FlowStep[];
  replay?: { running: boolean; states: Record<number, StepRunState>; error?: string };
  /** The API requests each step made (by its index), seen while recording and in replays: what variants change. */
  requests?: Record<number, StepRequest[]>;
  /**
   * Showing a variant: the browser replayed to the first step making one of
   * its requests, its changes in place; steps recorded now (checks) are the
   * variant's.
   */
  variant?: { id: string; name: string; changes: VariantChange[]; steps: FlowStep[]; ready: boolean; error?: string };
}

/** An API request a step made (the same endpoint once, counted), with what it sent and got the last time. */
export interface StepRequest {
  /** "POST /api/messages" */
  key: string;
  /** The full URL it went to. */
  url?: string;
  status?: number;
  failed?: boolean;
  count: number;
  /** What it sent (JSON or text, the first 8 KB). */
  requestBody?: string;
  /** Its answer's headers and text (JSON or text, the first 8 KB): a variant's answer starts from them. */
  headers?: Record<string, string>;
  body?: string;
  contentType?: string;
}

/** flows/<id>.calls.json: what each request of a routine sent and got when it was last recorded or replayed (secret values replaced), by its key. */
export type RecordedCalls = Record<string, StepRequest>;

/** Questions the recorder asks the UI; x/y are viewport coordinates of the element. */
export type RecorderPrompt =
  | {
      kind: 'select';
      target: string;
      options: { value: string; label: string; selected: boolean }[];
      x: number;
      y: number;
    }
  | {
      kind: 'assert';
      target: string;
      text: string;
      value?: string;
      count: number;
      x: number;
      y: number;
    }
  | { kind: 'upload'; target: string; multiple: boolean; accept?: string; x: number; y: number }
  /** A text field was clicked: type one of the variables into it (an account's username, password, 2FA code; the routine's own). Typing by hand closes it. */
  | { kind: 'type'; target: string; x: number; y: number };

export type RecorderAnswer =
  | { kind: 'select'; value: string }
  | { kind: 'assert'; assert: 'visible' | 'hidden' | 'text' | 'value' | 'count'; value?: string | number }
  | { kind: 'upload'; files: { name: string; base64: string }[] }
  /** Types a variable: an account's ({anna.password}), or the routine's own (`input`: its name, `value`: its text). */
  | { kind: 'type'; value: string; input?: string }
  | { kind: 'cancel' };

// ── Server → client events (the /ws channel) ───────────────────────────────

export type ServerEvent =
  | { type: 'hello'; version: string; build: string }
  /** The daemon is about to exit: restarting (a new version comes up) or quitting. */
  | { type: 'app.stopping'; restart: boolean; reason: string }
  | { type: 'workspace.changed' }
  /** The Android emulators the app uses, and what each is doing. */
  | { type: 'emulators'; emulators: EmulatorInfo[] }
  /** An Android install's progress. */
  | { type: 'android.job'; job: AndroidJob }
  | { type: 'env.state'; state: EnvState }
  | { type: 'log'; entry: LogEntry }
  | { type: 'session.updated'; session: SessionInfo }
  | { type: 'session.closed'; sessionId: string }
  | { type: 'run.updated'; run: RunInfo }
  | { type: 'check.updated'; run: CheckRunInfo }
  | { type: 'recorder.updated'; state: RecorderState }
  | { type: 'recorder.prompt'; sessionId: string; prompt: RecorderPrompt | null };
