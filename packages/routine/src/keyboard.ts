// Keyboard-only runs: the routine runs as a keyboard user would do it, with no
// mouse at all. Every mouse action of the routine becomes keyboard:
//
//   click, tap        Tab until its element has focus, then Enter (buttons,
//                     links), Space (check boxes, radio buttons, switches), or
//                     Shift+F10 for a right click (the context menu key)
//   fill, type        Tab to the field, select all, type
//   check, uncheck    Tab to it, Space when its state has to change
//   selectOption      Tab to the list, arrow keys until the option is chosen
//   hover             Tab to it (focus shows what hover shows, if the page lets it)
//   setInputFiles     Tab to the file field (then the files are set)
//   list options      Tab to the field that owns the list (aria-activedescendant),
//                     arrow keys until it's the active one, Enter
//   dblclick, dragTo, page.mouse: no keyboard way to do them: the step fails
//
// Tab goes forward, or Shift+Tab back when the element is above the focus. A
// step fails where a keyboard user gets stuck: the element can't take focus,
// Tab goes round the whole page without reaching it, or focus stops moving
// (a keyboard trap). The Tab presses themselves are kept out of the trace and
// the Path; the key that does the action is in them, on its element.
//
// Locator and Page methods are replaced for the whole worker process, which
// only runs keyboard-only tests (PWT_INPUT=keyboard).
import type { KeyboardAction } from '@pwt/shared';
import { focusedElement, internalCall, TabTrail } from '@pwt/shared/instrument';
import type { ElementHandle, Locator, Page } from '@playwright/test';
import { hideFromStacks } from './stacks.ts';

const MAX_TABS = 300;
/** How long an element may take to become focusable (enabled once the form is valid…). */
const FOCUSABLE_WAIT_MS = 5_000;
/** Arrow presses through a list before giving up. */
const MAX_ARROWS = 200;

let record: (a: KeyboardAction) => void = () => {};

/** Where the current test's actions go. */
export function onKeyboardAction(fn: (a: KeyboardAction) => void) {
  record = fn;
}

class KeyboardOnlyError extends Error {}

type Method = (...args: never[]) => Promise<unknown>;
let installed = false;
/** Playwright's own Locator.press (a visible step in the trace and the Path). */
let pressKey: (this: Locator, key: string, o?: object) => Promise<void>;

/** Replaces the mouse actions of Locator, Page and Mouse with keyboard ones (once per worker). */
export function installKeyboardOnly(page: Page) {
  if (installed) return;
  installed = true;
  hideFromStacks(import.meta.url);
  const locatorProto = Object.getPrototypeOf(page.locator('body')) as Record<string, Method>;
  const pageProto = Object.getPrototypeOf(page) as Record<string, Method>;
  const orig = {
    press: locatorProto.press as unknown as (this: Locator, key: string, o?: object) => Promise<void>,
    // Playwright's pressSequentially calls this.type: the original type does the typing.
    type: locatorProto.type as unknown as (this: Locator, text: string, o?: object) => Promise<void>,
    fill: locatorProto.fill as unknown as (this: Locator, value: string, o?: object) => Promise<void>,
    selectOption: locatorProto.selectOption as unknown as (this: Locator, values: unknown, o?: object) => Promise<string[]>,
    setInputFiles: locatorProto.setInputFiles as unknown as (this: Locator, files: unknown, o?: object) => Promise<void>,
  };
  pressKey = orig.press;

  const describe = (locator: Locator) => {
    try {
      return locator.toString();
    } catch {
      return 'element';
    }
  };

  /** Runs one keyboard action: records it, and turns a dead end into a clear test error. */
  const act = async <T>(locator: Locator, action: string, fn: (rec: KeyboardAction) => Promise<T>): Promise<T> => {
    const rec: KeyboardAction = { action, target: describe(locator), tabs: 0, ok: true };
    try {
      const result = await fn(rec);
      record(rec);
      return result;
    } catch (err) {
      rec.ok = false;
      rec.problem = err instanceof KeyboardOnlyError ? err.message : (err as Error).message.split('\n')[0];
      record(rec);
      if (err instanceof KeyboardOnlyError) throw new Error(`Keyboard only: ${rec.target}: ${err.message}`);
      throw err;
    }
  };

  const noKeyboard = (what: string) =>
    async function (this: Locator) {
      return act(this, what, async () => {
        throw new KeyboardOnlyError(`${what} has no keyboard equivalent, so a keyboard user can’t do this step (offer another way, e.g. a button)`);
      });
    };

  type ClickOptions = { button?: string; clickCount?: number; modifiers?: string[]; trial?: boolean; timeout?: number };
  locatorProto.click = async function (this: Locator, options?: ClickOptions) {
    if ((options?.clickCount ?? 1) > 1) return noKeyboard('double-click').call(this);
    const right = options?.button === 'right';
    return act(this, right ? 'right-click' : 'click', async (rec) => {
      const reached = await reach(this, rec, 'click', options?.timeout);
      if (options?.trial) return;
      if (reached.via) return chooseInList(reached, rec);
      if (reached.arrowed) return; // radio buttons: the arrow key that got there chose it
      let key = right ? 'Shift+F10' : await reached.focus.evaluate(activationKey);
      if (!key) return; // a field: having focus is what a click does
      const modifiers = (options?.modifiers ?? []).filter((m) => m !== 'Shift' || !right);
      if (modifiers.length) key = [...modifiers, key].join('+');
      rec.key = key;
      await orig.press.call(this, key);
    });
  } as never;
  locatorProto.tap = locatorProto.click!;
  locatorProto.dblclick = noKeyboard('double-click') as never;
  locatorProto.dragTo = noKeyboard('drag and drop') as never;
  if (locatorProto.drop) locatorProto.drop = noKeyboard('dropping onto it') as never;

  locatorProto.hover = async function (this: Locator, options?: { timeout?: number }) {
    return act(this, 'hover', async (rec) => {
      await reach(this, rec, 'hover', options?.timeout);
    });
  } as never;

  const typeInto = (action: string, clear: boolean) =>
    async function (this: Locator, text: string, options?: { timeout?: number }) {
      return act(this, action, async (rec) => {
        const { focus } = await reach(this, rec, 'field', options?.timeout);
        if ((await focus.evaluate(fieldKind)) !== 'text') {
          // Date pickers, colors, sliders: the browser's own widget; reaching it is what's tested.
          rec.key = 'fill';
          return orig.fill.call(this, text, options);
        }
        if (clear) {
          await internal(this.page(), async () => {
            await this.page().keyboard.press('ControlOrMeta+A');
            await this.page().keyboard.press('Delete');
          });
        }
        if (text) {
          rec.key = 'type';
          await orig.type.call(this, text);
        }
      });
    };
  locatorProto.fill = typeInto('fill', true) as never;
  locatorProto.pressSequentially = typeInto('type', false) as never;
  locatorProto.type = locatorProto.pressSequentially!;
  locatorProto.clear = async function (this: Locator, options?: { timeout?: number }) {
    return typeInto('clear', true).call(this, '', options);
  } as never;

  locatorProto.press = async function (this: Locator, key: string, options?: { timeout?: number }) {
    return act(this, 'press', async (rec) => {
      await reach(this, rec, 'field', options?.timeout);
      rec.key = key;
      await orig.press.call(this, key);
    });
  } as never;

  const setChecked = async function (this: Locator, checked: boolean, action: string, timeout?: number) {
    return act(this, action, async (rec) => {
      const { focus } = await reach(this, rec, 'click', timeout);
      if ((await focus.evaluate(isChecked)) === checked) return;
      rec.key = 'Space';
      await orig.press.call(this, 'Space');
      if ((await focus.evaluate(isChecked)) !== checked) throw new KeyboardOnlyError('Space didn’t change it: it only reacts to a click');
    });
  };
  locatorProto.check = async function (this: Locator, options?: { timeout?: number }) {
    return setChecked.call(this, true, 'check', options?.timeout);
  } as never;
  locatorProto.uncheck = async function (this: Locator, options?: { timeout?: number }) {
    return setChecked.call(this, false, 'uncheck', options?.timeout);
  } as never;
  locatorProto.setChecked = async function (this: Locator, checked: boolean, options?: { timeout?: number }) {
    return setChecked.call(this, checked, checked ? 'check' : 'uncheck', options?.timeout);
  } as never;

  locatorProto.selectOption = async function (this: Locator, values: unknown, options?: { timeout?: number }) {
    return act(this, 'select', async (rec) => {
      const { focus } = await reach(this, rec, 'field', options?.timeout);
      const wanted = (Array.isArray(values) ? values : [values])
        .map((v) => (typeof v === 'object' && v ? ((v as { value?: string; label?: string }).value ?? (v as { label?: string }).label) : String(v)))
        .filter((w): w is string => w !== undefined);
      const plan = await focus.evaluate((select, want: string[]) => {
        if (!(select instanceof HTMLSelectElement)) return { kind: 'custom' as const };
        if (select.multiple) return { kind: 'multiple' as const };
        const opts = Array.from(select.options);
        const index = opts.findIndex((o) => want.includes(o.value) || want.includes(o.label) || want.includes(o.text.trim()));
        if (index < 0) return { kind: 'missing' as const };
        // Arrow keys skip disabled options.
        const from = select.selectedIndex;
        const [lo, hi] = index > from ? [from + 1, index] : [index, from - 1];
        const presses = index === from ? 0 : opts.slice(lo, hi + 1).filter((o) => !o.disabled).length;
        return { kind: 'native' as const, index, presses, down: index > from };
      }, wanted);
      if (plan.kind === 'custom') throw new KeyboardOnlyError('it isn’t a native list; choose its option with a click step instead');
      if (plan.kind === 'missing') throw new KeyboardOnlyError(`it has no option ${wanted.join(', ')}`);
      if (plan.kind === 'multiple') {
        // Several choices take Ctrl+Space per option; the browser's own widget, so reaching it is what's tested.
        rec.key = 'select';
        return orig.selectOption.call(this, values, options);
      }
      const key = plan.down ? 'ArrowDown' : 'ArrowUp';
      for (let i = 1; i <= plan.presses; i++) {
        if (i === plan.presses) await orig.press.call(this, key);
        else await internal(this.page(), () => this.page().keyboard.press(key));
      }
      if (plan.presses) rec.key = plan.presses > 1 ? `${key} ×${plan.presses}` : key;
      const now = await focus.evaluate((s) => ({ index: (s as HTMLSelectElement).selectedIndex, value: (s as HTMLSelectElement).value }));
      if (now.index !== plan.index) throw new KeyboardOnlyError('the arrow keys don’t change the choice');
      return [now.value];
    });
  } as never;

  locatorProto.setInputFiles = async function (this: Locator, files: unknown, options?: { timeout?: number }) {
    return act(this, 'upload', async (rec) => {
      await reach(this, rec, 'click', options?.timeout);
      await orig.setInputFiles.call(this, files, options);
    });
  } as never;

  // page.click(selector) and the like: the same, through a locator.
  for (const name of ['click', 'dblclick', 'tap', 'fill', 'check', 'uncheck', 'setChecked', 'hover', 'selectOption', 'type', 'setInputFiles', 'press']) {
    pageProto[name] = function (this: Page, selector: string, ...args: unknown[]) {
      return (this.locator(selector) as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[name]!(...args);
    } as never;
  }
  pageProto.dragAndDrop = function (this: Page, source: string) {
    return noKeyboard('drag and drop').call(this.locator(source));
  } as never;
  const mouseOnly = (proto: Record<string, unknown>, owner: string, names: string[]) => {
    for (const name of names) {
      proto[name] = async () => {
        throw new Error(`Keyboard only: the routine uses ${owner}.${name}(), which a keyboard user can’t do`);
      };
    }
  };
  mouseOnly(Object.getPrototypeOf(page.mouse), 'mouse', ['click', 'dblclick', 'down', 'up', 'move']);
  mouseOnly(Object.getPrototypeOf(page.touchscreen), 'touchscreen', ['tap']);
}

/** A Playwright call that isn't recorded in the trace or reported as a step. */
async function internal<T>(page: Page, fn: () => Promise<T>): Promise<T> {
  // Playwright prefixes errors thrown inside with "page.call: "; ours go out as they are.
  let stuck: KeyboardOnlyError | undefined;
  const result = await internalCall(page, () =>
    fn().catch((err) => {
      if (!(err instanceof KeyboardOnlyError)) throw err;
      stuck = err;
      return undefined as T;
    }),
  );
  if (stuck) throw stuck;
  return result;
}

/** Presses a key on an element through a readable locator, so the trace and the Path show it on that element. */
async function pressOn(el: ElementHandle<Element>, key: string) {
  const frame = await el.ownerFrame();
  if (!frame) return el.press(key);
  await el.evaluate((e) => e.setAttribute('data-pwt-key', ''));
  const marked = frame.locator('[data-pwt-key]');
  try {
    const readable = await marked.normalize().catch(() => marked);
    await pressKey.call(readable, key);
  } finally {
    await el.evaluate((e) => e.removeAttribute('data-pwt-key')).catch(() => {});
  }
}

interface Reached {
  /** What has focus now. */
  focus: ElementHandle<Element>;
  /** The list item to choose with the arrow keys (the focus owns the list: aria-activedescendant). */
  via?: ElementHandle<Element>;
  /** A radio button reached with the arrow keys from its group's tab stop (which also chose it). */
  arrowed?: boolean;
}

type Purpose = 'click' | 'hover' | 'field';

/**
 * Presses Tab (or Shift+Tab, when it's above the focus) until the element a
 * keyboard user would focus for this target has focus. Fails when it can't
 * take focus, Tab goes all the way round without it, or focus stops moving.
 */
async function reach(locator: Locator, rec: KeyboardAction, purpose: Purpose, timeout?: number): Promise<Reached> {
  const page = locator.page();
  const target = await locator.elementHandle(timeout !== undefined ? { timeout } : undefined);
  const deadline = Date.now() + FOCUSABLE_WAIT_MS;
  let focus: ElementHandle<Element> | null = null;
  let via: ElementHandle<Element> | undefined;
  for (;;) {
    focus = (await target.evaluateHandle(findFocusTarget, purpose)).asElement();
    if (focus) break;
    if (purpose === 'click') {
      const host = (await target.evaluateHandle(listHost)).asElement();
      if (host) {
        focus = host;
        via = target;
        break;
      }
    }
    if (Date.now() > deadline) throw new KeyboardOnlyError(await target.evaluate(whyNotFocusable));
    await new Promise((r) => setTimeout(r, 200));
  }
  const reached: Reached = { focus, ...(via ? { via } : {}) };
  if (await isFocused(focus)) return reached;

  const back = await focus.evaluate(isBeforeFocus);
  // A radio group is one tab stop (its checked button); the arrow keys move inside it.
  const entry = (await focus.evaluateHandle(radioEntry, back)).asElement() ?? focus;
  if (!(await isFocused(entry))) await tabTo(page, entry, rec, back);
  if (await isFocused(focus)) return reached;

  const { key, presses } = await focus.evaluate(radioSteps, entry);
  if (!presses) throw new KeyboardOnlyError('Tab doesn’t reach it');
  for (let i = 1; i < presses; i++) await internal(page, () => page.keyboard.press(key));
  const last = (await focus.evaluateHandle((el) => el.ownerDocument.activeElement)).asElement();
  if (last) await pressOn(last, key);
  if (!(await isFocused(focus))) throw new KeyboardOnlyError(`the arrow keys don’t move to it in its group of radio buttons`);
  rec.key = presses > 1 ? `${key} ×${presses}` : key;
  return { ...reached, arrowed: true };
}

/** Tab (or Shift+Tab) until the element has focus. */
async function tabTo(page: Page, el: ElementHandle<Element>, rec: KeyboardAction, back: boolean) {
  const key = back ? 'Shift+Tab' : 'Tab';
  if (back) rec.backwards = true;
  return internal(page, async () => {
    const trail = new TabTrail();
    let nowhere = 0;
    for (let i = 0; i < MAX_TABS; i++) {
      await page.keyboard.press(key);
      rec.tabs++;
      if (await isFocused(el)) return;
      const here = await focusedElement(page);
      const move = trail.next(here?.key ?? null);
      if (move === 'outside') {
        // Past the last stop, focus leaves the page once before it comes round again. A page
        // still settling (a frame loading) can lose it too: give it a moment before the next press.
        if (++nowhere >= 5) throw new KeyboardOnlyError(`${key} doesn’t reach anything on the page`);
        await new Promise((r) => setTimeout(r, 150 * nowhere));
        continue;
      }
      nowhere = 0;
      if (move === 'stuck') throw new KeyboardOnlyError(`focus is stuck on ${here!.label}: ${key} doesn’t move it on (a keyboard trap)`);
      if (move === 'loop') {
        throw new KeyboardOnlyError(`focus keeps going round part of the page (back at ${here!.label}) and never gets to it: a keyboard trap, or an open dialog`);
      }
      if (move === 'round') {
        const hidden = await el
          .evaluate((el) => el.getClientRects().length === 0 || getComputedStyle(el).visibility === 'hidden')
          .catch(() => false);
        throw new KeyboardOnlyError(
          `${key} went round the whole page (${rec.tabs} presses) without reaching it` +
            (hidden ? ': it stays hidden for keyboard users (e.g. a menu that opens only on mouse hover)' : ''),
        );
      }
    }
    throw new KeyboardOnlyError(`not reached in ${MAX_TABS} presses of ${key}`);
  });
}

async function isFocused(el: ElementHandle<Element>): Promise<boolean> {
  return el
    .evaluate((e) => e.ownerDocument.activeElement === e && (window === window.top || e.ownerDocument.hasFocus()))
    .catch(() => {
      throw new KeyboardOnlyError('it went away while tabbing to it');
    });
}

/** Arrow keys through the list the focused field owns until the item is the active one, then Enter. */
async function chooseInList({ focus, via }: Reached, rec: KeyboardAction) {
  const page = (await focus.ownerFrame())!.page();
  const active = () => focus.evaluate((host, item) => host.getAttribute('aria-activedescendant') === (item as Element).id, via!);
  if (!(await active())) {
    await internal(page, async () => {
      let last: string | null = null;
      let same = 0;
      for (let i = 0; i < MAX_ARROWS; i++) {
        await page.keyboard.press('ArrowDown');
        if (await active()) return;
        const now = await focus.evaluate((host) => host.getAttribute('aria-activedescendant'));
        if (now === last) {
          if (++same >= 3) throw new KeyboardOnlyError('ArrowDown doesn’t move through the list to it');
        } else same = 0;
        last = now;
      }
      throw new KeyboardOnlyError(`not reached in ${MAX_ARROWS} presses of ArrowDown`);
    });
    rec.key = 'ArrowDown…, Enter';
  } else rec.key = 'Enter';
  await pressOn(focus, 'Enter');
}

// ── run in the page ──────────────────────────────────────────────────────

/**
 * The element a keyboard user focuses to act on this one: itself, the link or
 * button it's in, its label's field, or (for a hover, or a click on a wrapper
 * with exactly one) the focusable thing inside it.
 */
function findFocusTarget(el: Element, purpose: 'click' | 'hover' | 'field'): Element | null {
  const reachable =
    'a[href], area[href], button, input:not([type="hidden"]), select, textarea, summary, iframe, audio[controls], video[controls], [tabindex], [contenteditable="true"], [contenteditable=""]';
  const interactive =
    'a[href], button, input, select, textarea, summary, [role="button"], [role="link"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="tab"], [role="checkbox"], [role="radio"], [role="switch"], [role="option"], [role="treeitem"], [role="combobox"]';
  const ok = (e: Element | null | undefined): e is HTMLElement =>
    !!e && e instanceof HTMLElement && e.matches(reachable) && e.tabIndex >= 0 && !e.matches(':disabled') && !e.closest('[inert]');
  if (el instanceof HTMLLabelElement) return ok(el.control) ? el.control : null;
  if (ok(el)) return el;
  const label = el.closest('label');
  if (label && ok(label.control)) return label.control;
  const around = el.parentElement?.closest(interactive);
  if (around && ok(around)) return around;
  const inside = Array.from(el.querySelectorAll(reachable)).filter(ok);
  if (inside.length && (purpose === 'hover' || inside.length === 1)) return inside[0]!;
  return null;
}

/**
 * For an item of a list (options of a combobox, menu items) that never takes
 * focus itself: the focusable field or list that points at the active item
 * with aria-activedescendant.
 */
function listHost(el: Element): Element | null {
  const item = el.closest('[role="option"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="treeitem"], [role="gridcell"], [role="row"]');
  if (!item?.id) return null;
  const list = item.closest('[role="listbox"], [role="menu"], [role="tree"], [role="grid"], [role="treegrid"]');
  if (!list) return null;
  const focusable = (e: Element | null): e is HTMLElement => !!e && e instanceof HTMLElement && e.tabIndex >= 0 && !e.matches(':disabled');
  if (focusable(list)) return list;
  if (!list.id) return null;
  const id = CSS.escape(list.id);
  const host = document.querySelector(`[aria-controls~="${id}"], [aria-owns~="${id}"]`);
  return focusable(host) ? host : null;
}

function whyNotFocusable(el: Element): string {
  const tag = el.tagName.toLowerCase();
  if (el.matches(':disabled')) return 'it stays disabled';
  if (el.closest('[inert]')) return 'it’s inert (behind a dialog?), so nothing in it takes focus';
  if (el instanceof HTMLElement && el.hasAttribute('tabindex') && el.tabIndex < 0) return 'it has tabindex="-1", so Tab skips it';
  if (el.closest('[role="option"], [role="menuitem"], [role="treeitem"]'))
    return 'it can’t take keyboard focus, and no field points at it with aria-activedescendant: keyboard users can’t choose it';
  return `it can’t take keyboard focus: a <${tag}> that isn’t a link, button or field and has no tabindex`;
}

/**
 * The tab stop of a radio button's group: the focused or checked button, else
 * the first (or the last, going back). Anything else is its own tab stop.
 */
function radioEntry(el: Element, back: boolean): Element {
  if (!(el instanceof HTMLInputElement) || el.type !== 'radio' || !el.name) return el;
  const group = Array.from(el.ownerDocument.querySelectorAll<HTMLInputElement>('input[type="radio"]')).filter(
    (r) => r.name === el.name && r.form === el.form && !r.disabled,
  );
  const active = el.ownerDocument.activeElement;
  if (active && group.includes(active as HTMLInputElement)) return active;
  return group.find((r) => r.checked) ?? (back ? group.at(-1) : group[0]) ?? el;
}

/** Arrow presses from the group's tab stop to this radio button (the shorter way round). */
function radioSteps(el: Element, from: Element): { key: string; presses: number } {
  const radio = el as HTMLInputElement;
  const group = Array.from(el.ownerDocument.querySelectorAll<HTMLInputElement>('input[type="radio"]')).filter(
    (r) => r.name === radio.name && r.form === radio.form && !r.disabled,
  );
  const [i, j, n] = [group.indexOf(from as HTMLInputElement), group.indexOf(radio), group.length];
  if (i < 0 || j < 0) return { key: 'ArrowDown', presses: 0 };
  const down = (j - i + n) % n;
  const up = (i - j + n) % n;
  return down <= up ? { key: 'ArrowDown', presses: down } : { key: 'ArrowUp', presses: up };
}

/** Whether the element comes before the focused one (then Shift+Tab is the way there). */
function isBeforeFocus(el: Element): boolean {
  const active = el.ownerDocument.activeElement;
  if (!active || active === el.ownerDocument.body) return false;
  return !!(el.compareDocumentPosition(active) & Node.DOCUMENT_POSITION_FOLLOWING);
}

/** The key that does what a click does on this element (none: focusing it is enough). */
function activationKey(el: Element): string | null {
  const role = el.getAttribute('role') ?? '';
  const type = el instanceof HTMLInputElement ? el.type.toLowerCase() : '';
  if (['checkbox', 'radio', 'file'].includes(type) || ['checkbox', 'radio', 'switch', 'menuitemcheckbox', 'menuitemradio'].includes(role)) return 'Space';
  if (el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement || (el as HTMLElement).isContentEditable) return null;
  if (el instanceof HTMLInputElement && !['button', 'submit', 'reset', 'image', 'color'].includes(type)) return null;
  if (el instanceof HTMLIFrameElement) return null;
  return 'Enter';
}

/** Text fields are typed into; the browser's own widgets (dates, colors, sliders) are filled. */
function fieldKind(el: Element): 'text' | 'widget' {
  if (el instanceof HTMLInputElement) {
    return ['date', 'time', 'datetime-local', 'month', 'week', 'color', 'range'].includes(el.type.toLowerCase()) ? 'widget' : 'text';
  }
  return 'text';
}

function isChecked(el: Element): boolean {
  if (el instanceof HTMLInputElement) return el.checked;
  return el.getAttribute('aria-checked') === 'true';
}
