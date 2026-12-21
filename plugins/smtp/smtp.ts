// Sending one message through a mail server (SMTP), the way a mail program
// does: connect, sign in, hand the message over. Enough of the protocol for
// that and no more, on node's own net and tls.
//
// Three ways to connect, as mail servers offer them:
//   tls       encrypted from the first byte (port 465)
//   starttls  plain at first, encrypted before anything is said (port 587)
//   none      never encrypted (port 25, a server on the same machine)
// The server's certificate is checked; the password is never sent over a
// connection that is not encrypted unless "none" was chosen.
import crypto from 'node:crypto';
import net from 'node:net';
import os from 'node:os';
import tls from 'node:tls';

export interface MailServer {
  host: string;
  port: number;
  security: 'tls' | 'starttls' | 'none';
  /** Empty: no sign-in. */
  username: string;
  password: string;
}

export interface Message {
  from: string;
  /** Shown beside the from address. */
  fromName?: string;
  to: string;
  subject: string;
  text: string;
}

export type SendMail = (server: MailServer, message: Message) => Promise<void>;

export class MailError extends Error {}

const ADDRESS = /^[^\s@<>"',;:\\]+@[A-Za-z0-9.-]+$/;
export const isAddress = (v: string) => v.length <= 254 && ADDRESS.test(v);

const oneLine = (v: string) => v.replace(/[\r\n\0]+/g, ' ').trim();
/** A header value that may hold any letters (RFC 2047). */
const encoded = (v: string) => (/^[\x20-\x7e]*$/.test(v) ? v : `=?UTF-8?B?${Buffer.from(v, 'utf8').toString('base64')}?=`);

/** The message as it goes over the wire. */
export function compose(message: Message, now = new Date()): string {
  const name = oneLine(message.fromName ?? '').replace(/["\\]/g, '');
  const body = Buffer.from(message.text.replace(/\r?\n/g, '\r\n'), 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n');
  return [
    `From: ${name ? `${/^[\x20-\x7e]*$/.test(name) ? `"${name}"` : encoded(name)} ` : ''}<${message.from}>`,
    `To: <${message.to}>`,
    `Subject: ${encoded(oneLine(message.subject).slice(0, 200))}`,
    `Date: ${now.toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${crypto.randomUUID()}@${message.from.split('@')[1]}>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    body,
  ].join('\r\n');
}

/** The talk with the server: send a line, wait for its whole answer. */
class Talk {
  private socket: net.Socket;
  private buffer = '';
  private lines: string[] = [];
  private waiting: { resolve: (answer: { code: number; lines: string[] }) => void; reject: (err: Error) => void } | null = null;
  private failed: Error | null = null;

  constructor(socket: net.Socket) {
    this.socket = socket;
    this.listen();
  }

  private listen() {
    this.socket.on('data', (chunk: Buffer) => {
      this.buffer += chunk.toString('utf8');
      if (this.buffer.length > 65_536) return this.fail(new MailError('The mail server said too much'));
      let end;
      while ((end = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, end).replace(/\r$/, '');
        this.buffer = this.buffer.slice(end + 1);
        this.lines.push(line);
        // "250-more follows", "250 last line".
        if (/^\d{3}( |$)/.test(line)) {
          const answer = { code: Number(line.slice(0, 3)), lines: this.lines.map((l) => l.slice(4)) };
          this.lines = [];
          this.waiting?.resolve(answer);
          this.waiting = null;
        }
      }
    });
    this.socket.on('error', (err) => this.fail(new MailError(`The connection to the mail server failed: ${err.message}`)));
    this.socket.on('close', () => this.fail(new MailError('The mail server closed the connection')));
    this.socket.on('timeout', () => this.fail(new MailError('The mail server did not answer in time')));
  }

  private fail(err: Error) {
    this.failed ??= err;
    this.waiting?.reject(this.failed);
    this.waiting = null;
    this.socket.destroy();
  }

  answer(): Promise<{ code: number; lines: string[] }> {
    if (this.failed) return Promise.reject(this.failed);
    return new Promise((resolve, reject) => (this.waiting = { resolve, reject }));
  }

  /** Sends a line and expects an answer with one of these codes. `shown`: what an error may quote instead of the line (never a password). */
  async say(line: string, expect: number[], shown = line) {
    const wait = this.answer();
    this.socket.write(`${line}\r\n`);
    const got = await wait;
    if (!expect.includes(got.code)) {
      throw new MailError(`The mail server refused "${shown.slice(0, 60)}": ${got.code} ${got.lines.join(' ').slice(0, 300)}`);
    }
    return got;
  }

  /** Carries on encrypted, over the same connection. */
  async encrypt(host: string) {
    this.socket.removeAllListeners();
    const secure = tls.connect({ socket: this.socket, servername: net.isIP(host) ? undefined : host });
    await new Promise<void>((resolve, reject) => {
      secure.once('secureConnect', resolve);
      secure.once('error', (err) => reject(new MailError(`The mail server's certificate was not accepted: ${err.message}`)));
    });
    secure.removeAllListeners('error');
    this.socket = secure;
    this.buffer = '';
    this.listen();
  }

  end() {
    this.socket.removeAllListeners();
    this.socket.on('error', () => {});
    this.socket.end();
    this.socket.destroy();
  }
}

export const sendMail: SendMail = async (server, message) => {
  if (!isAddress(message.from)) throw new MailError('The address mail is sent from is not an address');
  if (!isAddress(message.to)) throw new MailError('That is not an address');
  const TIMEOUT = 20_000;
  const socket = await new Promise<net.Socket>((resolve, reject) => {
    const refuse = (err: Error) => reject(new MailError(`Could not reach the mail server at ${server.host}:${server.port}: ${err.message}`));
    const s: net.Socket = server.security === 'tls'
      ? tls.connect({ host: server.host, port: server.port, servername: net.isIP(server.host) ? undefined : server.host }, () => resolve(s))
      : net.connect({ host: server.host, port: server.port }, () => resolve(s));
    s.setTimeout(TIMEOUT, () => {
      s.destroy();
      refuse(new Error('no answer in time'));
    });
    s.once('error', refuse);
  });
  socket.removeAllListeners('error');
  socket.removeAllListeners('timeout');
  socket.setTimeout(TIMEOUT);
  const talk = new Talk(socket);
  try {
    const greeting = await talk.answer();
    if (greeting.code !== 220) throw new MailError(`The mail server is not taking mail: ${greeting.code} ${greeting.lines.join(' ').slice(0, 200)}`);
    const me = os.hostname().replace(/[^A-Za-z0-9.-]/g, '') || 'localhost';
    let can = (await talk.say(`EHLO ${me}`, [250])).lines.map((l) => l.toUpperCase());
    if (server.security === 'starttls') {
      if (!can.includes('STARTTLS')) throw new MailError('The mail server does not offer encryption on this port (STARTTLS). Try the TLS setting with port 465.');
      await talk.say('STARTTLS', [220]);
      await talk.encrypt(server.host);
      can = (await talk.say(`EHLO ${me}`, [250])).lines.map((l) => l.toUpperCase());
    }
    if (server.username) {
      const ways = can.find((l) => l.startsWith('AUTH'))?.split(/[ =]+/).slice(1) ?? [];
      const wrong = 'The mail server did not accept the username and password';
      try {
        if (ways.includes('PLAIN') || !ways.includes('LOGIN')) {
          await talk.say(`AUTH PLAIN ${Buffer.from(`\0${server.username}\0${server.password}`).toString('base64')}`, [235], 'AUTH PLAIN');
        } else {
          await talk.say('AUTH LOGIN', [334]);
          await talk.say(Buffer.from(server.username).toString('base64'), [334], 'the username');
          await talk.say(Buffer.from(server.password).toString('base64'), [235], 'the password');
        }
      } catch (err) {
        throw err instanceof MailError && /refused/.test(err.message) ? new MailError(`${wrong} (${err.message.split(': ').slice(1).join(': ')})`) : err;
      }
    }
    await talk.say(`MAIL FROM:<${message.from}>`, [250]);
    await talk.say(`RCPT TO:<${message.to}>`, [250, 251]);
    await talk.say('DATA', [354]);
    // A line that is only a dot would end the message: none can be, the body is base64 and no header starts with one.
    await talk.say(`${compose(message)}\r\n.`, [250], 'the message');
    await talk.say('QUIT', [221]).catch(() => {});
  } finally {
    talk.end();
  }
};
