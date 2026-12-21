// The live connection: GET /api/v1/session/socket, a WebSocket. A device
// says who it is ("hello"), then gets the session whenever it changes, and
// is told when something else of the account's changed. The device making
// the sound reports here what it plays.
import websocket from '@fastify/websocket';
import { API_PREFIX, ClientMessage, type ServerMessage } from '@slopify/contract';
import type { FastifyInstance } from 'fastify';
import type { z } from 'zod';
import type { Services } from './app.ts';

/** A connection that has said nothing for this long is closed (devices ping every 30 s or so). */
const SILENT_MS = 90_000;

export async function registerSessionSocket(app: FastifyInstance, services: Services) {
  await app.register(websocket, { options: { maxPayload: 64 * 1024 } });

  app.get(`${API_PREFIX}/session/socket`, { websocket: true, schema: { hide: true } }, (socket, req) => {
    // A browser cannot send a header on a WebSocket: it brings a stream ticket.
    const t = (req.query as { t?: unknown }).t;
    const who = req.account && req.tokenId
      ? { user: req.account, tokenId: req.tokenId }
      : typeof t === 'string' ? services.tickets.verify(t) : null;
    const send = (message: z.input<typeof ServerMessage>) => {
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
    };
    if (!who || who.user.mustChangePassword) {
      send({ type: 'error', message: who ? 'Change your password first' : 'Sign in first' });
      socket.close(4401, 'unauthorized');
      return;
    }
    const userId = who.user.id;
    let link: ReturnType<typeof services.sessions.connect> | null = null;
    let lastHeard = Date.now();
    const stopEvents = services.events.subscribe(userId, (change) => send({ type: 'change', ...change }));
    const watch = setInterval(() => {
      // Signed out elsewhere, or gone without saying so.
      if (!services.accounts.userForTokenId(who.tokenId)) socket.close(4401, 'signed out');
      else if (Date.now() - lastHeard > SILENT_MS) socket.terminate();
    }, 30_000);
    watch.unref();

    socket.on('message', (data) => {
      lastHeard = Date.now();
      // Whatever arrives, the server stays up: a bad message gets an error back.
      try {
        const message = ClientMessage.parse(JSON.parse(String(data)));
        if (message.type === 'ping') return send({ type: 'pong', serverTime: services.sessions.clock() });
        if (message.type === 'hello') {
          if (link) throw new Error('hello was already said');
          link = services.sessions.connect(userId, message.device, send);
          return;
        }
        if (!link) throw new Error('Say hello first');
        const { type: _type, ...report } = message;
        link.report(report);
      } catch (err) {
        send({ type: 'error', message: (err as Error).message.slice(0, 300) });
      }
    });
    const end = () => {
      clearInterval(watch);
      stopEvents();
      link?.close();
      link = null;
    };
    socket.on('close', end);
    socket.on('error', end);
  });
}
