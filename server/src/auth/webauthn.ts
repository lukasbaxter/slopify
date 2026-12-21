// Checking what a passkey sends (WebAuthn). Two messages exist: one when a
// passkey is made (it carries the new public key) and one at each sign-in
// (a signature made with the private key, which never leaves the device).
// Both say which site they were made for and which challenge they answer;
// that is what stops one site's passkey from being used at another, and an
// old answer from being sent again.
//
// The attestation (a maker's certificate for the device) is not asked for
// and not checked: who built the key does not matter here.
import crypto from 'node:crypto';

type JsonWebKey = Parameters<typeof crypto.createPublicKey>[0] extends infer I ? (I extends { format: 'jwk'; key: infer K } ? K : never) : never;

const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64url');
const sha256 = (b: Uint8Array | string) => crypto.createHash('sha256').update(b).digest();

class Invalid extends Error {}
const must: (ok: unknown, why: string) => asserts ok = (ok, why) => {
  if (!ok) throw new Invalid(why);
};

/** One CBOR value from `buf` at `at`: the few kinds a passkey uses. Returns the value and where the next begins. */
export function cbor(buf: Buffer, at = 0, depth = 0): [unknown, number] {
  must(depth < 8 && at < buf.length, 'cbor');
  const major = buf[at]! >> 5;
  const info = buf[at]! & 31;
  let n = info;
  let next = at + 1;
  if (info >= 24) {
    const size = { 24: 1, 25: 2, 26: 4 }[info as 24 | 25 | 26];
    must(size && next + size <= buf.length, 'cbor');
    n = buf.readUIntBE(next, size);
    next += size;
  }
  switch (major) {
    case 0: return [n, next];
    case 1: return [-1 - n, next];
    case 2:
    case 3: {
      must(next + n <= buf.length, 'cbor');
      const bytes = buf.subarray(next, next + n);
      return [major === 2 ? bytes : bytes.toString('utf8'), next + n];
    }
    case 4: {
      must(n <= 64, 'cbor');
      const list: unknown[] = [];
      for (let i = 0; i < n; i++) {
        const [v, after] = cbor(buf, next, depth + 1);
        list.push(v);
        next = after;
      }
      return [list, next];
    }
    case 5: {
      must(n <= 64, 'cbor');
      const map = new Map<unknown, unknown>();
      for (let i = 0; i < n; i++) {
        const [k, afterKey] = cbor(buf, next, depth + 1);
        const [v, afterValue] = cbor(buf, afterKey, depth + 1);
        map.set(k, v);
        next = afterValue;
      }
      return [map, next];
    }
    case 7:
      must(info === 20 || info === 21 || info === 22, 'cbor');
      return [info === 20 ? false : info === 21 ? true : null, next];
    default:
      throw new Invalid('cbor');
  }
}

/** The public key as the authenticator writes it (COSE), as a JWK. */
function publicKeyFrom(map: Map<unknown, unknown>): { alg: number; jwk: JsonWebKey } {
  const bytes = (k: number) => {
    const v = map.get(k);
    must(Buffer.isBuffer(v) && v.length > 0 && v.length <= 1024, 'key');
    return b64(v);
  };
  const [kty, alg] = [map.get(1), map.get(3)];
  if (kty === 2 && alg === -7 && map.get(-1) === 1) return { alg, jwk: { kty: 'EC', crv: 'P-256', x: bytes(-2), y: bytes(-3) } };
  if (kty === 3 && alg === -257) return { alg, jwk: { kty: 'RSA', n: bytes(-1), e: bytes(-2) } };
  if (kty === 1 && alg === -8 && map.get(-1) === 6) return { alg, jwk: { kty: 'OKP', crv: 'Ed25519', x: bytes(-2) } };
  throw new Invalid('That kind of key is not supported');
}

/** The kinds of key asked for, best first. */
export const KEY_KINDS = [-8, -7, -257];

export interface Expected {
  /** The challenge that was handed out, base64url. */
  challenge: string;
  /** The site's name for passkeys: its host name. */
  rpId: string;
  /** Where the page (or app) asking may be. */
  origins: string[];
}

function clientData(json: Buffer, type: string, expected: Expected) {
  let data: { type?: unknown; challenge?: unknown; origin?: unknown; crossOrigin?: unknown };
  try {
    data = JSON.parse(json.toString('utf8'));
  } catch {
    throw new Invalid('client data');
  }
  must(data.type === type, 'Not that kind of answer');
  must(typeof data.challenge === 'string' && data.challenge === expected.challenge, 'Not an answer to this challenge');
  must(typeof data.origin === 'string' && expected.origins.includes(data.origin), `Made for another site (${String(data.origin).slice(0, 80)})`);
  must(data.crossOrigin !== true, 'Made inside another site');
}

function authenticatorData(data: Buffer, rpId: string) {
  must(data.length >= 37, 'authenticator data');
  must(crypto.timingSafeEqual(data.subarray(0, 32), sha256(rpId)), 'Made for another site');
  const flags = data[32]!;
  must(flags & 0x01, 'Nobody was present');
  return { flags, verified: (flags & 0x04) !== 0, signCount: data.readUInt32BE(33), hasKey: (flags & 0x40) !== 0 };
}

export interface NewPasskey { id: string; alg: number; publicKey: JsonWebKey; signCount: number }

/** A passkey that was just made. Throws when the message is not a true answer to the challenge. */
export function verifyRegistration(response: { clientDataJSON: string; attestationObject: string }, expected: Expected): NewPasskey {
  clientData(Buffer.from(response.clientDataJSON, 'base64url'), 'webauthn.create', expected);
  const [attestation] = cbor(Buffer.from(response.attestationObject, 'base64url'));
  must(attestation instanceof Map, 'attestation');
  const data = attestation.get('authData');
  must(Buffer.isBuffer(data), 'attestation');
  const info = authenticatorData(data, expected.rpId);
  must(info.hasKey && data.length >= 55, 'No key in it');
  const idLength = data.readUInt16BE(53);
  must(idLength > 0 && idLength <= 1023 && data.length > 55 + idLength, 'No key in it');
  const id = data.subarray(55, 55 + idLength);
  const [cose] = cbor(data, 55 + idLength);
  must(cose instanceof Map, 'No key in it');
  const key = publicKeyFrom(cose);
  // It must really be a key.
  crypto.createPublicKey({ key: key.jwk, format: 'jwk' });
  return { id: b64(id), alg: key.alg, publicKey: key.jwk, signCount: info.signCount };
}

/** A sign-in with a passkey whose public key is known. Returns its counter. Throws when it is not right. */
export function verifyAssertion(
  response: { clientDataJSON: string; authenticatorData: string; signature: string },
  key: { alg: number; publicKey: JsonWebKey; signCount: number },
  expected: Expected,
): { signCount: number; verified: boolean } {
  const json = Buffer.from(response.clientDataJSON, 'base64url');
  clientData(json, 'webauthn.get', expected);
  const data = Buffer.from(response.authenticatorData, 'base64url');
  const info = authenticatorData(data, expected.rpId);
  const signed = Buffer.concat([data, sha256(json)]);
  const publicKey = crypto.createPublicKey({ key: key.publicKey, format: 'jwk' });
  const ok = crypto.verify(key.alg === -8 ? null : 'sha256', signed, publicKey, Buffer.from(response.signature, 'base64url'));
  must(ok, 'The signature is not right');
  // Keys that count go up each time. One that does not has been copied. (Passkeys kept in a
  // password manager or a phone's keychain do not count at all: always 0.)
  must((info.signCount === 0 && key.signCount === 0) || info.signCount > key.signCount, 'This key seems to have been copied');
  return { signCount: info.signCount, verified: info.verified };
}

export const isInvalid = (err: unknown): err is Error => err instanceof Invalid;
export const newChallenge = () => crypto.randomBytes(32).toString('base64url');
