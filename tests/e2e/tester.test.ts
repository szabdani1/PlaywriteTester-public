// The tester's PlaywriteTester (docs/plans/tester-mode.md) against the demo
// email app (examples/demo-mail), whose Anna and Ben sign in with a password
// and a 2FA code: accounts and their codes, sites, routines that sign in by
// typing an account's variables ({anna.password}, a fresh {anna.code}),
// variables shared in a test plan ({run}), variants (requests answered otherwise)
// and what the page must show then; recording (typed account values become
// variables, steps note their requests) and "Show me" through the live screen,
// the way the UI does; the tester's pages.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { A11yReport, AccountInfo, CheckRunInfo, FlowStep, LogEntry, RecorderPrompt, RecorderState, RunInfo, RunPath, SessionInfo, TwoFactorCode, WorkspaceSnapshot } from '@pwt/shared';
import { parseTotpKey, totp } from '@pwt/shared/instrument';
import type { Browser, Locator, Page } from 'playwright';
import { api, APP, APP_PORT, BASE, DATA, describeRun, REPO, sleep, startDaemon, uiBuilt, waitFor, waitForCheckRun, WORKSPACE, type Daemon } from './harness.ts';

/** The Mailbox's app folder: the tester's pages work in it. */
const MAILBOX = path.join(WORKSPACE, 'apps', 'mail');

const require = createRequire(path.join(REPO, 'packages/core/package.json'));
const { chromium } = require('playwright') as typeof import('playwright');
const { unzipSync } = require('fflate') as typeof import('fflate');

/** The demo email app, on a port of this file's own. */
const MAIL_PORT = APP_PORT + 5;
const MAIL = `http://localhost:${MAIL_PORT}`;
const ANNA = { name: 'Anna', username: 'anna@mail.test', password: 'anna-pass-1', totpKey: 'JBSWY3DPEHPK3PXP' };
const BEN = { name: 'Ben', username: 'ben@mail.test', password: 'ben-pass-1', totpKey: 'otpauth://totp/Mailbox:ben?secret=KRSXG5CTMVRXEZLU&issuer=Mailbox' };
const codeOf = (key: string, at = Date.now()) => totp(parseTotpKey(key), at).code;

/** Signing in as an account: its variables, typed. */
const signIn = (account: string): FlowStep[] => [
  { action: 'goto', url: '/login' },
  { action: 'fill', target: "getByLabel('Email')", value: `{${account}.username}` },
  { action: 'fill', target: "getByLabel('Password')", value: `{${account}.password}` },
  { action: 'click', target: "getByRole('button', { name: 'Sign in' })" },
  { action: 'fill', target: "getByLabel('Code')", value: `{${account}.code}` },
  { action: 'click', target: "getByRole('button', { name: 'Verify' })" },
  { action: 'expect', assert: 'visible', target: "getByRole('heading', { name: 'Inbox' })" },
];

let daemon: Daemon;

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
  await api('POST', '/apps/mail/use');
  await api('POST', '/env/mail/activate', {});
  await waitFor(async () => (await api<{ status: string }>('GET', '/env')).status === 'running', 40_000, 'the mailbox to run');
});
after(async () => {
  await daemon?.stop();
});

const runOf = (id: string) => api<RunInfo>('GET', `/runs/${id}`);
async function waitForRunDone(id: string): Promise<RunInfo> {
  let run!: RunInfo;
  await waitFor(async () => (run = await runOf(id)).status !== 'running', 180_000, `run ${id}`);
  return run;
}

describe('accounts and sites', () => {
  test("an account: its password and 2FA key are secrets (a key that can't make codes is refused); its code is the authenticator app's", async () => {
    const bad = await api('PUT', '/accounts/anna', { ...ANNA, totpKey: 'JBSWY3DPEHPK3PX1' }).catch((e: Error) => e);
    assert.match((bad as Error).message, /400: "1" can't be in a 2FA key/);
    await api('PUT', '/accounts/anna', ANNA);
    await api('PUT', '/accounts/ben', BEN);
    const accounts = await api<AccountInfo[]>('GET', '/accounts');
    assert.deepEqual(
      accounts.map((a) => [a.id, a.username, a.password, a.twoFactor]),
      [
        ['anna', ANNA.username, 'set', 'set'],
        ['ben', BEN.username, 'set', 'set'],
      ],
    );
    const file = readFileSync(path.join(MAILBOX, 'accounts.yaml'), 'utf8');
    assert.ok(!file.includes(ANNA.password) && !file.includes('JBSWY3DPEHPK3PXP'));
    const secrets = readFileSync(path.join(MAILBOX, 'secrets.local.yaml'), 'utf8');
    assert.match(secrets, /account\.anna\.password: pwt:v1:/);
    assert.match(secrets, /account\.anna\.totp: pwt:v1:/);
    const code = await api<TwoFactorCode>('GET', '/accounts/anna/code');
    assert.ok([codeOf(ANNA.totpKey), codeOf(ANNA.totpKey, Date.now() - 30_000)].includes(code.code));
  });

  test('sites: a URL saved from the app (an environment of this PC is changed on its own page)', async () => {
    await api('PUT', '/sites/staging', { name: 'Staging', url: APP });
    assert.equal((await api<WorkspaceSnapshot>('GET', '/workspace')).environments.find((e) => e.id === 'staging')?.entryUrl, `${APP}/`);
    const local = await api('PUT', '/sites/mail', { name: 'Mail', url: APP }).catch((e: Error) => e);
    assert.match((local as Error).message, /409: .*starts projects on this PC/);
    await api('DELETE', '/sites/staging');
    assert.equal(existsSync(path.join(MAILBOX, 'environments', 'staging.yaml')), false);
  });

  test("a site's own values: its username, password and 2FA key replace the account's there, and go again", async () => {
    await api('PUT', '/sites/release', { name: 'Release', url: APP });
    const own = await api<AccountInfo>('PUT', '/accounts/ben', { name: 'Ben', username: 'ben@release.test', password: 'release-pass', totpKey: ANNA.totpKey, site: 'release' });
    assert.deepEqual(own.siteValues, { release: { username: 'ben@release.test', password: true, twoFactor: true } });
    assert.equal(own.username, BEN.username, "the account's own username stays");
    const secrets = readFileSync(path.join(MAILBOX, 'secrets.local.yaml'), 'utf8');
    assert.match(secrets, /account\.ben\.password@release: pwt:v1:/);
    assert.ok(!secrets.includes('release-pass'));
    const back = await api<AccountInfo>('DELETE', '/accounts/ben/sites/release');
    assert.equal(back.siteValues, undefined);
    assert.doesNotMatch(readFileSync(path.join(MAILBOX, 'secrets.local.yaml'), 'utf8'), /@release/);
    await api('DELETE', '/sites/release');
  });
});

describe('routines, variants, test plans', () => {
  let queueRun: CheckRunInfo;

  test("a routine signs in by typing the account's variables: its username, its password, a fresh 2FA code (never one used before)", async () => {
    await api('PUT', '/flows/ben-inbox', {
      id: 'ben-inbox',
      name: 'Ben finds the message',
      inputs: [{ name: 'Subject', value: 'Welcome to Mailbox' }],
      steps: [...signIn('ben'), { action: 'expect', assert: 'text', target: "getByRole('list', { name: 'Messages' })", input: 'Subject' }],
    });
    // Twice in a row: the second run waits for a new code (the mailbox refuses a code twice).
    for (let i = 0; i < 2; i++) {
      const run = await waitForRunDone((await api<RunInfo>('POST', '/runs', { routineId: 'flow/ben-inbox', deviceIds: ['desktop-1440'] })).id);
      assert.equal(run.status, 'passed', describeRun(run));
      // What the run records of its variables has no password in it.
      assert.deepEqual(run.inputs, { Subject: 'Welcome to Mailbox' });
    }
  });

  test('a test plan: variables shared ({run}, another account), every variant with what the page must show, on a size', async () => {
    await api('PUT', '/flows/send-message', {
      id: 'send-message',
      name: 'Anna writes to Ben',
      inputs: [{ name: 'Subject', value: 'Invoice {run}' }],
      steps: [
        ...signIn('anna'),
        { action: 'goto', url: '/compose' },
        { action: 'fill', target: "getByLabel('To')", value: '{ben.username}' },
        { action: 'fill', target: "getByLabel('Subject')", input: 'Subject' },
        { action: 'fill', target: "getByLabel('Message')", value: 'Hello Ben' },
        { action: 'click', target: "getByRole('button', { name: 'Send' })", calls: ['POST /api/messages'] },
        { action: 'expect', assert: 'visible', target: "getByText('Message sent')" },
      ],
      variants: [
        { id: 'unreachable', name: 'Server unreachable', changes: [{ request: 'POST /api/messages', respond: 'unreachable' }], expect: [{ action: 'expect', assert: 'text', target: "getByRole('alert')", value: "Couldn't send the message" }] },
        { id: 'user-gone', name: 'Recipient no longer exists', changes: [{ request: 'POST /api/messages', respond: { status: 404, body: { error: 'No user with that email.' } } }], expect: [{ action: 'expect', assert: 'text', target: "getByRole('alert')", value: 'No user with that email' }] },
        { id: 'unchecked', name: 'Not checked yet', changes: [{ request: 'POST /api/messages', respond: { status: 500 } }], expect: [] },
        { id: 'wrong', name: 'A wrong check', changes: [{ request: 'POST /api/messages', respond: { status: 500, body: { error: 'Broken' } } }], expect: [{ action: 'expect', assert: 'text', target: "getByRole('alert')", value: 'All good' }] },
      ],
    });
    await api('PUT', '/flows/ben-inbox', {
      id: 'ben-inbox',
      name: 'Ben finds the message',
      inputs: [{ name: 'Subject', value: 'Invoice {run}' }],
      steps: [...signIn('ben'), { action: 'expect', assert: 'text', target: "getByRole('list', { name: 'Messages' })", input: 'Subject' }],
    });
    assert.deepEqual((await api<WorkspaceSnapshot>('GET', '/workspace')).issues, []);
    await api('PUT', '/checks/messages', { id: 'messages', name: 'Messages', on: 'manual', routines: ['flow/send-message', 'flow/ben-inbox'], devices: ['desktop-1440'], by: 'click' });
    queueRun = await waitForCheckRun((await api<CheckRunInfo>('POST', '/check-runs', { checkId: 'messages' })).id, 600_000);

    assert.deepEqual(
      queueRun.items.map((i) => `${i.routineId} ${i.variant?.id ?? 'default'} ${i.status}`),
      ['flow/send-message default passed', 'flow/send-message unreachable passed', 'flow/send-message user-gone passed', 'flow/send-message unchecked passed', 'flow/send-message wrong failed', 'flow/ben-inbox default passed'],
    );
    // One {run} for the test run: Ben found the subject Anna sent.
    const runs = await Promise.all(queueRun.items.map((i) => runOf(i.runId!)));
    // One 2FA code for Anna in the whole test run: one run typed it, the others took its session
    // (after going through the sign-in page themselves, on their own size).
    const anna = runs.filter((r) => r.routineId === 'flow/send-message');
    const titles = (r: RunInfo) => r.devices[0]!.tests[0]!.steps.map((s) => s.title);
    const shared = anna.filter((r) => titles(r).some((t) => t.startsWith('Signed in with the session')));
    assert.equal(shared.length, anna.length - 1, anna.map((r) => titles(r).join(' / ')).join('\n'));
    const one = shared[0]!;
    const steps = (await api<RunPath>('GET', `/runs/${one.id}/path?device=${one.devices[0]!.device.id}&test=${encodeURIComponent(one.devices[0]!.tests[0]!.id)}`)).steps.flatMap((s) => s.entries);
    assert.ok(steps.some((e) => e.title.startsWith('Fill') && e.target === "getByLabel('Password')"), 'it typed the password on the sign-in page itself');
    // Compact (a test plan's default): the page snapshots without the screen recording; the final picture at 1×.
    assert.equal(one.detail, 'compact');
    assert.ok(steps.some((e) => e.exact && e.after), 'steps open in the path, drawn from the page snapshots');
    const trace = unzipSync(readFileSync(path.join(DATA, 'runs', one.id, one.devices[0]!.tests[0]!.trace!)));
    assert.equal(Object.keys(trace).filter((n) => n.includes('screencast')).length, 0, 'no screen recording');
    assert.ok(Object.keys(trace).some((n) => n.endsWith('.trace')), 'the page snapshots are there');
    const final = one.devices[0]!.tests[0]!.screenshot!;
    assert.match(final, /\.jpeg$/);
    // A routine's runs go side by side.
    assert.ok(anna.some((a) => anna.some((b) => a !== b && a.createdAt < b.endedAt! && b.createdAt < a.endedAt!)), 'runs of a routine overlap');
    assert.deepEqual([...new Set(runs.map((r) => r.inputs?.Subject))], [`Invoice ${queueRun.runCode}`]);
    assert.match(runs[3]!.devices[0]!.tests[0]!.endState?.message ?? '', /Couldn't send the message/);
    assert.equal(queueRun.status, 'failed');
    assert.deepEqual([...new Set(queueRun.problems.filter((p) => p.severity === 'fail').map((p) => p.variant))], ['A wrong check']);
  });

  test("variants' answers never reach the backend: the mailbox got only the message of the default run", async () => {
    const logs = await api<LogEntry[]>('GET', '/logs?limit=5000');
    const sent = logs.filter((l) => l.text.includes(`message sent: Invoice ${queueRun.runCode} → ${BEN.username}`));
    assert.equal(sent.length, 1, logs.filter((l) => l.text.includes('message sent')).map((l) => l.text).join('\n'));
  });

  test("accessibility: the test plan's runs checked every screen (not by keyboard); the app's report collects them; the inspector replays a routine to a screen", async () => {
    const runs = await Promise.all(queueRun.items.map((i) => runOf(i.runId!)));
    const ben = runs.find((r) => r.routineId === 'flow/ben-inbox')!;
    const screens = ben.devices[0]!.tests[0]!.a11y ?? [];
    assert.deepEqual(screens.map((s) => s.checkpoint), ['Start'], JSON.stringify(screens).slice(0, 500));
    assert.match(screens[0]!.url, /\/inbox$/);
    const report = await api<A11yReport>('GET', '/accessibility');
    assert.ok(report.screens >= runs.length, `${report.screens} screens`);
    for (const issue of report.issues) assert.ok(issue.places.every((p) => p.runId && p.deviceId && p.checkpoint), issue.id);

    // The inspector: Ben's inbox, live, as a screen reader and a keyboard user get it.
    const session = await api<SessionInfo>('POST', '/sessions', { deviceId: 'desktop-1440', label: 'accessibility' });
    try {
      await api('POST', `/sessions/${session.id}/a11y/screen`, { routineId: 'flow/ben-inbox', step: screens[0]!.step });
      const reading = await api<{ role: string; name: string }[]>('GET', `/sessions/${session.id}/a11y/reading`);
      assert.ok(reading.some((i) => i.role === 'heading' && i.name === 'Inbox'), JSON.stringify(reading).slice(0, 400));
      const walk = await api<{ stops: { announcement: string }[] }>('POST', `/sessions/${session.id}/a11y/tab-walk`, {});
      assert.ok(walk.stops.length > 0);
      const audit = await api<{ findings: unknown[]; passed: number }>('POST', `/sessions/${session.id}/a11y/audit`);
      assert.ok(audit.passed > 0);
      const seen = await api<SessionInfo>('PUT', `/sessions/${session.id}/vision`, { deficiency: 'deuteranopia', textScale: 2, forcedColors: false, moreContrast: false, reducedMotion: true });
      assert.equal(seen.vision?.deficiency, 'deuteranopia');
    } finally {
      await api('DELETE', `/sessions/${session.id}`);
    }
  });

  test('a routine on its own: its sizes and input (taps on the phone), as it remembers them', async () => {
    const run = await waitForCheckRun((await api<CheckRunInfo>('POST', '/check-runs', { check: { name: 'Ben finds the message', routines: ['flow/ben-inbox'], devices: ['desktop-1440', 'iphone-15'], by: 'click', inputs: [{ name: 'Subject', value: 'Welcome to Mailbox' }] } })).id, 300_000);
    assert.deepEqual(run.passes, [
      { input: 'mouse', devices: ['desktop-1440'] },
      { input: 'touch', devices: ['iphone-15'] },
    ]);
    assert.ok(['passed', 'warning'].includes(run.status), JSON.stringify(run.problems));
  });
});

describe('recording', { skip: !uiBuilt() && 'the UI is not built (npm run build)' }, () => {
  let browser: Browser;
  let ref: Page;
  let session: SessionInfo;
  let screen: WebSocket;
  let events: WebSocket;
  let prompt: RecorderPrompt | null = null;

  const send = (msg: object) => screen.send(JSON.stringify(msg));
  async function click(p: { x: number; y: number }, wait = 900) {
    send({ type: 'mouse', action: 'move', ...p });
    send({ type: 'mouse', action: 'down', ...p, button: 'left' });
    send({ type: 'mouse', action: 'up', ...p, button: 'left' });
    await sleep(wait);
  }
  async function type(text: string) {
    for (const key of text) {
      send({ type: 'key', action: 'down', key });
      send({ type: 'key', action: 'up', key });
    }
    await sleep(900);
  }
  async function center(locator: Locator) {
    const b = (await locator.boundingBox())!;
    return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) };
  }
  const recorder = () => api<RecorderState>('GET', `/sessions/${session.id}/recorder`);

  async function open(url: string) {
    screen?.close();
    if (session) await api('DELETE', `/sessions/${session.id}`);
    session = await api<SessionInfo>('POST', '/sessions', { deviceId: 'desktop-1440', url });
    await waitFor(async () => (await api<SessionInfo[]>('GET', '/sessions')).find((s) => s.id === session.id)?.url.startsWith(url) ?? false, 15_000, 'the page to load');
    screen = new WebSocket(`${BASE.replace('http', 'ws')}/ws/screen/${session.id}`);
    await new Promise((r) => (screen.onopen = r));
    await sleep(500);
  }

  before(async () => {
    browser = await chromium.launch({ channel: 'chromium' });
    ref = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    events = new WebSocket(`${BASE.replace('http', 'ws')}/ws`);
    events.onmessage = (m) => {
      const e = JSON.parse(String(m.data));
      if (e.type === 'recorder.prompt' && e.sessionId === session?.id) prompt = e.prompt;
    };
  });
  after(async () => {
    screen?.close();
    events?.close();
    if (session) await api('DELETE', `/sessions/${session.id}`).catch(() => {});
    await browser?.close();
  });

  test("recording a login: typing an account's username, password and current code records its variables; each step's requests are noted", async () => {
    await open(`${MAIL}/login`);
    await api('POST', `/sessions/${session.id}/recorder/start`);
    await ref.goto(`${MAIL}/login`);
    await click(await center(ref.getByLabel('Email')));
    await type(ANNA.username);
    await click(await center(ref.getByLabel('Password')));
    await type(ANNA.password);
    await click(await center(ref.getByRole('button', { name: 'Sign in' })), 1500);
    // The reference page shows the code step too (Ben's password; no code is used up).
    await ref.getByLabel('Email').fill(BEN.username);
    await ref.getByLabel('Password').fill(BEN.password);
    await ref.getByRole('button', { name: 'Sign in' }).click();
    await click(await center(ref.getByLabel('Code')));
    await type(codeOf(ANNA.totpKey));
    await click(await center(ref.getByRole('button', { name: 'Verify' })), 2000);
    const state = await recorder();
    assert.deepEqual(state.steps.slice(1).map(({ calls: _calls, ...s }) => s), [
      { action: 'fill', target: "getByRole('textbox', { name: 'Email' })", value: '{anna.username}' },
      { action: 'fill', target: "getByRole('textbox', { name: 'Password' })", value: '{anna.password}' },
      { action: 'click', target: "getByRole('button', { name: 'Sign in' })" },
      { action: 'fill', target: "getByRole('textbox', { name: 'Code' })", value: '{anna.code}' },
      { action: 'click', target: "getByRole('button', { name: 'Verify' })" },
    ]);
    assert.ok(state.requests?.[3]?.some((r) => r.key === 'POST /api/login' && r.status === 200), JSON.stringify(state.requests));
    assert.ok(state.requests?.[5]?.some((r) => r.key === 'POST /api/login/code'), JSON.stringify(state.requests));
    // The steps note them, and saving keeps what they sent and got: sign-ins replaced.
    assert.deepEqual(state.steps[3]!.calls, ['POST /api/login']);
    assert.ok(state.steps[5]!.calls?.includes('POST /api/login/code'));
    const recorded = Object.fromEntries(Object.values(state.requests ?? {}).flat().map((r) => [r.key, r]));
    await api('PUT', '/flows/recorded-login', { id: 'recorded-login', name: 'Recorded login', steps: state.steps, recorded });
    const calls = await api<Record<string, { requestBody?: string; body?: string; status?: number }>>('GET', '/flows/recorded-login/calls');
    assert.equal(calls['POST /api/login']?.status, 200);
    assert.match(calls['POST /api/login']!.requestBody!, /anna@mail\.test/);
    assert.doesNotMatch(JSON.stringify(calls), new RegExp(ANNA.password));
    assert.doesNotMatch(calls['POST /api/login/code']?.body ?? '', /eyJ|"access_token": "(?!•••)/);
    await api('DELETE', '/flows/recorded-login');
    assert.equal(existsSync(path.join(MAILBOX, 'flows', 'recorded-login.calls.json')), false);
  });

  test("clicking a field offers the variables: picking one types the account's real value, the step keeps its variable; typing by hand closes the offer", async () => {
    await open(`${MAIL}/login`);
    await api('POST', `/sessions/${session.id}/recorder/start`);
    await ref.goto(`${MAIL}/login`);
    const pick = async (field: string, value: string) => {
      prompt = null;
      await click(await center(ref.getByLabel(field)));
      await waitFor(async () => prompt?.kind === 'type', 5_000, 'the variables to type');
      await api('POST', `/sessions/${session.id}/recorder/answer`, { kind: 'type', value });
    };
    await pick('Email', '{anna.username}');
    await pick('Password', '{anna.password}');
    // What the page got: the real values (read back from the live page).
    const typed = await api<{ steps: FlowStep[] }>('GET', `/sessions/${session.id}/recorder`);
    assert.deepEqual(typed.steps.slice(1), [
      { action: 'fill', target: "getByRole('textbox', { name: 'Email' })", value: '{anna.username}' },
      { action: 'fill', target: "getByRole('textbox', { name: 'Password' })", value: '{anna.password}' },
    ]);
    await click(await center(ref.getByRole('button', { name: 'Sign in' })), 2000);
    // The mailbox took them: it asks for the code now.
    await ref.getByLabel('Email').fill(ANNA.username);
    await ref.getByLabel('Password').fill(ANNA.password);
    await ref.getByRole('button', { name: 'Sign in' }).click();
    prompt = null;
    await click(await center(ref.getByLabel('Code')));
    await waitFor(async () => prompt?.kind === 'type', 5_000, 'the variables to type');
    await api('POST', `/sessions/${session.id}/recorder/answer`, { kind: 'type', value: '{anna.code}' });
    await click(await center(ref.getByRole('button', { name: 'Verify' })), 2500);
    const steps = (await recorder()).steps;
    assert.ok(steps.some((s) => s.action === 'fill' && s.value === '{anna.code}'), JSON.stringify(steps));
    assert.ok(
      (await api<SessionInfo[]>('GET', '/sessions')).find((s) => s.id === session.id)?.url.endsWith('/inbox'),
      'signed in with the values the variables typed',
    );
    // Typing by hand closes the offer and is recorded as before.
    await open(`${MAIL}/login`);
    await api('POST', `/sessions/${session.id}/recorder/start`);
    await ref.goto(`${MAIL}/login`);
    prompt = null;
    await click(await center(ref.getByLabel('Email')));
    await waitFor(async () => prompt?.kind === 'type', 5_000, 'the variables to type');
    await type('someone@mail.test');
    await waitFor(async () => prompt === null, 5_000, 'the offer to close');
    await sleep(800);
    assert.deepEqual((await recorder()).steps.at(-1), { action: 'fill', target: "getByRole('textbox', { name: 'Email' })", value: 'someone@mail.test' });
  });

  test('Show me: the browser replays to the step making the request (signing in with a fresh code) with the variant in place; a check recorded then is the variant’s', async () => {
    await open(`${MAIL}/login`);
    const steps: FlowStep[] = [
      ...signIn('anna').slice(0, -1),
      { action: 'goto', url: '/compose' },
      { action: 'fill', target: "getByLabel('To')", value: '{ben.username}' },
      { action: 'fill', target: "getByLabel('Subject')", value: 'Hello' },
      { action: 'click', target: "getByRole('button', { name: 'Send' })", calls: ['POST /api/messages'] },
    ];
    await api('POST', `/sessions/${session.id}/recorder/start`, { steps });
    await api('POST', `/sessions/${session.id}/recorder/show-variant`, { variant: { id: 'unreachable', name: 'Server unreachable', changes: [{ request: 'POST /api/messages', respond: 'unreachable' }], expect: [] } });
    await waitFor(async () => !!(await recorder()).variant?.ready || !!(await recorder()).variant?.error, 90_000, 'the variant to show');
    assert.equal((await recorder()).variant?.error, undefined);
    assert.equal((await recorder()).mode, 'assert');
    // The reference page shows the same, without signing in (no code is used up).
    await ref.route('**/api/me', (route) => route.fulfill({ json: { user: { email: ANNA.username, name: 'Anna Berg' } } }));
    await ref.route('**/api/messages', (route) => (route.request().method() === 'POST' ? route.abort('connectionrefused') : route.fulfill({ json: [] })));
    await ref.goto(`${MAIL}/compose`);
    await ref.getByLabel('To').fill(BEN.username);
    await ref.getByLabel('Subject').fill('Hello');
    await ref.getByRole('button', { name: 'Send' }).click();
    const alert = ref.getByRole('alert');
    await alert.waitFor();
    prompt = null;
    await click(await center(alert));
    await waitFor(async () => prompt?.kind === 'assert', 5_000, 'the check menu');
    await api('POST', `/sessions/${session.id}/recorder/answer`, { kind: 'assert', assert: 'text', value: "Couldn't send the message" });
    const done = await api<{ steps: FlowStep[] }>('POST', `/sessions/${session.id}/recorder/end-variant`);
    assert.equal(done.steps.length, 1);
    assert.equal(done.steps[0]!.action, 'expect');
    const after = await recorder();
    // The steps as they were (the replay noted their requests; the variant's answer isn't the step's).
    assert.deepEqual(after.steps.map(({ calls: _c, ...s }) => s), steps.map(({ calls: _c, ...s }) => s));
    assert.deepEqual(after.steps.at(-1)!.calls, ['POST /api/messages']);
    assert.equal(after.variant, undefined);
  });
});

describe('the tester’s pages', { skip: !uiBuilt() && 'the UI is not built (npm run build)' }, () => {
  let browser: Browser;
  const errors: string[] = [];
  before(async () => {
    browser = await chromium.launch({ channel: 'chromium' });
  });
  after(async () => {
    await browser?.close();
  });
  async function open(route: string): Promise<Page> {
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    page.on('pageerror', (e) => errors.push(`${route}: ${e.message}`));
    await page.goto(BASE + route);
    return page;
  }
  const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

  test('the menu has Project, Routines, Test plans, History, Accessibility and Android; the Project page: sites and accounts (their variables, their codes); nothing of the other pages in the top bar', async () => {
    const page = await open('/');
    await page.waitForURL(/\/project$/);
    assert.deepEqual(await page.locator('.nav a').allInnerTexts(), ['Project', 'Routines', 'Test plans', 'History', 'Accessibility', 'Android']);
    await page.getByRole('cell', { name: /Mailbox demo/ }).waitFor();
    const anna = page.getByRole('row', { name: /anna@mail\.test/ });
    await anna.getByText('{anna.password}').waitFor();
    await anna.getByText(/\d{3} \d{3}/).waitFor();
    assert.equal(await page.getByTestId('checks-pill').count(), 0);
    assert.equal(await overflow(page), 0);
    await page.close();
  });

  test('Routines: its variants, its results as a grid; the editor: the accounts as variables, picked for a typed step, its variants; Test plans', async () => {
    const page = await open('/routines');
    const row = page.getByRole('row', { name: /Anna writes to Ben/ });
    await row.getByText('5 variants').waitFor();
    await row.getByRole('link', { name: /Failed/ }).click();
    await page.getByText('Default').first().waitFor();
    await page.getByText('4 of 5 variants passed').first().waitFor();
    await page.getByText(/Showed “Couldn't send the message/).first().waitFor();
    assert.equal(await overflow(page), 0);
    await page.close();

    const editor = await open('/routines/flow/send-message');
    await editor.getByText('Variables').first().waitFor();
    await editor.locator('.account-chip', { hasText: 'Anna · password' }).first().waitFor();
    await editor.locator('.step-request', { hasText: 'POST /api/messages' }).waitFor();
    const variants = editor.locator('.editor-variants');
    await variants.getByText('Recipient no longer exists').waitFor();
    await variants.getByText('POST /api/messages → 404 · {"error":"No user with that email."}').waitFor();
    // A new variant starts from the request under a step: what it sent and got, its answer to change.
    await editor.locator('.step-request', { hasText: 'POST /api/messages' }).click();
    const dialog = editor.getByRole('dialog', { name: 'New variant' });
    await dialog.getByLabel('The request').waitFor();
    assert.equal(await dialog.getByLabel('The request').inputValue(), 'POST /api/messages');
    await dialog.getByRole('radio', { name: 'No answer' }).click();
    await dialog.getByLabel('What happens').selectOption('timeout');
    await dialog.getByPlaceholder('e.g. Server unreachable').fill('Times out');
    await dialog.getByRole('button', { name: 'Add' }).click();
    await variants.getByText('POST /api/messages → Timeout (15 s)').waitFor();
    await editor.close();

    const plans = await open('/plans');
    await plans.getByRole('row', { name: /Messages/ }).getByText('2 routines').waitFor();
    await plans.getByRole('button', { name: 'Edit' }).click();
    await plans.getByText('Variables the routines share').waitFor();
    assert.equal(await overflow(plans), 0);
    await plans.close();

    // History: past test runs and routine runs, opening their results.
    const history = await open('/history');
    const messages = history.getByRole('row', { name: /Messages/ }).first();
    await messages.getByText('Test plan').waitFor();
    await history.getByRole('row', { name: /Ben finds the message/ }).first().getByText('Routine').waitFor();
    await history.getByRole('radio', { name: 'Routines' }).click();
    assert.equal(await history.getByRole('row', { name: /Messages/ }).count(), 0, 'only routine runs');
    await history.getByRole('radio', { name: 'All' }).click();
    assert.equal(await overflow(history), 0);
    await history.getByRole('row', { name: /Messages/ }).first().click();
    await history.waitForURL(/\/results\//);
    // Back goes where the results were opened from, also after a reload.
    await history.reload();
    await history.getByRole('link', { name: 'Back to History' }).click();
    await history.waitForURL(/\/history$/);
    await history.close();

    // Accessibility: the app's issues from its runs; Inspect a screen picks a routine's screen.
    const a11y = await open('/accessibility');
    await a11y.getByText(/on \d+ screens?/).waitFor();
    await a11y.getByRole('radio', { name: 'Inspect a screen' }).click();
    await a11y.getByLabel('Screen').waitFor();
    assert.equal(await overflow(a11y), 0);
    await a11y.close();
    assert.deepEqual(errors, []);
  });
});

describe('apps', () => {
  test("another app has its own sites, accounts, routines and test plans; picking it stops the running site", async () => {
    const made = await api<WorkspaceSnapshot>('POST', '/apps', { name: 'CRM' });
    assert.deepEqual(made.app, { id: 'crm', name: 'CRM' });
    assert.deepEqual(made.apps.map((a) => a.id).sort(), ['crm', 'mail', 'shop']);
    assert.deepEqual([made.routines, made.checks, made.accounts, made.environments], [[], [], [], []]);
    assert.equal((await api<{ status: string }>('GET', '/env')).status, 'idle');
    assert.ok(existsSync(path.join(WORKSPACE, 'apps', 'crm', 'app.yaml')));
    const mail = await api<WorkspaceSnapshot>('POST', '/apps/mail/use');
    assert.equal(mail.app.id, 'mail');
    assert.ok(mail.routines.some((r) => r.id === 'flow/send-message'));
    assert.ok(mail.accounts.some((a) => a.id === 'anna'));
  });
});
