import { Readable } from 'node:stream';
import { routes } from '@slopify/contract';
import { badRequest } from '../../core/errors.ts';
import { zipStored } from '../../share/zip.ts';
import type { Implement, Services } from '../app.ts';

export function registerHistoryRoutes(implement: Implement, { history, log }: Services) {
  implement(routes.importHistory, async ({ user, req }) => {
    if (!req.uploadFile) throw badRequest('Send the file itself as the body of the request');
    return history.import(user.id, req.uploadFile);
  });

  implement(routes.exportHistory, ({ user, query, reply }) => {
    const [name, type, body] =
      query.format === 'koito'
        ? ['koito_export.json', 'application/json', Readable.from(history.exportKoito(user.id))]
        : query.format === 'listenbrainz-zip'
          ? ['slopify-listens.zip', 'application/zip', Readable.from(zipStored(history.exportMonths(user.id)))]
          : ['slopify-listens.jsonl', 'application/x-ndjson', Readable.from(history.exportLines(user.id))];
    body.on('error', (err) => log(`history export: ${err.message}`));
    return reply.header('cache-control', 'no-store').header('content-disposition', `attachment; filename="${name}"`).type(type).send(body);
  });

  implement(routes.unmatched, ({ user, query }) => history.unmatched(user.id, query.offset, query.limit));
  implement(routes.matchUnmatched, ({ user, body }) => ({ matched: history.match(user.id, body.key, body.trackId) }));
  implement(routes.matchUnmatchedCollection, ({ user, body }) => history.matchCollection(user.id, body));
  implement(routes.resetHistory, ({ user }) => history.reset(user.id));
}
