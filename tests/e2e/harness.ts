// Starts a separate PlaywriteTester daemon for end-to-end tests: its own port,
// a fresh copy of tests/fixtures/workspace (a test shop, tests/fixtures/shop, in
// a known state, on its own port, with its own secrets), and its own data
// folder. Nothing reads or touches your workspace/ or a running app. The shop
// has what the recorder must handle (hover menus, drag and drop, uploads, a
// cross-origin iframe); the tester's flows run against the Mailbox demo.
//
// Each test file has ports and a folder of its own, so files run side by side
// (scripts/e2e.mjs runs four at a time): the n-th file (in name order) gets the
// daemon on 4410 + 10n, the test shop on 5290 + 10n (clear of the Mailbox demo on 5190) (+1: its card server), and
// APP_PORT + 5 … + 9 for servers of its own. Everything lives under
// <repo>/.pwt-e2e/<file> so routines and generated specs resolve @pwt/routine
// from the repo's node_modules.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CheckRunInfo, RunInfo } from '@pwt/shared';

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FILE = path.basename(process.argv[1] ?? '').replace(/\.test\.ts$/, '') || 'e2e';
const FILES = readdirSync(path.join(REPO, 'tests/e2e'))
  .filter((f) => f.endsWith('.test.ts'))
  .sort();
const SLOT = Number(process.env.PWT_E2E_SLOT ?? Math.max(0, FILES.indexOf(`${FILE}.test.ts`)));
export const PORT = Number(process.env.PWT_E2E_PORT ?? 4410 + SLOT * 10);
export const APP_PORT = Number(process.env.PWT_E2E_APP_PORT ?? 5290 + SLOT * 10);
export const BASE = `http://127.0.0.1:${PORT}`;
export const API = `${BASE}/api`;
export const APP = `http://localhost:${APP_PORT}`;

export const ROOT = path.join(REPO, '.pwt-e2e', FILE);
export const WORKSPACE = path.join(ROOT, 'workspace');
export const DATA = path.join(ROOT, 'data');
/** The test shop's app folder (workspace/apps/shop/): its sites, routines, secrets. */
export const SHOP = path.join(WORKSPACE, 'apps', 'shop');
// The key that encrypts the tests' secret values: their own, never the user's (every daemon and CLI started from here inherits it).
process.env.PWT_SECRETS_KEY_FILE = path.join(ROOT, 'secrets.key');

/** A fresh copy of the fixture workspace, pointed at the e2e ports. */
export function prepareWorkspace() {
  rmSync(WORKSPACE, { recursive: true, force: true });
  // Everything from earlier test runs goes (runs, settings, …), except data/run (process
  // bookkeeping), so the daemon can reap orphans of a crashed test run.
  if (existsSync(DATA)) for (const entry of readdirSync(DATA)) if (entry !== 'run') rmSync(path.join(DATA, entry), { recursive: true, force: true });
  mkdirSync(ROOT, { recursive: true });
  cpSync(path.join(REPO, 'tests/fixtures/workspace'), WORKSPACE, { recursive: true });
  const project = path.join(SHOP, 'projects/demo-shop.yaml');
  writeFileSync(
    project,
    readFileSync(project, 'utf8')
      .replace('path: ../shop', `path: ${JSON.stringify(path.join(REPO, 'tests/fixtures/shop'))}`)
      .replaceAll('5180', String(APP_PORT)),
  );
  const env = path.join(SHOP, 'environments/demo.yaml');
  writeFileSync(env, readFileSync(env, 'utf8').replaceAll('5180', String(APP_PORT)));
  writeFileSync(path.join(SHOP, 'secrets.local.yaml'), 'demo-password: demo1234\n');
}

export interface Daemon {
  /** Its process id (what it started has it as parent). */
  pid: number;
  stop(): Promise<void>;
  /** Kills the daemon without stopping anything first, like a crash. */
  kill(): Promise<void>;
  /** Everything it printed. */
  output(): string;
}

/** Extra environment variables for the daemon, e.g. a short idle limit. */
export async function startDaemon(env: Record<string, string> = {}): Promise<Daemon> {
  prepareWorkspace();
  const child: ChildProcess = spawn(process.execPath, ['--import', 'tsx', 'packages/core/src/index.ts'], {
    cwd: REPO,
    env: { ...process.env, PWT_PORT: String(PORT), PWT_WORKSPACE: WORKSPACE, PWT_DATA: DATA, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout!.on('data', (d) => (output += d));
  child.stderr!.on('data', (d) => (output += d));
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`daemon exited (${child.exitCode}):\n${output}`);
    if (await fetch(`${API}/health`).then((r) => r.ok, () => false)) break;
    await sleep(250);
  }
  if (Date.now() >= deadline) throw new Error(`daemon did not start:\n${output}`);

  return {
    pid: child.pid!,
    async stop() {
      // Stop the environment through the API so the test shop goes with it, then the daemon.
      await fetch(`${API}/env/stop`, { method: 'POST' }).catch(() => {});
      for (const s of await api<{ id: string }[]>('GET', '/sessions').catch(() => [])) await api('DELETE', `/sessions/${s.id}`).catch(() => {});
      // Never wait forever: a daemon that doesn't go is a failure of the test file, not a hang.
      const exited = () => new Promise<boolean>((r) => (child.exitCode !== null ? r(true) : (child.once('exit', () => r(true)), setTimeout(() => r(child.exitCode !== null), 15_000))));
      let gone = false;
      for (let attempt = 0; attempt < 3 && !gone; attempt++) {
        if (process.platform === 'win32' && child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
        else child.kill(attempt ? 'SIGKILL' : 'SIGTERM');
        gone = await exited();
      }
      if (!gone) throw new Error(`the daemon (pid ${child.pid}) did not stop:\n${output.slice(-3000)}`);
      // Anything the daemon's safety net caught is a bug: fail the test file that caused it.
      const unexpected = output.split('\n').filter((l) => l.includes('unexpected error'));
      if (unexpected.length) throw new Error(`the daemon logged unexpected errors:\n${unexpected.join('\n')}`);
    },
    async kill() {
      // Only the daemon itself: what it started (processes, containers) is left behind.
      if (child.exitCode === null) child.kill('SIGKILL');
      await new Promise((r) => (child.exitCode !== null ? r(null) : child.once('exit', r)));
    },
    output: () => output,
  };
}

export async function api<T = unknown>(method: string, route: string, body?: unknown): Promise<T> {
  const res = await fetch(API + route, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = res.headers.get('content-type')?.includes('application/json') ? await res.json() : undefined;
  if (!res.ok) throw Object.assign(new Error(`${method} ${route} → ${res.status}: ${data?.error ?? ''}`), { status: res.status, data });
  return data as T;
}

export async function activateDemo() {
  await api('POST', '/env/demo/activate', {});
  await waitFor(async () => (await api<{ status: string }>('GET', '/env')).status === 'running', 40_000, 'environment to run');
}

export async function runRoutine(routineId: string, deviceIds: string[], extra: Record<string, unknown> = {}): Promise<RunInfo> {
  const run = await api<RunInfo>('POST', '/runs', { routineId, deviceIds, ...extra });
  return waitForRun(run.id);
}

export async function waitForRun(id: string, timeout = 120_000): Promise<RunInfo> {
  let run!: RunInfo;
  await waitFor(async () => (run = await api<RunInfo>('GET', `/runs/${id}`)).status !== 'running', timeout, `run ${id}`);
  return run;
}

/** Waits until a check run has ended (it may wait in the queue first). */
export async function waitForCheckRun(id: string, timeout = 300_000): Promise<CheckRunInfo> {
  let run!: CheckRunInfo;
  await waitFor(async () => !['waiting', 'running'].includes((run = await api<CheckRunInfo>('GET', `/check-runs/${id}`)).status), timeout, `check run ${id}`);
  return run;
}

export async function waitFor(check: () => Promise<boolean>, timeout: number, what: string) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check().catch(() => false)) return;
    await sleep(300);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Readable failure details for assertion messages. */
export function describeRun(run: RunInfo): string {
  return run.devices
    .map((d) => `${d.device.id}: ${d.status}${d.tests.map((t) => (t.error ? `\n  ${t.title}: ${t.error.split('\n').slice(0, 4).join(' | ')}` : '')).join('')}`)
    .join('\n');
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const uiBuilt = () => existsSync(path.join(REPO, 'apps/ui/dist/index.html'));
