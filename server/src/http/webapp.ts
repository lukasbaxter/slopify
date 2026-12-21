// Hands out the web app: the files of its build (web/dist), and its page
// for every address that is not a file or the API, since the app has
// addresses of its own (/album/..., /search).
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { FastifyReply, FastifyRequest } from 'fastify';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.wav': 'audio/wav', '.map': 'application/json',
};

/** Answers a request that matched no route. False when there is no web app to answer with. */
export function webApp(dir: string) {
  const root = path.resolve(dir);
  const has = fs.existsSync(path.join(root, 'index.html'));
  return async (req: FastifyRequest, reply: FastifyReply): Promise<boolean> => {
    if (!has || (req.method !== 'GET' && req.method !== 'HEAD')) return false;
    const pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (pathname.startsWith('/api/')) return false;
    let file = path.join(root, pathname);
    // Never outside the build, whatever the address says.
    if (!file.startsWith(root + path.sep) && file !== root) return false;
    let stat = await fsp.stat(file).catch(() => null);
    if (!stat?.isFile()) {
      // A missing file with an extension is a missing file; anything else is a page of the app.
      if (path.extname(pathname)) return false;
      file = path.join(root, 'index.html');
      stat = await fsp.stat(file);
    }
    const page = file.endsWith('index.html');
    reply
      .header('content-type', TYPES[path.extname(file)] ?? 'application/octet-stream')
      .header('content-length', stat.size)
      // Built files carry a hash in their name and never change; the page itself is always asked for again.
      .header('cache-control', pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : page ? 'no-cache' : 'public, max-age=3600');
    await reply.send(req.method === 'HEAD' ? '' : fs.createReadStream(file));
    return true;
  };
}
