// What the recorder records: the element at a point (or with focus), across
// iframes, and a resilient locator for it (Playwright's own generator, then
// scoped to its card or row when position is all that tells repeated elements
// apart).
import { buildLocator } from '@pwt/shared/instrument';
import type { Frame, Page } from 'playwright';

/** Marks the element being recorded while its locator is built. */
export const MARK = 'data-pwt-rec';
const FRAME_MARK = 'data-pwt-frame';
const DRAG_MARK = 'data-pwt-drag';
const FRAME_HOP = '.contentFrame().';

export interface Inspected {
  target: string;
  /** Locator of the draggable element the press started on, when that's not the target itself. */
  dragTarget?: string;
  tag: string;
  type: string;
  clickable: boolean;
  editable: boolean;
  checkable: false | 'checkbox' | 'radio';
  checked: boolean;
  draggable: boolean;
  /** Inside a small absolutely/fixed positioned panel (dropdowns, flyouts): maybe a hover menu. */
  floating: boolean;
  text: string;
  value?: string;
  options?: { value: string; label: string; selected: boolean }[];
  count: number;
  /** Page coordinates of the element's bottom-center, for popups. */
  x: number;
  y: number;
}

/** A point resolved to the innermost frame under it. */
export interface Hit {
  frame: Frame;
  x: number;
  y: number;
  /** Offset of the frame's viewport in page coordinates. */
  ox: number;
  oy: number;
}

/** Resolves a page point to the innermost frame under it (descending into iframes). */
export async function frameAt(page: Page, x: number, y: number): Promise<Hit> {
  let frame = page.mainFrame();
  let hit: Hit = { frame, x, y, ox: 0, oy: 0 };
  for (let depth = 0; depth < 5; depth++) {
    const handle = await frame.evaluateHandle(({ x, y }) => document.elementFromPoint(x, y), { x: hit.x, y: hit.y });
    const el = handle.asElement();
    const child = el ? await el.contentFrame() : null;
    if (!el || !child) {
      await handle.dispose();
      break;
    }
    const offset = await el.evaluate((iframe) => {
      const r = iframe.getBoundingClientRect();
      const cs = getComputedStyle(iframe);
      return {
        left: r.left + parseFloat(cs.borderLeftWidth) + parseFloat(cs.paddingLeft),
        top: r.top + parseFloat(cs.borderTopWidth) + parseFloat(cs.paddingTop),
      };
    });
    await handle.dispose();
    frame = child;
    hit = { frame, x: hit.x - offset.left, y: hit.y - offset.top, ox: hit.ox + offset.left, oy: hit.oy + offset.top };
  }
  return hit;
}

/** The innermost frame that has keyboard focus. */
export async function focusedFrame(page: Page): Promise<Frame> {
  let frame = page.mainFrame();
  for (let depth = 0; depth < 5; depth++) {
    const handle = await frame.evaluateHandle(() => document.activeElement).catch(() => null);
    const el = handle?.asElement();
    const child = el ? await el.contentFrame().catch(() => null) : null;
    await handle?.dispose().catch(() => {});
    if (!child) break;
    frame = child;
  }
  return frame;
}

/** Inspects the element at a point (resolving to its clickable/labelled control) and builds its locator. */
export async function inspect(page: Page, hit: Hit, opts: { drop?: boolean } = {}): Promise<Inspected | null> {
  const info = await hit.frame.evaluate(
    ({ x, y, mark, dragMark, drop }) => {
      const under = document.elementFromPoint(x, y) as HTMLElement | null;
      if (!under) return null;
      document.querySelectorAll(`[${mark}], [${dragMark}]`).forEach((m) => {
        m.removeAttribute(mark);
        m.removeAttribute(dragMark);
      });
      let el: HTMLElement = under;
      if (drop) {
        // A drop goes to the zone, not to whatever item happens to be under the pointer.
        el =
          under.closest<HTMLElement>(
            '[dropzone], [data-drop], [role=region], [role=list], [role=listbox], [role=grid], [aria-label], [aria-labelledby], section, ul, ol',
          ) ?? under;
      } else {
        const interactive = under.closest<HTMLElement>(
          'button, a[href], input, select, textarea, label, summary, [role=button], [role=link], [role=checkbox], [role=radio], [role=tab], [role=menuitem], [role=option], [role=switch], [contenteditable=""], [contenteditable="true"]',
        );
        if (interactive) el = interactive;
        if (el instanceof HTMLLabelElement && el.control) el = el.control as HTMLElement;
      }
      el.setAttribute(mark, '');

      const style = getComputedStyle(el);
      const draggableEl = under.closest<HTMLElement>('[draggable="true"]');
      const draggable = !!draggableEl || style.cursor === 'grab' || style.cursor === 'move';
      if (draggableEl && draggableEl !== el) draggableEl.setAttribute(dragMark, '');

      let floating = false;
      for (let p: HTMLElement | null = el, i = 0; p && p !== document.body && i < 10; p = p.parentElement, i++) {
        const pos = getComputedStyle(p).position;
        if ((pos === 'absolute' || pos === 'fixed') && p.getBoundingClientRect().width < window.innerWidth * 0.9) {
          floating = true;
          break;
        }
      }

      const input = el as HTMLInputElement;
      const tag = el.tagName.toLowerCase();
      const type = (input.type ?? '').toLowerCase();
      const editable =
        tag === 'textarea' ||
        (tag === 'input' && !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'range', 'color'].includes(type)) ||
        el.isContentEditable;
      const clickable =
        !!under.closest('button, a[href], input, select, textarea, label, summary, [role], [tabindex], [onclick]') ||
        style.cursor === 'pointer';
      const r = el.getBoundingClientRect();
      return {
        tag,
        type,
        clickable,
        editable,
        draggable,
        dragOther: !!draggableEl && draggableEl !== el,
        floating,
        checkable: tag === 'input' && (type === 'checkbox' || type === 'radio') ? (type as 'checkbox' | 'radio') : (false as const),
        checked: !!input.checked,
        text: (el.innerText ?? '').trim().replace(/\s+/g, ' ').slice(0, 120),
        value: tag === 'input' || tag === 'textarea' || tag === 'select' ? input.value : undefined,
        options:
          tag === 'select'
            ? Array.from((el as HTMLSelectElement).options).map((o) => ({ value: o.value, label: o.label || o.text, selected: o.selected }))
            : undefined,
        x: r.left + r.width / 2,
        y: r.bottom,
      };
    },
    { x: hit.x, y: hit.y, mark: MARK, dragMark: DRAG_MARK, drop: !!opts.drop },
  );
  if (!info) return null;
  const target = await locatorForAttr(page, hit.frame, MARK);
  if (!target) return null;
  const dragTarget = info.dragOther ? ((await locatorForAttr(page, hit.frame, DRAG_MARK)) ?? undefined) : undefined;
  const count = await buildLocator(page, target).count().catch(() => 1);
  const { dragOther: _, ...rest } = info;
  return { ...rest, target, dragTarget, count, x: info.x + hit.ox, y: info.y + hit.oy };
}

/**
 * Locator code for the element carrying `attr` in `frame` (prefixed with the
 * iframe chain from the page); removes the attribute. When Playwright can only
 * tell repeated elements apart by position (.nth/.first), scope to the
 * surrounding card/row by its title instead, which survives reordering and layouts.
 */
export async function locatorForAttr(page: Page, frame: Frame, attr: string): Promise<string | null> {
  const marked = frame.locator(`[${attr}]`);
  try {
    // normalize() already writes the iframe chain ("locator('iframe…').contentFrame().…");
    // split it off so scoping applies to the element part only.
    const full = (await marked.normalize()).toString();
    const cut = full.lastIndexOf(FRAME_HOP);
    let prefix = cut >= 0 ? full.slice(0, cut + FRAME_HOP.length) : '';
    const inner = cut >= 0 ? full.slice(cut + FRAME_HOP.length) : full;
    if (!prefix && frame !== page.mainFrame()) prefix = await framePrefix(frame);
    if (!/\.(first|last|nth)\(/.test(inner)) return prefix + inner;
    return (await scoped(page, frame, attr, prefix, inner)) ?? prefix + inner;
  } catch {
    return null;
  } finally {
    await marked.evaluateAll((els, a) => els.forEach((e) => e.removeAttribute(a)), attr).catch(() => {});
  }
}

/** "locator('iframe[title=…]').contentFrame()." for each iframe between the page and `frame`. */
async function framePrefix(frame: Frame): Promise<string> {
  let prefix = '';
  for (let f: Frame | null = frame; f && f.parentFrame(); f = f.parentFrame()) {
    const parent = f.parentFrame()!;
    const iframe = await f.frameElement();
    await iframe.evaluate((e, mark) => (e as Element).setAttribute(mark, ''), FRAME_MARK);
    const marked = parent.locator(`[${FRAME_MARK}]`);
    try {
      prefix = `${(await marked.normalize()).toString()}.contentFrame().${prefix}`;
    } finally {
      await iframe.evaluate((e, mark) => (e as Element).removeAttribute(mark), FRAME_MARK).catch(() => {});
      await iframe.dispose();
    }
  }
  return prefix;
}

async function scoped(page: Page, frame: Frame, attr: string, prefix: string, normalized: string): Promise<string | null> {
  const inner = normalized.replace(/\.(first|last)\(\)$|\.nth\(\d+\)$/, '');
  const containers = await frame.locator(`[${attr}]`).evaluate((el) => {
    const out: { role: string; text: string }[] = [];
    const roles: Record<string, string> = { LI: 'listitem', TR: 'row', ARTICLE: 'article', FIELDSET: 'group', DIALOG: 'dialog' };
    for (let p = el.parentElement; p && p !== document.body && out.length < 4; p = p.parentElement) {
      const role = p.getAttribute('role') ?? roles[p.tagName];
      if (!role) continue;
      // The container's title: a heading if there is one, else the first non-empty label-ish element.
      let text = '';
      for (const selector of ['h1, h2, h3, h4, h5, h6', 'legend, caption, th', 'strong, b', 'a, label']) {
        for (const candidate of Array.from(p.querySelectorAll(selector))) {
          text = (candidate.textContent ?? '').trim().replace(/\s+/g, ' ');
          if (text) break;
        }
        if (text) break;
      }
      if (text && text.length <= 60) out.push({ role, text });
    }
    return out;
  });
  for (const { role, text } of containers) {
    const code = `${prefix}getByRole('${role}').filter({ hasText: ${quote(text)} }).${inner}`;
    try {
      const candidate = buildLocator(page, code);
      if ((await candidate.count()) !== 1) continue;
      if (await candidate.evaluate((e, a) => e.hasAttribute(a), attr)) return code;
    } catch {
      /* try the next container */
    }
  }
  return null;
}

function quote(s: string): string {
  return `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}
