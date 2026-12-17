// Android runs (docs/plans/android-emulators.md): Chrome on an emulator,
// worked like a person does it. Playwright drives the page (checks, traces,
// page snapshots); taps are real ones on the screen (adb), so the on-screen
// keyboard opens, and typing goes through that keyboard. A field or a button
// the keyboard covers is noted, then the keyboard is put away (as a person
// would) and the tap goes on. Whole-screen pictures show the keyboard and the
// system bars.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { BrowserContext, Locator, Page } from '@playwright/test';
import type { Box } from '@pwt/shared';
import { _android, type AndroidDevice } from 'playwright';

const run = promisify(execFile);

/** What the daemon passes: the emulator to use, and adb. */
export interface AndroidRunTarget {
  serial: string;
  adb: string;
  /** Ports of this computer the page reaches as localhost (the site's): forwarded to the emulator. */
  ports: number[];
  /** The device is turned (its setting): set again once Playwright is connected (its automation holds the screen's turn). */
  landscape: boolean;
}

export const androidTarget: AndroidRunTarget | undefined = process.env.PWT_ANDROID ? (JSON.parse(process.env.PWT_ANDROID) as AndroidRunTarget) : undefined;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Android's key codes for the keys routines press. */
const KEYCODES: Record<string, number> = { Enter: 66, Tab: 61, Escape: 111, Backspace: 67, Delete: 112, ArrowUp: 19, ArrowDown: 20, ArrowLeft: 21, ArrowRight: 22, Space: 62, ' ': 62 };

export class AndroidScreen {
  private device?: AndroidDevice;
  /** The bottom of Chrome's web content on the screen (px): the page's top is this, less its height. */
  private contentBottom?: number;
  /** Something was covered by the keyboard: told to whoever notes layout problems. */
  onCovered: (what: string) => void = () => {};

  constructor(readonly target: AndroidRunTarget) {}

  adb(args: string[], timeout = 20_000): Promise<string> {
    return run(this.target.adb, ['-s', this.target.serial, ...args], { timeout, maxBuffer: 64 * 1024 * 1024, windowsHide: true }).then((r) => r.stdout);
  }

  /** Chrome on the emulator, a fresh tab (the site's localhost ports reach this computer). */
  async open(options: { baseURL?: string }): Promise<BrowserContext> {
    for (const port of this.target.ports) await this.adb(['reverse', `tcp:${port}`, `tcp:${port}`]);
    // Nothing left of an earlier run: Chrome's data cleared (it keeps its no-first-run flags).
    await this.adb(['shell', 'pm', 'clear', 'com.android.chrome']).catch(() => '');
    // Allowed already, so Chrome doesn't ask for it over the page (Android 13 and later).
    await this.adb(['shell', 'pm', 'grant', 'com.android.chrome', 'android.permission.POST_NOTIFICATIONS']).catch(() => '');
    const devices = await _android.devices();
    this.device = devices.find((d) => d.serial() === this.target.serial);
    if (!this.device) throw new Error(`the emulator ${this.target.serial} isn't reachable (adb lists ${devices.map((d) => d.serial()).join(', ') || 'none'})`);
    const context = await this.device.launchBrowser({ ...(options.baseURL ? { baseURL: options.baseURL } : {}) });
    await this.turn(this.target.landscape);
    // Chrome's first tab can be replaced while it starts: a new one of our own.
    await sleep(1500);
    return context;
  }

  /** Upright or turned, held there, until the display really is. */
  private async turn(landscape: boolean) {
    const rotation = landscape ? 1 : 0;
    await this.adb(['shell', 'settings', 'put', 'system', 'accelerometer_rotation', '0']);
    await this.adb(['shell', 'settings', 'put', 'system', 'user_rotation', String(rotation)]);
    await this.adb(['shell', 'wm', 'user-rotation', 'lock', String(rotation)]).catch(() => '');
    for (let i = 0; i < 20; i++) {
      const cur = /cur=(\d+)x(\d+)/.exec(await this.adb(['shell', 'dumpsys', 'window', 'displays']).catch(() => ''));
      if (cur && Number(cur[1]) > Number(cur[2]) === landscape) return;
      await sleep(250);
    }
  }

  async close() {
    await this.device?.close().catch(() => {});
  }

  /** The whole screen as Android shows it (PNG). */
  async picture(): Promise<Buffer> {
    const { stdout } = await run(this.target.adb, ['-s', this.target.serial, 'exec-out', 'screencap', '-p'], { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, windowsHide: true, timeout: 20_000 });
    return stdout;
  }

  async keyboardShown(): Promise<boolean> {
    return /mInputShown=true/.test(await this.adb(['shell', 'dumpsys', 'input_method']).catch(() => ''));
  }

  /** Puts the on-screen keyboard away (the back key, as a person does). */
  async hideKeyboard() {
    if (await this.keyboardShown()) {
      await this.adb(['shell', 'input', 'keyevent', '4']);
      await sleep(500);
    }
  }

  /** A real tap on the element's middle. A keyboard covering it is noted, then put away. */
  async tap(locator: Locator, timeout?: number) {
    await locator.scrollIntoViewIfNeeded(timeout !== undefined ? { timeout } : {});
    let at = await this.placeOf(locator);
    if (at.covered) {
      this.onCovered(`${describe(locator)} was under the keyboard: it was put away to tap it`);
      await this.hideKeyboard();
      await locator.scrollIntoViewIfNeeded();
      at = await this.placeOf(locator);
    }
    await this.adb(['shell', 'input', 'tap', String(at.x), String(at.y)]);
    this.lastTap = { point: { x: at.x, y: at.y }, box: at.box };
    await sleep(250);
  }

  /** Where the last real tap landed (screen px), and the element's box then: the run's path marks them. */
  lastTap?: { point: { x: number; y: number }; box: Box };

  /** Types through the on-screen keyboard (what it can't type, e.g. accents, goes in as text). */
  async type(page: Page, text: string) {
    for (const part of text.split(/([^\x20-\x7e]+)/)) {
      if (!part) continue;
      if (/[^\x20-\x7e]/.test(part)) {
        await page.keyboard.insertText(part);
        continue;
      }
      // adb's "input text": spaces as %s, the shell's special characters escaped.
      await this.adb(['shell', 'input', 'text', `'${part.replace(/'/g, `'\\''`).replace(/ /g, '%s')}'`]);
    }
    await sleep(300);
  }

  async press(key: string) {
    const code = KEYCODES[key];
    if (code === undefined) return false;
    await this.adb(['shell', 'input', 'keyevent', String(code)]);
    return true;
  }

  /** Where an element's middle is on the screen (px), and whether the keyboard covers it. */
  /** Where an element is on the screen (px): its middle, its box, and whether the keyboard covers it. */
  private async placeOf(locator: Locator): Promise<{ x: number; y: number; box: Box; covered: boolean }> {
    const bottom = await this.webContentBottom(locator.page());
    const p = await locator.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const vv = window.visualViewport!;
      return { left: r.x - vv.offsetLeft, top: r.y - vv.offsetTop, width: r.width, height: r.height, scale: vv.scale, visible: vv.height, inner: innerHeight, dpr: devicePixelRatio };
    });
    const k = p.scale * p.dpr;
    const top = bottom - p.inner * p.dpr;
    const box = { x: Math.round(p.left * k), y: Math.round(top + p.top * k), width: Math.round(p.width * k), height: Math.round(p.height * k) };
    return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2), box, covered: p.top + p.height / 2 > p.visible };
  }

  /**
   * Where Chrome's page ends on the screen (px), measured once by the page
   * itself: for a moment an invisible layer covers it, a real tap lands at a
   * known place, and the page says where it felt it. (The page's top is then
   * this, less its height: right also when Chrome's toolbar hides on scroll.)
   */
  private async webContentBottom(page: Page): Promise<number> {
    if (this.contentBottom !== undefined) return this.contentBottom;
    // The screen as it's turned now (px), from the page: landscape included.
    const { width, height } = await page.evaluate(() => ({ width: Math.round(screen.width * devicePixelRatio), height: Math.round(screen.height * devicePixelRatio) }));
    for (let attempt = 0; attempt < 3; attempt++) {
      await page.evaluate(() => {
        const layer = document.createElement('div');
        layer.id = '__pwt_measure';
        layer.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:transparent;touch-action:none';
        (window as unknown as { __pwtFelt?: number }).__pwtFelt = undefined;
        layer.addEventListener(
          'touchstart',
          (e) => {
            (window as unknown as { __pwtFelt?: number }).__pwtFelt = e.touches[0]!.clientY;
            e.preventDefault();
          },
          { passive: false },
        );
        document.documentElement.append(layer);
      });
      // The middle of the screen's height is on the page (below Chrome's toolbar, above the system bar).
      const y = Math.round(height / 2);
      await this.adb(['shell', 'input', 'tap', String(Math.round(width / 10)), String(y)]);
      let felt: { y?: number; inner: number; dpr: number; scale: number } | undefined;
      for (let i = 0; i < 20 && felt?.y === undefined; i++) {
        await sleep(100);
        felt = await page.evaluate(() => ({ y: (window as unknown as { __pwtFelt?: number }).__pwtFelt, inner: innerHeight, dpr: devicePixelRatio, scale: visualViewport?.scale ?? 1 }));
      }
      await page.evaluate(() => document.getElementById('__pwt_measure')?.remove());
      if (felt?.y !== undefined) {
        const top = y - felt.y * felt.scale * felt.dpr;
        return (this.contentBottom = Math.round(top + felt.inner * felt.dpr));
      }
      // Something of Chrome's over the page (a prompt) took the tap: put it away, measure again.
      await this.adb(['shell', 'input', 'keyevent', '4']);
      await sleep(800);
    }
    throw new Error('Android: could not find Chrome’s page on the screen (something covers it: see the final picture)');
  }
}

function describe(locator: Locator): string {
  try {
    return locator.toString();
  } catch {
    return 'an element';
  }
}
