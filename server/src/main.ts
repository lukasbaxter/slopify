import { fileURLToPath } from 'node:url';
import { loadConfig } from './core/config.ts';
import { buildApp } from './http/app.ts';
import { createServices } from './services.ts';

const config = loadConfig();
const services = createServices(config);
// The plugins that come with the server, then the ones added to this one.
await services.plugins.load(fileURLToPath(new URL('../../plugins', import.meta.url)), true);
await services.plugins.load(config.pluginsDir, false);
const app = await buildApp(services);

const firstAdmin = await services.accounts.ensureFirstAdmin();
if (firstAdmin?.generatedPassword) {
  // Shown once. If it is lost: `slopify reset-password` inside the container.
  app.log.warn(
    `First start: created the admin account "${firstAdmin.name}" with the temporary password ` +
      `${firstAdmin.generatedPassword} (you will be asked to change it).`,
  );
}

// Count what is already in the cache, so its size limit holds from the start.
await services.transcoder.load();

await app.listen({ port: config.port, host: config.host });
// The one clock for background work.
services.scheduler.start();
services.scrobbling.start();

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, async () => {
    services.scrobbling.stop();
    services.plugins.stop();
    await services.scheduler.stop();
    await app.close();
    // Speakers go quiet before the sessions are put away.
    await services.outputs.close();
    services.sessions.close();
    services.db.close();
    process.exit(0);
  });
}
