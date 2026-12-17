// What breaks on small screens, checked in the page as it is now: the page
// scrolling sideways, text cut off, controls overlapping or too small to tap,
// and with the on-screen keyboard open, the field being typed in or a fixed
// bar ending up under it. Notes, like accessibility (runs never fail for them).
import type { Page } from 'playwright-core';
import type { A11yFinding } from '../a11y.ts';
import type { Box } from '../protocol.ts';
import { internalCall } from './cdp.ts';

/** Android's minimum comfortable tap target (dp; CSS pixels on a phone). */
const MIN_TARGET = 48;
/** The keyboard takes at least this much of the height when it's open (CSS px). */
const KEYBOARD_MIN = 120;

type Raw = { id: string; label: string; css: string; box: Box; detail?: string };

const RULES: Record<string, Omit<A11yFinding, 'id' | 'nodes'>> = {
  'sideways-scroll': { source: 'layout', impact: 'serious', wcag: ['1.4.10 Reflow'], help: 'The page is wider than the screen: it scrolls sideways (something sticks out on the right).' },
  'typing-hidden': { source: 'layout', impact: 'serious', wcag: ['2.4.11 Focus Not Obscured (Minimum)'], help: 'The field being typed in is out of sight: under the keyboard or off the screen.' },
  'under-keyboard': { source: 'layout', impact: 'moderate', wcag: [], help: 'A fixed or sticky bar (a Send button, a footer) is under the on-screen keyboard while typing.' },
  'cut-off': { source: 'layout', impact: 'moderate', wcag: ['1.4.4 Resize Text'], help: 'Text is cut off: it doesn’t fit its box (often with a larger font size or a narrow screen).' },
  overlap: { source: 'layout', impact: 'moderate', wcag: [], help: 'Controls overlap: tapping one may hit the other.' },
  'small-target': { source: 'layout', impact: 'minor', wcag: ['2.5.8 Target Size (Minimum)'], help: `Too small to tap comfortably (under ${MIN_TARGET}×${MIN_TARGET} on a touch screen).` },
};

/** The page's layout problems as findings (document coordinates). `touch`: small tap targets count. */
export async function layoutCheck(page: Page, opts: { touch: boolean }): Promise<A11yFinding[]> {
  const raw = await internalCall(page, () => page.evaluate(inPage, { minTarget: MIN_TARGET, keyboardMin: KEYBOARD_MIN, touch: opts.touch })).catch(() => [] as Raw[]);
  const byRule = new Map<string, A11yFinding>();
  for (const r of raw) {
    const f = byRule.get(r.id) ?? { id: r.id, ...RULES[r.id]!, nodes: [] };
    if (f.nodes.length < 10) f.nodes.push({ label: r.label, css: r.css, box: r.box, ...(r.detail ? { summary: r.detail } : {}) });
    else f.more = (f.more ?? 0) + 1;
    byRule.set(r.id, f);
  }
  return [...byRule.values()];
}

// Runs in the page (self-contained: it's serialized).
function inPage(o: { minTarget: number; keyboardMin: number; touch: boolean }): Raw[] {
  const out: Raw[] = [];
  const vv = window.visualViewport;
  const pathOf = (el: Element): string => {
    const parts: string[] = [];
    for (let n: Element | null = el; n && n !== document.body; n = n.parentElement) {
      if (n.id) {
        parts.unshift(`#${CSS.escape(n.id)}`);
        return parts.join(' > ');
      }
      const p: Element | null = n.parentElement;
      const same = p ? Array.from(p.children).filter((c) => c.tagName === n!.tagName) : [];
      parts.unshift(`${n.tagName.toLowerCase()}${same.length > 1 ? `:nth-of-type(${same.indexOf(n) + 1})` : ''}`);
    }
    return `body > ${parts.join(' > ')}`;
  };
  const labelOf = (el: Element) => {
    const text = ((el as HTMLElement).innerText || el.getAttribute('aria-label') || (el as HTMLInputElement).placeholder || '').trim().replace(/\s+/g, ' ').slice(0, 50);
    return `${el.tagName.toLowerCase()}${text ? ` “${text}”` : ''}`;
  };
  const docBox = (r: DOMRect): Box => ({ x: r.x + scrollX, y: r.y + scrollY, width: r.width, height: r.height });
  const add = (id: string, el: Element, detail?: string) => out.push({ id, label: labelOf(el), css: pathOf(el), box: docBox(el.getBoundingClientRect()), ...(detail ? { detail } : {}) });
  const shown = (el: Element) => {
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return cs.visibility !== 'hidden' && cs.display !== 'none' && r.width > 0 && r.height > 0;
  };

  // Sideways: the widest things sticking out past the screen's right edge.
  const width = document.documentElement.clientWidth;
  if (document.documentElement.scrollWidth > width + 1) {
    const wide = Array.from(document.querySelectorAll('body *'))
      .filter((el) => shown(el) && el.getBoundingClientRect().right > width + 1 && !(el.parentElement && el.parentElement.getBoundingClientRect().right > width + 1))
      .slice(0, 3);
    for (const el of wide.length ? wide : [document.body]) add('sideways-scroll', el, `${Math.round(el.getBoundingClientRect().right - width)} px too wide`);
  }

  // The keyboard: open when the visible part is much shorter than the page's viewport.
  const keyboard = vv ? innerHeight - vv.height - vv.offsetTop >= o.keyboardMin : false;
  const visibleBottom = vv ? vv.offsetTop + vv.height : innerHeight;
  const active = document.activeElement;
  const typing = !!active && active !== document.body && (/^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName) || (active as HTMLElement).isContentEditable);
  if (typing) {
    const r = active.getBoundingClientRect();
    const top = vv ? vv.offsetTop : 0;
    if (r.bottom > visibleBottom + 1 || r.top < top - 1) add('typing-hidden', active, keyboard ? 'under the keyboard' : 'off the screen');
  }
  if (keyboard) {
    for (const el of Array.from(document.querySelectorAll('body *'))) {
      const pos = getComputedStyle(el).position;
      if ((pos !== 'fixed' && pos !== 'sticky') || !shown(el)) continue;
      const r = el.getBoundingClientRect();
      // Mostly below what's visible: hidden by the keyboard.
      if (r.top >= visibleBottom - 1 && r.top < innerHeight) add('under-keyboard', el);
    }
  }

  // Cut-off text: a box that clips its own text (overflow hidden, or one line with an ellipsis).
  let cut = 0;
  for (const el of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
    if (cut >= 10 || !el.firstChild || !shown(el)) continue;
    const hasText = Array.from(el.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim());
    if (!hasText) continue;
    const cs = getComputedStyle(el);
    const clipsX = cs.overflowX !== 'visible' && el.scrollWidth > el.clientWidth + 1;
    const clipsY = cs.overflowY === 'hidden' && el.scrollHeight > el.clientHeight + 2;
    if (clipsX || clipsY) {
      add('cut-off', el, cs.textOverflow === 'ellipsis' ? 'ends in …' : undefined);
      cut++;
    }
  }

  // Controls: overlapping each other, or too small to tap.
  const controls = Array.from(document.querySelectorAll('a[href], button, input:not([type=hidden]), select, textarea, [role=button], [role=link], [role=checkbox], [role=tab], [role=menuitem]')).filter(shown);
  const boxes = controls.map((el) => el.getBoundingClientRect());
  let overlaps = 0;
  for (let i = 0; i < controls.length && overlaps < 10; i++) {
    for (let j = i + 1; j < controls.length; j++) {
      const a = boxes[i]!;
      const b = boxes[j]!;
      if (controls[i]!.contains(controls[j]!) || controls[j]!.contains(controls[i]!)) continue;
      const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (w > 4 && h > 4) {
        add('overlap', controls[i]!, `overlaps ${labelOf(controls[j]!)}`);
        overlaps++;
        break;
      }
    }
  }
  if (o.touch) {
    let small = 0;
    controls.forEach((el, i) => {
      const r = boxes[i]!;
      // Links inside running text are exempt (WCAG's inline exception).
      if (small >= 10 || (el.tagName === 'A' && getComputedStyle(el).display === 'inline')) return;
      // WCAG's minimum (24) on either side, or under Android's 48 on both.
      if (r.width < 24 || r.height < 24 || (r.width < o.minTarget - 0.5 && r.height < o.minTarget - 0.5)) {
        add('small-target', el, `${Math.round(r.width)}×${Math.round(r.height)}`);
        small++;
      }
    });
  }
  return out;
}
