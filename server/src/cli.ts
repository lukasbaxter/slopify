#!/usr/bin/env node
// Commands run beside the server, e.g. inside its container:
//   slopify reset-password [name]   new temporary password for an account
//   slopify users                   list the accounts
//   slopify import-old <file>       bring accounts, likes, playlists and plays over from an old Slopify database
//   slopify unblock [address]       list the addresses blocked after failed sign-ins, or let one in again
//   slopify openapi                 print the API contract
import { loadConfig } from './core/config.ts';
import { HttpError } from './core/errors.ts';
import { buildApp } from './http/app.ts';
import { importOld } from './importold.ts';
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
    case 'import-old': {
      if (!args[0]) {
        console.error('Usage: slopify import-old <path to the old slopify.db>');
        return 2;
      }
      const services = createServices(config);
      try {
        const r = importOld(services.db, config, args[0], Date.now());
        services.genres.ensure();
        console.log(`Songs:            ${r.songs.matched} of ${r.songs.old} found in this library`);
        console.log(`Accounts:         ${r.accounts.added} added, ${r.accounts.existing} already here (same name)`);
        console.log(`Liked songs:      ${r.likes}`);
        console.log(`Saved albums:     ${r.savedAlbums}`);
        console.log(`Followed artists: ${r.followedArtists}`);
        console.log(`Hidden songs:     ${r.hidden}`);
        console.log(`Playlists:        ${r.playlists.added} with ${r.playlists.songs} songs (${r.playlists.songsNotFound} songs not found)`);
        console.log(`Plays:            ${r.plays.added}, and ${r.plays.keptAside} kept aside for songs not here`);
        console.log(`Library folders:  ${r.folders}`);
        console.log(`Share links:      ${r.shares}`);
        console.log(`Last.fm links:    ${r.lastfm}`);
        for (const note of r.notes) console.log(`Note: ${note}`);
        console.log('People sign in with the passwords they had.');
      } finally {
        services.db.close();
      }
      return 0;
    }
    case 'unblock': {
      const services = createServices(config);
      const lifted = args[0] ? services.blocklist.unblock(args[0]) : false;
      if (!args[0]) for (const b of services.blocklist.list()) console.log(`${b.address}  ${new Date(b.blockedAt).toISOString()}  ${b.reason}`);
      else console.log(lifted ? `${args[0]} is no longer blocked. The running server notices within a quarter of a minute.` : `${args[0]} was not blocked.`);
      services.db.close();
      return args[0] && !lifted ? 1 : 0;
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
      console.error('Usage: slopify <reset-password [name] | users | import-old <file> | unblock [address] | openapi>');
      return command ? 2 : 0;
  }
}

try {
  process.exitCode = await main();
} catch (err) {
  console.error(err instanceof HttpError ? err.message : err);
  process.exitCode = 1;
}
