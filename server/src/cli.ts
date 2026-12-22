#!/usr/bin/env node
// Commands run beside the server, e.g. inside its container:
//   slopify reset-password [name]   new temporary password for an account
//   slopify users                   list the accounts
//   slopify import-old <file>       bring accounts, likes, playlists and plays over from an old Slopify database
//   slopify reset-two-step <name>   turn two-step sign-in off for someone who lost phone and recovery codes
//   slopify import-m3u <account> <file.m3u8> [--name N] [--folder "A/B"] [--replace] [--dry-run]
//                                   a playlist file into that account's playlists
//   slopify unblock [address]       list the addresses blocked after failed sign-ins, or let one in again
//   slopify plugin [id] [show | enable | disable | set <setting> <value>]
//                                   list the plugins; show one, switch it on or off, change a setting of it
//   slopify scan <folder>...        read these folders of the library now ("Artist" or "Artist/Album"), without waiting for the nightly scan
//   slopify openapi                 print the API contract
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './core/config.ts';
import { HttpError } from './core/errors.ts';
import { buildApp } from './http/app.ts';
import { importOld } from './importold.ts';
import { importM3u } from './user/m3u.ts';
import { createServices } from './services.ts';
import type { Value } from './plugins/api.ts';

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
    case 'reset-two-step': {
      if (!args[0]) {
        console.error('Usage: slopify reset-two-step <account>');
        return 2;
      }
      const services = createServices(config);
      const user = services.accounts.resetTwoStepByName(args[0]);
      console.log(`${user.name} signs in with the password alone again, and is signed out everywhere.`);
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
    case 'import-m3u': {
      const flags = new Map<string, string>();
      const plain: string[] = [];
      for (let i = 0; i < args.length; i++) {
        const arg = args[i]!;
        if (arg === '--name' || arg === '--folder') flags.set(arg, args[++i] ?? '');
        else if (arg.startsWith('--')) flags.set(arg, '1');
        else plain.push(arg);
      }
      const [account, file] = plain;
      if (!account || !file) {
        console.error('Usage: slopify import-m3u <account> <file.m3u8> [--name N] [--folder "A/B"] [--replace] [--dry-run]');
        return 2;
      }
      const services = createServices(config);
      try {
        const r = importM3u({ db: services.db, yourLibrary: services.yourLibrary, now: Date.now }, account, fs.readFileSync(file, 'utf8'), {
          name: flags.get('--name') || path.basename(file).replace(/\.m3u8?$/i, ''),
          ...(flags.has('--folder') && { folder: flags.get('--folder')! }),
          replace: flags.has('--replace'),
          dryRun: flags.has('--dry-run'),
        });
        console.log(`${flags.has('--dry-run') ? 'Would be' : 'Playlist'} ${r.outcome}${r.why ? `: ${r.why}` : ''}. ${r.songs} song(s) found, ${r.notFound.length} not in the library.`);
        for (const line of r.notFound) console.log(`  not found: ${line}`);
        return r.outcome === 'refused' ? 1 : 0;
      } finally {
        services.db.close();
      }
    }
    case 'unblock': {
      const services = createServices(config);
      const lifted = args[0] ? services.blocklist.unblock(args[0]) : false;
      if (!args[0]) for (const b of services.blocklist.list()) console.log(`${b.address}  ${new Date(b.blockedAt).toISOString()}  ${b.reason}`);
      else console.log(lifted ? `${args[0]} is no longer blocked. The running server notices within a quarter of a minute.` : `${args[0]} was not blocked.`);
      services.db.close();
      return args[0] && !lifted ? 1 : 0;
    }
    case 'scan': {
      if (!args.length) { console.error('Which folders? Give them as they are under the music folder: "Artist" or "Artist/Album".'); return 1; }
      const missing = args.filter((d) => !fs.existsSync(path.resolve(config.musicDir, d)));
      if (missing.length) { console.error(`Not in the music folder: ${missing.join(', ')}`); return 1; }
      const services = createServices(config);
      const r = await services.scanner.scan({ only: args });
      console.log(JSON.stringify(r));
      services.db.close();
      return 0;
    }
    case 'plugin': {
      const usage = 'Usage: slopify plugin [id] [show | enable | disable | set <setting> <value>]\n' +
        '  A value of "-" is read from standard input, so that a key or password is not left in the shell history.';
      const [id, action = 'show', key, ...rest] = args;
      const services = createServices(config, { log: (message) => console.error(message) });
      try {
        // As the server finds them: the ones that come with it, then the ones added to this one.
        await services.plugins.load(fileURLToPath(new URL('../../plugins', import.meta.url)), true);
        await services.plugins.load(config.pluginsDir, false);
        const all = services.plugins.list();
        if (!id) {
          for (const p of all) console.log(`${p.enabled ? 'on ' : 'off'}  ${p.id.padEnd(12)} ${p.name}`);
          return 0;
        }
        const found = all.find((p) => p.id === id);
        if (!found) {
          console.error(`There is no plugin "${id}". There are: ${all.map((p) => p.id).join(', ') || 'none'}`);
          return 1;
        }
        let shown = found;
        if (action === 'enable' || action === 'disable') {
          shown = await services.plugins.configure(id, { enabled: action === 'enable' });
        } else if (action === 'set') {
          const def = found.settings.find((s) => s.key === key);
          if (!key || !rest.length || !def) {
            console.error(def || !key ? usage : `"${id}" has no setting "${key}". It has: ${found.settings.map((s) => s.key).join(', ') || 'none'}`);
            return 2;
          }
          const text = rest.join(' ') === '-' ? fs.readFileSync(0, 'utf8').replace(/\r?\n$/, '') : rest.join(' ');
          // Typed words become what the setting holds: a number, yes or no, a list.
          const yes = /^(on|yes|true|1)$/i.test(text);
          const value: Value | undefined =
            def.type === 'toggle' ? (yes || /^(off|no|false|0)$/i.test(text) ? yes : undefined)
            : def.type === 'number' ? (text.trim() !== '' && Number.isFinite(Number(text)) ? Number(text) : undefined)
            : def.type === 'order' ? text.split(',').map((x) => x.trim()).filter(Boolean)
            : text;
          if (value === undefined) {
            console.error(`"${text}" is not a value for "${key}" (${def.type === 'toggle' ? 'on or off' : 'a number'})`);
            return 2;
          }
          shown = await services.plugins.configure(id, { values: { [key]: value } });
        } else if (action !== 'show') {
          console.error(usage);
          return 2;
        }
        console.log(`${shown.name} (${shown.id}) ${shown.version}: ${shown.enabled ? 'on' : 'off'}`);
        if (shown.enabled) console.log(`  does: ${shown.provides.join(', ') || 'nothing yet'}`);
        if (shown.error) console.log(`  could not start: ${shown.error}`);
        // What a secret is set to is never shown, here as in the app.
        for (const s of shown.settings) console.log(`  ${s.key.padEnd(16)} ${s.type === 'secret' ? (s.set ? '(set)' : '(not set)') : Array.isArray(s.value) ? s.value.join(', ') : s.value}  # ${s.label}`);
        if (action !== 'show') console.log('A running server takes this up within a quarter of a minute.');
        return shown.error ? 1 : 0;
      } finally {
        services.plugins.stop();
        services.db.close();
      }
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
      console.error('Usage: slopify <reset-password [name] | users | import-old <file> | import-m3u <account> <file> | unblock [address] | plugin [id] [show|enable|disable|set <setting> <value>] | openapi>');
      return command ? 2 : 0;
  }
}

let code = 1;
try {
  code = await main();
} catch (err) {
  console.error(err instanceof HttpError ? err.message : err);
}
// A command ends when its work is done, whatever a plugin it started has left open (a speaker search listens forever).
process.exit(code);
