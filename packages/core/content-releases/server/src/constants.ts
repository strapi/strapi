import type { Core } from '@strapi/types';

export const RELEASE_MODEL_UID = 'plugin::content-releases.release';
export const RELEASE_ACTION_MODEL_UID = 'plugin::content-releases.release-action';

// How long a planned release whose schedule passed stays planned before the overdue sweep freezes
// it as failed. It keeps the scheduled run from racing the sweep, and lets a user publish a release
// the server missed (e.g. it was restarting) by hand: publishing late beats failing. Nothing checks
// the schedule when publishing by hand, on purpose.
export const OVERDUE_GRACE_PERIOD_MS = 5 * 60 * 1000;
export const OVERDUE_SWEEP_CRON_RULE = '* * * * *';

// With strict types, `satisfies` keeps the literals, so the IDs are checked. Without, the list has the
// type it has on develop.
export const ACTIONS = [
  {
    section: 'plugins',
    displayName: 'Read',
    uid: 'read',
    pluginName: 'content-releases',
  },
  {
    section: 'plugins',
    displayName: 'Create',
    uid: 'create',
    pluginName: 'content-releases',
  },
  {
    section: 'plugins',
    displayName: 'Edit',
    uid: 'update',
    pluginName: 'content-releases',
  },
  {
    section: 'plugins',
    displayName: 'Delete',
    uid: 'delete',
    pluginName: 'content-releases',
  },
  {
    section: 'plugins',
    displayName: 'Publish',
    uid: 'publish',
    pluginName: 'content-releases',
  },
  {
    section: 'plugins',
    displayName: 'Remove an entry from a release',
    uid: 'delete-action',
    pluginName: 'content-releases',
  },
  {
    section: 'plugins',
    displayName: 'Add an entry to a release',
    uid: 'create-action',
    pluginName: 'content-releases',
  },

  // Settings
  {
    uid: 'settings.read',
    section: 'settings',
    displayName: 'Read',
    category: 'content releases',
    subCategory: 'options',
    pluginName: 'content-releases',
  },

  {
    uid: 'settings.update',
    section: 'settings',
    displayName: 'Edit',
    category: 'content releases',
    subCategory: 'options',
    pluginName: 'content-releases',
  },
] satisfies Core.IsStrict extends true
  ? readonly Record<string, '' | (string & NonNullable<unknown>) | readonly unknown[]>[]
  : unknown;

// The declared permission action IDs match the registered actions.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
type ActionIds = Core.Assert<
  Core.IsStrict extends true
    ? Core.SameNames<
        Core.PermissionActionId<(typeof ACTIONS)[number]>,
        Extract<Core.RegisteredPermissionAction, `plugin::content-releases.${string}`>
      >
    : true
>;

export const ALLOWED_WEBHOOK_EVENTS = {
  RELEASES_PUBLISH: 'releases.publish',
};

/**
 * Audit Log events, transformed in audit-logs.ts and registered during bootstrap.
 *
 * RELEASE_TRIGGER is different from the releases.publish webhook.
 * The webhook has its own payload format, which is already a public contract.
 *
 * TODO: Decide whether these should eventually converge when the
 * releases.publish payload is revised: replace it with release.trigger,
 * or keep both formats permanently.
 */
export const AUDITED_EVENTS = {
  RELEASE_CREATE: 'release.create',
  RELEASE_UPDATE: 'release.update',
  RELEASE_DELETE: 'release.delete',
  RELEASE_TRIGGER: 'release.trigger',
  RELEASE_ENTRY_ADD: 'release.entry.add',
  RELEASE_ENTRY_UPDATE: 'release.entry.update',
  RELEASE_ENTRY_REMOVE: 'release.entry.remove',
  RELEASE_SETTINGS_UPDATE: 'release.settings.update',
} as const;
