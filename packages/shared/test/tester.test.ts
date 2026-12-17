import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { changeLabel, readableError, fillInputs, fillTyped, routineSizes, runCode, testerPasses, unknownTokens, usernamesOn, type FlowConfig, type ResolvedDevice, variantPlan, variantStart } from '../src/index.ts';

describe('values', () => {
  const at = new Date(2026, 9, 19, 9, 5);
  const ctx = { run: 'K7Q2XA', at, usernames: { ben: 'ben@shop.test' } };

  test('{run}, {date}, {time} and another account’s username are filled in; anything else stays as written', () => {
    assert.deepEqual(
      fillInputs(
        [
          { name: 'Subject', value: 'Invoice {run} of {date} {time}' },
          { name: 'To', value: '{ben.username}' },
          { name: 'Odd', value: '{nobody.username} {typo} {}' },
        ],
        ctx,
      ),
      { Subject: 'Invoice K7Q2XA of 2026-10-19 09:05', To: 'ben@shop.test', Odd: '{nobody.username} {typo} {}' },
    );
  });

  test("an account's password and 2FA code wait until they're typed: then the secret, and a code made then", async () => {
    // At the start of the run, the password stays a placeholder (nothing secret in what the run records).
    assert.deepEqual(fillInputs([{ name: 'Password', value: '{ben.password}' }], ctx), { Password: '{ben.password}' });
    const codes: string[] = [];
    const typed = await fillTyped('{ben.username} / {ben.password} / {ben.code} / {run}', {
      ...ctx,
      password: (id) => (id === 'ben' ? 'ben-pass-1' : undefined),
      code: async (id) => (codes.push(id), '123456'),
    });
    assert.equal(typed, 'ben@shop.test / ben-pass-1 / 123456 / K7Q2XA');
    assert.deepEqual(codes, ['ben']);
    await assert.rejects(fillTyped('{ben.password}', { ...ctx, password: () => undefined, code: async () => '' }), /has no password here/);
  });

  test('placeholders that mean nothing are named (the workspace lists them as problems)', () => {
    assert.deepEqual(unknownTokens('{run} {date} {time} {ben.username} {ben.password} {ben.code} {anna.username} {typo}', ['ben']), ['anna.username', 'typo']);
  });

  test('a run code: six letters and digits that are easy to tell apart', () => {
    for (let i = 0; i < 50; i++) assert.match(runCode(), /^[A-HJ-NP-Z2-9]{6}$/);
  });
});

describe('accounts on sites', () => {
  test("a site's own username replaces the account's there, and only there", () => {
    const accounts = [
      { id: 'anna', name: 'Anna', username: 'anna@dev.test', sites: { release: { username: 'anna@company.com' } } },
      { id: 'ben', name: 'Ben', username: 'ben@dev.test' },
    ];
    assert.deepEqual(usernamesOn(accounts, 'release'), { anna: 'anna@company.com', ben: 'ben@dev.test' });
    assert.deepEqual(usernamesOn(accounts, 'dev'), { anna: 'anna@dev.test', ben: 'ben@dev.test' });
    assert.deepEqual(usernamesOn(accounts, null), { anna: 'anna@dev.test', ben: 'ben@dev.test' });
  });
});

describe('variants', () => {
  const flow: FlowConfig = {
    id: 'send',
    name: 'Send',
    steps: [
      { action: 'goto', url: '/messages', calls: ['GET /api/messages'] },
      { action: 'checkpoint', name: 'Write' },
      { action: 'fill', target: "getByLabel('Subject')", value: 'Hi' },
      { action: 'click', target: "getByRole('button', { name: 'Send' })", calls: ['POST /api/messages', 'GET /api/messages'] },
      { action: 'expect', assert: 'visible', target: "getByText('Message sent')" },
    ],
  };
  const alert = [{ action: 'expect' as const, assert: 'visible' as const, target: "getByRole('alert')" }];
  const unreachable = { id: 'down', name: 'Server unreachable', changes: [{ request: 'POST /api/messages', respond: 'unreachable' as const }], expect: alert };

  test("a variant's run: the steps to the first making one of its requests, a checkpoint its changes apply in, that step, then its checks", () => {
    const { steps, overrides } = variantPlan(flow, unreachable);
    assert.deepEqual(steps, [
      { action: 'goto', url: '/messages', calls: ['GET /api/messages'] },
      { action: 'checkpoint', name: 'Write' },
      { action: 'fill', target: "getByLabel('Subject')", value: 'Hi' },
      { action: 'checkpoint', name: 'Variant: Server unreachable' },
      flow.steps[3],
      ...alert,
    ]);
    assert.equal(overrides.name, 'Server unreachable');
    assert.deepEqual(overrides.rules, [
      { label: 'POST /api/messages → Server unreachable', match: { url: '**', path: '/api/messages', methods: ['POST'], step: 'Variant: Server unreachable' }, action: { type: 'abort', error: 'connectionrefused' } },
    ]);
  });

  test('several requests: one rule each, from the first step making any of them', () => {
    const both = { id: 'b', name: 'Both', changes: [{ request: 'POST /api/messages', respond: { status: 500, body: '' } }, { request: 'GET /api/messages', respond: { status: 401, body: { error: 'Sign in first.' } } }], expect: [] };
    assert.equal(variantStart(flow, both), 0);
    assert.deepEqual(variantPlan(flow, both).overrides.rules.map((r) => r.action), [
      { type: 'fulfill', status: 500, body: '' },
      { type: 'fulfill', status: 401, body: { error: 'Sign in first.' } },
    ]);
  });

  test('changes in words; slow and timeout with their time', () => {
    assert.deepEqual(variantPlan(flow, { ...unreachable, changes: [{ request: 'POST /api/messages', respond: 'slow', ms: 3000 }] }).overrides.rules[0]!.action, { type: 'delay', ms: 3000 });
    assert.equal(changeLabel({ respond: 'slow', ms: 3000 }), 'Slow (3 s)');
    assert.equal(changeLabel({ respond: 'timeout' }), 'Timeout (15 s)');
    assert.equal(changeLabel({ respond: { status: 404, body: { error: 'No user' } } }), '404 · {"error":"No user"}');
    assert.equal(changeLabel({ respond: { status: 200 } }), '200 · empty');
  });

  test('a variant changing the sign-in (right after the code is typed) signs in for real; one after a check can share it', () => {
    const signIn: FlowConfig = {
      ...flow,
      steps: [
        { action: 'fill', target: "getByLabel('Code')", value: '{anna.code}' },
        { action: 'click', target: "getByRole('button', { name: 'Verify' })", calls: ['POST /api/login/code'] },
        { action: 'expect', assert: 'visible', target: "getByRole('heading', { name: 'Inbox' })" },
        { action: 'click', target: "getByRole('button', { name: 'Send' })", calls: ['POST /api/messages'] },
      ],
    };
    assert.equal(variantPlan(signIn, { ...unreachable, changes: [{ request: 'POST /api/login/code', respond: 'unreachable' }] }).sharesSignIn, false);
    assert.equal(variantPlan(signIn, unreachable).sharesSignIn, true);
  });

  test('a variant no step makes the requests of cannot run', () => {
    assert.throws(() => variantPlan(flow, { ...unreachable, changes: [{ request: 'DELETE /api/x', respond: 'cut' }] }), /none of "Send"'s steps makes DELETE \/api\/x/);
  });
});

describe('sizes and input', () => {
  const device = (id: string, category: ResolvedDevice['category'], extra: Partial<ResolvedDevice> = {}): ResolvedDevice => ({
    id,
    name: id,
    category,
    viewport: { width: 1000, height: 800 },
    deviceScaleFactor: 1,
    isMobile: category !== 'desktop',
    hasTouch: category !== 'desktop',
    ...extra,
  });
  const devices = [device('desktop-1920', 'desktop'), device('desktop-1440', 'desktop'), device('iphone-15', 'phone')];
  const touch = (id: string) => !!devices.find((d) => d.id === id)?.hasTouch;

  test('click: the mouse on desktop sizes and taps on touch screens; keyboard: on all; both: both', () => {
    const sizes = ['desktop-1440', 'iphone-15'];
    assert.deepEqual(testerPasses('click', sizes, touch), [
      { input: 'mouse', devices: ['desktop-1440'] },
      { input: 'touch', devices: ['iphone-15'] },
    ]);
    assert.deepEqual(testerPasses('keyboard', sizes, touch), [{ input: 'keyboard', devices: sizes }]);
    assert.equal(testerPasses('both', sizes, touch).length, 3);
    assert.deepEqual(testerPasses('click', ['desktop-1440'], touch), [{ input: 'mouse', devices: ['desktop-1440'] }]);
    // An emulator: by touch whatever the input, after the browsers.
    assert.deepEqual(testerPasses('both', ['pixel-a15', 'desktop-1440'], touch, (id) => id === 'pixel-a15'), [
      { input: 'mouse', devices: ['desktop-1440'] },
      { input: 'keyboard', devices: ['desktop-1440'] },
      { input: 'touch', devices: ['pixel-a15'] },
    ]);
  });

  test("a routine's sizes (that exist), else the first desktop and the first phone (browsers only)", () => {
    assert.deepEqual(routineSizes(['iphone-15', 'gone'], devices), ['iphone-15']);
    assert.deepEqual(routineSizes(undefined, devices), ['desktop-1920', 'iphone-15']);
  });
});

describe('errors in a few words', () => {
  test("a click something else is in the way of: the element, and what's in the way; no terminal colours", () => {
    const E = '\x1b[2m';
    const e = '\x1b[22m';
    const error = [
      'locator.click: Timeout 10000ms exceeded.',
      'Call log:',
      `${E}  - waiting for getByRole('button', { name: 'Send' })${e}`,
      `${E}    - locator resolved to <button type="submit" class="button button--primary">Send</button>${e}`,
      `${E}  - attempting click action${e}`,
      `${E}      - <input value="" name="to" type="email" class="input" autocomplete="off"/> from <label class="field">…</label> subtree intercepts pointer events${e}`,
      `${E}    - retrying click action${e}`,
      `${E}      - <textarea name="body" class="input"></textarea> from <label class="field">…</label> subtree intercepts pointer events${e}`,
      `${E}      - <input value="" name="to" type="email" class="input" autocomplete="off"/> from <label class="field">…</label> subtree intercepts pointer events${e}`,
    ].join('\n');
    assert.equal(
      readableError(error),
      `locator.click: Timeout 10000ms exceeded. · getByRole('button', { name: 'Send' }) · something else was in the way: <input name="to">, <textarea name="body">`,
    );
  });

  test('a check: what was expected and seen; something that never showed up', () => {
    assert.equal(
      readableError('\x1b[2mexpect(\x1b[22mlocator).toContainText(expected) failed\n\nLocator: getByRole(\'list\')\nExpected substring: "Invoice"\nReceived string: "Welcome"\nTimeout: 7000ms'),
      'expect(locator).toContainText(expected) failed · Locator: getByRole(\'list\') · Expected substring: "Invoice" · Received string: "Welcome"',
    );
    assert.equal(readableError("locator.fill: Timeout 10000ms exceeded.\nCall log:\n  - waiting for getByLabel('Code')"), "locator.fill: Timeout 10000ms exceeded. · getByLabel('Code') · it never showed up");
  });
});
