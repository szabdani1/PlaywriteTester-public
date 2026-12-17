// What a page offers keyboard and screen reader users, checked: axe-core's
// WCAG 2.x A/AA rules, controls only a mouse can use, and the reading order
// (no level-1 heading, heading levels that skip, links with the same text
// going to different places). Runs check every screen with it; the
// Accessibility tab's inspector checks the screen it shows.
import type { Page } from 'playwright-core';
import { parseAriaSnapshot, readingFindings, wcagFromTags, type A11yAudit, type A11yFinding, type ReadingItem } from '../a11y.ts';
import type { Box } from '../protocol.ts';
import { runAxe } from './axe.ts';
import { internalCall } from './cdp.ts';

/** WCAG 2.x A and AA: best practices are left out (too opinionated to be a finding). */
const A11Y_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

const IMPACT_ORDER = { critical: 0, serious: 1, moderate: 2, minor: 3 } as const;

/** The page as a screen reader reads it (Playwright's ARIA snapshot). */
export async function readingOrder(page: Page): Promise<ReadingItem[]> {
  return parseAriaSnapshot(await page.locator('body').ariaSnapshot({ timeout: 15_000 }));
}

/** Checks the page as it is now; kept out of a run's trace and Path. Elements have their place on the page (document coordinates). */
export async function auditPage(page: Page, opts: { maxNodes?: number } = {}): Promise<A11yAudit> {
  return internalCall(page, async () => {
    const result = await runAxe(page, { tags: A11Y_TAGS, maxNodes: opts.maxNodes ?? 25 });
    const findings: A11yFinding[] = result.violations.map((v) => ({
      id: v.id,
      source: 'axe',
      impact: v.impact ?? 'minor',
      wcag: wcagFromTags(v.tags),
      help: v.help,
      helpUrl: v.helpUrl,
      ...(v.count > v.nodes.length ? { more: v.count - v.nodes.length } : {}),
      nodes: v.nodes.map((n) => ({
        label: n.target.join(' » '),
        html: n.html,
        ...(n.failureSummary ? { summary: n.failureSummary } : {}),
        // A selector into the page itself (not into a frame or shadow root) can be shown.
        ...(n.target.length === 1 ? { css: n.target[0] } : {}),
      })),
    }));
    // Where the elements are: to draw them on the screen, now or in a run's pictures.
    const selectors = findings.flatMap((f) => f.nodes.flatMap((n) => (n.css ? [n.css] : [])));
    const boxes = await page.evaluate(boxesOf, selectors).catch(() => ({}) as Record<string, Box>);
    for (const f of findings) for (const n of f.nodes) if (n.css && boxes[n.css]) n.box = boxes[n.css];

    const pointerOnly = await page.evaluate(mouseOnly).catch(() => []);
    if (pointerOnly.length) {
      findings.push({
        id: 'mouse-only',
        source: 'pointer',
        impact: 'serious',
        wcag: ['2.1.1 Keyboard'],
        help: 'Looks clickable (pointer cursor) but can’t be reached with the keyboard: keyboard and screen reader users can’t use it.',
        nodes: pointerOnly,
      });
    }
    findings.push(...readingFindings(await readingOrder(page).catch(() => [])));
    findings.sort((a, b) => IMPACT_ORDER[a.impact] - IMPACT_ORDER[b.impact]);
    return { url: page.url(), findings, needsReview: result.incomplete, passed: result.passes, createdAt: Date.now() };
  });
}

// Runs in the page: each selector's first element, in document coordinates.
function boxesOf(selectors: string[]): Record<string, Box> {
  const out: Record<string, Box> = {};
  for (const s of selectors) {
    try {
      const el = document.querySelector(s);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (r.width || r.height) out[s] = { x: r.x + scrollX, y: r.y + scrollY, width: r.width, height: r.height };
    } catch {
      /* not a selector the page understands */
    }
  }
  return out;
}

// Runs in the page: elements with a pointer cursor nothing focusable is behind.
function mouseOnly(): { label: string; css: string; box: Box }[] {
  const reachable = 'a[href], button, input, select, textarea, summary, label, iframe, [tabindex]:not([tabindex="-1"]), [contenteditable=""], [contenteditable="true"]';
  const out: { label: string; css: string; box: Box }[] = [];
  for (const el of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
    const cs = getComputedStyle(el);
    if (cs.cursor !== 'pointer' || cs.visibility === 'hidden') continue;
    // The cursor is inherited: only the outermost element of a clickable area counts.
    const parent = el.parentElement;
    if (parent && getComputedStyle(parent).cursor === 'pointer') continue;
    if (el.closest(reachable) || el.querySelector(reachable)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) continue;
    const path: string[] = [];
    for (let n: Element | null = el; n && n !== document.body; n = n.parentElement) {
      const p: Element | null = n.parentElement;
      const same = p ? Array.from(p.children).filter((c) => c.tagName === n!.tagName) : [];
      path.unshift(`${n.tagName.toLowerCase()}${same.length > 1 ? `:nth-of-type(${same.indexOf(n) + 1})` : ''}`);
    }
    const text = (el.innerText || el.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 60);
    out.push({ label: `${el.tagName.toLowerCase()}${text ? ` “${text}”` : ''}`, css: `body > ${path.join(' > ')}`, box: { x: r.x + scrollX, y: r.y + scrollY, width: r.width, height: r.height } });
    if (out.length >= 25) break;
  }
  return out;
}
