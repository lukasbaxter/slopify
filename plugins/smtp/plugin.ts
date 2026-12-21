// Mail through a mail server of your choosing: any mailbox that can send
// (your provider's, or your own server). With this switched on and set up,
// Slopify can mail codes: to replace a forgotten password, to sign in
// without one, and to confirm an account's address.
//
// The sending itself is in smtp.ts, on node's own net and tls.
import type { Plugin } from '../../server/src/plugins/api.ts';
import { isAddress, sendMail, type MailServer } from './smtp.ts';

export default {
  id: 'smtp',
  name: 'Mail (SMTP)',
  description:
    'Sends mail through a mailbox you name, so that people can replace a forgotten password, sign in with a mailed code, ' +
    'and confirm their address. Talks only to that mail server.',
  version: '1.0.0',
  settings: [
    { key: 'host', label: 'Mail server', type: 'text', default: '', placeholder: 'smtp.example.org', maxLength: 253 },
    { key: 'port', label: 'Port', type: 'number', min: 1, max: 65535, default: 587 },
    {
      key: 'security', label: 'Encryption', type: 'select', default: 'starttls',
      options: [
        { value: 'starttls', label: 'STARTTLS (port 587)' },
        { value: 'tls', label: 'TLS from the start (port 465)' },
        { value: 'none', label: 'None (port 25, a server on this machine)' },
      ],
    },
    { key: 'username', label: 'Username', help: 'Empty: the server asks for no sign-in.', type: 'text', default: '', maxLength: 254 },
    { key: 'password', label: 'Password', type: 'secret' },
    { key: 'from', label: 'Send from', help: 'The address the mail comes from.', type: 'text', default: '', placeholder: 'music@example.org', maxLength: 254 },
  ],
  setup(host) {
    const server: MailServer = {
      host: host.setting('host'),
      port: host.setting<number>('port'),
      security: host.setting('security') as MailServer['security'],
      username: host.setting('username'),
      password: host.setting('password'),
    };
    const from = host.setting('from').trim();
    // Not set up yet: it sends nothing, and the server offers nothing that needs mail.
    if (!server.host || !from) return {};
    if (!isAddress(from)) throw new Error('"Send from" is not an address');
    return {
      sendMail: (message) => sendMail(server, { from, fromName: message.senderName, to: message.to, subject: message.subject, text: message.text }),
    };
  },
  actions: [
    {
      id: 'test',
      label: 'Send a test message',
      help: 'To see that mail arrives. What the mail server says when it does not is shown as it is.',
      input: [{ key: 'to', label: 'To', type: 'text', default: '', placeholder: 'you@example.org', maxLength: 254 }],
      async run(_host, values, provides) {
        if (!provides.sendMail) throw new Error('Fill in the mail server and the address to send from first.');
        const to = String(values.to ?? '').trim();
        if (!isAddress(to)) throw new Error('That is not an address');
        await provides.sendMail({ to, senderName: 'Slopify', subject: 'Slopify: mail works', text: 'This is the test message you asked Slopify to send.\n\nMail from this server works.\n' });
        return `Sent to ${to}.`;
      },
    },
  ],
} satisfies Plugin;
