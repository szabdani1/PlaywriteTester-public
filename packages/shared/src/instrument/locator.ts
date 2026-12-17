// Turns Playwright locator code (as codegen and locator.toString() write it)
// back into a Locator, e.g.
//
//   getByRole('button', { name: 'Add to cart' })
//   getByRole('listitem').filter({ hasText: 'Camp Mug' }).getByRole('button').first()
//
// It's a small parser for that subset (JS literals + whitelisted method calls),
// not eval: flow files are data and can't run arbitrary code.
import type { FrameLocator, Locator, Page } from 'playwright-core';

type Literal = string | number | boolean | null | undefined | RegExp | Literal[] | { [key: string]: Literal };

export interface LocatorCall {
  name: string;
  args: Literal[];
}

const METHODS = new Set([
  'getByRole',
  'getByText',
  'getByLabel',
  'getByPlaceholder',
  'getByAltText',
  'getByTitle',
  'getByTestId',
  'locator',
  'filter',
  'nth',
  'first',
  'last',
  'contentFrame',
  'frameLocator',
]);

export class LocatorSyntaxError extends Error {}

export function parseLocatorCode(code: string): LocatorCall[] {
  const p = new Parser(code.trim().replace(/^page\./, ''));
  const calls: LocatorCall[] = [];
  do {
    const name = p.identifier();
    if (!METHODS.has(name)) throw new LocatorSyntaxError(`"${name}" is not a locator method`);
    p.expect('(');
    const args: Literal[] = [];
    p.skipSpace();
    while (!p.peek(')')) {
      args.push(p.value());
      p.skipSpace();
      if (!p.peek(')')) p.expect(',');
      p.skipSpace();
    }
    p.expect(')');
    calls.push({ name, args });
    p.skipSpace();
  } while (p.eat('.'));
  if (!p.done()) throw new LocatorSyntaxError(`unexpected "${p.rest()}"`);
  if (calls.length === 0) throw new LocatorSyntaxError('empty locator');
  return calls;
}

/**
 * Builds the locator. With includeHidden, role locators also match elements that
 * are currently hidden (used to find things tucked away in a closed menu).
 */
export function buildLocator(page: Page, code: string, opts: { includeHidden?: boolean } = {}): Locator {
  let current: Page | Locator | FrameLocator = page;
  for (const { name, args } of parseLocatorCode(code)) {
    let callArgs = args;
    if (name === 'getByRole' && opts.includeHidden) {
      const options = (args[1] ?? {}) as Record<string, Literal>;
      callArgs = [args[0], { ...options, includeHidden: true }];
    }
    const fn = (current as unknown as Record<string, (...a: unknown[]) => unknown>)[name];
    if (typeof fn !== 'function') throw new LocatorSyntaxError(`"${name}" can't be used here`);
    current = fn.apply(current, callArgs) as Page | Locator | FrameLocator;
  }
  if (!('click' in current)) throw new LocatorSyntaxError('the code does not end in an element locator');
  return current as Locator;
}

/** True when the code parses; returns the error message otherwise. */
export function checkLocatorCode(code: string): string | null {
  try {
    parseLocatorCode(code);
    return null;
  } catch (err) {
    return (err as Error).message;
  }
}

class Parser {
  private i = 0;
  constructor(private s: string) {}

  done() {
    this.skipSpace();
    return this.i >= this.s.length;
  }
  rest() {
    return this.s.slice(this.i, this.i + 20);
  }
  skipSpace() {
    while (this.i < this.s.length && /\s/.test(this.s[this.i]!)) this.i++;
  }
  peek(ch: string) {
    this.skipSpace();
    return this.s[this.i] === ch;
  }
  eat(ch: string) {
    if (!this.peek(ch)) return false;
    this.i++;
    return true;
  }
  expect(ch: string) {
    if (!this.eat(ch)) throw new LocatorSyntaxError(`expected "${ch}" near "${this.rest()}"`);
  }
  identifier(): string {
    this.skipSpace();
    const m = /^[A-Za-z_$][\w$]*/.exec(this.s.slice(this.i));
    if (!m) throw new LocatorSyntaxError(`expected a name near "${this.rest()}"`);
    this.i += m[0].length;
    return m[0];
  }

  value(): Literal {
    this.skipSpace();
    const ch = this.s[this.i];
    if (ch === "'" || ch === '"' || ch === '`') return this.string(ch);
    if (ch === '/') return this.regex();
    if (ch === '{') return this.object();
    if (ch === '[') return this.array();
    if (ch === '-' || (ch && /\d/.test(ch))) return this.number();
    const word = this.identifier();
    if (word === 'true') return true;
    if (word === 'false') return false;
    if (word === 'null') return null;
    if (word === 'undefined') return undefined;
    throw new LocatorSyntaxError(`unexpected "${word}"`);
  }

  private string(quote: string): string {
    this.i++;
    let out = '';
    while (this.i < this.s.length && this.s[this.i] !== quote) {
      let ch = this.s[this.i++]!;
      if (ch === '\\') {
        const next = this.s[this.i++]!;
        if (next === 'u') {
          ch = String.fromCharCode(parseInt(this.s.slice(this.i, this.i + 4), 16));
          this.i += 4;
        } else {
          ch = ({ n: '\n', t: '\t', r: '\r' } as Record<string, string>)[next] ?? next;
        }
      }
      out += ch;
    }
    if (this.s[this.i] !== quote) throw new LocatorSyntaxError('unterminated string');
    this.i++;
    return out;
  }

  private regex(): RegExp {
    this.i++;
    let source = '';
    let inClass = false;
    while (this.i < this.s.length) {
      const ch = this.s[this.i++]!;
      if (ch === '\\') {
        source += ch + (this.s[this.i++] ?? '');
        continue;
      }
      if (ch === '[') inClass = true;
      if (ch === ']') inClass = false;
      if (ch === '/' && !inClass) break;
      source += ch;
    }
    const flags = /^[dgimsuyv]*/.exec(this.s.slice(this.i))![0];
    this.i += flags.length;
    return new RegExp(source, flags);
  }

  private number(): number {
    const m = /^-?\d+(\.\d+)?/.exec(this.s.slice(this.i));
    if (!m) throw new LocatorSyntaxError(`bad number near "${this.rest()}"`);
    this.i += m[0].length;
    return Number(m[0]);
  }

  private object(): Record<string, Literal> {
    this.expect('{');
    const out: Record<string, Literal> = {};
    while (!this.peek('}')) {
      this.skipSpace();
      const ch = this.s[this.i];
      const key = ch === "'" || ch === '"' ? this.string(ch) : this.identifier();
      this.expect(':');
      out[key] = this.value();
      if (!this.peek('}')) this.expect(',');
    }
    this.expect('}');
    return out;
  }

  private array(): Literal[] {
    this.expect('[');
    const out: Literal[] = [];
    while (!this.peek(']')) {
      out.push(this.value());
      if (!this.peek(']')) this.expect(',');
    }
    this.expect(']');
    return out;
  }
}
