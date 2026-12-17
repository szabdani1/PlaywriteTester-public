// The Chromium adapter for live browsers: a Playwright page with emulation,
// screencast, input and overrides.
import { DEFAULT_VISION, type CompiledOverrides, type ResolvedDevice, type ScreenInput, type SessionInfo, type VisionSettings } from '@pwt/shared';
import { applyVision, attachPageLog, PlaywrightRouteEnforcer, startScreencast, type Screencast } from '@pwt/shared/instrument';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { EVALUATE_SHIM } from '../browser-shim.ts';
import type { Logger } from '../logs.ts';
import type { DeviceDriver, DeviceSession, InputInterceptor, SessionHooks } from './driver.ts';

/** Close the browser this long after its last session closed. */
const IDLE_CLOSE_MS = 60_000;

/** One shared Chromium; each session gets its own isolated browser context. Runs only while sessions exist. */
export class ChromiumDriver implements DeviceDriver {
  readonly kind = 'chromium' as const;
  private browser?: Promise<Browser>;
  private open = 0;
  private idleTimer?: NodeJS.Timeout;
  private closing = false;
  onCrash?: () => void;

  constructor(
    private log: Logger,
    private opts: { headless: boolean },
  ) {}

  async createSession(opts: { id: string; device: ResolvedDevice; url?: string; label?: string; hooks: SessionHooks }) {
    clearTimeout(this.idleTimer);
    this.open++;
    try {
      const session = new ChromiumSession(opts.id, await this.getBrowser(), opts.device, opts.hooks, opts.label, () => this.sessionClosed());
      await session.open();
      if (opts.url) await session.navigate(opts.url);
      return session;
    } catch (err) {
      this.sessionClosed();
      throw err;
    }
  }

  private sessionClosed() {
    this.open = Math.max(0, this.open - 1);
    if (this.open > 0) return;
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (this.open > 0 || !this.browser) return;
      this.log.info('no live sessions: closing Chromium until it is needed again');
      void this.dispose().catch(() => {});
    }, IDLE_CLOSE_MS);
  }

  async dispose() {
    clearTimeout(this.idleTimer);
    const browser = await this.browser?.catch(() => undefined);
    this.browser = undefined;
    this.closing = true;
    await browser?.close().catch(() => {});
    this.closing = false;
  }

  private getBrowser(): Promise<Browser> {
    if (!this.browser) {
      this.log.info('launching Chromium');
      // channel "chromium" = full Chromium in new headless mode, which renders
      // exactly like headed Chrome (the headless shell can differ slightly).
      this.browser = chromium.launch({ headless: this.opts.headless, channel: 'chromium' }).then((browser) => {
        browser.on('disconnected', () => {
          this.browser = undefined;
          if (this.closing) return;
          this.log.warn('Chromium stopped unexpectedly; its live sessions were closed');
          this.open = 0;
          this.onCrash?.();
        });
        return browser;
      });
      this.browser.catch((err) => {
        this.log.error(`could not launch Chromium: ${err.message}. Run "npm run browsers".`);
        this.browser = undefined;
      });
    }
    return this.browser;
  }
}

class ChromiumSession implements DeviceSession {
  private context!: BrowserContext;
  private page!: Page;
  private enforcer!: PlaywrightRouteEnforcer;
  private overrides: CompiledOverrides | null = null;
  private vision: VisionSettings = DEFAULT_VISION;
  /** Whether the screen should be streaming (survives context re-creation). */
  private wantScreencast = false;
  private screencast?: Screencast;
  private inputQueue: Promise<unknown> = Promise.resolve();
  private interceptor: InputInterceptor | null = null;
  /** Set when the interceptor swallowed a press, so its release is dropped too. */
  private swallowUp = false;
  private title = '';
  private readonly createdAt = Date.now();

  constructor(
    readonly id: string,
    private browser: Browser,
    private device: ResolvedDevice,
    private hooks: SessionHooks,
    private label?: string,
    private onClosed: () => void = () => {},
  ) {}

  info(): SessionInfo {
    return {
      id: this.id,
      device: this.device,
      url: this.page?.url() ?? 'about:blank',
      title: this.title,
      createdAt: this.createdAt,
      label: this.label,
      ...(isDefaultVision(this.vision) ? {} : { vision: this.vision }),
    };
  }

  /** Creates the browser context for the current device. Device changes need a new context. */
  async open(storageState?: Awaited<ReturnType<BrowserContext['storageState']>>) {
    const d = this.device;
    this.context = await this.browser.newContext({
      viewport: d.viewport,
      deviceScaleFactor: d.deviceScaleFactor,
      isMobile: d.isMobile,
      hasTouch: d.hasTouch,
      userAgent: d.userAgent,
      storageState,
      ignoreHTTPSErrors: true,
      // Service workers can answer requests before routing sees them.
      serviceWorkers: 'block',
    });
    await this.context.addInitScript(EVALUATE_SHIM);
    this.enforcer = new PlaywrightRouteEnforcer(this.context);
    await this.enforcer.apply(this.overrides);

    this.page = await this.context.newPage();
    this.page.on('framenavigated', (frame) => {
      if (frame === this.page.mainFrame()) this.hooks.onUpdate();
    });
    this.page.on('load', async () => {
      this.title = await this.page.title().catch(() => '');
      this.hooks.onUpdate();
    });
    attachPageLog(this.page, (level, text) => this.hooks.onConsole(level, text));
    this.page.on('dialog', (dialog) => {
      this.hooks.onConsole('warn', `${dialog.type()} dialog: "${dialog.message()}" (auto-accepted)`);
      dialog.accept().catch(() => {});
    });
    this.context.on('page', (popup) => {
      if (popup !== this.page) this.hooks.onConsole('warn', `page opened a new tab (${popup.url()}); popups are not shown yet`);
    });

    if (!isDefaultVision(this.vision)) await applyVision(this.page, this.vision).catch(() => {});
    this.screencast = undefined;
    if (this.wantScreencast) await this.startScreencast();
  }

  async navigate(raw: string) {
    const url = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `http://${raw}`;
    await this.page.goto(url, { waitUntil: 'commit', timeout: 30_000 }).catch((err: Error) => {
      this.hooks.onConsole('error', `navigation failed: ${err.message.split('\n')[0]}`);
    });
    this.interceptor?.navigated('goto', url);
    this.hooks.onUpdate();
  }

  async history(action: 'back' | 'forward' | 'reload') {
    const opts = { waitUntil: 'commit' as const, timeout: 30_000 };
    const run =
      action === 'back' ? this.page.goBack(opts) : action === 'forward' ? this.page.goForward(opts) : this.page.reload(opts);
    await run.catch(() => {});
    this.interceptor?.navigated(action, this.page.url());
    this.hooks.onUpdate();
  }

  playwrightPage(): Page {
    return this.page;
  }

  setLabel(label: string | undefined) {
    this.label = label;
    this.hooks.onUpdate();
  }

  setInterceptor(interceptor: InputInterceptor | null) {
    this.interceptor = interceptor;
  }

  /** Switches device emulation, keeping cookies/storage and the current URL. */
  async setDevice(device: ResolvedDevice) {
    const url = this.page.url();
    const state = await this.context.storageState().catch(() => undefined);
    await this.context.close();
    this.device = device;
    await this.open(state);
    if (url && url !== 'about:blank') await this.navigate(url);
    this.hooks.onUpdate();
  }

  async setVision(vision: VisionSettings) {
    this.vision = vision;
    await applyVision(this.page, vision);
    this.hooks.onUpdate();
  }

  async setOverrides(overrides: CompiledOverrides | null) {
    this.overrides = overrides;
    await this.enforcer.apply(overrides);
    this.hooks.onUpdate();
  }

  input(event: ScreenInput) {
    // Input must be applied in order, so queue it.
    this.inputQueue = this.inputQueue.then(() => this.applyInput(event)).catch(() => {});
  }

  private async applyInput(e: ScreenInput) {
    const { mouse, keyboard } = this.page;
    switch (e.type) {
      case 'mouse':
        await mouse.move(e.x, e.y);
        if (e.action === 'move') this.interceptor?.pointerMove(e.x, e.y);
        if (e.action === 'down') {
          if (await this.interceptor?.pointerDown(e.x, e.y, e.button ?? 'left')) {
            this.swallowUp = true;
            break;
          }
          await mouse.down({ button: e.button ?? 'left' });
        }
        if (e.action === 'up') {
          if (this.swallowUp) {
            this.swallowUp = false;
            break;
          }
          await mouse.up({ button: e.button ?? 'left' });
          await this.interceptor?.pointerUp(e.x, e.y, e.button ?? 'left');
        }
        break;
      case 'wheel':
        await mouse.move(e.x, e.y);
        await mouse.wheel(e.deltaX, e.deltaY);
        break;
      case 'key':
        if (e.action === 'down') await this.interceptor?.beforeKey(e.key);
        try {
          if (e.action === 'down') await keyboard.down(e.key);
          else await keyboard.up(e.key);
        } catch {
          // Playwright only knows US-layout keys; type other characters (é, ő, ű…) as text.
          if (e.action === 'down' && [...e.key].length === 1) await keyboard.insertText(e.key);
        }
        if (e.action === 'down') this.interceptor?.afterKey(e.key);
        break;
      case 'text':
        await keyboard.insertText(e.text);
        this.interceptor?.afterText(e.text);
        break;
    }
  }

  screenshot() {
    return this.page.screenshot({ type: 'png' });
  }

  async startScreencast() {
    this.wantScreencast = true;
    if (this.screencast || !this.page) return;
    this.screencast = await startScreencast(this.page, { ...this.device.viewport, deviceScaleFactor: this.device.deviceScaleFactor }, (jpeg) =>
      this.hooks.onFrame(jpeg),
    );
  }

  async stopScreencast() {
    this.wantScreencast = false;
    const cast = this.screencast;
    this.screencast = undefined;
    await cast?.stop();
  }

  async close() {
    await this.context.close().catch(() => {});
    this.onClosed();
    this.onClosed = () => {};
  }
}

function isDefaultVision(v: VisionSettings): boolean {
  return (Object.keys(DEFAULT_VISION) as (keyof VisionSettings)[]).every((k) => v[k] === DEFAULT_VISION[k]);
}
