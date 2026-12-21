import { routes } from '@slopify/contract';
import { VERSION, type Implement, type Services } from '../app.ts';

export function registerSystemRoutes(implement: Implement, _services: Services) {
  implement(routes.health, () => ({ ok: true as const, version: VERSION }));
}
