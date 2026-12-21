import crypto from 'node:crypto';

/** A random id: 16 URL-safe characters, 96 bits. */
export const newId = () => crypto.randomBytes(12).toString('base64url');
