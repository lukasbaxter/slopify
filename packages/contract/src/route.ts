// What one API route is. The server registers its handlers from these and
// the OpenAPI document is generated from these, so a route cannot exist
// without being described here.
import type { z } from 'zod';

/** Who may call a route. */
export type Access =
  | 'public' // no sign-in
  | 'user' // any signed-in account
  | 'admin'; // admins only

export interface Route {
  /** Unique name; becomes the function name in generated clients. */
  id: string;
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Path under /api/v1, with :name for parameters. */
  path: string;
  access: Access;
  summary: string;
  /**
   * Still allowed while the account must change its password. Everything
   * else is refused until it has.
   */
  allowedDuringPasswordChange?: boolean;
  params?: z.ZodType;
  query?: z.ZodType;
  body?: z.ZodType;
  /**
   * A media address: besides the Authorization header it accepts a stream
   * ticket in the query ("?t=..."), because audio players cannot send headers.
   */
  ticket?: boolean;
  /**
   * What this route changes for the account ("likes", "playlists", ...).
   * After it succeeds the account's other devices are told over the session
   * socket, so they read it again.
   */
  changes?: string;
  /**
   * Set when the request body is a file, not JSON (e.g. 'image/*'). The
   * handler receives the bytes as `body`.
   */
  consumes?: string;
  /**
   * Set when the answer is a file, not JSON (e.g. 'image/*'). The handler
   * then sends the bytes itself and `response` is not checked.
   */
  produces?: string;
  /** The 200 answer. */
  response: z.ZodType;
}

/** Keeps the literal types of a route while checking its shape. */
export const route = <const R extends Route>(r: R): R => r;

export const API_PREFIX = '/api/v1';
