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
    avatar: z.string().nullable().describe('A picture id for /art, or null'),
    twoStep: z.boolean().describe('Signing in takes a code from an authenticator app as well'),
    email: z.string().nullable().describe('Optional. Signs in like the name does, and is where codes are mailed. Seen by the account itself and by admins.'),
  })
  .meta({ id: 'User' });
export type User = z.infer<typeof User>;

/** What kind of program signed in. Shown in the device list. */
/**
 * "service" is a program acting for the account (a script, an integration);
 * "household" is a home controller an admin signed in for the account.
 * Those two never expire; the others end when unused for a while.
 */
export const DeviceKind = z.enum(['web', 'phone', 'desktop', 'tv', 'service', 'household']).meta({ id: 'DeviceKind' });
/** What a program may sign in as. */
export const SignInKind = DeviceKind.exclude(['household']);
export type DeviceKind = z.infer<typeof DeviceKind>;

export const Device = z
  .object({
    id: z.string(),
    name: z.string(),
    kind: DeviceKind,
    createdAt: Timestamp,
    lastSeenAt: Timestamp,
    expiresAt: Timestamp.nullable().describe('Null: never'),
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
/** What someone types to say who they are: the account's name, or its address. */
const Login = z.string().trim().min(1).max(254).describe("The account's name or its email address");
const MailedCode = z.string().trim().min(6).max(12);
const B64 = z.string().regex(/^[A-Za-z0-9_-]*$/).max(8192);
const Passkey = z
  .object({ id: z.string(), name: z.string(), createdAt: Timestamp, lastUsedAt: Timestamp.nullable() })
  .meta({ id: 'Passkey' });
const PasskeyKind = z.object({ type: z.literal('public-key'), alg: z.number().int() });
const QuickDevice = z.object({ device: z.string(), kind: DeviceKind, address: z.string() }).meta({ id: 'QuickConnectDevice' });
const Code = z.string().trim().min(6).max(24);
const RecoveryCodes = z
  .object({ recoveryCodes: z.array(z.string()).describe('Each works once in place of a code. Shown only now.') })
  .meta({ id: 'RecoveryCodes' });

/** A new or reset account comes with a temporary password the person must replace. */
const TemporaryPassword = z
  .object({ user: User, temporaryPassword: z.string() })
  .meta({ id: 'TemporaryPassword' });

const SignedIn = z.object({ token: z.string(), user: User }).meta({ id: 'SignedIn' });

const BlockingSettings = z
  .object({
    auto: z.boolean().describe('Off: no address is blocked by itself; blocks made by hand still hold'),
    attempts: z.number().int().min(2).max(1000).describe('Failed sign-ins from one address that get it blocked'),
    minutes: z.number().int().min(1).max(1440).describe('Within how long those failures count together'),
  })
  .meta({ id: 'BlockingSettings' });

export const authRoutes = {
  login: route({
    id: 'login',
    method: 'POST',
    path: '/auth/login',
    access: 'public',
    summary:
      'Sign in. The token goes in the Authorization header: "Bearer <token>". ' +
      'An account with two-step sign-in answers 401 `code_required` to the right password: ask for the code and send all three again. ' +
      'A wrong code is 401 `code_wrong`.',
    body: z.object({
      username: Login,
      password: z.string().min(1).max(256),
      code: Code.optional().describe('From the authenticator app, or a recovery code'),
      device: z.string().max(80).default('').describe('Name shown in the device list'),
      kind: SignInKind.default('web'),
    }),
    response: SignedIn,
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
  rename: route({
    id: 'renameMe', method: 'PUT', path: '/auth/name', access: 'user',
    summary: "Change the account's name: what it signs in with and what others see",
    body: z.object({ name: Username }),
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
  register: route({
    id: 'register',
    method: 'POST',
    path: '/auth/register',
    access: 'public',
    summary: 'Make an account with an invitation from an admin, and sign in. One invitation, one account.',
    body: z.object({
      invite: z.string().min(1).max(200),
      username: Username,
      password: Password,
      device: z.string().max(80).default(''),
      kind: SignInKind.default('web'),
    }),
    response: SignedIn,
  }),
  setAvatar: route({
    id: 'setAvatar',
    method: 'PUT',
    path: '/auth/me/avatar',
    access: 'user',
    summary: 'Upload a profile picture. The body is the image itself.',
    consumes: 'image/*',
    changes: 'profile',
    response: User,
  }),
  removeAvatar: route({
    id: 'removeAvatar',
    method: 'DELETE',
    path: '/auth/me/avatar',
    access: 'user',
    summary: 'Remove the profile picture',
    changes: 'profile',
    response: User,
  }),
  signInMethods: route({
    id: 'getSignInMethods', method: 'GET', path: '/auth/methods', access: 'public',
    summary: 'The ways to sign in to this server, for the sign-in page',
    response: z.object({
      password: z.boolean(),
      passkeys: z.boolean(),
      mail: z.boolean().describe('A plugin that sends mail is switched on: a forgotten password can be replaced by a mailed code, and a mailed code signs in'),
    }),
  }),
  quickConnect: route({
    id: 'startQuickConnect', method: 'POST', path: '/auth/quick-connect', access: 'public',
    summary:
      'A new device asks to be let in without a password: it shows the six digits and keeps asking `/auth/quick-connect/finish` ' +
      'with the secret (every few seconds, for up to ten minutes) until someone signed in elsewhere approves the digits.',
    body: z.object({ device: z.string().max(80).default(''), kind: SignInKind.default('tv') }).nullish(),
    response: z.object({ code: z.string(), secret: z.string(), expiresAt: Timestamp }),
  }),
  finishQuickConnect: route({
    id: 'finishQuickConnect', method: 'POST', path: '/auth/quick-connect/finish', access: 'public',
    summary: 'The waiting device asks whether it was approved. `approved: false`: ask again. 404: it took too long, start again.',
    body: z.object({ secret: z.string().min(20).max(100) }),
    response: z.object({ approved: z.boolean(), token: z.string().optional(), user: User.optional() }),
  }),
  lookQuickConnect: route({
    id: 'lookQuickConnect', method: 'GET', path: '/auth/quick-connect/:code', access: 'user',
    summary: 'Which device is showing these digits, and where it is calling from: to show before asking "let it in?"',
    params: z.object({ code: z.string().max(12) }),
    response: QuickDevice,
  }),
  approveQuickConnect: route({
    id: 'approveQuickConnect', method: 'POST', path: '/auth/quick-connect/:code/approve', access: 'user',
    summary: 'Let the device showing these digits sign in to this account',
    params: z.object({ code: z.string().max(12) }),
    response: QuickDevice,
  }),
  startPairing: route({
    id: 'startPairing', method: 'POST', path: '/auth/pair', access: 'user',
    summary: 'A code that signs another device in to this account: show it here, type it there. Works once, for five minutes.',
    response: z.object({ code: z.string(), expiresAt: Timestamp }),
  }),
  finishPairing: route({
    id: 'finishPairing', method: 'POST', path: '/auth/pair/finish', access: 'public',
    summary: 'Sign in with a code another device of the account is showing',
    body: z.object({ code: z.string().trim().min(10).max(16), device: z.string().max(80).default(''), kind: SignInKind.default('phone') }),
    response: SignedIn,
  }),
  forgotPassword: route({
    id: 'forgotPassword', method: 'POST', path: '/auth/password/forgot', access: 'public',
    summary:
      "Mail a code to choose a new password with, to the account's address. Always answers ok: " +
      'whether the account exists or has an address is not told.',
    body: z.object({ username: Login }),
    response: Ok,
  }),
  resetPassword: route({
    id: 'resetPassword', method: 'POST', path: '/auth/password/reset', access: 'public',
    summary: 'Choose a new password with the mailed code. The account is signed out everywhere. A wrong code is 401 `code_wrong`.',
    body: z.object({ username: Login, code: MailedCode, password: Password }),
    response: Ok,
  }),
  mailLoginCode: route({
    id: 'mailLoginCode', method: 'POST', path: '/auth/mail-code', access: 'public',
    summary: "Mail a code to sign in with, to the account's address. Always answers ok.",
    body: z.object({ username: Login }),
    response: Ok,
  }),
  mailCodeLogin: route({
    id: 'mailCodeLogin', method: 'POST', path: '/auth/mail-code/login', access: 'public',
    summary:
      'Sign in with the mailed code in place of the password. An account with two-step sign-in answers 401 `code_required` ' +
      'to the right mailed code: send it again with `twoStep`.',
    body: z.object({
      username: Login,
      code: MailedCode,
      twoStep: Code.optional().describe('From the authenticator app, or a recovery code'),
      device: z.string().max(80).default(''),
      kind: SignInKind.default('web'),
    }),
    response: SignedIn,
  }),
  setEmail: route({
    id: 'setEmail', method: 'PUT', path: '/auth/me/email', access: 'user', changes: 'profile',
    summary:
      "Give the account an address, or null to remove it. Takes the password. A code is mailed to the new address, and it " +
      'counts once `/auth/me/email/confirm` gets that code; until then the old one stays. 409 when the server cannot send mail (no mail plugin is on).',
    body: z.object({ email: z.email().max(254).nullable(), password: z.string().min(1).max(256) }),
    response: z.object({ pending: z.string().nullable().describe('The address a code was mailed to') }),
  }),
  confirmEmail: route({
    id: 'confirmEmail', method: 'POST', path: '/auth/me/email/confirm', access: 'user', changes: 'profile',
    summary: 'Confirm the new address with the code mailed to it',
    body: z.object({ code: MailedCode }),
    response: User,
  }),
  passkeyLoginOptions: route({
    id: 'passkeyLoginOptions', method: 'POST', path: '/auth/passkeys/options', access: 'public',
    summary:
      'Begin signing in with a passkey. The answer is what `navigator.credentials.get({ publicKey })` takes ' +
      '(through `PublicKeyCredential.parseRequestOptionsFromJSON`); send its result to `/auth/passkeys/login` within five minutes.',
    response: z.object({
      challenge: z.string(), rpId: z.string(), timeout: z.number().int(),
      userVerification: z.literal('preferred'), allowCredentials: z.array(z.never()),
    }),
  }),
  passkeyLogin: route({
    id: 'passkeyLogin', method: 'POST', path: '/auth/passkeys/login', access: 'public',
    summary: "Sign in with a passkey: the credential as its `toJSON()` gives it. No password, no two-step code.",
    body: z.object({
      credential: z.object({
        id: B64.min(1).max(1400),
        response: z.object({ clientDataJSON: B64, authenticatorData: B64, signature: B64, userHandle: B64.nullish() }),
      }),
      device: z.string().max(80).default(''),
      kind: SignInKind.default('web'),
    }),
    response: SignedIn,
  }),
  passkeys: route({
    id: 'listPasskeys', method: 'GET', path: '/auth/passkeys', access: 'user',
    summary: "The account's passkeys",
    response: z.array(Passkey),
  }),
  passkeyRegisterOptions: route({
    id: 'passkeyRegisterOptions', method: 'POST', path: '/auth/passkeys/register/options', access: 'user',
    summary:
      'Begin adding a passkey to the account; takes the password. The answer is what `navigator.credentials.create({ publicKey })` takes ' +
      '(through `PublicKeyCredential.parseCreationOptionsFromJSON`); send its result to `/auth/passkeys/register` within five minutes.',
    body: z.object({ password: z.string().min(1).max(256) }),
    response: z.object({
      rp: z.object({ id: z.string(), name: z.string() }),
      user: z.object({ id: z.string(), name: z.string(), displayName: z.string() }),
      challenge: z.string(),
      pubKeyCredParams: z.array(PasskeyKind),
      timeout: z.number().int(),
      attestation: z.literal('none'),
      authenticatorSelection: z.object({ residentKey: z.literal('required'), requireResidentKey: z.literal(true), userVerification: z.literal('preferred') }),
      excludeCredentials: z.array(z.object({ type: z.literal('public-key'), id: z.string(), transports: z.array(z.string()) })),
    }),
  }),
  passkeyRegister: route({
    id: 'passkeyRegister', method: 'POST', path: '/auth/passkeys/register', access: 'user', changes: 'profile',
    summary: 'Add the passkey that was just made: the credential as its `toJSON()` gives it, and a name to know it by',
    body: z.object({
      credential: z.object({
        response: z.object({ clientDataJSON: B64, attestationObject: B64, transports: z.array(z.string().max(20)).max(8).optional() }),
      }),
      name: z.string().trim().max(60).optional(),
    }),
    response: Passkey,
  }),
  renamePasskey: route({
    id: 'renamePasskey', method: 'PUT', path: '/auth/passkeys/:id', access: 'user', changes: 'profile',
    summary: 'Rename a passkey',
    params: z.object({ id: z.string().max(1400) }),
    body: z.object({ name: z.string().trim().min(1).max(60) }),
    response: Passkey,
  }),
  removePasskey: route({
    id: 'removePasskey', method: 'DELETE', path: '/auth/passkeys/:id', access: 'user', changes: 'profile',
    summary: 'Remove a passkey. It no longer signs in.',
    params: z.object({ id: z.string().max(1400) }),
    response: Ok,
  }),
  removeUserPasskeys: route({
    id: 'removeUserPasskeys', method: 'DELETE', path: '/users/:id/passkeys', access: 'admin',
    summary: "Remove all of an account's passkeys, for a lost or stolen device",
    params: UserIdParams,
    response: z.object({ removed: z.number().int() }),
  }),
  twoStep: route({
    id: 'getTwoStep', method: 'GET', path: '/auth/two-step', access: 'user',
    summary: 'Whether signing in to this account takes a code as well, and how many recovery codes are left',
    response: z.object({ enabled: z.boolean(), recoveryCodesLeft: z.number().int() }),
  }),
  startTwoStep: route({
    id: 'startTwoStep', method: 'POST', path: '/auth/two-step/setup', access: 'user',
    summary:
      'Begin turning two-step sign-in on: a secret for an authenticator app, as text and as the address a QR code holds. ' +
      'Nothing changes until `/auth/two-step/enable` gets a code made from it.',
    body: z.object({ password: z.string().min(1).max(256) }),
    response: z.object({ secret: z.string(), uri: z.string() }),
  }),
  enableTwoStep: route({
    id: 'enableTwoStep', method: 'POST', path: '/auth/two-step/enable', access: 'user', changes: 'profile',
    summary: 'Turn two-step sign-in on, with a code from the app that was just set up. Answers the recovery codes.',
    body: z.object({ code: Code }),
    response: RecoveryCodes,
  }),
  disableTwoStep: route({
    id: 'disableTwoStep', method: 'POST', path: '/auth/two-step/disable', access: 'user', changes: 'profile',
    summary: 'Turn two-step sign-in off. Takes the password and a code (or a recovery code).',
    body: z.object({ password: z.string().min(1).max(256), code: Code }),
    response: Ok,
  }),
  newRecoveryCodes: route({
    id: 'newRecoveryCodes', method: 'POST', path: '/auth/two-step/recovery-codes', access: 'user',
    summary: 'New recovery codes. The old ones stop working.',
    body: z.object({ password: z.string().min(1).max(256) }),
    response: RecoveryCodes,
  }),
  resetUserTwoStep: route({
    id: 'resetUserTwoStep', method: 'DELETE', path: '/users/:id/two-step', access: 'admin',
    summary: 'Turn two-step sign-in off for someone who lost their phone and their recovery codes. They are signed out everywhere.',
    params: UserIdParams,
    response: User,
  }),
  setUserEmail: route({
    id: 'setUserEmail', method: 'PUT', path: '/users/:id/email', access: 'admin',
    summary: "Set an account's address without the confirming mail, or null for none",
    params: UserIdParams,
    body: z.object({ email: z.email().max(254).nullable() }),
    response: AdminUser,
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

  revokeOtherDevices: route({
    id: 'revokeOtherDevices',
    method: 'POST',
    path: '/auth/devices/revoke-others',
    access: 'user',
    summary: 'Sign out everywhere except here',
    response: z.object({ revoked: z.number().int() }),
  }),
  createInvite: route({
    id: 'createInvite',
    method: 'POST',
    path: '/invites',
    access: 'admin',
    summary: 'An invitation code, good for one new account within a week',
    response: z.object({ invite: z.string(), expiresAt: Timestamp }),
  }),
  householdToken: route({
    id: 'createHouseholdToken',
    method: 'POST',
    path: '/users/:id/household-token',
    access: 'admin',
    summary:
      "A sign-in to someone's account for a home controller (Home Assistant, say), so it can follow and steer " +
      'their playback. It shows in their device list as "<device> (household)" and they can remove it. ' +
      'Asking again for the same device replaces it.',
    params: UserIdParams,
    body: z.object({ device: z.string().trim().min(1).max(60).optional().describe('Default "Home Assistant"') }).nullish(),
    response: z.object({ token: z.string() }),
  }),
  blockedAddresses: route({
    id: 'listBlockedAddresses', method: 'GET', path: '/admin/blocked', access: 'admin',
    summary: 'Addresses that are answered nothing after too many failed sign-ins, newest first',
    response: z.array(z.object({ address: z.string(), blockedAt: Timestamp, reason: z.string() })),
  }),
  blockAddress: route({
    id: 'blockAddress', method: 'POST', path: '/admin/blocked', access: 'admin',
    summary: 'Block an address by hand. Refused for the address the request comes from.',
    body: z.object({ address: z.string().trim().min(2).max(64), reason: z.string().max(200).default('') }),
    response: z.object({ address: z.string(), blockedAt: Timestamp, reason: z.string() }),
  }),
  allowedAddresses: route({
    id: 'listAllowedAddresses', method: 'GET', path: '/admin/allowed', access: 'admin',
    summary: 'Addresses that are never blocked, newest first',
    response: z.array(z.object({ address: z.string(), addedAt: Timestamp, note: z.string() })),
  }),
  allowAddress: route({
    id: 'allowAddress', method: 'POST', path: '/admin/allowed', access: 'admin',
    summary: 'Name an address that is never blocked. A block on it is lifted.',
    body: z.object({ address: z.string().trim().min(2).max(64), note: z.string().max(200).default('') }),
    response: z.object({ address: z.string(), addedAt: Timestamp, note: z.string() }),
  }),
  disallowAddress: route({
    id: 'disallowAddress', method: 'DELETE', path: '/admin/allowed/:address', access: 'admin',
    summary: 'Take an address off the never-blocked list',
    params: z.object({ address: z.string().max(64) }),
    response: Ok,
  }),
  blocking: route({
    id: 'getBlocking', method: 'GET', path: '/admin/blocking', access: 'admin',
    summary: 'Whether addresses are blocked by themselves after failed sign-ins, and after how many within how long',
    response: BlockingSettings,
  }),
  setBlocking: route({
    id: 'setBlocking', method: 'PUT', path: '/admin/blocking', access: 'admin',
    summary: 'Change the automatic blocking',
    body: BlockingSettings.partial(),
    response: BlockingSettings,
  }),
  unblockAddress: route({
    id: 'unblockAddress', method: 'DELETE', path: '/admin/blocked/:address', access: 'admin',
    summary: 'Lift the block on an address',
    params: z.object({ address: z.string().max(64) }),
    response: Ok,
  }),
  audit: route({
    id: 'listAuditEvents',
    method: 'GET',
    path: '/audit',
    access: 'admin',
    summary: 'Changes to accounts and sign-ins, newest first. For the next page pass the last `id` as `before`.',
    query: z.object({
      before: z.coerce.number().int().optional(),
      limit: z.coerce.number().int().min(1).max(500).default(100),
    }),
    response: z.array(z.object({
      id: z.number().int(),
      at: Timestamp,
      event: z.string(),
      actor: z.object({ id: z.string(), name: z.string() }).nullable(),
      target: z.string().nullable(),
      address: z.string().nullable(),
      details: z.record(z.string(), z.unknown()),
    })),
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
  renameUser: route({
    id: 'renameUser', method: 'PUT', path: '/users/:id/name', access: 'admin',
    summary: "Change an account's name",
    params: UserIdParams,
    body: z.object({ name: Username }),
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
