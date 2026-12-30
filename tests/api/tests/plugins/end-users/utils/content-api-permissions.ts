import path from 'node:path';
import {
  runInServer,
  scaffoldContentType,
  scaffoldDependency,
  scaffoldServerScript,
  type App,
  type Server,
} from '@strapi/tests-shared';

import { createClient, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { PROFILE_UID, TEST_ORIGIN, USER_UID } from './constants';
import { createRq } from './content-api-request';
import { dataOf } from './content-api-strapi';
import {
  createSignedInUser as createSignedInUserWith,
  emptyTables,
  resetRoles,
  scaffoldEndUsersFixtures,
  setRolePermissions,
} from './end-users-fixtures';
import {
  ARTICLE_UID,
  FOLDER_UID,
  NOTE_UID,
  ORGANIZATION_UID,
  scaffoldFixtureTypes,
  TAG_UID,
} from './fixtures';
import { DEFAULT_AUTHENTICATED_PERMISSIONS, ENGINE_UIDS, type PermissionRow } from './permissions';
import { setupEndUsersApp, type SetupEndUsersAppOptions } from './setup-end-users-app';

const PERMISSIONS_SCRIPT = 'content-api-permissions';

export const SHELF_UID = 'api::shelf.shelf';
export const HOMEPAGE_UID = 'api::homepage.homepage';
export const BANNER_UID = 'api::banner.banner';
export const BOARD_UID = 'api::board.board';
export const POST_UID = 'api::post.post';
export const ROLE_UID = 'plugin::end-users.role';
export const PERMISSION_UID = 'plugin::end-users.permission';
export const SESSION_UID = 'plugin::end-users.session';

export const FRENCH = 'fr';
export const GERMAN = 'de';

/** The conditions the server script registers (`server/content-api-permissions.js`) */
export const TITLE_STARTS_OK = { name: 'api::title-starts-ok' };
export const OWN_PROFILE_NICKNAME_OK = { name: 'api::own-profile-nickname-ok' };
export const IN_MY_ORGANIZATION = { name: 'api::in-my-organization' };

/**
 * The types the permission suites add to the fixture types: `api::shelf.shelf`, without draft &
 * publish, whose `articles` link to both versions of an article (the Document Service links a type
 * without draft & publish to the draft and the published one); `api::homepage.homepage`, a single
 * type with draft & publish whose `tags` have draft & publish and whose `shelf` does not, and the
 * shelf's articles do; `api::banner.banner`, a single type with draft & publish, owned through a
 * one-way relation; `api::board.board`, a single type without draft & publish, owned the same
 * way; and `api::post.post`, localized and without draft & publish, whose `owner` is a one-way
 * relation to the end user and is not localized: the entries of the tests set it per locale
 * straight through the Document Service, which does not copy it between locales on a create.
 */
export const scaffoldPermissionTypes = (app: App) => {
  scaffoldContentType(app, {
    singularName: 'shelf',
    pluralName: 'shelves',
    displayName: 'Shelf',
    attributes: {
      name: { type: 'string' },
      articles: { type: 'relation', relation: 'oneToMany', target: ARTICLE_UID },
    },
  });
  scaffoldContentType(app, {
    kind: 'singleType',
    singularName: 'homepage',
    pluralName: 'homepages',
    displayName: 'Homepage',
    draftAndPublish: true,
    attributes: {
      title: { type: 'string' },
      tags: { type: 'relation', relation: 'oneToMany', target: TAG_UID },
      shelf: { type: 'relation', relation: 'oneToOne', target: SHELF_UID },
    },
  });
  scaffoldContentType(app, {
    kind: 'singleType',
    singularName: 'banner',
    pluralName: 'banners',
    displayName: 'Banner',
    draftAndPublish: true,
    attributes: {
      title: { type: 'string' },
      owner: { type: 'relation', relation: 'oneToOne', target: USER_UID },
    },
  });
  scaffoldContentType(app, {
    kind: 'singleType',
    singularName: 'board',
    pluralName: 'boards',
    displayName: 'Board',
    attributes: {
      title: { type: 'string' },
      owner: { type: 'relation', relation: 'oneToOne', target: USER_UID },
    },
  });
  scaffoldContentType(app, {
    singularName: 'post',
    pluralName: 'posts',
    displayName: 'Post',
    pluginOptions: { i18n: { localized: true } },
    attributes: {
      title: { type: 'string', pluginOptions: { i18n: { localized: true } } },
      owner: { type: 'relation', relation: 'oneToOne', target: USER_UID },
    },
  });
};

export interface SetupPermissionsAppOptions {
  name: string;
  /** The GraphQL plugin, for the suites that send mutations to `/graphql` */
  graphql?: boolean;
  /** Merged over the default plan: the super admin and the two locales */
  seed?: SetupEndUsersAppOptions['seed'];
  /** More files for the app, written after the types above (a controller or route of the project) */
  scaffold?: (app: App) => void;
}

/**
 * An end-users app with the fixture types and the types above, the French and German locales,
 * `explain: true` (what an end user would get in a header; a token must never get it), the
 * conditions and the whoami route of the server script, and a profile with an `organization` and
 * a `nickname`, the way a project adds them in the Content-Type Builder. It trusts `TEST_ORIGIN`,
 * what `createSignedInUser` signs up from. A `seed` replaces the default (the super admin and
 * the two locales): list them in it when the file needs them.
 */
export const setupPermissionsApp = ({
  name,
  graphql = false,
  seed,
  scaffold: scaffoldMore,
}: SetupPermissionsAppOptions): Promise<TestApp> =>
  setupEndUsersApp({
    name,
    pluginConfig: { explain: true, trustedOrigins: [TEST_ORIGIN] },
    profileAttributes: {
      organization: { type: 'relation', relation: 'oneToOne', target: ORGANIZATION_UID },
      nickname: { type: 'string' },
    },
    seed: {
      adminUsers: [SUPER_ADMIN],
      locales: [
        { code: FRENCH, name: 'French' },
        { code: GERMAN, name: 'German' },
      ],
      ...seed,
    },
    scaffold(app) {
      if (graphql) {
        scaffoldDependency(app, '@strapi/plugin-graphql');
      }

      scaffoldFixtureTypes(app);
      scaffoldPermissionTypes(app);
      scaffoldEndUsersFixtures(app);
      scaffoldServerScript(app, path.join(__dirname, 'server', `${PERMISSIONS_SCRIPT}.js`));
      scaffoldMore?.(app);
    },
  });

/** The Authenticated role: its default grants and the rows given */
export const grant = (server: Server, ...rows: unknown[]) =>
  setRolePermissions(server, 'authenticated', [
    ...DEFAULT_AUTHENTICATED_PERMISSIONS,
    ...(rows as PermissionRow[]),
  ]);

export const createRole = (
  server: Server,
  args: { name: string; permissions?: unknown[]; requireTwoFactor?: boolean }
) => runInServer<{ documentId: string }>(server, PERMISSIONS_SCRIPT, 'createRole', args);

export const defaultRole = (server: Server) =>
  runInServer<{ documentId: string }>(server, PERMISSIONS_SCRIPT, 'defaultRole');

export const applyDiff = (
  server: Server,
  roleDocumentId: string,
  diff: { create: unknown[]; update: unknown[]; delete: string[] }
) => runInServer(server, PERMISSIONS_SCRIPT, 'applyDiff', { roleDocumentId, diff });

export const findForRoles = (server: Server, roleDocumentIds: string[]) =>
  runInServer<Array<{ documentId: string; action: string }>>(
    server,
    PERMISSIONS_SCRIPT,
    'findForRoles',
    { roleDocumentIds }
  );

export const revokeSessions = (server: Server, userDocumentId: string) =>
  runInServer(server, PERMISSIONS_SCRIPT, 'revokeSessions', { userDocumentId });

export const serverOrigin = (server: Server) =>
  runInServer<string>(server, PERMISSIONS_SCRIPT, 'serverOrigin');

/** The `entry.create` events the server emitted since `clearCreated`, of one content type if given */
export const createdEvents = (server: Server, uid?: string) =>
  runInServer<Array<{ uid: string; title: string | null }>>(server, PERMISSIONS_SCRIPT, 'created', {
    uid,
  });

export const clearCreated = (server: Server) =>
  runInServer(server, PERMISSIONS_SCRIPT, 'clearCreated');

export interface WebhookDefinition {
  id: string;
  name: string;
  url: string;
  headers: Record<string, string>;
  events: string[];
  isEnabled: boolean;
}

export const addWebhook = (server: Server, webhook: WebhookDefinition) =>
  runInServer(server, PERMISSIONS_SCRIPT, 'addWebhook', { webhook });

export const removeWebhook = (server: Server, webhook: WebhookDefinition) =>
  runInServer(server, PERMISSIONS_SCRIPT, 'removeWebhook', { webhook });

/** Sets `autoReload` and the plugin's `explain` option; gives what they were */
export const setExplain = (server: Server, args: { autoReload: boolean; explain: boolean }) =>
  runInServer<{ autoReload: boolean | null; explain: boolean | null }>(
    server,
    PERMISSIONS_SCRIPT,
    'setExplain',
    args
  );

export const spyDebug = (server: Server) => runInServer(server, PERMISSIONS_SCRIPT, 'spyDebug');

export const debugCalls = (server: Server) =>
  runInServer<unknown[]>(server, PERMISSIONS_SCRIPT, 'debugCalls');

export const restoreDebug = (server: Server) =>
  runInServer(server, PERMISSIONS_SCRIPT, 'restoreDebug');

/**
 * What every permission suite starts a block from: no data, Public with nothing, Authenticated with
 * its default grants (`reset`), the Authenticated role with rows added to its defaults (`grant`),
 * and a user signed up through the API (`createSignedInUser`). The server is read when a call is
 * made, so the app can boot in `beforeAll`.
 */
export const permissionsKit = (getServer: () => Server) => {
  const rq = createRq(getServer);
  const data = dataOf(getServer);

  /** Every type these tests use, the users and their sessions too, and the custom roles after them */
  const emptyAll = async () => {
    await emptyTables(getServer(), [
      HOMEPAGE_UID,
      SHELF_UID,
      BANNER_UID,
      BOARD_UID,
      POST_UID,
      NOTE_UID,
      FOLDER_UID,
      ARTICLE_UID,
      TAG_UID,
      ORGANIZATION_UID,
      PROFILE_UID,
      ...ENGINE_UIDS,
    ]);
    await data.db.query(PERMISSION_UID).deleteMany({ where: { role: { type: 'custom' } } });
    await data.db.query(ROLE_UID).deleteMany({ where: { type: 'custom' } });
  };

  /** What every describe starts from: no data, Public with nothing, Authenticated with its defaults */
  const reset = async () => {
    await emptyAll();
    await resetRoles(getServer());
  };

  const createSignedInUser = (email: string) =>
    createSignedInUserWith(createClient(getServer()), email);

  return {
    rq,
    data,
    emptyAll,
    reset,
    createSignedInUser,
    grant: (...rows: unknown[]) => grant(getServer(), ...rows),
  };
};
