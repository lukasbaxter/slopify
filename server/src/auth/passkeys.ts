// Passkeys for accounts: making them, signing in with them, removing them.
// They work only at one fixed address, the PUBLIC_URL (https, or localhost):
// a passkey is tied to the host name it was made for.
//
// A passkey sign-in asks no password and no two-step code: the key is
// something the person has, and the device asks for their finger, face or
// PIN before using it.
import type { DeviceKind } from '@slopify/contract';
import type { Config } from '../core/config.ts';
import type { Db } from '../core/db.ts';
import { badRequest, conflict, HttpError, notFound, unauthorized } from '../core/errors.ts';
import type { Accounts } from './accounts.ts';
import { isInvalid, KEY_KINDS, newChallenge, verifyAssertion, verifyRegistration, type Expected } from './webauthn.ts';

const CHALLENGE_MS = 5 * 60_000;
const MAX_CHALLENGES = 5000;
const MAX_PER_ACCOUNT = 20;

interface Row {
  id: string; user_id: string; name: string; public_key: string; alg: number; sign_count: number;
  transports: string; created_at: number; last_used_at: number | null;
}
const shown = (r: Row) => ({ id: r.id, name: r.name, createdAt: r.created_at, lastUsedAt: r.last_used_at });
const handle = (userId: string) => Buffer.from(userId, 'utf8').toString('base64url');

export class Passkeys {
  private readonly db: Db;
  private readonly config: Config;
  private readonly accounts: Accounts;
  private readonly now: () => number;
  /** Challenges handed out and not yet answered: for a sign-in (no account yet) or for a new passkey of one account. */
  private readonly challenges = new Map<string, { at: number; userId: string | null }>();

  constructor(db: Db, config: Config, accounts: Accounts, now: () => number) {
    this.db = db;
    this.config = config;
    this.accounts = accounts;
    this.now = now;
  }

  /** The host name passkeys are tied to, or null when there is no address they could work at. */
  get rpId(): string | null {
    try {
      const url = new URL(this.config.publicUrl);
      return url.protocol === 'https:' || url.hostname === 'localhost' ? url.hostname : null;
    } catch {
      return null;
    }
  }

  get enabled() {
    return this.rpId !== null;
  }

  private expected(challenge: string): Expected {
    const rpId = this.rpId;
    if (!rpId) throw new HttpError(404, 'not_found', 'Passkeys need the server to have a fixed https address (PUBLIC_URL)');
    return { challenge, rpId, origins: [new URL(this.config.publicUrl).origin, ...this.config.passkeyOrigins] };
  }

  private challenge(userId: string | null): string {
    const now = this.now();
    for (const [c, v] of this.challenges) if (now - v.at > CHALLENGE_MS) this.challenges.delete(c);
    // Full of unanswered ones (anyone may ask): the oldest make room.
    while (this.challenges.size >= MAX_CHALLENGES) this.challenges.delete(this.challenges.keys().next().value!);
    const challenge = newChallenge();
    this.challenges.set(challenge, { at: now, userId });
    return challenge;
  }

  /** The challenge an answer claims to answer, if it was handed out for this purpose. It is used up. */
  private take(clientDataJSON: string, userId: string | null): string {
    let challenge = '';
    try {
      challenge = String(JSON.parse(Buffer.from(clientDataJSON, 'base64url').toString('utf8')).challenge ?? '');
    } catch {
      // Refused below.
    }
    const known = this.challenges.get(challenge);
    this.challenges.delete(challenge);
    if (!known || this.now() - known.at > CHALLENGE_MS || known.userId !== userId) throw unauthorized('That took too long. Try again.');
    return challenge;
  }

  // --- signing in --------------------------------------------------------

  /** What the browser or app needs to ask for a passkey. Any passkey of this site may answer. */
  loginOptions() {
    const { rpId, challenge } = this.expected(this.challenge(null));
    return { challenge, rpId, timeout: CHALLENGE_MS, userVerification: 'preferred' as const, allowCredentials: [] };
  }

  login(input: {
    credential: { id: string; response: { clientDataJSON: string; authenticatorData: string; signature: string; userHandle?: string | null | undefined } };
    device: string;
    kind: DeviceKind;
  }) {
    const expected = this.expected(this.take(input.credential.response.clientDataJSON, null));
    const row = this.db.get<Row>('SELECT * FROM passkeys WHERE id = ?', input.credential.id);
    const refuse = (why: string) => new HttpError(401, 'unauthorized', why);
    if (!row) throw refuse('That passkey is not known here');
    const claimed = input.credential.response.userHandle;
    if (claimed && claimed !== handle(row.user_id)) throw refuse('That passkey is not known here');
    try {
      const { signCount } = verifyAssertion(input.credential.response, { alg: row.alg, publicKey: JSON.parse(row.public_key), signCount: row.sign_count }, expected);
      this.db.run('UPDATE passkeys SET sign_count = ?, last_used_at = ? WHERE id = ?', signCount, this.now(), row.id);
    } catch (err) {
      if (isInvalid(err)) throw refuse(err.message);
      throw err;
    }
    return { ...this.accounts.signInAs(row.user_id, input.device, input.kind), passkey: row.name };
  }

  // --- an account's passkeys ---------------------------------------------

  list(userId: string) {
    return this.db.all<Row>('SELECT * FROM passkeys WHERE user_id = ? ORDER BY created_at, rowid', userId).map(shown);
  }

  /** What the browser or app needs to make a new passkey for the account. Asks the password: a passkey is a way in that stays. */
  async registerOptions(user: { id: string; name: string }, password: string) {
    const rpId = this.expected('').rpId;
    await this.accounts.mustKnowPassword(user.id, password);
    const mine = this.db.all<Row>('SELECT * FROM passkeys WHERE user_id = ?', user.id);
    if (mine.length >= MAX_PER_ACCOUNT) throw badRequest(`An account has at most ${MAX_PER_ACCOUNT} passkeys`);
    return {
      rp: { id: rpId, name: this.config.serverName || 'Slopify' },
      user: { id: handle(user.id), name: user.name, displayName: user.name },
      challenge: this.challenge(user.id),
      pubKeyCredParams: KEY_KINDS.map((alg) => ({ type: 'public-key' as const, alg })),
      timeout: CHALLENGE_MS,
      attestation: 'none' as const,
      // Kept on the device itself, so signing in needs no name typed first.
      authenticatorSelection: { residentKey: 'required' as const, requireResidentKey: true as const, userVerification: 'preferred' as const },
      // The same device does not make a second one.
      excludeCredentials: mine.map((p) => ({ type: 'public-key' as const, id: p.id, transports: JSON.parse(p.transports) as string[] })),
    };
  }

  register(userId: string, input: { credential: { response: { clientDataJSON: string; attestationObject: string; transports?: string[] | undefined } }; name?: string | undefined }) {
    const expected = this.expected(this.take(input.credential.response.clientDataJSON, userId));
    let made;
    try {
      made = verifyRegistration(input.credential.response, expected);
    } catch (err) {
      if (isInvalid(err)) throw badRequest(err.message);
      throw err;
    }
    if (this.db.get('SELECT 1 FROM passkeys WHERE id = ?', made.id)) throw conflict('That passkey is registered already');
    const count = this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM passkeys WHERE user_id = ?', userId)!.n;
    const name = input.name?.trim().slice(0, 60) || `Passkey ${count + 1}`;
    const transports = (input.credential.response.transports ?? []).filter((t) => /^[a-z-]{1,20}$/.test(t)).slice(0, 8);
    this.db.run(
      'INSERT INTO passkeys (id, user_id, name, public_key, alg, sign_count, transports, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      made.id, userId, name, JSON.stringify(made.publicKey), made.alg, made.signCount, JSON.stringify(transports), this.now(),
    );
    return shown(this.mine(userId, made.id));
  }

  private mine(userId: string, id: string): Row {
    const row = this.db.get<Row>('SELECT * FROM passkeys WHERE id = ? AND user_id = ?', id, userId);
    if (!row) throw notFound('passkey');
    return row;
  }

  rename(userId: string, id: string, name: string) {
    this.mine(userId, id);
    this.db.run('UPDATE passkeys SET name = ? WHERE id = ?', name, id);
    return shown(this.mine(userId, id));
  }

  remove(userId: string, id: string) {
    this.mine(userId, id);
    this.db.run('DELETE FROM passkeys WHERE id = ?', id);
  }

  /** All of an account's passkeys, by an admin: for a lost or stolen device. Returns how many. */
  removeAll(userId: string): number {
    return this.db.run('DELETE FROM passkeys WHERE user_id = ?', userId);
  }
}
