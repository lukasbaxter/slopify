import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { cbor } from '../src/auth/webauthn.ts';
import { testServer } from './helpers.ts';

const SITE = 'https://music.example.org';
const sha256 = (b: Uint8Array | string) => crypto.createHash('sha256').update(b).digest();
const b64 = (b: Uint8Array | string) => Buffer.from(b).toString('base64url');

/** A security key in software: makes passkeys and signs with them, the way a real one does. */
class Key {
  private readonly pair = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  readonly id = crypto.randomBytes(16);
  counter = 0;
  userHandle = '';

  private clientData(type: string, challenge: string, origin: string) {
    return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  }

  create(options: { challenge: string; rp: { id: string }; user: { id: string } }, origin = SITE) {
    this.userHandle = options.user.id;
    const jwk = this.pair.publicKey.export({ format: 'jwk' });
    const cose = Buffer.concat([
      Buffer.from('a5010203262001215820', 'hex'), Buffer.from(jwk.x!, 'base64url'),
      Buffer.from('225820', 'hex'), Buffer.from(jwk.y!, 'base64url'),
    ]);
    const authData = Buffer.concat([sha256(options.rp.id), Buffer.from([0x45, 0, 0, 0, 0]), Buffer.alloc(16), Buffer.from([0, this.id.length]), this.id, cose]);
    const attestationObject = Buffer.concat([
      Buffer.from('a363', 'hex'), Buffer.from('fmt'), Buffer.from('64', 'hex'), Buffer.from('none'),
      Buffer.from('67', 'hex'), Buffer.from('attStmt'), Buffer.from('a068', 'hex'), Buffer.from('authData'),
      Buffer.from([0x58, authData.length]), authData,
    ]);
    return {
      id: b64(this.id), rawId: b64(this.id), type: 'public-key',
      response: { clientDataJSON: b64(this.clientData('webauthn.create', options.challenge, origin)), attestationObject: b64(attestationObject), transports: ['usb'] },
    };
  }

  get(options: { challenge: string; rpId: string }, origin = SITE) {
    const clientDataJSON = this.clientData('webauthn.get', options.challenge, origin);
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(this.counter);
    const authenticatorData = Buffer.concat([sha256(options.rpId), Buffer.from([0x05]), counter]);
    const signature = crypto.sign('sha256', Buffer.concat([authenticatorData, sha256(clientDataJSON)]), this.pair.privateKey);
    return {
      id: b64(this.id), rawId: b64(this.id), type: 'public-key',
      response: { clientDataJSON: b64(clientDataJSON), authenticatorData: b64(authenticatorData), signature: b64(signature), userHandle: this.userHandle },
    };
  }
}

async function setup(config = {}) {
  const s = await testServer({ publicUrl: SITE, ...config });
  const token = await s.login('admin', 'first-password');
  const me = (method: string, path: string, body?: unknown) => s.call(method, path, { token, body });
  const add = async (key: Key, name?: string) => {
    const options = (await me('POST', '/auth/passkeys/register/options', { password: 'first-password' })).body;
    return me('POST', '/auth/passkeys/register', { credential: key.create(options), ...(name && { name }) });
  };
  const signIn = async (key: Key, change: (credential: ReturnType<Key['get']>) => void = () => {}, origin = SITE) => {
    const options = (await s.call('POST', '/auth/passkeys/options')).body;
    const credential = key.get(options, origin);
    change(credential);
    return s.call('POST', '/auth/passkeys/login', { body: { credential, device: 'Laptop', kind: 'web' } });
  };
  return { ...s, token, me, add, signIn };
}

test('the few kinds of CBOR a passkey uses are read; nonsense is refused', () => {
  const [map, end] = cbor(Buffer.from('a3016161206242432143010203ff', 'hex'));
  assert.deepEqual([...(map as Map<unknown, unknown>)], [[1, 'a'], [-1, 'BC'], [-2, Buffer.from([1, 2, 3])]]);
  assert.equal(end, 13);
  assert.deepEqual(cbor(Buffer.from('83f4f5f6', 'hex'))[0], [false, true, null]);
  assert.throws(() => cbor(Buffer.from('5803ff', 'hex')));
  assert.throws(() => cbor(Buffer.from('bf', 'hex')));
});

test('a passkey is added with the password, and then signs in with no password at all', async () => {
  const s = await setup();
  assert.deepEqual((await s.call('GET', '/auth/methods')).body, { password: true, passkeys: true, mail: false });
  assert.ok((await s.me('GET', '/capabilities')).body.features.includes('passkeys'));
  assert.equal((await s.me('POST', '/auth/passkeys/register/options', { password: 'wrong' })).status, 403);

  const options = (await s.me('POST', '/auth/passkeys/register/options', { password: 'first-password' })).body;
  assert.deepEqual([options.rp, options.user.name, options.attestation, options.excludeCredentials], [{ id: 'music.example.org', name: 'Slopify' }, 'admin', 'none', []]);
  const key = new Key();
  const added = await s.me('POST', '/auth/passkeys/register', { credential: key.create(options), name: ' YubiKey ' });
  assert.deepEqual([added.status, added.body.name, added.body.id, added.body.lastUsedAt], [200, 'YubiKey', b64(key.id), null]);
  // The same answer does not work twice, and the same key is not added twice.
  assert.equal((await s.me('POST', '/auth/passkeys/register', { credential: key.create(options) })).status, 401);
  assert.equal((await s.add(key)).status, 409);
  const next = (await s.me('POST', '/auth/passkeys/register/options', { password: 'first-password' })).body;
  assert.deepEqual(next.excludeCredentials, [{ type: 'public-key', id: b64(key.id), transports: ['usb'] }]);

  const signedIn = await s.signIn(key);
  assert.deepEqual([signedIn.status, signedIn.body.user.name], [200, 'admin']);
  assert.equal((await s.call('GET', '/auth/me', { token: signedIn.body.token })).body.name, 'admin');
  const devices = (await s.me('GET', '/auth/devices')).body;
  assert.ok(devices.some((d: any) => d.name === 'Laptop'));
  assert.ok((await s.me('GET', '/auth/passkeys')).body[0].lastUsedAt);
  assert.ok((await s.me('GET', '/audit')).body.some((e: any) => e.event === 'login.passkey'));
});

test('a passkey answer is refused when anything about it is off', async () => {
  const s = await setup();
  const key = new Key();
  await s.add(key);
  const refused = async (res: Promise<{ status: number; body: any }>) => assert.equal((await res).status, 401);

  await refused(s.signIn(new Key()));                                         // a key nobody registered
  await refused(s.signIn(key, () => {}, 'https://evil.example.com'));         // asked for by another site
  await refused(s.signIn(key, (c) => { c.response.signature = b64(crypto.randomBytes(70)); }));
  await refused(s.signIn(key, (c) => { c.response.userHandle = b64('someone-else'); }));
  // Signed by another key under this key's name.
  const other = new Key();
  await refused(s.signIn(other, (c) => { c.id = b64(key.id); c.response.userHandle = ''; }));
  // An answer to a challenge the server never gave, and one sent a second time.
  const made = key.get({ challenge: b64(crypto.randomBytes(32)), rpId: 'music.example.org' });
  await refused(s.call('POST', '/auth/passkeys/login', { body: { credential: made } }));
  const options = (await s.call('POST', '/auth/passkeys/options')).body;
  const once = key.get(options);
  assert.equal((await s.call('POST', '/auth/passkeys/login', { body: { credential: once } })).status, 200);
  await refused(s.call('POST', '/auth/passkeys/login', { body: { credential: once } }));
  // Too late.
  const late = (await s.call('POST', '/auth/passkeys/options')).body;
  s.clock.now += 6 * 60_000;
  await refused(s.call('POST', '/auth/passkeys/login', { body: { credential: key.get(late) } }));
  // A sign-in challenge does not let anyone add a passkey.
  const signInChallenge = (await s.call('POST', '/auth/passkeys/options')).body;
  const sneaky = new Key().create({ challenge: signInChallenge.challenge, rp: { id: 'music.example.org' }, user: { id: 'x' } });
  assert.equal((await s.me('POST', '/auth/passkeys/register', { credential: sneaky })).status, 401);
  // A key made for another site.
  const forOther = (await s.me('POST', '/auth/passkeys/register/options', { password: 'first-password' })).body;
  assert.equal((await s.me('POST', '/auth/passkeys/register', { credential: new Key().create({ ...forOther, rp: { id: 'other.example.org' } }) })).status, 400);

  // A key that counts: going up is fine, standing still means a copy.
  const counting = new Key();
  await s.add(counting);
  counting.counter = 5;
  assert.equal((await s.signIn(counting)).status, 200);
  await refused(s.signIn(counting));
  counting.counter = 6;
  assert.equal((await s.signIn(counting)).status, 200);
});

test('passkeys are renamed and removed; an admin removes them all; each account sees only its own', async () => {
  const s = await setup({ passkeyOrigins: ['android:apk-key-hash:abc'] });
  const [first, second] = [new Key(), new Key()];
  await s.add(first);
  await s.add(second);
  assert.deepEqual((await s.me('GET', '/auth/passkeys')).body.map((p: any) => p.name), ['Passkey 1', 'Passkey 2']);
  assert.equal((await s.me('PUT', `/auth/passkeys/${b64(first.id)}`, { name: 'Phone' })).body.name, 'Phone');
  // An app named in the settings may ask too.
  assert.equal((await s.signIn(first, () => {}, 'android:apk-key-hash:abc')).status, 200);

  const made = (await s.me('POST', '/users', { name: 'bo', role: 'user' })).body;
  const boToken = await s.login('bo', made.temporaryPassword);
  await s.call('POST', '/auth/password', { token: boToken, body: { password: 'bo-new-password' } });
  assert.deepEqual((await s.call('GET', '/auth/passkeys', { token: boToken })).body, []);
  assert.equal((await s.call('DELETE', `/auth/passkeys/${b64(first.id)}`, { token: boToken })).status, 404);

  assert.equal((await s.me('DELETE', `/auth/passkeys/${b64(first.id)}`)).status, 200);
  assert.equal((await s.signIn(first)).status, 401);
  assert.equal((await s.signIn(second)).status, 200);
  const admin = (await s.me('GET', '/auth/me')).body.id;
  assert.deepEqual((await s.me('DELETE', `/users/${admin}/passkeys`)).body, { removed: 1 });
  assert.equal((await s.signIn(second)).status, 401);
});

test('with no fixed https address there are no passkeys; Apple apps are named when set', async () => {
  const plain = await setup({ publicUrl: 'http://192.168.1.20:8096' });
  assert.deepEqual((await plain.call('GET', '/auth/methods')).body, { password: true, passkeys: false, mail: false });
  assert.equal((await plain.call('POST', '/auth/passkeys/options')).status, 404);
  assert.equal((await plain.app.inject({ url: '/.well-known/apple-app-site-association' })).statusCode, 404);

  const s = await setup({ appleAppIds: ['ABCDE12345.org.example.music'] });
  const file = await s.app.inject({ url: '/.well-known/apple-app-site-association' });
  assert.deepEqual(file.json(), { webcredentials: { apps: ['ABCDE12345.org.example.music'] } });
});
