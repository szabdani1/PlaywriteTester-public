// Starting and quitting like a normal app, through the real launcher
// (scripts/start.mjs) with no window: closing the last window quits the app and
// everything it started; a restart brings up a fresh daemon; an update is
// noticed and starting again replaces the old version; a hard stop leaves
// nothing running; without a window it quits by itself.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { AppInfo, ServerEvent } from '@pwt/shared';
import { APP_PORT, DATA, PORT, prepareWorkspace, REPO, ROOT, sleep, waitFor, WORKSPACE } from './harness.ts';

const API = `http://127.0.0.1:${PORT}/api`;
const EXTRA = path.join(ROOT, 'build-extra.txt');
const ENV = {
  ...process.env,
  PWT_PORT: String(PORT),
  PWT_WORKSPACE: WORKSPACE,
  PWT_DATA: DATA,
  PWT_NO_OPEN: '1',
  PWT_EXIT_GRACE_MS: '1500',
  PWT_WINDOW_WAIT_MS: '30000',
  PWT_BUILD_EXTRA: EXTRA,
};

/** Runs the launcher as a double-click would; it returns once the app answers. */
function launch(env: Record<string, string> = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['scripts/start.mjs'], { cwd: REPO, env: { ...ENV, ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`launcher exited with ${code}:\n${out}`))));
  });
}

async function call<T>(method: string, route: string, body?: unknown): Promise<T> {
  const res = await fetch(API + route, { method, ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
  if (!res.ok) throw Object.assign(new Error(`${method} ${route} → ${res.status}`), { status: res.status });
  return (await res.json()) as T;
}

const up = () => fetch(`${API}/health`, { signal: AbortSignal.timeout(1000) }).then((r) => r.ok, () => false);
const portOpen = (port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = connect(port, '127.0.0.1');
    socket.once('connect', () => (socket.destroy(), resolve(true)));
    socket.once('error', () => resolve(false));
  });

/** An app window, as far as the daemon can tell: the UI's event socket. */
async function openWindow() {
  const events: ServerEvent[] = [];
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
  ws.onmessage = (m) => events.push(JSON.parse(String(m.data)) as ServerEvent);
  await waitFor(async () => events.some((e) => e.type === 'hello'), 10_000, 'the hello');
  return { ws, events, hello: events.find((e) => e.type === 'hello') as Extract<ServerEvent, { type: 'hello' }> };
}

async function startDemo() {
  await call('POST', '/env/demo/activate', {});
  await waitFor(async () => (await call<{ status: string }>('GET', '/env')).status === 'running', 60_000, 'the demo environment');
  assert.ok(await portOpen(APP_PORT), 'the demo shop answers');
}

const processesLeft = () => JSON.parse(readFileSync(path.join(DATA, 'run', 'processes.json'), 'utf8')) as unknown[];
/** The health check can miss a daemon busy shutting down: whether its process is still there. */
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

before(() => {
  prepareWorkspace();
  writeFileSync(EXTRA, 'v1');
});
after(async () => {
  // Whatever a failed test left: quit it.
  if (await up()) await call('POST', '/app/quit').catch(() => {});
  await waitFor(async () => !(await up()), 30_000, 'the app to quit').catch(() => {});
});

describe('the app', () => {
  test('starts in the background; closing the last window quits it, with the demo shop it started', async () => {
    await launch();
    const app = await call<AppInfo>('GET', '/app');
    assert.equal(app.restartable, true);
    assert.equal(app.outdated, false);
    const window = await openWindow();
    assert.equal(window.hello.build, app.build);
    await startDemo();

    window.ws.close();
    await waitFor(async () => !alive(app.pid), 30_000, 'the app to quit');
    assert.equal(await portOpen(APP_PORT), false, 'the demo shop stopped with it');
    assert.deepEqual(processesLeft(), []);
  });

  test('restart: windows are told, and a fresh daemon comes up', async () => {
    await launch();
    const first = await call<AppInfo>('GET', '/app');
    const window = await openWindow();
    await call('POST', '/app/restart');
    await waitFor(async () => window.events.some((e) => e.type === 'app.stopping' && e.restart), 10_000, 'the restart notice');
    window.ws.close();
    let second!: AppInfo;
    await waitFor(async () => (second = await call<AppInfo>('GET', '/app').catch(() => first)).pid !== first.pid, 90_000, 'the new daemon');
    assert.equal(second.build, first.build, 'nothing changed on disk');
    const again = await openWindow();
    again.ws.close();
    await waitFor(async () => !(await up()), 30_000, 'the app to quit');
  });

  test('an update is noticed; starting again replaces the old version', async () => {
    await launch();
    const old = await call<AppInfo>('GET', '/app');
    const window = await openWindow();
    writeFileSync(EXTRA, 'v2');
    await waitFor(async () => (await call<AppInfo>('GET', '/app')).outdated, 20_000, 'the update to be noticed');

    await launch();
    const fresh = await call<AppInfo>('GET', '/app');
    assert.notEqual(fresh.pid, old.pid);
    assert.notEqual(fresh.build, old.build);
    assert.equal(fresh.outdated, false);
    assert.ok(window.events.some((e) => e.type === 'app.stopping' && !e.restart), 'the old window was told it quit');
    const next = await openWindow();
    next.ws.close();
    await waitFor(async () => !(await up()), 30_000, 'the app to quit');
  });

  test('a hard stop leaves nothing running: the launcher stops what the daemon left', async () => {
    await launch();
    await openWindow();
    await startDemo();
    // The process tree of the demo shop is recorded a few seconds after it starts.
    await sleep(5000);
    const { pid } = await call<AppInfo>('GET', '/app');
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/F'], { windowsHide: true });
    else process.kill(pid, 'SIGKILL');
    await waitFor(async () => !(await up()), 15_000, 'the daemon to be gone');
    await waitFor(async () => !(await portOpen(APP_PORT)), 60_000, 'the demo shop to be stopped');
    // The launcher kills what's left, then clears the list.
    await waitFor(async () => processesLeft().length === 0, 15_000, 'the list of processes to be cleared');
  });

  test('with no window, it quits by itself', async () => {
    await launch({ PWT_WINDOW_WAIT_MS: '3000' });
    await waitFor(async () => !(await up()), 30_000, 'the app to quit');
  });
});
