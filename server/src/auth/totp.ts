// Codes for two-step sign-in: the time-based one-time codes every
// authenticator app makes (RFC 6238: HMAC-SHA-1, 6 digits, a new one every
// 30 seconds), and recovery codes for when the phone is gone.
import crypto from 'node:crypto';

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_SECONDS = 30;

function base32(bytes: Uint8Array): string {
  let bits = '';
  for (const b of bytes) bits += b.toString(2).padStart(8, '0');
  let out = '';
  for (let i = 0; i < bits.length; i += 5) out += BASE32[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)];
  return out;
}

function fromBase32(text: string): Buffer {
  let bits = '';
  for (const c of text.toUpperCase().replace(/[\s=-]/g, '')) {
    const i = BASE32.indexOf(c);
    if (i < 0) throw new Error('Not base32');
    bits += i.toString(2).padStart(5, '0');
  }
  const out: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(out);
}

/** 160 random bits, as the letters an authenticator app takes. */
export const newSecret = () => base32(crypto.randomBytes(20));

export const stepAt = (now: number) => Math.floor(now / 1000 / STEP_SECONDS);

export function codeAt(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', fromBase32(secret)).update(counter).digest();
  const at = h[h.length - 1]! & 15;
  return String((h.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/**
 * The time step a code belongs to, or null when it is not right. The step
 * before and after count too (clocks differ); one at or before `lastStep`
 * does not: a code works once.
 */
export function verifyCode(secret: string, code: string, lastStep: number, now: number): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const current = stepAt(now);
  for (const step of [current, current - 1, current + 1]) {
    if (step <= lastStep) continue;
    if (crypto.timingSafeEqual(Buffer.from(codeAt(secret, step)), Buffer.from(code))) return step;
  }
  return null;
}

/** What an authenticator app scans as a QR code, or opens. */
export const setupUri = (secret: string, account: string, issuer: string) =>
  `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=${STEP_SECONDS}`;

// Ten of "xxxxx-xxxxx", from letters and digits nobody mixes up: 49 random
// bits each, so a plain hash is enough to store them.
const READABLE = 'abcdefghjkmnpqrstuvwxyz23456789';
const five = () => Array.from({ length: 5 }, () => READABLE[crypto.randomInt(READABLE.length)]).join('');
export const newRecoveryCodes = (n = 10) => Array.from({ length: n }, () => `${five()}-${five()}`);
const plain = (code: string) => code.toLowerCase().replace(/[^a-z0-9]/g, '');
export const looksLikeRecoveryCode = (code: string) => plain(code).length === 10 && !/^\d+$/.test(plain(code));
export const hashRecoveryCode = (code: string) => crypto.createHash('sha256').update(plain(code)).digest('hex');
