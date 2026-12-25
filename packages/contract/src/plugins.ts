import { z } from 'zod';
import { route } from './route.ts';
import { TaskSetting } from './tasks.ts';

/** A knob of a plugin. A secret (a password, an API key) is never shown: only whether one is set. */
export const PluginSetting = z.union([
  TaskSetting,
  z.object({ key: z.string(), label: z.string(), help: z.string().optional(), type: z.literal('secret'), set: z.boolean() }),
  z
    .object({
      key: z.string(), label: z.string(), help: z.string().optional(), type: z.literal('order'),
      options: z.array(z.object({ value: z.string(), label: z.string(), help: z.string().optional() })),
      default: z.array(z.string()),
      value: z.array(z.string()),
    })
    .describe('A ranking to drag into order: `value` is the options that are in, first choice first; the rest are left out'),
]);

export const Plugin = z
  .object({
    id: z.string(),
    name: z.string(),
    description: z.string(),
    version: z.string(),
    builtIn: z.boolean().describe('Came with the server, as opposed to added in the plugins folder'),
    enabled: z.boolean(),
    provides: z.array(z.string()).describe('What it does now: lyrics, trackCredits, albumCover, artistPicture, artistBackdrop, sendMail, nextSongs, similarSongs, songsForWords, artistMix'),
    error: z.string().nullable().describe('Why it could not start, when it could not'),
    settings: z.array(PluginSetting),
    actions: z
      .array(z.object({ id: z.string(), label: z.string(), help: z.string().optional(), whileOff: z.boolean().describe('Works while the plugin is off too'), input: z.array(TaskSetting).describe('What to ask for before running it') }))
      .describe('Buttons for its page: "Send a test message"'),
  })
  .meta({ id: 'Plugin' });

const Values = z.record(z.string(), z.union([z.string().max(2000), z.number(), z.boolean(), z.array(z.string().max(100)).max(50)]));

export const pluginRoutes = {
  plugins: route({
    id: 'listPlugins', method: 'GET', path: '/plugins', access: 'admin',
    summary: 'The plugins this server has. Everything the server gets from outside services comes through one of them.',
    response: z.array(Plugin),
  }),
  setPlugin: route({
    id: 'setPlugin', method: 'PUT', path: '/plugins/:id', access: 'admin',
    summary: 'Switch a plugin on or off and change its settings. Only the keys given change; a secret given as "" is forgotten.',
    params: z.object({ id: z.string() }),
    body: z.object({
      enabled: z.boolean().optional(),
      values: Values.optional(),
    }),
    response: Plugin,
  }),
  runPluginAction: route({
    id: 'runPluginAction', method: 'POST', path: '/plugins/:id/actions/:action', access: 'admin',
    summary: "Press one of a plugin's buttons. The answer says what happened, or (`ok: false`) why it did not work, in the plugin's own words.",
    params: z.object({ id: z.string(), action: z.string() }),
    body: z.object({ values: Values.optional() }).nullish(),
    response: z.object({ ok: z.boolean(), message: z.string() }),
  }),
};
