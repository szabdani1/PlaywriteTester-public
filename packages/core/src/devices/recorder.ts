// Records what the user does in a live session as flow steps.
//
// Every click from the UI passes through the daemon before it reaches the page,
// so the recorder can look at the element under the pointer *before* the click
// changes anything, and ask Playwright for a resilient locator for it
// (locator.normalize(): the same generator codegen uses). Locators describe
// what an element is (role + name, label, test id, text), never where it is,
// so a flow recorded on desktop also runs on phones.
//
// Covered: clicks (left/right/double), typing (sensitive fields become secrets;
// an account's username, password and 2FA code become its variables),
// Enter/Escape, dropdowns, checkboxes, hover-only menus, drag and drop, range
// sliders, file uploads, and all of it inside iframes (also cross-origin ones).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { accountToken, API_RESOURCE_TYPES, endpointOf, variantStart, type FlowStep, type Variant, type RecorderAnswer, type RecorderMode, type RecorderPrompt, type RecorderState, type StepRequest, type StepRunState } from '@pwt/shared';
import { buildLocator, runFlowSteps } from '@pwt/shared/instrument';
import type { FileChooser, Page, Request } from 'playwright';
import type { Logger } from '../logs.ts';
import type { SecretStore } from '../secrets.ts';
import type { InputInterceptor } from './driver.ts';
import { focusedFrame, frameAt, inspect, locatorForAttr, MARK, type Inspected } from './recorder-targets.ts';

const HOVER_MARK = 'data-pwt-hov';
const FILL_DEBOUNCE_MS = 400;
/** Pointer travel (px) between press and release that makes it a drag rather than a click. */
const DRAG_DISTANCE = 8;
const DOUBLE_CLICK_MS = 500;
const KEYS_RECORDED_AS_PRESS = new Set(['Enter', 'Escape']);
/** How long after a request starts the step that made it is known while recording (the click is written down after the page got it). */
const REQUEST_SETTLE_MS = 400;
/** A request this long after the last recorded step isn't its (the page loading, polling). */
const STEP_REQUEST_MS = 5_000;

export interface RecorderDeps {
  sessionId: string;
  page: () => Page;
  /** Entry URL of the environment; recorded URLs are made relative to it. */
  baseUrl: () => string | undefined;
  emit: (state: RecorderState) => void;
  prompt: (prompt: RecorderPrompt | null) => void;
  log: Logger;
  secrets: SecretStore;
  /** workspace/flows: uploaded files go to <filesDir>/files and steps refer to "files/<name>". */
  filesDir: string;
  /** The accounts: typing one's username, password or a current 2FA code records its variable instead. */
  /** A variable's text as it's typed: {anna.password} from the secrets, {anna.code} a fresh code, {run}… */
  fill?: (text: string) => Promise<string>;
  /** The accounts: their username, password and 2FA codes of the last minute (`codeTyped` marks one used up). */
  accounts?: () => { id: string; username: string; password?: string; recentCodes: () => string[]; codeTyped: (code: string) => void }[];
}

interface PendingDown {
  info: Inspected;
  x: number;
  y: number;
  /** Locator of the element whose hover reveals the target, if it's in a hover-only menu. */
  hover: string | null;
}

export class Recorder implements InputInterceptor {
  private state: RecorderState;
  private fillTimer?: NodeJS.Timeout;
  /** Set by typing; a fill is only recorded when something was actually typed. */
  private fillDirty = false;
  private hoverBusy = false;
  /** While the UI shows a prompt (dropdown picker, check menu, upload), keys are not recorded. */
  private prompting = false;
  /** The variables to type are offered for the field just clicked (typing by hand closes the offer). */
  private offering = false;
  private pendingDown: PendingDown | null = null;
  private lastClickAt = 0;
  /** The click step recorded by the most recent pointer release, if any. */
  private lastUpClick: FlowStep | null = null;
  private lastPoint = { x: 0, y: 0 };
  private chooser: FileChooser | null = null;
  private chooserPages = new WeakSet<Page>();
  /** API requests by the step that made them (recording: the last step; a replay: the step it's running). */
  private requests = new Map<number, StepRequest[]>();
  private requestPages = new WeakSet<Page>();
  private requestStep = new WeakMap<Request, Promise<number>>();
  /** The step a replay is running now. */
  private playing: number | null = null;
  /** When a step was last recorded: requests long after it (the page loading, polling) aren't its. */
  private lastStepAt = 0;
  /** A variant's changes are in place: what requests get now isn't the backend's. */
  private changing = false;

  constructor(private deps: RecorderDeps) {
    this.state = { sessionId: deps.sessionId, active: false, mode: 'record', steps: [] };
  }

  getState(): RecorderState {
    return this.state;
  }

  // ── controls ─────────────────────────────────────────────────────────────

  start(steps: FlowStep[] = []) {
    this.requests.clear();
    this.lastStepAt = 0;
    this.state = { ...this.state, active: true, mode: 'record', steps: [...steps], replay: undefined, requests: {}, variant: undefined };
    this.watchFileChooser();
    this.watchRequests();
    // A new recording starts where the browser is.
    if (steps.length === 0) this.push({ action: 'goto', url: this.relativeUrl(this.page().url()) });
    else this.changed();
  }

  stop() {
    clearTimeout(this.fillTimer);
    void this.clearHover();
    this.state = { ...this.state, active: false };
    this.prompt(null);
    this.changed();
  }

  setMode(mode: RecorderMode) {
    if (mode !== 'assert') void this.clearHover();
    this.state = { ...this.state, mode };
    this.prompt(null);
    this.changed();
  }

  setSteps(steps: FlowStep[]) {
    this.remapRequests(this.state.steps, steps);
    this.state = { ...this.state, steps: this.withCalls(steps), replay: undefined, requests: Object.fromEntries(this.requests) };
    this.changed();
  }

  /** The checks of the variant being shown, as edited. */
  setVariantSteps(steps: FlowStep[]) {
    if (!this.state.variant) return;
    this.state = { ...this.state, variant: { ...this.state.variant, steps } };
    this.changed();
  }

  /**
   * Shows a variant: replays the steps up to the first that makes one of its
   * requests, puts its changes in place (`apply`), plays that step; what's
   * recorded then (checks of what the page shows) is the variant's.
   */
  async showVariant(opts: { variant: Variant; inputs: Record<string, string>; fill: (text: string) => Promise<string>; apply: (on: boolean) => Promise<void> }) {
    if (this.state.replay?.running) return;
    const { variant } = opts;
    const start = variantStart(this.state, variant);
    this.state = { ...this.state, variant: { id: variant.id, name: variant.name, changes: variant.changes, steps: [...variant.expect], ready: false }, mode: 'paused' };
    this.changed();
    try {
      if (start < 0) throw new Error(`none of the steps makes ${variant.changes.map((c) => c.request).join(' or ')}: replay the routine so its steps note their requests`);
      this.changing = false;
      await opts.apply(false);
      await this.play(this.state.steps.slice(0, start), opts, { fresh: true });
      // What the page gets now is the variant's, not the backend's: not noted as the step's.
      this.changing = true;
      await opts.apply(true);
      await this.play([this.state.steps[start]!], opts, { fresh: false, from: start });
      this.state = { ...this.state, variant: { ...this.state.variant!, ready: true }, mode: 'assert' };
    } catch (err) {
      this.state = { ...this.state, variant: this.state.variant && { ...this.state.variant, error: (err as Error).message.split('\n')[0] } };
    }
    this.changed();
  }

  /** Back to the routine's own steps; returns the variant's checks. */
  async endVariant(apply: (on: boolean) => Promise<void>): Promise<FlowStep[]> {
    const steps = this.state.variant?.steps ?? [];
    await apply(false).catch(() => {});
    this.changing = false;
    this.state = { ...this.state, variant: undefined, mode: 'record' };
    this.prompt(null);
    this.changed();
    return steps;
  }

  addCheckpoint(name: string) {
    this.push({ action: 'checkpoint', name });
  }

  /** "URL is …" check for the page as it is now. */
  addUrlCheck() {
    this.push({ action: 'expect', assert: 'url', value: this.relativeUrl(this.page().url()) });
  }

  async answer(answer: RecorderAnswer, pending: RecorderPrompt | null) {
    this.prompt(null);
    if (!pending) return;
    if (answer.kind === 'cancel') {
      this.chooser = null;
      return;
    }
    if (answer.kind === 'type' && pending.kind === 'type') {
      // The real text goes into the page; the step keeps the variable.
      const text = this.deps.fill ? await this.deps.fill(answer.value) : answer.value;
      await buildLocator(this.page(), pending.target).fill(text);
      this.fillDirty = false;
      this.upsertFill(pending.target, answer.input ? { action: 'fill', target: pending.target, input: answer.input } : { action: 'fill', target: pending.target, value: answer.value });
    }
    if (answer.kind === 'select' && pending.kind === 'select') {
      await buildLocator(this.page(), pending.target).selectOption(answer.value);
      this.push({ action: 'select', target: pending.target, value: answer.value });
    }
    if (answer.kind === 'assert' && pending.kind === 'assert') {
      this.push({ action: 'expect', assert: answer.assert, target: pending.target, value: answer.value });
    }
    if (answer.kind === 'upload' && pending.kind === 'upload') {
      const files = this.saveUploads(answer.files);
      const chooser = this.chooser;
      this.chooser = null;
      const absolute = files.map((f) => path.join(this.deps.filesDir, f));
      if (chooser) await chooser.setFiles(absolute);
      else await buildLocator(this.page(), pending.target).setInputFiles(absolute);
      this.push({ action: 'upload', target: pending.target, files });
    }
  }

  /** Plays the recorded steps in the live browser, marking each step as it goes; `inputs`: the routine's values, filled in. */
  async replay(inputs: Record<string, string> = {}, fill?: (text: string) => Promise<string>): Promise<void> {
    if (this.state.replay?.running) return;
    // The requests the steps make are seen again.
    this.requests.clear();
    this.state = { ...this.state, requests: {} };
    try {
      await this.play(this.state.steps, { inputs, ...(fill ? { fill } : {}) }, { fresh: true });
    } catch {
      /* the replay's error is in its state */
    }
  }

  /**
   * Plays steps (the routine's, from index `from`), marking each as it goes.
   * `fresh`: like a real run, nothing left over from recording.
   */
  private async play(steps: FlowStep[], values: { inputs: Record<string, string>; fill?: (text: string) => Promise<string> }, opts: { fresh: boolean; from?: number }) {
    const from = opts.from ?? 0;
    const states: Record<number, StepRunState> = opts.fresh ? {} : { ...this.state.replay?.states };
    const update = (patch: Partial<NonNullable<RecorderState['replay']>>) => {
      this.state = { ...this.state, replay: { running: true, states, ...this.state.replay, ...patch } };
      this.changed();
    };
    update({ running: true, states, error: undefined });
    try {
      const page = this.page();
      this.watchRequests();
      if (opts.fresh) {
        await page.context().clearCookies();
        await page
          .evaluate(() => {
            localStorage.clear();
            sessionStorage.clear();
          })
          .catch(() => {}); // about:blank and opaque origins have no storage
      }
      page.setDefaultTimeout(10_000);
      await runFlowSteps(page, steps, {
        group: async (_name, body) => body(),
        baseURL: this.deps.baseUrl(),
        secrets: this.deps.secrets.all(),
        filesDir: this.deps.filesDir,
        inputs: values.inputs,
        ...(values.fill ? { fill: values.fill } : {}),
        onStep: (index, s) => {
          states[from + index] = s;
          if (s === 'running') this.playing = from + index;
          update({ states: { ...states } });
        },
      });
      // Answers arrive a moment after the step that asked.
      await page.waitForLoadState('networkidle', { timeout: 3_000 }).catch(() => {});
      update({ running: false });
    } catch (err) {
      update({ running: false, error: (err as Error).message.split('\n')[0] });
      throw err;
    } finally {
      this.playing = null;
    }
  }

  // ── input interception ──────────────────────────────────────────────────

  async pointerDown(x: number, y: number, button: string): Promise<boolean> {
    if (!this.state.active || this.state.mode === 'paused' || this.state.replay?.running) return false;
    if (this.offering) this.prompt(null);
    this.watchFileChooser();
    this.watchRequests();
    this.lastPoint = { x, y };
    await this.flushFill();
    const hit = await frameAt(this.page(), x, y).catch(() => null);
    const info = hit
      ? await inspect(this.page(), hit).catch((err) => {
          this.deps.log.warn(`recorder: could not identify the element: ${(err as Error).message.split('\n')[0]}`);
          return null;
        })
      : null;

    if (this.state.mode === 'assert') {
      if (button === 'left' && info) {
        this.prompt({ kind: 'assert', target: info.target, text: info.text, value: info.value, count: info.count, x: info.x, y: info.y });
      }
      return true; // picking, not clicking
    }
    if (!info) return false;
    if (button === 'right') {
      if (info.tag !== 'html' && info.tag !== 'body') this.push({ action: 'click', target: info.target, button: 'right' });
      return false;
    }
    if (button !== 'left') return false;
    if (info.tag === 'select') {
      // Native dropdowns don't render in the streamed screen: the UI shows its own picker.
      this.prompt({ kind: 'select', target: info.target, options: info.options ?? [], x: info.x, y: info.y });
      return true;
    }
    if (info.editable) {
      // Focusing a field: typing becomes a "fill" step, or pick a variable to type.
      if (info.tag !== 'select') this.prompt({ kind: 'type', target: info.target, x: info.x, y: info.y });
      return false;
    }

    // Hover-only menus must be checked now, before the click changes anything.
    const hover =
      info.clickable && info.floating && hit!.frame === this.page().mainFrame()
        ? await this.hoverTrigger(info, x, y).catch(() => null)
        : null;
    // Click or drag is decided on release.
    this.pendingDown = { info, x, y, hover };
    return false;
  }

  async pointerUp(x: number, y: number, button: string): Promise<void> {
    const down = this.pendingDown;
    this.pendingDown = null;
    this.lastUpClick = null;
    if (!down || button !== 'left' || !this.recording()) return;
    const { info } = down;

    if (info.tag === 'input' && info.type === 'range') {
      const value = await buildLocator(this.page(), info.target).inputValue().catch(() => null);
      if (value !== null) this.upsertFill(info.target, { action: 'fill', target: info.target, value });
      return;
    }

    if (Math.hypot(x - down.x, y - down.y) > DRAG_DISTANCE) {
      if (!info.draggable) return; // selecting text or panning: not a step
      const hit = await frameAt(this.page(), x, y).catch(() => null);
      const drop = hit ? await inspect(this.page(), hit, { drop: true }).catch(() => null) : null;
      const source = info.dragTarget ?? info.target;
      if (drop && drop.target !== source) this.push({ action: 'drag', target: source, to: drop.target });
      return;
    }

    if (!info.clickable) return; // background or plain text: reaches the page but isn't a step
    if (info.tag === 'input' && info.type === 'file') return; // the file chooser handler records an upload instead
    const last = this.target().at(-1);
    if (down.hover && !(last?.action === 'hover' && last.target === down.hover)) this.push({ action: 'hover', target: down.hover });
    if (info.checkable) {
      this.push({ action: 'check', target: info.target, checked: info.checkable === 'radio' ? true : !info.checked });
      return;
    }
    if (
      last?.action === 'click' &&
      last.target === info.target &&
      !last.button &&
      !last.double &&
      Date.now() - this.lastClickAt < DOUBLE_CLICK_MS
    ) {
      this.setTarget([...this.target().slice(0, -1), { ...last, double: true }]);
      this.lastClickAt = 0;
      return;
    }
    const step: FlowStep = { action: 'click', target: info.target };
    this.push(step);
    this.lastUpClick = step;
    this.lastClickAt = Date.now();
  }

  pointerMove(x: number, y: number) {
    if (!this.state.active || this.state.mode !== 'assert' || this.hoverBusy) return;
    this.hoverBusy = true;
    // Outline the element under the pointer (in whatever frame it is) so it's clear what a check would target.
    void frameAt(this.page(), x, y)
      .then((hit) =>
        hit.frame.evaluate(
          ({ x, y }) => {
            const el = document.elementFromPoint(x, y);
            let box = document.getElementById('__pwt_hover');
            if (!box) {
              box = document.createElement('div');
              box.id = '__pwt_hover';
              box.style.cssText =
                'position:fixed;pointer-events:none;z-index:2147483647;outline:2px solid #8b7cf6;background:rgba(139,124,246,.15);border-radius:3px;transition:all .05s';
              document.documentElement.appendChild(box);
            }
            if (!el || el === box) return;
            const r = el.getBoundingClientRect();
            Object.assign(box.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
          },
          { x: hit.x, y: hit.y },
        ),
      )
      .catch(() => {})
      .finally(() => (this.hoverBusy = false));
  }

  async beforeKey(key: string) {
    if (!this.recording()) return;
    if (KEYS_RECORDED_AS_PRESS.has(key) || key === 'Tab') await this.flushFill();
  }

  afterKey(key: string) {
    if (this.offering) this.prompt(null);
    if (!this.recording()) return;
    if (KEYS_RECORDED_AS_PRESS.has(key)) {
      void this.focusedTarget().then((target) => this.push({ action: 'press', target: target ?? undefined, key }));
      return;
    }
    if ([...key].length === 1 || key === 'Backspace' || key === 'Delete') this.scheduleFill();
  }

  afterText() {
    if (this.offering) this.prompt(null);
    if (this.recording()) this.scheduleFill();
  }

  navigated(kind: 'goto' | 'back' | 'forward' | 'reload', url: string) {
    if (!this.recording()) return;
    if (kind === 'goto') this.push({ action: 'goto', url: this.relativeUrl(url) });
    if (kind === 'back') this.push({ action: 'goBack' });
    if (kind === 'reload') this.push({ action: 'reload' });
  }

  // ── steps ───────────────────────────────────────────────────────────────

  private page() {
    return this.deps.page();
  }

  private recording() {
    return this.state.active && this.state.mode === 'record' && !this.state.replay?.running && !this.prompting;
  }

  private prompt(prompt: RecorderPrompt | null) {
    // Offering variables to type doesn't stop typing by hand.
    this.offering = prompt?.kind === 'type';
    this.prompting = prompt !== null && !this.offering;
    this.deps.prompt(prompt);
  }

  /** The steps new ones go to: the routine's, or (showing a variant) the variant's. */
  private target(): FlowStep[] {
    return this.state.variant ? this.state.variant.steps : this.state.steps;
  }

  private setTarget(steps: FlowStep[]) {
    if (this.state.variant) this.state = { ...this.state, variant: { ...this.state.variant, steps } };
    else this.state = { ...this.state, steps, replay: undefined };
    this.lastStepAt = Date.now();
    this.changed();
  }

  private push(step: FlowStep) {
    this.setTarget([...this.target(), step]);
  }

  /** Replaces the last step when it's a fill of the same field, else appends. */
  private upsertFill(target: string, step: FlowStep) {
    const steps = this.target();
    const last = steps.at(-1);
    if (last?.action === 'fill' && last.target === target) {
      if (JSON.stringify(last) === JSON.stringify(step)) return;
      this.setTarget([...steps.slice(0, -1), step]);
    } else {
      this.push(step);
    }
  }

  // ── requests per step ───────────────────────────────────────────────────

  /** Notes the API requests of the current page (the page changes when the device does). */
  private watchRequests() {
    const page = this.page();
    if (this.requestPages.has(page)) return;
    this.requestPages.add(page);
    page.on('request', (req) => {
      if (!API_RESOURCE_TYPES.includes(req.resourceType()) || this.changing) return;
      // In a replay, the request belongs to the step running.
      if (this.playing !== null) {
        this.requestStep.set(req, Promise.resolve(this.playing));
        return;
      }
      // While recording, to the step just recorded: the page gets a click before the recorder writes it down, so a moment later.
      if (!this.state.active || this.state.mode !== 'record' || this.state.variant) return;
      const started = Date.now();
      this.requestStep.set(
        req,
        new Promise((resolve) => setTimeout(() => resolve(this.state.variant || started - this.lastStepAt > STEP_REQUEST_MS ? -1 : this.state.steps.length - 1), REQUEST_SETTLE_MS)),
      );
    });
    page.on('requestfinished', (req) => void this.noteRequest(req, false));
    page.on('requestfailed', (req) => void this.noteRequest(req, true));
  }

  private async noteRequest(req: Request, failed: boolean) {
    const index = await this.requestStep.get(req);
    if (index === undefined || index < 0) return;
    const endpoint = endpointOf(req.method(), req.url(), this.deps.baseUrl());
    if (!endpoint) return;
    const response = failed ? null : await req.response().catch(() => null);
    const headers = response ? await response.allHeaders().catch(() => response.headers()) : undefined;
    const contentType = headers?.['content-type'];
    const body = response && contentType && /json|text/.test(contentType) ? (await response.text().catch(() => '')).slice(0, 8_000) : undefined;
    const sent = req.postData();
    const list = this.requests.get(index) ?? [];
    const known = list.find((r) => r.key === endpoint.key);
    const seen: StepRequest = {
      key: endpoint.key,
      url: req.url(),
      count: (known?.count ?? 0) + 1,
      ...(sent ? { requestBody: this.deps.secrets.redact(sent).slice(0, 8_000) } : {}),
      ...(response ? { status: response.status() } : {}),
      ...(failed ? { failed: true } : {}),
      ...(headers ? { headers: keptHeaders(headers) } : {}),
      ...(body !== undefined ? { body } : {}),
      ...(contentType ? { contentType } : {}),
    };
    this.requests.set(index, known ? list.map((r) => (r === known ? seen : r)) : [...list, seen]);
    this.state = { ...this.state, steps: this.withCalls(this.state.steps), requests: Object.fromEntries(this.requests) };
    this.changed();
  }

  /** The steps, each noting the requests it was seen making (those not seen keep what they noted). */
  private withCalls(steps: FlowStep[]): FlowStep[] {
    return steps.map((step, i) => {
      const seen = this.requests.get(i);
      if (!seen?.length) return step;
      const calls = seen.map((r) => r.key);
      return JSON.stringify(step.calls) === JSON.stringify(calls) ? step : { ...step, calls };
    });
  }

  /** Steps moved, edited or deleted: their requests follow them (by their content). */
  private remapRequests(before: FlowStep[], after: FlowStep[]) {
    if (!this.requests.size) return;
    const taken = new Set<number>();
    const next = new Map<number, StepRequest[]>();
    for (const [index, calls] of this.requests) {
      const text = JSON.stringify(before[index]);
      // The same step where it was, or where it moved; an edited step keeps its place.
      const same = JSON.stringify(after[index]) === text ? index : after.findIndex((s, i) => !taken.has(i) && JSON.stringify(s) === text);
      const at = same >= 0 ? same : before.length === after.length ? index : -1;
      if (at < 0) continue;
      taken.add(at);
      next.set(at, calls);
    }
    this.requests = next;
  }

  private changed() {
    this.deps.emit(this.state);
  }

  private scheduleFill() {
    this.fillDirty = true;
    clearTimeout(this.fillTimer);
    this.fillTimer = setTimeout(() => void this.flushFill(), FILL_DEBOUNCE_MS);
  }

  /**
   * Turns what was typed into the focused field into a "fill" step. Passwords,
   * card numbers and the like are stored as named secrets instead of values.
   */
  private async flushFill() {
    clearTimeout(this.fillTimer);
    this.fillTimer = undefined;
    if (!this.fillDirty) return;
    this.fillDirty = false;
    try {
      await this.recordFill();
    } catch (err) {
      // The page navigated or closed while we read the field: nothing to record.
      this.deps.log.warn(`recorder: could not read what was typed: ${(err as Error).message.split('\n')[0]}`);
    }
  }

  private async recordFill() {
    const frame = await focusedFrame(this.page());
    const field = await frame
      .evaluate((mark) => {
        const el = document.activeElement as HTMLInputElement | HTMLTextAreaElement | HTMLElement | null;
        if (!el || el === document.body) return null;
        const input = el as HTMLInputElement;
        const type = (input.type ?? '').toLowerCase();
        const editable =
          el instanceof HTMLTextAreaElement ||
          (el instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'range', 'color'].includes(type)) ||
          el.isContentEditable;
        if (!editable) return null;
        el.setAttribute(mark, '');
        const autocomplete = (input.autocomplete ?? '').toLowerCase();
        const name = input.name || input.id || el.getAttribute('aria-label') || '';
        const byAutocomplete: Record<string, string> = {
          'current-password': 'password',
          'new-password': 'password',
          'one-time-code': 'one-time-code',
          'cc-number': 'card-number',
          'cc-csc': 'card-cvc',
          'cc-exp': 'card-expiry',
        };
        const sensitive =
          type === 'password' ||
          autocomplete in byAutocomplete ||
          /pass(word)?|secret|token|otp|\bpin\b|cvc|cvv|card.?num/i.test(name);
        return {
          value: 'value' in el ? (el as HTMLInputElement).value : el.innerText,
          sensitive,
          hint: byAutocomplete[autocomplete] ?? (type === 'password' ? 'password' : name || 'secret'),
        };
      }, MARK)
      .catch(() => null);
    if (!field) return;
    const target = await locatorForAttr(this.page(), frame, MARK);
    if (!target) return;

    // An account's username, password or current 2FA code: its variable, never the value.
    const variable = this.accountVariable(field.value);
    if (variable) {
      this.upsertFill(target, { action: 'fill', target, value: variable });
      return;
    }
    if (!field.sensitive) {
      this.upsertFill(target, { action: 'fill', target, value: field.value });
      return;
    }
    const last = this.target().at(-1);
    const name =
      last?.action === 'fill' && last.target === target && last.secret
        ? last.secret
        : this.deps.secrets.nameFor(field.hint, field.value);
    this.deps.secrets.set(name, field.value);
    this.upsertFill(target, { action: 'fill', target, secret: name });
  }

  /** The variable of an account's value, e.g. {anna.password}, if this is one. */
  private accountVariable(value: string): string | undefined {
    if (!value) return undefined;
    for (const a of this.deps.accounts?.() ?? []) {
      if (value === a.username) return accountToken(a.id, 'username');
      if (a.password !== undefined && value === a.password) return accountToken(a.id, 'password');
      if (/^\d{6,8}$/.test(value) && a.recentCodes().includes(value)) {
        a.codeTyped(value);
        return accountToken(a.id, 'code');
      }
    }
    return undefined;
  }

  private async focusedTarget(): Promise<string | null> {
    const frame = await focusedFrame(this.page());
    const marked = await frame
      .evaluate((mark) => {
        const el = document.activeElement;
        if (!el || el === document.body) return false;
        el.setAttribute(mark, '');
        return true;
      }, MARK)
      .catch(() => false);
    return marked ? locatorForAttr(this.page(), frame, MARK) : null;
  }

  // ── uploads ─────────────────────────────────────────────────────────────

  /** Listens for file choosers on the current page (the page changes when the device does). */
  private watchFileChooser() {
    const page = this.page();
    if (this.chooserPages.has(page)) return;
    this.chooserPages.add(page);
    page.on('filechooser', (chooser) => void this.onFileChooser(chooser).catch(() => {}));
  }

  private async onFileChooser(chooser: FileChooser) {
    if (!this.state.active || this.state.mode !== 'record') return;
    // The chooser opens during the click's release; let pointerUp record (or skip) that click first.
    for (let i = 0; i < 20 && this.pendingDown; i++) await new Promise((r) => setTimeout(r, 50));
    const el = chooser.element();
    const frame = (await el.ownerFrame()) ?? this.page().mainFrame();
    await el.evaluate((e, mark) => (e as Element).setAttribute(mark, ''), MARK);
    const target = await locatorForAttr(this.page(), frame, MARK);
    if (!target) return;
    const accept = (await el.getAttribute('accept')) ?? undefined;
    // The click that opened the chooser isn't needed: the upload step sets the files directly.
    if (this.lastUpClick && this.target().at(-1) === this.lastUpClick) this.setTarget(this.target().slice(0, -1));
    this.lastUpClick = null;
    this.chooser = chooser;
    this.prompt({ kind: 'upload', target, multiple: chooser.isMultiple(), accept, x: this.lastPoint.x, y: this.lastPoint.y });
  }

  /** Stores uploaded files in workspace/flows/files (reusing identical ones); returns "files/<name>" paths. */
  private saveUploads(files: { name: string; base64: string }[]): string[] {
    const dir = path.join(this.deps.filesDir, 'files');
    mkdirSync(dir, { recursive: true });
    return files.map(({ name, base64 }) => {
      const data = Buffer.from(base64, 'base64');
      const safe = path.basename(name).replace(/[^\w.\- ]+/g, '_') || 'upload';
      const ext = path.extname(safe);
      const stem = safe.slice(0, safe.length - ext.length);
      for (let i = 1; ; i++) {
        const candidate = i === 1 ? safe : `${stem}-${i}${ext}`;
        const file = path.join(dir, candidate);
        if (!existsSync(file)) writeFileSync(file, data);
        else if (!readFileSync(file).equals(data)) continue;
        return `files/${candidate}`;
      }
    });
  }

  // ── hover menus ─────────────────────────────────────────────────────────

  /**
   * If the target only shows while something is hovered (CSS :hover menus),
   * find what: move the pointer away, see if the target disappears, then hover
   * its visible ancestors until it shows again. Returns that element's locator.
   * The pointer ends up back on the target, with the menu open.
   */
  private async hoverTrigger(info: Inspected, x: number, y: number): Promise<string | null> {
    const page = this.page();
    const visible = buildLocator(page, info.target).first();
    // Moving the pointer away could close a click-opened menu that closes on mouse-leave,
    // so only probe when the page's CSS has a :hover rule on one of the target's
    // ancestors (or its stylesheets can't be read). JS hover menus are still handled
    // at run time by auto-reveal.
    const hoverStyled = await visible
      .evaluate((el) => {
        const selectors: string[] = [];
        let unreadable = false;
        const collect = (rules: CSSRuleList) => {
          for (const rule of Array.from(rules)) {
            if (rule instanceof CSSStyleRule && rule.selectorText.includes(':hover')) selectors.push(rule.selectorText);
            else if ('cssRules' in rule) collect((rule as CSSGroupingRule).cssRules);
          }
        };
        for (const sheet of Array.from(document.styleSheets)) {
          try {
            collect(sheet.cssRules);
          } catch {
            unreadable = true; // cross-origin stylesheet
          }
        }
        // ".menu:hover .panel" → ".menu": does an ancestor match the part before :hover?
        const hovered = selectors.flatMap((list) =>
          list.split(',').flatMap((sel) => {
            const at = sel.indexOf(':hover');
            return at < 0 ? [] : [sel.slice(0, at).trim() || '*'];
          }),
        );
        for (let p = el.parentElement; p; p = p.parentElement) {
          for (const sel of hovered) {
            try {
              if (p.matches(sel)) return true;
            } catch {
              /* selector with pseudo-elements etc. */
            }
          }
        }
        return unreadable;
      })
      .catch(() => true);
    if (!hoverStyled) return null;
    await page.mouse.move(1, 1);
    const gone = await visible.waitFor({ state: 'hidden', timeout: 300 }).then(
      () => true,
      () => false,
    );
    let trigger: string | null = null;
    if (gone) {
      const hidden = buildLocator(page, info.target, { includeHidden: true }).first();
      const points = await hidden.evaluate((el) => {
        const out: { x: number; y: number }[] = [];
        for (let p = el.parentElement, i = 0; p && p !== document.body && i < 10; p = p.parentElement, i++) {
          const r = p.getBoundingClientRect();
          if (r.width > 0 && r.height > 0 && getComputedStyle(p).visibility !== 'hidden') {
            out.push({ x: r.left + Math.min(r.width / 2, 24), y: r.top + Math.min(r.height / 2, 12) });
          }
        }
        return out;
      });
      for (const pt of points) {
        await page.mouse.move(pt.x, pt.y);
        if (!(await visible.waitFor({ state: 'visible', timeout: 250 }).then(() => true, () => false))) continue;
        // Hover the element actually under that point (e.g. the "Shop" link), not the container.
        await page.mainFrame().evaluate(
          ({ x, y, mark }) => {
            const el = document.elementFromPoint(x, y);
            const target = el?.closest('a, button, [role], [tabindex], summary, li') ?? el;
            target?.setAttribute(mark, '');
          },
          { x: pt.x, y: pt.y, mark: HOVER_MARK },
        );
        trigger = await locatorForAttr(this.page(), page.mainFrame(), HOVER_MARK);
        break;
      }
    }
    await page.mouse.move(x, y);
    await visible.waitFor({ state: 'visible', timeout: 500 }).catch(() => {});
    return trigger;
  }

  private relativeUrl(url: string): string {
    const base = this.deps.baseUrl();
    try {
      const u = new URL(url);
      if (base && u.origin === new URL(base).origin) return u.pathname + u.search + u.hash;
    } catch {
      /* not a URL */
    }
    return url;
  }

  private async clearHover() {
    for (const frame of this.page().frames()) {
      await frame.evaluate(() => document.getElementById('__pwt_hover')?.remove()).catch(() => {});
    }
  }
}

/** Response headers worth showing (and starting a variant's answer from): not cookies, not transport. */
function keptHeaders(headers: Record<string, string>): Record<string, string> {
  const skip = /^(set-cookie|date|connection|keep-alive|transfer-encoding|content-length|vary|etag|server)$/i;
  return Object.fromEntries(Object.entries(headers).filter(([k]) => !skip.test(k) && !k.startsWith(':')));
}
