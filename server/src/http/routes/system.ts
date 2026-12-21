import crypto from 'node:crypto';
import { routes } from '@slopify/contract';
import { RateLimit } from '../../core/limits.ts';
import { clientAddress, isPrivate, plainAddress, within } from '../../core/proxy.ts';
import { notFound, tooMany } from '../../core/errors.ts';
import { LICENSE, SOURCE_URL } from '../../core/version.ts';
import { VERSION, type Implement, type Services } from '../app.ts';

const OK = { ok: true } as const;

export function registerSystemRoutes(implement: Implement, { db, config, server, sessions, passkeys, proxies: trusted, audit }: Services) {
  const now = () => sessions.clock();
  implement(routes.health, () => ({ ok: true as const, version: VERSION }));

  implement(routes.server, () => ({ id: server.id, name: server.name, version: VERSION, source: SOURCE_URL, license: LICENSE }));
  implement(routes.capabilities, () => ({
    apiVersion: 1,
    version: VERSION,
    features: [
      'session.socket', 'lyrics.synced', 'history.import', 'offline.sync', 'mixes',
      ...(config.sharing ? ['sharing.public-links'] : []),
      ...(passkeys.enabled ? ['passkeys'] : []),
      ...(config.downloads ? ['downloads'] : []),
    ],
  }));

  implement(routes.addresses, ({ user }) => ({ key: server.keyFor(user.id), lan: server.lanUrl, public: server.publicUrls() }));
  implement(routes.proof, ({ query, req, reply }) => {
    // From the internet this address does not exist.
    if (req.from === 'unknown' || !isPrivate(req.from)) throw notFound('route');
    reply.header('cache-control', 'no-store');
    return { proof: server.proof(query.u, query.n) };
  });

  implement(routes.trustedProxies, () => trusted.rules());
  implement(routes.setTrustedProxies, ({ user, body, req }) => {
    const next = trusted.set(body);
    audit.record({ event: 'proxies.changed', actor: user, address: req.from, details: { ...next } });
    return next;
  });

  implement(routes.connectionCheck, ({ req }) => {
    const { proxies, hops, header } = trusted.current;
    const peer = plainAddress(req.socket.remoteAddress ?? '');
    const headers: Record<string, string> = {};
    for (const name of ['x-forwarded-for', 'x-real-ip', 'cf-connecting-ip', 'x-forwarded-proto', 'x-forwarded-host', 'forwarded']) {
      const value = req.headers[name];
      if (value !== undefined) headers[name] = String(value).slice(0, 500);
    }
    const client = clientAddress(req.socket.remoteAddress, req.headers, { proxies, hops, header });
    const warnings: { code: 'proxy_not_trusted' | 'client_unknown' | 'client_is_proxy'; message: string }[] = [];
    const forwarded = Object.keys(headers).some((h) => h !== 'x-forwarded-proto' && h !== 'x-forwarded-host');
    if (peer && forwarded && !within(peer, proxies)) {
      warnings.push({
        code: 'proxy_not_trusted',
        message: `This request came through a proxy at ${peer} that the server does not trust, so everyone looks like ${peer}. Add it to the trusted proxies.`,
      });
    }
    if (!client) {
      warnings.push({
        code: 'client_unknown',
        message: `The trusted proxy sent no usable ${header} header (or there are more proxies in a row than the trusted proxies allow for). Callers are treated as unknown.`,
      });
    } else if (peer && within(peer, proxies) && isPrivate(client) && headers['x-forwarded-proto'] === 'https') {
      warnings.push({
        code: 'client_is_proxy',
        message: `Through the proxy you appear as ${client}, an address of a private network. If you are not on the server's own network, another proxy stands in front: add it to the trusted proxies and raise the number of proxies in a row.`,
      });
    }
    return { peer, headers, client, https: req.viaHttps, warnings };
  });

  const reportLimit = new RateLimit(10, 3_600_000, now);
  implement(routes.sendReport, ({ user, body, req }) => {
    if (!reportLimit.allow(user.id)) throw tooMany('That is a lot of reports. Try again in an hour.');
    const id = crypto.randomBytes(6).toString('hex');
    let info = JSON.stringify(body.info ?? {});
    if (info.length > 16_384) info = JSON.stringify({ truncated: true });
    db.run(
      'INSERT INTO reports (id, user_id, user_name, device, message, logs, info, version, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id, user.id, user.name, String(req.headers['user-agent'] ?? '').slice(0, 300), body.message, JSON.stringify(body.logs), info, VERSION, now(),
    );
    // Reports are for reading soon: the oldest go when there are very many.
    db.run('DELETE FROM reports WHERE id IN (SELECT id FROM reports ORDER BY created_at DESC LIMIT -1 OFFSET 2000)');
    return { id };
  });
  implement(routes.reports, ({ query }) =>
    db.all<{ id: string; user_name: string; device: string; message: string; logs: string; info: string; version: string; created_at: number }>(
      'SELECT id, user_name, device, message, logs, info, version, created_at FROM reports WHERE created_at < ? ORDER BY created_at DESC, id LIMIT ?',
      query.before ?? Number.MAX_SAFE_INTEGER, query.limit,
    ).map((r) => ({
      id: r.id, user: r.user_name, device: r.device, message: r.message, logs: JSON.parse(r.logs) as string[],
      info: JSON.parse(r.info) as unknown, version: r.version, createdAt: r.created_at,
    })));
  implement(routes.deleteReport, ({ params }) => {
    if (!db.run('DELETE FROM reports WHERE id = ?', params.id)) throw notFound('report');
    return OK;
  });
}
