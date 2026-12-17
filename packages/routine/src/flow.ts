// Turns a recorded flow into a Playwright test. The run manager generates a
// one-line spec per flow run that calls this; checkpoints become test.step,
// so Path, traces and step results work exactly like for code routines.
import path from 'node:path';
import { accountSecret, fillTyped, readableError, stepInWords, type FlowConfig } from '@pwt/shared';
import { runFlowSteps } from '@pwt/shared/instrument';
import { daemonFetch } from './daemon.ts';
import { expect, secrets, test, unreadableSecrets, type Page } from './index.ts';
import { android, checkScreen, checksScreens, stepPicture } from './screens.ts';

export interface FlowTestOptions {
  /** Where "upload" steps' files are (workspace/flows). */
  filesDir?: string;
}

export function defineFlowTest(flow: FlowConfig, opts: FlowTestOptions = {}) {
  const filesDir = opts.filesDir ?? path.join(process.env.PWT_WORKSPACE ?? path.join(process.cwd(), 'workspace'), 'flows');
  test(flow.name, async ({ page, baseURL }) => {
    const scope = process.env.PWT_SESSION_SCOPE;
    let checkpoint = 'Start';
    let started = Date.now();
    await runFlowSteps(page, flow.steps, {
      group: (name, body) => ((checkpoint = name), test.step(name, body)),
      expect,
      baseURL,
      secrets: secrets(),
      unreadableSecrets: unreadableSecrets(),
      filesDir,
      ...(process.env.PWT_INPUT === 'keyboard' || process.env.PWT_INPUT === 'touch' ? { input: process.env.PWT_INPUT } : {}),
      ...(process.env.PWT_INPUTS ? { inputs: JSON.parse(process.env.PWT_INPUTS) as Record<string, string> } : {}),
      fill: placeholders(),
      ...(scope ? { signIn: sharedSignIn(page, scope) } : {}),
      // Every screen (a checkpoint, once its steps passed) checked: notes for the Accessibility and Android tabs.
      ...(checksScreens ? { screen: (name: string, step: number) => checkScreen(page, name, step) } : {}),
      // Android: the device's screen right after every step, and at the one that failed (the run's path shows them).
      ...(android
        ? {
            onStep: async (index: number, state: string, error?: string) => {
              if (state === 'running') {
                started = Date.now();
                if (android) android.lastTap = undefined;
                return;
              }
              if (state !== 'passed' && state !== 'failed') return;
              const step = flow.steps[index]!;
              const tap = android?.lastTap;
              // A new page: loaded (briefly waited for) before its picture, so the next step's "before" shows it.
              if (state === 'passed' && (step.action === 'goto' || step.action === 'reload' || step.action === 'goBack')) {
                await page.waitForLoadState('load', { timeout: 5_000 }).catch(() => {});
                await page.waitForLoadState('networkidle', { timeout: 2_000 }).catch(() => {});
              }
              await stepPicture({
                step: index,
                checkpoint,
                title: stepInWords(step),
                action: step.action,
                ...('target' in step && step.target ? { target: step.target } : {}),
                ...(stepDetail(step) ? { detail: stepDetail(step) } : {}),
                ...(tap ? { point: tap.point, box: tap.box } : {}),
                startedAt: started,
                status: state,
                ...(error ? { error: readableError(error)! } : {}),
              });
            },
          }
        : {}),
    });
  });
}

/** A run waits at most this long for another run's sign-in before it types a code itself (the daemon gives up after 120 s). */
const SHARE_WAIT_MAX_MS = 125_000;

/**
 * One 2FA code per account in a test run (on one site, with one input): the
 * first run to reach the code step types it and shares its session; the others
 * open the page it reached with that session (the sign-in screens before the
 * code are still theirs: typed and seen on their own size). A session is
 * cookies, local storage and session storage (OIDC clients such as Blazor
 * WebAssembly keep their tokens there); it's shared until its token expires.
 */
function sharedSignIn(page: Page, scope: string) {
  const runId = process.env.PWT_RUN_ID ?? '';
  const post = async <T>(route: string, body: object): Promise<T> => {
    const res = await daemonFetch(`${process.env.PWT_DAEMON}/api/session-share/${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!res.ok) throw new Error(`sharing the sign-in: ${res.status} ${await res.text()}`);
    return (await res.json()) as T;
  };
  return {
    atCode: async (account: string): Promise<'type' | 'used'> => {
      // Waiting for another run's sign-in isn't this routine's time.
      const info = test.info();
      const limit = info.timeout;
      const started = Date.now();
      if (limit) info.setTimeout(limit + SHARE_WAIT_MAX_MS);
      let session: SharedSession | null;
      try {
        ({ session } = await post<{ session: SharedSession | null }>('claim', { scope, account, runId }));
      } finally {
        if (limit) info.setTimeout(limit + (Date.now() - started));
      }
      if (!session) return 'type';
      const shared = session;
      await test.step(`Signed in with the session of the run that typed ${account}'s code`, async () => {
        const context = page.context();
        await context.addCookies(shared.state.cookies as Parameters<typeof context.addCookies>[0]);
        // Local and session storage: written before the page's own scripts run, on their origin, once
        // per tab (the marker: not again after a reload, nor after the session was refused and undone).
        const stores = new Map<string, { local: Item[]; session: Item[] }>();
        for (const o of shared.state.origins) stores.set(o.origin, { local: o.localStorage, session: [] });
        stores.set(shared.sessionStorage.origin, { local: stores.get(shared.sessionStorage.origin)?.local ?? [], session: shared.sessionStorage.items });
        await context.addInitScript(
          ({ stores, marker }) => {
            const mine = stores.find((x) => x.origin === location.origin);
            if (!mine || sessionStorage.getItem(marker) !== null) return;
            for (const { name, value } of mine.local) if (localStorage.getItem(name) === null) localStorage.setItem(name, value);
            for (const { name, value } of mine.session) sessionStorage.setItem(name, value);
            sessionStorage.setItem(marker, 'shared');
          },
          { stores: [...stores].map(([origin, v]) => ({ origin, ...v })), marker: MARKER },
        );
        await page.goto(shared.url);
      });
      return 'used';
    },
    signedIn: async (account: string) => {
      const state = await page.context().storageState();
      const sessionItems = await page.evaluate((marker) => Object.entries(sessionStorage).filter(([name]) => name !== marker).map(([name, value]) => ({ name, value })), MARKER);
      // An OIDC token's expires_at (seconds), in either storage: the session is shared only while it holds.
      const values = [...sessionItems.map((i) => i.value), ...state.origins.flatMap((o) => o.localStorage.map((i) => i.value))];
      const expiresAt = values.flatMap((v) => {
        try {
          const at = (JSON.parse(v) as { expires_at?: unknown }).expires_at;
          return typeof at === 'number' ? [at * 1000] : [];
        } catch {
          return [];
        }
      });
      await post('save', {
        scope,
        account,
        runId,
        state,
        sessionStorage: { origin: new URL(page.url()).origin, items: sessionItems },
        url: page.url(),
        ...(expiresAt.length ? { expiresAt: Math.min(...expiresAt) } : {}),
      });
    },
    refused: async (account: string) => {
      // Undone: no cookies (the identity provider's too), no storage; the sign-in starts over for real.
      await test.step(`The page didn't take the shared session: signing in as ${account} for real`, async () => {
        await page.context().clearCookies();
        await page
          .evaluate((marker) => {
            localStorage.clear();
            sessionStorage.clear();
            sessionStorage.setItem(marker, 'refused');
          }, MARKER)
          .catch(() => {});
        await post('refuse', { scope, account });
      });
    },
  };
}

/** Set in a tab's session storage once a shared session was written there (or refused). */
const MARKER = '__pwt_shared_session';

type Item = { name: string; value: string };

interface SharedSession {
  state: { cookies: unknown[]; origins: { origin: string; localStorage: Item[] }[] };
  sessionStorage: { origin: string; items: Item[] };
  url: string;
}

/** The longest a fresh 2FA code takes: a period (30 s) and a little. */
const CODE_WAIT_MAX_MS = 35_000;

/** Fills placeholders in typed text: the run's {run}, {date}…, an account's password (a secret) and a fresh 2FA code from the app (never the same one twice). */
function placeholders(): (text: string) => Promise<string> {
  const raw = process.env.PWT_PLACEHOLDERS ? (JSON.parse(process.env.PWT_PLACEHOLDERS) as { run: string; at: number; usernames: Record<string, string> }) : { run: '', at: Date.now(), usernames: {} };
  const ctx = { ...raw, at: new Date(raw.at) };
  return (text) =>
    fillTyped(text, {
      ...ctx,
      password: (id) => secrets()[accountSecret(id, 'password')],
      code: async (id) => {
        // A fresh code may be up to one 2FA period (30 s) away: that wait isn't the routine's
        // time, so the test's time limit grows by it (by its longest first, then by what it took).
        const info = test.info();
        const limit = info.timeout;
        const started = Date.now();
        if (limit) info.setTimeout(limit + CODE_WAIT_MAX_MS);
        try {
          // Which run and size asks: the app shows that it waits for the code.
          const res = await daemonFetch(`${process.env.PWT_DAEMON}/api/accounts/${encodeURIComponent(id)}/code`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ runId: process.env.PWT_RUN_ID, device: info.project.name }),
          });
          const body = (await res.json().catch(() => ({}))) as { code?: string; error?: string };
          if (!res.ok || !body.code) throw new Error(`no 2FA code for the account "${id}": ${body.error ?? res.status}`);
          return body.code;
        } finally {
          if (limit) info.setTimeout(limit + (Date.now() - started));
        }
      },
    });
}

/** What a step typed, chose or checked, for the run's path ("{ben.username}", "visible"); a secret by its name only. */
function stepDetail(step: FlowConfig['steps'][number]): string | undefined {
  switch (step.action) {
    case 'fill':
      return step.secret ? `secret ${step.secret}` : step.input ? `{${step.input}}` : step.value;
    case 'select':
      return step.value;
    case 'press':
      return step.key;
    case 'goto':
      return step.url;
    case 'expect':
      return [step.assert, step.input ? `{${step.input}}` : step.value].filter((v) => v !== undefined && v !== '').join(' ');
    case 'swipe':
      return step.direction;
    default:
      return undefined;
  }
}
