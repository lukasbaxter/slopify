import { loadConfig, type Config } from '../src/core/config.ts';
import { buildApp } from '../src/http/app.ts';
import { createServices } from '../src/services.ts';

/** A whole server on an in-memory database, with a clock the test controls. */
export async function testServer(overrides: Partial<Config> = {}) {
  const clock = { now: 1_800_000_000_000 };
  const config = { ...loadConfig({}), logLevel: 'silent', adminPassword: 'first-password', ...overrides };
  const services = createServices(config, { dbFile: ':memory:', now: () => clock.now });
  await services.accounts.ensureFirstAdmin();
  const app = await buildApp(services);

  const call = async (method: string, path: string, opts: { token?: string; body?: unknown } = {}) => {
    const res = await app.inject({
      method: method as 'GET',
      url: `/api/v1${path}`,
      headers: opts.token ? { authorization: `Bearer ${opts.token}` } : {},
      ...(opts.body !== undefined && { payload: opts.body as object }),
    });
    return { status: res.statusCode, body: res.json() };
  };
  const login = async (username: string, password: string) => {
    const res = await call('POST', '/auth/login', { body: { username, password } });
    return res.body.token as string;
  };
  return { app, services, clock, call, login };
}
