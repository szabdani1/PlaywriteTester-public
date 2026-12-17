// Secret values scrubbed from a finished run's traces.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate';

/** Text resources bigger than this are left alone (they're images/fonts in practice). */
const MAX_TEXT_BYTES = 8 * 1024 * 1024;

/**
 * Rewrites a Playwright trace with every secret value replaced: action
 * parameters ("fill" values), DOM snapshots, request bodies and responses.
 * Returns how many entries changed. The file is replaced atomically.
 */
export function redactTraceFile(file: string, redact: (text: string) => string): number {
  const entries = unzipSync(readFileSync(file));
  let changed = 0;
  for (const [name, data] of Object.entries(entries)) {
    if (data.length === 0 || data.length > MAX_TEXT_BYTES || !looksLikeText(data)) continue;
    const text = strFromU8(data);
    const clean = redact(text);
    if (clean === text) continue;
    entries[name] = strToU8(clean);
    changed++;
  }
  if (changed === 0) return 0;
  const zippable: Zippable = {};
  for (const [name, data] of Object.entries(entries)) {
    // Already-compressed media isn't worth compressing again.
    zippable[name] = [data, { level: /\.(jpe?g|png|webp|gif|woff2?|zip)$/i.test(name) ? 0 : 6 }];
  }
  const tmp = `${file}.redacting`;
  writeFileSync(tmp, zipSync(zippable));
  renameSync(tmp, file);
  return changed;
}

function looksLikeText(data: Uint8Array): boolean {
  const n = Math.min(data.length, 4096);
  for (let i = 0; i < n; i++) if (data[i] === 0) return false;
  // JPEG / PNG / WebP / GIF / woff magic numbers.
  const head = (data[0]! << 8) | data[1]!;
  return head !== 0xffd8 && head !== 0x8950 && head !== 0x5249 && head !== 0x4749 && head !== 0x774f;
}
