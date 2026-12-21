import { z } from 'zod';
import { route } from './route.ts';

export const systemRoutes = {
  health: route({
    id: 'getHealth',
    method: 'GET',
    path: '/health',
    access: 'public',
    summary: 'Is the server up',
    response: z.object({ ok: z.literal(true), version: z.string() }),
  }),
};

const TrustedProxies = z
  .object({
    proxies: z.string().max(2000).describe('Addresses and networks, separated by commas ("10.0.0.2, 172.18.0.0/16"). Empty: there is no proxy'),
    hops: z.number().int().min(1).max(16).describe('How many proxies in a row stand in front'),
    header: z.enum(['x-forwarded-for', 'x-real-ip', 'cf-connecting-ip']).describe('The header the proxy writes the caller\'s address into'),
  })
  .meta({ id: 'TrustedProxies' });

const Report = z
  .object({
    id: z.string(),
    user: z.string(),
    device: z.string(),
    message: z.string(),
    logs: z.array(z.string()),
    info: z.unknown(),
    version: z.string(),
    createdAt: z.number().int(),
  })
  .meta({ id: 'Report' });

export const serverRoutes = {
  server: route({
    id: 'getServer', method: 'GET', path: '/server', access: 'user',
    summary: 'What this server is',
    response: z.object({
      id: z.string().describe('The same for as long as the server keeps its data'),
      name: z.string(),
      version: z.string(),
      source: z.string().describe('Where its source code is'),
      license: z.string(),
    }),
  }),
  capabilities: route({
    id: 'getCapabilities', method: 'GET', path: '/capabilities', access: 'user',
    summary: 'What this server can do, for apps that also talk to older or newer ones',
    response: z.object({ apiVersion: z.number().int(), version: z.string(), features: z.array(z.string()) }),
  }),
  addresses: route({
    id: 'getServerAddresses', method: 'GET', path: '/server/addresses', access: 'user',
    summary:
      'The addresses this server can be reached at, for an app to use the home one at home. Before trusting an address ' +
      'it has not used, the app asks GET /server/proof there and checks the answer with `key`.',
    response: z.object({
      key: z.string().describe('Hex. Secret: proves to this account\'s app that an address is this server'),
      lan: z.string().nullable().describe('On the home network, e.g. http://192.168.1.20:8096'),
      public: z.array(z.string()).describe('https addresses it is reached at from outside'),
    }),
  }),
  proof: route({
    id: 'getServerProof', method: 'GET', path: '/server/proof', access: 'public',
    summary:
      'Proof that this is the server an account belongs to: HMAC-SHA256 of the nonce with the account\'s key, hex. ' +
      'Answered only to callers on the home network, so that nobody can pass the question on through the internet address.',
    query: z.object({ u: z.string().regex(/^[\w-]{1,64}$/).describe('The account id'), n: z.string().regex(/^[0-9a-f]{16,128}$/).describe('A random number the app makes up, hex') }),
    response: z.object({ proof: z.string() }),
  }),
  connectionCheck: route({
    id: 'checkConnection', method: 'GET', path: '/admin/connection-check', access: 'admin',
    summary: 'How this request reached the server, for setting up a reverse proxy: where it came from and who the server takes the caller to be',
    response: z.object({
      peer: z.string().nullable().describe('Where the connection itself comes from'),
      headers: z.record(z.string(), z.string()).describe('The forwarding headers that came with it'),
      client: z.string().nullable().describe('Who the server takes the caller to be; null when it cannot tell'),
      https: z.boolean(),
      warnings: z.array(z.object({ code: z.enum(['proxy_not_trusted', 'client_unknown', 'client_is_proxy']), message: z.string() })),
    }),
  }),
  trustedProxies: route({
    id: 'getTrustedProxies', method: 'GET', path: '/admin/trusted-proxies', access: 'admin',
    summary: 'The reverse proxies whose word about the caller\'s address is believed',
    response: TrustedProxies,
  }),
  setTrustedProxies: route({
    id: 'setTrustedProxies', method: 'PUT', path: '/admin/trusted-proxies', access: 'admin',
    summary: 'Change the trusted proxies. It holds from the next request on.',
    body: TrustedProxies.partial(),
    response: TrustedProxies,
  }),
  sendReport: route({
    id: 'sendReport', method: 'POST', path: '/reports', access: 'user',
    summary: 'Report a problem to the people who run this server, with the app\'s recent log lines. Ten an hour.',
    body: z.object({
      message: z.string().trim().min(1, 'Write what went wrong first').max(4000),
      logs: z.array(z.string().max(1000)).max(500).default([]),
      info: z.record(z.string(), z.unknown()).optional(),
    }),
    response: z.object({ id: z.string() }),
  }),
  reports: route({
    id: 'listReports', method: 'GET', path: '/admin/reports', access: 'admin',
    summary: 'Problem reports, newest first',
    query: z.object({ limit: z.coerce.number().int().min(1).max(200).default(50), before: z.coerce.number().int().optional() }),
    response: z.array(Report),
  }),
  deleteReport: route({
    id: 'deleteReport', method: 'DELETE', path: '/admin/reports/:id', access: 'admin',
    summary: 'Delete a problem report',
    params: z.object({ id: z.string().max(64) }),
    response: z.object({ ok: z.literal(true) }),
  }),
};
