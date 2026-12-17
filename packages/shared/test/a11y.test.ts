import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { a11yReport, announce, parseAriaSnapshot, readingFindings, roleLocator, screensOf, wcagFromTags, type A11yScreen } from '../src/a11y.ts';
import type { RunInfo } from '../src/protocol.ts';

// Real output of Playwright 1.64's locator('body').ariaSnapshot().
const SNAPSHOT = `- banner:
  - navigation "Main":
    - link "Home":
      - /url: /
    - link "Cart (2)":
      - /url: /cart
- main:
  - heading "Gear for the weekend" [level=1]
  - paragraph: Pack light, go far.
  - img "A tent"
  - img
  - text: Email
  - textbox "Email": a@b.c
  - checkbox "Remember me" [checked]
  - button "Menu"
  - heading "Skipped level" [level=3]
  - list:
    - listitem: One
    - listitem:
      - link "Read more":
        - /url: /x
      - link "Read more":
        - /url: /y
  - button "Pay" [disabled]
  - text: Focusable div`;

describe('reading order from an ARIA snapshot', () => {
  const items = parseAriaSnapshot(SNAPSHOT);
  const by = (name: string) => items.find((i) => i.name === name)!;

  test('roles, names, levels, depth, link targets', () => {
    assert.deepEqual(
      items.slice(0, 5).map((i) => [i.role, i.name, i.depth, i.kind]),
      [
        ['banner', '', 0, 'landmark'],
        ['navigation', 'Main', 1, 'landmark'],
        ['link', 'Home', 2, 'link'],
        ['link', 'Cart (2)', 2, 'link'],
        ['main', '', 0, 'landmark'],
      ],
    );
    assert.equal(by('Home').url, '/');
    assert.equal(by('Gear for the weekend').level, 1);
    assert.equal(by('Pack light, go far.').role, 'paragraph');
    assert.equal(by('One').role, 'listitem');
  });

  test('what a screen reader says', () => {
    assert.equal(by('Gear for the weekend').announcement, 'Gear for the weekend, heading level 1');
    assert.equal(by('Email').role === 'text' ? items.find((i) => i.role === 'textbox')!.announcement : '', 'Email, edit, a@b.c');
    assert.equal(by('Remember me').announcement, 'Remember me, check box, checked');
    assert.equal(by('Pay').announcement, 'Pay, button, unavailable');
    assert.equal(items.find((i) => i.role === 'img' && !i.name)!.announcement, 'graphic');
    assert.equal(by('Focusable div').announcement, 'Focusable div');
    assert.equal(announce({ role: 'button', name: 'Menu', states: ['collapsed'], description: 'Opens the menu' }), 'Menu, button, collapsed, Opens the menu');
    assert.equal(announce({ role: 'generic', name: '', states: [] }), '(nothing)');
  });

  test('checks: skipped heading levels and links with the same name going to different places', () => {
    const findings = readingFindings(items);
    const skip = findings.find((f) => f.id === 'heading-skip')!;
    assert.deepEqual(skip.nodes.map((n) => n.label), ['“Skipped level”: level 3 after level 1']);
    assert.equal(skip.nodes[0]!.locator, `getByRole("heading", { name: "Skipped level", exact: true })`);
    assert.deepEqual(findings.find((f) => f.id === 'ambiguous-link')!.nodes.map((n) => n.label), ['“read more” → /x, /y']);
    assert.ok(!findings.some((f) => f.id === 'no-h1'));
    assert.ok(readingFindings(parseAriaSnapshot('- heading "Only h2" [level=2]')).some((f) => f.id === 'no-h1'));
  });
});

test('WCAG criteria from axe tags', () => {
  assert.deepEqual(wcagFromTags(['cat.color', 'wcag2aa', 'wcag143', 'wcag1410']), ['1.4.3 Contrast (Minimum)', '1.4.10 Reflow']);
  assert.deepEqual(wcagFromTags(['best-practice']), []);
  assert.equal(roleLocator({ role: 'link', name: 'Say "hi"' }), 'getByRole("link", { name: "Say \\"hi\\"", exact: true })');
});

test("a routine's screens: each checkpoint with steps, by its last step", () => {
  assert.deepEqual(
    screensOf([
      { action: 'goto' },
      { action: 'checkpoint', name: 'Sign in' },
      { action: 'fill' },
      { action: 'click' },
      { action: 'checkpoint', name: 'Empty' },
      { action: 'checkpoint', name: 'Send' },
      { action: 'click' },
    ]),
    [
      { checkpoint: 'Start', step: 0 },
      { checkpoint: 'Sign in', step: 3 },
      { checkpoint: 'Send', step: 6 },
    ],
  );
});

describe("the app's report", () => {
  const contrast = { id: 'color-contrast', source: 'axe' as const, impact: 'serious' as const, wcag: ['1.4.3 Contrast (Minimum)'], help: 'Enough contrast', nodes: [{ label: '.hint' }] };
  const noH1 = { id: 'no-h1', source: 'reading' as const, impact: 'moderate' as const, wcag: [], help: 'No h1', nodes: [] };
  const screen = (findings: A11yScreen['findings']): A11yScreen => ({ checkpoint: 'Inbox', step: 4, url: 'http://x/inbox', findings, needsReview: 0 });
  const run = (id: string, createdAt: number, device: string, screens: A11yScreen[], variant?: { id: string; name: string }): RunInfo =>
    ({
      id,
      app: 'mail',
      routineId: 'flow/send',
      routineName: 'Send',
      createdAt,
      status: 'passed',
      ...(variant ? { variant } : {}),
      devices: [{ device: { id: device }, status: 'passed', streamKey: '', tests: [{ id: 't', title: 'Send', status: 'passed', steps: [], a11y: screens }] }],
    }) as unknown as RunInfo;

  test('the latest run of each routine, variant and size; a rule once, with every place; worst first', () => {
    const report = a11yReport([
      run('old', 1, 'desk', [screen([contrast, noH1])]),
      run('new', 2, 'desk', [screen([noH1])]),
      run('phone', 2, 'phone', [screen([contrast])]),
      run('down', 3, 'desk', [screen([contrast])], { id: 'down', name: 'Server unreachable' }),
    ]);
    assert.deepEqual(
      report.issues.map((i) => [i.id, i.places.map((p) => `${p.runId}:${p.deviceId}${p.variant ? `:${p.variant.id}` : ''}`)]),
      [
        ['color-contrast', ['down:desk:down', 'phone:phone']],
        ['no-h1', ['new:desk']],
      ],
    );
    assert.equal(report.screens, 3);
    assert.equal(report.runs, 3);
    assert.equal(report.checkedAt, 3);
  });
});
