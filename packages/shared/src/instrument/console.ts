// What a page under test logs, for the app's console: its console messages,
// uncaught exceptions, and failed requests. Used by live sessions and runs.
//
// Chromium reports every failed request as a console *error* ("Failed to load
// resource: … 400"), without saying which request. Routines often cause those on
// purpose (a wrong password, a network fault scenario), so they're replaced by
// warnings built from the network events, which name the method and URL.
import { STATUS_CODES } from 'node:http';
import type { Page } from 'playwright-core';

export type PageLogLevel = 'info' | 'warn' | 'error';

export function attachPageLog(page: Page, log: (level: PageLogLevel, text: string) => void) {
  page.on('console', (msg) => {
    if (msg.type() === 'error' && msg.text().startsWith('Failed to load resource')) return; // logged from the network events below
    const level = msg.type() === 'error' ? 'error' : msg.type() === 'warning' ? 'warn' : 'info';
    log(level, msg.text());
  });
  page.on('pageerror', (err) => log('error', `uncaught: ${err.message}`));
  page.on('response', (res) => {
    if (res.status() < 400) return;
    const req = res.request();
    log('warn', `${res.status()} ${res.statusText() || STATUS_CODES[res.status()] || ''}: ${req.method()} ${displayUrl(req.url(), page)}`.replace(' :', ':'));
  });
  page.on('requestfailed', (req) => {
    const error = req.failure()?.errorText ?? 'failed';
    // Requests cancelled by a navigation or the page itself aren't failures.
    if (error === 'net::ERR_ABORTED') return;
    log('warn', `${error}: ${req.method()} ${displayUrl(req.url(), page)}`);
  });
}

/** Same-origin URLs as path + query; others in full. */
function displayUrl(url: string, page: Page): string {
  try {
    const u = new URL(url);
    const shown = u.origin === new URL(page.url()).origin ? u.pathname + u.search : url;
    return shown.length > 200 ? `${shown.slice(0, 199)}…` : shown;
  } catch {
    return url;
  }
}
