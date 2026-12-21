// Calls to the server. Every call names a route from the contract, so the
// address, what goes in and what comes back are checked by the compiler:
//
//   const album = await call(routes.album, { params: { id } });
//
// The server's own field names are used everywhere; nothing is renamed here.
import { API_PREFIX, type Route } from '@slopify/contract';
import type { z } from 'zod';
import { kept } from '../lib/store.ts';

export { routes } from '@slopify/contract';

type In<S> = S extends z.ZodType ? z.input<S> : never;
type Args<R extends Route> =
  (R extends { params: z.ZodType } ? { params: In<R['params']> } : unknown) &
  (R extends { query: z.ZodType } ? { query?: In<R['query']> } : unknown) &
  (R extends { body: z.ZodType } ? { body: In<R['body']> } : unknown) &
  (R extends { consumes: string } ? { body: Blob } : unknown) & // a route that takes a file
  { signal?: AbortSignal };
export type Answer<R extends Route> = z.output<R['response']>;

/** What the server said no with: `error` is a fixed word ("not_found", "code_required"), `message` is for people. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const TOKEN_KEY = 'slopify.token';
let token: string | null = kept.read<string | null>(TOKEN_KEY, null);
export const getToken = () => token;
export function setToken(next: string | null) {
  token = next;
  kept.write(TOKEN_KEY, next);
}

/** A random id. Not crypto.randomUUID: that only exists on https pages, and a server at home is often plain http. */
function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** This browser, made up once and kept: the session knows devices by it. */
export const deviceId: string = (() => {
  let id = kept.read<string | null>('slopify.device', null);
  if (!id) kept.write('slopify.device', (id = randomId()));
  return id;
})();

let onSignedOut: () => void = () => {};
// A call that changes something of the account's ("playlists", "likes"...)
// says so here as soon as it went through, so the page that made the change
// shows it without waiting for the live connection, which may be down. Each
// carries an id; the server's own word about the same change is then skipped.
let onChanged: (topic: string) => void = () => {};
export const whenChanged = (fn: (topic: string) => void) => { onChanged = fn; };
const ownChanges = new Set<string>();
/** Whether this change id is one of this page's own calls (asked once per id). */
export const wasOwnChange = (id: string | null) => !!id && ownChanges.delete(id);

/** Called when the server no longer knows our token. */
export const whenSignedOut = (fn: () => void) => { onSignedOut = fn; };

/** The address of a route, with its parameters filled in. */
export function address<R extends Route>(route: R, args: { params?: Record<string, unknown>; query?: Record<string, unknown> } = {}): string {
  const path = route.path.replace(/:(\w+)/g, (_, k: string) => encodeURIComponent(String(args.params?.[k] ?? '')));
  const query = new URLSearchParams();
  for (const [k, v] of Object.entries(args.query ?? {})) if (v !== undefined && v !== null && v !== '') query.set(k, String(v));
  const q = query.toString();
  return `${API_PREFIX}${path}${q ? `?${q}` : ''}`;
}

export async function call<R extends Route>(route: R, ...rest: R extends { params: z.ZodType } | { body: z.ZodType } | { consumes: string } ? [args: Args<R>] : [args?: Args<R>]): Promise<Answer<R>> {
  const args = (rest[0] ?? {}) as { params?: Record<string, unknown>; query?: Record<string, unknown>; body?: unknown; signal?: AbortSignal };
  const headers: Record<string, string> = { 'x-device-id': deviceId };
  if (token) headers.authorization = `Bearer ${token}`;
  const changes = (route as { changes?: string }).changes;
  const changeId = changes ? randomId() : null;
  if (changeId) headers['x-change-id'] = changeId;
  let body: BodyInit | undefined;
  if (route.consumes) {
    const file = args.body as Blob;
    headers['content-type'] = file.type || 'application/octet-stream';
    body = file;
  } else if (args.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(args.body);
  }
  const res = await fetch(address(route, args), { method: route.method, headers, body, signal: args.signal });
  if (!res.ok) {
    const said = (await res.json().catch(() => null)) as { error?: string; message?: string } | null;
    // Only "this sign-in is no longer valid" signs out: a wrong code or password in a form does not.
    if (res.status === 401 && said?.error === 'unauthorized' && token && route.access !== 'public') onSignedOut();
    throw new ApiError(res.status, said?.error ?? 'error', said?.message ?? `${res.status}`);
  }
  const answer = (route.produces ? await res.blob() : await res.json()) as Answer<R>;
  if (changes && changeId) {
    if (ownChanges.size > 200) ownChanges.clear();
    ownChanges.add(changeId);
    // After the caller has had the answer: what it sets must not be overwritten by a reload that started earlier.
    setTimeout(() => onChanged(changes), 0);
  }
  return answer;
}

/** The address of a picture, sized for where it is shown. */
export const artUrl = (id: string | null | undefined, size?: number): string | null =>
  id ? `${API_PREFIX}/art/${id}${size ? `?size=${size}` : ''}` : null;
