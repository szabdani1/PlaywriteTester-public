// Environment, routine runs (code + recorded) on several screen sizes, the
// visual path, secrets (never stored in plain text), the flows API.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { EnvState, FlowConfig, RunInfo, RunPath } from '@pwt/shared';
import { activateDemo, api, APP, APP_PORT, BASE, DATA, describeRun, REPO, runRoutine, startDaemon, SHOP, type Daemon } from './harness.ts';

const require = createRequire(path.join(REPO, 'packages/core/package.json'));
const { unzipSync, strFromU8 } = require('fflate') as typeof import('fflate');

let daemon: Daemon;
before(async () => {
  daemon = await startDaemon();
  await activateDemo();
});
after(() => daemon?.stop());

const runDir = (run: RunInfo) => path.join(DATA, 'runs', run.id);

describe('environment', () => {
  test('the test shop runs on its own port, with the card iframe origin next to it', async () => {
    const env = await api<EnvState>('GET', '/env');
    assert.equal(env.status, 'running');
    assert.equal(env.services[0]!.status, 'healthy');
    assert.ok((await fetch(`${APP}/health`)).ok);
    assert.ok((await fetch(`http://127.0.0.1:${APP_PORT + 1}/card`)).ok);
  });
});

describe('code routines', () => {
  test('checkout (with the cross-origin card iframe) passes on desktop and a small phone', async () => {
    const run = await runRoutine('shop/checkout', ['desktop-1440', 'iphone-se']);
    assert.equal(run.status, 'passed', describeRun(run));
    for (const d of run.devices) {
      const test = d.tests[0]!;
      assert.ok(test.trace, 'has a trace');
      assert.ok(test.steps.length >= 8, 'reports test.step checkpoints');
    }
  });

  test('the path has before/after images and exact snapshots for clicks', async () => {
    const run = (await api<RunInfo[]>('GET', '/runs')).find((r) => r.routineId === 'shop/checkout')!;
    const device = run.devices[0]!;
    const result = await api<RunPath>('GET', `/runs/${run.id}/path?device=${device.device.id}&test=${encodeURIComponent(device.tests[0]!.id)}`);
    const entries = result.steps.flatMap((s) => s.entries);
    const clicks = entries.filter((e) => e.kind === 'interaction' && e.title.startsWith('Click'));
    assert.ok(clicks.length >= 5);
    for (const click of clicks) {
      assert.ok(click.before && click.after, `${click.title} ${click.target} has images`);
      assert.ok(click.point, `${click.title} ${click.target} has a click point`);
    }
    assert.ok(clicks.some((c) => c.exact), 'uses exact DOM snapshots');
    // Card fields are filled inside the iframe.
    assert.ok(entries.some((e) => e.title.startsWith('Fill') && e.target?.includes('Card number')));
    const image = await fetch(`${BASE}/api/runs/${run.id}/files/${clicks[0]!.before}`);
    assert.equal(image.headers.get('content-type'), clicks[0]!.before!.endsWith('.png') ? 'image/png' : 'image/jpeg');
  });
});

describe('recorded flows', () => {
  test('hover menu, drag and drop, right-click menu and upload, on desktop and phone', async () => {
    const run = await runRoutine('flow/packing-list', ['desktop-1440', 'pixel-7']);
    assert.equal(run.status, 'passed', describeRun(run));
    assert.deepEqual(
      run.devices[0]!.tests[0]!.steps.map((s) => s.title),
      ['Browse a category from the hover menu', 'Drag items to Packed', 'Remove an item with the right-click menu', 'Import a list'],
    );
  });

  test('secrets: the flow file, run folder and trace never contain the password', async () => {
    const flowText = readFileSync(path.join(SHOP, 'flows/menu-sign-in.yaml'), 'utf8');
    assert.ok(!flowText.includes('demo1234'));
    assert.match(flowText, /secret: demo-password/);

    const run = await runRoutine('flow/menu-sign-in', ['desktop-1440', 'iphone-15']);
    assert.equal(run.status, 'passed', describeRun(run));

    const files = readdirSync(runDir(run), { recursive: true, encoding: 'utf8' });
    for (const rel of files.filter((f) => /\.(ts|mjs|json)$/.test(f))) {
      assert.ok(!readFileSync(path.join(runDir(run), rel), 'utf8').includes('demo1234'), `${rel} contains the password`);
    }
    // Redaction runs right after each test; the path waits for it, so ask for the path first.
    const device = run.devices[0]!;
    const result = await api<RunPath>('GET', `/runs/${run.id}/path?device=${device.device.id}&test=${encodeURIComponent(device.tests[0]!.id)}`);
    const fill = result.steps.flatMap((s) => s.entries).find((e) => e.target === "getByLabel('Password')");
    assert.equal(fill?.title, 'Fill "•••"');
    for (const d of run.devices) {
      const entries = unzipSync(readFileSync(path.join(runDir(run), d.tests[0]!.trace!)));
      for (const [name, data] of Object.entries(entries)) {
        assert.ok(!strFromU8(data, true).includes('demo1234'), `trace entry ${name} (${d.device.id}) contains the password`);
      }
    }
  });

  test('a flow whose secret has no value fails with a helpful message', async () => {
    const flow: FlowConfig = {
      id: 'needs-secret',
      name: 'Needs a secret',
      steps: [
        { action: 'goto', url: '/login' },
        { action: 'fill', target: "getByLabel('Password')", secret: 'not-set-anywhere' },
      ],
    };
    await api('PUT', '/flows/needs-secret', flow);
    const run = await runRoutine('flow/needs-secret', ['desktop-1440']);
    assert.equal(run.status, 'failed');
    assert.match(run.devices[0]!.tests[0]!.error ?? '', /PWT_SECRET_NOT_SET_ANYWHERE/);
    await api('DELETE', '/flows/needs-secret');
  });
});

describe('flows API', () => {
  test('save, read, list as a routine, delete', async () => {
    const flow: FlowConfig = { id: 'api-roundtrip', name: 'API round trip', steps: [{ action: 'goto', url: '/' }] };
    await api('PUT', '/flows/api-roundtrip', flow);
    assert.deepEqual(await api('GET', '/flows/api-roundtrip'), flow);
    const ws = await api<{ routines: { id: string; kind: string }[] }>('GET', '/workspace');
    assert.ok(ws.routines.some((r) => r.id === 'flow/api-roundtrip' && r.kind === 'flow'));
    await api('DELETE', '/flows/api-roundtrip');
    await assert.rejects(api('GET', '/flows/api-roundtrip'), /404/);
  });

  test('invalid flows are refused with a readable error', async () => {
    await assert.rejects(api('PUT', '/flows/bad', { id: 'bad', name: 'Bad', steps: [{ action: 'click' }] }), /400/);
    await assert.rejects(api('PUT', '/flows/other', { id: 'bad', name: 'Bad', steps: [] }), /does not match/);
  });
});

describe('secrets API', () => {
  test('names only, never values', async () => {
    const list = await api<{ name: string; source: string }[]>('GET', '/secrets');
    assert.deepEqual(list, [{ name: 'demo-password', source: 'file' }]);
    assert.ok(!JSON.stringify(list).includes('demo1234'));
  });

  test('create from a hint reuses an existing name for the same value', async () => {
    assert.deepEqual(await api('POST', '/secrets', { hint: 'Password', value: 'demo1234' }), { name: 'demo-password' });
    assert.deepEqual(await api('POST', '/secrets', { hint: 'Password', value: 'other' }), { name: 'password' });
    await api('PUT', '/secrets/password', { value: 'changed' });
    // Every value on disk is encrypted, the one the harness wrote in plain text too.
    const file = readFileSync(path.join(SHOP, 'secrets.local.yaml'), 'utf8');
    assert.match(file, /^password: pwt:v1:/m);
    assert.ok(!/demo1234|changed|other/.test(file.replace(/^#.*$/gm, '')), file);
    await assert.rejects(api('PUT', '/secrets/Not%20Valid', { value: 'x' }), /400/);
  });
});
