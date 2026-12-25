// Asking Lidarr and slskd, with errors an admin can act on.
import type { Host } from '../../server/src/plugins/api.ts';

export const trimmed = (address: string) => address.trim().replace(/[\\/]+$/, '');

/** Tests make this short. */
export const pace = { factor: 1 };
export const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms * pace.factor));

export async function ask<T>(host: Host, name: string, base: string, path: string, key: string, init: { method: string; body?: unknown; timeoutMs?: number }): Promise<T> {
  if (!base) throw new Error(`Fill in the address of ${name}`);
  if (!/^https?:\/\//i.test(base)) throw new Error(`The address of ${name} has to start with http:// or https://`);
  if (!key) throw new Error(`Fill in the API key of ${name}`);
  let res;
  try {
    res = await host.fetch(base + path, {
      method: init.method,
      headers: { 'x-api-key': key, accept: 'application/json', ...(init.body !== undefined && { 'content-type': 'application/json' }) },
      ...(init.body !== undefined && { body: JSON.stringify(init.body) }),
      ...(init.timeoutMs && { timeoutMs: init.timeoutMs }),
    });
  } catch (err) {
    const e = err as Error & { cause?: { code?: string } };
    const why = e.name === 'TimeoutError' ? 'no answer in time' : e.cause?.code === 'ENOTFOUND' || e.cause?.code === 'EAI_AGAIN' ? 'no machine or container of that name' : e.cause?.code === 'ECONNREFUSED' ? 'nothing listens on that port' : e.message;
    throw new Error(`${name} cannot be reached at ${base}: ${why}`);
  }
  if (res.status === 401) throw new Error(`${name} did not accept the API key`);
  if (res.status === 403) throw new Error(`${name} knows the API key, but it may not do this${name === 'slskd' ? ': its role has to be readwrite or administrator' : ''}`);
  const text = await res.text();
  if (res.status < 200 || res.status > 299) {
    throw Object.assign(new Error(`${name} answered ${res.status} to ${path.split('?')[0]}${text ? `: ${text.replace(/\s+/g, ' ').slice(0, 200)}` : ''}`), { status: res.status });
  }
  if (!text) return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`What answers at ${base} is not ${name}'s API: check the address and port`);
  }
}
