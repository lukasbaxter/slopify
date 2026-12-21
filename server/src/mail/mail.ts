// Codes sent by mail: to sign in, to choose a new password, and to confirm
// an address. The server does not send mail itself: a plugin does (smtp,
// or any that answers `sendMail`). With none switched on, nothing here
// works and the apps do not offer it.
import crypto from 'node:crypto';
import type { Accounts } from '../auth/accounts.ts';
import type { Config } from '../core/config.ts';
import type { Db } from '../core/db.ts';
import { badRequest, conflict, HttpError, tooMany } from '../core/errors.ts';
import { RateLimit } from '../core/limits.ts';
import type { Plugins } from '../plugins/plugins.ts';

const ADDRESS = /^[^\s@<>"',;:\\]+@[A-Za-z0-9.-]+$/;
export const isAddress = (v: string) => v.length <= 254 && ADDRESS.test(v);

type Purpose = 'reset' | 'login' | 'email';
const CODE_MS = 15 * 60_000;
const MAX_TRIES = 5;
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const wrongCode = () => new HttpError(401, 'code_wrong', 'That code is not right, or it is too old');

export class Mail {
  private readonly db: Db;
  private readonly config: Config;
  private readonly accounts: Accounts;
  private readonly now: () => number;
  private readonly plugins: Plugins;
  private readonly log: (message: string) => void;
  /** How often one account is mailed, whoever asks. */
  private readonly perAccount: RateLimit;

  constructor(deps: { db: Db; config: Config; accounts: Accounts; now: () => number; plugins: Plugins; log: (message: string) => void }) {
    this.db = deps.db;
    this.config = deps.config;
    this.accounts = deps.accounts;
    this.now = deps.now;
    this.plugins = deps.plugins;
    this.log = deps.log;
    this.perAccount = new RateLimit(5, 60 * 60_000, deps.now);
  }

  /** Whether a plugin that sends mail is switched on and set up. */
  get enabled() {
    return this.plugins.providers('sendMail').length > 0;
  }

  private get serverName() {
    return this.config.serverName || 'Slopify';
  }

  /** Sends, or throws what the plugin said. */
  private async send(to: string, subject: string, text: string) {
    const [sender] = this.plugins.providers('sendMail');
    if (!sender) throw conflict('This server cannot send mail');
    await sender.ask({ to, subject, text, senderName: this.serverName });
  }

  // --- codes ---------------------------------------------------------------

  /** Mails a new code, replacing any before it. Failures to send are logged, not told: the caller may be a stranger. */
  private async sendCode(user: { id: string; name: string }, purpose: Purpose, to: string, what: string, quiet: boolean) {
    if (!this.perAccount.allow(user.id)) {
      if (quiet) return;
      throw tooMany('Too many codes were asked for. Try again in an hour.');
    }
    const code = String(crypto.randomInt(1_000_000)).padStart(6, '0');
    this.db.run(
      `INSERT INTO mail_codes (user_id, purpose, code_hash, email, expires_at, tries) VALUES (?, ?, ?, ?, ?, 0)
       ON CONFLICT (user_id, purpose) DO UPDATE SET code_hash = excluded.code_hash, email = excluded.email, expires_at = excluded.expires_at, tries = 0`,
      user.id, purpose, sha256(`${user.id}:${purpose}:${code}`), purpose === 'email' ? to : null, this.now() + CODE_MS,
    );
    const text =
      `Your code ${what} is:\n\n    ${code}\n\n` +
      `It is for the account "${user.name}" on ${this.serverName} and works for 15 minutes.\n` +
      'If you did not ask for it, do nothing: without the code nothing happens.\n';
    try {
      await this.send(to, `${code} is your ${this.serverName} code`, text);
    } catch (err) {
      this.log(`Mail to an account's address could not be sent: ${(err as Error).message}`);
      if (!quiet) throw new HttpError(502, 'mail_failed', 'The message could not be sent. Ask an admin to check the mail settings.');
    }
  }

  /** Whether the code is the one that was mailed. Does not use it up. A wrong one counts; a few end the code. */
  private check(userId: string | undefined, purpose: Purpose, given: string): { email: string | null } {
    const row = userId
      ? this.db.get<{ code_hash: string; email: string | null; expires_at: number; tries: number }>(
          'SELECT code_hash, email, expires_at, tries FROM mail_codes WHERE user_id = ? AND purpose = ?', userId, purpose)
      : undefined;
    if (!userId || !row || row.expires_at <= this.now() || row.tries >= MAX_TRIES) throw wrongCode();
    const hash = sha256(`${userId}:${purpose}:${given.replace(/\D/g, '')}`);
    if (!crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(row.code_hash))) {
      this.db.run('UPDATE mail_codes SET tries = tries + 1 WHERE user_id = ? AND purpose = ?', userId, purpose);
      throw wrongCode();
    }
    return { email: row.email };
  }

  private used(userId: string, purpose: Purpose) {
    this.db.run('DELETE FROM mail_codes WHERE user_id = ? AND purpose = ?', userId, purpose);
  }

  // --- what the codes are for ----------------------------------------------

  /**
   * "I forgot my password" and "mail me a code to sign in". Says nothing
   * about whether the account exists or has an address: a stranger learns
   * nothing by asking.
   */
  async ask(login: string, purpose: 'reset' | 'login') {
    if (!this.enabled) return;
    const user = this.accounts.find(login);
    if (!user?.email) return;
    await this.sendCode(user, purpose, user.email, purpose === 'reset' ? 'to choose a new password' : 'to sign in', true);
  }

  /** A new password with the mailed code. The account is signed out everywhere. */
  async resetPassword(login: string, code: string, password: string) {
    const user = this.accounts.find(login);
    this.check(user?.id, 'reset', code);
    this.used(user!.id, 'reset');
    await this.accounts.setPassword(user!.id, password);
    return user!;
  }

  /** Signing in with the mailed code in place of the password. Two-step sign-in is still asked. */
  login(input: { login: string; code: string; twoStep?: string | undefined; device: string; kind: Parameters<Accounts['signInAs']>[2] }) {
    const user = this.accounts.find(input.login);
    this.check(user?.id, 'login', input.code);
    // Asked for the second code: the mailed one stays good for the second try.
    this.accounts.requireTwoStep(user!.id, input.twoStep);
    this.used(user!.id, 'login');
    return this.accounts.signInAs(user!.id, input.device, input.kind);
  }

  /** A person gives their address: a code goes to it, and it counts once the code comes back. */
  async startEmail(user: { id: string; name: string }, email: string) {
    if (!this.enabled) throw conflict('This server sends no mail, so it cannot check the address. An admin can set it for you.');
    const address = email.trim().toLowerCase();
    if (!isAddress(address)) throw badRequest('That is not an address');
    if (this.accounts.emailTaken(address, user.id)) throw conflict('Another account has that address');
    await this.sendCode(user, 'email', address, 'to confirm this address', false);
  }

  confirmEmail(userId: string, code: string) {
    const { email } = this.check(userId, 'email', code);
    this.used(userId, 'email');
    this.accounts.setEmail(userId, email);
  }
}
