// axe-core in a page: loaded once per document, then run. Used by the
// findings every run collects and by the Accessibility page's audit.
import { createRequire } from 'node:module';
import type { Page } from 'playwright-core';

const require = createRequire(import.meta.url);

export interface AxeViolation {
  id: string;
  impact: 'minor' | 'moderate' | 'serious' | 'critical' | null;
  tags: string[];
  help: string;
  helpUrl: string;
  /** How many elements break the rule (nodes has at most maxNodes of them). */
  count: number;
  nodes: { target: string[]; html: string; failureSummary?: string }[];
}

export interface AxeSummary {
  violations: AxeViolation[];
  /** Rules axe couldn't decide (a person has to look). */
  incomplete: number;
  passes: number;
}

let source: string | undefined;

/**
 * Runs axe on the page's document. `tags` limits it to those rule tags (e.g.
 * wcag2a); `maxNodes` caps the elements kept per rule.
 */
export async function runAxe(page: Page, opts: { tags?: string[]; maxNodes?: number } = {}): Promise<AxeSummary> {
  const present = await page.evaluate('typeof window.axe === "object" && typeof window.axe.run === "function"').catch(() => false);
  if (!present) {
    source ??= (require('axe-core') as { source: string }).source;
    await page.evaluate(source);
  }
  const options = { resultTypes: ['violations'], ...(opts.tags ? { runOnly: { type: 'tag', values: opts.tags } } : {}) };
  const max = opts.maxNodes ?? 25;
  const json = (await page.evaluate(`window.axe.run(document, ${JSON.stringify(options)}).then((r) => JSON.stringify({
    violations: r.violations.map((v) => ({ id: v.id, impact: v.impact, tags: v.tags, help: v.help, helpUrl: v.helpUrl, count: v.nodes.length,
      nodes: v.nodes.slice(0, ${max}).map((n) => ({ target: [].concat(n.target).map(String), html: (n.html || '').slice(0, 300), failureSummary: n.failureSummary })) })),
    incomplete: r.incomplete.length, passes: r.passes.length }))`)) as string;
  return JSON.parse(json) as AxeSummary;
}
