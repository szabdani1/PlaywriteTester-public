import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { Workspace } from '../src/config/workspace.ts';

let root: string;

function write(rel: string, text: string) {
  const file = path.join(root, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

before(() => {
  root = mkdtempSync(path.join(tmpdir(), 'pwt-ws-'));
  mkdirSync(path.join(root, 'repo'));
  write(
    'projects/shop.yaml',
    `id: shop
name: Shop
repo: { path: ./repo }
services:
  - { id: web, name: Web, runner: process, command: node server.mjs, healthcheck: { url: http://localhost:1/health } }
`,
  );
  write('environments/local.yaml', 'id: local\nname: Local\nprojects: { shop: "@working" }\nentryUrl: http://localhost:1\n');
  write('devices.yaml', 'devices:\n  - { id: desk, name: Desk, viewport: { width: 1280, height: 800 } }\n  - { id: phone, name: Phone, preset: iPhone 15 }\n');
  write('routines/shop/browse.spec.ts', '// spec');
  write('routines/shop/helpers.ts', '// not a routine');
  write('flows/sign-in.yaml', 'id: sign-in\nname: Sign in\nsteps:\n  - { action: checkpoint, name: Open }\n  - { action: goto, url: / }\n  - { action: fill, target: "getByLabel(\'Password\')", secret: pw }\n');
  write('flows/broken.yaml', 'id: Broken Flow\nname: x\nsteps: []\n');
  write(
    'plans/nightly.yaml',
    'id: nightly\nname: Nightly\nroutines:\n  - shop/browse\n  - { routine: flow/sign-in, reset: true }\n  - shop/missing\ndevices: [desk, tablet]\nreset: before-each\n',
  );
});
after(() => rmSync(root, { recursive: true, force: true }));

describe('Workspace.load', () => {
  test('loads projects, environments and devices', () => {
    const ws = Workspace.load(root, path.join(root, '.data'));
    assert.deepEqual([...ws.projects.keys()], ['shop']);
    assert.equal(ws.projects.get('shop')!.repo.path, path.join(root, 'repo'));
    assert.deepEqual([...ws.environments.keys()], ['local']);
    assert.deepEqual([...ws.devices.keys()], ['desk', 'phone']);
    assert.equal(ws.devices.get('phone')!.category, 'phone');
  });

  test('routines: code specs (not helpers) and recorded flows', () => {
    const ws = Workspace.load(root, path.join(root, '.data'));
    assert.deepEqual(
      ws.routines.map((r) => [r.id, r.kind]),
      [
        ['shop/browse', 'spec'],
        ['flow/sign-in', 'flow'],
      ],
    );
    assert.equal(ws.routines[1]!.stepCount, 2); // checkpoints don't count
  });

  test('test plans are loaded, with references checked', () => {
    const ws = Workspace.load(root, path.join(root, '.data'));
    const check = ws.check('nightly')!;
    assert.equal(check.reset, 'before-each');
    assert.equal(check.stopOnFailure, false);
    assert.deepEqual(check.routines[1], { routine: 'flow/sign-in', reset: true });
    const messages = ws.issues.filter((i) => i.file.includes('nightly')).map((i) => i.message);
    assert.deepEqual(messages.sort(), ['routines: unknown routine "shop/missing"', 'unknown size "tablet"']);
  });

  test('invalid files become issues instead of crashing', () => {
    const ws = Workspace.load(root, path.join(root, '.data'));
    assert.ok(ws.issues.some((i) => i.file.includes('broken.yaml')));
    assert.ok(!ws.flows.has('Broken Flow'));
  });

  test('snapshot includes the test plans for the UI', () => {
    const snap = Workspace.load(root, path.join(root, '.data')).snapshot();
    assert.deepEqual(
      snap.checks.map((s) => s.id),
      ['nightly'],
    );
  });

  test("an app's folder: its name from app.yaml, the sizes from the workspace around it", () => {
    write('apps/crm/app.yaml', 'name: CRM\n');
    write('apps/crm/flows/lead.yaml', 'id: lead\nname: New lead\nsteps: []\n');
    const ws = Workspace.load(path.join(root, 'apps', 'crm'), path.join(root, '.data'), root);
    assert.deepEqual(ws.app, { id: 'crm', name: 'CRM' });
    assert.deepEqual([...ws.devices.keys()], ['desk', 'phone']);
    assert.deepEqual(ws.routines.map((r) => r.id), ['flow/lead']);
    assert.deepEqual(ws.issues, []);
  });

  test('a missing workspace folder is an issue', () => {
    const ws = Workspace.load(path.join(root, 'nope'), path.join(root, '.data'));
    assert.equal(ws.issues.length, 1);
  });
});
