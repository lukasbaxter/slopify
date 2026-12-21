// Stream tickets.
//
// An <audio> element, an HLS player and a speaker cannot send the
// Authorization header, so a media address has to carry proof of who is
// asking. Putting the sign-in token there would leak it into logs, history
// and any speaker's status page. A ticket is used instead:
//   - it opens only the media routes, and only for reading;
//   - it ends after a day;
//   - it belongs to one sign-in, and stops working when that is signed out.
//
// A ticket is "<sign-in id>.<expiry>.<signature>". The signature is an HMAC
// with a secret only the server has, so a ticket cannot be made up or
// altered.
import crypto from 'node:crypto';
import type { Accounts } from '../auth/accounts.ts';
import type { Db } from '../core/db.ts';

const TTL_MS = 24 * 3_600_000;

export class Tickets {
  private readonly secret: Buffer;
  private readonly accounts: Accounts;
  private readonly now: () => number;

  constructor(db: Db, accounts: Accounts, now: () => number) {
    this.accounts = accounts;
    this.now = now;
    // Made once and kept, so tickets survive a restart.
    let stored = db.get<{ value: string }>("SELECT value FROM server_state WHERE key = 'ticket_secret'")?.value;
    if (!stored) {
      stored = crypto.randomBytes(32).toString('base64url');
      db.run("INSERT INTO server_state (key, value) VALUES ('ticket_secret', ?)", stored);
    }
    this.secret = Buffer.from(stored, 'base64url');
  }

  private sign(body: string) {
    return crypto.createHmac('sha256', this.secret).update(body).digest('base64url');
  }

  issue(tokenId: string): { ticket: string; expiresAt: number } {
    const expiresAt = this.now() + TTL_MS;
    const body = `${tokenId}.${expiresAt}`;
    return { ticket: `${body}.${this.sign(body)}`, expiresAt };
  }

  /** Who a ticket stands for, or null when it is forged, expired or its sign-in has ended. */
  verify(ticket: string) {
    const [tokenId, expires, signature] = ticket.split('.');
    if (!tokenId || !expires || !signature) return null;
    const expected = Buffer.from(this.sign(`${tokenId}.${expires}`));
    const given = Buffer.from(signature);
    if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
    if (!(Number(expires) > this.now())) return null;
    return this.accounts.userForTokenId(tokenId);
  }
}
