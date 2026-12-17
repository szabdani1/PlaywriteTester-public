// Secret values (workspace/secrets.local.yaml and PWT_SECRET_*): read, set, and
// scrubbed from text. The file's values are encrypted (secret-key.ts); a plain
// value there (an older file, one typed in by hand) is encrypted when read.
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { SecretCipher } from '@pwt/shared/instrument';

const HEADER = `# Values for secrets used by recorded routines (passwords, card numbers, tokens).
# Flows only store the secret's name. Keep this file out of version control.
# The values are encrypted with a key only your user on this computer can read (it's
# kept outside the workspace). To change one, set it in PlaywriteTester, or write it
# here in plain text: the app encrypts it the next time it reads this file.
# An environment variable PWT_SECRET_<NAME> (e.g. PWT_SECRET_DEMO_PASSWORD) overrides a value.
# "<name>@<environment>" is the value for one environment only (e.g. demo-password@staging);
# as an environment variable: PWT_SECRET_DEMO_PASSWORD__STAGING.
`;

/** Values shorter than this are not redacted from traces (they would match everywhere). */
const MIN_REDACT_LENGTH = 3;

/** `text` with every one of `variants` replaced by •••. */
export function redactWith(text: string, variants: string[]): string {
  let out = text;
  for (const variant of variants) out = out.split(variant).join('•••');
  return out;
}

interface FileValues {
  values: Record<string, string>;
  /** Names whose value this user on this computer can't decrypt (saved by another user or PC). */
  unreadable: string[];
}

/**
 * Secret values for flows, kept encrypted in workspace/secrets.local.yaml.
 * Values never go into flow files, generated specs, run folders, logs or
 * (after redaction) traces.
 */
export class SecretStore {
  private cache: (FileValues & { stamp: string }) | undefined;
  private warned = new Set<string>();

  constructor(
    /** The file (the picked app's: it changes when another app is picked). */
    private fileOf: string | (() => string),
    /** The running environment: its "<name>@<env>" values replace the plain ones. */
    private activeEnv: () => string | null = () => null,
    private warn: (text: string) => void = () => {},
    private cipher = new SecretCipher(undefined, warn),
  ) {}

  /**
   * The secrets routines use now: the file, overridden by PWT_SECRET_<NAME>
   * environment variables, then by the running environment's own values.
   */
  all(): Record<string, string> {
    const raw = this.raw();
    const env = this.activeEnv();
    const out: Record<string, string> = {};
    for (const [name, value] of Object.entries(raw)) if (!name.includes('@')) out[name] = value;
    if (env) for (const [name, value] of Object.entries(raw)) if (name.endsWith(`@${env}`)) out[name.slice(0, -env.length - 1)] = value;
    return out;
  }

  /** Secrets routines would use now whose stored value can't be read here (saved by another user or PC). */
  unreadable(): string[] {
    const env = this.activeEnv();
    const all = this.all();
    const names = this.fromFile().unreadable.flatMap((n) => (!n.includes('@') ? [n] : env && n.endsWith(`@${env}`) ? [n.slice(0, -env.length - 1)] : []));
    return [...new Set(names)].filter((n) => !(n in all));
  }

  /** Every name, environment-specific ones included, and where its value comes from (never the value). */
  list(): { name: string; source: 'env' | 'file'; unreadable?: true }[] {
    const fromEnv = this.fromEnv();
    const { unreadable } = this.fromFile();
    return [...new Set([...Object.keys(this.raw()), ...unreadable])].sort().map((name) =>
      name in fromEnv ? { name, source: 'env' as const } : { name, source: 'file' as const, ...(unreadable.includes(name) ? { unreadable: true as const } : {}) },
    );
  }

  /** Every value, of every environment. */
  private raw(): Record<string, string> {
    return { ...this.fromFile().values, ...this.fromEnv() };
  }

  /** PWT_SECRET_DEMO_PASSWORD → demo-password; PWT_SECRET_DEMO_PASSWORD__STAGING → demo-password@staging. */
  private fromEnv(): Record<string, string> {
    const out: Record<string, string> = {};
    const dashed = (s: string) => s.toLowerCase().replace(/_/g, '-');
    for (const [key, value] of Object.entries(process.env)) {
      if (!key.startsWith('PWT_SECRET_') || value === undefined) continue;
      const [name = '', env] = key.slice('PWT_SECRET_'.length).split('__');
      out[env ? `${dashed(name)}@${dashed(env)}` : dashed(name)] = value;
    }
    return out;
  }

  get(name: string): string | undefined {
    return this.all()[name];
  }

  set(name: string, value: string) {
    const stored = this.stored();
    if (stored[name] !== undefined && this.fromFile().values[name] === value) return;
    stored[name] = this.cipher.encrypt(name, value);
    this.write(stored);
  }

  /** Removes a value, with its values for single environments ("<name>@<environment>"). */
  delete(name: string) {
    const stored = this.stored();
    const names = Object.keys(stored).filter((n) => n === name || n.startsWith(`${name}@`));
    if (!names.length) return;
    for (const n of names) delete stored[n];
    this.write(stored);
  }

  /**
   * A name for a value: an existing secret that already holds it (so recording
   * the same password twice reuses one name), else the hint itself when it's
   * free, otherwise hint-2, hint-3, …
   */
  nameFor(hint: string, value: string): string {
    const base = slug(hint) || 'secret';
    const all = this.raw();
    const taken = new Set(this.fromFile().unreadable);
    const same = Object.keys(all)
      .filter((name) => all[name] === value)
      .sort((a, b) => Number(!a.startsWith(base)) - Number(!b.startsWith(base)));
    if (value && same[0]) return same[0];
    for (let i = 1; ; i++) {
      const name = i === 1 ? base : `${base}-${i}`;
      if ((all[name] === undefined && !taken.has(name)) || all[name] === value) return name;
    }
  }

  /** Replaces every secret value (of any environment) in a text with •••. */
  redact(text: string): string {
    return redactWith(text, this.redactionVariants());
  }

  /** What redaction replaces: every value (long enough to be one) as written, JSON-escaped and URL-encoded. */
  redactionVariants(): string[] {
    const out = new Set<string>();
    for (const value of Object.values(this.raw())) {
      if (value.length < MIN_REDACT_LENGTH) continue;
      for (const variant of [value, JSON.stringify(value).slice(1, -1), encodeURIComponent(value)]) out.add(variant);
    }
    return [...out];
  }

  private get file(): string {
    return typeof this.fileOf === 'string' ? this.fileOf : this.fileOf();
  }

  /** Whether a value is stored under exactly this name (a site's own: "<name>@<site>"). */
  has(storedName: string): boolean {
    return storedName in this.raw() || this.fromFile().unreadable.includes(storedName);
  }

  /** Removes the values stored under exactly these names. */
  deleteExact(names: string[]) {
    const stored = this.stored();
    const present = names.filter((n) => stored[n] !== undefined);
    if (!present.length) return;
    for (const n of present) delete stored[n];
    this.write(stored);
  }

  /** The file's values, decrypted; read again when the file changes. Plain values get encrypted on the way. */
  private fromFile(): FileValues {
    if (!existsSync(this.file)) return { values: {}, unreadable: [] };
    const stat = statSync(this.file);
    const stamp = `${this.file}:${stat.mtimeMs}:${stat.size}`;
    if (this.cache?.stamp === stamp) return this.cache;
    const stored = this.stored();
    const values: Record<string, string> = {};
    const unreadable: string[] = [];
    const plain: string[] = [];
    for (const [name, text] of Object.entries(stored)) {
      if (!SecretCipher.isEncrypted(text)) {
        values[name] = text;
        plain.push(name);
        continue;
      }
      const value = this.cipher.decrypt(name, text);
      if (value === undefined) unreadable.push(name);
      else values[name] = value;
    }
    const notes: string[] = [];
    if (plain.length) {
      try {
        for (const name of plain) stored[name] = this.cipher.encrypt(name, values[name]!);
        this.write(stored);
        notes.push(`encrypted ${plain.length} secret value${plain.length === 1 ? '' : 's'} in ${this.file}`);
      } catch (err) {
        notes.push(`couldn't encrypt the secret values in ${this.file}: ${(err as Error).message.split('\n')[0]}`);
      }
    }
    if (unreadable.length) {
      notes.push(`${unreadable.length} secret value${unreadable.length === 1 ? '' : 's'} can't be read on this computer by this user (saved by another user or PC): ${unreadable.join(', ')}. Enter ${unreadable.length === 1 ? 'it' : 'them'} again.`);
    }
    const result = { values, unreadable };
    // A key Windows couldn't be asked for just now: tried again later rather than remembered.
    if (!unreadable.length || this.cipher.settled) {
      const now = existsSync(this.file) ? statSync(this.file) : stat;
      this.cache = { stamp: `${this.file}:${now.mtimeMs}:${now.size}`, ...result };
    }
    // After the cache is set: a warning goes through the log, which redacts with these values.
    for (const note of notes) this.warnOnce(note);
    return result;
  }

  /** The file as stored: names and their (normally encrypted) values; a broken file reads as empty. */
  private stored(): Record<string, string> {
    if (!existsSync(this.file)) return {};
    try {
      const data = (parseYaml(readFileSync(this.file, 'utf8')) ?? {}) as Record<string, unknown>;
      return Object.fromEntries(Object.entries(data).map(([k, v]) => [k, String(v)]));
    } catch {
      return {};
    }
  }

  private write(stored: Record<string, string>) {
    writeFileSync(this.file, HEADER + stringifyYaml(stored));
    this.cache = undefined;
  }

  private warnOnce(text: string) {
    if (this.warned.has(text)) return;
    this.warned.add(text);
    this.warn(text);
  }
}

function slug(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}
