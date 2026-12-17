import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { archiveCheck, archiveRoutine, deleteArchived, listArchived, restoreArchived } from '../src/config/archive.ts';
import { Workspace } from '../src/config/workspace.ts';

let root: string;
const load = () => Workspace.load(root, path.join(root, '.data'));
const exists = (rel: string) => existsSync(path.join(root, rel));
function write(rel: string, text: string) {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'pwt-archive-'));
  write('routines/shop/checkout.spec.ts', '// spec');
  write('routines/shop/helpers.ts', '// helpers');
  write('flows/sign-in-flow.yaml', 'id: sign-in\nname: Sign in\nsteps: []\n');
  write('plans/nightly.yaml', 'id: nightly\nname: Nightly\nroutines: [flow/sign-in]\ndevices: [desktop-1440]\n');
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('archive', () => {
  test('a recorded routine moves to archive/flows and out of the workspace', () => {
    const item = archiveRoutine(load(), 'flow/sign-in');
    assert.deepEqual({ ...item, archivedAt: 0 }, { kind: 'flow', id: 'flow/sign-in', name: 'Sign in', path: 'flows/sign-in-flow.yaml', archivedAt: 0 });
    assert.ok(!exists('flows/sign-in-flow.yaml'));
    const ws = load();
    assert.ok(!ws.routines.some((r) => r.id === 'flow/sign-in'));
    assert.deepEqual(
      ws.snapshot().archived.map((a) => a.id),
      ['flow/sign-in'],
    );
  });

  test('a code routine keeps its folder; helpers stay', () => {
    const item = archiveRoutine(load(), 'shop/checkout');
    assert.equal(item.path, 'routines/shop/checkout.spec.ts');
    assert.equal(item.name, 'Checkout');
    assert.ok(exists('archive/routines/shop/checkout.spec.ts'));
    assert.ok(exists('routines/shop/helpers.ts'));
    assert.ok(!load().routines.some((r) => r.id === 'shop/checkout'));
  });

  test('checks', () => {
    const item = archiveCheck(load(), 'nightly');
    assert.equal(item.path, 'plans/nightly.yaml');
    assert.equal(item.kind, 'check');
    assert.ok(!load().check('nightly'));
  });

  test('restore puts it back where it was', () => {
    archiveRoutine(load(), 'shop/checkout');
    const restored = restoreArchived(load(), 'routines/shop/checkout.spec.ts');
    assert.equal(restored.id, 'shop/checkout');
    assert.ok(exists('routines/shop/checkout.spec.ts'));
    assert.deepEqual(listArchived(root), []);
  });

  test('the same name archived twice gets "~2"; restoring removes it', () => {
    archiveRoutine(load(), 'shop/checkout');
    write('routines/shop/checkout.spec.ts', '// second version');
    const second = archiveRoutine(load(), 'shop/checkout');
    assert.equal(second.path, 'routines/shop/checkout~2.spec.ts');
    assert.equal(second.id, 'shop/checkout');
    restoreArchived(load(), second.path);
    assert.ok(exists('routines/shop/checkout.spec.ts'));
  });

  test('restoring over an existing id is refused', () => {
    archiveRoutine(load(), 'flow/sign-in');
    write('flows/other-file.yaml', 'id: sign-in\nname: New sign in\nsteps: []\n');
    assert.throws(() => restoreArchived(load(), 'flows/sign-in-flow.yaml'), (err: Error & { statusCode?: number }) => err.statusCode === 409);
    assert.ok(exists('archive/flows/sign-in-flow.yaml'), 'still archived');
  });

  test('a check using an archived routine is not a config issue (a deleted one is)', () => {
    archiveRoutine(load(), 'flow/sign-in');
    assert.deepEqual(load().issues, []);
    deleteArchived(root, 'flows/sign-in-flow.yaml');
    assert.deepEqual(
      load().issues.map((i) => i.message),
      ['routines: unknown routine "flow/sign-in"'],
    );
  });

  test('delete is permanent', () => {
    archiveCheck(load(), 'nightly');
    deleteArchived(root, 'plans/nightly.yaml');
    assert.deepEqual(listArchived(root), []);
    assert.ok(!exists('plans/nightly.yaml'));
  });

  test('paths outside the archive are refused', () => {
    for (const bad of ['../flows/sign-in-flow.yaml', 'flows', 'other/x.yaml', 'flows/missing.yaml']) {
      assert.throws(() => deleteArchived(root, bad), (err: Error & { statusCode?: number }) => err.statusCode === 404, bad);
    }
    assert.ok(exists('flows/sign-in-flow.yaml'));
  });

  test('unknown routines and checks', () => {
    assert.throws(() => archiveRoutine(load(), 'nope'), /unknown routine/);
    assert.throws(() => archiveCheck(load(), 'nope'), /unknown check/);
  });
});

