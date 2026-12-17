// Accounts' 2FA codes, made from their setup keys (secrets). A code handed out
// for signing in is never handed out again: sites refuse a code that was
// already used, so the next sign-in of the same account waits for the next
// code instead.
import { accountSecret } from '@pwt/shared';
import { parseTotpKey, totp, type TotpKey } from '@pwt/shared/instrument';
import type { SecretStore } from './secrets.ts';

export class TwoFactorCodes {
  /** The last time step handed out for signing in, per account. */
  private used = new Map<string, number>();
  /** One sign-in code at a time per account. */
  private queue = new Map<string, Promise<unknown>>();

  constructor(
    private secrets: SecretStore,
    private now: () => number = Date.now,
    private sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {}

  /** The account's key; undefined without one; throws when it can't make codes. */
  key(accountId: string): TotpKey | undefined {
    const text = this.secrets.get(accountSecret(accountId, 'totp'));
    return text === undefined ? undefined : parseTotpKey(text);
  }

  /** The code its authenticator app shows now (to compare, nothing is used up). */
  current(accountId: string): { code: string; remainingMs: number; periodMs: number } | undefined {
    const key = this.key(accountId);
    if (!key) return undefined;
    const { code, remainingMs } = totp(key, this.now());
    return { code, remainingMs, periodMs: key.period * 1000 };
  }

  /** The codes of the last minute and the next step: what someone recording may have just typed from their phone. */
  recent(accountId: string): string[] {
    let key: TotpKey | undefined;
    try {
      key = this.key(accountId);
    } catch {
      return [];
    }
    if (!key) return [];
    const now = this.now();
    return [-2, -1, 0, 1].map((n) => totp(key, now + n * key.period * 1000).code);
  }

  /** How long a sign-in asking now waits for a code it may use (0: one is ready). */
  waitMs(accountId: string): number {
    let key: TotpKey | undefined;
    try {
      key = this.key(accountId);
    } catch {
      return 0;
    }
    if (!key) return 0;
    const { step, remainingMs } = totp(key, this.now());
    if (step > (this.used.get(accountId) ?? -1) && remainingMs >= 2000) return 0;
    // The next step's code (or, when this one is nearly over, the one after it is still this long away).
    return remainingMs + 50;
  }

  /**
   * Someone typed this code (recording a sign-in): the site saw it, so it's
   * used up, and the next sign-in waits for a newer one.
   */
  typed(accountId: string, code: string) {
    let key: TotpKey | undefined;
    try {
      key = this.key(accountId);
    } catch {
      return;
    }
    if (!key) return;
    const now = this.now();
    for (const n of [-2, -1, 0, 1]) {
      const at = totp(key, now + n * key.period * 1000);
      if (at.code === code) this.used.set(accountId, Math.max(this.used.get(accountId) ?? -1, at.step));
    }
  }

  /**
   * A code to sign in with, never handed out before: the current one, or the
   * next one when the current one was used (waiting for it), or when it
   * expires in under two seconds (it would be stale by the time it's sent).
   */
  async fresh(accountId: string): Promise<string> {
    const previous = this.queue.get(accountId) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(() => this.take(accountId));
    this.queue.set(accountId, next);
    return next;
  }

  private async take(accountId: string): Promise<string> {
    const key = this.key(accountId);
    if (!key) throw new Error(`the account "${accountId}" has no 2FA key (set it on the Project page)`);
    for (;;) {
      const { code, step, remainingMs } = totp(key, this.now());
      if (step > (this.used.get(accountId) ?? -1) && remainingMs >= 2000) {
        this.used.set(accountId, step);
        return code;
      }
      await this.sleep(remainingMs + 50);
    }
  }
}
