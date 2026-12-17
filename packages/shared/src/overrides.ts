// A variant's changes as the rules enforcers apply: each request answered with
// what was written, or not at all. No Node APIs: the UI uses this too.
import type { CompiledOverrides, InlineResponse, NoAnswer, OverrideAction, VariantChange } from './config.ts';
import { parseEndpointKey } from './endpoints.ts';

/** What each way of not answering does to a request. */
export const NO_ANSWER_INFO: Record<NoAnswer, { label: string; hint: string; ms?: number; action: (ms?: number) => OverrideAction }> = {
  unreachable: { label: 'Server unreachable', hint: 'the connection is refused: the server is down', action: () => ({ type: 'abort', error: 'connectionrefused' }) },
  cut: { label: 'Connection cut', hint: 'the network drops in the middle of the request', action: () => ({ type: 'abort', error: 'connectionreset' }) },
  timeout: { label: 'Timeout', hint: 'the request hangs, then fails', ms: 15_000, action: (ms) => ({ type: 'timeout', ms: ms ?? 15_000 }) },
  lost: { label: 'Answer lost', hint: 'the server gets it and does its work; the answer never arrives', action: (ms) => ({ type: 'lost', ms: ms ?? 0 }) },
  slow: { label: 'Slow', hint: 'the real answer, late', ms: 5_000, action: (ms) => ({ type: 'delay', ms: ms ?? 5_000 }) },
};

/** API calls: the requests a step makes, and a variant can change. */
export const API_RESOURCE_TYPES = ['fetch', 'xhr', 'eventsource'];

/**
 * Requests answering otherwise, as one set of rules. With `step`, only from the
 * routine step whose title contains it (a run), else from now on (a live browser).
 */
export function changeOverrides(o: { id: string; name: string; changes: VariantChange[]; step?: string }): CompiledOverrides {
  return {
    id: o.id,
    name: o.name,
    rules: o.changes.map((c) => {
      const { method, host, path } = parseEndpointKey(c.request);
      return {
        label: `${c.request} → ${changeLabel(c)}`,
        match: { url: host ? `*://${host}/**` : '**', path, methods: [method], ...(o.step ? { step: o.step } : {}) },
        action: typeof c.respond === 'string' ? NO_ANSWER_INFO[c.respond].action(c.ms) : written(c.respond),
      };
    }),
  };
}

/** A change in words: "Server unreachable", "Timeout (15 s)", "401 · {"error":"Sign in first."}", "200 · empty". */
export function changeLabel(c: Pick<VariantChange, 'respond' | 'ms'>): string {
  if (typeof c.respond === 'string') {
    const info = NO_ANSWER_INFO[c.respond];
    const ms = c.ms ?? info?.ms;
    return `${info?.label ?? c.respond}${ms && c.respond !== 'unreachable' && c.respond !== 'cut' ? ` (${ms / 1000} s)` : ''}`;
  }
  const body = c.respond.body === undefined || c.respond.body === '' ? 'empty' : typeof c.respond.body === 'string' ? c.respond.body : JSON.stringify(c.respond.body);
  return `${c.respond.status} · ${body.length > 60 ? `${body.slice(0, 59)}…` : body}`;
}

function written(r: InlineResponse): OverrideAction {
  return {
    type: 'fulfill',
    status: r.status,
    ...(r.body !== undefined ? { body: r.body } : {}),
    ...(r.contentType ? { contentType: r.contentType } : {}),
    ...(r.headers ? { headers: r.headers } : {}),
    ...(r.delayMs ? { delayMs: r.delayMs } : {}),
  };
}
