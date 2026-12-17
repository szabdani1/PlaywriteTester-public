// Where keyboard focus is and where Tab takes it. Shared by the Accessibility
// page's tab walk (in the daemon) and keyboard-only runs (in test workers), so
// both agree on what "went round the page" and "a keyboard trap" mean.
import type { Frame, Page } from 'playwright-core';

/**
 * Follows focus from the page into iframes. `inspect` runs in each frame on
 * the way down and says what its focused element is (null: nothing focused);
 * the result is the innermost one, with the ones above it.
 */
export async function followFocus<T extends { isFrame: boolean }>(
  page: Page,
  inspect: (frame: Frame) => Promise<T | null>,
): Promise<{ frame: Frame; info: T; above: T[] } | null> {
  let frame: Frame = page.mainFrame();
  const above: T[] = [];
  for (let depth = 0; depth < 5; depth++) {
    const info = await inspect(frame).catch(() => null);
    if (!info) return depth === 0 ? null : { frame: frame.parentFrame()!, info: above.pop()!, above };
    if (!info.isFrame) return { frame, info, above };
    const handle = await frame.evaluateHandle(() => document.activeElement);
    const child = await handle.asElement()?.contentFrame();
    await handle.dispose();
    if (!child) return { frame, info, above };
    above.push(info);
    frame = child;
  }
  return null;
}

/** Runs in the page: the focused element's place in the document, and a short name for messages. */
export function activeElement(): { isFrame: boolean; path: string; label: string } | null {
  const el = document.activeElement;
  if (!el || el === document.body || el === document.documentElement) return null;
  const path: string[] = [];
  for (let n: Element | null = el; n && n !== document.body; n = n.parentElement) {
    const parent: Element | null = n.parentElement;
    const same = parent ? Array.from(parent.children).filter((c) => c.tagName === n!.tagName) : [];
    path.unshift(`${n.tagName.toLowerCase()}${same.length > 1 ? `:nth-of-type(${same.indexOf(n) + 1})` : ''}`);
  }
  const field = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement ? el : null;
  const name = (el.getAttribute('aria-label') || field?.labels?.[0]?.innerText || (field ? '' : (el as HTMLElement).innerText) || el.getAttribute('placeholder') || el.getAttribute('name') || el.id || '')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, 40);
  const tag = el.tagName.toLowerCase();
  return { isFrame: tag === 'iframe' || tag === 'frame', path: path.join(' > '), label: name ? `${tag} “${name}”` : tag };
}

/** The focused element, inside frames too: a key that identifies it, and a name for messages. */
export async function focusedElement(page: Page): Promise<{ frame: Frame; key: string; label: string } | null> {
  const found = await followFocus(page, (frame) => frame.evaluate(activeElement));
  if (!found) return null;
  return {
    frame: found.frame,
    key: `${found.frame.url()}|${found.info.path}`,
    label: [...found.above, found.info].map((i) => i.label).join(' » '),
  };
}

/**
 * Makes the next Tab start where it does on a freshly loaded page: Chromium
 * otherwise continues from the element focused last, even after blur(). Focus
 * goes to a temporary element at the end of the page and Tab takes it past the
 * end; the next Tab starts at the beginning (tabindex > 0 first). Returns true
 * when focus already wrapped round onto the first element.
 */
export async function resetFocusStart(page: Page): Promise<boolean> {
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur?.();
    const t = document.createElement('span');
    t.tabIndex = 0;
    t.setAttribute('data-pwt-focus-reset', '');
    t.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;overflow:hidden;';
    document.body.append(t);
    t.focus({ preventScroll: true });
  });
  await page.keyboard.press('Tab');
  return page.evaluate(() => {
    document.querySelector('[data-pwt-focus-reset]')?.remove();
    const el = document.activeElement;
    return !!el && el !== document.body && el !== document.documentElement;
  });
}

/**
 * Where each Tab press took focus, compared with where it has been:
 *   new      somewhere it hasn't been yet
 *   outside  nothing on the page has focus (Tab went past the end, to the browser)
 *   round    back at the first stop: Tab went round the whole page
 *   stuck    still where it was: Tab doesn't move it on (a keyboard trap)
 *   loop     back at an earlier stop, not the first: it cycles in part of the page
 */
export type TabMove = 'new' | 'outside' | 'round' | 'stuck' | 'loop';

export class TabTrail {
  readonly keys: string[] = [];
  private last: string | null = null;

  /** `key` identifies where focus is now (focusedElement), null when nothing has focus. */
  next(key: string | null): TabMove {
    const previous = this.last;
    this.last = key;
    if (key === null) return 'outside';
    if (this.keys.length === 0) {
      this.keys.push(key);
      return 'new';
    }
    if (key === previous) return 'stuck';
    if (key === this.keys[0]) return 'round';
    if (this.keys.includes(key)) return 'loop';
    this.keys.push(key);
    return 'new';
  }

  indexOf(key: string): number {
    return this.keys.indexOf(key);
  }
}
