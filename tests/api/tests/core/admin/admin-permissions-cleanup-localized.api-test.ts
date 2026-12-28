import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { queryDb, scaffoldContentType, startServer, stopAllServers } from '@strapi/tests-shared';

import {
  createAdminClient,
  port,
  setupApp,
  SUPER_ADMIN,
  type Client,
  type TestApp,
} from '../../helpers';

/**
 * The admin boot cleanup on a localized content type. i18n reads `locales: null` as every locale,
 * so a role saved with every locale must keep those permissions after a restart. A permission whose
 * `fields` is also missing or `null` is still removed.
 */
describe('Admin permissions cleanup on a localized content type (api)', () => {
  let ctx: TestApp;
  let rq: Client;
  let roleId: Data.ID;

  const ARTICLE: UID.ContentType = 'api::cleanup-article.cleanup-article';
  const DELETE = 'plugin::content-manager.explorer.delete';
  const PUBLISH = 'plugin::content-manager.explorer.publish';
  const READ = 'plugin::content-manager.explorer.read';
  const UPDATE = 'plugin::content-manager.explorer.update';

  const findRolePermissions = () =>
    queryDb(ctx.server, 'admin::permission', 'findMany', {
      where: { role: { id: roleId }, subject: ARTICLE },
      orderBy: { id: 'asc' },
    });

  // Same app and database: the boot runs the cleanup again
  const restartServer = async () => {
    await ctx.server.stop();
    ctx.server = await startServer(ctx.app, { port, database: ctx.database });
  };

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'admin-permissions-cleanup-localized',
      scaffold(app) {
        scaffoldContentType(app, {
          singularName: 'cleanup-article',
          pluralName: 'cleanup-articles',
          displayName: 'CleanupArticle',
          draftAndPublish: true,
          pluginOptions: { i18n: { localized: true } },
          attributes: {
            title: { type: 'string', pluginOptions: { i18n: { localized: true } } },
          },
        });
      },
      seed: {
        adminRoles: [
          {
            name: 'localized-cleanup-role',
            description: 'Holds every-locale delete and publish',
          },
        ],
        adminUsers: [SUPER_ADMIN],
      },
    });

    roleId = ctx.seeded.adminRoles[0].id;
    rq = await createAdminClient(ctx.server, SUPER_ADMIN);
  });

  afterAll(stopAllServers);

  test('Every-locale permissions survive a restart, unless fields is also null', async () => {
    const res = await rq.put(`/admin/roles/${roleId}/permissions`, {
      body: {
        permissions: [
          { action: DELETE, subject: ARTICLE, properties: { locales: null }, conditions: [] },
          { action: PUBLISH, subject: ARTICLE, properties: { locales: null }, conditions: [] },
          {
            action: READ,
            subject: ARTICLE,
            properties: { fields: ['title'], locales: null },
            conditions: [],
          },
          {
            action: UPDATE,
            subject: ARTICLE,
            properties: { fields: null, locales: null },
            conditions: [],
          },
        ],
      },
    });

    expect(res.status).toBe(200);

    const kept = [
      expect.objectContaining({ action: DELETE, properties: { locales: null } }),
      expect.objectContaining({ action: PUBLISH, properties: { locales: null } }),
      expect.objectContaining({ action: READ, properties: { fields: ['title'], locales: null } }),
    ];

    expect(await findRolePermissions()).toEqual([
      ...kept,
      expect.objectContaining({ action: UPDATE, properties: { fields: null, locales: null } }),
    ]);

    await restartServer();

    expect(await findRolePermissions()).toEqual(kept);
  });
});
