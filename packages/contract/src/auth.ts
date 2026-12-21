import { z } from 'zod';
import { Ok, Timestamp } from './common.ts';
import { route } from './route.ts';

export const Role = z.enum(['admin', 'user']).meta({ id: 'Role' });
export type Role = z.infer<typeof Role>;

export const User = z
  .object({
    id: z.string(),
    name: z.string(),
    role: Role,
    mustChangePassword: z.boolean(),
  })
  .meta({ id: 'User' });
export type User = z.infer<typeof User>;

/** What kind of program signed in. Shown in the device list. */
export const DeviceKind = z.enum(['web', 'phone', 'tv', 'service']).meta({ id: 'DeviceKind' });
export type DeviceKind = z.infer<typeof DeviceKind>;

export const Device = z
  .object({
    id: z.string(),
    name: z.string(),
    kind: DeviceKind,
    createdAt: Timestamp,
    lastSeenAt: Timestamp,
    expiresAt: Timestamp,
    current: z.boolean().describe('The sign-in this request was made with'),
  })
  .meta({ id: 'Device' });

export const AdminUser = User.extend({
  createdAt: Timestamp,
  lastSeenAt: Timestamp.nullable(),
}).meta({ id: 'AdminUser' });

const Password = z.string().min(8).max(256);
const Username = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[^\s/\\@:]+$/, 'No spaces or / \\ @ :');
const UserIdParams = z.object({ id: z.string() });

/** A new or reset account comes with a temporary password the person must replace. */
const TemporaryPassword = z
  .object({ user: User, temporaryPassword: z.string() })
  .meta({ id: 'TemporaryPassword' });

export const authRoutes = {
  login: route({
    id: 'login',
    method: 'POST',
    path: '/auth/login',
    access: 'public',
    summary: 'Sign in. The token goes in the Authorization header: "Bearer <token>".',
    body: z.object({
      username: z.string().min(1).max(64),
      password: z.string().min(1).max(256),
      device: z.string().max(80).default('').describe('Name shown in the device list'),
      kind: DeviceKind.default('web'),
    }),
    response: z.object({ token: z.string(), user: User }),
  }),
  logout: route({
    id: 'logout',
    method: 'POST',
    path: '/auth/logout',
    access: 'user',
    allowedDuringPasswordChange: true,
    summary: 'End this sign-in',
    response: Ok,
  }),
  me: route({
    id: 'getMe',
    method: 'GET',
    path: '/auth/me',
    access: 'user',
    allowedDuringPasswordChange: true,
    summary: 'The signed-in account',
    response: User,
  }),
  changePassword: route({
    id: 'changePassword',
    method: 'POST',
    path: '/auth/password',
    access: 'user',
    allowedDuringPasswordChange: true,
    summary: 'Set a new password. Ends every other sign-in of the account.',
    body: z.object({
      current: z.string().max(256).optional().describe('Not needed while a change is required'),
      password: Password,
    }),
    response: Ok,
  }),
  devices: route({
    id: 'listDevices',
    method: 'GET',
    path: '/auth/devices',
    access: 'user',
    summary: 'Where this account is signed in',
    response: z.array(Device),
  }),
  revokeDevice: route({
    id: 'revokeDevice',
    method: 'DELETE',
    path: '/auth/devices/:id',
    access: 'user',
    summary: 'Sign one device out',
    params: z.object({ id: z.string() }),
    response: Ok,
  }),

  listUsers: route({
    id: 'listUsers',
    method: 'GET',
    path: '/users',
    access: 'admin',
    summary: 'Every account',
    response: z.array(AdminUser),
  }),
  createUser: route({
    id: 'createUser',
    method: 'POST',
    path: '/users',
    access: 'admin',
    summary: 'Add an account. It gets a temporary password.',
    body: z.object({ name: Username, role: Role.default('user') }),
    response: TemporaryPassword,
  }),
  setUserRole: route({
    id: 'setUserRole',
    method: 'PUT',
    path: '/users/:id/role',
    access: 'admin',
    summary: 'Make an account an admin or a normal user',
    params: UserIdParams,
    body: z.object({ role: Role }),
    response: User,
  }),
  resetUserPassword: route({
    id: 'resetUserPassword',
    method: 'POST',
    path: '/users/:id/reset-password',
    access: 'admin',
    summary: 'Give an account a new temporary password and sign it out everywhere',
    params: UserIdParams,
    response: TemporaryPassword,
  }),
  deleteUser: route({
    id: 'deleteUser',
    method: 'DELETE',
    path: '/users/:id',
    access: 'admin',
    summary: 'Remove an account and everything that belongs to it',
    params: UserIdParams,
    response: Ok,
  }),
};
