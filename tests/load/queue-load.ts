// A load test: one big queue against the Mailbox demo, on its own daemon and
// workspace (tests/e2e/harness.ts), measuring what a real queue of that size
// costs: the time, per run; how fast the app still answers while it runs;
// disk per run; and every run that didn't pass, with why.
//
//   npm run test:load                               20 sizes × 5 routines (3 variants each), click
//   LOAD_SIZES=20 LOAD_ROUTINES=30 LOAD_BY=both npm run test:load
//
// The report is printed and saved to .pwt-e2e/queue-load/report.json.
import { mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { CheckRunInfo, FlowStep, RunInfo, WorkspaceSnapshot } from '@pwt/shared';
import { api, APP_PORT, DATA, REPO, ROOT, startDaemon, waitFor, WORKSPACE } from '../e2e/harness.ts';

const SIZES = Number(process.env.LOAD_SIZES ?? 20);
const ROUTINES = Number(process.env.LOAD_ROUTINES ?? 5);
const BY = (process.env.LOAD_BY ?? 'click') as 'click' | 'keyboard' | 'both';
const DETAIL = (process.env.LOAD_DETAIL ?? 'compact') as 'compact' | 'full';

const MAIL_PORT = APP_PORT + 5;
const MAIL = `http://localhost:${MAIL_PORT}`;
const MAILBOX = path.join(WORKSPACE, 'apps', 'mail');

const signIn: FlowStep[] = [
  { action: 'checkpoint', name: 'Sign in as Anna' },
  { action: 'goto', url: '/login' },
  { action: 'fill', target: "getByLabel('Email')", value: '{anna.username}' },
  { action: 'fill', target: "getByLabel('Password')", value: '{anna.password}' },
  { action: 'click', target: "getByRole('button', { name: 'Sign in' })" },
  { action: 'fill', target: "getByLabel('Code')", value: '{anna.code}' },
  { action: 'click', target: "getByRole('button', { name: 'Verify' })" },
  { action: 'expect', assert: 'visible', target: "getByRole('heading', { name: 'Inbox' })" },
];
const shows = (text: string): FlowStep[] => [{ action: 'expect', assert: 'text', target: "getByRole('alert')", value: `Couldn't send the message: ${text}` }];

const daemon = await startDaemon();
try {
  // The Mailbox as an app of its own, started by the daemon.
  mkdirSync(path.join(MAILBOX, 'projects'), { recursive: true });
  mkdirSync(path.join(MAILBOX, 'environments'), { recursive: true });
  writeFileSync(path.join(MAILBOX, 'app.yaml'), 'name: Mailbox\n');
  writeFileSync(
    path.join(MAILBOX, 'projects', 'demo-mail.yaml'),
    `id: demo-mail\nname: Mailbox\nrepo: { path: ${JSON.stringify(path.join(REPO, 'examples/demo-mail'))} }\nservices:\n  - { id: web, runner: process, command: node server.mjs, env: { PORT: "${MAIL_PORT}" }, healthcheck: { url: "${MAIL}/health", timeoutSec: 20 } }\nhooks: { reset: node reset.mjs }\n`,
  );
  writeFileSync(path.join(MAILBOX, 'environments', 'mail.yaml'), `id: mail\nname: Mailbox\nprojects: { demo-mail: "@working" }\nentryUrl: ${MAIL}\n`);
  await api('POST', '/apps/mail/use');
  await api('PUT', '/accounts/anna', { name: 'Anna', username: 'anna@mail.test', password: 'anna-pass-1', totpKey: 'JBSWY3DPEHPK3PXP' });
  await api('PUT', '/accounts/ben', { name: 'Ben', username: 'ben@mail.test', password: 'ben-pass-1', totpKey: 'KRSXG5CTMVRXEZLU' });

  // The sizes: phones, tablets and desktops from 320 to 1920 wide.
  const sizes: string[] = [];
  for (let i = 0; i < SIZES; i++) {
    const width = Math.round(320 + (1600 * i) / Math.max(1, SIZES - 1));
    const type = width < 600 ? 'phone' : width < 1024 ? 'tablet' : 'desktop';
    const height = type === 'phone' ? 760 : type === 'tablet' ? 1024 : 900;
    const made = await api<{ id: string }>('POST', '/sizes', { name: `Load ${width}`, width, height, type });
    sizes.push(made.id);
  }

  // The routines: Anna writes to Ben, with three variants of the send.
  const routines: string[] = [];
  for (let i = 1; i <= ROUTINES; i++) {
    await api('PUT', `/flows/send-${i}`, {
      id: `send-${i}`,
      name: `Send ${i}`,
      inputs: [{ name: 'Subject', value: `Load ${i} {run}` }],
      steps: [
        ...signIn,
        { action: 'checkpoint', name: 'Write' },
        { action: 'goto', url: '/compose' },
        { action: 'fill', target: "getByLabel('To')", value: '{ben.username}' },
        { action: 'fill', target: "getByLabel('Subject')", input: 'Subject' },
        { action: 'fill', target: "getByLabel('Message')", value: 'Hello' },
        { action: 'checkpoint', name: 'Send' },
        { action: 'click', target: "getByRole('button', { name: 'Send' })", calls: ['POST /api/messages'] },
        { action: 'expect', assert: 'text', target: "getByRole('status')", value: 'Message sent' },
      ],
      variants: [
        { id: 'down', name: 'Server unreachable', changes: [{ request: 'POST /api/messages', respond: 'unreachable' }], expect: shows('Could not reach the server') },
        { id: 'error', name: 'Server error', changes: [{ request: 'POST /api/messages', respond: { status: 500, body: { error: 'Internal' } } }], expect: shows('The server is having trouble (HTTP 500)') },
        { id: 'gone', name: 'Recipient gone', changes: [{ request: 'POST /api/messages', respond: { status: 404, body: { error: 'No user with that email.' } } }], expect: shows('No user with that email.') },
      ],
    });
    routines.push(`flow/send-${i}`);
  }
  await api('PUT', '/checks/load', { id: 'load', name: 'Load', routines, devices: sizes, by: BY, detail: DETAIL });
  const ws = await api<WorkspaceSnapshot>('GET', '/workspace');
  if (ws.issues.length) throw new Error(`workspace issues: ${JSON.stringify(ws.issues)}`);

  await api('POST', '/env/mail/activate', {});
  await waitFor(async () => (await api<{ status: string }>('GET', '/env')).status === 'running', 60_000, 'the Mailbox to run');

  // Run it, sampling how fast the app answers meanwhile.
  const started = Date.now();
  const record = await api<CheckRunInfo>('POST', '/check-runs', { checkId: 'load' });
  const latencies: number[] = [];
  let run = record;
  let lastPrint = 0;
  while (['waiting', 'running'].includes(run.status)) {
    const t0 = performance.now();
    run = await api<CheckRunInfo>('GET', `/check-runs/${record.id}`);
    latencies.push(performance.now() - t0);
    if (Date.now() - lastPrint > 30_000) {
      lastPrint = Date.now();
      const done = run.items.filter((i) => !['pending', 'running', 'resetting'].includes(i.status)).length;
      console.log(`${Math.round((Date.now() - started) / 1000)} s: ${done} of ${run.items.length} runs done`);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  const took = Date.now() - started;

  // Disk per run, and every run that didn't pass.
  const size = (p: string): number => readdirSync(p, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? size(path.join(p, e.name)) : statSync(path.join(p, e.name)).size), 0);
  const runIds = run.items.flatMap((i) => (i.runId ? [i.runId] : []));
  const bytes = runIds.reduce((n, id) => n + size(path.join(DATA, 'runs', id)), 0);
  const runs = await api<RunInfo[]>('GET', `/check-runs/${record.id}/runs`);
  const signedIn = runs.filter((r) => r.devices[0]?.tests[0]?.steps.some((s) => s.title.startsWith('Signed in with the session'))).length;
  const notPassed = run.items.filter((i) => i.status !== 'passed').map((i) => ({ routine: i.routineName, variant: i.variant?.name ?? 'default', pass: run.passes[i.pass], status: i.status, error: (i.error ?? runs.find((r) => r.id === i.runId)?.devices[0]?.tests[0]?.error ?? '').split('\n')[0] }));
  latencies.sort((a, b) => a - b);
  const report = {
    queue: { sizes: SIZES, routines: ROUTINES, variantsEach: 3, by: BY, detail: DETAIL, runs: run.items.length },
    status: run.status,
    tookSeconds: Math.round(took / 1000),
    secondsPerRun: Math.round((took / run.items.length / 1000) * 100) / 100,
    passed: run.items.filter((i) => i.status === 'passed').length,
    notPassed,
    twoFactorCodesTyped: runs.length - signedIn,
    appAnswersMs: { median: Math.round(latencies[Math.floor(latencies.length / 2)] ?? 0), p95: Math.round(latencies[Math.floor(latencies.length * 0.95)] ?? 0), max: Math.round(latencies.at(-1) ?? 0) },
    diskPerRunKB: Math.round(bytes / runIds.length / 1024),
    diskTotalMB: Math.round(bytes / 1024 / 1024),
  };
  mkdirSync(ROOT, { recursive: true });
  writeFileSync(path.join(ROOT, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  await daemon.stop();
}
