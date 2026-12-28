import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { queryDb, scaffoldContentType, stopAllServers } from '@strapi/tests-shared';

import {
  createAdminClient,
  request,
  setupApp,
  SUPER_ADMIN,
  type Client,
  type TestApp,
} from '../../../helpers';

const READ_ACTION = 'plugin::content-manager.explorer.read';

const localizedArticleModel = {
  pluginOptions: {
    i18n: {
      localized: true,
    },
  },
  attributes: {
    title: {
      type: 'string',
      pluginOptions: {
        i18n: {
          localized: true,
        },
      },
    },
  },
  displayName: 'Locale Perm Article',
  singularName: 'locale-perm-article',
  pluralName: 'locale-perm-articles',
};

const nonLocalizedArticleModel = {
  attributes: {
    title: {
      type: 'string',
    },
  },
  displayName: 'Locale Repair Article',
  singularName: 'locale-repair-article',
  pluralName: 'locale-repair-articles',
};

const LOCALIZED_CT_UID: UID.ContentType = 'api::locale-perm-article.locale-perm-article';
const REPAIR_CT_UID: UID.ContentType = 'api::locale-repair-article.locale-repair-article';

// A boot of the test app takes a few seconds: this bounds the restart the Content-Type Builder
// triggers, well under the test timeout.
const RESTART_TIMEOUT = 30_000;

const roles = {
  'locale-normalize-empty': { description: 'Role for empty locales normalization' },
  'locale-normalize-missing': { description: 'Role for missing locales normalization' },
  'locale-normalize-null': { description: 'Role for null locales preservation' },
  'locale-repair-missing': {
    description: 'Role with missing locale scope',
    permissions: [
      {
        action: READ_ACTION,
        subject: REPAIR_CT_UID,
        conditions: [],
        properties: { fields: ['title'] },
      },
    ],
  },
  'locale-repair-null': {
    description: 'Role with all-locales locale scope',
    permissions: [
      {
        action: READ_ACTION,
        subject: REPAIR_CT_UID,
        conditions: [],
        properties: { fields: ['title'], locales: null },
      },
    ],
  },
};

let ctx: TestApp;

const getRole = (code: keyof typeof roles) =>
  ctx.seeded.adminRoles.find((role) => role.code === code)!;

const getStoredReadPermission = async (roleId: Data.ID, subject: UID.ContentType) => {
  const permissions = await queryDb<Array<{ properties?: { locales?: string[] | null } }>>(
    ctx.server,
    'admin::permission',
    'findMany',
    {
      where: {
        role: { id: roleId },
        subject,
        action: READ_ACTION,
      },
    }
  );

  return permissions[0];
};

beforeAll(async () => {
  ctx = await setupApp({
    name: 'i18n-role-locale-permissions',
    scaffold(app) {
      scaffoldContentType(app, localizedArticleModel);
      scaffoldContentType(app, nonLocalizedArticleModel);
    },
    seed: {
      adminRoles: Object.entries(roles).map(([code, role]) => ({ name: code, code, ...role })),
      adminUsers: [SUPER_ADMIN],
    },
  });
});

afterAll(stopAllServers);

describe('i18n role locale permissions (api)', () => {
  describe('normalize on role save', () => {
    let rq: Client;

    beforeAll(async () => {
      rq = await createAdminClient(ctx.server, SUPER_ADMIN);
    });

    test('fills in the default locale when locales is an empty array', async () => {
      const role = getRole('locale-normalize-empty');

      const res = await rq.put(`/admin/roles/${role.id}/permissions`, {
        body: {
          permissions: [
            {
              action: READ_ACTION,
              subject: LOCALIZED_CT_UID,
              properties: { fields: ['title'], locales: [] },
              conditions: [],
            },
          ],
        },
      });

      expect(res.status).toBe(200);

      const stored = await getStoredReadPermission(role.id, LOCALIZED_CT_UID);
      expect(stored?.properties?.locales).toEqual(['en']);
    });

    test('fills in the default locale when locales is missing', async () => {
      const role = getRole('locale-normalize-missing');

      const res = await rq.put(`/admin/roles/${role.id}/permissions`, {
        body: {
          permissions: [
            {
              action: READ_ACTION,
              subject: LOCALIZED_CT_UID,
              properties: { fields: ['title'] },
              conditions: [],
            },
          ],
        },
      });

      expect(res.status).toBe(200);

      const stored = await getStoredReadPermission(role.id, LOCALIZED_CT_UID);
      expect(stored?.properties?.locales).toEqual(['en']);
    });

    test('preserves null locales (all locales access)', async () => {
      const role = getRole('locale-normalize-null');

      const res = await rq.put(`/admin/roles/${role.id}/permissions`, {
        body: {
          permissions: [
            {
              action: READ_ACTION,
              subject: LOCALIZED_CT_UID,
              properties: { fields: ['title'], locales: null },
              conditions: [],
            },
          ],
        },
      });

      expect(res.status).toBe(200);

      const stored = await getStoredReadPermission(role.id, LOCALIZED_CT_UID);
      expect(stored?.properties?.locales).toBeNull();
    });
  });

  describe('repair after enabling i18n on a content type', () => {
    let rq: Client;

    // An id of the running Strapi worker: it changes when the worker restarts
    const bootId = async (): Promise<string> =>
      (await request(ctx.server, '/api/tests/boot')).body.bootId;

    // A Content-Type Builder change makes `strapi develop` restart its worker. The new worker
    // answers once it has synced the schema, which is when the permissions are repaired.
    const waitForRestart = async (previousBootId: string) => {
      await vi.waitFor(
        async () => {
          expect(await bootId()).not.toBe(previousBootId);
        },
        { timeout: RESTART_TIMEOUT, interval: 200 }
      );
      rq = await createAdminClient(ctx.server, SUPER_ADMIN);
    };

    beforeAll(async () => {
      rq = await createAdminClient(ctx.server, SUPER_ADMIN);
    });

    test('patches missing locales and preserves null locales when i18n is enabled', async () => {
      const missingLocalesRole = getRole('locale-repair-missing');
      const nullLocalesRole = getRole('locale-repair-null');

      const previousBootId = await bootId();

      const res = await rq.put(`/content-type-builder/content-types/${REPAIR_CT_UID}`, {
        body: {
          contentType: {
            displayName: nonLocalizedArticleModel.displayName,
            singularName: nonLocalizedArticleModel.singularName,
            pluralName: nonLocalizedArticleModel.pluralName,
            draftAndPublish: false,
            pluginOptions: {
              i18n: {
                localized: true,
              },
            },
            attributes: {
              title: {
                type: 'string',
                pluginOptions: {
                  i18n: {
                    localized: true,
                  },
                },
              },
            },
          },
        },
      });

      expect(res.status).toBe(201);

      await waitForRestart(previousBootId);

      const contentType = await rq.get(`/content-type-builder/content-types/${REPAIR_CT_UID}`);
      expect(contentType.body.data.schema.pluginOptions?.i18n?.localized).toBe(true);

      const missingLocalesPermission = await getStoredReadPermission(
        missingLocalesRole.id,
        REPAIR_CT_UID
      );
      const nullLocalesPermission = await getStoredReadPermission(
        nullLocalesRole.id,
        REPAIR_CT_UID
      );

      expect(missingLocalesPermission?.properties?.locales).toEqual(['en']);
      expect(nullLocalesPermission?.properties?.locales).toBeNull();
    });
  });
});
