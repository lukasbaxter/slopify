import { routes } from '@slopify/contract';
import type { Implement, Services } from '../app.ts';

export function registerTaskRoutes(implement: Implement, { scheduler }: Services) {
  implement(routes.tasks, () => scheduler.list());
  implement(routes.runTask, ({ params }) => scheduler.runNow(params.id));
  implement(routes.setTaskSchedule, ({ params, body }) => scheduler.setSchedule(params.id, body.schedule));
  implement(routes.setTaskSettings, ({ params, body }) => scheduler.setSettings(params.id, body.values));
}
