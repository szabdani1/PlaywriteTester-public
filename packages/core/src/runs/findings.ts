// Which of what a run collected (page errors, console errors, failed requests,
// what touch users can't do) count, and how much: the tester's levels
// (TESTER_INVARIANTS), then a test plan's own.
import { TESTER_INVARIANTS, type InvariantFinding, type InvariantsConfig } from '@pwt/shared';
import { matchesUrl } from '../config/glob.ts';

type RawFinding = Omit<InvariantFinding, 'level'>;

const LEVEL_KEY: Record<InvariantFinding['kind'], 'pageErrors' | 'consoleErrors' | 'failedRequests' | 'clientErrors' | 'touch'> = {
  pageError: 'pageErrors',
  consoleError: 'consoleErrors',
  failedRequest: 'failedRequests',
  clientError: 'clientErrors',
  touch: 'touch',
};

/** The tester's levels, then the test plan's. */
export function effectiveInvariants(override?: Partial<InvariantsConfig>): InvariantsConfig {
  return {
    ...TESTER_INVARIANTS,
    ...override,
    ignoreConsole: [...TESTER_INVARIANTS.ignoreConsole, ...(override?.ignoreConsole ?? [])],
    ignoreRequests: [...TESTER_INVARIANTS.ignoreRequests, ...(override?.ignoreRequests ?? [])],
  };
}

/** Applies levels and ignore lists to what a test collected; `off` and ignored findings are dropped. */
export function classifyFindings(raw: RawFinding[], config: InvariantsConfig, redact: (text: string) => string = (t) => t): InvariantFinding[] {
  const consoleIgnores = config.ignoreConsole.flatMap((re) => {
    try {
      return [new RegExp(re, 'i')];
    } catch {
      return []; // reported as a config issue
    }
  });
  const out: InvariantFinding[] = [];
  for (const f of raw) {
    const level = config[LEVEL_KEY[f.kind]];
    if (!level || level === 'off') continue;
    if ((f.kind === 'consoleError' || f.kind === 'pageError') && consoleIgnores.some((re) => re.test(f.message))) continue;
    if ((f.kind === 'failedRequest' || f.kind === 'clientError') && matchesUrl(requestUrl(f.message), config.ignoreRequests)) continue;
    out.push({ ...f, message: redact(f.message), ...(f.detail ? { detail: redact(f.detail) } : {}), level });
  }
  // Failures first, then by kind.
  return out.sort((a, b) => (a.level === b.level ? 0 : a.level === 'fail' ? -1 : 1));
}

/** "500 Internal Server Error: GET http://…/api/cart" → the URL. */
function requestUrl(message: string): string {
  return message.split(' ').at(-1) ?? message;
}
