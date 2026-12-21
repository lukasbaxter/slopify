// Password hashing with argon2id, using Node's built-in implementation.
//
// A hash is stored as one string in the standard "PHC" form, which carries
// its own settings and salt:
//   $argon2id$v=19$m=65536,t=3,p=4$<salt>$<hash>
// Hashes made by the old server (the `argon2` npm package) have the same
// form, so imported accounts keep their passwords.
import crypto from 'node:crypto';
import { promisify } from 'node:util';

const argon2 = promisify(crypto.argon2);
const b64 = (b: Buffer) => b.toString('base64').replace(/=+$/, '');

// memory is in KiB. These are the OWASP-recommended class of settings and
// the old server's defaults.
const SETTINGS = { memory: 65536, passes: 3, parallelism: 4, tagLength: 32 };

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const hash = await argon2('argon2id', { message: Buffer.from(password), nonce: salt, ...SETTINGS });
  const { memory: m, passes: t, parallelism: p } = SETTINGS;
  return `$argon2id$v=19$m=${m},t=${t},p=${p}$${b64(salt)}$${b64(hash)}`;
}

export async function verifyPassword(stored: string, password: string): Promise<boolean> {
  const match = /^\$(argon2id|argon2i|argon2d)\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([^$]+)\$([^$]+)$/.exec(stored);
  if (!match) return false;
  const [, algorithm, m, t, p, salt, expected] = match;
  const want = Buffer.from(expected!, 'base64');
  const got = await argon2(algorithm as 'argon2id', {
    message: Buffer.from(password),
    nonce: Buffer.from(salt!, 'base64'),
    memory: Number(m),
    passes: Number(t),
    parallelism: Number(p),
    tagLength: want.length,
  });
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

// A password an admin reads out or types into a message: three groups of
// four from letters and digits nobody confuses (no 0/o, 1/l/i). About 60
// bits. Only good until the person picks their own.
const READABLE = 'abcdefghjkmnpqrstuvwxyz23456789';
export const temporaryPassword = () =>
  Array.from({ length: 3 }, () =>
    Array.from({ length: 4 }, () => READABLE[crypto.randomInt(READABLE.length)]).join(''),
  ).join('-');
