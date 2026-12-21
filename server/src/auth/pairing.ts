// Signing a second device in from one that is signed in already: the first
// shows a short code, the second types it. For a TV, a car, a friend's
// laptop, or any device where typing a password is a pain or a risk.
// A code works once, for five minutes, and lives only in memory.
import crypto from 'node:crypto';
import type { DeviceKind } from '@slopify/contract';
import { unauthorized } from '../core/errors.ts';
import type { Accounts } from './accounts.ts';

const CODE_MS = 5 * 60_000;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

export class Pairing {
  private readonly accounts: Accounts;
  private readonly now: () => number;
  private readonly codes = new Map<string, { userId: string; expiresAt: number }>();

  constructor(accounts: Accounts, now: () => number) {
    this.accounts = accounts;
    this.now = now;
  }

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
