import { z } from 'zod';
import { route } from './route.ts';
import { TaskSetting } from './tasks.ts';

/** A knob of a plugin. A secret (a password, an API key) is never shown: only whether one is set. */
const PluginSetting = z.union([
  TaskSetting,
  z.object({ key: z.string(), label: z.string(), help: z.string().optional(), type: z.literal('secret'), set: z.boolean() }),
]);

export const Plugin = z
  .object({
    id: z.string(),
    name: z.string(),
    description: z.string(),
    version: z.string(),
    builtIn: z.boolean().describe('Came with the server, as opposed to added in the plugins folder'),
    enabled: z.boolean(),
    provides: z.array(z.string()).describe('What it answers now: lyrics, albumCover, artistPicture, artistBackdrop'),
    error: z.string().nullable().describe('Why it could not start, when it could not'),
    settings: z.array(PluginSetting),
  })
  .meta({ id: 'Plugin' });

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
      values: z.record(z.string(), z.union([z.string().max(2000), z.number(), z.boolean()])).optional(),
    }),
    response: Plugin,
  }),
};
