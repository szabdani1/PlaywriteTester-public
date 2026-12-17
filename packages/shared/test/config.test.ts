import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { CheckSchema, FlowSchema, FlowStepSchema, SecretNameSchema } from '../src/config.ts';
import { groupFlowSteps } from '../src/instrument/flow.ts';

describe('flow steps', () => {
  test('every step kind parses', () => {
    const steps = [
      { action: 'checkpoint', name: 'Start' },
      { action: 'goto', url: '/' },
      { action: 'click', target: "getByRole('button')" },
      { action: 'click', target: "getByText('Tent')", button: 'right' },
      { action: 'click', target: "getByRole('button')", double: true },
      { action: 'hover', target: "getByRole('link', { name: 'Shop' })" },
      { action: 'drag', target: "getByText('Tent')", to: "getByRole('list', { name: 'Packed' })" },
      { action: 'upload', target: "getByLabel('Import')", files: ['files/a.txt'] },
      { action: 'fill', target: "getByLabel('Email')", value: 'a@b.c' },
      { action: 'fill', target: "getByLabel('Password')", secret: 'demo-password' },
      { action: 'press', key: 'Enter' },
      { action: 'select', target: "getByLabel('Sort')", value: 'price-asc' },
      { action: 'check', target: "getByLabel('Terms')", checked: true },
      { action: 'expect', assert: 'count', target: "getByRole('listitem')", value: 3 },
      { action: 'expect', assert: 'url', value: '/account' },
      { action: 'goBack' },
      { action: 'reload', optional: true },
    ];
    for (const step of steps) assert.ok(FlowStepSchema.safeParse(step).success, JSON.stringify(step));
  });

  test('invalid steps are refused', () => {
    assert.ok(!FlowStepSchema.safeParse({ action: 'click' }).success);
    assert.ok(!FlowStepSchema.safeParse({ action: 'click', target: 'x', button: 'left' }).success);
    assert.ok(!FlowStepSchema.safeParse({ action: 'drag', target: 'x' }).success);
    assert.ok(!FlowStepSchema.safeParse({ action: 'fill', target: 'x', secret: 'Not Valid' }).success);
    assert.ok(!FlowStepSchema.safeParse({ action: 'teleport' }).success);
  });

  test('flow ids are slugs', () => {
    assert.ok(FlowSchema.safeParse({ id: 'buy-a-mug', name: 'Buy', steps: [] }).success);
    assert.ok(!FlowSchema.safeParse({ id: 'Buy a mug', name: 'Buy', steps: [] }).success);
  });

  test('secret names', () => {
    for (const ok of ['demo-password', 'card.number', 'pin_2']) assert.ok(SecretNameSchema.safeParse(ok).success, ok);
    for (const bad of ['Password', '-x', 'a b', '']) assert.ok(!SecretNameSchema.safeParse(bad).success, bad);
  });
});

describe('groupFlowSteps', () => {
  test('splits at checkpoints and keeps original indexes', () => {
    const groups = groupFlowSteps([
      { action: 'goto', url: '/' },
      { action: 'checkpoint', name: 'Cart' },
      { action: 'click', target: 'a' },
      { action: 'click', target: 'b' },
      { action: 'checkpoint', name: 'Empty' },
    ]);
    assert.deepEqual(
      groups.map((g) => [g.name, g.steps.map((s) => s.index)]),
      [
        ['Start', [0]],
        ['Cart', [2, 3]],
        ['Empty', []],
      ],
    );
  });

  test('no implicit "Start" group when the flow begins with a checkpoint', () => {
    const groups = groupFlowSteps([{ action: 'checkpoint', name: 'Open' }, { action: 'goto', url: '/' }]);
    assert.deepEqual(
      groups.map((g) => g.name),
      ['Open'],
    );
  });
});

describe('checks', () => {
  test('defaults: by click, no reset, keep going after failures', () => {
    const check = CheckSchema.parse({ id: 'nightly', name: 'Nightly', routines: ['flow/send'], devices: ['desktop-1440'] });
    assert.equal(check.by, 'click');
    assert.equal(check.reset, 'none');
    assert.equal(check.stopOnFailure, false);
  });

  test('routines are ids, or one routine with its own reset', () => {
    const check = CheckSchema.parse({
      id: 'x',
      name: 'X',
      routines: ['flow/send', { routine: 'flow/inbox', reset: true }],
      devices: ['d'],
      reset: 'before-each',
    });
    assert.deepEqual(check.routines[1], { routine: 'flow/inbox', reset: true });
  });

  test('needs routines, a device and a valid reset mode', () => {
    assert.ok(!CheckSchema.safeParse({ id: 'x', name: 'X', routines: [], devices: ['d'] }).success);
    assert.ok(!CheckSchema.safeParse({ id: 'x', name: 'X', routines: ['all'], devices: [] }).success);
    assert.ok(!CheckSchema.safeParse({ id: 'x', name: 'X', routines: ['all'], devices: ['d'], reset: 'before-suite' }).success);
    assert.ok(CheckSchema.safeParse({ id: 'x', name: 'X', routines: ['all'], devices: ['d'], reset: 'once' }).success);
  });
});
