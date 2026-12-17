// Executes recorded flows. Used by routine runs (inside Playwright Test, where
// checkpoints become test.step and checks use Playwright's expect) and by the
// editor's replay in the live browser (plain polling instead of expect).
import path from 'node:path';
import type { Locator, Page } from 'playwright-core';
import type { FlowStep } from '../config.ts';
import { buildLocator } from './locator.ts';
import { missingSecretMessage } from './secret-key.ts';

export interface FlowHooks {
  /** Wraps a checkpoint's steps; Playwright Test passes test.step. */
  group: (name: string, body: () => Promise<void>) => Promise<unknown>;
  /** Playwright Test's expect, for readable assertions in traces. Optional. */
  expect?: unknown;
  /** Resolves relative "goto" URLs when the page has no baseURL (live replay). */
  baseURL?: string;
  onStep?: (index: number, state: 'running' | 'passed' | 'failed' | 'skipped', error?: string) => void | Promise<void>;
  /** Values for steps that reference a secret by name. */
  secrets?: Record<string, string>;
  /** Names whose stored value can't be read here (saved by another user or PC). */
  unreadableSecrets?: string[];
  /** The routine's values, by name. */
  inputs?: Record<string, string>;
  /** Fills the placeholders of what's typed or checked: {run}, an account's {anna.password} and {anna.code} (made now)… */
  fill?: (text: string) => Promise<string>;
  /** Where "upload" steps' relative file paths point (workspace/flows). */
  filesDir?: string;
  /** A checkpoint's steps passed: the screen as it is now (`step`: the index of its last step). Runs check its accessibility. */
  screen?: (checkpoint: string, step: number) => Promise<void>;
  /**
   * How the run works the page (absent: the mouse). Keyboard: hidden targets
   * aren't revealed by hovering (Tab opens menus that show on focus by itself;
   * menus that need the mouse are the finding). Touch: the hover becomes a tap
   * and a finding (touch.ts in @pwt/routine).
   */
  input?: 'keyboard' | 'touch';
  /**
   * Sharing a sign-in's 2FA code between the runs of a test run. At a step
   * that types an account's code: `atCode` says whether this run types a fresh
   * one ('type'), or took the session of a run that did ('used': it opened the
   * page that run reached; the steps up to the next check are skipped, and that
   * check proves the session works). `signedIn` comes after the first check that
   * passed once a code was typed: the session is ready to share. `refused`: the
   * page didn't take the shared session (that check failed): it's undone, and
   * the checkpoint runs again from its start, signing in for real.
   */
  signIn?: {
    atCode: (account: string) => Promise<'type' | 'used'>;
    signedIn: (account: string) => Promise<void>;
    refused: (account: string) => Promise<void>;
  };
}

/** The account whose 2FA code a step types ({anna.code}), if it does. */
function codeAccount(step: FlowStep): string | undefined {
  if (step.action !== 'fill' || !step.value) return undefined;
  return /\{([a-z0-9][a-z0-9._-]*)\.code\}/.exec(step.value)?.[1];
}

const CHECK_TIMEOUT = 7_000;
const OPTIONAL_TIMEOUT = 3_000;
/** How long to wait for a target to become visible on its own before trying to reveal it. */
const REVEAL_AFTER = 1_500;

/** Splits steps at checkpoints: [{ name, steps: [{ step, index }] }]. */
export function groupFlowSteps(steps: FlowStep[]) {
  const groups: { name: string; steps: { step: FlowStep; index: number }[] }[] = [];
  steps.forEach((step, index) => {
    if (step.action === 'checkpoint') groups.push({ name: step.name, steps: [] });
    else {
      if (groups.length === 0) groups.push({ name: 'Start', steps: [] });
      groups.at(-1)!.steps.push({ step, index });
    }
  });
  return groups;
}

/** The page didn't take another run's session: its checkpoint runs again, signing in for real. */
class SharedSessionRefused extends Error {}

export async function runFlowSteps(page: Page, steps: FlowStep[], hooks: FlowHooks): Promise<void> {
  /** A code was typed: once the next check passes, the session is ready to share. */
  let toShare: string | undefined;
  /** Accounts whose shared session this page didn't take: it signs in for real from then on. */
  const ownSignIn = new Set<string>();
  const share = async () => {
    if (toShare && hooks.signIn) await hooks.signIn.signedIn(toShare);
    toShare = undefined;
  };

  const runGroup = async (group: ReturnType<typeof groupFlowSteps>[number]) => {
    /** Signed in with another run's session (this account's): the steps up to the next check are skipped. */
    let using: string | undefined;
    for (const { step, index } of group.steps) {
      if (using && step.action !== 'expect') {
        hooks.onStep?.(index, 'skipped', "signed in with another run's session");
        continue;
      }
      const account = hooks.signIn && codeAccount(step);
      if (account && !ownSignIn.has(account) && (await hooks.signIn!.atCode(account)) === 'used') {
        hooks.onStep?.(index, 'skipped', "signed in with another run's session");
        using = account;
        continue;
      }
      hooks.onStep?.(index, 'running');
      try {
        await runStep(page, step, hooks);
        await hooks.onStep?.(index, 'passed');
      } catch (err) {
        // The first check after taking a shared session failed: the page didn't take it.
        if (using) {
          hooks.onStep?.(index, 'skipped', "the shared session wasn't accepted: signing in for real");
          ownSignIn.add(using);
          await hooks.signIn!.refused(using);
          throw new SharedSessionRefused((err as Error).message);
        }
        if (step.optional) {
          hooks.onStep?.(index, 'skipped', (err as Error).message);
          continue;
        }
        await hooks.onStep?.(index, 'failed', (err as Error).message);
        throw err;
      }
      using = undefined;
      if (account) toShare = account;
      else if (step.action === 'expect') await share();
    }
    // A checkpoint shares a session no check came after.
    await share();
  };

  for (const group of groupFlowSteps(steps)) {
    await hooks.group(group.name, async () => {
      try {
        await runGroup(group);
      } catch (err) {
        if (!(err instanceof SharedSessionRefused)) throw err;
        await runGroup(group);
      }
    });
    const last = group.steps.at(-1);
    if (last && hooks.screen) await hooks.screen(group.name, last.index);
  }
}

async function runStep(page: Page, step: FlowStep, hooks: FlowHooks): Promise<void> {
  const timeout = step.optional ? OPTIONAL_TIMEOUT : undefined;
  const target = async (code: string) => {
    const locator = buildLocator(page, code);
    await revealIfHidden(page, code, locator, step.optional, hooks.input === 'keyboard');
    return locator;
  };

  switch (step.action) {
    case 'checkpoint':
      return;
    case 'goto': {
      const url = hooks.baseURL && !/^[a-z]+:/i.test(step.url) ? new URL(step.url, hooks.baseURL).href : step.url;
      await page.goto(url);
      return;
    }
    case 'click': {
      const el = await target(step.target);
      if (step.double) return el.dblclick({ button: step.button, timeout });
      return el.click({ button: step.button, timeout });
    }
    case 'hover':
      return (await target(step.target)).hover({ timeout });
    case 'drag': {
      const source = await target(step.target);
      return source.dragTo(buildLocator(page, step.to), { timeout });
    }
    case 'upload': {
      // File inputs are often hidden on purpose (styled label in front), so no reveal here.
      const files = step.files.map((f) => (path.isAbsolute(f) ? f : path.resolve(hooks.filesDir ?? '.', f)));
      return buildLocator(page, step.target, { includeHidden: true }).setInputFiles(files, { timeout });
    }
    case 'fill': {
      let value = step.value ?? '';
      if (step.secret) {
        const secret = hooks.secrets?.[step.secret];
        if (secret === undefined) throw new Error(missingSecretMessage(step.secret, hooks.unreadableSecrets?.includes(step.secret)));
        value = secret;
      }
      if (step.input !== undefined) value = inputValue(step.input, hooks.inputs);
      if (!step.secret && hooks.fill) value = await hooks.fill(value);
      return (await target(step.target)).fill(value, { timeout });
    }
    case 'press':
      if (step.target) return (await target(step.target)).press(step.key, { timeout });
      return page.keyboard.press(step.key);
    case 'select':
      await (await target(step.target)).selectOption(step.value, { timeout });
      return;
    case 'check':
      return (await target(step.target)).setChecked(step.checked, { timeout });
    case 'goBack':
      await page.goBack();
      return;
    case 'reload':
      await page.reload();
      return;
    case 'swipe': {
      // A finger moving up scrolls the content down: the mouse wheel the other way.
      const by = 600;
      const [dx, dy] = { up: [0, by], down: [0, -by], left: [by, 0], right: [-by, 0] }[step.direction];
      if (step.target) await (await target(step.target)).hover({ timeout });
      await page.mouse.wheel(dx!, dy!);
      return;
    }
    case 'expect': {
      if (step.input === undefined && typeof step.value !== 'string') return check(page, step, hooks.expect);
      const value = step.input !== undefined ? inputValue(step.input, hooks.inputs) : (step.value as string);
      return check(page, { ...step, value: hooks.fill ? await hooks.fill(value) : value }, hooks.expect);
    }
  }
}

function inputValue(name: string, inputs: Record<string, string> | undefined): string {
  const value = inputs?.[name];
  if (value === undefined) throw new Error(`The routine has no value "${name}": add it to its values`);
  return value;
}

type Expect = Extract<FlowStep, { action: 'expect' }>;

async function check(page: Page, step: Expect, expectFn: unknown): Promise<void> {
  const locator = step.target ? buildLocator(page, step.target) : undefined;
  const value = step.value === undefined ? '' : String(step.value);
  const urlPattern = new RegExp(
    value.startsWith('/') ? `^[a-z]+://[^/]+${escapeRegExp(value)}$` : `^${escapeRegExp(value)}$`,
  );

  // Inside Playwright Test: real assertions, which read well in traces and reports.
  if (typeof expectFn === 'function') {
    const e = expectFn as (subject: unknown) => Record<string, (...args: unknown[]) => Promise<void>>;
    const opts = { timeout: CHECK_TIMEOUT };
    switch (step.assert) {
      case 'visible':
        return e(locator!).toBeVisible!(opts);
      case 'hidden':
        return e(locator!).toBeHidden!(opts);
      case 'text':
        return e(locator!).toContainText!(value, opts);
      case 'value':
        return e(locator!).toHaveValue!(value, opts);
      case 'count':
        return e(locator!).toHaveCount!(Number(step.value), opts);
      case 'url':
        return e(page).toHaveURL!(urlPattern, opts);
    }
  }

  // Live replay: poll with plain Playwright calls, and say in words what didn't hold.
  const what = `${step.target ?? 'the page'} ${
    { visible: 'to be visible', hidden: 'to be hidden', text: `to contain "${value}"`, value: `to have value "${value}"`, count: `to match ${value} element(s)`, url: `URL to be ${value}` }[step.assert]
  }`;
  try {
    switch (step.assert) {
      case 'visible':
        return await locator!.first().waitFor({ state: 'visible', timeout: CHECK_TIMEOUT });
      case 'hidden':
        return await locator!.first().waitFor({ state: 'hidden', timeout: CHECK_TIMEOUT });
      case 'text':
        return await poll(async () => (await locator!.first().innerText()).includes(value));
      case 'value':
        return await poll(async () => (await locator!.first().inputValue()) === value);
      case 'count':
        return await poll(async () => (await locator!.count()) === Number(step.value));
      case 'url':
        return await poll(async () => urlPattern.test(page.url()));
    }
  } catch {
    const actual = step.assert === 'url' ? ` (it is ${page.url()})` : '';
    throw new Error(`Check failed: expected ${what} within ${CHECK_TIMEOUT / 1000}s${actual}`);
  }
}

/**
 * Auto-reveal: if the target exists but is hidden, make it visible the way a user
 * would. First: click the control that opens its container (aria-expanded="false"
 * + aria-controls), e.g. a phone menu. Then: hover its visible ancestors, for
 * hover-only menus. Lets a flow recorded on one screen size run on others.
 */
async function revealIfHidden(page: Page, code: string, locator: Locator, optional?: boolean, noHover?: boolean): Promise<void> {
  const first = locator.first();
  if (await first.isVisible().catch(() => false)) return;
  try {
    await first.waitFor({ state: 'visible', timeout: REVEAL_AFTER });
    return;
  } catch {
    /* still hidden: try to reveal it */
  }
  const hidden = await buildLocator(page, code, { includeHidden: true })
    .first()
    .elementHandle({ timeout: optional ? 500 : 1_000 })
    .catch(() => null);
  if (!hidden) return; // not in the page at all: let the action wait and report normally

  const found = await hidden.evaluate((el) => {
    for (const toggle of Array.from(document.querySelectorAll('[aria-expanded="false"][aria-controls]'))) {
      const region = document.getElementById(toggle.getAttribute('aria-controls') ?? '');
      const visible = (toggle as HTMLElement).offsetParent !== null || getComputedStyle(toggle).position === 'fixed';
      if (region?.contains(el) && visible) {
        toggle.setAttribute('data-pwt-reveal', '');
        return true;
      }
    }
    return false;
  });
  const frame = (await hidden.ownerFrame()) ?? page.mainFrame();
  if (found) {
    // Click it through a readable locator so the trace shows "Click getByRole('button', { name: 'Menu' })".
    const marked = frame.locator('[data-pwt-reveal]');
    const readable = await marked.normalize().catch(() => marked);
    await marked.evaluate((el) => el.removeAttribute('data-pwt-reveal')).catch(() => {});
    await readable.click();
    await first.waitFor({ state: 'visible', timeout: REVEAL_AFTER }).catch(() => {});
    if (await first.isVisible().catch(() => false)) {
      await hidden.dispose();
      return;
    }
  }

  // Hover-only menus: hover the target's visible ancestors, closest first, until it shows.
  if (noHover) {
    await hidden.dispose();
    return;
  }
  const candidates = await hidden.evaluate((el) => {
    let n = 0;
    for (let p = el.parentElement; p && p !== document.body && n < 8; p = p.parentElement) {
      const r = p.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && getComputedStyle(p).visibility !== 'hidden') p.setAttribute('data-pwt-hover', String(n++));
    }
    return n;
  });
  await hidden.dispose();
  try {
    for (let i = 0; i < candidates; i++) {
      const marked = frame.locator(`[data-pwt-hover="${i}"]`);
      if (!(await marked.isVisible().catch(() => false))) continue;
      const readable = await marked.normalize().catch(() => marked);
      await readable.hover().catch(() => {});
      if (await first.waitFor({ state: 'visible', timeout: 400 }).then(() => true, () => false)) return;
    }
  } finally {
    await frame
      .locator('[data-pwt-hover]')
      .evaluateAll((els) => els.forEach((e) => e.removeAttribute('data-pwt-hover')))
      .catch(() => {});
  }
}

async function poll(predicate: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + CHECK_TIMEOUT;
  while (Date.now() < deadline) {
    if (await predicate().catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('timed out');
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
