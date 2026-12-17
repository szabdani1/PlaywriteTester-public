// Network overrides applied to a browser context by Playwright routing (the
// NetworkEnforcer adapter).
import type { BrowserContext, Request, Route } from 'playwright-core';
import type { CompiledOverrides } from '../config.ts';
import { encodeBody, findRule } from './rules.ts';

/** Applies network overrides to some traffic source. */
export interface NetworkEnforcer {
  apply(overrides: CompiledOverrides | null): Promise<void>;
  /** The label of the rule that handled this request, if any. */
  ruleFor(request: unknown): string | undefined;
}

/**
 * Enforces overrides inside a Playwright browser context via request routing.
 * Used by live sessions (daemon) and routine runs (test workers) alike.
 */
export class PlaywrightRouteEnforcer implements NetworkEnforcer {
  private overrides: CompiledOverrides | null = null;
  private routed = false;
  private matched = new WeakMap<Request, string>();
  /** Matching calls per rule, for rules that apply to some calls only. */
  private counts = new Map<string, number>();

  constructor(
    private context: BrowserContext,
    /** The routine steps running now (runs only), for rules that apply during a step. */
    private steps: () => string[] = () => [],
  ) {}

  async apply(overrides: CompiledOverrides | null): Promise<void> {
    this.overrides = overrides;
    this.counts.clear();
    const needsRouting = !!overrides?.rules.length;
    if (needsRouting && !this.routed) {
      await this.context.route('**/*', this.handle);
      this.routed = true;
    } else if (!needsRouting && this.routed) {
      await this.context.unroute('**/*', this.handle);
      this.routed = false;
    }
  }

  ruleFor(request: unknown): string | undefined {
    return this.matched.get(request as Request);
  }

  private handle = async (route: Route) => {
    const request = route.request();
    const match = findRule(
      this.overrides,
      { url: request.url(), method: request.method(), resourceType: request.resourceType(), ...operationOf(request) },
      {
        steps: this.steps(),
        count: (label) => {
          const n = (this.counts.get(label) ?? 0) + 1;
          this.counts.set(label, n);
          return n;
        },
      },
    );
    try {
      if (!match) return await route.fallback();
      this.matched.set(request, match.label);
      const { action } = match.rule;
      switch (action.type) {
        case 'abort':
          return await route.abort(action.error);
        case 'delay':
          await new Promise((r) => setTimeout(r, action.ms));
          return await route.fallback();
        case 'timeout':
          await new Promise((r) => setTimeout(r, action.ms));
          return await route.abort('timedout');
        case 'lost':
          // The server gets the request and answers; the page never sees that answer.
          await route.fetch({ maxRedirects: 0 }).catch(() => {});
          if (action.ms) await new Promise((r) => setTimeout(r, action.ms));
          return await route.abort('connectionreset');
        case 'malformed':
        case 'empty': {
          const origin = request.headers()['origin'];
          return await route.fulfill({
            status: 200,
            body: action.type === 'malformed' ? '{"data": [{"id": 1, "name": "' : '',
            contentType: 'application/json',
            headers: origin ? { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true' } : {},
          });
        }
        case 'fulfill': {
          const { body, contentType } = encodeBody(action);
          const origin = request.headers()['origin'];
          if (action.delayMs) await new Promise((r) => setTimeout(r, action.delayMs));
          return await route.fulfill({
            status: action.status,
            body,
            contentType,
            // Without these a cross-origin API call would fail as a CORS error
            // instead of showing the status the override asked for.
            headers: {
              ...(origin ? { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true' } : {}),
              ...action.headers,
            },
          });
        }
      }
    } catch {
      // Page navigated away or closed while we were handling the route.
    }
  };
}

/** A GraphQL request's operationName (POST body, or ?operationName= on GET). */
function operationOf(request: Request): { operation?: string } {
  try {
    const fromUrl = new URL(request.url()).searchParams.get('operationName');
    if (fromUrl) return { operation: fromUrl };
    if (request.method() !== 'POST') return {};
    const body = request.postDataJSON() as { operationName?: unknown } | null;
    return typeof body?.operationName === 'string' ? { operation: body.operationName } : {};
  } catch {
    return {};
  }
}
