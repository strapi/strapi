import path from 'node:path';

import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import {
  queryDb,
  runInServer,
  scaffoldConfig,
  scaffoldContentType,
  scaffoldServerScript,
  seed,
  stopAllServers,
} from '@strapi/tests-shared';

import {
  createAdminClient,
  createClient,
  setupApp,
  SUPER_ADMIN,
  type Client,
  type Method,
  type Response,
  type TestApp,
} from '../../helpers';

type PermissionPayload = {
  action: string;
  subject: UID.ContentType | null;
  properties: Record<string, unknown>;
  conditions: string[];
};

type StoredPermission = PermissionPayload & { id: Data.ID };

type Rq = (options: {
  url: string;
  method: Method;
  body?: unknown;
}) => Promise<{ statusCode: number; body: Response['body'] }>;

// `{ url, method, body }` in, `{ statusCode, body }` out
const asRq =
  (client: Client): Rq =>
  async ({ url, method, body }) => {
    const res = await client.request(url, { method, body });

    return { statusCode: res.status, body: res.body };
  };

/**
 * The permission ceiling on a localized content type. On a localized subject, i18n enforces a
 * held permission with no `locales` key as no locale (`locale $in []`), so it cannot be used to
 * grant `locales: null` (every locale) or any locale, on a role or on an admin token. The same
 * holds for a super admin's admin token. Admin tokens also follow the per-permission rule on
 * locales: a field and a locale must be held together.
 */
describe('Permission ceiling on a localized content type (api)', () => {
  let ctx: TestApp;
  let rqRequester: Rq;

  const READ = 'plugin::content-manager.explorer.read';
  const ARTICLE: UID.ContentType = 'api::ceiling-article.ceiling-article';
  const REQUESTER_EMAIL = 'localized-ceiling-requester@test.com';
  const PASSWORD = 'Password123';

  let requesterRole: { id: Data.ID };
  let targetRole: { id: Data.ID };

  // The admin role service, without the role controller's i18n hook and permission ceiling
  const utils = {
    assignPermissionsToRole: (roleId: Data.ID, permissions: PermissionPayload[]) =>
      runInServer(ctx.server, 'permission-ceiling-localized', 'assignPermissions', {
        roleId,
        permissions,
      }),
  };

  const updateTargetRolePermissions = (permissions: object[]) =>
    rqRequester({
      url: `/admin/roles/${targetRole.id}/permissions`,
      method: 'PUT',
      body: { permissions },
    });

  const findTargetRolePermissions = () =>
    queryDb<StoredPermission[]>(ctx.server, 'admin::permission', 'findMany', {
      where: { role: { id: targetRole.id } },
      orderBy: { id: 'asc' },
    });

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'permission-ceiling-localized',
      scaffold(app) {
        scaffoldContentType(app, {
          singularName: 'ceiling-article',
          pluralName: 'ceiling-articles',
          displayName: 'CeilingArticle',
          draftAndPublish: false,
          pluginOptions: { i18n: { localized: true } },
          attributes: {
            title: { type: 'string', pluginOptions: { i18n: { localized: true } } },
            body: { type: 'string', pluginOptions: { i18n: { localized: true } } },
          },
        });
        scaffoldConfig(app, 'admin', { secrets: { encryptionKey: 'test-encryption-key' } });
        scaffoldServerScript(app, path.join(__dirname, 'server/permission-ceiling-localized.js'));
      },
      seed: {
        adminRoles: [
          {
            name: 'localized-ceiling-requester',
            code: 'localized-ceiling-requester',
            description: 'Holds Article read on title with no locales key',
            // The seeder skips i18n's hook, like `assignPermissionsToRole`, so the row is stored
            // with no `locales` key
            permissions: [
              { action: 'admin::roles.read', subject: null, conditions: [], properties: {} },
              { action: 'admin::roles.update', subject: null, conditions: [], properties: {} },
              {
                action: 'admin::admin-tokens.create',
                subject: null,
                conditions: [],
                properties: {},
              },
              { action: 'admin::admin-tokens.read', subject: null, conditions: [], properties: {} },
              { action: READ, subject: ARTICLE, conditions: [], properties: { fields: ['title'] } },
            ],
          },
          {
            name: 'localized-ceiling-target',
            code: 'localized-ceiling-target',
            description: 'Role edited by the requester',
            permissions: [
              {
                action: READ,
                subject: ARTICLE,
                conditions: [],
                properties: { fields: ['title'], locales: ['en'] },
              },
            ],
          },
        ],
        adminUsers: [
          SUPER_ADMIN,
          {
            email: REQUESTER_EMAIL,
            firstname: 'Localized',
            lastname: 'Requester',
            password: PASSWORD,
            roles: ['localized-ceiling-requester'],
          },
        ],
      },
    });

    [requesterRole, targetRole] = ctx.seeded.adminRoles;

    rqRequester = asRq(
      await createAdminClient(ctx.server, { email: REQUESTER_EMAIL, password: PASSWORD })
    );
  });

  afterAll(stopAllServers);

  test('The requester holds Article read with no locales key', async () => {
    const rows = await queryDb<StoredPermission[]>(ctx.server, 'admin::permission', 'findMany', {
      where: { role: { id: requesterRole.id }, action: READ, subject: ARTICLE },
    });

    expect(rows).toHaveLength(1);
    expect(rows[0].properties).toEqual({ fields: ['title'] });
  });

  describe('PUT /admin/roles/:id/permissions', () => {
    test.each([
      ['every locale', null],
      ['a locale', ['fr']],
    ])('Cannot grant %s from a held permission with no locales key', async (_, locales) => {
      const before = await findTargetRolePermissions();

      const res = await updateTargetRolePermissions([
        {
          action: READ,
          subject: ARTICLE,
          properties: { fields: ['title'], locales },
          conditions: [],
        },
      ]);

      expect(res.statusCode).toBe(403);
      expect(res.body.error.message).toBe('You cannot grant permissions you do not hold yourself');
      expect(await findTargetRolePermissions()).toEqual(before);
    });

    // Default roles created when a localized content type exists at first boot store their rows
    // with no `locales` key. A row with no or empty `locales` grants no locale, and the role editor
    // shows it with the default locale ticked.
    describe.each([
      ['no locales key', {}],
      ['empty locales', { locales: [] }],
    ])('A role row stored with %s', (_, storedLocales) => {
      const CREATE = 'plugin::content-manager.explorer.create';
      const createTitle = (
        locales?: string[] | null,
        { fields = ['title'], conditions = ['admin::is-creator'] } = {}
      ) => ({
        action: CREATE,
        subject: ARTICLE,
        properties: locales === undefined ? { fields, ...storedLocales } : { fields, locales },
        conditions,
      });

      // The requester holds no create permission on the content type
      const seedTargetRole = (fields = ['title']) =>
        utils.assignPermissionsToRole(targetRole.id, [
          {
            action: READ,
            subject: ARTICLE,
            conditions: [],
            properties: { fields: ['title'], locales: ['en'] },
          },
          createTitle(undefined, { fields }),
        ]);

      beforeEach(async () => {
        await seedTargetRole();
      });

      // What the role editor sends back: the role's rows without their ids and dates
      const getTargetRolePermissionsAsSent = async (): Promise<PermissionPayload[]> => {
        const res = await rqRequester({
          url: `/admin/roles/${targetRole.id}/permissions`,
          method: 'GET',
        });

        expect(res.statusCode).toBe(200);

        return res.body.data.map(
          ({ action, subject, properties, conditions }: PermissionPayload) => ({
            action,
            subject,
            properties,
            conditions,
          })
        );
      };

      const findTargetCreateRow = async () =>
        (await findTargetRolePermissions()).find((row) => row.action === CREATE);

      test('Can be saved unchanged, and keeps its stored locales', async () => {
        expect((await findTargetCreateRow())?.properties).toEqual({
          fields: ['title'],
          ...storedLocales,
        });

        const before = await findTargetRolePermissions();

        const res = await updateTargetRolePermissions(await getTargetRolePermissionsAsSent());

        expect(res.statusCode).toBe(200);
        expect(await findTargetRolePermissions()).toEqual(before);
      });

      test('Can be saved with the default locale, and keeps its stored locales', async () => {
        const sent = (await getTargetRolePermissionsAsSent()).map((permission) =>
          permission.action === CREATE ? createTitle(['en']) : permission
        );

        const res = await updateTargetRolePermissions(sent);

        expect(res.statusCode).toBe(200);
        expect((await findTargetCreateRow())?.properties).toEqual({
          fields: ['title'],
          ...storedLocales,
        });
      });

      // The role editor drops a field it has nothing to show for, such as an empty component
      test('Can be saved with fewer fields and the default locale, and keeps its stored locales', async () => {
        await seedTargetRole(['title', 'body']);

        const res = await updateTargetRolePermissions([createTitle(['en'])]);

        expect(res.statusCode).toBe(200);
        expect((await findTargetCreateRow())?.properties).toEqual({
          fields: ['title'],
          ...storedLocales,
        });
      });

      test('Is stored with the default locale when the requester holds it', async () => {
        const requesterPermissions = await queryDb<StoredPermission[]>(
          ctx.server,
          'admin::permission',
          'findMany',
          { where: { role: { id: requesterRole.id } } }
        );
        const toPayload = ({ action, subject, properties, conditions }: PermissionPayload) => ({
          action,
          subject,
          properties,
          conditions,
        });

        await utils.assignPermissionsToRole(requesterRole.id, [
          ...requesterPermissions.map(toPayload),
          { action: CREATE, subject: ARTICLE, properties: { locales: ['en'] }, conditions: [] },
        ]);

        try {
          const res = await updateTargetRolePermissions(await getTargetRolePermissionsAsSent());

          expect(res.statusCode).toBe(200);
          expect((await findTargetCreateRow())?.properties).toEqual({
            fields: ['title'],
            locales: ['en'],
          });
        } finally {
          await utils.assignPermissionsToRole(
            requesterRole.id,
            requesterPermissions.map(toPayload)
          );
        }
      });

      test.each([
        ['another locale', createTitle(['fr'])],
        ['every locale', createTitle(null)],
        ['an added field', createTitle(['en'], { fields: ['title', 'body'] })],
        ['a dropped condition', createTitle(['en'], { conditions: [] })],
      ])('Cannot be saved with %s', async (__, requested) => {
        const sent = (await getTargetRolePermissionsAsSent()).map((permission) =>
          permission.action === CREATE ? requested : permission
        );
        const before = await findTargetRolePermissions();

        const res = await updateTargetRolePermissions(sent);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.details.permissions).toEqual([requested]);
        expect(await findTargetRolePermissions()).toEqual(before);
      });
    });
  });

  describe('POST /admin/admin-tokens', () => {
    test('Cannot create a token for every locale from a held permission with no locales key', async () => {
      const res = await rqRequester({
        url: '/admin/admin-tokens',
        method: 'POST',
        body: {
          name: 'localized-ceiling-token',
          description: '',
          adminPermissions: [
            { action: READ, subject: ARTICLE, properties: { fields: ['title'], locales: null } },
          ],
        },
      });

      expect(res.statusCode).toBe(400);
      expect(res.body.error.message).toContain(
        'locales are required due to owner locale restrictions'
      );

      const tokens = await queryDb<unknown[]>(ctx.server, 'admin::api-token', 'findMany', {
        where: { kind: 'admin', name: 'localized-ceiling-token' },
      });
      expect(tokens).toHaveLength(0);
    });
  });

  describe('Admin token of a super admin', () => {
    let tokenId: Data.ID;
    let rqToken: Rq;

    beforeAll(async () => {
      const rqSuperAdmin = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));

      // A token stored with no `locales` key reads no locale, even for a super admin owner
      const res = await rqSuperAdmin({
        url: '/admin/admin-tokens',
        method: 'POST',
        body: {
          name: 'localized-ceiling-super-admin-token',
          adminPermissions: [
            { action: 'admin::roles.read', subject: null, properties: {}, conditions: [] },
            { action: 'admin::roles.update', subject: null, properties: {}, conditions: [] },
            { action: READ, subject: ARTICLE, properties: { fields: ['title'] }, conditions: [] },
          ],
        },
      });

      expect(res.statusCode).toBe(201);
      tokenId = res.body.data.id;
      rqToken = asRq(createClient(ctx.server, { token: res.body.data.accessKey }));
    });

    afterAll(async () => {
      await queryDb(ctx.server, 'admin::api-token', 'delete', { where: { id: tokenId } });
    });

    test.each([
      ['every locale', null],
      ['a locale', ['fr']],
    ])('Cannot grant %s from a token permission with no locales key', async (_, locales) => {
      const before = await findTargetRolePermissions();

      const res = await rqToken({
        url: `/admin/roles/${targetRole.id}/permissions`,
        method: 'PUT',
        body: {
          permissions: [
            {
              action: READ,
              subject: ARTICLE,
              properties: { fields: ['title'], locales },
              conditions: [],
            },
          ],
        },
      });

      expect(res.statusCode).toBe(403);
      expect(await findTargetRolePermissions()).toEqual(before);
    });
  });

  describe('Admin token fields and locales held together', () => {
    const NOT_HELD_TOGETHER = 'fields, locales and conditions are not held together';
    const OWNER_EMAIL = 'localized-ceiling-token-owner@test.com';

    let rqOwner: Rq;

    const read = (properties: Record<string, unknown>, conditions: string[] = []) => ({
      action: READ,
      subject: ARTICLE,
      properties,
      conditions,
    });

    const createToken = (name: string, adminPermissions: unknown[]) =>
      rqOwner({ url: '/admin/admin-tokens', method: 'POST', body: { name, adminPermissions } });

    beforeAll(async () => {
      await seed(ctx.server, {
        adminRoles: [
          {
            name: 'localized-ceiling-token-owner',
            code: 'localized-ceiling-token-owner',
            description: 'Holds Article permissions split across fields, locales and conditions',
            permissions: [
              {
                action: 'admin::admin-tokens.create',
                subject: null,
                conditions: [],
                properties: {},
              },
              { action: 'admin::admin-tokens.read', subject: null, conditions: [], properties: {} },
              {
                action: 'admin::admin-tokens.update',
                subject: null,
                conditions: [],
                properties: {},
              },
              read({ fields: ['title'], locales: ['en'] }),
              read({ fields: ['body'], locales: ['fr'] }, ['admin::is-creator']),
            ],
          },
        ],
        adminUsers: [
          {
            email: OWNER_EMAIL,
            firstname: 'Localized',
            lastname: 'Owner',
            password: PASSWORD,
            roles: ['localized-ceiling-token-owner'],
          },
        ],
      });

      rqOwner = asRq(
        await createAdminClient(ctx.server, { email: OWNER_EMAIL, password: PASSWORD })
      );
    });

    test('A field on a locale only another permission holds → 400', async () => {
      const res = await createToken('localized-token-title-fr', [
        read({ fields: ['title'], locales: ['fr'] }),
      ]);

      expect(res.statusCode).toBe(400);
      expect(res.body.error.message).toContain(NOT_HELD_TOGETHER);
    });

    test('Fields held by different permissions on one locale → 400', async () => {
      const res = await createToken('localized-token-both-en', [
        read({ fields: ['title', 'body'], locales: ['en'] }),
      ]);

      expect(res.statusCode).toBe(400);
      expect(res.body.error.message).toContain(NOT_HELD_TOGETHER);
    });

    test('Omitted locales → 201, stored as no locale', async () => {
      const res = await createToken('localized-token-no-locales', [read({ fields: ['title'] })]);

      expect(res.statusCode).toBe(201);
      expect(res.body.data.adminPermissions[0].properties).toEqual({ fields: ['title'] });
    });

    test('A permission held under a condition → 201 with the condition inherited', async () => {
      const res = await createToken('localized-token-body-fr', [
        read({ fields: ['body'], locales: ['fr'] }),
      ]);

      expect(res.statusCode).toBe(201);
      expect(res.body.data.adminPermissions).toMatchObject([
        read({ fields: ['body'], locales: ['fr'] }, ['admin::is-creator']),
      ]);
    });

    test('A permission held unconditionally → 201 with no condition', async () => {
      const res = await createToken('localized-token-title-en', [
        read({ fields: ['title'], locales: ['en'] }, ['admin::is-creator']),
      ]);

      expect(res.statusCode).toBe(201);
      expect(res.body.data.adminPermissions).toMatchObject([
        read({ fields: ['title'], locales: ['en'] }, []),
      ]);
    });

    test('Updating a token to a field on a locale only another permission holds → 400', async () => {
      const created = await createToken('localized-token-update', [
        read({ fields: ['title'], locales: ['en'] }),
      ]);
      expect(created.statusCode).toBe(201);

      const res = await rqOwner({
        url: `/admin/admin-tokens/${created.body.data.id}`,
        method: 'PUT',
        body: { adminPermissions: [read({ fields: ['title'], locales: ['fr'] })] },
      });

      expect(res.statusCode).toBe(400);
      expect(res.body.error.message).toContain(NOT_HELD_TOGETHER);
    });
  });
});
