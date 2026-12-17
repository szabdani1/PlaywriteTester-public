// The key that encrypts secret values in secrets.local.yaml: random, made once
// per user, kept outside the workspace, and protected by the system (the app
// stores values with it; a routine run directly by Playwright reads them).
// Windows:
// DPAPI, so only this Windows user on this PC can read it (a copied workspace,
// a backup or another user can't). Elsewhere, or where Windows' protection
// isn't available: a file only its owner can read. Each value is AES-256-GCM
// with its own IV and its secret's name bound to it.
import { execFileSync } from 'node:child_process';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** How an encrypted value starts in the file. */
const PREFIX = 'pwt:v1:';
const IV = 12;
const TAG = 16;
/** PowerShell's exit code when Windows refuses the key (another user or PC), as opposed to failing to run. */
const REFUSED = 3;

interface KeyFile {
  version: 1;
  /** dpapi: the key as Windows protected it; file: the key itself (the file's permissions protect it). */
  protection: 'dpapi' | 'file';
  key: string;
}

/** This user can never read the key (another user's or PC's, or not a key). */
class KeyRefused extends Error {}

/** Where the key lives: PWT_SECRETS_KEY_FILE, else the user's app data folder. */
function defaultKeyFile(): string {
  if (process.env.PWT_SECRETS_KEY_FILE) return path.resolve(process.env.PWT_SECRETS_KEY_FILE);
  return process.platform === 'win32'
    ? path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'PlaywriteTester', 'secrets.key')
    : path.join(process.env.XDG_DATA_HOME ?? path.join(os.homedir(), '.local', 'share'), 'PlaywriteTester', 'secrets.key');
}

export class SecretCipher {
  private key: Buffer | undefined;
  private refused = false;
  /** After Windows couldn't be asked (not a refusal): when to try again. */
  private retryAt = 0;
  private warned = new Set<string>();

  constructor(
    private file = defaultKeyFile(),
    private warn: (text: string) => void = () => {},
  ) {}

  static isEncrypted(stored: string): boolean {
    return stored.startsWith(PREFIX);
  }

  /** Nothing more to try: the key is loaded, Windows refused it, or there is none. */
  get settled(): boolean {
    return !!this.key || this.refused || !existsSync(this.file);
  }

  encrypt(name: string, value: string): string {
    const iv = randomBytes(IV);
    const cipher = createCipheriv('aes-256-gcm', this.keyToWrite(), iv);
    cipher.setAAD(Buffer.from(name, 'utf8'));
    const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
  }

  /** The value; undefined when it can't be read here (another user's or PC's key, or it was changed). */
  decrypt(name: string, stored: string): string | undefined {
    const key = this.keyToRead();
    if (!key) return undefined;
    try {
      const raw = Buffer.from(stored.slice(PREFIX.length), 'base64');
      const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, IV));
      decipher.setAAD(Buffer.from(name, 'utf8'));
      decipher.setAuthTag(raw.subarray(IV, IV + TAG));
      return Buffer.concat([decipher.update(raw.subarray(IV + TAG)), decipher.final()]).toString('utf8');
    } catch {
      return undefined;
    }
  }

  /** The key when there is one this user can read now. A failure to ask Windows is tried again next time. */
  private keyToRead(): Buffer | undefined {
    if (this.key || this.refused || Date.now() < this.retryAt || !existsSync(this.file)) return this.key;
    try {
      this.key = unwrap(this.file);
    } catch (err) {
      if (err instanceof KeyRefused) this.refused = true;
      else this.retryAt = Date.now() + 30_000;
      this.warnOnce(`the secrets key (${this.file}) can't be read${this.refused ? ' by this Windows user' : ''}: ${(err as Error).message.split('\n')[0]}`);
    }
    return this.key;
  }

  /** The key, made on first use. One this user can never read is set aside (its values are lost) for a new one. */
  private keyToWrite(): Buffer {
    const existing = this.keyToRead();
    if (existing) return existing;
    if (existsSync(this.file)) {
      if (!this.refused) throw new Error(`couldn't read the secrets key (${this.file}); try again`);
      const aside = `${this.file}.unreadable-${Date.now()}`;
      renameSync(this.file, aside);
      this.warn(`a new secrets key replaces one this user can't read (kept as ${aside}): values saved with it must be entered again`);
      this.refused = false;
    }
    const key = randomBytes(32);
    mkdirSync(path.dirname(this.file), { recursive: true });
    try {
      // Exclusive: two apps starting at once must not each make a key.
      writeFileSync(this.file, JSON.stringify(wrap(key, (text) => this.warnOnce(text))), { flag: 'wx', mode: 0o600 });
      chmodSync(this.file, 0o600);
      this.key = key;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      this.key = unwrap(this.file);
    }
    return this.key;
  }

  private warnOnce(text: string) {
    if (this.warned.has(text)) return;
    this.warned.add(text);
    this.warn(text);
  }
}

function wrap(key: Buffer, warn: (text: string) => void): KeyFile {
  if (process.platform === 'win32') {
    try {
      return { version: 1, protection: 'dpapi', key: dpapi('Protect', key).toString('base64') };
    } catch (err) {
      warn(`Windows' data protection isn't available here (${(err as Error).message.split('\n')[0]}): the secrets key is protected by its file's permissions only`);
    }
  }
  return { version: 1, protection: 'file', key: key.toString('base64') };
}

function unwrap(file: string): Buffer {
  let stored: KeyFile;
  try {
    stored = JSON.parse(readFileSync(file, 'utf8')) as KeyFile;
  } catch {
    throw new KeyRefused('not a secrets key file');
  }
  const data = Buffer.from(String(stored.key ?? ''), 'base64');
  const key = stored.protection === 'dpapi' ? dpapi('Unprotect', data) : data;
  if (key.length !== 32) throw new KeyRefused('not a secrets key');
  return key;
}

/**
 * Windows' DPAPI for the current user, through Windows PowerShell; the data
 * goes through stdin and stdout, never the command line or the environment.
 * Windows refusing (another user's or PC's data) exits with REFUSED, whatever
 * the system's language.
 */
function dpapi(op: 'Protect' | 'Unprotect', data: Buffer): Buffer {
  const script = [
    'Add-Type -AssemblyName System.Security',
    "$entropy = [Text.Encoding]::UTF8.GetBytes('PlaywriteTester secrets')",
    '$in = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())',
    `try { [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${op}($in, $entropy, 'CurrentUser')) } ` +
      `catch { if ($_.Exception.InnerException -is [Security.Cryptography.CryptographicException]) { exit ${REFUSED} } else { throw } }`,
  ].join('; ');
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      input: data.toString('base64'),
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30_000,
    });
    return Buffer.from(out.trim(), 'base64');
  } catch (err) {
    if ((err as { status?: number }).status === REFUSED) throw new KeyRefused('Windows refuses it (it belongs to another user or PC)');
    throw err;
  }
}

/** Why a routine has no value for a secret: none stored, or one saved by another user or PC (unreadable here). */
export function missingSecretMessage(name: string, unreadable = false): string {
  const env = `PWT_SECRET_${name.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`;
  return unreadable
    ? `Secret "${name}" was saved by another user or on another computer and can't be read here: set it again in PlaywriteTester (or as ${env}).`
    : `Secret "${name}" has no value. Set it in PlaywriteTester (or workspace/secrets.local.yaml), or as ${env}.`;
}
