// A run's screens: each checkpoint of a recorded routine once its steps passed
// and, on Android, each moment something was typed (the keyboard open). Each
// is checked: accessibility (when the run asks: PWT_A11Y), layout (what breaks
// on small screens), and on Android a picture of the whole device screen.
// Notes for the app, never failures. On Android, also a picture right after
// every step (and at the one that failed): the run's path shows them. Saved
// once the test ends (the fixture).
import { writeFileSync } from 'node:fs';
import type { A11yScreen, DeviceStep } from '@pwt/shared';
import { auditPage, layoutCheck } from '@pwt/shared/instrument';
import { test, type Page, type TestInfo } from '@playwright/test';
import { AndroidScreen, androidTarget } from './android.ts';

/** The emulator of an Android run. */
export const android = androidTarget ? new AndroidScreen(androidTarget) : undefined;

/** Whether this run checks its screens at all. */
export const checksScreens = process.env.PWT_A11Y === '1' || !!android;

const accessibility = process.env.PWT_A11Y === '1';
/** How long a screen may take to settle (requests the last step started) before it's checked. */
const SETTLE_MS = 1_500;
/** A check that takes longer than this is given up (a huge page): the run goes on. */
const CHECK_MS = 15_000;

const screens: A11yScreen[] = [];
const steps: DeviceStep[] = [];

/** On Android: the device's screen right after a step (or at the one that failed). Never fails the run. */
export async function stepPicture(step: Omit<DeviceStep, 'picture' | 'at'>) {
  if (!android) return;
  // Not the routine's time: the test's limit grows by what the picture takes.
  const info = test.info();
  const started = Date.now();
  try {
    const file = info.outputPath(`step-${String(steps.length + 1).padStart(3, '0')}.png`);
    writeFileSync(file, await android.picture());
    steps.push({ ...step, picture: file, at: Date.now() });
  } catch {
    /* the emulator is busy or gone: this step has no picture */
  } finally {
    if (info.timeout) info.setTimeout(info.timeout + (Date.now() - started));
  }
}

/** Checks the screen as it is now; `typing`: right after typing into that field (the keyboard open). */
export async function checkScreen(page: Page, checkpoint: string, step: number, typing?: string) {
  if (!checksScreens || page.isClosed()) return;
  // Not the routine's time: the test's limit grows by what the check takes.
  const info = test.info();
  const started = Date.now();
  try {
    if (!typing) await page.waitForLoadState('networkidle', { timeout: SETTLE_MS }).catch(() => {});
    const audit = accessibility && !typing ? await withTimeout(auditPage(page, { maxNodes: 10 })) : null;
    const layout = await withTimeout(layoutCheck(page, { touch: !!android || !!info.project.use.hasTouch }));
    const picture = android ? await savePicture(info, screens.length) : undefined;
    screens.push({
      checkpoint,
      step,
      url: page.url(),
      findings: audit?.findings ?? [],
      needsReview: audit?.needsReview ?? 0,
      ...(layout?.length ? { layout } : {}),
      ...(picture ? { picture } : {}),
      ...(typing ? { typing } : {}),
    });
  } catch {
    /* the page navigated away mid-check: this screen isn't checked */
  } finally {
    if (info.timeout) info.setTimeout(info.timeout + (Date.now() - started));
  }
}

/** The screens checked and the step pictures, attached to the test (the daemon reads them), then forgotten. */
export async function saveScreens(info: TestInfo) {
  if (screens.length) {
    const file = info.outputPath('pwt-a11y.json');
    writeFileSync(file, JSON.stringify(screens.splice(0)));
    await info.attach('pwt-a11y', { path: file, contentType: 'application/json' });
  }
  if (steps.length) {
    const file = info.outputPath('pwt-device-steps.json');
    writeFileSync(file, JSON.stringify(steps.splice(0)));
    await info.attach('pwt-device-steps', { path: file, contentType: 'application/json' });
  }
}

async function savePicture(info: TestInfo, n: number): Promise<string | undefined> {
  try {
    const file = info.outputPath(`screen-${String(n + 1).padStart(2, '0')}.png`);
    writeFileSync(file, await android!.picture());
    return file;
  } catch {
    return undefined;
  }
}

function withTimeout<T>(p: Promise<T>): Promise<T | null> {
  return Promise.race([p, new Promise<null>((r) => setTimeout(() => r(null), CHECK_MS))]);
}
