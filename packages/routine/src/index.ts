// What routines import instead of "@playwright/test":
//
//   import { test, expect } from '@pwt/routine';
//
// It is plain Playwright Test plus an automatic fixture that, when the routine
// is started from PlaywriteTester, applies the run's variant (network overrides),
// streams the page (screen + console) back to the app, and collects what the
// page did unasked (errors, failed requests). On an Android emulator
// (PWT_ANDROID) the page is Chrome on Android, tapped and typed into for real
// (android.ts). Run with the normal Playwright CLI it behaves exactly like
// "@playwright/test".
import type { CompiledOverrides, KeyboardAction } from '@pwt/shared';
import { attachPageLog, missingSecretMessage, PlaywrightRouteEnforcer, SecretCipher, startScreencast } from '@pwt/shared/instrument';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test as base, expect, type BrowserContext, type Page as PwPage, type TestStepInfo } from '@playwright/test';
import { parse as parseYaml } from 'yaml';
import { endState, InvariantCollector, invariantsFromEnv, pathOf, trackRoutineRoutes } from './invariants.ts';
import { installKeyboardOnly, onKeyboardAction } from './keyboard.ts';
import { android as emulator, checkScreen, saveScreens } from './screens.ts';
import { installTouch, onTouchNote } from './touch.ts';

const runId = process.env.PWT_RUN_ID;
const daemon = process.env.PWT_DAEMON;
/** The run's variant's changes, as network overrides (from the daemon). */
const overrides: CompiledOverrides | null = process.env.PWT_OVERRIDES ? JSON.parse(process.env.PWT_OVERRIDES) : null;
const invariants = invariantsFromEnv();
/** A variant's run: how the page looked when the routine ended. */
const recordEndState = process.env.PWT_END_STATE === '1';
/** How the routine works the page: keyboard only (keyboard.ts), touch (touch.ts), or the mouse. */
const input = process.env.PWT_INPUT;

/** Titles of the test.step calls running now, outermost first (faults "only during a step"). */
const runningSteps: string[] = [];
function currentSteps(): string[] {
  return [...runningSteps];
}

/** Above this many unsent bytes the daemon is lagging, so frames are skipped. */
const MAX_BUFFERED = 2 * 1024 * 1024;

async function openFeed(device: string): Promise<WebSocket | undefined> {
  if (!runId || !daemon) return undefined;
  const url = `${daemon.replace(/^http/, 'ws')}/ws/runs/${runId}/feed?device=${encodeURIComponent(device)}`;
  return new Promise((resolve) => {
    const ws = new WebSocket(url);
    const timer = setTimeout(() => resolve(undefined), 3000);
    ws.onopen = () => {
      clearTimeout(timer);
      resolve(ws);
    };
    ws.onerror = () => {
      clearTimeout(timer);
      resolve(undefined);
    };
  });
}

/** The emulator of an Android run (a const here: narrowed in the fixtures below). */
const android = emulator;

/** On an Android run: Chrome on the emulator instead of a desktop browser (none is started). */
const onAndroid = android
  ? {
      // Playwright records its trace like any context's (the run's trace option).
      context: async ({ baseURL }: { baseURL?: string }, use: (c: BrowserContext) => Promise<void>) => {
        const context = await android.open(baseURL ? { baseURL } : {});
        await use(context);
        await context.close().catch(() => {});
        await android.close();
      },
      page: async ({ context }: { context: BrowserContext }, use: (p: PwPage) => Promise<void>) => {
        await use(await context.newPage());
      },
    }
  : {};

export const test = base.extend<{ pwtInstrumentation: void }>({
  ...(onAndroid as object),
  pwtInstrumentation: [
    async ({ context, page }, use, testInfo) => {
      const enforcer = new PlaywrightRouteEnforcer(context, currentSteps);
      await enforcer.apply(overrides);

      // Faults the run's network overrides or the routine itself cause on purpose aren't findings.
      const routedByRoutine = invariants ? trackRoutineRoutes([page, context]) : undefined;
      const collector = invariants
        ? new InvariantCollector(context, invariants, (req) => !!enforcer.ruleFor(req) || !!routedByRoutine?.(req))
        : undefined;
      collector?.start();
      const keyboardActions: KeyboardAction[] = [];
      if (input === 'keyboard') {
        installKeyboardOnly(page);
        onKeyboardAction((a) => keyboardActions.push(a));
      }
      if (input === 'touch' || android) {
        // On Android: real taps, typing through the on-screen keyboard, a picture each time (the keyboard open).
        installTouch(
          page,
          android && {
            tap: (locator, timeout) => android.tap(locator, timeout),
            type: (p, text) => android.type(p, text),
            typed: (locator) => checkScreen(page, runningSteps.at(-1) ?? 'Start', -1, `Typing in ${describeTarget(locator)}`),
          },
        );
        if (android) android.onCovered = (what) => collector?.report({ kind: 'touch', message: what, url: pathOf(page.url()) });
        onTouchNote((n) => {
          const step = runningSteps.at(-1);
          collector?.report({ kind: 'touch', message: `${n.target} ${n.problem}`, url: pathOf(page.url()), ...(step ? { detail: `step: ${step}` } : {}) });
        });
      }

      const feed = await openFeed(testInfo.project.name);
      const send = (data: string | Buffer<ArrayBuffer>) => {
        if (feed?.readyState === WebSocket.OPEN && feed.bufferedAmount < MAX_BUFFERED) feed.send(data);
      };

      let cast: Awaited<ReturnType<typeof startScreencast>> | undefined;
      if (feed) {
        const viewport = page.viewportSize() ?? { width: 1280, height: 720 };
        // Not every engine can stream its screen: then the live view stays empty, the run goes on.
        cast = await startScreencast(page, { ...viewport, deviceScaleFactor: testInfo.project.use.deviceScaleFactor }, (jpeg) => send(jpeg)).catch(() => undefined);
        attachPageLog(page, (level, text) => send(JSON.stringify({ type: 'console', level, text })));
      }

      await use();

      await saveScreens(testInfo);
      // Android: the final picture is the whole device screen (the system bars, a keyboard left open).
      if (android) {
        try {
          const file = testInfo.outputPath('final.png');
          writeFileSync(file, await android.picture());
          await testInfo.attach('screenshot', { path: file, contentType: 'image/png' });
        } catch {
          /* the emulator went away: no final picture */
        }
      }
      // Compact runs: the final picture at 1× (CSS pixels), as a JPEG: every component shows, a fraction of the size.
      else if (process.env.PWT_DETAIL === 'compact' && !page.isClosed()) {
        try {
          const file = testInfo.outputPath('final.jpeg');
          await page.screenshot({ path: file, type: 'jpeg', quality: 80, scale: 'css', animations: 'disabled', caret: 'hide', timeout: 10_000 });
          await testInfo.attach('screenshot', { path: file, contentType: 'image/jpeg' });
        } catch {
          /* the page went away: no final picture */
        }
      }
      if (input === 'keyboard') {
        const file = testInfo.outputPath('pwt-keyboard.json');
        writeFileSync(file, JSON.stringify(keyboardActions));
        await testInfo.attach('pwt-keyboard', { path: file, contentType: 'application/json' });
      }
      if (recordEndState && !page.isClosed()) {
        try {
          const file = testInfo.outputPath('pwt-end-state.json');
          writeFileSync(file, JSON.stringify(await endState(page)));
          await testInfo.attach('pwt-end-state', { path: file, contentType: 'application/json' });
        } catch {
          /* the page went away */
        }
      }
      if (collector) {
        try {
          await testInfo.attach('pwt-invariants', { path: collector.finish(testInfo), contentType: 'application/json' });
        } catch (err) {
          console.warn(`could not save the run's findings: ${(err as Error).message}`);
        }
      }
      await cast?.stop();
      feed?.close();
    },
    { auto: true },
  ],
});

export { expect };

// test.step, noting which steps are running. The step keeps the location of the
// routine's own call (not this file), so reports and traces point at the routine.
type StepFn = typeof base.step;
const originalStep: StepFn = test.step;
function trackedStep<T>(title: string, body: (step: TestStepInfo) => T | Promise<T>, options: Parameters<StepFn>[2] = {}): Promise<T> {
  const location = options.location ?? callerLocation();
  return originalStep.call(
    test,
    title,
    async (info: TestStepInfo) => {
      runningSteps.push(title);
      try {
        return await body(info);
      } finally {
        const i = runningSteps.lastIndexOf(title);
        if (i >= 0) runningSteps.splice(i, 1);
      }
    },
    { ...options, ...(location ? { location } : {}) },
  ) as Promise<T>;
}
Object.assign(trackedStep, originalStep);
(test as unknown as { step: StepFn }).step = trackedStep as unknown as StepFn;

/** Where test.step was called from (the frame after this file's own). */
function callerLocation(): { file: string; line: number; column: number } | undefined {
  const here = fileURLToPath(import.meta.url);
  for (const line of (new Error().stack ?? '').split('\n').slice(1)) {
    const m = line.match(/\(?((?:file:\/\/\/?)?[^()\s]+?):(\d+):(\d+)\)?\s*$/);
    if (!m) continue;
    const file = m[1]!.startsWith('file:') ? fileURLToPath(m[1]!) : m[1]!;
    if (file === here || file.startsWith('node:') || file.includes(`${path.sep}node_modules${path.sep}`)) continue;
    return { file, line: Number(m[2]), column: Number(m[3]) };
  }
  return undefined;
}

let cachedSecrets: { values: Record<string, string>; unreadable: string[] } | undefined;

/**
 * Secret values (passwords, card numbers). Runs started from PlaywriteTester get
 * them in PWT_SECRETS; when run directly with the Playwright CLI they're read from
 * workspace/secrets.local.yaml, decrypted with this user's key (as the app stored
 * them). PWT_SECRET_<NAME> always wins.
 */
export function secrets(): Record<string, string> {
  return loadSecrets().values;
}

/** Secret names whose stored value can't be read here (saved by another user or PC). */
export function unreadableSecrets(): string[] {
  return loadSecrets().unreadable;
}

function loadSecrets() {
  if (!cachedSecrets) {
    let values: Record<string, string> = {};
    let unreadable: string[] = [];
    if (process.env.PWT_SECRETS) {
      values = JSON.parse(process.env.PWT_SECRETS);
      unreadable = JSON.parse(process.env.PWT_SECRETS_UNREADABLE || '[]');
    } else {
      const file = path.join(process.env.PWT_WORKSPACE ?? path.join(process.cwd(), 'workspace'), 'secrets.local.yaml');
      const stored: Record<string, unknown> = existsSync(file) ? (parseYaml(readFileSync(file, 'utf8')) ?? {}) : {};
      const cipher = new SecretCipher();
      for (const [name, raw] of Object.entries(stored)) {
        const text = String(raw);
        const value = SecretCipher.isEncrypted(text) ? cipher.decrypt(name, text) : text;
        if (value === undefined) unreadable.push(name);
        else values[name] = value;
      }
    }
    for (const [key, value] of Object.entries(process.env)) {
      if (key.startsWith('PWT_SECRET_') && value !== undefined) values[key.slice(11).toLowerCase().replace(/_/g, '-')] = value;
    }
    cachedSecrets = { values, unreadable: unreadable.filter((n) => !(n in values)) };
  }
  return cachedSecrets;
}

/** One secret value, e.g. `await page.getByLabel('Password').fill(secret('demo-password'))`. */
export function secret(name: string): string {
  const value = secrets()[name];
  if (value === undefined) throw new Error(missingSecretMessage(name, unreadableSecrets().includes(name)));
  return value;
}
export type { Locator, Page } from '@playwright/test';

/** A locator in words, for "Typing in getByLabel('Email')". */
function describeTarget(locator: { toString(): string }): string {
  try {
    return locator.toString();
  } catch {
    return 'a field';
  }
}
