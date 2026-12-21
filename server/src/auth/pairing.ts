// Signing a second device in with the help of one that is signed in
// already, so no password is typed on it. Two ways round:
//
//   Quick connect (as Jellyfin does it): the NEW device shows six digits
//   and waits; the person types them on their phone, where they are signed
//   in, and the new device is in. Best for a TV or a car: nothing is typed
//   on it at all.
//
//   Pairing code: the SIGNED-IN device shows a code and the new device
//   types it. For a friend's laptop.
//
// Codes work once, for a few minutes, and live only in memory.
import crypto from 'node:crypto';
import type { DeviceKind } from '@slopify/contract';
import { notFound, tooMany, unauthorized } from '../core/errors.ts';
import { RateLimit } from '../core/limits.ts';
import type { Accounts } from './accounts.ts';

const CODE_MS = 5 * 60_000;
const QUICK_MS = 10 * 60_000;
const MAX_WAITING = 1000;

interface Waiting { code: string; device: string; kind: DeviceKind; address: string; expiresAt: number; approvedFor: string | null }
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

export class Pairing {
  private readonly accounts: Accounts;
  private readonly now: () => number;
  private readonly codes = new Map<string, { userId: string; expiresAt: number }>();

  /** Devices showing digits and waiting, by the secret only they know. */
  private readonly waiting = new Map<string, Waiting>();
  private readonly tries: RateLimit;

  constructor(accounts: Accounts, now: () => number) {
    this.accounts = accounts;
    this.now = now;
    this.tries = new RateLimit(10, 60_000, now);
  }

  // --- quick connect -------------------------------------------------------

  /** The new device asks: digits to show, and a secret to come back with. */
  quickStart(device: string, kind: DeviceKind, address: string): { code: string; secret: string; expiresAt: number } {
    const now = this.now();
    for (const [secret, w] of this.waiting) if (w.expiresAt <= now) this.waiting.delete(secret);
    // Full of devices nobody approved (anyone may ask): the oldest make room.
    while (this.waiting.size >= MAX_WAITING) this.waiting.delete(this.waiting.keys().next().value!);
    const shown = new Set([...this.waiting.values()].map((w) => w.code));
    let code: string;
    do code = String(crypto.randomInt(1_000_000)).padStart(6, '0');
    while (shown.has(code));
    const secret = crypto.randomBytes(32).toString('base64url');
    const expiresAt = now + QUICK_MS;
    this.waiting.set(sha256(secret), { code, device: device || 'New device', kind, address, expiresAt, approvedFor: null });
    return { code, secret, expiresAt };
  }

  private byCode(userId: string, given: string): Waiting {
    if (!this.tries.allow(userId)) throw tooMany('Too many tries. Wait a minute.');
    const code = given.replace(/\D/g, '');
    const found = [...this.waiting.values()].find((w) => w.code === code && w.expiresAt > this.now() && !w.approvedFor);
    if (!found) throw notFound('device showing that code');
    return found;
  }

  /** The signed-in device asks which device shows these digits, to show the person before they say yes. */
  quickLook(userId: string, code: string) {
    const w = this.byCode(userId, code);
    return { device: w.device, kind: w.kind, address: w.address };
  }

  /** The person says yes: that device may sign in as them. */
  quickApprove(userId: string, code: string) {
    const w = this.byCode(userId, code);
    w.approvedFor = userId;
    return { device: w.device, kind: w.kind, address: w.address };
  }

  /** The new device comes back with its secret: signed in if someone said yes, else still waiting. Null: it took too long, start again. */
  quickFinish(secret: string) {
    const key = sha256(secret);
    const w = this.waiting.get(key);
    if (!w || w.expiresAt <= this.now()) {
      this.waiting.delete(key);
      return null;
    }
    if (!w.approvedFor) return { approved: false as const };
    this.waiting.delete(key);
    return { approved: true as const, ...this.accounts.signInAs(w.approvedFor, w.device, w.kind) };
  }

  // --- pairing code ----------------------------------------------------------

  /** A code for the account, shown as XXXXX-XXXXX. Asking again ends the one before. */
  start(userId: string): { code: string; expiresAt: number } {
    for (const [hash, c] of this.codes) if (c.userId === userId || c.expiresAt <= this.now()) this.codes.delete(hash);
    const code = Array.from({ length: 10 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('');
    const expiresAt = this.now() + CODE_MS;
    this.codes.set(sha256(code), { userId, expiresAt });
    return { code: `${code.slice(0, 5)}-${code.slice(5)}`, expiresAt };
  }

  finish(given: string, device: string, kind: DeviceKind) {
    const hash = sha256(given.toUpperCase().replace(/[^A-Z0-9]/g, ''));
    const found = this.codes.get(hash);
    this.codes.delete(hash);
    if (!found || found.expiresAt <= this.now()) throw unauthorized('That code is not right, or it is too old');
    return this.accounts.signInAs(found.userId, device || 'Paired device', kind);
  }
}
