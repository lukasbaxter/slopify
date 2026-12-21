import { routes } from '@slopify/contract';
import type { Implement, Services } from '../app.ts';

export function registerPluginRoutes(implement: Implement, { plugins, audit }: Services) {
  implement(routes.plugins, () => plugins.list());
  implement(routes.setPlugin, async ({ user, params, body, req }) => {
    const changed = await plugins.configure(params.id, body);
    // Which settings changed is noted; what they were set to is not (it may be a password).
    audit.record({ event: 'plugin.changed', actor: user, target: params.id, address: req.from, details: { enabled: changed.enabled, settings: Object.keys(body.values ?? {}) } });
    return changed;
  });
  implement(routes.runPluginAction, ({ params, body }) => plugins.act(params.id, params.action, body?.values ?? {}));
}
