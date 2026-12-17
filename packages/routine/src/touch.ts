// Touch runs: the routine as someone with a touch screen does it. Every mouse
// action of the routine becomes touch:
//
//   click, tap        a tap (a right click: a tap, noted: touch has no right button)
//   dblclick          two taps
//   fill, type        tap the field, then type (as the on-screen keyboard does)
//   check, uncheck    a tap when its state has to change
//   hover             touch screens can't hover: noted as a finding, then the
//                     element is tapped, which is what a user would try
//   selectOption, setInputFiles, press: as they are (the phone's own pickers)
//
// The device must have a touch screen (hasTouch). Locator and Page methods are
// replaced for the whole worker process, which only runs touch tests
// (PWT_INPUT=touch). On an Android emulator the tap is a real one and typing
// goes through the on-screen keyboard (`real`: android.ts).
import type { Locator, Page } from '@playwright/test';
import { hideFromStacks } from './stacks.ts';

/** Something touch users can't do the way the routine does it. */
export interface TouchNote {
  action: string;
  /** The routine's locator, e.g. getByRole('link', { name: 'Shop' }). */
  target: string;
  problem: string;
}

let note: (n: TouchNote) => void = () => {};

/** Where the current test's notes go. */
export function onTouchNote(fn: (n: TouchNote) => void) {
  note = fn;
}

type Method = (...args: never[]) => Promise<unknown>;
type TapOptions = { force?: boolean; modifiers?: string[]; noWaitAfter?: boolean; position?: { x: number; y: number }; timeout?: number; trial?: boolean };
let installed = false;

/** A real touch screen: taps on the screen itself, typing through its keyboard. */
export interface RealTouch {
  tap: (locator: Locator, timeout?: number) => Promise<void>;
  type: (page: Page, text: string) => Promise<void>;
  /** Something was typed (the keyboard is open). */
  typed?: (locator: Locator) => Promise<void>;
}

/** Replaces the mouse actions of Locator and Page with touch ones (once per worker). */
export function installTouch(page: Page, real?: RealTouch) {
  if (installed) return;
  installed = true;
  hideFromStacks(import.meta.url);
  const locatorProto = Object.getPrototypeOf(page.locator('body')) as Record<string, Method>;
  const pageProto = Object.getPrototypeOf(page) as Record<string, Method>;
  const orig = {
    tap: locatorProto.tap as unknown as (this: Locator, o?: TapOptions) => Promise<void>,
    fill: locatorProto.fill as unknown as (this: Locator, value: string, o?: object) => Promise<void>,
    // Playwright's pressSequentially calls this.type: the original type does the typing.
    type: locatorProto.type as unknown as (this: Locator, text: string, o?: object) => Promise<void>,
    isChecked: locatorProto.isChecked as unknown as (this: Locator, o?: object) => Promise<boolean>,
  };
  // A real touch screen: the tap where the element is on the screen.
  if (real) {
    orig.tap = async function (this: Locator, o?: TapOptions) {
      await real.tap(this, o?.timeout);
    };
  }
  const describe = (locator: Locator) => {
    try {
      return locator.toString();
    } catch {
      return 'element';
    }
  };
  /** Only what a tap understands (no button, no click count, no delay). */
  const tapOptions = (o: (TapOptions & { button?: string; clickCount?: number; delay?: number }) | undefined): TapOptions => {
    if (!o) return {};
    const { button: _b, clickCount: _c, delay: _d, ...rest } = o;
    return rest;
  };

  type ClickOptions = TapOptions & { button?: string; clickCount?: number; delay?: number };
  locatorProto.click = async function (this: Locator, options?: ClickOptions) {
    if (options?.button === 'right') note({ action: 'right-click', target: describe(this), problem: 'needs a right click, which touch screens don’t have: tapped instead' });
    await orig.tap.call(this, tapOptions(options));
    if ((options?.clickCount ?? 1) > 1) await orig.tap.call(this, tapOptions(options));
  } as never;
  locatorProto.dblclick = async function (this: Locator, options?: ClickOptions) {
    await orig.tap.call(this, tapOptions(options));
    await orig.tap.call(this, tapOptions(options));
  } as never;

  locatorProto.hover = async function (this: Locator, options?: TapOptions) {
    note({ action: 'hover', target: describe(this), problem: 'needs hover, which touch screens don’t have: tapped instead' });
    await orig.tap.call(this, tapOptions(options));
  } as never;

  const tapThen = (typing: (this: Locator, text: string, o?: object) => Promise<void>, empty: boolean) =>
    async function (this: Locator, text: string, options?: { timeout?: number }) {
      if (!real) {
        await orig.tap.call(this, options?.timeout !== undefined ? { timeout: options.timeout } : {});
        await typing.call(this, text, options);
        return;
      }
      // The field emptied first (fill replaces), then a real tap (the keyboard opens), then its keys.
      if (empty) await orig.fill.call(this, '', options);
      await real.tap(this, options?.timeout);
      await real.type(this.page(), text);
      await real.typed?.(this);
    };
  locatorProto.fill = tapThen(orig.fill, true) as never;
  locatorProto.type = tapThen(orig.type, false) as never;

  const setChecked = async (locator: Locator, checked: boolean, options?: TapOptions) => {
    if ((await orig.isChecked.call(locator, options?.timeout !== undefined ? { timeout: options.timeout } : {})) === checked) return;
    await orig.tap.call(locator, tapOptions(options));
    if ((await orig.isChecked.call(locator)) !== checked) throw new Error(`Touch: ${describe(locator)}: tapping it didn’t ${checked ? 'check' : 'uncheck'} it`);
  };
  locatorProto.check = async function (this: Locator, options?: TapOptions) {
    return setChecked(this, true, options);
  } as never;
  locatorProto.uncheck = async function (this: Locator, options?: TapOptions) {
    return setChecked(this, false, options);
  } as never;
  locatorProto.setChecked = async function (this: Locator, checked: boolean, options?: TapOptions) {
    return setChecked(this, checked, options);
  } as never;

  // page.click(selector) and the like: the same, through a locator.
  for (const name of ['click', 'dblclick', 'tap', 'fill', 'type', 'check', 'uncheck', 'setChecked', 'hover']) {
    pageProto[name] = function (this: Page, selector: string, ...args: unknown[]) {
      return (this.locator(selector) as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[name]!(...args);
    } as never;
  }
}
