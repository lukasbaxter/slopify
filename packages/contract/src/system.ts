import { z } from 'zod';
import { route } from './route.ts';

export const systemRoutes = {
  health: route({
    id: 'getHealth',
    method: 'GET',
    path: '/health',
    access: 'public',
    summary: 'Is the server up',
    response: z.object({ ok: z.literal(true), version: z.string() }),
  }),
};
