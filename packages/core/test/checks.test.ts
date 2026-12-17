import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { CheckRunItem, InvariantFinding, RunInfo } from '@pwt/shared';
import { matchesUrl } from '../src/config/glob.ts';
import { stagesOf } from '../src/checks/manager.ts';
import { passesOf, selectRoutines } from '../src/checks/select.ts';
import { verdictOf } from '../src/checks/verdict.ts';
import { classifyFindings, effectiveInvariants } from '../src/runs/findings.ts';
import { Workspace } from '../src/config/workspace.ts';

let root: string;

function write(rel: string, text: string) {
  const file = path.join(root, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

const load = () => Workspace.load(root, path.join(root, '.data'));

before(() => {
  root = mkdtempSync(path.join(tmpdir(), 'pwt-checks-'));
  write('devices.yaml', 'devices:\n  - { id: desk, name: Desk, viewport: { width: 1280, height: 800 } }\n  - { id: phone, name: Phone, preset: iPhone 15 }\n');
  write('routines/mail/inbox.spec.ts', "import { test } from '@pwt/routine';\ntest('inbox', async () => {});\n");
  write('flows/send.yaml', 'id: send\nname: Send a message\nsteps: []\n');
});

/** Writes test plan files for one test, removes them after. */
function withQueues(files: Record<string, string>, fn: () => void) {
  for (const [name, text] of Object.entries(files)) write(`plans/${name}`, text);
  try {
    fn();
  } finally {
    rmSync(path.join(root, 'plans'), { recursive: true, force: true });
  }
}

after(() => rmSync(root, { recursive: true, force: true }));

describe('globs', () => {
  test('URLs: with or without a scheme', () => {
    assert.ok(matchesUrl('http://localhost:5190/api/analytics?x=1', ['**/api/analytics**']));
    assert.ok(matchesUrl('https://fonts.gstatic.com/s/inter.woff2', ['https://fonts.gstatic.com/**']));
    assert.ok(matchesUrl('http://localhost:5190/favicon.ico', ['/favicon.ico']));
    assert.ok(!matchesUrl('http://localhost:5190/api/cart', ['/api/analytics']));
  });
});

describe('test plans', () => {
  test('none until there is a file; one file per test plan', () => {
    assert.deepEqual(load().checkList, []);
    withQueues({ 'daily.yaml': 'id: daily\nname: Daily\nroutines: [flow/send, { routine: mail/inbox, reset: true }]\ndevices: [desk]\nby: both\n' }, () => {
      const ws = load();
      assert.deepEqual(ws.checkList.map((c) => [c.id, c.by]), [['daily', 'both']]);
      assert.equal(ws.checkFiles.get('daily'), path.join(root, 'plans', 'daily.yaml'));
      assert.deepEqual(ws.issues, []);
    });
  });

  test('unknown routines and sizes are reported, not fatal', () => {
    withQueues({ 'x.yaml': "id: x\nname: X\nroutines: [flow/gone]\ndevices: [desk, watch]\ninvariants: { ignoreConsole: ['(unclosed'] }\n" }, () => {
      const ws = load();
      assert.deepEqual(ws.issues.map((i) => `${i.file.replace(/\\/g, '/')}: ${i.message}`).sort(), [
        'plans/x.yaml: invariants.ignoreConsole: not a valid regular expression: (unclosed',
        'plans/x.yaml: routines: unknown routine "flow/gone"',
        'plans/x.yaml: unknown size "watch"',
      ]);
      assert.equal(ws.checkList.length, 1);
    });
  });

  test('routines in order, once each, a routine with its own reset; unknown ids', () => {
    const picked = selectRoutines(load(), { routines: ['flow/send', { routine: 'mail/inbox', reset: true }, 'flow/send', 'flow/gone'] });
    assert.deepEqual(
      picked.selection.map((s) => [s.routineId, s.reset]),
      [
        ['flow/send', undefined],
        ['mail/inbox', true],
      ],
    );
    assert.deepEqual(picked.unknown, ['flow/gone']);
  });

  test('passes: clicks on mouse sizes and taps on touch sizes; the keyboard on all; both', () => {
    const touch = (id: string) => id === 'phone';
    assert.deepEqual(passesOf({ devices: ['desk', 'phone'], by: 'click' }, touch), [
      { input: 'mouse', devices: ['desk'] },
      { input: 'touch', devices: ['phone'] },
    ]);
    // One size at a time: never two browsers racing in one run.
    assert.deepEqual(passesOf({ devices: ['desk', 'laptop', 'phone'], by: 'click' }, touch), [
      { input: 'mouse', devices: ['desk'] },
      { input: 'mouse', devices: ['laptop'] },
      { input: 'touch', devices: ['phone'] },
    ]);
    assert.deepEqual(passesOf({ devices: ['desk', 'phone'], by: 'keyboard' }, touch), [
      { input: 'keyboard', devices: ['desk'] },
      { input: 'keyboard', devices: ['phone'] },
    ]);
    assert.equal(passesOf({ devices: ['desk', 'phone'], by: 'both' }, touch).length, 4);
  });
});

describe('running a test plan', () => {
  test("stages: a routine's runs (sizes, inputs, variants) together, the routines in the test plan's order", () => {
    const item = (routineId: string, pass: number, variant?: string): CheckRunItem => ({
      routineId,
      routineName: routineId,
      pass,
      reset: false,
      status: 'pending',
      ...(variant ? { variant: { id: variant, name: variant } } : {}),
    });
    const items = [item('send', 0), item('send', 0, 'down'), item('read', 0), item('send', 1), item('send', 1, 'down'), item('read', 1)];
    assert.deepEqual(
      stagesOf(items).map((stage) => stage.map((i) => `${i.routineId}:${i.pass}:${i.variant?.id ?? '-'}`)),
      [
        ['send:0:-', 'send:0:down', 'send:1:-', 'send:1:down'],
        ['read:0:-', 'read:1:-'],
      ],
    );
  });
});

describe('what the page does unasked', () => {
  const raw: Omit<InvariantFinding, 'level'>[] = [
    { kind: 'pageError', message: 'TypeError: x is undefined', url: '/inbox', count: 1 },
    { kind: 'consoleError', message: 'ResizeObserver loop limit exceeded', count: 3 },
    { kind: 'consoleError', message: 'token abc123 expired', count: 1 },
    { kind: 'failedRequest', message: '500 Internal Server Error: GET http://localhost:5190/api/messages', count: 1 },
    { kind: 'clientError', message: '404 Not Found: GET http://localhost:5190/favicon.ico', count: 2 },
  ];

  test('notes by default (4xx off), a test plan\'s own levels and ignore lists, redaction', () => {
    const out = classifyFindings(raw, effectiveInvariants(), (t) => t.replace('abc123', '•••'));
    assert.deepEqual(
      out.map((f) => [f.kind, f.level, f.message]),
      [
        ['pageError', 'warn', 'TypeError: x is undefined'],
        ['consoleError', 'warn', 'ResizeObserver loop limit exceeded'],
        ['consoleError', 'warn', 'token ••• expired'],
        ['failedRequest', 'warn', '500 Internal Server Error: GET http://localhost:5190/api/messages'],
      ],
    );
    const strict = classifyFindings(raw, effectiveInvariants({ pageErrors: 'fail', clientErrors: 'warn', ignoreConsole: ['ResizeObserver loop'], ignoreRequests: ['/favicon.ico'] }));
    assert.deepEqual(
      strict.map((f) => [f.kind, f.level]),
      [
        ['pageError', 'fail'],
        ['consoleError', 'warn'],
        ['failedRequest', 'warn'],
      ],
    );
  });

  test('verdict: failures grouped across sizes, then findings by level', () => {
    const device = (id: string) => ({ id, name: id === 'desk' ? 'Desk' : 'Phone' }) as RunInfo['devices'][number]['device'];
    const run = (id: string, failing: boolean, findings: InvariantFinding[]): RunInfo =>
      ({
        id,
        status: failing ? 'failed' : 'passed',
        devices: ['desk', 'phone'].map((d) => ({
          device: device(d),
          status: failing ? 'failed' : 'passed',
          streamKey: '',
          tests: [
            {
              id: 't',
              title: 't',
              status: failing ? 'failed' : 'passed',
              error: failing ? 'expect(locator).toBeVisible() failed\n\nLocator: getByText(…)' : undefined,
              steps: failing ? [{ id: 's1', title: 'Send', depth: 0, status: 'failed' }] : [],
              invariants: findings,
            },
          ],
        })),
      }) as unknown as RunInfo;
    const runs = new Map([
      ['r1', run('r1', true, [])],
      ['r2', run('r2', false, [{ kind: 'consoleError', message: 'oops', count: 1, level: 'warn' }])],
    ]);
    const items: CheckRunItem[] = [
      { routineId: 'flow/send', routineName: 'Send', status: 'failed', runId: 'r1', reset: false, pass: 0 },
      { routineId: 'mail/inbox', routineName: 'Inbox', status: 'passed', runId: 'r2', reset: false, pass: 0 },
    ];
    const v = verdictOf(items, (id) => runs.get(id));
    assert.equal(v.status, 'failed');
    assert.deepEqual(
      v.problems.map((p) => [p.severity, p.kind, p.message, p.devices, p.detail, p.count]),
      [
        ['fail', 'run', 'expect(locator).toBeVisible() failed', ['Desk', 'Phone'], 'step: Send', undefined],
        ['warn', 'consoleError', 'oops', ['Desk', 'Phone'], undefined, 2],
      ],
    );

    runs.set('r1', run('r1', false, []));
    const ok = verdictOf(items.map((i) => ({ ...i, status: 'passed' })), (id) => runs.get(id));
    assert.equal(ok.status, 'warning');
    assert.equal(verdictOf(items, (id) => runs.get(id), 'cancelled').status, 'cancelled');
  });
});
