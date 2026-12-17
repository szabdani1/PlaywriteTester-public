// The tester's way of running routines (docs/plans/tester-mode.md): which
// sizes a routine runs on when nothing else says, placeholders in what it
// types ({run}, an account's {anna.password}…), and its variants as runs
// (docs/plans/variants.md).
import type { AccountConfig, CompiledOverrides, FlowConfig, FlowStep, RoutineInput, Variant } from './config.ts';
import { changeOverrides } from './overrides.ts';
import type { CheckRunInfo, CheckRunSummary, ResolvedDevice } from './protocol.ts';

/** A step in words, as a person does it on a touch screen: "Tap getByRole('button', …)", "Type in getByLabel('Email')". */
export function stepInWords(step: FlowStep): string {
  const target = 'target' in step && step.target ? ` ${step.target}` : '';
  switch (step.action) {
    case 'checkpoint':
      return step.name;
    case 'goto':
      return `Go to ${step.url}`;
    case 'click':
      return `${step.double ? 'Double tap' : 'Tap'}${target}`;
    case 'fill':
      return `Type in${target}`;
    case 'press':
      return `Press ${step.key}${target ? ` in${target}` : ''}`;
    case 'select':
      return `Choose "${step.value}" in${target}`;
    case 'check':
      return `${step.checked ? 'Tick' : 'Untick'}${target}`;
    case 'expect':
      return `Check${target} ${step.assert === 'url' ? `URL is ${step.value ?? ''}` : step.assert}`.trim();
    case 'hover':
      return `Hover${target}`;
    case 'drag':
      return `Drag${target} to ${step.to}`;
    case 'upload':
      return `Upload ${step.files.join(', ')}${target ? ` to${target}` : ''}`;
    case 'swipe':
      return `Swipe ${step.direction}${target ? ` on${target}` : ''}`;
    case 'goBack':
      return 'Back';
    case 'reload':
      return 'Reload';
  }
}

/** The step a variant applies from: the first that makes one of the requests it changes (-1: none does). */
export function variantStart(flow: Pick<FlowConfig, 'steps'>, variant: Pick<Variant, 'changes'>): number {
  const requests = new Set(variant.changes.map((c) => c.request));
  return flow.steps.findIndex((s) => s.calls?.some((c) => requests.has(c)));
}

/**
 * A routine run as one of its variants: the steps up to the first that makes
 * one of its requests, a checkpoint its changes apply in (from that step on),
 * that step, then the variant's own checks instead of the rest.
 */
export function variantPlan(flow: FlowConfig, variant: Variant): { steps: FlowStep[]; overrides: CompiledOverrides; sharesSignIn: boolean } {
  const start = variantStart(flow, variant);
  if (start < 0) throw new Error(`"${variant.name}": none of "${flow.name}"'s steps makes ${variant.changes.map((c) => c.request).join(', ')} (replay the routine so its steps note their requests)`);
  const checkpoint = `Variant: ${variant.name}`;
  const steps: FlowStep[] = [...flow.steps.slice(0, start), { action: 'checkpoint', name: checkpoint }, flow.steps[start]!, ...variant.expect];
  return { steps, overrides: variantOverrides(variant, checkpoint), sharesSignIn: checkedBefore(steps.slice(0, start)) };
}

/**
 * Whether every 2FA code these steps type is followed by a check: then a run
 * can take another run's sign-in (it skips to that check). A variant changing
 * the sign-in itself (its changes begin right after the code) signs in for real.
 */
function checkedBefore(steps: FlowStep[]): boolean {
  let unchecked = false;
  for (const s of steps) {
    if (s.action === 'fill' && s.value && /\{[a-z0-9][a-z0-9._-]*\.code\}/.test(s.value)) unchecked = true;
    else if (s.action === 'expect') unchecked = false;
  }
  return !unchecked;
}

/** A variant's changes as rules: from the step whose title contains `step` (runs), or from now on (a live browser). */
export function variantOverrides(variant: Pick<Variant, 'id' | 'name' | 'changes'>, step?: string): CompiledOverrides {
  return changeOverrides({ id: `variant-${variant.id}`, name: variant.name, changes: variant.changes, ...(step ? { step } : {}) });
}

/** A routine's sizes (those that exist), else the first desktop and the first phone. */
export function routineSizes(sizes: string[] | undefined, devices: ResolvedDevice[]): string[] {
  const chosen = (sizes ?? []).filter((id) => devices.some((d) => d.id === id));
  if (chosen.length) return chosen;
  return [devices.find((d) => d.category === 'desktop'), devices.find((d) => d.category === 'phone')].flatMap((d) => (d ? [d.id] : []));
}

/** An account's variables: what a step can type of it. */
export const ACCOUNT_FIELDS = ['username', 'password', 'code'] as const;
export type AccountField = (typeof ACCOUNT_FIELDS)[number];
/** The placeholder of an account's variable, e.g. {anna.password}. */
export const accountToken = (accountId: string, field: AccountField) => `{${accountId}.${field}}`;

/** The username an account signs in with on a site: the site's own, else the account's. */
export function usernameOn(account: AccountConfig, siteId: string | null | undefined): string {
  return (siteId && account.sites?.[siteId]?.username) || account.username;
}

/** Every account's username on a site, by account id (what {<id>.username} types). */
export function usernamesOn(accounts: Iterable<AccountConfig>, siteId: string | null | undefined): Record<string, string> {
  return Object.fromEntries([...accounts].map((a) => [a.id, usernameOn(a, siteId)]));
}

/** What fills a value's placeholders: the run's code, when it started, the accounts' usernames. */
export interface InputContext {
  /** {run}: the same in every routine of one test run (so the routine that checks finds what the one that sent made). */
  run: string;
  at: Date;
  /** Account id → username, for {<account id>.username}. */
  usernames: Record<string, string>;
}

const TOKEN = /\{([a-z0-9][a-z0-9._-]*)\}/gi;

/** A code for {run}: six letters and digits (no 0/O or 1/I to mix up). */
export function runCode(random: () => number = Math.random): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from({ length: 6 }, () => chars[Math.floor(random() * chars.length)]).join('');
}

/**
 * A text with the placeholders known when the run starts filled in: {run},
 * {date}, {time}, an account's {<id>.username}. Its {<id>.password} and
 * {<id>.code} stay (filled when typed: fillTyped); one that means nothing
 * stays as written (the workspace lists it as a problem).
 */
function fillText(text: string, ctx: InputContext): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return text.replace(TOKEN, (whole, token: string) => {
    if (token === 'run') return ctx.run;
    if (token === 'date') return `${ctx.at.getFullYear()}-${pad(ctx.at.getMonth() + 1)}-${pad(ctx.at.getDate())}`;
    if (token === 'time') return `${pad(ctx.at.getHours())}:${pad(ctx.at.getMinutes())}`;
    const account = token.endsWith('.username') ? token.slice(0, -'.username'.length) : undefined;
    return account !== undefined && ctx.usernames[account] !== undefined ? ctx.usernames[account] : whole;
  });
}

/** The values by name, with fillText's placeholders filled in. */
export function fillInputs(inputs: RoutineInput[], ctx: InputContext): Record<string, string> {
  return Object.fromEntries(inputs.map((i) => [i.name, fillText(i.value, ctx)]));
}

/** What's typed, all placeholders filled: those known at the start, then an account's password and a 2FA code made now. */
export async function fillTyped(text: string, ctx: InputContext & { password: (accountId: string) => string | undefined; code: (accountId: string) => Promise<string> }): Promise<string> {
  let out = fillText(text, ctx);
  for (const m of [...out.matchAll(TOKEN)]) {
    const token = m[1]!;
    const field = token.endsWith('.password') ? 'password' : token.endsWith('.code') ? 'code' : undefined;
    if (!field) continue;
    const account = token.slice(0, -(field.length + 1));
    if (!(account in ctx.usernames)) continue;
    let value: string | undefined;
    if (field === 'password') {
      value = ctx.password(account);
      if (value === undefined) throw new Error(`the account "${account}" has no password here: set it on the Project page`);
    } else value = await ctx.code(account);
    out = out.replace(m[0], () => value!);
  }
  return out;
}

/** Placeholders in a value that mean nothing: a typo, an account that isn't there. */
export function unknownTokens(value: string, accounts: string[]): string[] {
  return [...value.matchAll(TOKEN)]
    .map((m) => m[1]!)
    .filter((t) => !['run', 'date', 'time'].includes(t) && !ACCOUNT_FIELDS.some((f) => t.endsWith(`.${f}`) && accounts.includes(t.slice(0, -(f.length + 1)))));
}

/**
 * The runs an input makes on some sizes: clicks on mouse sizes and taps on
 * touch sizes, the keyboard on all of them, or both.
 */
export function testerPasses(
  by: 'click' | 'keyboard' | 'both',
  deviceIds: string[],
  hasTouch: (deviceId: string) => boolean,
  /** Android emulators: by touch whatever the input (a real screen, its own keyboard), after the rest (they're slowest). */
  emulator: (deviceId: string) => boolean = () => false,
): { input: 'mouse' | 'touch' | 'keyboard'; devices: string[] }[] {
  const passes: { input: 'mouse' | 'touch' | 'keyboard'; devices: string[] }[] = [];
  const browsers = deviceIds.filter((d) => !emulator(d));
  const emulators = deviceIds.filter(emulator);
  if (by !== 'keyboard') {
    const mouse = browsers.filter((d) => !hasTouch(d));
    const touch = browsers.filter(hasTouch);
    if (mouse.length) passes.push({ input: 'mouse', devices: mouse });
    if (touch.length) passes.push({ input: 'touch', devices: touch });
  }
  if (by !== 'click' && browsers.length) passes.push({ input: 'keyboard', devices: browsers });
  if (emulators.length) passes.push({ input: 'touch', devices: emulators });
  return passes;
}

/** A test run as lists show it: counts and its routines instead of its items. */
export function checkRunSummary(record: CheckRunInfo): CheckRunSummary {
  const { items, problems: _problems, ...rest } = record;
  const active = items.find((i) => i.status === 'running' || i.status === 'resetting');
  return {
    ...rest,
    total: items.length,
    done: items.filter((i) => !['pending', 'running', 'resetting'].includes(i.status)).length,
    failed: items.filter((i) => i.status === 'failed' || i.status === 'error').length,
    routineIds: [...new Set(items.map((i) => i.routineId))],
    ...(active ? { now: { routineName: active.routineName, ...(active.variant ? { variant: active.variant.name } : {}) } } : {}),
  };
}

/**
 * A Playwright error in a few words: without the terminal's colours, its
 * first line, the element it was about, and why (from its call log: what was
 * in the way, it never showed, it was disabled), or what was expected and
 * seen. The full log stays in the run's trace.
 */
export function readableError(error: string | undefined): string | undefined {
  if (error === undefined) return undefined;
  // eslint-disable-next-line no-control-regex
  const lines = error.replace(/\x1b\[[0-9;]*m/g, '').replace(/\[2?2?m/g, '').split('\n').map((l) => l.trim()).filter(Boolean);
  const head = lines[0] ?? '';
  const parts = [head];
  const log = lines.slice(lines.findIndex((l) => /^Call log:/.test(l)) + 1);
  const target = /waiting for (\S.*)$/.exec(lines.find((l) => /^- waiting for (?!element)/.test(l)) ?? '')?.[1];
  if (target && !head.includes(target)) parts.push(target);
  const inTheWay = [...new Set(log.flatMap((l) => {
    const m = /^- (<\w+[^>]*>).*?intercepts pointer events/.exec(l);
    return m ? [shortElement(m[1]!)] : [];
  }))];
  if (inTheWay.length) parts.push(`something else was in the way: ${inTheWay.slice(0, 3).join(', ')}`);
  else if (log.some((l) => /element is not visible/.test(l))) parts.push('it was there but never visible');
  else if (log.some((l) => /element is not enabled|element is disabled/.test(l))) parts.push('it stayed disabled');
  else if (log.some((l) => /outside of the viewport/.test(l))) parts.push('it was outside the screen');
  else if (target && /Timeout/.test(head) && !log.some((l) => /locator resolved to/.test(l))) parts.push('it never showed up');
  parts.push(...lines.filter((l) => /^(Locator|Expected[\w ]*|Received[\w ]*):/.test(l)).slice(0, 3));
  return parts.join(' · ').slice(0, 600);
}

/** <input value="" name="to" type="email" class="input"> → <input name="to"> */
function shortElement(html: string): string {
  const tag = /^<(\w+)/.exec(html)?.[1] ?? 'element';
  const name = /\b(?:name|id|aria-label|placeholder)="([^"]+)"/.exec(html);
  return name ? `<${tag} ${name[0]}>` : `<${tag}>`;
}
