import type { Permission as StrapiPermission } from '@strapi/admin/strapi-admin';

export const PLUGIN_ID = 'content-releases';

export const HOOKS = {
  /** Gets `{ options }`, empty: plugins add ways to group the entries of a release */
  INJECT_RELEASE_GROUP_BY_OPTIONS:
    'ContentReleases/pages/ReleaseDetails/unstable_inject-group-by-options',
  /** Gets `{ releases, groups }`: the releases offered by "Add to release", in one group */
  GROUP_RELEASES_IN_SELECT: 'ContentReleases/components/ReleaseSelect/unstable_group-releases',
  /** Gets `{ displayedHeaders }`, copies of the releases list headers */
  INJECT_COLUMN_IN_RELEASES_TABLE: 'ContentReleases/pages/Releases/unstable_inject-column-in-table',
  /** Gets `{ displayedHeaders }`, copies of the entries table headers of a release */
  INJECT_COLUMN_IN_RELEASE_DETAILS_TABLE:
    'ContentReleases/pages/ReleaseDetails/unstable_inject-column-in-table',
  /** Gets `{ displayedFilters }`, empty: plugins add toolbar filters */
  INJECT_IN_RELEASES_FILTERS: 'ContentReleases/pages/Releases/unstable_inject-in-filters',
} as const;

export const PERMISSIONS = {
  main: [
    {
      action: 'plugin::content-releases.read',
      subject: null,
      id: '',
      actionParameters: {},
      properties: {},
      conditions: [],
    },
  ],
  create: [
    {
      action: 'plugin::content-releases.create',
      subject: null,
      id: '',
      actionParameters: {},
      properties: {},
      conditions: [],
    },
  ],
  update: [
    {
      action: 'plugin::content-releases.update',
      subject: null,
      id: '',
      actionParameters: {},
      properties: {},
      conditions: [],
    },
  ],
  delete: [
    {
      action: 'plugin::content-releases.delete',
      subject: null,
      id: '',
      actionParameters: {},
      properties: {},
      conditions: [],
    },
  ],
  createAction: [
    {
      action: 'plugin::content-releases.create-action',
      subject: null,
      id: '',
      actionParameters: {},
      properties: {},
      conditions: [],
    },
  ],
  deleteAction: [
    {
      action: 'plugin::content-releases.delete-action',
      subject: null,
      id: '',
      actionParameters: {},
      properties: {},
      conditions: [],
    },
  ],
  publish: [
    {
      action: 'plugin::content-releases.publish',
      subject: null,
      id: '',
      actionParameters: {},
      properties: {},
      conditions: [],
    },
  ],
} satisfies Record<string, StrapiPermission[]>;

export const PERMISSIONS_SETTINGS = {
  read: [
    {
      action: 'plugin::content-releases.settings.read',
      subject: null,
      id: '',
      actionParameters: {},
      properties: {},
      conditions: [],
    },
  ],
  update: [
    {
      action: 'plugin::content-releases.settings.update',
      subject: null,
      id: '',
      actionParameters: {},
      properties: {},
      conditions: [],
    },
  ],
} satisfies Record<string, StrapiPermission[]>;
