import assert from 'node:assert/strict';
import test from 'node:test';
import { hashPassword, temporaryPassword, verifyPassword } from '../src/auth/passwords.ts';

test('a hash verifies its own password and no other', async () => {
  const hash = await hashPassword('correct horse');
  assert.match(hash, /^\$argon2id\$v=19\$m=65536,t=3,p=4\$/);
  assert.equal(await verifyPassword(hash, 'correct horse'), true);
  assert.equal(await verifyPassword(hash, 'correct horsf'), false);
});

test('reads the settings from the stored hash, as old accounts need', async () => {
  // argon2id, m=65536 t=3 p=4, salt "somesaltsomesalt", password "password".
  const stored = '$argon2id$v=19$m=65536,t=3,p=4$c29tZXNhbHRzb21lc2FsdA$gduXp+Z6iReEolmbyHn5V8s1EtJzmEvZfYoY/Fn/AeI';
  assert.equal(await verifyPassword(stored, 'password'), true);
  assert.equal(await verifyPassword(stored, 'Password'), false);
});

test('rubbish is not a valid hash', async () => {
  assert.equal(await verifyPassword('', 'x'), false);
  assert.equal(await verifyPassword('admin', 'admin'), false);
});

test('temporary passwords look like abcd-efgh-jkmn', () => {
  assert.match(temporaryPassword(), /^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/);
});
