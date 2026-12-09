import type { Core } from '@strapi/types';
import type eeActions from '../../../ee/server/src/config/admin-actions';

// With strict types, `satisfies` keeps the literals, so the IDs are checked. Without, the list has the
// type it has on develop.
export const actions = [
  {
    uid: 'marketplace.read',
    displayName: 'Access the marketplace',
    pluginName: 'admin',
    section: 'settings',
    category: 'plugins and marketplace',
    subCategory: 'marketplace',
  },
  {
    uid: 'webhooks.create',
    displayName: 'Create',
    pluginName: 'admin',
    section: 'settings',
    category: 'webhooks',
  },
  {
    uid: 'webhooks.read',
    displayName: 'Read',
    pluginName: 'admin',
    section: 'settings',
    category: 'webhooks',
  },
  {
    uid: 'webhooks.update',
    displayName: 'Update',
    pluginName: 'admin',
    section: 'settings',
    category: 'webhooks',
  },
  {
    uid: 'webhooks.delete',
    displayName: 'Delete',
    pluginName: 'admin',
    section: 'settings',
    category: 'webhooks',
  },
  {
    uid: 'users.create',
    displayName: 'Create (invite)',
    pluginName: 'admin',
    section: 'settings',
    category: 'users and roles',
    subCategory: 'users',
  },
  {
    uid: 'users.read',
    displayName: 'Read',
    pluginName: 'admin',
    section: 'settings',
    category: 'users and roles',
    subCategory: 'users',
    aliases: [
      {
        actionId: 'plugin::content-manager.explorer.read',
        subjects: ['admin::user'],
      },
    ],
  },
  {
    uid: 'users.update',
    displayName: 'Update',
    pluginName: 'admin',
    section: 'settings',
    category: 'users and roles',
    subCategory: 'users',
  },
  {
    uid: 'users.delete',
    displayName: 'Delete',
    pluginName: 'admin',
    section: 'settings',
    category: 'users and roles',
    subCategory: 'users',
  },
  {
    uid: 'roles.create',
    displayName: 'Create',
    pluginName: 'admin',
    section: 'settings',
    category: 'users and roles',
    subCategory: 'roles',
  },
  {
    uid: 'roles.read',
    displayName: 'Read',
    pluginName: 'admin',
    section: 'settings',
    category: 'users and roles',
    subCategory: 'roles',
    aliases: [
      {
        actionId: 'plugin::content-manager.explorer.read',
        subjects: ['admin::role'],
      },
    ],
  },
  {
    uid: 'roles.update',
    displayName: 'Update',
    pluginName: 'admin',
    section: 'settings',
    category: 'users and roles',
    subCategory: 'roles',
  },
  {
    uid: 'roles.delete',
    displayName: 'Delete',
    pluginName: 'admin',
    section: 'settings',
    category: 'users and roles',
    subCategory: 'roles',
  },
  {
    uid: 'api-tokens.access',
    displayName: 'Access the API tokens settings page',
    pluginName: 'admin',
    section: 'settings',
    category: 'api tokens',
    subCategory: 'api Tokens',
  },
  {
    uid: 'admin-tokens.access',
    displayName: 'Access the Admin tokens settings page',
    pluginName: 'admin',
    section: 'settings',
    category: 'admin tokens',
    subCategory: 'admin tokens',
  },
  {
    uid: 'admin-tokens.create',
    displayName: 'Create (generate)',
    pluginName: 'admin',
    section: 'settings',
    category: 'admin tokens',
    subCategory: 'general',
  },
  {
    uid: 'admin-tokens.read',
    displayName: 'Read',
    pluginName: 'admin',
    section: 'settings',
    category: 'admin tokens',
    subCategory: 'general',
  },
  {
    uid: 'admin-tokens.update',
    displayName: 'Update',
    pluginName: 'admin',
    section: 'settings',
    category: 'admin tokens',
    subCategory: 'general',
  },
  {
    uid: 'admin-tokens.regenerate',
    displayName: 'Regenerate',
    pluginName: 'admin',
    section: 'settings',
    category: 'admin tokens',
    subCategory: 'general',
  },
  {
    uid: 'admin-tokens.delete',
    displayName: 'Delete (revoke)',
    pluginName: 'admin',
    section: 'settings',
    category: 'admin tokens',
    subCategory: 'general',
  },
  {
    uid: 'api-tokens.create',
    displayName: 'Create (generate)',
    pluginName: 'admin',
    section: 'settings',
    category: 'api tokens',
    subCategory: 'general',
  },
  {
    uid: 'api-tokens.read',
    displayName: 'Read',
    pluginName: 'admin',
    section: 'settings',
    category: 'api tokens',
    subCategory: 'general',
  },
  {
    uid: 'api-tokens.update',
    displayName: 'Update',
    pluginName: 'admin',
    section: 'settings',
    category: 'api tokens',
    subCategory: 'general',
  },
  {
    uid: 'api-tokens.regenerate',
    displayName: 'Regenerate',
    pluginName: 'admin',
    section: 'settings',
    category: 'api tokens',
    subCategory: 'general',
  },
  {
    uid: 'api-tokens.delete',
    displayName: 'Delete (revoke)',
    pluginName: 'admin',
    section: 'settings',
    category: 'api tokens',
    subCategory: 'general',
  },
  {
    uid: 'project-settings.update',
    displayName: 'Update the project level settings',
    pluginName: 'admin',
    section: 'settings',
    category: 'project',
  },
  {
    uid: 'project-settings.read',
    displayName: 'Read the project level settings',
    pluginName: 'admin',
    section: 'settings',
    category: 'project',
  },
  {
    uid: 'debug-dump.read',
    displayName: 'Generate a support debug dump',
    pluginName: 'admin',
    section: 'settings',
    category: 'debug and support',
  },
  {
    uid: 'transfer.tokens.access',
    displayName: 'Access the transfer tokens settings page',
    pluginName: 'admin',
    section: 'settings',
    category: 'transfer tokens',
    subCategory: 'transfer tokens',
  },
  {
    uid: 'transfer.tokens.create',
    displayName: 'Create (generate)',
    pluginName: 'admin',
    section: 'settings',
    category: 'transfer tokens',
    subCategory: 'general',
  },
  {
    uid: 'transfer.tokens.read',
    displayName: 'Read',
    pluginName: 'admin',
    section: 'settings',
    category: 'transfer tokens',
    subCategory: 'general',
  },
  {
    uid: 'transfer.tokens.update',
    displayName: 'Update',
    pluginName: 'admin',
    section: 'settings',
    category: 'transfer tokens',
    subCategory: 'general',
  },
  {
    uid: 'transfer.tokens.regenerate',
    displayName: 'Regenerate',
    pluginName: 'admin',
    section: 'settings',
    category: 'transfer tokens',
    subCategory: 'general',
  },
  {
    uid: 'transfer.tokens.delete',
    displayName: 'Delete (revoke)',
    pluginName: 'admin',
    section: 'settings',
    category: 'transfer tokens',
    subCategory: 'general',
  },
] satisfies Core.IsStrict extends true
  ? readonly Record<string, '' | (string & NonNullable<unknown>) | readonly unknown[]>[]
  : unknown;

// The declared permission action IDs match the registered actions: this list and the EE lists,
// registered when their feature is enabled. Review workflows declares its own
// `admin::review-workflows.*` IDs.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
type ActionIds = Core.Assert<
  Core.IsStrict extends true
    ? Core.SameNames<
        Core.PermissionActionId<
          (typeof actions)[number] | (typeof eeActions)[keyof typeof eeActions][number]
        >,
        Exclude<
          Extract<Core.RegisteredPermissionAction, `admin::${string}`>,
          `admin::review-workflows.${string}`
        >
      >
    : true
>;

export default {
  actions,
};
