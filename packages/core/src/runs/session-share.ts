// One 2FA code per account, site and input in a test run: the first run that
// reaches an account's code step types a fresh code and hands its signed-in
// session (cookies, local and session storage, the page it reached) here; the
// other runs of the test run wait for it and go on from there. A session is
// shared while its token holds (an OIDC expires_at, less a minute; else 10
// minutes): then the next run signs in for real and shares the new one, so
// runs never refresh a shared token. A site that doesn't take a shared session
// gets real sign-ins for the rest of the test run. Kept in memory only
// (sessions are credentials), and dropped when the test run ends.

type Item = { name: string; value: string };

/** What Playwright's context.storageState() gives, the tab's session storage, and the page the sign-in reached. */
export interface SharedSession {
  state: { cookies: unknown[]; origins: { origin: string; localStorage: Item[] }[] };
  sessionStorage: { origin: string; items: Item[] };
  url: string;
}

/** How long a run waits for another run's session before it signs in itself. */
const WAIT_MS = 120_000;
/** Without a token expiry: how long a session is shared. */
const SHARE_MS = 10 * 60_000;
/** Shared until this long before its token expires (a run must finish with it). */
const BEFORE_EXPIRY_MS = 60_000;

interface Entry {
  /** The run typing the code. */
  claimant: string;
  session?: SharedSession;
  /** Shared until then. */
  until?: number;
  /** The site didn't take a shared session: every run signs in for real. */
  refused?: boolean;
  waiters: ((session: SharedSession | undefined) => void)[];
}

export class SessionShare {
  private entries = new Map<string, Entry>();

  constructor(private now: () => number = Date.now) {}

  /**
   * The first run to ask for a scope and account types the code (undefined);
   * the others get its session once it's there, or undefined (they type a code
   * themselves) when it never comes, has expired, or the site refused it.
   */
  claim(scope: string, account: string, runId: string): Promise<SharedSession | undefined> {
    const key = `${scope}\n${account}`;
    const entry = this.entries.get(key);
    if (entry?.refused) return Promise.resolve(undefined);
    // None yet, or it no longer holds: this run signs in and shares the new one.
    if (!entry || (entry.session && this.now() >= entry.until!)) {
      this.entries.set(key, { claimant: runId, waiters: [] });
      return Promise.resolve(undefined);
    }
    if (entry.session) return Promise.resolve(entry.session);
    if (entry.claimant === runId) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        entry.waiters = entry.waiters.filter((w) => w !== done);
        resolve(undefined);
      }, WAIT_MS);
      const done = (session: SharedSession | undefined) => {
        clearTimeout(timer);
        resolve(session);
      };
      entry.waiters.push(done);
    });
  }

  /** The run that typed the code: its session, shared until \`expiresAt\` (ms) less a minute, or 10 minutes. */
  save(scope: string, account: string, runId: string, session: SharedSession, expiresAt?: number) {
    const entry = this.entries.get(`${scope}\n${account}`);
    if (!entry || entry.claimant !== runId || entry.session || entry.refused) return;
    entry.session = session;
    entry.until = Math.min(this.now() + SHARE_MS, expiresAt !== undefined ? expiresAt - BEFORE_EXPIRY_MS : Infinity);
    for (const w of entry.waiters.splice(0)) w(session);
  }

  /** The site didn't take a shared session: no more sharing for this account in this test run. */
  refuse(scope: string, account: string) {
    const key = `${scope}\n${account}`;
    const entry = this.entries.get(key) ?? { claimant: '', waiters: [] };
    entry.refused = true;
    delete entry.session;
    this.entries.set(key, entry);
    for (const w of entry.waiters.splice(0)) w(undefined);
  }

  /** A run ended: a session it was to make and didn't is nobody's; whoever waits for it signs in itself. */
  runEnded(runId: string) {
    for (const [key, entry] of this.entries) {
      if (entry.claimant !== runId || entry.session || entry.refused) continue;
      this.entries.delete(key);
      for (const w of entry.waiters.splice(0)) w(undefined);
    }
  }

  /** The test run ended: its sessions go. */
  forget(scopePrefix: string) {
    for (const key of this.entries.keys()) if (key.startsWith(scopePrefix)) this.entries.delete(key);
  }
}
