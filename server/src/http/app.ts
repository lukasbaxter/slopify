// Builds the HTTP server. Routes are not written here: each one is defined
// in the contract and given a handler with `implement` (see ./routes).
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import swagger from '@fastify/swagger';
import { webApp } from './webapp.ts';
import { API_PREFIX, ApiError, routes as contractRoutes, type Route } from '@slopify/contract';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import {
  hasZodFastifySchemaValidationErrors,
  jsonSchemaTransform,
  jsonSchemaTransformObject,
  serializerCompiler,
  validatorCompiler,
} from 'fastify-type-provider-zod';
import type { z } from 'zod';
import type { Account, Accounts } from '../auth/accounts.ts';
import type { Passkeys } from '../auth/passkeys.ts';
import type { Plugins } from '../plugins/plugins.ts';
import type { Pictures } from '../library/pictures.ts';
import type { Pairing } from '../auth/pairing.ts';
import type { Mail } from '../mail/mail.ts';
import type { Config } from '../core/config.ts';
import type { Db } from '../core/db.ts';
import { forbidden, HttpError, notFound, unauthorized } from '../core/errors.ts';
import { sendRanged } from '../playback/files.ts';
import { RateLimit } from '../core/limits.ts';
import { clientAddress, viaHttps } from '../core/proxy.ts';
import type { ServerInfo } from '../core/serverinfo.ts';
import type { Blocklist } from '../auth/blocklist.ts';
import type { TrustedProxies } from '../core/trustedproxies.ts';
import type { TrackCredits } from '../library/trackcredits.ts';
import type { Artwork } from '../library/artwork.ts';
import type { Library } from '../library/library.ts';
import type { Scanner } from '../library/scanner.ts';
import { registerAuthRoutes } from './routes/auth.ts';
import type { Audit } from '../auth/audit.ts';
import type { Events } from '../core/events.ts';
import { VERSION } from '../core/version.ts';
import type { Lyrics } from '../lyrics/lyrics.ts';
import type { FfmpegPool } from '../playback/ffmpeg.ts';
import type { Loudness } from '../playback/loudness.ts';
import type { Sources } from '../playback/sources.ts';
import type { Tickets } from '../playback/tickets.ts';
import type { Transcoder } from '../playback/transcoder.ts';
import { registerLibraryRoutes } from './routes/library.ts';
import { registerLyricsRoutes } from './routes/lyrics.ts';
import type { Mixer } from '../reco/mixer.ts';
import type { Mixes } from '../reco/mixes.ts';
import type { Genres } from '../library/genres.ts';
import type { Sessions } from '../session/sessions.ts';
import type { Shares } from '../share/shares.ts';
import type { Scheduler } from '../tasks/scheduler.ts';
import type { Likes } from '../user/likes.ts';
import type { Playlists } from '../user/playlists.ts';
import type { Plays } from '../user/plays.ts';
import type { Hidden } from '../user/hidden.ts';
import type { Prefs } from '../user/prefs.ts';
import type { Outputs } from '../session/outputs.ts';
import type { Scrobbling } from '../user/scrobbling.ts';
import type { YourLibrary } from '../user/yourlibrary.ts';
import { registerYourLibraryRoutes } from './routes/yourlibrary.ts';
import { registerListeningRoutes } from './routes/listening.ts';
import { registerPlaybackRoutes } from './routes/playback.ts';
import { registerRecoRoutes } from './routes/reco.ts';
import { registerScrobblingRoutes } from './routes/scrobbling.ts';
import { registerSessionRoutes } from './routes/session.ts';
import { registerShareRoutes } from './routes/shares.ts';
import { registerHistoryRoutes } from './routes/history.ts';
import { registerOfflineRoutes } from './routes/offline.ts';
import type { History } from '../user/history.ts';
import { registerTaskRoutes } from './routes/tasks.ts';
import { registerPluginRoutes } from './routes/plugins.ts';
import { registerUserDataRoutes } from './routes/userdata.ts';
import { registerSessionSocket } from './socket.ts';
import { registerSystemRoutes } from './routes/system.ts';

export { VERSION } from '../core/version.ts';

/** The parts of the server a route handler may use. */
export interface Services {
  config: Config;
  db: Db;
  accounts: Accounts;
  passkeys: Passkeys;
  plugins: Plugins;
  pictures: Pictures;
  trackCredits: TrackCredits;
  pairing: Pairing;
  mail: Mail;
  library: Library;
  artwork: Artwork;
  scanner: Scanner;
  sources: Sources;
  transcoder: Transcoder;
  tickets: Tickets;
  pool: FfmpegPool;
  loudness: Loudness;
  lyrics: Lyrics;
  likes: Likes;
  playlists: Playlists;
  plays: Plays;
  prefs: Prefs;
  audit: Audit;
  yourLibrary: YourLibrary;
  scheduler: Scheduler;
  sessions: Sessions;
  outputs: Outputs;
  shares: Shares;
  history: History;
  server: ServerInfo;
  blocklist: Blocklist;
  proxies: TrustedProxies;
  mixer: Mixer;
  mixes: Mixes;
  genres: Genres;
  hidden: Hidden;
  scrobbling: Scrobbling;
  events: Events;
  /** For things that happen outside a request, e.g. a scan. */
  log: (message: string) => void;
}

/** An uploaded file arrives as its bytes. */
type Body<R> = R extends { consumes: string } ? Buffer : Out<R, 'body'>;

type Out<R, K extends string> = R extends { [P in K]: infer S extends z.ZodType } ? z.output<S> : undefined;

export interface Call<R extends Route> {
  params: Out<R, 'params'>;
  query: Out<R, 'query'>;
  body: Body<R>;
  /** The signed-in account. Null only on public routes called without a token. */
  user: R['access'] extends 'public' ? Account | null : Account;
  tokenId: R['access'] extends 'public' ? string | null : string;
  req: FastifyRequest;
  reply: FastifyReply;
}

export type Implement = <R extends Route>(
  route: R,
  handler: (call: Call<R>) => Promise<z.input<R['response']>> | z.input<R['response']>,
) => void;

/** The largest file a route takes. */
const UPLOAD_LIMIT = 1024 ** 3;

declare module 'fastify' {
  interface FastifyRequest {
    account: Account | null;
    tokenId: string | null;
    /** The stream ticket in the address, if any. Kept because validation drops unknown query fields. */
    ticket: string | null;
    /** The caller's address: their own, not a reverse proxy's (see core/proxy.ts). 'unknown' when it cannot be told. */
    from: string;
    /** Whether the caller reached the server, or the proxy in front of it, over https. */
    viaHttps: boolean;
    /** Where an uploaded file was written, for a route that takes one. Removed when the request is over. */
    uploadFile?: string;
  }
}

export async function buildApp(services: Services) {
  const app = Fastify({
    logger: services.config.logLevel === 'silent' ? false : { level: services.config.logLevel },
  });
  // Requests are checked against the contract on the way in, answers on the way out.
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  await app.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: { title: 'Slopify', version: VERSION },
      components: { securitySchemes: { token: { type: 'http', scheme: 'bearer' } } },
    },
    transform: jsonSchemaTransform,
    transformObject: jsonSchemaTransformObject,
  });

  // Who is calling: "Authorization: Bearer <token>".
  app.decorateRequest('account', null);
  app.decorateRequest('tokenId', null);
  app.decorateRequest('ticket', null);
  app.decorateRequest('from', 'unknown');
  app.decorateRequest('viaHttps', false);
  /** Callers that are not signed in may ask only so often. Pictures and audio are not counted: a page shows many, and they have limits of their own. */
  const publicLimit = new RateLimit(services.config.publicRequestsPerMinute, 60_000, () => services.sessions.clock());
  app.addHook('onRequest', async (req) => {
    const peer = req.socket.remoteAddress;
    // Read for each request: the admin may change the trusted proxies while the server runs.
    const proxy = services.proxies.current;
    req.from = clientAddress(peer, req.headers, proxy) ?? 'unknown';
    req.viaHttps = viaHttps(peer, 'encrypted' in req.socket, req.headers, proxy);
    // Before anything else: a blocked address learns nothing, not even whether a route exists.
    if (services.blocklist.isBlocked(req.from)) throw forbidden('blocked', 'This address is blocked after too many failed sign-ins. Ask the person who runs this server.');
    const header = req.headers.authorization ?? '';
    if (!header.startsWith('Bearer ')) return;
    const found = services.accounts.userForToken(header.slice(7));
    if (found) {
      req.account = found.user;
      req.tokenId = found.tokenId;
    }
  });

  // Every failure leaves in the same shape: { error, message }.
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) {
      return reply.code(err.status).send({ error: err.code, message: err.message });
    }
    if (hasZodFastifySchemaValidationErrors(err)) {
      const first = err.validation[0];
      const where = first?.instancePath ? `${first.instancePath.slice(1)}: ` : '';
      return reply.code(400).send({ error: 'bad_request', message: `${where}${first?.message ?? 'Invalid request'}` });
    }
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500) {
      return reply.code(status).send({ error: 'bad_request', message: (err as Error).message });
    }
    req.log.error(err);
    return reply.code(500).send({ error: 'internal', message: 'Something went wrong on the server' });
  });
  // Not a route: a file or a page of the web app, when it is built; else 404.
  const web = webApp(services.config.webDir);
  app.setNotFoundHandler(async (req, reply) => {
    if (await web(req, reply)) return reply;
    return reply.code(404).send({ error: 'not_found', message: 'No such route' });
  });

  // Uploaded pictures are handed to the route as bytes, up to 12 MB.
  app.addContentTypeParser(/^image\//, { parseAs: 'buffer', bodyLimit: 12 * 1024 * 1024 }, (_req, body, done) => done(null, body));

  // A history file (route.consumes 'file') can be large: it is written to a
  // file in the cache folder as it arrives, and the route is given where.
  // Only for a route that takes a file, and only after the caller is known.
  const spool = (req: FastifyRequest, payload: NodeJS.ReadableStream, done: (err: Error | null, body?: unknown) => void) => {
    if ((req.routeOptions.config as { consumes?: string }).consumes !== 'file') {
      return done(new HttpError(415, 'unsupported_media_type', 'This route does not take a file'));
    }
    const dir = path.join(services.config.cacheDir, 'uploads');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${crypto.randomUUID()}.part`);
    req.uploadFile = file;
    let size = 0;
    const out = fs.createWriteStream(file);
    payload.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > UPLOAD_LIMIT) {
        payload.unpipe(out);
        out.destroy();
        done(new HttpError(413, 'too_large', 'The file is larger than 1 GB'));
      }
    });
    payload.on('error', (err) => out.destroy(err));
    out.on('error', (err) => done(err));
    out.on('finish', () => done(null, Buffer.alloc(0)));
    payload.pipe(out);
  };
  for (const type of ['application/zip', 'application/x-ndjson', 'application/vnd.koito+json', 'application/octet-stream']) {
    app.addContentTypeParser(type, { bodyLimit: UPLOAD_LIMIT + 1 }, spool);
  }
  // Removed before the answer goes out, and again after in case the request was cut off.
  const discard = async (req: FastifyRequest) => {
    if (req.uploadFile) await fsp.rm(req.uploadFile, { force: true });
  };
  app.addHook('onSend', discard);
  app.addHook('onResponse', discard);
  app.addHook('onRequestAbort', discard);

  const implemented = new Set<string>();
  const errors = { 400: ApiError, 401: ApiError, 403: ApiError, 404: ApiError };

  const implement: Implement = (route, handler) => {
    if (implemented.has(route.id)) throw new Error(`Route ${route.id} is implemented twice`);
    implemented.add(route.id);
    app.route({
      method: route.method,
      url: API_PREFIX + route.path,
      config: { consumes: route.consumes },
      schema: {
        operationId: route.id,
        summary: route.summary,
        ...(route.access !== 'public' && { security: [{ token: [] }] }),
        ...(route.params && { params: route.params }),
        ...(route.query && { querystring: route.query }),
        ...(route.body && { body: route.body }),
        // A route that sends a file has no JSON answer to check.
        response: route.produces ? errors : { 200: route.response, ...errors },
        ...(route.produces && { produces: [route.produces] }),
      },
      // The access rule comes from the contract, so a route cannot be left
      // open by forgetting a check. It runs before the request is validated:
      // a caller who is not signed in learns nothing about what a route expects.
      onRequest: async (req) => {
        if (route.access === 'public') {
          if (services.config.publicRequestsPerMinute && !route.produces && route.id !== 'getHealth' && !publicLimit.allow(req.from)) {
            throw new HttpError(429, 'too_many_requests', 'Too many requests. Try again in a minute.');
          }
          return;
        }
        // A media address may carry a stream ticket instead of the header.
        if (route.ticket && route.method === 'GET') {
          const t = (req.query as { t?: unknown }).t;
          if (typeof t === 'string' && t) req.ticket = t;
          const found = !req.account && req.ticket ? services.tickets.verify(req.ticket) : null;
          if (found) {
            req.account = found.user;
            req.tokenId = found.tokenId;
          }
        }
        if (!req.account) throw unauthorized();
        if (req.account.mustChangePassword && !route.allowedDuringPasswordChange) {
          throw forbidden('password_change_required', 'Change your password first');
        }
        if (route.access === 'admin' && req.account.role !== 'admin') {
          throw forbidden('admin_only', 'Only an admin can do that');
        }
        services.server.seen(req);
        const type = req.headers['content-type'] ?? '';
        if (route.consumes === 'file' ? /^(image\/|application\/json|text\/)/.test(type) || !type : route.consumes && !/^image\//.test(type)) {
          throw new HttpError(415, 'unsupported_media_type', route.consumes === 'file'
            ? 'Send the file itself, with content type application/octet-stream'
            : 'Send the picture itself, with its image/... content type');
        }
      },
      handler: async (req, reply) => {
        const result = await handler({
          params: req.params,
          query: req.query,
          body: req.body,
          user: req.account,
          tokenId: req.tokenId,
          req,
          reply,
        } as never);
        // It worked: the account's other devices are told what changed.
        if (route.changes && req.account) {
          const changeId = req.headers['x-change-id'];
          services.events.emit(req.account.id, {
            topic: route.changes,
            changeId: typeof changeId === 'string' ? changeId.slice(0, 64) : null,
          });
        }
        return result;
      },
    });
  };

  registerSystemRoutes(implement, services);
  registerAuthRoutes(implement, services);
  registerLibraryRoutes(implement, services);
  registerPlaybackRoutes(implement, services);
  registerUserDataRoutes(implement, services);
  registerListeningRoutes(implement, services);
  registerYourLibraryRoutes(implement, services);
  registerTaskRoutes(implement, services);
  registerPluginRoutes(implement, services);
  registerLyricsRoutes(implement, services);
  registerSessionRoutes(implement, services);
  registerScrobblingRoutes(implement, services);
  registerRecoRoutes(implement, services);
  registerShareRoutes(implement, services);
  registerHistoryRoutes(implement, services);
  registerOfflineRoutes(implement, services);
  await registerSessionSocket(app, services);

  // The server must do everything the contract promises.
  const missing = Object.values(contractRoutes).filter((r) => !implemented.has(r.id));
  if (missing.length) throw new Error(`Routes in the contract with no handler: ${missing.map((r) => r.id).join(', ')}`);

  // Apple's apps use a site's passkeys only when the site names them here.
  if (services.config.appleAppIds.length) {
    app.get('/.well-known/apple-app-site-association', { schema: { hide: true } }, async (_req, reply) =>
      reply.type('application/json').send({ webcredentials: { apps: services.config.appleAppIds } }));
  }

  // What a plugin answers its own service with (plugins/api.ts, `serve`):
  // a recommender fetching the songs it listens to, say. Not in the
  // contract, because the plugin decides what there is, and not for the
  // apps. The caller is known by the plugin's key alone; without the right
  // one the answer is the same whether or not there is such a plugin.
  const sameKey = (a: string, b: string) => crypto.timingSafeEqual(crypto.createHash('sha256').update(a).digest(), crypto.createHash('sha256').update(b).digest());
  app.route({
    method: ['GET', 'POST'],
    url: `${API_PREFIX}/plugins/:id/serve/*`,
    schema: { hide: true },
    // A service reading the whole library asks many times a second: not a log line for each.
    logLevel: 'warn',
    handler: async (req, reply) => {
      const params = req.params as { id: string; '*': string };
      const served = services.plugins.served(params.id);
      const given = req.headers['x-plugin-key'];
      if (!served?.key || typeof given !== 'string' || !sameKey(given, served.key)) {
        // Guessing a key is guessing a password: the same addresses get blocked for it.
        if (typeof given === 'string' && given) services.blocklist.failed(req.from, `plugin ${params.id}`.slice(0, 64));
        throw unauthorized('Send the key of a plugin that is switched on in the header X-Plugin-Key');
      }
      const out = await served.answer({
        method: req.method === 'POST' ? 'POST' : 'GET',
        path: params['*'],
        query: Object.fromEntries(Object.entries(req.query as Record<string, unknown>).flatMap(([k, v]) => (typeof v === 'string' ? [[k, v]] : []))),
        body: req.body ?? null,
      });
      if (!out) throw notFound('route');
      if ('file' in out) return sendRanged(req.headers.range, reply, out.file, { cache: 'no-store' });
      return reply.code(out.status ?? 200).send(out.json);
    },
  });

  // The contract as an OpenAPI document. Clients are generated from this.
  app.get(`${API_PREFIX}/openapi.json`, { schema: { hide: true } }, async () => app.swagger());

  return app;
}
