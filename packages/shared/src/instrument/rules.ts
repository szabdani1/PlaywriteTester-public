// Platform-independent rule matching. Every enforcer (Playwright routing today,
// a proxy for native Android later) uses this, so an override behaves the same
// everywhere.
import type { CompiledOverrides, CompiledRule, OverrideAction } from '../config.ts';

export interface RequestDescriptor {
  url: string;
  method: string;
  resourceType?: string;
  /** GraphQL operationName, when the request has one. */
  operation?: string;
}

export interface MatchedRule {
  rule: CompiledRule;
  label: string;
}

export interface RuleContext {
  /** Titles of the routine steps running now (rules with `match.step`). */
  steps?: string[];
  /** Counts a rule's matching calls: increments and returns the count (rules with `calls`). */
  count?: (label: string) => number;
}

const globCache = new Map<string, RegExp>();

/**
 * URL glob: `**` matches anything, `*` matches anything except "/".
 * Everything else, including "?", is literal (URLs are full of "?").
 */
export function globToRegExp(glob: string): RegExp {
  let re = globCache.get(glob);
  if (!re) {
    const source = glob
      .split('**')
      .map((part) =>
        part
          .split('*')
          .map((s) => s.replace(/[.+^${}()|[\]\\?]/g, '\\$&'))
          .join('[^/]*'),
      )
      .join('.*');
    re = new RegExp(`^${source}$`);
    globCache.set(glob, re);
  }
  return re;
}

export function findRule(overrides: CompiledOverrides | null, req: RequestDescriptor, ctx: RuleContext = {}): MatchedRule | undefined {
  if (!overrides) return undefined;
  const method = req.method.toUpperCase();
  for (const [index, rule] of overrides.rules.entries()) {
    const { url, path, methods, resourceTypes, step, operation } = rule.match;
    // CORS preflights are left alone unless explicitly targeted; failing them
    // turns every overridden response into an opaque CORS error.
    if (method === 'OPTIONS' && !methods?.includes('OPTIONS')) continue;
    if (methods && !methods.includes(method)) continue;
    if (resourceTypes && (!req.resourceType || !resourceTypes.includes(req.resourceType))) continue;
    if (!globToRegExp(url).test(req.url)) continue;
    if (path && !pathToRegExp(path).test(pathnameOf(req.url))) continue;
    if (operation && req.operation !== operation) continue;
    if (step && !(ctx.steps ?? []).some((t) => t.toLowerCase().includes(step.toLowerCase()))) continue;
    // Counted per rule (two rules can have the same label).
    const label = `${index + 1}: ${rule.label}`;
    if (rule.calls) {
      // Every matching call counts, also the ones outside the window.
      const n = ctx.count ? ctx.count(label) : 1;
      if (n < rule.calls.from || (rule.calls.to !== undefined && n > rule.calls.to)) continue;
    }
    return { rule, label };
  }
  return undefined;
}

const pathCache = new Map<string, RegExp>();

/** An endpoint path: `:name` = one segment, `*` = anything within a segment; a trailing "/" doesn't matter. */
function pathToRegExp(path: string): RegExp {
  let re = pathCache.get(path);
  if (!re) {
    const source = path
      .replace(/\/+$/, '')
      .split('/')
      .map((seg) =>
        seg.startsWith(':')
          ? '[^/]+'
          : seg
              .split('*')
              .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
              .join('[^/]*'),
      )
      .join('/');
    re = new RegExp(`^${source}/?$`);
    pathCache.set(path, re);
  }
  return re;
}

function pathnameOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

/** Serializes a fulfill body: strings as-is, everything else as JSON. */
export function encodeBody(action: Extract<OverrideAction, { type: 'fulfill' }>): { body: string; contentType: string } {
  if (typeof action.body === 'string') return { body: action.body, contentType: action.contentType ?? 'text/plain' };
  if (action.body === undefined) return { body: '', contentType: action.contentType ?? 'text/plain' };
  return { body: JSON.stringify(action.body), contentType: action.contentType ?? 'application/json' };
}
