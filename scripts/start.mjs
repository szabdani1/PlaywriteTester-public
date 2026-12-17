// One-click start: installs what's missing, builds the UI when its sources
// changed, starts PlaywriteTester in the background and opens it in its own
// window (a Chrome or Chromium app window: no tabs, no address bar, its own
// taskbar entry). Closing the window quits the app and everything it started.
//
//   node scripts/start.mjs            what Start-PlaywriteTester.cmd runs; exits once the window is open
//   node scripts/start.mjs --keeper   internal: the background process that runs the daemon
//
// The keeper has no window and outlives the daemon: when the daemon stops
// without cleaning up (a crash, its process ended), the keeper kills what it
// left behind; when the app restarts itself for an update, the keeper hands
// over to a fresh keeper, so the new code (this file included) runs.
// Logs: .pwt/logs/app.log (the app's log panel shows them too).
// Plain JavaScript without dependencies, so it runs before `npm install`.
//
// A release (npm run release) has this file as app/start.mjs and a
// release.json beside app/: it runs the bundled app with the release's own
// Node, installs and builds nothing, keeps its data in the user's folder
// (%LOCALAPPDATA%\PlaywriteTester\data), and only downloads Playwright's
// Chromium on its first start.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SELF), '..');
const PORT = Number(process.env.PWT_PORT ?? 4317);
const URL = `http://localhost:${PORT}`;
const API = `http://127.0.0.1:${PORT}/api`;
const RELEASE = existsSync(path.join(ROOT, 'release.json'));
const USER_DATA = process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'PlaywriteTester') : path.join(os.homedir(), '.local', 'share', 'PlaywriteTester');
const DATA = path.resolve(process.env.PWT_DATA ?? (RELEASE ? path.join(USER_DATA, 'data') : path.join(ROOT, '.pwt')));
/** The app (the release's bundle, or the sources through tsx), and its cleanup after a crash. */
const DAEMON = RELEASE ? [path.join(ROOT, 'app', 'dist', 'core', 'index.js')] : ['--import', 'tsx', 'packages/core/src/index.ts'];
const CLEANUP = RELEASE ? [path.join(ROOT, 'app', 'dist', 'core', 'cleanup.js')] : ['--import', 'tsx', 'packages/core/src/cleanup.ts'];
/** Where Playwright is found from: this file in a release (app/, beside app/node_modules), the core package in a clone. */
const PLAYWRIGHT_FROM = RELEASE ? SELF : path.join(ROOT, 'packages/core/package.json');
const LOG = path.join(DATA, 'logs', 'app.log');
const isWindows = process.platform === 'win32';
const npm = isWindows ? 'npm.cmd' : 'npm';
/** The daemon asks to be started again (an update). */
const RESTART_CODE = 75;
const args = process.argv.slice(2);
const keeper = args.includes('--keeper');

const step = (text) => console.log(`\n» ${text}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Says what went wrong, also in a message box (no console may be visible), and exits. */
function fail(text) {
  console.error(`\n✖ ${text}`);
  if (isWindows && process.env.PWT_NO_OPEN !== '1') {
    const message = text.replace(/'/g, "''");
    spawnSync(
      'powershell',
      ['-NoProfile', '-Command', `Add-Type -AssemblyName PresentationFramework; [System.Windows.MessageBox]::Show('${message}', 'PlaywriteTester', 'OK', 'Error') | Out-Null`],
      { windowsHide: true },
    );
  }
  process.exit(1);
}

function run(command, commandArgs, what) {
  // The keeper has no console: its children mustn't open one of their own. Only npm.cmd needs the
  // shell (it joins the arguments unquoted: Node's own path may have spaces, as a release's can).
  const result = spawnSync(command, commandArgs, { cwd: ROOT, stdio: 'inherit', shell: command === npm && isWindows, windowsHide: keeper });
  if (result.status !== 0) fail(`${what} failed (exit code ${result.status}). The log says why: ${LOG}`);
}

async function getJson(url, init) {
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(2000) });
    return { status: res.status, body: res.headers.get('content-type')?.includes('json') ? await res.json() : undefined };
  } catch {
    return undefined;
  }
}

const healthy = async () => (await getJson(`${API}/health`))?.body?.ok === true;

/**
 * The browser for the app window: Chrome if installed, else the Chromium that
 * Playwright installs for the app anyway. (Not Edge: with a fresh profile it
 * opens welcome pages next to the app.)
 */
function findAppBrowser() {
  const env = process.env;
  const chrome = isWindows
    ? [
        [env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'],
        [env['ProgramFiles(x86)'], 'Google/Chrome/Application/chrome.exe'],
        [env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe'],
      ]
    : process.platform === 'darwin'
      ? [['/Applications', 'Google Chrome.app/Contents/MacOS/Google Chrome']]
      : [
          ['/usr/bin', 'google-chrome'],
          ['/usr/bin', 'chromium'],
        ];
  for (const [dir, rel] of chrome) {
    if (!dir) continue;
    const exe = path.join(dir, rel);
    if (existsSync(exe)) return { name: 'chrome', exe };
  }
  try {
    const exe = createRequire(PLAYWRIGHT_FROM)('playwright').chromium.executablePath();
    if (existsSync(exe)) return { name: 'chromium', exe };
  } catch {
    /* not installed yet */
  }
  return null;
}

/** Opens the app in its own window; a normal browser tab if no app-capable browser is installed. */
function openApp(url) {
  if (process.env.PWT_NO_OPEN === '1') return;
  const browser = findAppBrowser();
  if (browser) {
    // Its own profile (per browser): remembers the window's size and position, separate from your browsing.
    const profile = path.join(DATA, 'app-window', browser.name);
    const browserArgs = [`--app=${url}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--window-size=1440,900'];
    spawn(browser.exe, browserArgs, { stdio: 'ignore', detached: true }).unref();
    return;
  }
  const [cmd, cmdArgs] = isWindows ? ['cmd', ['/c', 'start', '', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  spawn(cmd, cmdArgs, { stdio: 'ignore', detached: true }).unref();
}

/** Newest modification time of the files under the given paths. */
function newest(...paths) {
  let max = 0;
  for (const p of paths) {
    if (!existsSync(p)) continue;
    const stat = statSync(p);
    if (stat.isFile()) max = Math.max(max, stat.mtimeMs);
    else for (const f of readdirSync(p, { recursive: true })) max = Math.max(max, statSync(path.join(p, String(f))).mtimeMs);
  }
  return max;
}

/** Dependencies, Playwright's Chromium and the UI build, when missing or out of date (a release: only Chromium). */
function prepare() {
  if (RELEASE) {
    const { chromium } = createRequire(PLAYWRIGHT_FROM)('playwright');
    if (!existsSync(chromium.executablePath())) {
      step('Downloading Chromium for runs (once, a minute or two)…');
      run(process.execPath, [path.join(ROOT, 'app', 'node_modules', 'playwright', 'cli.js'), 'install', 'chromium'], 'Downloading Chromium');
    }
    return;
  }
  const installed = path.join(ROOT, 'node_modules/.package-lock.json');
  if (!existsSync(installed) || statSync(path.join(ROOT, 'package-lock.json')).mtimeMs > statSync(installed).mtimeMs) {
    step('Installing dependencies (first start takes a minute)…');
    run(npm, ['install'], 'Installing dependencies');
  }
  const require = createRequire(path.join(ROOT, 'packages/core/package.json'));
  const { chromium } = require('playwright');
  if (!existsSync(chromium.executablePath())) {
    step('Downloading Chromium for Playwright (once)…');
    run(npm, ['run', 'browsers'], 'Downloading Chromium');
  }
  // The UI: rebuild when its sources (or the shared types it uses) are newer than the build.
  const built = path.join(ROOT, 'apps/ui/dist/index.html');
  const sources = newest(path.join(ROOT, 'apps/ui/src'), path.join(ROOT, 'apps/ui/public'), path.join(ROOT, 'apps/ui/index.html'), path.join(ROOT, 'packages/shared/src'));
  if (!existsSync(built) || sources > statSync(built).mtimeMs) {
    step('Building the UI…');
    run(npm, ['run', 'build'], 'Building the UI');
  }
}

/** Starts a keeper in the background: no window, its output appended to the log. */
function spawnKeeper(extra = []) {
  mkdirSync(path.dirname(LOG), { recursive: true });
  const out = openSync(LOG, 'a');
  const child = spawn(process.execPath, [SELF, '--keeper', ...extra], { cwd: ROOT, detached: true, windowsHide: true, stdio: ['ignore', out, out], env: process.env });
  closeSync(out);
  return child;
}

async function waitUntil(check, ms) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await sleep(300);
  }
  return false;
}

/**
 * Something already answers on the port. The same version: it's simply open.
 * An older one: it quits (it stops what it started), so the new code runs.
 * Returns true when it's current and can be used as it is.
 */
async function takeOver() {
  const app = await getJson(`${API}/app`);
  if (app?.status === 200 && app.body && !app.body.outdated) return true;
  if (app?.status === 200) {
    console.log('An older version is running; quitting it…');
    await getJson(`${API}/app/quit`, { method: 'POST' });
  } else {
    // From before the app could be asked to quit: end its process tree (the next start cleans up after it).
    const pid = legacyDaemonPid();
    if (!pid) fail(`Port ${PORT} is used by another program. Close it, or start PlaywriteTester on another port (PWT_PORT).`);
    console.log(`An older version is running (pid ${pid}); ending it…`);
    try {
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    } catch {
      /* already gone */
    }
  }
  if (!(await waitUntil(async () => !(await healthy()), 30_000))) fail(`The running PlaywriteTester didn't stop. End it in Task Manager (node.exe) and start again.`);
  return false;
}

/** The PID of an old PlaywriteTester daemon listening on the port (Windows), if that's what it is. */
function legacyDaemonPid() {
  if (!isWindows) return undefined;
  try {
    const netstat = execFileSync('netstat', ['-ano', '-p', 'tcp'], { encoding: 'utf8' });
    const line = netstat.split(/\r?\n/).find((l) => /LISTENING/.test(l) && new RegExp(`:${PORT}\\s`).test(l));
    const pid = Number(line?.trim().split(/\s+/).pop());
    if (!pid) return undefined;
    const command = execFileSync('powershell', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId = ${pid}").CommandLine`], { encoding: 'utf8', windowsHide: true });
    return /packages[\\/]core[\\/]src[\\/]index\.ts|app[\\/]dist[\\/]core[\\/]index\.js/.test(command) ? pid : undefined;
  } catch {
    return undefined;
  }
}

// ── keeper: runs the daemon, cleans up after it ──────────────────────────

async function runKeeper() {
  if (args.includes('--restarted')) {
    console.log(`\n[launcher] ${new Date().toISOString()} restarting with the code on disk`);
    prepare();
  }
  const daemon = spawn(process.execPath, DAEMON, {
    cwd: ROOT,
    stdio: 'inherit',
    windowsHide: true,
    env: {
      ...process.env,
      PWT_PORT: String(PORT),
      // Quit when the last app window closes (after a few seconds, so reloads don't count).
      PWT_EXIT_WHEN_CLOSED: process.env.PWT_EXIT_WHEN_CLOSED ?? '1',
      // The app may ask to be started again (an update): this keeper does that.
      PWT_LAUNCHER: '1',
    },
  });
  const stop = () => daemon.kill('SIGTERM');
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  const code = await new Promise((resolve) => daemon.on('exit', (c, signal) => resolve(c ?? (signal ? 1 : 0))));
  if (code === RESTART_CODE) {
    // A fresh keeper, so an updated start.mjs runs too. It installs and builds what changed.
    spawnKeeper(['--restarted']).unref();
    process.exit(0);
  }
  if (code !== 0) {
    console.log(`\n[launcher] the app stopped without cleaning up (exit code ${code}); stopping what it left running`);
    spawnSync(process.execPath, CLEANUP, { cwd: ROOT, stdio: 'inherit', env: process.env, windowsHide: true });
  }
  process.exit(code);
}

// ── foreground: what the double-click runs ───────────────────────────────

async function runForeground() {
  const major = Number(process.versions.node.split('.')[0]);
  if (major < 22) fail(`Node.js ${process.versions.node} is too old. Install Node.js 24 LTS from https://nodejs.org and try again.`);
  console.log('PlaywriteTester');

  if ((await healthy()) && (await takeOver())) {
    console.log(`Already running at ${URL}; opening it.`);
    openApp(URL);
    process.exit(0);
  }

  prepare();

  step(`Starting on ${URL} …`);
  // The previous log stays next to the new one.
  mkdirSync(path.dirname(LOG), { recursive: true });
  if (existsSync(LOG)) renameSync(LOG, LOG.replace(/\.log$/, '.previous.log'));
  const child = spawnKeeper();
  let exited = false;
  child.on('exit', () => (exited = true));
  const ready = await waitUntil(async () => exited || (await healthy()), 60_000);
  if (!ready || exited) {
    const tail = existsSync(LOG) ? readFileSync(LOG, 'utf8').trim().split('\n').slice(-15).join('\n') : '';
    if (!exited) child.kill();
    console.error(tail);
    fail(`PlaywriteTester could not start. The log says why: ${LOG}`);
  }
  child.unref();
  console.log(`\n✔ PlaywriteTester is running: ${URL}`);
  console.log('  Closing the app window quits it.');
  openApp(URL);
  process.exit(0);
}

await (keeper ? runKeeper() : runForeground());
