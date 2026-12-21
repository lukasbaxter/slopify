import fs from 'node:fs';
import { routes } from '@slopify/contract';
import { notFound } from '../../core/errors.ts';
import type { Implement, Services } from '../app.ts';

export function registerLibraryRoutes(implement: Implement, { library, artwork, scanner, log }: Services) {
  implement(routes.library, () => library.summary());
  implement(routes.artists, ({ query }) => library.artists(query.offset, query.limit));
  implement(routes.artist, ({ params }) => library.artist(params.id));
  implement(routes.artistTracks, ({ params, query }) => library.artistTracks(params.id, query.offset, query.limit));
  implement(routes.albums, ({ query }) => library.albums(query.offset, query.limit, query.sort));
  implement(routes.album, ({ params }) => library.album(params.id));
  implement(routes.tracks, ({ query }) => library.tracks(query.ids));
  implement(routes.track, ({ params }) => library.track(params.id));
  implement(routes.search, ({ query }) => library.search(query.q, query.limit));

  implement(routes.art, async ({ params, query, reply }) => {
    const found = query.size ? await artwork.sized(params.id, query.size) : artwork.find(params.id);
    if (!found) throw notFound('picture');
    // The address is the hash of the bytes, so what it shows can never change.
    reply.header('cache-control', 'public, max-age=31536000, immutable').type(found.mime);
    return reply.send(fs.createReadStream(found.file));
  });

  implement(routes.startScan, ({ body }) => {
    // Not awaited: the answer goes out now and the scan carries on.
    scanner.scan({ only: body?.only }).catch((err) => log(`scan failed: ${(err as Error).message}`));
    return library.scanStatus(scanner.isRunning, scanner.progress);
  });
  implement(routes.scanStatus, () => library.scanStatus(scanner.isRunning, scanner.progress));
}
