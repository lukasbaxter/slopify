// Who is signed in.
import type { User } from '@slopify/contract';
import { call, getToken, routes, setToken, whenSignedOut } from '../api/client.ts';
import { createStore } from '../lib/store.ts';

/** undefined: not known yet (still asking). null: nobody. */
export const me = createStore<User | null | undefined>(getToken() ? undefined : null);

export async function restore() {
  if (!getToken()) return me.set(null);
  try {
    me.set(await call(routes.me));
  } catch {
    // Signed out by the server: whenSignedOut has seen to it. Unreachable: stay as we were asked.
    if (me.get() === undefined) me.set(null);
  }
}

export async function signIn(username: string, password: string, code?: string) {
  const r = await call(routes.login, { body: { username, password, ...(code ? { code } : {}), device: deviceName(), kind: 'web' } });
  setToken(r.token);
  me.set(r.user);
}

/** Signs in with the code mailed to the account, in place of the password. */
export async function signInWithMailCode(username: string, code: string, twoStep?: string) {
  const r = await call(routes.mailCodeLogin, { body: { username, code, ...(twoStep ? { twoStep } : {}), device: deviceName(), kind: 'web' } });
  setToken(r.token);
  me.set(r.user);
}

export async function register(invite: string, username: string, password: string) {
  await call(routes.register, { body: { invite, username, password } });
}

export async function signOut() {
  await call(routes.logout).catch(() => {});
  setToken(null);
  me.set(null);
}

export const refreshMe = async () => me.set(await call(routes.me));

whenSignedOut(() => {
  setToken(null);
  me.set(null);
});

/** "Chrome on macOS": what this browser is called in device lists. */
export function deviceName(): string {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${browser} on ${os}` : browser;
}
