#!/usr/bin/env node
// Commands run beside the server, e.g. inside its container:
//   slopify reset-password [name]   new temporary password for an account
//   slopify users                   list the accounts
//   slopify openapi                 print the API contract
import { loadConfig } from './core/config.ts';
import { HttpError } from './core/errors.ts';
import { buildApp } from './http/app.ts';
import { createServices } from './services.ts';

const [command, ...args] = process.argv.slice(2);
const config = { ...loadConfig(), logLevel: 'silent' };

async function main(): Promise<number> {
  switch (command) {
    case 'reset-password': {
      const services = createServices(config);
      const name = args[0] ?? config.adminUser;
      const { user, temporaryPassword } = await services.accounts.resetPasswordByName(name);
      console.log(`Account:            ${user.name}`);
      console.log(`Temporary password: ${temporaryPassword}`);
      console.log('It is signed out everywhere and must choose a new password at the next sign-in.');
      services.db.close();
      return 0;
    }
    case 'users': {
      const services = createServices(config);
      for (const u of services.accounts.listUsers()) console.log(`${u.role.padEnd(6)} ${u.name}`);
      services.db.close();
      return 0;
    }
    case 'openapi': {
      const services = createServices(config, { dbFile: ':memory:' });
      const app = await buildApp(services);
      await app.ready();
      console.log(JSON.stringify(app.swagger(), null, 2));
      await app.close();
      return 0;
    }
    default:
      console.error('Usage: slopify <reset-password [name] | users | openapi>');
      return command ? 2 : 0;
  }
}

try {
  process.exitCode = await main();
} catch (err) {
  console.error(err instanceof HttpError ? err.message : err);
  process.exitCode = 1;
}
