// Plain HTTP to speakers on the home network, and the little XML reading
// their answers need.
import http from 'node:http';

export interface HttpAnswer { status: number; body: string; headers: http.IncomingHttpHeaders }

export function httpText(url: string, ms = 3000, method = 'GET', body?: string, headers: Record<string, string> = {}): Promise<HttpAnswer> {
  return new Promise((resolve, reject) => {
    // A connection per request: UPnP stacks (libupnp, HEOS) close the socket
    // after each answer, and a kept-alive socket reused after that fails the
    // next call with "socket hang up".
    const req = http.request(url, { method, timeout: ms, agent: false, headers: { Connection: 'close', ...(body != null ? { 'Content-Length': String(Buffer.byteLength(body)) } : {}), ...headers } }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => {
        data += c;
        if (data.length > 2_000_000) req.destroy(new Error('too large'));
      });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: data, headers: res.headers }));
    });
    req.on('timeout', () => req.destroy(new Error(`${url} timed out`)));
    req.on('error', reject);
    if (body != null) req.write(body);
    req.end();
  });
}

/** The body of a GET that answered 2xx; anything else throws. */
export async function getText(url: string, ms = 2000): Promise<string> {
  const r = await httpText(url, ms);
  if (r.status < 200 || r.status >= 300) throw new Error(`${new URL(url).pathname} -> HTTP ${r.status}`);
  return r.body;
}

export const xmlUnescape = (s: string) =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&amp;/g, '&');
export const xmlEscape = (s: string) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

/** The text of the first <name> element, whatever its namespace prefix. */
export function xtag(xml: string, name: string): string | null {
  const m = new RegExp(`<(?:[\\w-]+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>`, 'i').exec(xml);
  return m ? xmlUnescape(m[1]!.trim()) : null;
}

/** An address on a home network. Announcements are believed only from these: a song's address, with its ticket, goes to that host. */
export const isHomeAddress = (a: string) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)\d+\.\d+(\.\d+)?$/.test(a) && /^\d+\.\d+\.\d+\.\d+$/.test(a);
