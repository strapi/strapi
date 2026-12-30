import path from 'node:path';

import type { UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import {
  databaseFromEnv,
  generateApp,
  queryDb,
  resetDatabase,
  runInServer,
  scaffoldContentType,
  scaffoldServerScript,
  startServer,
  stopAllServers,
  type Server,
} from '@strapi/tests-shared';

import { port, worker } from '../../helpers';

const CREATE = 'plugin::content-manager.explorer.create';
const READ = 'plugin::content-manager.explorer.read';
const UPDATE = 'plugin::content-manager.explorer.update';
const DELETE = 'plugin::content-manager.explorer.delete';
const PUBLISH = 'plugin::content-manager.explorer.publish';
const ARTICLE: UID.ContentType = 'api::default-role-article.default-role-article';

const SCRIPT = 'admin-default-roles-localized';

type StoredPermission = { action: string; properties: { locales?: unknown } };

describe('Default roles seeded at first boot, with a localized draft & publish content type', () => {
  let server: Server;
  let defaultLocale: string;

  const findRolePermissions = (code: string) =>
    queryDb<StoredPermission[]>(server, 'admin::permission', 'findMany', {
      where: { subject: ARTICLE, role: { code } },
      orderBy: { id: 'asc' },
    });

  beforeAll(async () => {
    // The server's boot is the first one on this database: a seed would load Strapi before it
    const database = databaseFromEnv();
    const app = await generateApp({ name: `api-admin-default-roles-localized-${worker}` });
    await resetDatabase(app, database);

    scaffoldContentType(app, {
      singularName: 'default-role-article',
      pluralName: 'default-role-articles',
      displayName: 'DefaultRoleArticle',
      draftAndPublish: true,
      pluginOptions: { i18n: { localized: true } },
      attributes: {
        title: { type: 'string', pluginOptions: { i18n: { localized: true } } },
      },
    });
    scaffoldServerScript(app, path.join(__dirname, 'server/admin-default-roles-localized.js'));

    server = await startServer(app, { port, database });
    defaultLocale = await runInServer<string>(server, SCRIPT, 'getDefaultLocale');
  });

  afterAll(stopAllServers);

  test('The first boot removes none of the permissions it seeded', async () => {
    const warnings = await runInServer<string[]>(server, SCRIPT, 'warnings');

    expect(warnings.filter((message) => message.includes('stored admin permission'))).toEqual([]);
  });

  test('The Editor gets every content-manager action on the default locale', async () => {
    const permissions = await findRolePermissions('strapi-editor');

    expect(permissions.map(({ action }) => action)).toEqual([
      CREATE,
      READ,
      UPDATE,
      DELETE,
      PUBLISH,
    ]);
    permissions.forEach(({ properties }) => {
      expect(properties.locales).toEqual([defaultLocale]);
    });
  });

  test('The Author gets every content-manager action but publish on the default locale', async () => {
    const permissions = await findRolePermissions('strapi-author');

    expect(permissions.map(({ action }) => action)).toEqual([CREATE, READ, UPDATE, DELETE]);
    permissions.forEach(({ properties }) => {
      expect(properties.locales).toEqual([defaultLocale]);
    });
  });
});
