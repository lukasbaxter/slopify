import { z } from 'zod';

/** Every failed request answers with this. `error` is a stable code; `message` is for people. */
export const ApiError = z
  .object({ error: z.string(), message: z.string() })
  .meta({ id: 'ApiError' });
export type ApiError = z.infer<typeof ApiError>;

export const Ok = z.object({ ok: z.literal(true) }).meta({ id: 'Ok' });

/** Milliseconds since 1970 (UTC). */
export const Timestamp = z.number().int().describe('Milliseconds since 1970, UTC');
