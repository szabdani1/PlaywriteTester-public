// The daemon: creates every service and wires them together (the composition
// root), and stops them on exit.
import { cpSync, existsSync, watch } from 'node:fs';
import path from 'node:path';
import { createServer } from './api/server.ts';
import { AppState, VERSION } from './app.ts';
import { ChecksManager } from './checks/manager.ts';
import { Apps } from './config/apps.ts';
import { Workspace } from './config/workspace.ts';
import { ChromiumDriver } from './devices/chromium.ts';
import { ScreenHub } from './devices/screen-hub.ts';
import { SessionManager } from './devices/sessions.ts';
import { EnvironmentOrchestrator } from './env/orchestrator.ts';
import { ProcessRegistry } from './env/proc.ts';
import { EventBus } from './events.ts';
import { LogHub } from './logs.ts';
import { resolvePaths } from './paths.ts';
import { Emulators } from './devices/android/emulator.ts';
import { AndroidLiveDriver } from './devices/android/live.ts';
import { AndroidManager } from './devices/android/manager.ts';
import { RunManager } from './runs/manager.ts';
import { TraceBrowser } from './runs/trace-browser.ts';
import { SecretStore } from './secrets.ts';
import { TwoFactorCodes } from './two-factor.ts';

const PORT = Number(process.env.PWT_PORT ?? 4317);

const paths = resolvePaths();
const bus = new EventBus();
const logs = new LogHub(bus);
const log = logs.scoped('core');

// Background work (a page closing mid-read, a disk error) must not take the whole
// app down: log it where the user looks and keep running.
const describeError = (e: unknown) => (e instanceof Error ? (e.stack ?? e.message) : String(e));
process.on('unhandledRejection', (reason) => log.error(`unexpected error (the app keeps running): ${describeError(reason)}`));
process.on('uncaughtException', (err) => log.error(`unexpected error (the app keeps running): ${describeError(err)}`));

const procs = new ProcessRegistry(paths.run, logs, log);
await procs.reapOrphans();
// The build that runs, and the copy of the UI it serves (taken now).
const appState = new AppState(paths, VERSION, process.env.PWT_LAUNCHER === '1');

// A release's first start: a new workspace from its templates.
if (paths.templates && !existsSync(paths.workspace)) {
  cpSync(paths.templates, paths.workspace, { recursive: true });
  log.info(`made a new workspace in ${paths.workspace}`);
}

// The apps tested here (workspace/apps/<app>/); the picked one is the workspace the pages show.
const apps = new Apps(paths.workspace, paths.data);
const loadApp = () => Workspace.load(apps.folder(apps.current()), paths.data, paths.workspace);
let workspace = loadApp();
const reportIssues = () => {
  for (const issue of workspace.issues) log.warn(`config: ${issue.file}: ${issue.message}`);
};
reportIssues();

const orchestrator = new EnvironmentOrchestrator({ workspace: () => workspace, paths, logs, bus, procs });
const driver = new ChromiumDriver(logs.scoped('browser'), { headless: process.env.PWT_HEADED !== '1' });
const hub = new ScreenHub();
const activeEntryUrl = () => {
  const { envId } = orchestrator.getState();
  return envId ? workspace.environments.get(envId)?.entryUrl : undefined;
};
const secrets = new SecretStore(() => path.join(workspace.root, 'secrets.local.yaml'), () => orchestrator.getState().envId, (text) => log.warn(text));
// No secret value in a log line (a backend logging request bodies, a routine's own output).
logs.redactWith((text) => secrets.redact(text));
const codes = new TwoFactorCodes(secrets);
const flowsDir = () => path.join(workspace.root, 'flows');
// Android emulators: started when a run on an Android size (or a live Android screen) needs one, stopped with the app.
const emulators = new Emulators({ procs, logs, bus });

const sessions = new SessionManager({
  driver,
  android: { driver: new AndroidLiveDriver(emulators), emulators },
  bus,
  logs,
  hub,
  workspace: () => workspace,
  baseUrl: activeEntryUrl,
  site: () => orchestrator.getState().envId,
  secrets,
  filesDir: flowsDir,
  codes,
});
// One headless browser renders snapshots from run traces (a run's path).
const traces = new TraceBrowser(`http://127.0.0.1:${PORT}`, logs.scoped('traces'));

const runs = new RunManager({
  paths,
  workspace: () => workspace,
  orchestrator,
  procs,
  hub,
  bus,
  logs,
  secrets,
  daemonUrl: `http://127.0.0.1:${PORT}`,
  traces,
  emulators,
});

const checks = new ChecksManager({
  paths,
  workspace: () => workspace,
  orchestrator,
  runs,
  bus,
  logs,
});

async function reloadWorkspace() {
  workspace = loadApp();
  log.info(`workspace reloaded (${workspace.issues.length} issue${workspace.issues.length === 1 ? '' : 's'})`);
  reportIssues();
  bus.emit({ type: 'workspace.changed' });
}

/** Picks another app: the running site (the other app's) stops, its live browsers close. */
async function useApp(id: string) {
  if (id === workspace.app.id) return;
  apps.use(id);
  await orchestrator.stop();
  await sessions.closeAll();
  await reloadWorkspace();
  log.info(`now on the app "${workspace.app.name}"`);
}

// Pick up YAML edits automatically (not git's own bookkeeping in .git/).
let reloadTimer: NodeJS.Timeout | undefined;
try {
  watch(paths.workspace, { recursive: true }, (_event, file) => {
    if (file && /^\.git([\\/]|$)/.test(String(file))) return;
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => void reloadWorkspace().catch((e) => log.error(String(e))), 300);
  });
} catch {
  log.warn('could not watch the workspace folder; use "Reload" in the UI after editing config');
}

// The Android tab: the tools, versions, devices and their emulators.
const android = new AndroidManager({ emulators, workspace: () => workspace, devicesRoot: paths.workspace, reloadWorkspace, bus, logs });

const server = await createServer({
  paths,
  bus,
  logs,
  workspace: () => workspace,
  reloadWorkspace,
  apps,
  useApp,
  orchestrator,
  sessions,
  runs,
  checks,
  android,
  hub,
  secrets,
  codes,
  onClients: (count) => appWindows(count),
  app: appState,
  quit: (reason, restart) => void shutdown(reason, restart ? RESTART_CODE : 0),
});
try {
  await server.listen({ port: PORT, host: '127.0.0.1' });
} catch (err) {
  const inUse = (err as NodeJS.ErrnoException).code === 'EADDRINUSE';
  log.error(
    inUse
      ? `port ${PORT} is already in use by another program. Close it, or start PlaywriteTester on another port with PWT_PORT (e.g. PWT_PORT=4320).`
      : `could not start the server: ${(err as Error).message}`,
  );
  await orchestrator.stop().catch(() => {});
  process.exit(1);
}
log.info(`daemon v${VERSION} (build ${appState.build}) listening on http://localhost:${PORT} (workspace: ${paths.workspace})`);

/** Exit code that asks the launcher to start the app again. */
const RESTART_CODE = 75;

// Started as an app (the launcher sets PWT_EXIT_WHEN_CLOSED): quit when the last app window
// closes. A reload reconnects within the grace period, so it doesn't count. If no window
// ever connects (it failed to open, or was closed while loading), quit too.
const EXIT_GRACE_MS = Number(process.env.PWT_EXIT_GRACE_MS ?? 5_000);
const WINDOW_WAIT_MS = Number(process.env.PWT_WINDOW_WAIT_MS ?? 120_000);
let exitTimer: NodeJS.Timeout | undefined;
let everConnected = false;
if (process.env.PWT_EXIT_WHEN_CLOSED === '1') {
  exitTimer = setTimeout(() => void shutdown('no app window connected'), WINDOW_WAIT_MS);
}
function appWindows(count: number) {
  if (process.env.PWT_EXIT_WHEN_CLOSED !== '1') return;
  clearTimeout(exitTimer);
  if (count > 0) {
    everConnected = true;
    return;
  }
  exitTimer = setTimeout(() => void shutdown('the app window was closed'), everConnected ? EXIT_GRACE_MS : WINDOW_WAIT_MS);
}

let shuttingDown = false;
async function shutdown(reason: string, code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info(`${reason}: shutting down`);
  // Open windows say so (restarting: they reload when the new version is up).
  bus.emit({ type: 'app.stopping', restart: code === RESTART_CODE, reason });
  // Stopping takes too long: exit anyway; the launcher cleans up what's left.
  const force = setTimeout(() => process.exit(1), 15_000);
  // Each part stops even when another fails; a failure is logged (something may be left running).
  const stop = (what: string, p: Promise<unknown>) => p.catch((e: Error) => log.warn(`stopping ${what} failed: ${e.message}`));
  checks.dispose();
  await stop('live sessions', sessions.closeAll());
  await stop('the browser', driver.dispose());
  await stop('runs', runs.dispose());
  await stop('the Android emulators', emulators.stopAll());
  await stop('the trace browser', traces.close());
  await stop('the environment', orchestrator.stop());
  await stop('the server', server.close());
  clearTimeout(force);
  process.exit(code);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
// Closing the console window (Windows) or the terminal.
process.on('SIGHUP', () => void shutdown('SIGHUP'));
