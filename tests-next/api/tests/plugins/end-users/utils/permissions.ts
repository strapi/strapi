/**
 * Permission rows as the end-users role service stores them, and the helpers the permission suites
 * build them with. Copied from the plugin (`server/src/utils/default-permissions.ts`), which
 * exports no path to it: when the defaults change there, change them here too.
 */

export const IS_OWNER = 'plugin::end-users.is-owner';
export const IS_SELF = 'plugin::end-users.is-self';

/** The tables Better Auth keeps for the end user, the user last: what a sign-up leaves behind */
export const ENGINE_UIDS = [
  'plugin::end-users.session',
  'plugin::end-users.account',
  'plugin::end-users.verification',
  'plugin::end-users.two-factor',
  'plugin::end-users.user',
  'plugin::end-users.rate-limit',
  'plugin::end-users.lockout-counter',
];

/** A permission row as a test gives it to `setRolePermissions` */
export interface PermissionRow {
  action: string;
  subject?: string | null;
  properties?: Record<string, unknown>;
  conditions?: Array<{ name: string; params?: Record<string, unknown> }>;
}

/** A row with the properties and conditions a test gives it, none by default */
export const row = (
  action: string,
  subject: string | null = null,
  properties: Record<string, unknown> = {},
  conditions: NonNullable<PermissionRow['conditions']> = []
) => ({ action, subject, properties, conditions });

/** An unconditioned row, with the properties (fields, populateDepth) it lists */
export const unconditioned = (
  action: string,
  subject: string | null = null,
  properties: Record<string, unknown> = {}
) => row(action, subject, properties);

/** A row held under `is-owner`, on the relation `field` */
export const owned = (
  action: string,
  subject: string | null,
  field: string,
  properties: Record<string, unknown> = {}
) => row(action, subject, properties, [{ name: IS_OWNER, params: { field } }]);

const PROFILE = 'plugin::end-users.profile';

const routeRow = (action: string) => row(action);

const ownProfileRow = (action: string) =>
  row(`${PROFILE}.${action}`, PROFILE, {}, [{ name: IS_OWNER, params: { field: 'user' } }]);

/** What the Authenticated role may do when it is created: the `me` routes and its own profile */
export const DEFAULT_AUTHENTICATED_PERMISSIONS: readonly PermissionRow[] = [
  routeRow('plugin::end-users.me.find'),
  routeRow('plugin::end-users.me.findProfile'),
  routeRow('plugin::end-users.me.updateProfile'),
  ownProfileRow('find'),
  ownProfileRow('findOne'),
  ownProfileRow('update'),
];
