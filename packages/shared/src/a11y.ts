// Accessibility: what a keyboard or screen reader user gets from a page.
// Pure functions shared by the daemon and the UI.

import type { Box, RunInfo } from './protocol.ts';

/** An element as assistive technology sees it. */
export interface A11yElement {
  role: string;
  /** Accessible name ("" when it has none). */
  name: string;
  /** Extra states screen readers say: "checked", "expanded", "required", "invalid", "disabled"… */
  states: string[];
  level?: number;
  /** A text field's value, a slider's value… */
  value?: string;
  /** aria-describedby / title text, read after the name. */
  description?: string;
}

export interface A11yFocus {
  /** The focused element, or null when nothing (the page itself) has focus. */
  focused: (A11yElement & { tag: string; box?: Box; announcement: string; inFrame?: boolean }) | null;
  /** Page scroll, to place document-coordinate boxes on the screen. */
  scroll: { x: number; y: number };
  url: string;
  title: string;
}

export type TabStopIssue = 'no-name' | 'not-visible' | 'no-focus-indicator' | 'positive-tabindex' | 'generic-role' | 'trap';

export interface TabStop extends A11yElement {
  index: number;
  tag: string;
  announcement: string;
  /** In document coordinates (viewport + scroll at the time), so the UI can follow scrolling. */
  box?: Box;
  tabIndex: number;
  inFrame: boolean;
  issues: TabStopIssue[];
  /** A selector for it (elements in the page itself, not in frames). */
  css?: string;
}

export interface TabWalk {
  url: string;
  stops: TabStop[];
  /** Tab came back to the first stop (or left the page): the whole order was walked. */
  complete: boolean;
  /** Focus got stuck: Tab no longer moved it on (index of the stop). */
  trapAt?: number;
  /** Stopped at the limit. */
  truncated: boolean;
  createdAt: number;
}

export type ReadingKind = 'heading' | 'landmark' | 'link' | 'field' | 'button' | 'image' | 'list' | 'table' | 'text' | 'other';

/** One thing a screen reader reads, in reading order (browse mode). */
export interface ReadingItem extends A11yElement {
  kind: ReadingKind;
  /** Nesting depth in the accessibility tree. */
  depth: number;
  announcement: string;
  /** Link target, for links. */
  url?: string;
}

export interface A11yFinding {
  /** axe rule id, or one of ours ("mouse-only", "heading-skip", "ambiguous-link", "no-h1"). */
  id: string;
  source: 'axe' | 'tab-walk' | 'reading' | 'pointer' | 'layout';
  impact: 'critical' | 'serious' | 'moderate' | 'minor';
  /** e.g. "1.4.3 Contrast (Minimum)". */
  wcag: string[];
  help: string;
  helpUrl?: string;
  /** Elements that break it besides those listed. */
  more?: number;
  nodes: { label: string; html?: string; summary?: string; css?: string; locator?: string; box?: Box }[];
}

/** One screen of a run (a checkpoint, once its steps passed), as checked then. */
export interface A11yScreen {
  /** The checkpoint's name ("Start" before the first one). */
  checkpoint: string;
  /** The index of its last step: the run's path opens there. */
  step: number;
  url: string;
  findings: A11yFinding[];
  /** Rules axe couldn't decide (to look at by hand). */
  needsReview: number;
  /** What breaks on small screens there (sideways scrolling, text cut off, the keyboard covering things). */
  layout?: A11yFinding[];
  /** An Android run: the whole device screen then (the keyboard and the system bars in sight), a file of the run. */
  picture?: string;
  /** Taken right after typing, the keyboard open ("Typing in Email"); else the checkpoint's screen. */
  typing?: string;
}

/** The impacts, worst first. */
export const IMPACTS = ['critical', 'serious', 'moderate', 'minor'] as const;

export interface A11yAudit {
  url: string;
  findings: A11yFinding[];
  /** Rules axe could not decide on (to check by hand). */
  needsReview: number;
  passed: number;
  createdAt: number;
}

export const VISION_DEFICIENCIES = ['none', 'blurredVision', 'reducedContrast', 'achromatopsia', 'deuteranopia', 'protanopia', 'tritanopia'] as const;

/** How the live page is shown: simulations of low vision and user settings. */
export interface VisionSettings {
  deficiency: (typeof VISION_DEFICIENCIES)[number];
  /** The browser's default text size × this (users who set larger text). */
  textScale: 1 | 1.5 | 2;
  /** Windows high contrast (forced colors). */
  forcedColors: boolean;
  /** prefers-contrast: more. */
  moreContrast: boolean;
  /** prefers-reduced-motion: reduce. */
  reducedMotion: boolean;
}

export const DEFAULT_VISION: VisionSettings = { deficiency: 'none', textScale: 1, forcedColors: false, moreContrast: false, reducedMotion: false };

// ── what a screen reader says ────────────────────────────────────────────

const ROLE_WORDS: Record<string, string> = {
  button: 'button',
  link: 'link',
  textbox: 'edit',
  searchbox: 'search edit',
  checkbox: 'check box',
  radio: 'radio button',
  combobox: 'combo box',
  listbox: 'list box',
  option: 'option',
  switch: 'switch',
  slider: 'slider',
  spinbutton: 'spin button',
  tab: 'tab',
  tabpanel: 'tab panel',
  menuitem: 'menu item',
  menuitemcheckbox: 'menu item check box',
  menuitemradio: 'menu item radio button',
  menu: 'menu',
  menubar: 'menu bar',
  heading: 'heading',
  img: 'graphic',
  image: 'graphic',
  navigation: 'navigation landmark',
  main: 'main landmark',
  banner: 'banner landmark',
  contentinfo: 'content info landmark',
  complementary: 'complementary landmark',
  region: 'region',
  form: 'form',
  search: 'search landmark',
  list: 'list',
  listitem: 'list item',
  table: 'table',
  grid: 'grid',
  row: 'row',
  cell: 'cell',
  columnheader: 'column header',
  rowheader: 'row header',
  dialog: 'dialog',
  alertdialog: 'alert dialog',
  alert: 'alert',
  status: 'status',
  progressbar: 'progress bar',
  separator: 'separator',
  tree: 'tree view',
  treeitem: 'tree view item',
  article: 'article',
  figure: 'figure',
  iframe: 'frame',
};

/** Roles with nothing to say on their own: a screen reader only reads their text. */
const SILENT_ROLES = new Set(['generic', 'none', 'presentation', 'paragraph', 'text', 'group', 'StaticText', 'document']);

/** "Email, edit, required, demo@shop.test" — roughly what NVDA or JAWS say. */
export function announce(e: Pick<A11yElement, 'role' | 'name' | 'states' | 'level' | 'value' | 'description'>): string {
  const word = SILENT_ROLES.has(e.role) ? '' : (ROLE_WORDS[e.role] ?? e.role);
  const parts = [
    e.name.trim(),
    word && e.level !== undefined ? `${word} level ${e.level}` : word,
    ...e.states,
    e.value !== undefined && e.value !== '' && e.value !== e.name ? e.value : '',
    e.description ?? '',
  ].filter(Boolean);
  return parts.join(', ') || (word ? word : '(nothing)');
}

function readingKind(role: string): ReadingKind {
  if (role === 'heading') return 'heading';
  if (['navigation', 'main', 'banner', 'contentinfo', 'complementary', 'region', 'form', 'search'].includes(role)) return 'landmark';
  if (role === 'link') return 'link';
  if (['textbox', 'searchbox', 'checkbox', 'radio', 'combobox', 'listbox', 'switch', 'slider', 'spinbutton'].includes(role)) return 'field';
  if (['button', 'menuitem', 'tab', 'menuitemcheckbox', 'menuitemradio'].includes(role)) return 'button';
  if (role === 'img' || role === 'image') return 'image';
  if (role === 'list' || role === 'listitem') return 'list';
  if (['table', 'grid', 'row', 'cell', 'columnheader', 'rowheader'].includes(role)) return 'table';
  if (role === 'text' || role === 'paragraph') return 'text';
  return 'other';
}

// ── Playwright ARIA snapshots → reading order ────────────────────────────

const LINE = /^(\s*)- (.*)$/;

/**
 * Parses Playwright's `ariaSnapshot()` YAML (`- link "Sign in":`, `- heading
 * "Cart" [level=1]`, `- text: Hello`, `- /url: /cart`) into reading items.
 */
export function parseAriaSnapshot(yaml: string): ReadingItem[] {
  const items: ReadingItem[] = [];
  for (const raw of yaml.split(/\r?\n/)) {
    const m = LINE.exec(raw);
    if (!m) continue;
    const depth = Math.floor(m[1]!.length / 2);
    let rest = m[2]!;
    // Properties of the item above: "- /url: /cart", "- /placeholder: Email".
    if (rest.startsWith('/')) {
      const prop = /^\/(\w+): ?(.*)$/.exec(rest);
      const parent = items.at(-1);
      if (prop && parent && prop[1] === 'url') parent.url = unquote(prop[2]!);
      continue;
    }
    // Plain text: "- text: Hello" or just "- Hello"? (Playwright always prefixes text:)
    let role = '';
    let name = '';
    let value: string | undefined;
    const roleMatch = /^([A-Za-z]+)/.exec(rest);
    if (!roleMatch) continue;
    role = roleMatch[1]!;
    rest = rest.slice(role.length);
    const nameMatch = /^ "((?:[^"\\]|\\.)*)"/.exec(rest);
    if (nameMatch) {
      name = nameMatch[1]!.replace(/\\(.)/g, '$1');
      rest = rest.slice(nameMatch[0].length);
    } else {
      const regexName = /^ \/((?:[^/\\]|\\.)*)\//.exec(rest);
      if (regexName) {
        name = regexName[1]!;
        rest = rest.slice(regexName[0].length);
      }
    }
    const states: string[] = [];
    let level: number | undefined;
    for (const attr of rest.matchAll(/\[([\w-]+)(?:=([^\]]*))?\]/g)) {
      const [, key, val] = attr;
      if (key === 'level') level = Number(val);
      else if (key === 'checked') states.push(val === 'false' ? 'not checked' : val === 'mixed' ? 'half checked' : 'checked');
      else if (key === 'expanded') states.push(val === 'false' ? 'collapsed' : 'expanded');
      else if (key === 'pressed') states.push(val === 'false' ? 'not pressed' : 'pressed');
      else if (key === 'selected') states.push('selected');
      else if (key === 'disabled') states.push('unavailable');
      else if (key === 'active' || key === 'ref' || key === 'cursor') continue;
      else if (key) states.push(key);
    }
    const colon = rest.indexOf(':');
    if (colon >= 0) {
      const after = rest.slice(colon + 1).trim();
      if (after) value = unquote(after);
    }
    if (role === 'text') {
      items.push({ role: 'text', name: value ?? '', states: [], kind: 'text', depth, announcement: value ?? '' });
      continue;
    }
    const item: ReadingItem = { role, name, states, kind: readingKind(role), depth, announcement: '' };
    if (level !== undefined) item.level = level;
    if (value !== undefined) {
      // "- paragraph: Some text" or "- textbox "Email": typed value"
      if (item.kind === 'field') item.value = value;
      else if (!item.name) item.name = value;
    }
    item.announcement = announce(item);
    items.push(item);
  }
  return items;
}

function unquote(s: string): string {
  const t = s.trim();
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) return t.slice(1, -1).replace(/\\(.)/g, '$1');
  return t;
}

// ── checks on the reading order ──────────────────────────────────────────

/** Heading levels that skip (h1 → h3), no h1, and links with the same name going to different places. */
export function readingFindings(items: ReadingItem[]): A11yFinding[] {
  const out: A11yFinding[] = [];
  const headings = items.filter((i) => i.kind === 'heading' && i.level !== undefined);
  if (items.length > 0 && !headings.some((h) => h.level === 1)) {
    out.push({
      id: 'no-h1',
      source: 'reading',
      impact: 'moderate',
      wcag: ['1.3.1 Info and Relationships'],
      help: 'The page has no level-1 heading: screen reader users jump by headings to find the main content.',
      nodes: [],
    });
  }
  const skips = headings.filter((h, i) => i > 0 && h.level! > headings[i - 1]!.level! + 1);
  if (skips.length) {
    out.push({
      id: 'heading-skip',
      source: 'reading',
      impact: 'moderate',
      wcag: ['1.3.1 Info and Relationships'],
      help: 'Heading levels skip (e.g. a level 3 right after a level 1): the outline looks like something is missing.',
      nodes: skips.map((h) => {
        const prev = headings[headings.indexOf(h) - 1]!;
        return { label: `“${h.name}”: level ${h.level} after level ${prev.level}`, locator: roleLocator(h) };
      }),
    });
  }
  const byName = new Map<string, Set<string>>();
  for (const l of items.filter((i) => i.kind === 'link' && i.name && i.url)) {
    const key = l.name.trim().toLowerCase();
    byName.set(key, (byName.get(key) ?? new Set()).add(l.url!));
  }
  const ambiguous = [...byName].filter(([, urls]) => urls.size > 1);
  if (ambiguous.length) {
    out.push({
      id: 'ambiguous-link',
      source: 'reading',
      impact: 'minor',
      wcag: ['2.4.4 Link Purpose (In Context)'],
      help: 'Links with the same text go to different places: in a list of links they can’t be told apart.',
      nodes: ambiguous.map(([name, urls]) => ({ label: `“${name}” → ${[...urls].join(', ')}` })),
    });
  }
  return out;
}

/** A Playwright locator for an item (getByRole), to find it on the page again. */
export function roleLocator(e: Pick<A11yElement, 'role' | 'name'>): string {
  return e.name ? `getByRole(${JSON.stringify(e.role)}, { name: ${JSON.stringify(e.name)}, exact: true })` : `getByRole(${JSON.stringify(e.role)})`;
}

// ── WCAG ─────────────────────────────────────────────────────────────────

const CRITERIA: Record<string, string> = {
  '1.1.1': 'Non-text Content',
  '1.2.1': 'Audio-only and Video-only',
  '1.2.2': 'Captions',
  '1.3.1': 'Info and Relationships',
  '1.3.2': 'Meaningful Sequence',
  '1.3.5': 'Identify Input Purpose',
  '1.4.1': 'Use of Color',
  '1.4.2': 'Audio Control',
  '1.4.3': 'Contrast (Minimum)',
  '1.4.4': 'Resize Text',
  '1.4.10': 'Reflow',
  '1.4.11': 'Non-text Contrast',
  '1.4.12': 'Text Spacing',
  '2.1.1': 'Keyboard',
  '2.1.2': 'No Keyboard Trap',
  '2.2.1': 'Timing Adjustable',
  '2.2.2': 'Pause, Stop, Hide',
  '2.4.1': 'Bypass Blocks',
  '2.4.2': 'Page Titled',
  '2.4.3': 'Focus Order',
  '2.4.4': 'Link Purpose (In Context)',
  '2.4.6': 'Headings and Labels',
  '2.4.7': 'Focus Visible',
  '2.4.11': 'Focus Not Obscured (Minimum)',
  '2.5.3': 'Label in Name',
  '2.5.8': 'Target Size (Minimum)',
  '3.1.1': 'Language of Page',
  '3.1.2': 'Language of Parts',
  '3.3.1': 'Error Identification',
  '3.3.2': 'Labels or Instructions',
  '4.1.2': 'Name, Role, Value',
  '4.1.3': 'Status Messages',
};

/** axe tags (wcag143) → "1.4.3 Contrast (Minimum)". */
export function wcagFromTags(tags: string[]): string[] {
  const out: string[] = [];
  for (const t of tags) {
    const m = /^wcag(\d)(\d)(\d+)$/.exec(t);
    if (!m) continue;
    out.push(criterion(`${m[1]}.${m[2]}.${m[3]}`));
  }
  return [...new Set(out)];
}

/** "1.4.3" → "1.4.3 Contrast (Minimum)". */
function criterion(id: string): string {
  return CRITERIA[id] ? `${id} ${CRITERIA[id]}` : id;
}

/** What each tab stop problem means, and which criterion it fails. */
export const TAB_ISSUES: Record<TabStopIssue, { label: string; help: string; wcag: string }> = {
  'no-name': { label: 'No name', help: 'A screen reader only says what it is (“button”), not what it does.', wcag: '4.1.2' },
  'not-visible': { label: 'Can’t be seen', help: 'Focus lands on something that isn’t visible on the screen.', wcag: '2.4.11' },
  'no-focus-indicator': { label: 'No focus outline', help: 'Nothing changes on screen when it gets focus: sighted keyboard users lose their place.', wcag: '2.4.7' },
  'positive-tabindex': { label: 'tabindex > 0', help: 'Moves it ahead of the page’s natural order; keyboard users jump around.', wcag: '2.4.3' },
  'generic-role': { label: 'No role', help: 'Focusable, but it isn’t a button, link or field: a screen reader can’t say what it is.', wcag: '4.1.2' },
  trap: { label: 'Keyboard trap', help: 'Tab doesn’t move on from here: keyboard users are stuck.', wcag: '2.1.2' },
};

// ── the app's report (the Accessibility tab) ─────────────────────────────

/** Where an issue is: a screen of a routine (or one of its variants) on a size, in its latest run. */
export interface A11yPlace {
  routineId: string;
  routineName: string;
  variant?: { id: string; name: string };
  checkpoint: string;
  step: number;
  url: string;
  deviceId: string;
  runId: string;
  testId: string;
  nodes: A11yFinding['nodes'];
  more?: number;
  /** An Android run's picture of that screen (a file of the run). */
  picture?: string;
  /** Right after typing ("Typing in Email"): the keyboard open. */
  typing?: string;
}

/** One rule broken somewhere in the app, with every place it is. */
export interface A11yIssue extends Omit<A11yFinding, 'nodes' | 'more'> {
  places: A11yPlace[];
}

export interface A11yReport {
  /** Worst first, then the most places. */
  issues: A11yIssue[];
  /** Screens checked (routine × variant × size × checkpoint) and the runs they're from. */
  screens: number;
  runs: number;
  /** The newest run it's from. */
  checkedAt?: number;
}

/**
 * The app's accessibility issues (or, with `pick`, its layout problems) from
 * the latest run of each routine (and variant) on each size that checked its
 * screens.
 */
export function a11yReport(runs: RunInfo[], pick: (screen: A11yScreen) => A11yFinding[] = (s) => s.findings): A11yReport {
  const latest = new Map<string, { run: RunInfo; device: RunInfo['devices'][number]; test: RunInfo['devices'][number]['tests'][number] }>();
  for (const run of [...runs].sort((a, b) => b.createdAt - a.createdAt)) {
    for (const device of run.devices) {
      for (const test of device.tests) {
        if (!test.a11y) continue;
        const key = `${run.routineId}|${run.variant?.id ?? ''}|${device.device.id}`;
        if (!latest.has(key)) latest.set(key, { run, device, test });
      }
    }
  }
  const issues = new Map<string, A11yIssue>();
  let screens = 0;
  for (const { run, device, test } of latest.values()) {
    for (const screen of test.a11y!) {
      screens++;
      for (const f of pick(screen)) {
        const { nodes, more, ...rule } = f;
        const issue = issues.get(f.id) ?? { ...rule, places: [] };
        issue.places.push({
          routineId: run.routineId,
          routineName: run.routineName,
          ...(run.variant ? { variant: run.variant } : {}),
          checkpoint: screen.checkpoint,
          step: screen.step,
          url: screen.url,
          deviceId: device.device.id,
          runId: run.id,
          testId: test.id,
          nodes,
          ...(more ? { more } : {}),
          ...(screen.picture ? { picture: screen.picture } : {}),
          ...(screen.typing ? { typing: screen.typing } : {}),
        });
        issues.set(f.id, issue);
      }
    }
  }
  const order = { critical: 0, serious: 1, moderate: 2, minor: 3 };
  const runIds = new Set([...latest.values()].map((l) => l.run.id));
  const newest = Math.max(0, ...[...latest.values()].map((l) => l.run.createdAt));
  return {
    issues: [...issues.values()].sort((a, b) => order[a.impact] - order[b.impact] || b.places.length - a.places.length),
    screens,
    runs: runIds.size,
    ...(newest ? { checkedAt: newest } : {}),
  };
}

/** A routine's screens (what a run checks): each checkpoint with steps, by the index of its last step. */
export function screensOf(steps: { action: string; name?: string }[]): { checkpoint: string; step: number }[] {
  const out: { checkpoint: string; step: number }[] = [];
  let name = 'Start';
  let last = -1;
  const close = () => last >= 0 && out.push({ checkpoint: name, step: last });
  steps.forEach((s, i) => {
    if (s.action === 'checkpoint') {
      close();
      name = s.name ?? name;
      last = -1;
    } else last = i;
  });
  close();
  return out;
}
