// Playwright calls the routine didn't make (the fixture's own), kept out of the
// trace; and one DevTools protocol session per page, kept open for the page's
// life: Chromium keeps an override (vision emulation) only while the session
// that set it is attached, and two sessions setting the same one fight.
import type { CDPSession, Page } from 'playwright-core';

const sessions = new WeakMap<Page, Promise<CDPSession>>();

function pageCdp(page: Page): Promise<CDPSession> {
  let session = sessions.get(page);
  if (!session) {
    session = page.context().newCDPSession(page);
    sessions.set(page, session);
    session.catch(() => sessions.delete(page));
  }
  return session;
}

/** Runs CDP calls as Playwright-internal calls (kept out of traces and the Path). */
export async function internalCdp(page: Page, fn: (cdp: CDPSession) => Promise<void>): Promise<void> {
  await internalCall(page, async () => fn(await pageCdp(page)));
}

/**
 * Runs Playwright calls as internal ones: they aren't recorded in the trace or
 * reported as test steps, so the Path shows only what the routine itself did.
 */
export function internalCall<T>(page: Page, fn: () => Promise<T>): Promise<T> {
  const wrap = (page as unknown as { _wrapApiCall?: (f: () => Promise<T>, o: { internal: boolean }) => Promise<T> })._wrapApiCall;
  return wrap ? wrap.call(page, fn, { internal: true }) : fn();
}
