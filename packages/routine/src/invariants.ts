// What a page does that no routine asked for, collected on every run started
// from PlaywriteTester: uncaught errors, console errors and failed requests.
//
// Nothing here fails the test; the findings go into a `pwt-invariants.json`
// attachment, and the app decides what they mean (checks.yaml levels and
// ignore lists). Calls to the page are made as Playwright-internal calls, so
// they appear neither in the trace nor in the Path.
import { writeFileSync } from 'node:fs';
import { STATUS_CODES } from 'node:http';
import type { InvariantFinding, InvariantsConfig } from '@pwt/shared';
import { internalCall } from '@pwt/shared/instrument';
import type { BrowserContext, Page, Request, Route, TestInfo } from '@playwright/test';


/** One kind of finding is capped (a page logging an error every frame shouldn't fill the disk). */
const MAX_PER_KIND = 200;
type Raw = Omit<InvariantFinding, 'level' | 'count'> & { count?: number };

export class InvariantCollector {
  private findings = new Map<string, Raw & { count: number }>();
  private perKind = new Map<string, number>();
  private closed = false;

  constructor(
    private context: BrowserContext,
    private config: InvariantsConfig,
    /** Requests network overrides changed on purpose aren't findings. */
    private injected: (request: Request) => boolean,
  ) {}

  start() {
    const c = this.config;
    if (c.pageErrors !== 'off') {
      this.context.on('weberror', (e) => this.add({ kind: 'pageError', message: e.error().message || String(e.error()), url: pathOf(e.page()?.url()) }));
    }
    if (c.consoleErrors !== 'off') {
      this.context.on('console', (msg) => {
        if (msg.type() !== 'error') return;
        // Chromium's "Failed to load resource" duplicates the request findings below.
        if (msg.text().startsWith('Failed to load resource')) return;
        this.add({ kind: 'consoleError', message: msg.text(), url: pathOf(msg.page()?.url()) });
      });
    }
    if (c.failedRequests !== 'off' || c.clientErrors !== 'off') {
      this.context.on('response', (res) => {
        const status = res.status();
        if (status < 400 || this.injected(res.request()) || skipUrl(res.url())) return;
        const kind = status >= 500 ? 'failedRequest' : 'clientError';
        if (c[kind === 'failedRequest' ? 'failedRequests' : 'clientErrors'] === 'off') return;
        const req = res.request();
        this.add({ kind, message: `${status} ${res.statusText() || STATUS_CODES[status] || ''}: ${req.method()} ${res.url()}`.replace(' :', ':'), url: pathOf(safeFrameUrl(req)) });
      });
    }
    if (c.failedRequests !== 'off') {
      this.context.on('requestfailed', (req) => {
        const error = req.failure()?.errorText ?? 'failed';
        // Cancelled by a navigation or by the page itself: not a failure.
        if (error === 'net::ERR_ABORTED' || this.injected(req) || skipUrl(req.url())) return;
        this.add({ kind: 'failedRequest', message: `${error}: ${req.method()} ${req.url()}`, url: pathOf(safeFrameUrl(req)) });
      });
    }
  }

  /** The findings file. */
  finish(testInfo: TestInfo): string {
    this.closed = true;
    const file = testInfo.outputPath('pwt-invariants.json');
    writeFileSync(file, JSON.stringify([...this.findings.values()]));
    return file;
  }

  /** A finding the fixture noticed itself (touch runs: a step that needs hover). */
  report(f: Raw) {
    this.add(f);
  }

  private add(f: Raw) {
    if (this.closed) return;
    f.message = f.message.length > 500 ? `${f.message.slice(0, 499)}…` : f.message;
    const key = `${f.kind}\n${f.message}\n${f.url ?? ''}\n${f.detail ?? ''}`;
    const existing = this.findings.get(key);
    if (existing) {
      existing.count += f.count ?? 1;
      return;
    }
    const n = this.perKind.get(f.kind) ?? 0;
    if (n >= MAX_PER_KIND) return;
    this.perKind.set(f.kind, n + 1);
    this.findings.set(key, { ...f, count: f.count ?? 1 });
  }
}

export function pathOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const u = new URL(url);
    return u.protocol.startsWith('http') ? u.pathname + u.search : undefined;
  } catch {
    return undefined;
  }
}

function safeFrameUrl(req: Request): string | undefined {
  try {
    return req.frame().url();
  } catch {
    return undefined; // service worker requests have no frame
  }
}

/** Browser-internal and inline URLs aren't the app's requests. */
function skipUrl(url: string): boolean {
  return !/^https?:/.test(url);
}

/**
 * Requests a routine answers or breaks itself (`page.route(…, r => r.fulfill({ status: 500 }))`,
 * `route.abort()`) are on purpose, not findings: `route` and `unroute` of the
 * page and context are wrapped to note them. Handlers that pass requests on
 * (continue, fallback) don't count.
 */
export function trackRoutineRoutes(targets: (Page | BrowserContext)[]): (request: Request) => boolean {
  const handled = new WeakSet<Request>();
  const mark = (route: Route): Route =>
    new Proxy(route, {
      get(target, prop) {
        const value = Reflect.get(target, prop, target) as unknown;
        if (typeof value !== 'function') return value;
        if (prop === 'fulfill' || prop === 'abort') {
          return (...args: unknown[]) => {
            handled.add(target.request());
            return (value as (...a: unknown[]) => unknown).apply(target, args);
          };
        }
        return (value as (...a: unknown[]) => unknown).bind(target);
      },
    });
  for (const target of targets) {
    type Handler = (route: Route, request: Request) => unknown;
    const wrappers = new WeakMap<Handler, Handler>();
    const t = target as unknown as { route: (url: unknown, handler: Handler, ...rest: unknown[]) => Promise<void>; unroute: (url: unknown, handler?: Handler) => Promise<void> };
    const route = t.route.bind(target);
    const unroute = t.unroute.bind(target);
    t.route = (url: unknown, handler: Handler, ...rest: unknown[]) => {
      if (typeof handler !== 'function') return route(url, handler, ...rest);
      let wrapped = wrappers.get(handler);
      if (!wrapped) {
        wrapped = (r, req) => handler(mark(r), req);
        wrappers.set(handler, wrapped);
      }
      return route(url, wrapped, ...rest);
    };
    t.unroute = (url: unknown, handler?: Handler) => unroute(url, handler ? (wrappers.get(handler) ?? handler) : undefined);
  }
  return (request) => handled.has(request);
}

/** How the page looked when the routine ended: for a variant's run (what did the page tell the user?). */
export interface EndState {
  /** Visible text length (a blank page has almost none). */
  text: number;
  /** An error message on the page (an alert, or text like "something went wrong"). */
  message?: string;
  /** A spinner or loading indicator still showing. */
  busy: boolean;
  url?: string;
}

export async function endState(page: Page): Promise<EndState> {
  const state = await internalCall(page, () =>
    page.evaluate(`(() => {
      const visible = (el) => {
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05;
      };
      const text = (document.body ? document.body.innerText : '').replace(/\\s+/g, ' ').trim();
      const alerts = Array.from(document.querySelectorAll('[role=alert], [role=alertdialog], [aria-live=assertive], .error, .alert, .toast, [class*="error"], [class*="Error"]'))
        .filter(visible)
        .map((e) => (e.innerText || '').replace(/\\s+/g, ' ').trim())
        .filter(Boolean);
      const words = text.match(/[^.!?]{0,60}\\b(error|failed|failure|went wrong|try again|unavailable|could not|couldn.t|cannot|can.t|problem|timed out|offline|retry)\\b[^.!?]{0,60}/i);
      const busy = Array.from(document.querySelectorAll('[aria-busy=true], [role=progressbar], .spinner, .loading, [class*="spinner"], [class*="loading"], [class*="skeleton"]')).some(visible);
      const message = alerts[0] || (words ? words[0].trim() : undefined);
      return { text: text.length, message: message ? message.slice(0, 200) : undefined, busy };
    })()`),
  );
  return { ...(state as EndState), url: pathOf(page.url()) };
}

/** The levels the daemon passed for this run, or null when the routine runs outside the app. */
export function invariantsFromEnv(): InvariantsConfig | null {
  const raw = process.env.PWT_INVARIANTS;
  if (!raw) return null;
  try {
    return JSON.parse(raw) as InvariantsConfig;
  } catch {
    return null;
  }
}
