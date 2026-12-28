import path from 'node:path';

import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import {
  queryDb,
  runInServer,
  scaffoldConfig,
  scaffoldServerScript,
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
import { formRouteIds, matchesEntity, type FormRouteIdKind } from './utils/form-route-ids';

type Rq = (options: {
  url: string;
  method: Method;
  body?: unknown;
}) => Promise<{ statusCode: number; body: Response['body'] }>;

// The old suite's request helper: `{ url, method, body }` in, `{ statusCode, body }` out.
const asRq =
  (client: Client): Rq =>
  async ({ url, method, body }) => {
    const res = await client.request(url, { method, body });
    return { statusCode: res.status, body: res.body };
  };

/** What the steps of the spaces plugin saw in the server (`server/form-extensions.js`). */
interface PluginCalls {
  afterSave: Array<{ entityId: Data.ID; values: { space: string } | null }>;
  validatedIds: Array<Data.ID | null>;
  validatedRequests: Array<{ userId: Data.ID; canUpdateRoles: boolean; canCreateUsers: boolean }>;
}

/**
 * Plugins send their own values with the role, user and API token forms, under
 * `plugins.<pluginId>`, through `admin::form-extensions`.
 */
describe('Admin form extensions (api)', () => {
  let ctx: TestApp;
  let rq: Rq;

  const prefix = 'form_extensions_test';
  // The role a user holds in another place, which the plugin keeps on save
  let keptRoleId: Data.ID;

  // The errors the validate step throws for these spaces, other than a ValidationError
  const otherErrors = ['policy-error', 'not-found-error', 'forbidden-error', 'application-error'];

  const pluginCalls = () => runInServer<PluginCalls>(ctx.server, 'form-extensions', 'calls');
  const resetCalls = (...names: Array<keyof PluginCalls>) =>
    runInServer(ctx.server, 'form-extensions', 'reset', { names });

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'admin-form-extensions',
      scaffold(app) {
        scaffoldConfig(app, 'admin', { secrets: { encryptionKey: 'test-encryption-key' } });
        scaffoldServerScript(app, path.join(__dirname, 'server/form-extensions.js'));
        scaffoldServerScript(app, path.join(__dirname, 'server/admin-user.js'));
      },
    });
    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));

    await runInServer(ctx.server, 'form-extensions', 'register', { prefix });

    keptRoleId = (await createRole({ name: `${prefix}_kept_role` })).body.data.id;
    await runInServer(ctx.server, 'form-extensions', 'setKeptRoleId', { id: keptRoleId });
  });

  beforeEach(async () => {
    await resetCalls('afterSave');
  });

  afterAll(stopAllServers);

  const createRole = (body: Record<string, unknown>) =>
    rq({ method: 'POST', url: '/admin/roles', body });

  describe('roles', () => {
    test('create and update hand the plugin values and the saved id to the plugin', async () => {
      const created = await createRole({
        name: `${prefix}_role`,
        plugins: { spaces: { space: 'france' } },
      });

      expect(created.statusCode).toBe(201);
      expect(created.body.data).not.toHaveProperty('plugins');
      expect((await pluginCalls()).afterSave).toContainEqual(
        expect.objectContaining({ entityId: created.body.data.id, values: { space: 'france' } })
      );

      const updated = await rq({
        method: 'PUT',
        url: `/admin/roles/${created.body.data.id}`,
        body: { name: `${prefix}_role_renamed`, plugins: { spaces: { space: 'spain' } } },
      });

      expect(updated.statusCode).toBe(200);
      expect(updated.body.data.name).toBe(`${prefix}_role_renamed`);
      expect((await pluginCalls()).afterSave.at(-1)).toEqual(
        expect.objectContaining({
          entityId: created.body.data.id,
          values: { space: 'spain' },
        })
      );
    });

    test('takes plugins {} and null as no values, and refuses a value that is not an object', async () => {
      const empty = await createRole({ name: `${prefix}_empty`, plugins: {} });
      const nullValue = await createRole({ name: `${prefix}_null`, plugins: null });
      const notAnObject = await createRole({ name: `${prefix}_string`, plugins: 'spaces' });

      expect(empty.statusCode).toBe(201);
      expect(nullValue.statusCode).toBe(201);
      expect(notAnObject.statusCode).toBe(400);
      expect(notAnObject.body.error.details.errors[0].path).toEqual(['plugins']);
    });

    test('core checks the role values beforeSave returns', async () => {
      const res = await createRole({
        name: `${prefix}_renamed_by_plugin`,
        plugins: { spaces: { space: 'bad-name' } },
      });

      expect(res.statusCode).toBe(400);
      expect((await pluginCalls()).afterSave).toEqual([]);
    });
  });

  describe('users', () => {
    const roleIdsOf = (user: { roles: Array<{ id: Data.ID }> }) => user.roles.map(({ id }) => id);

    test('core checks the roles beforeSave returns, so the form can send none', async () => {
      const invited = await rq({
        method: 'POST',
        url: '/admin/users',
        body: {
          firstname: 'Sofia',
          lastname: 'García',
          email: `sofia@${prefix}.test`,
          roles: [],
          plugins: { spaces: { space: 'france' } },
        },
      });

      expect(invited.statusCode).toBe(201);
      expect(roleIdsOf(invited.body.data)).toEqual([keptRoleId]);
      expect((await pluginCalls()).afterSave).toContainEqual(
        expect.objectContaining({ entityId: invited.body.data.id, values: { space: 'france' } })
      );

      const updated = await rq({
        method: 'PUT',
        url: `/admin/users/${invited.body.data.id}`,
        body: { firstname: 'Sofía', plugins: { spaces: { space: 'spain' } } },
      });

      expect(updated.statusCode).toBe(200);
      expect(updated.body.data.firstname).toBe('Sofía');

      const withoutRoles = await rq({
        method: 'PUT',
        url: `/admin/users/${invited.body.data.id}`,
        body: { roles: [], plugins: { spaces: { space: 'spain' } } },
      });

      expect(withoutRoles.statusCode).toBe(200);
      expect(roleIdsOf(withoutRoles.body.data)).toEqual([keptRoleId]);
      expect((await pluginCalls()).afterSave.at(-1)).toEqual(
        expect.objectContaining({
          entityId: invited.body.data.id,
          values: { space: 'spain' },
        })
      );
    });

    test('refuses core values from beforeSave that core would refuse', async () => {
      const invited = await rq({
        method: 'POST',
        url: '/admin/users',
        body: { firstname: 'Ana', email: `ana@${prefix}.test`, roles: [keptRoleId] },
      });
      await resetCalls('afterSave');

      const res = await rq({
        method: 'PUT',
        url: `/admin/users/${invited.body.data.id}`,
        body: { firstname: 'Renamed', plugins: { spaces: { space: 'bad-email' } } },
      });

      expect(res.statusCode).toBe(400);
      expect((await pluginCalls()).afterSave).toEqual([]);
    });

    // Same scenario as the concurrent role removals test in admin-user, which deadlocks on
    // Postgres and MySQL: plugin steps must leave core's deadlock retry working
    test('concurrent role changes survive a deadlock when a plugin has an afterSave', async () => {
      const sharedRoleId = (await createRole({ name: `${prefix}_shared_role` })).body.data.id;

      const createUser = async (name: string) => {
        const res = await rq({
          method: 'POST',
          url: '/admin/users',
          body: { firstname: name, email: `${name}@${prefix}.test`, roles: [sharedRoleId] },
        });

        expect(res.statusCode).toBe(201);
        return res.body.data.id;
      };

      const userIds = [await createUser('concurrent-a'), await createUser('concurrent-b')];

      // The plugin adds the kept role, so each user keeps one role when the shared one goes
      const setRoles = async (roles: Data.ID[]) => {
        const responses = await Promise.all(
          userIds.map((id) =>
            rq({
              method: 'PUT',
              url: `/admin/users/${id}`,
              body: { roles, plugins: { spaces: { space: 'france' } } },
            })
          )
        );

        return responses.map((res) => res.statusCode);
      };

      const forceGapInSharedRoleOrder = async () => {
        const rows = await runInServer<Array<{ id: Data.ID; order: number | string }>>(
          ctx.server,
          'admin-user',
          'roleUserRows',
          { roleId: sharedRoleId }
        );

        expect(rows).toHaveLength(2);

        await runInServer(ctx.server, 'admin-user', 'setRoleUserOrder', {
          rowId: rows[1].id,
          order: Number(rows[0].order) + 2,
        });
      };

      await forceGapInSharedRoleOrder();

      for (let attempt = 0; attempt < 8; attempt += 1) {
        expect(await setRoles([])).toEqual([200, 200]);
        expect(await setRoles([sharedRoleId])).toEqual([200, 200]);

        await forceGapInSharedRoleOrder();
      }
    });
  });

  describe('API tokens', () => {
    test('create and update hand the plugin values and the saved id to the plugin', async () => {
      const created = await rq({
        method: 'POST',
        url: '/admin/api-tokens',
        body: {
          name: `${prefix}_token`,
          type: 'read-only',
          plugins: { spaces: { space: 'france' } },
        },
      });

      expect(created.statusCode).toBe(201);
      expect((await pluginCalls()).afterSave).toContainEqual(
        expect.objectContaining({ entityId: created.body.data.id, values: { space: 'france' } })
      );

      const updated = await rq({
        method: 'PUT',
        url: `/admin/api-tokens/${created.body.data.id}`,
        body: { description: 'Updated', plugins: { spaces: { space: 'spain' } } },
      });

      expect(updated.statusCode).toBe(200);
      expect((await pluginCalls()).afterSave.at(-1)).toEqual(
        expect.objectContaining({
          entityId: created.body.data.id,
          values: { space: 'spain' },
        })
      );
    });

    test('core checks and trims the token values beforeSave returns', async () => {
      const created = await rq({
        method: 'POST',
        url: '/admin/api-tokens',
        body: { name: `${prefix}_to_pad`, type: 'read-only' },
      });

      const padded = await rq({
        method: 'PUT',
        url: `/admin/api-tokens/${created.body.data.id}`,
        body: { description: 'x', plugins: { spaces: { space: 'padded' } } },
      });

      expect(padded.statusCode).toBe(200);
      expect(padded.body.data.name).toBe(`${prefix}_padded_token`);

      const paddedCreate = await rq({
        method: 'POST',
        url: '/admin/api-tokens',
        body: {
          name: `${prefix}_will_be_padded`,
          type: 'read-only',
          plugins: { spaces: { space: 'padded-create' } },
        },
      });

      expect(paddedCreate.statusCode).toBe(201);
      expect(paddedCreate.body.data.name).toBe(`${prefix}_padded_create`);

      const badType = await rq({
        method: 'POST',
        url: '/admin/api-tokens',
        body: {
          name: `${prefix}_bad_type`,
          type: 'read-only',
          plugins: { spaces: { space: 'bad-type' } },
        },
      });

      expect(badType.statusCode).toBe(400);
    });
  });

  describe('the request plugins see', () => {
    test("a scoped admin token hands its own permissions, not its owner's", async () => {
      const role = await createRole({ name: `${prefix}_token_target` });
      const created = await rq({
        method: 'POST',
        url: '/admin/admin-tokens',
        body: {
          name: `${prefix}_scoped_admin_token`,
          adminPermissions: [
            { action: 'admin::roles.update', subject: null, conditions: [], properties: {} },
          ],
        },
      });

      expect(created.statusCode).toBe(201);

      const owner = await rq({ method: 'GET', url: '/admin/users/me' });
      const tokenRq = asRq(createClient(ctx.server, { token: created.body.data.accessKey }));
      const body = { description: 'scoped', plugins: { spaces: { space: 'france' } } };

      await resetCalls('validatedRequests');
      const asToken = await tokenRq({
        method: 'PUT',
        url: `/admin/roles/${role.body.data.id}`,
        body,
      });
      const asOwner = await rq({ method: 'PUT', url: `/admin/roles/${role.body.data.id}`, body });

      expect([asToken.statusCode, asOwner.statusCode]).toEqual([200, 200]);
      expect((await pluginCalls()).validatedRequests).toEqual([
        // The token may update roles only, although its owner, a super admin, may do anything
        { userId: owner.body.data.id, canUpdateRoles: true, canCreateUsers: false },
        { userId: owner.body.data.id, canUpdateRoles: true, canCreateUsers: true },
      ]);

      await queryDb(ctx.server, 'admin::api-token', 'deleteMany', {
        where: { name: `${prefix}_scoped_admin_token` },
      });
    });
  });

  describe('what plugins see on each form route', () => {
    const withPlugins = (body: Record<string, unknown>) => ({
      ...body,
      plugins: { spaces: { space: 'france' } },
    });

    const routes = [
      {
        name: 'role',
        path: (id: string) => `/admin/roles/${encodeURIComponent(id)}`,
        create: () => createRole({ name: `${prefix}_matrix_role` }),
        body: { description: 'matrix' },
      },
      {
        name: 'user',
        path: (id: string) => `/admin/users/${encodeURIComponent(id)}`,
        create: () =>
          rq({
            method: 'POST',
            url: '/admin/users',
            body: { firstname: 'Matrix', email: `matrix@${prefix}.test`, roles: [keptRoleId] },
          }),
        body: { firstname: 'Matrix' },
      },
      {
        name: 'token',
        path: (id: string) => `/admin/api-tokens/${encodeURIComponent(id)}`,
        create: () =>
          rq({
            method: 'POST',
            url: '/admin/api-tokens',
            body: { name: `${prefix}_matrix_token`, type: 'read-only' },
          }),
        body: { description: 'matrix' },
      },
    ];

    test.each(routes)('$name update: plugins only see the id core matched', async (route) => {
      const targetId = (await route.create()).body.data.id;

      for (const [kind, id] of Object.entries(formRouteIds(targetId)) as [
        FormRouteIdKind,
        string,
      ][]) {
        await resetCalls('validatedIds', 'afterSave');

        const res = await rq({ method: 'PUT', url: route.path(id), body: withPlugins(route.body) });
        const matched = matchesEntity(kind);
        const calls = await pluginCalls();

        expect({ kind, status: res.statusCode }).toEqual({ kind, status: matched ? 200 : 404 });

        if (matched) {
          expect(calls.validatedIds).toContainEqual(targetId);
          expect(calls.afterSave).toContainEqual(expect.objectContaining({ entityId: targetId }));
        } else {
          expect(calls.validatedIds).toEqual([]);
          expect(calls.afterSave).toEqual([]);
        }
      }

      await resetCalls('validatedIds');
      const array = await rq({ method: 'PUT', url: route.path(`${targetId}`), body: [] });

      expect(array.statusCode).toBe(400);
      expect((await pluginCalls()).validatedIds).toEqual([]);
    });

    test.each(['/admin/roles', '/admin/users', '/admin/api-tokens'])(
      'POST %s with a body that is not an object runs no plugin step',
      async (url) => {
        await resetCalls('validatedIds');

        const res = await rq({ method: 'POST', url, body: [] });

        expect(res.statusCode).toBe(400);
        expect((await pluginCalls()).validatedIds).toEqual([]);
      }
    );

    test('the Super Admin role runs no plugin step', async () => {
      const superAdminRole = await queryDb<{ id: Data.ID }>(ctx.server, 'admin::role', 'findOne', {
        where: { code: 'strapi-super-admin' },
      });
      await resetCalls('validatedIds');

      const res = await rq({
        method: 'PUT',
        url: `/admin/roles/${superAdminRole.id}`,
        body: withPlugins({ description: 'x' }),
      });

      expect(res.statusCode).toBe(400);
      expect((await pluginCalls()).validatedIds).toEqual([]);
    });
  });

  describe('every form route', () => {
    const target: { roleId: Data.ID; userId: Data.ID; tokenId: Data.ID } = {
      roleId: 0,
      userId: 0,
      tokenId: 0,
    };
    let count = 0;
    const unique = () => {
      count += 1;
      return `${prefix}_route_${count}`;
    };

    type Body = Record<string, unknown>;

    const exists = async (uid: UID.Schema, where: Body) =>
      (await queryDb(ctx.server, uid, 'findOne', { where })) !== null;

    const routes: Array<{
      name: string;
      method: 'POST' | 'PUT';
      url: () => string;
      body: () => Body;
      // Whether the change `body` asks for is in the database
      isSaved: (body: Body) => Promise<boolean>;
    }> = [
      {
        name: 'POST /admin/roles',
        method: 'POST',
        url: () => '/admin/roles',
        body: () => ({ name: unique() }),
        isSaved: ({ name }) => exists('admin::role', { name }),
      },
      {
        name: 'PUT /admin/roles/:id',
        method: 'PUT',
        url: () => `/admin/roles/${target.roleId}`,
        body: () => ({ description: unique() }),
        isSaved: ({ description }) => exists('admin::role', { id: target.roleId, description }),
      },
      {
        name: 'POST /admin/users',
        method: 'POST',
        url: () => '/admin/users',
        body: () => ({
          firstname: 'Route',
          email: `${unique()}@${prefix}.test`,
          roles: [keptRoleId],
        }),
        isSaved: ({ email }) => exists('admin::user', { email }),
      },
      {
        name: 'PUT /admin/users/:id',
        method: 'PUT',
        url: () => `/admin/users/${target.userId}`,
        body: () => ({ firstname: unique() }),
        isSaved: ({ firstname }) => exists('admin::user', { id: target.userId, firstname }),
      },
      {
        name: 'POST /admin/api-tokens',
        method: 'POST',
        url: () => '/admin/api-tokens',
        body: () => ({ name: unique(), type: 'read-only' }),
        isSaved: ({ name }) => exists('admin::api-token', { name }),
      },
      {
        name: 'PUT /admin/api-tokens/:id',
        method: 'PUT',
        url: () => `/admin/api-tokens/${target.tokenId}`,
        body: () => ({ description: unique() }),
        isSaved: ({ description }) =>
          exists('admin::api-token', { id: target.tokenId, description }),
      },
    ];

    const send = (route: (typeof routes)[number], body: Body) =>
      rq({ method: route.method, url: route.url(), body });

    beforeAll(async () => {
      target.roleId = (await createRole({ name: unique() })).body.data.id;
      target.userId = (
        await rq({
          method: 'POST',
          url: '/admin/users',
          body: { firstname: 'Route', email: `${unique()}@${prefix}.test`, roles: [keptRoleId] },
        })
      ).body.data.id;
      target.tokenId = (
        await rq({
          method: 'POST',
          url: '/admin/api-tokens',
          body: { name: unique(), type: 'read-only' },
        })
      ).body.data.id;
    });

    test.each(routes)(
      '$name refuses values the schema, validate or beforeSave refuse, and saves nothing',
      async (route) => {
        const refusals = [
          { space: '', path: ['plugins', 'spaces', 'space'] },
          // A ValidationError without field errors is reported on the plugin's field
          { space: 'forbidden', path: ['plugins', 'spaces'] },
          { space: 'refused-before-save', path: ['plugins', 'spaces'] },
          // Field errors from validate or beforeSave go under the plugin, like the schema's
          { space: 'own-path', path: ['plugins', 'spaces', 'name'] },
        ];

        for (const { space, path: errorPath } of refusals) {
          const body = { ...route.body(), plugins: { spaces: { space } } };
          const res = await send(route, body);

          expect({
            space,
            status: res.statusCode,
            path: res.body.error?.details?.errors?.[0]?.path,
          }).toEqual({
            space,
            status: 400,
            path: errorPath,
          });
          expect(await route.isSaved(body)).toBe(false);
        }

        expect((await pluginCalls()).afterSave).toEqual([]);
      }
    );

    test.each(routes)(
      '$name answers other plugin errors as Strapi does, and saves nothing',
      async (route) => {
        const answers = [];

        for (const space of otherErrors) {
          const body = { ...route.body(), plugins: { spaces: { space } } };
          const res = await send(route, body);

          answers.push({
            space,
            status: res.statusCode,
            message: res.body.error?.message,
            path: res.body.error?.details?.errors?.[0]?.path,
            saved: await route.isSaved(body),
          });
        }

        expect(answers).toEqual([
          {
            space: 'policy-error',
            status: 403,
            message: 'Refused with policy-error',
            path: undefined,
            saved: false,
          },
          {
            space: 'not-found-error',
            status: 404,
            message: 'Refused with not-found-error',
            path: undefined,
            saved: false,
          },
          {
            space: 'forbidden-error',
            status: 403,
            message: 'Forbidden',
            path: undefined,
            saved: false,
          },
          {
            space: 'application-error',
            status: 400,
            message: 'Refused with application-error',
            path: undefined,
            saved: false,
          },
        ]);
        expect((await pluginCalls()).afterSave).toEqual([]);
      }
    );

    test.each(routes)(
      '$name refuses the values of a plugin that added no params',
      async (route) => {
        const body = { ...route.body(), plugins: { spaces: { space: 'france' }, other: {} } };
        const res = await send(route, body);

        expect(res.statusCode).toBe(400);
        expect(res.body.error.message).toBe('Invalid key plugins.other');
        expect(res.body.error.details.errors[0].path).toEqual(['plugins', 'other']);
        expect(await route.isSaved(body)).toBe(false);
        expect((await pluginCalls()).afterSave).toEqual([]);
      }
    );

    test.each(routes)(
      '$name answers 500 when an afterSave fails, and deletes the entity it created',
      async (route) => {
        for (const error of [
          { name: 'Error', message: 'Plugin save failed' },
          { name: 'ValidationError', message: 'Too late to refuse' },
        ]) {
          await resetCalls('afterSave');
          await runInServer(ctx.server, 'form-extensions', 'failNextAfterSave', error);
          const body = { ...route.body(), plugins: { spaces: { space: 'france' } } };

          const res = await send(route, body);

          expect({ error: error.name, status: res.statusCode }).toEqual({
            error: error.name,
            status: 500,
          });
          // No transaction, so an update stays saved; a create is deleted, so the client can retry
          expect(await route.isSaved(body)).toBe(route.method === 'PUT');

          if (route.method === 'POST') {
            const retried = await send(route, body);

            expect(retried.statusCode).toBe(201);
          }
        }
      }
    );
  });
});
