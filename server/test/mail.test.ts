import assert from 'node:assert/strict';
import net from 'node:net';
import test from 'node:test';
import { compose, isAddress, sendMail, type MailServer, type Message } from '../../plugins/smtp/smtp.ts';
import smtp from '../../plugins/smtp/plugin.ts';
import { codeAt, stepAt } from '../src/auth/totp.ts';
import { testServer } from './helpers.ts';

type Sent = { to: string; subject: string; text: string; senderName: string };

async function setup(options: { configured?: boolean } = {}) {
  const sent: { message: Sent }[] = [];
  let failing: Error | null = null;
  const s = await testServer({ loginAttemptsPerMinute: 50 });
  // A plugin that "sends" into a list.
  if (options.configured !== false) {
    await s.services.plugins.add({
      id: 'testmail', name: 'Test mail', description: '', version: '1', enabledByDefault: true,
      setup: () => ({
        sendMail: async (message) => {
          if (failing) throw failing;
          sent.push({ message });
        },
      }),
    });
  }
  const token = await s.login('admin', 'first-password');
  const me = (method: string, path: string, body?: unknown) => s.call(method, path, { token, body });
  const lastCode = () => /^\s+(\d{6})$/m.exec(sent.at(-1)!.message.text)![1]!;
  /** The admin account gets an address, confirmed. */
  const giveEmail = async (email = 'me@example.org') => {
    await me('PUT', '/auth/me/email', { email, password: 'first-password' });
    return me('POST', '/auth/me/email/confirm', { code: lastCode() });
  };
  return { ...s, token, me, sent, lastCode, giveEmail, fail: (err: Error | null) => (failing = err) };
}

test('mail is there when a plugin that sends it is on, and gone when it is off', async () => {
  const s = await setup();
  assert.equal((await s.call('GET', '/auth/methods')).body.mail, true);
  // The plugin could not send: the person is told to ask an admin, not what the mail server said.
  s.fail(new Error('535 bad credentials for box@example.org'));
  const failed = await s.me('PUT', '/auth/me/email', { email: 'me@example.org', password: 'first-password' });
  assert.deepEqual([failed.status, failed.body.error], [502, 'mail_failed']);
  assert.ok(!failed.body.message.includes('535'));
  assert.ok(s.logs.some((l) => l.includes('535 bad credentials')));
  await s.me('PUT', '/plugins/testmail', { enabled: false });
  assert.equal((await s.call('GET', '/auth/methods')).body.mail, false);
});

test('an account may have an address: confirmed by a mailed code, and then it signs in like the name does', async () => {
  const s = await setup();
  assert.equal((await s.me('PUT', '/auth/me/email', { email: 'Me@Example.org', password: 'wrong' })).status, 403);
  const asked = await s.me('PUT', '/auth/me/email', { email: 'Me@Example.org', password: 'first-password' });
  assert.deepEqual(asked.body, { pending: 'me@example.org' });
  assert.deepEqual([s.sent[0]!.message.to, s.sent[0]!.message.senderName], ['me@example.org', 'Slopify']);
  assert.match(s.sent[0]!.message.subject, /^\d{6} is your Slopify code$/);
  // Not theirs until the code comes back.
  assert.equal((await s.me('GET', '/auth/me')).body.email, null);
  assert.equal((await s.me('POST', '/auth/me/email/confirm', { code: '000000' })).body.error, 'code_wrong');
  const confirmed = await s.me('POST', '/auth/me/email/confirm', { code: s.lastCode() });
  assert.deepEqual([confirmed.status, confirmed.body.email], [200, 'me@example.org']);
  assert.equal((await s.me('POST', '/auth/me/email/confirm', { code: s.lastCode() })).status, 401, 'a code works once');

  // Name or address, the same password.
  const signIn = (username: string, password = 'first-password') => s.call('POST', '/auth/login', { body: { username, password } });
  assert.equal((await signIn('ME@example.org')).body.user.name, 'admin');
  assert.equal((await signIn('admin')).status, 200);
  assert.equal((await signIn('me@example.org', 'wrong')).status, 401);
  assert.equal((await signIn('other@example.org')).status, 401);

  // Nobody else can take it; removing it takes the password.
  const made = (await s.me('POST', '/users', { name: 'bo', role: 'user' })).body;
  const bo = await s.login('bo', made.temporaryPassword);
  await s.call('POST', '/auth/password', { token: bo, body: { password: 'bo-new-password' } });
  assert.equal((await s.call('PUT', '/auth/me/email', { token: bo, body: { email: 'me@example.org', password: 'bo-new-password' } })).status, 409);
  assert.deepEqual((await s.me('PUT', '/auth/me/email', { email: null, password: 'first-password' })).body, { pending: null });
  assert.equal((await signIn('me@example.org')).status, 401);
});

test('a forgotten password is replaced with a mailed code', async () => {
  const s = await setup();
  await s.giveEmail();
  const before = s.sent.length;
  // Asking tells a stranger nothing: the same answer for an account, for none, for one without an address.
  for (const username of ['admin', 'nobody', 'me@example.org', 'who@example.org']) {
    assert.deepEqual((await s.call('POST', '/auth/password/forgot', { body: { username } })).body, { ok: true });
  }
  assert.equal(s.sent.length, before + 2);
  assert.match(s.sent.at(-1)!.message.text, /to choose a new password/);
  const code = s.lastCode();
  const reset = (c: string, username = 'admin') => s.call('POST', '/auth/password/reset', { body: { username, code: c, password: 'a-brand-new-password' } });
  // The earlier code was replaced by the later; a wrong one is refused; so is one for another purpose.
  assert.equal((await reset('000000')).body.error, 'code_wrong');
  assert.equal((await reset(code, 'nobody')).status, 401);
  assert.equal((await reset(code, 'me@example.org')).status, 200);
  // Signed out everywhere; the new password works, the old does not, the code is used.
  assert.equal((await s.me('GET', '/auth/me')).status, 401);
  assert.equal((await s.call('POST', '/auth/login', { body: { username: 'admin', password: 'first-password' } })).status, 401);
  assert.equal((await s.call('POST', '/auth/login', { body: { username: 'admin', password: 'a-brand-new-password' } })).status, 200);
  assert.equal((await reset(code)).status, 401);

  // Five wrong tries end a code, even for the right one after; and it runs out.
  await s.call('POST', '/auth/password/forgot', { body: { username: 'admin' } });
  const second = s.lastCode();
  for (let i = 0; i < 5; i++) await reset(second === '111111' ? '222222' : '111111');
  assert.equal((await reset(second)).status, 401);
  await s.call('POST', '/auth/password/forgot', { body: { username: 'admin' } });
  s.clock.now += 16 * 60_000;
  assert.equal((await reset(s.lastCode())).status, 401);
});

test('a mailed code signs in in place of the password; two-step is still asked', async () => {
  const s = await setup();
  await s.giveEmail();
  const ask = () => s.call('POST', '/auth/mail-code', { body: { username: 'me@example.org' } });
  const signIn = (code: string, twoStep?: string) => s.call('POST', '/auth/mail-code/login', { body: { username: 'admin', code, device: 'Phone', kind: 'phone', ...(twoStep && { twoStep }) } });
  await ask();
  assert.match(s.sent.at(-1)!.message.text, /to sign in/);
  const code = s.lastCode();
  assert.equal((await signIn(code === '123456' ? '654321' : '123456')).body.error, 'code_wrong');
  // A code to sign in does not choose a new password.
  assert.equal((await s.call('POST', '/auth/password/reset', { body: { username: 'admin', code, password: 'a-brand-new-password' } })).status, 401);
  const ok = await signIn(code);
  assert.deepEqual([ok.status, ok.body.user.name], [200, 'admin']);
  assert.equal((await signIn(code)).status, 401);

  // With two-step on: the mailed code alone is not enough, and stays good while the second is asked for.
  const { secret } = (await s.me('POST', '/auth/two-step/setup', { password: 'first-password' })).body;
  await s.me('POST', '/auth/two-step/enable', { code: codeAt(secret, stepAt(s.clock.now)) });
  s.clock.now += 30_000;
  await ask();
  const mailed = s.lastCode();
  assert.equal((await signIn(mailed)).body.error, 'code_required');
  assert.equal((await signIn(mailed, '000000')).body.error, 'code_wrong');
  assert.equal((await signIn(mailed, codeAt(secret, stepAt(s.clock.now)))).status, 200);

  // One account is mailed only so often.
  const count = s.sent.length;
  for (let i = 0; i < 8; i++) await ask();
  assert.ok(s.sent.length - count <= 5);
  const events = (await s.me('GET', '/audit')).body.map((e: any) => e.event);
  assert.ok(events.includes('login.mailed-code') && events.includes('login.failed'));
});

test('without a mail server nothing is mailed, and an admin can still set an address', async () => {
  const s = await setup({ configured: false });
  assert.equal((await s.me('PUT', '/auth/me/email', { email: 'me@example.org', password: 'first-password' })).status, 409);
  const id = (await s.me('GET', '/auth/me')).body.id;
  assert.equal((await s.me('PUT', `/users/${id}/email`, { email: 'me@example.org' })).body.email, 'me@example.org');
  assert.deepEqual((await s.call('POST', '/auth/password/forgot', { body: { username: 'admin' } })).body, { ok: true });
  assert.equal(s.sent.length, 0);
  assert.equal((await s.call('POST', '/auth/login', { body: { username: 'me@example.org', password: 'first-password' } })).status, 200);
});

test('a message is handed to a mail server the way a mail program does it', async () => {
  // A mail server that takes one message and writes down what it was told.
  const heard: string[] = [];
  let data = '';
  const server = net.createServer((socket) => {
    let inData = false;
    let buffer = '';
    socket.write('220 test ESMTP\r\n');
    socket.on('data', (chunk) => {
      buffer += chunk.toString();
      let end;
      while ((end = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (inData) {
          if (line === '.') { inData = false; socket.write('250 queued\r\n'); } else data += `${line}\n`;
          continue;
        }
        heard.push(line);
        if (line.startsWith('EHLO')) socket.write('250-test\r\n250-AUTH PLAIN LOGIN\r\n250 SIZE 1000000\r\n');
        else if (line.startsWith('AUTH PLAIN')) socket.write(Buffer.from(line.slice(11), 'base64').toString() === '\0box\0secret' ? '235 ok\r\n' : '535 5.7.8 bad credentials\r\n');
        else if (line.startsWith('DATA')) { inData = true; socket.write('354 go on\r\n'); }
        else if (line.startsWith('QUIT')) { socket.write('221 bye\r\n'); socket.end(); }
        else socket.write('250 ok\r\n');
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as net.AddressInfo).port;
  const box: MailServer = { host: '127.0.0.1', port, security: 'none', username: 'box', password: 'secret' };
  const message: Message = { from: 'music@example.org', fromName: 'Música', to: 'jo@example.org', subject: 'Código 123456', text: 'Line one\n.\nLíne three\n' };
  try {
    await sendMail(box, message);
    assert.deepEqual(heard.map((l) => l.replace(/^(EHLO|AUTH PLAIN) .*/, '$1')), ['EHLO', 'AUTH PLAIN', 'MAIL FROM:<music@example.org>', 'RCPT TO:<jo@example.org>', 'DATA', 'QUIT']);
    assert.match(data, /^From: =\?UTF-8\?B\?[A-Za-z0-9+/=]+\?= <music@example\.org>$/m);
    assert.match(data, /^Subject: =\?UTF-8\?B\?/m);
    const body = data.split('\n\n')[1]!;
    assert.equal(Buffer.from(body, 'base64').toString(), 'Line one\r\n.\r\nLíne three\r\n');

    // The same through the plugin, as an admin sets it up and presses "Send a test message".
    const s = await testServer();
    const token = await s.login('admin', 'first-password');
    await s.services.plugins.add(smtp, true);
    const admin = (method: string, p: string, body?: unknown) => s.call(method, p, { token, body });
    assert.deepEqual((await admin('GET', '/plugins')).body[0].provides, []);
    assert.equal((await s.call('GET', '/auth/methods')).body.mail, false);
    const on = (await admin('PUT', '/plugins/smtp', { enabled: true, values: { host: '127.0.0.1', port, security: 'none', username: 'box', password: 'secret', from: 'music@example.org' } })).body;
    assert.deepEqual([on.provides, on.settings.find((x: any) => x.key === 'password').set], [['sendMail'], true]);
    assert.equal((await s.call('GET', '/auth/methods')).body.mail, true);
    heard.length = 0;
    assert.deepEqual((await admin('POST', '/plugins/smtp/actions/test', { values: {} })).body, { ok: true, message: 'Sent to music@example.org. Look in that mailbox.' });
    assert.ok(heard.includes('RCPT TO:<music@example.org>'));
    await admin('PUT', '/plugins/smtp', { values: { password: 'wrong' } });
    const refused = (await admin('POST', '/plugins/smtp/actions/test', { values: {} })).body;
    assert.equal(refused.ok, false);
    assert.match(refused.message, /did not accept the username and password \(535/);
    // The username is the mailbox: with no other address given, mail comes from it.
    assert.equal((await admin('PUT', '/plugins/smtp', { values: { from: '' } })).body.error, 'The username is not an address: fill in "Send from" too');
    assert.deepEqual((await admin('PUT', '/plugins/smtp', { values: { username: 'box@example.org', from: '' } })).body.provides, ['sendMail']);
    assert.equal((await admin('PUT', '/plugins/smtp', { values: { from: 'nonsense' } })).body.error, '"Send from" is not an address');

    // What the server says when it refuses is passed on; the password is not.
    await assert.rejects(sendMail({ ...box, password: 'wrong' }, message), (err: Error) => /did not accept the username and password \(535 5\.7\.8 bad credentials\)/.test(err.message) && !err.message.includes('wrong'));
    // It offers no encryption: asking for it fails, and nothing is sent.
    await assert.rejects(sendMail({ ...box, security: 'starttls' }, message), /does not offer encryption/);
  } finally {
    server.close();
  }
  await assert.rejects(sendMail({ ...box, port: 1 }, message), /Could not reach the mail server/);
  // Nothing typed into a field becomes a second header or a second recipient.
  assert.equal(isAddress('a@b.org\r\nBcc: x@y.org'), false);
  assert.ok(!compose({ ...message, subject: 'Hi\r\nBcc: x@y.org' }).includes('\r\nBcc:'));
});
