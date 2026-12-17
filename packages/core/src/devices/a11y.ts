// What a keyboard or screen reader user gets from a live page (the
// Accessibility tab's inspector; the reading order and the audit are in
// @pwt/shared/instrument, shared with runs).
//
//   focusInfo   the focused element (inside frames too) and what is announced
//   tabWalk     presses Tab through the page: every stop, in order, with problems
//   press       a key (Tab, Shift+Tab…), then where focus went
//   locate      an element scrolled into view, and where it is
//
// Names and roles come from Playwright's ARIA snapshot (its accessible-name
// computation, like the browser's); states it leaves out (required, invalid,
// collapsed, description) are read from the element.
import {
  announce,
  parseAriaSnapshot,
  type A11yElement,
  type A11yFocus,
  type Box,
  type TabStop,
  type TabWalk,
} from '@pwt/shared';
import { buildLocator, followFocus, resetFocusStart, TabTrail } from '@pwt/shared/instrument';
import type { Frame, Page } from 'playwright';

const MAX_STOPS = 150;

/** What the page tells about its active element (runs in the page). */
interface Active {
  tag: string;
  tabIndex: number;
  isFrame: boolean;
  box: Box;
  visible: boolean;
  /** Looks of the element (and its parent): compared with how it looks without focus. */
  look: string;
  required: boolean;
  invalid: boolean;
  expanded: string | null;
  description: string;
  path: string;
  scroll: { x: number; y: number };
  borders: { left: number; top: number };
}

/**
 * Runs in the page (self-contained: it's serialized).
 *   'active'    the focused element (remember: keep it, to compare its look later)
 *   'previous'  how the element remembered before looks now that focus left it
 *
 * The look only has what shows on screen: outline details only when an outline
 * is drawn, border colors only where there is a border (Chromium shifts the
 * outline-offset of a focused link even when its outline is off).
 */
function probe(arg: { mode: 'active' | 'previous'; remember: boolean }): Active | string | null {
  const look = (node: Element | null): string => {
    if (!node) return '';
    const s = getComputedStyle(node);
    const outline = s.outlineStyle === 'none' || parseFloat(s.outlineWidth) === 0 ? 'none' : `${s.outlineStyle} ${s.outlineWidth} ${s.outlineColor} ${s.outlineOffset}`;
    const border = (['Top', 'Right', 'Bottom', 'Left'] as const)
      .map((side) => {
        const width = s.getPropertyValue(`border-${side.toLowerCase()}-width`);
        const style = s.getPropertyValue(`border-${side.toLowerCase()}-style`);
        return parseFloat(width) === 0 || style === 'none' ? '-' : `${width} ${style} ${s.getPropertyValue(`border-${side.toLowerCase()}-color`)}`;
      })
      .join(',');
    return [outline, border, s.boxShadow, s.backgroundColor, s.color, s.textDecorationLine, s.textDecorationColor, s.transform, s.filter, s.opacity].join('|');
  };
  const store = window as unknown as { __pwtA11yPrev?: Element };
  if (arg.mode === 'previous') {
    const prev = store.__pwtA11yPrev;
    if (!prev || !prev.isConnected || prev === document.activeElement) return null;
    return `${look(prev)}#${look(prev.parentElement)}`;
  }
  const el = document.activeElement as HTMLElement | null;
  if (!el || el === document.body || el === document.documentElement) return null;
  const r = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  const visible =
    r.width > 1 && r.height > 1 && cs.visibility !== 'hidden' && Number(cs.opacity) > 0.05 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
  const ids = (el.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
  const described = ids.map((id) => document.getElementById(id)?.textContent?.trim()).filter(Boolean).join(' ');
  // Its place in the document, as activeElement() in packages/shared/src/instrument/focus.ts
  // computes it (code that runs in the page can't share helpers).
  const path: string[] = [];
  for (let n: Element | null = el; n && n !== document.body; n = n.parentElement) {
    const parent: Element | null = n.parentElement;
    const same = parent ? Array.from(parent.children).filter((c) => c.tagName === n!.tagName) : [];
    path.unshift(`${n.tagName.toLowerCase()}${same.length > 1 ? `:nth-of-type(${same.indexOf(n) + 1})` : ''}`);
  }
  if (arg.remember) store.__pwtA11yPrev = el;
  return {
    tag: el.tagName.toLowerCase(),
    tabIndex: el.tabIndex,
    isFrame: el.tagName === 'IFRAME' || el.tagName === 'FRAME',
    box: { x: r.x, y: r.y, width: r.width, height: r.height },
    visible,
    look: `${look(el)}#${look(el.parentElement)}`,
    required: (el as HTMLInputElement).required === true || el.getAttribute('aria-required') === 'true',
    invalid: el.getAttribute('aria-invalid') === 'true',
    expanded: el.getAttribute('aria-expanded'),
    description: described || (el.getAttribute('title') ?? ''),
    path: path.join(' > '),
    scroll: { x: scrollX, y: scrollY },
    borders: { left: el.clientLeft, top: el.clientTop },
  };
}

interface Located {
  frame: Frame;
  active: Active;
  /** Where the frame's viewport is, in the top page's viewport. */
  offset: { x: number; y: number };
  inFrame: boolean;
}

/** The focused element, following focus into iframes. */
async function locateFocus(page: Page, remember: boolean): Promise<Located | null> {
  const found = await followFocus(page, (frame) => frame.evaluate(probe, { mode: 'active' as const, remember }) as Promise<Active | null>);
  if (!found) return null;
  // Frames add their position (and border) to the element's.
  const offset = found.above.reduce((o, f) => ({ x: o.x + f.box.x + f.borders.left, y: o.y + f.box.y + f.borders.top }), { x: 0, y: 0 });
  return { frame: found.frame, active: found.info, offset, inFrame: found.above.length > 0 };
}

/** Role, name and states of the focused element in its frame. */
async function describeFocused(located: Located): Promise<A11yElement> {
  const { frame, active } = located;
  let role = 'generic';
  let name = '';
  let level: number | undefined;
  let value: string | undefined;
  const states: string[] = [];
  try {
    const item = parseAriaSnapshot(await frame.locator(':focus').first().ariaSnapshot({ timeout: 2000 }))[0];
    if (item) {
      // A focusable element without a role shows up as its text.
      role = item.role === 'text' || item.role === 'paragraph' ? 'generic' : item.role;
      name = item.name;
      level = item.level;
      value = item.value;
      states.push(...item.states);
    }
  } catch {
    /* focus moved on meanwhile */
  }
  if (active.expanded === 'false' && !states.includes('collapsed')) states.push('collapsed');
  if (active.expanded === 'true' && !states.includes('expanded')) states.push('expanded');
  if (active.required) states.push('required');
  if (active.invalid) states.push('invalid entry');
  return { role, name, states, ...(level !== undefined ? { level } : {}), ...(value !== undefined ? { value } : {}), ...(active.description ? { description: active.description } : {}) };
}

/** Viewport box in the top page (frames add their position). */
function viewportBox(l: Located): Box {
  return { x: l.active.box.x + l.offset.x, y: l.active.box.y + l.offset.y, width: l.active.box.width, height: l.active.box.height };
}

async function topScroll(page: Page): Promise<{ x: number; y: number }> {
  return page.evaluate(() => ({ x: scrollX, y: scrollY })).catch(() => ({ x: 0, y: 0 }));
}

export async function focusInfo(page: Page): Promise<A11yFocus> {
  const located = await locateFocus(page, false);
  const scroll = await topScroll(page);
  const base = { scroll, url: page.url(), title: await page.title().catch(() => '') };
  if (!located) return { ...base, focused: null };
  const element = await describeFocused(located);
  return { ...base, focused: { ...element, tag: located.active.tag, box: viewportBox(located), announcement: announce(element), ...(located.inFrame ? { inFrame: true } : {}) } };
}

const NATIVE = new Set(['a', 'button', 'input', 'select', 'textarea', 'summary', 'iframe', 'details', 'audio', 'video']);

/**
 * Presses Tab from the top of the page until focus comes back around, leaves
 * the page, or gets stuck. The page is scrolled back and focus released after.
 */
export async function tabWalk(page: Page, max = MAX_STOPS): Promise<TabWalk> {
  const start = await topScroll(page);
  for (const frame of page.frames()) {
    await frame.evaluate(() => void ((window as unknown as { __pwtA11yPrev?: Element }).__pwtA11yPrev = undefined)).catch(() => {});
  }
  const wrapped = await resetFocusStart(page);
  const stops: TabStop[] = [];
  const trail = new TabTrail();
  let previous: { stop: TabStop; frame: Frame; look: string } | undefined;
  let complete = false;
  let trapAt: number | undefined;

  for (let i = 0; i < max; i++) {
    if (!(i === 0 && wrapped)) await page.keyboard.press('Tab');
    // The element before: does it look different now that focus left it?
    if (previous) {
      const unfocused = (await previous.frame.evaluate(probe, { mode: 'previous' as const, remember: false }).catch(() => null)) as string | null;
      if (unfocused !== null && unfocused === previous.look && !previous.stop.issues.includes('no-focus-indicator')) {
        previous.stop.issues.push('no-focus-indicator');
      }
    }
    const located = await locateFocus(page, true);
    const key = located ? `${located.frame.url()}|${located.active.path}` : null;
    const move = trail.next(key);
    // Tab left the page (to the browser), or came back to the start: the end of the order.
    if (move === 'outside' || move === 'round') {
      complete = true;
      break;
    }
    if (move === 'stuck' || move === 'loop') {
      // Tab didn't move on, or went round a loop that isn't the whole page.
      const at = trail.indexOf(key!);
      trapAt = at;
      if (!stops[at]!.issues.includes('trap')) stops[at]!.issues.push('trap');
      break;
    }
    if (!located) break;
    const element = await describeFocused(located);
    const scroll = await topScroll(page);
    const box = viewportBox(located);
    const stop: TabStop = {
      ...element,
      index: stops.length + 1,
      tag: located.active.tag,
      announcement: announce(element),
      box: { ...box, x: box.x + scroll.x, y: box.y + scroll.y },
      tabIndex: located.active.tabIndex,
      inFrame: located.inFrame,
      issues: [],
      ...(located.inFrame ? {} : { css: `body > ${located.active.path}` }),
    };
    if (!located.active.visible) stop.issues.push('not-visible');
    if (stop.tabIndex > 0) stop.issues.push('positive-tabindex');
    const roleless = stop.role === 'generic' && !NATIVE.has(stop.tag);
    if (roleless) stop.issues.push('generic-role');
    else if (!stop.name.trim()) stop.issues.push('no-name');
    stops.push(stop);
    previous = { stop, frame: located.frame, look: located.active.look };
  }

  // Leave the page as it was: nothing focused, the next Tab starts at the top, scrolled back.
  if (await resetFocusStart(page).catch(() => false)) await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.()).catch(() => {});
  await page.evaluate((s) => scrollTo(s.x, s.y), start).catch(() => {});
  return {
    url: page.url(),
    stops,
    complete,
    ...(trapAt !== undefined ? { trapAt } : {}),
    truncated: !complete && trapAt === undefined && stops.length >= max,
    createdAt: Date.now(),
  };
}

/** Presses a key in the page and reports where focus went. */
export async function press(page: Page, key: string): Promise<A11yFocus> {
  await page.keyboard.press(key);
  return focusInfo(page);
}

/** Scrolls an element into view and returns its box (viewport) and the page scroll. */
export async function locate(page: Page, target: { locator?: string; css?: string }): Promise<{ box: Box; scroll: { x: number; y: number } } | null> {
  const locator = target.locator ? buildLocator(page, target.locator) : target.css ? page.locator(target.css) : null;
  if (!locator) return null;
  const el = locator.first();
  try {
    await el.scrollIntoViewIfNeeded({ timeout: 3000 });
    const box = await el.boundingBox({ timeout: 2000 });
    if (!box) return null;
    return { box, scroll: await topScroll(page) };
  } catch {
    return null;
  }
}
