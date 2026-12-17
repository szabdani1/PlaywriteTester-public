// Android emulators as sizes (docs/plans/android-emulators.md), against the
// demo email app: a routine signs in on Chrome on an emulator, tapping for real
// and typing through Android's own keyboard; each screen and each moment of
// typing has a picture of the whole device screen and the layout checks. Needs
// the Android tools and Android 15 (the Android tab installs them): skipped
// without them.
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { createRequire } from 'node:module';
import type { A11yReport, AndroidState, FlowStep, RunInfo, SessionInfo, WorkspaceSnapshot } from '@pwt/shared';
import { api, APP_PORT, BASE, DATA, describeRun, REPO, startDaemon, uiBuilt, waitFor, WORKSPACE, type Daemon } from './harness.ts';

const { chromium } = createRequire(path.join(REPO, 'packages/core/package.json'))('playwright') as typeof import('playwright');

const SDK = path.join(process.env.PWT_ANDROID_HOME ?? path.join(process.env.LOCALAPPDATA ?? '', 'PlaywriteTester', 'android'), 'sdk');
const ready = existsSync(path.join(SDK, 'emulator')) && existsSync(path.join(SDK, 'system-images', 'android-35'));

const MAILBOX = path.join(WORKSPACE, 'apps', 'mail');
const MAIL_PORT = APP_PORT + 5;
const MAIL = `http://localhost:${MAIL_PORT}`;
const BEN = { name: 'Ben', username: 'ben@mail.test', password: 'ben-pass-1', totpKey: 'KRSXG5CTMVRXEZLU' };

describe('Android emulators', { skip: !ready && 'the Android tools or Android 15 are not installed (the Android tab)' }, () => {
  let daemon: Daemon;
  /** The first run (the sign-in), for its path. */
  let androidRun: RunInfo;
  before(async () => {
    daemon = await startDaemon();
    mkdirSync(path.join(MAILBOX, 'projects'), { recursive: true });
    mkdirSync(path.join(MAILBOX, 'environments'), { recursive: true });
    writeFileSync(path.join(MAILBOX, 'app.yaml'), 'name: Mailbox\n');
    writeFileSync(
      path.join(MAILBOX, 'projects', 'demo-mail.yaml'),
      `id: demo-mail\nname: Mailbox\nrepo: { path: ${JSON.stringify(path.join(REPO, 'examples/demo-mail'))} }\nservices:\n  - { id: web, runner: process, command: node server.mjs, env: { PORT: "${MAIL_PORT}" }, healthcheck: { url: "${MAIL}/health", timeoutSec: 20 } }\nhooks: { reset: node reset.mjs }\n`,
    );
    writeFileSync(path.join(MAILBOX, 'environments', 'mail.yaml'), `id: mail\nname: Mailbox demo\nprojects: { demo-mail: "@working" }\nentryUrl: ${MAIL}\n`);
    // An Android size: the emulator made for it is kept with the user's (no second one to make and boot).
    appendFileSync(path.join(WORKSPACE, 'devices.yaml'), '  - id: pixel-8\n    name: Pixel 8 · Android 15\n    android: { profile: pixel_8, version: 15 }\n');
    await api('POST', '/apps/mail/use');
    await api('POST', '/env/mail/activate', {});
    await waitFor(async () => (await api<{ status: string }>('GET', '/env')).status === 'running', 40_000, 'the mailbox to run');
    await waitFor(async () => !!(await api<WorkspaceSnapshot>('GET', '/workspace')).devices.find((d) => d.id === 'pixel-8')?.android, 10_000, 'the Android size');
    await api('PUT', '/accounts/ben', BEN);
  });
  after(async () => {
    await daemon?.stop();
  });

  test("a routine on an emulator: real taps, typing through Android's keyboard, a picture of each screen and of each moment of typing", async () => {
    const steps: FlowStep[] = [
      { action: 'checkpoint', name: 'Sign in as Ben' },
      { action: 'goto', url: '/login' },
      { action: 'fill', target: "getByLabel('Email')", value: '{ben.username}' },
      { action: 'fill', target: "getByLabel('Password')", value: '{ben.password}' },
      { action: 'click', target: "getByRole('button', { name: 'Sign in' })" },
      { action: 'fill', target: "getByLabel('Code')", value: '{ben.code}' },
      { action: 'click', target: "getByRole('button', { name: 'Verify' })" },
      { action: 'expect', assert: 'visible', target: "getByRole('heading', { name: 'Inbox' })" },
    ];
    await api('PUT', '/flows/ben-android', { id: 'ben-android', name: 'Ben signs in on Android', steps });
    const created = await api<RunInfo>('POST', '/runs', { routineId: 'flow/ben-android', deviceIds: ['pixel-8'] });
    let run!: RunInfo;
    await waitFor(async () => (run = await api<RunInfo>('GET', `/runs/${created.id}`)).status !== 'running', 360_000, 'the Android run');
    assert.equal(run.status, 'passed', describeRun(run));
    assert.equal(run.input, 'touch', 'an emulator runs by touch');

    const t = run.devices[0]!.tests[0]!;
    const screens = t.a11y ?? [];
    // Three moments of typing (the keyboard open), then the screen at the checkpoint's end.
    assert.deepEqual(
      screens.map((s) => s.typing ?? s.checkpoint),
      ["Typing in getByLabel('Email')", "Typing in getByLabel('Password')", "Typing in getByLabel('Code')", 'Sign in as Ben'],
    );
    for (const s of screens) assert.ok(s.picture && existsSync(path.join(DATA, 'runs', run.id, s.picture)), `a picture of "${s.typing ?? s.checkpoint}"`);
    // A whole-screen picture: the device's full size (1080 × 2400), the keyboard and the system bars in it.
    const png = readFileSync(path.join(DATA, 'runs', run.id, screens[0]!.picture!));
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1080, 2400]);
    assert.match(t.screenshot ?? '', /\.png$/);
    // Like a web run's path: the device's screen right after every step, in words.
    assert.deepEqual(
      (t.deviceSteps ?? []).map((s) => `${s.status} ${s.title}`),
      [
        'passed Go to /login',
        "passed Type in getByLabel('Email')",
        "passed Type in getByLabel('Password')",
        "passed Tap getByRole('button', { name: 'Sign in' })",
        "passed Type in getByLabel('Code')",
        "passed Tap getByRole('button', { name: 'Verify' })",
        "passed Check getByRole('heading', { name: 'Inbox' }) visible",
      ],
    );
    for (const s of t.deviceSteps!) assert.ok(existsSync(path.join(DATA, 'runs', run.id, s.picture)), `a picture after "${s.title}"`);
    androidRun = run;
  });

  test('the Android tab: devices with their settings (written to devices.yaml), versions, what breaks on their screens', async () => {
    const state = await api<AndroidState>('GET', '/android');
    assert.equal(state.ready, true, state.missing);
    assert.ok(state.versions.some((v) => v.version === 15 && v.installed && v.devices.includes('pixel-8')));
    assert.equal(state.devices.find((d) => d.id === 'pixel-8')?.emulator?.state, 'ready', 'the emulator stays up after the run');

    const added = await api<{ id: string }>('POST', '/android/devices', { name: 'Big text, dark', profile: 'small_phone', version: 15, fontScale: 1.3, dark: true, landscape: false });
    assert.match(readFileSync(path.join(WORKSPACE, 'devices.yaml'), 'utf8'), /android: \{ profile: small_phone, version: 15, fontScale: 1\.3, dark: true \}/);
    const big = (await api<WorkspaceSnapshot>('GET', '/workspace')).devices.find((d) => d.id === added.id);
    assert.deepEqual([big?.category, big?.android?.fontScale, big?.android?.dark], ['phone', 1.3, true]);
    await api('DELETE', `/android/devices/${added.id}`);

    const layout = await api<A11yReport>('GET', '/android/layout');
    assert.ok(layout.screens >= 4, `${layout.screens} screens`);
    for (const issue of layout.issues) assert.ok(issue.places.every((p) => p.picture), `${issue.id}: every place has its picture`);
  });

  test('the live screen: the emulator as it is, a routine opened at one of its screens', async () => {
    const session = await api<SessionInfo>('POST', '/sessions', { deviceId: 'pixel-8', url: MAIL, label: 'android:pixel-8' });
    try {
      assert.ok(session.device.android);
      await api('POST', `/sessions/${session.id}/a11y/screen`, { routineId: 'flow/ben-android', step: 7 });
      const reading = await api<{ role: string; name: string }[]>('GET', `/sessions/${session.id}/a11y/reading`);
      assert.ok(reading.some((i) => i.role === 'heading' && i.name === 'Inbox'), JSON.stringify(reading).slice(0, 300));
    } finally {
      await api('DELETE', `/sessions/${session.id}`);
    }
  });

  test('the pages: the devices and their emulators, what breaks, the versions; a run\'s path, a picture of the device after each step', { skip: !uiBuilt() && 'the UI is not built (npm run build)' }, async () => {
    const browser = await chromium.launch({ channel: 'chromium' });
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
      await page.goto(`${BASE}/runs/${androidRun.id}/path/pixel-8`);
      // The same Storyboard as a web run's: the device's pictures, the checks hidden until asked for.
      await page.locator('.board-step__head', { hasText: 'Sign in as Ben' }).waitFor();
      assert.equal(await page.locator('.board-card').count(), 6);
      await page.locator('.board-card', { hasText: "getByRole('button', { name: 'Sign in' })" }).waitFor();
      // Step through: the same timeline and viewer, the tap marked on the device's picture.
      await page.getByRole('tab', { name: 'Step through' }).click();
      await page.locator('.viewer img').first().waitFor();
      await page.goto(`${BASE}/android`);
      await page.getByRole('row', { name: /Pixel 8 · Android 15/ }).getByText('Ready').waitFor();
      await page.getByText('What breaks on Android screens').waitFor();
      await page.getByRole('row', { name: /Android 15/ }).getByText('installed').waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
    } finally {
      await browser.close();
    }
  });

  test('writing a message: Send tapped right after typing, the keyboard still open (it covers Send: noted, put away, tapped)', async () => {
    const steps: FlowStep[] = [
      { action: 'checkpoint', name: 'Sign in as Ben' },
      { action: 'goto', url: '/login' },
      { action: 'fill', target: "getByLabel('Email')", value: '{ben.username}' },
      { action: 'fill', target: "getByLabel('Password')", value: '{ben.password}' },
      { action: 'click', target: "getByRole('button', { name: 'Sign in' })" },
      { action: 'fill', target: "getByLabel('Code')", value: '{ben.code}' },
      { action: 'click', target: "getByRole('button', { name: 'Verify' })" },
      { action: 'expect', assert: 'visible', target: "getByRole('heading', { name: 'Inbox' })" },
      { action: 'checkpoint', name: 'Write to Anna' },
      { action: 'goto', url: '/compose' },
      { action: 'fill', target: "getByLabel('To')", value: 'anna@mail.test' },
      { action: 'fill', target: "getByLabel('Subject')", value: 'Hello from Android' },
      { action: 'fill', target: "getByLabel('Message')", value: 'Typed on the real keyboard, then Send right away.' },
      { action: 'click', target: "getByRole('button', { name: 'Send' })" },
      { action: 'expect', assert: 'text', target: "getByRole('status')", value: 'Message sent' },
    ];
    await api('PUT', '/flows/ben-writes', { id: 'ben-writes', name: 'Ben writes on Android', steps });
    const created = await api<RunInfo>('POST', '/runs', { routineId: 'flow/ben-writes', deviceIds: ['pixel-8'] });
    let run!: RunInfo;
    await waitFor(async () => (run = await api<RunInfo>('GET', `/runs/${created.id}`)).status !== 'running', 360_000, 'the run writing a message');
    assert.equal(run.status, 'passed', describeRun(run));
    const t = run.devices[0]!.tests[0]!;
    const send = t.deviceSteps!.find((s) => s.title === "Tap getByRole('button', { name: 'Send' })");
    assert.equal(send?.status, 'passed');
    const typed = t.a11y!.find((s) => s.typing === "Typing in getByLabel('Message')");
    assert.ok(typed?.picture, 'a picture with the keyboard open after typing the message');
    // What the keyboard covered is a note of the run (never a failure).
    console.log('keyboard notes:', JSON.stringify((t.invariants ?? []).filter((f) => /keyboard/.test(f.message)).map((f) => f.message)));
  });

  test("its settings: landscape, larger text and dark mode, applied to the running emulator; taps still land; a failing step's picture", async () => {
    await api('PUT', '/android/devices/pixel-8', { name: 'Pixel 8 · Android 15', profile: 'pixel_8', version: 15, fontScale: 1.3, dark: true, landscape: true });
    // A check that can't hold: the step that failed has its picture too (what was on the screen then).
    await api('PUT', '/flows/ben-android', {
      id: 'ben-android',
      name: 'Ben signs in on Android',
      steps: [...(await api<{ steps: FlowStep[] }>('GET', '/flows/ben-android')).steps, { action: 'expect', assert: 'visible', target: "getByText('Never there')" }],
    });
    const created = await api<RunInfo>('POST', '/runs', { routineId: 'flow/ben-android', deviceIds: ['pixel-8'] });
    let run!: RunInfo;
    await waitFor(async () => (run = await api<RunInfo>('GET', `/runs/${created.id}`)).status !== 'running', 360_000, 'the landscape run');
    assert.equal(run.status, 'failed', describeRun(run));
    const failed = run.devices[0]!.tests[0]!.deviceSteps!.at(-1)!;
    assert.deepEqual([failed.status, failed.title], ['failed', "Check getByText('Never there') visible"]);
    assert.match(failed.error ?? '', /Never there/);
    assert.ok(existsSync(path.join(DATA, 'runs', run.id, failed.picture)));
    const png = readFileSync(path.join(DATA, 'runs', run.id, run.devices[0]!.tests[0]!.a11y![0]!.picture!));
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [2400, 1080], 'a landscape screen');
  });
});
