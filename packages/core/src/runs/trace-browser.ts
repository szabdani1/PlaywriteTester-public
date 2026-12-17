// One headless Chromium for everything that renders DOM snapshots from run
// traces: the Path's exact snapshots, baselines and responsive tests.
//
// Playwright's trace viewer (served by the daemon at /trace-viewer/) renders a
// trace's snapshots through its service worker; a page that has loaded the
// viewer can open /trace-viewer/snapshot/<callId>?trace=…&phase=… and show the
// page exactly as it was. That URL is internal to the viewer bundle we serve,
// so it always matches the installed Playwright version.
//
// The browser starts on first use and closes a minute after the last page is
// released. Each user gets its own context (viewport, mobile emulation…).
import { chromium, type Browser, type BrowserContext, type BrowserContextOptions, type Page } from 'playwright';
import { EVALUATE_SHIM } from '../browser-shim.ts';
import type { Logger } from '../logs.ts';

export type SnapshotPhase = 'before' | 'action' | 'after';

const IDLE_CLOSE_MS = 60_000;

export class TraceBrowser {
  private browser?: Promise<Browser>;
  private open = 0;
  private idleTimer?: NodeJS.Timeout;
  private disconnectListeners = new Set<() => void>();

  constructor(
    private daemonUrl: string,
    private log: Logger,
  ) {}

  /** A page in a context of its own, with the trace viewer ready; release it when done. */
  async page(options: BrowserContextOptions): Promise<SnapshotPage> {
    this.open++;
    clearTimeout(this.idleTimer);
    try {
      const browser = await this.getBrowser();
      const context = await browser.newContext(options);
      await context.addInitScript(EVALUATE_SHIM);
      const page = await context.newPage();
      await page.goto(`${this.daemonUrl}/trace-viewer/index.html`);
      await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
      return new SnapshotPage(context, page, this.daemonUrl, () => this.released());
    } catch (err) {
      this.released();
      throw err;
    }
  }

  /** Called when the browser goes away (crashed or closed): pages from it are gone. */
  onDisconnect(fn: () => void): () => void {
    this.disconnectListeners.add(fn);
    return () => this.disconnectListeners.delete(fn);
  }

  async close() {
    clearTimeout(this.idleTimer);
    const browser = await this.browser?.catch(() => undefined);
    this.browser = undefined;
    await browser?.close().catch(() => {});
  }

  private released() {
    this.open = Math.max(0, this.open - 1);
    if (this.open === 0) this.idleTimer = setTimeout(() => void this.close(), IDLE_CLOSE_MS);
  }

  private getBrowser(): Promise<Browser> {
    if (!this.browser) {
      this.browser = chromium.launch({ channel: 'chromium' }).then((browser) => {
        browser.on('disconnected', () => {
          // Crashed or killed: launch a new one next time.
          this.browser = undefined;
          for (const fn of this.disconnectListeners) fn();
        });
        return browser;
      });
      this.browser.catch((err) => {
        this.log.error(`could not launch Chromium for rendering traces: ${(err as Error).message}`);
        this.browser = undefined;
      });
    }
    return this.browser;
  }
}

/** A page that shows snapshots of traces. */
export class SnapshotPage {
  /** Traces this page has shown (the first snapshot of a trace may load without its styles). */
  private warm = new Set<string>();
  private done = false;

  constructor(
    readonly context: BrowserContext,
    readonly page: Page,
    private daemonUrl: string,
    private onRelease: () => void,
  ) {}

  /**
   * Shows one snapshot. `trace` is the trace.zip's URL, absolute or relative to
   * the daemon. Throws when the snapshot isn't available.
   */
  async show(trace: string, callId: string, phase: SnapshotPhase, timeout = 15_000): Promise<void> {
    const traceUrl = trace.startsWith('http') ? trace : `${this.daemonUrl}${trace}`;
    const url = `${this.daemonUrl}/trace-viewer/snapshot/${encodeURIComponent(callId)}?trace=${encodeURIComponent(traceUrl)}&phase=${phase}`;
    if (!this.warm.has(traceUrl)) {
      // The first snapshot after the service worker opens a trace renders before
      // its stylesheets are routed: load it once to warm up.
      await this.page.goto(url, { waitUntil: 'load', timeout }).catch(() => null);
      this.warm.add(traceUrl);
    }
    const res = await this.page.goto(url, { waitUntil: 'load', timeout });
    if (!res || res.status() !== 200) throw new Error(`snapshot not available (HTTP ${res?.status() ?? 'error'})`);
  }

  async release() {
    if (this.done) return;
    this.done = true;
    await this.context.close().catch(() => {});
    this.onRelease();
  }
}
