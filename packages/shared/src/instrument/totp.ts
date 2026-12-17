// Two-factor codes (TOTP, RFC 6238): what an authenticator app shows, made
// from an account's setup key (the Base32 text under the QR code, or the QR
// code's otpauth:// link).
import { createHmac } from 'node:crypto';

export interface TotpKey {
  secret: Buffer;
  digits: number;
  /** Seconds a code lasts. */
  period: number;
  algorithm: 'SHA1' | 'SHA256' | 'SHA512';
}

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** A setup key as authenticator apps take it; throws saying what's wrong with it. */
export function parseTotpKey(text: string): TotpKey {
  const value = text.trim();
  if (/^otpauth:\/\//i.test(value)) return fromLink(value);
  return { secret: base32(value), digits: 6, period: 30, algorithm: 'SHA1' };
}

/** The code for a moment (now by default), which time step it belongs to, and how long it still lasts. */
export function totp(key: TotpKey, at = Date.now()): { code: string; step: number; remainingMs: number } {
  const periodMs = key.period * 1000;
  const step = Math.floor(at / periodMs);
  return { code: hotp(key, step), step, remainingMs: (step + 1) * periodMs - at };
}

/** RFC 4226: the code of one counter value. */
export function hotp(key: TotpKey, counter: number): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac(key.algorithm.toLowerCase(), key.secret).update(message).digest();
  const offset = mac[mac.length - 1]! & 0x0f;
  const binary = ((mac[offset]! & 0x7f) << 24) | (mac[offset + 1]! << 16) | (mac[offset + 2]! << 8) | mac[offset + 3]!;
  return String(binary % 10 ** key.digits).padStart(key.digits, '0');
}

function fromLink(link: string): TotpKey {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    throw new Error('not a valid otpauth:// link');
  }
  if (url.hostname.toLowerCase() !== 'totp') throw new Error(`only time-based codes (otpauth://totp/…) are supported, not ${url.hostname}`);
  const secret = url.searchParams.get('secret');
  if (!secret) throw new Error('the otpauth:// link has no secret');
  const digits = Number(url.searchParams.get('digits') ?? 6);
  const period = Number(url.searchParams.get('period') ?? 30);
  const algorithm = (url.searchParams.get('algorithm') ?? 'SHA1').toUpperCase();
  if (![6, 7, 8].includes(digits)) throw new Error(`codes of ${digits} digits aren't supported (6 to 8)`);
  if (!Number.isInteger(period) || period < 10 || period > 300) throw new Error(`a period of ${url.searchParams.get('period')} seconds isn't supported`);
  if (algorithm !== 'SHA1' && algorithm !== 'SHA256' && algorithm !== 'SHA512') throw new Error(`the algorithm ${algorithm} isn't supported (SHA1, SHA256, SHA512)`);
  return { secret: base32(secret), digits, period, algorithm };
}

/** RFC 4648 Base32, as setup keys are written: any case, spaces, dashes and padding ignored. */
function base32(text: string): Buffer {
  const clean = text.toUpperCase().replace(/[\s-]/g, '').replace(/=+$/, '');
  if (!clean) throw new Error('the 2FA key is empty');
  const bad = [...clean].find((c) => !BASE32.includes(c));
  if (bad) throw new Error(`"${bad}" can't be in a 2FA key (a key has the letters A–Z and the digits 2–7)`);
  if (clean.length < 8) throw new Error('this is too short to be a 2FA key (keys usually have 16 or 32 characters)');
  const bytes: number[] = [];
  let bits = 0;
  let buffer = 0;
  for (const c of clean) {
    buffer = (buffer << 5) | BASE32.indexOf(c);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  return Buffer.from(bytes);
}
