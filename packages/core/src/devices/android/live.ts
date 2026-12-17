// The live Android screen (the Android tab): an emulator's whole screen in the
// app, driven from it. A click is a real tap and a drag a swipe (adb), typing
// goes through Android's on-screen keyboard; the screen comes back as pictures
// while someone watches. Playwright is connected to the emulator's Chrome too,
// so a routine can be replayed to one of its screens there and the
// Accessibility inspector works on it.
import { _android, type AndroidDevice, type BrowserContext, type Page } from 'playwright';
import type { CompiledOverrides, ResolvedDevice, ScreenInput, SessionInfo } from '@pwt/shared';
import { PlaywrightRouteEnforcer } from '@pwt/shared/instrument';
import { ConflictError } from '../../errors.ts';
import type { DeviceDriver, DeviceSession, SessionHooks } from '../driver.ts';
import type { Adb } from './adb.ts';
import { turnScreen, type Emulators } from './emulator.ts';

/** Keys of this PC's keyboard as Android key codes. */
const KEYCODES: Record<string, number> = { Enter: 66, Backspace: 67, Delete: 112, Tab: 61, Escape: 4, ArrowUp: 19, ArrowDown: 20, ArrowLeft: 21, ArrowRight: 22 };
/** A press that moved more than this (device px) is a swipe. */
const SWIPE_PX = 30;
/** Pictures while someone watches: one this often at most (a picture takes a few hundred ms). */
const FRAME_MS = 400;

export class AndroidLiveDriver implements DeviceDriver {
  constructor(private emulators: Emulators) {}

  async createSession(opts: { id: string; device: ResolvedDevice; url?: string; label?: string; hooks: SessionHooks }): Promise<DeviceSession> {
    const device = opts.device;
    if (this.emulators.inRun(device)) throw new ConflictError(`a run is using ${device.name}: open it when the run has ended`);
    const adb = await this.emulators.ready(device);
    const android = (await _android.devices()).find((d) => d.serial() === adb.serial);
    if (!android) throw new ConflictError(`${device.name}'s emulator isn't reachable`);
    await adb.shell('pm grant com.android.chrome android.permission.POST_NOTIFICATIONS').catch(() => '');
    const context = await android.launchBrowser();
    await turnScreen(adb, !!device.android?.landscape);
    const page = context.pages()[0] ?? (await context.newPage());
    const session = new AndroidLiveSession(opts.id, device, adb, android, context, page, opts.hooks, opts.label);
    if (opts.url) await session.navigate(opts.url);
    return session;
  }

  async dispose(): Promise<void> {}
}

class AndroidLiveSession implements DeviceSession {
  private createdAt = Date.now();
  private watching = false;
  private timer?: NodeJS.Timeout;
  private down?: { x: number; y: number };
  private scale: number;
  private enforcer: PlaywrightRouteEnforcer;

  constructor(
    readonly id: string,
    private device: ResolvedDevice,
    private adb: Adb,
    private android: AndroidDevice,
    private context: BrowserContext,
    private page: Page,
    private hooks: SessionHooks,
    private label?: string,
  ) {
    this.scale = device.deviceScaleFactor;
    this.enforcer = new PlaywrightRouteEnforcer(context);
    page.on('framenavigated', (f) => f === page.mainFrame() && hooks.onUpdate());
  }

  info(): SessionInfo {
    return { id: this.id, device: this.device, url: this.page.isClosed() ? '' : this.page.url(), title: this.device.name, createdAt: this.createdAt, ...(this.label ? { label: this.label } : {}) };
  }

  /** A web address opens in Chrome; the site's localhost ports reach this computer. */
  async navigate(url: string): Promise<void> {
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `http://${url}`);
    if (/^(localhost|127\.0\.0\.1)$/.test(u.hostname)) await this.adb.run(['reverse', `tcp:${u.port || 80}`, `tcp:${u.port || 80}`]);
    await this.page.goto(u.href).catch(() => {});
    this.frameSoon();
  }

  async history(action: 'back' | 'forward' | 'reload'): Promise<void> {
    if (action === 'back') await this.adb.key(4);
    else if (action === 'reload') await this.page.reload().catch(() => {});
    else await this.page.goForward().catch(() => {});
    this.frameSoon();
  }

  async setDevice(): Promise<void> {
    throw new ConflictError('an Android screen stays on its emulator: open another for another device');
  }

  async setOverrides(overrides: CompiledOverrides | null): Promise<void> {
    await this.enforcer.apply(overrides);
  }

  /** The app's pointer and keys, in the screen's CSS px: a press is a tap, a drag a swipe; typing goes through Android's keyboard. */
  input(event: ScreenInput): void {
    const px = (v: number) => Math.round(v * this.scale);
    const run = (p: Promise<unknown>) => void p.then(() => this.frameSoon()).catch(() => {});
    if (event.type === 'mouse' && event.action === 'down') this.down = { x: px(event.x), y: px(event.y) };
    else if (event.type === 'mouse' && event.action === 'up' && this.down) {
      const from = this.down;
      const to = { x: px(event.x), y: px(event.y) };
      this.down = undefined;
      run(Math.hypot(to.x - from.x, to.y - from.y) > SWIPE_PX ? this.adb.swipe(from.x, from.y, to.x, to.y, 250) : this.adb.tap(to.x, to.y));
    } else if (event.type === 'wheel') {
      const x = px(event.x);
      const y = px(event.y);
      run(this.adb.swipe(x, y, x, y - Math.sign(event.deltaY) * 400, 200));
    } else if (event.type === 'key' && event.action === 'down' && KEYCODES[event.key] !== undefined) run(this.adb.key(KEYCODES[event.key]!));
    else if (event.type === 'key' && event.action === 'down' && [...event.key].length === 1) run(this.adb.text(event.key));
    else if (event.type === 'text') run(this.adb.text(event.text));
  }

  async screenshot(): Promise<Buffer> {
    return this.adb.screenshot();
  }

  async startScreencast(): Promise<void> {
    this.watching = true;
    this.frameSoon(0);
  }

  async stopScreencast(): Promise<void> {
    this.watching = false;
    clearTimeout(this.timer);
  }

  async close(): Promise<void> {
    await this.stopScreencast();
    await this.context.close().catch(() => {});
    await this.android.close().catch(() => {});
  }

  playwrightPage(): Page {
    return this.page;
  }

  setLabel(label: string | undefined) {
    this.label = label;
  }

  /** A new picture soon (after input: once the screen has had a moment), then on and on while someone watches. */
  private frameSoon(ms = 150) {
    if (!this.watching) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(async () => {
      try {
        this.hooks.onFrame(await this.adb.screenshot());
      } catch {
        /* the emulator is busy or gone: the next one */
      }
      this.frameSoon(FRAME_MS);
    }, ms);
  }
}
