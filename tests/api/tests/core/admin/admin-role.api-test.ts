import type { Data } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { queryDb, scaffoldContentType, seed, stopAllServers } from '@strapi/tests-shared';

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

type Body = Response['body'];

type Rq = (options: {
  url: string;
  method: Method;
  body?: unknown;
}) => Promise<{ statusCode: number; body: Body }>;

// `{ url, method, body }` in, `{ statusCode, body }` out
const asRq =
  (client: Client): Rq =>
  async ({ url, method, body }) => {
    const res = await client.request(url, { method, body });
    return { statusCode: res.status, body: res.body };
  };

interface Permission {
  action: string;
  conditions: string[];
  properties: { fields?: string[] };
}

// The password of the admin users the permissions ceiling tests log in with
const PASSWORD = 'Testing123!';

const data: {
  rolesWithUsers: Body[];
  rolesWithoutUsers: Body[];
  users: Body[];
  deleteRolesIds: Data.ID[];
  superAdminRole: Body;
  authorRole: Body;
  editorRole: Body;
} = {
  rolesWithUsers: [],
  rolesWithoutUsers: [],
  users: [],
  deleteRolesIds: [],
  superAdminRole: undefined,
  authorRole: undefined,
  editorRole: undefined,
};

const omitTimestamps = ({ updatedAt: _updatedAt, createdAt: _createdAt, ...rest }: Body) => rest;

describe('Role CRUD End to End', () => {
  let ctx: TestApp;
  let rq: Rq;

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'admin-role',
      scaffold(app) {
        // The default Editor and Author roles get permissions on it at the first boot
        scaffoldContentType(app, {
          singularName: 'article',
          attributes: { title: { type: 'string' } },
        });
      },
    });
    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
  });

  afterAll(stopAllServers);

  describe('Default roles', () => {
    test('Default roles are created', async () => {
      const defaultsRoles = [
        {
          name: 'Super Admin',
          code: 'strapi-super-admin',
          description: 'Super Admins can access and manage all features and settings.',
          usersCount: 1,
        },
        {
          name: 'Editor',
          code: 'strapi-editor',
          description: 'Editors can manage and publish contents including those of other users.',
          usersCount: 0,
        },
        {
          name: 'Author',
          code: 'strapi-author',
          description: 'Authors can manage the content they have created.',
          usersCount: 0,
        },
      ];

      const res = await rq({
        url: '/admin/roles',
        method: 'GET',
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data).toHaveLength(3);
      expect(res.body.data).toEqual(
        expect.arrayContaining([
          expect.objectContaining(defaultsRoles[0]),
          expect.objectContaining(defaultsRoles[1]),
          expect.objectContaining(defaultsRoles[2]),
        ])
      );
      data.superAdminRole = res.body.data.find((r: Body) => r.code === 'strapi-super-admin');
      data.authorRole = res.body.data.find((r: Body) => r.code === 'strapi-author');
      data.editorRole = res.body.data.find((r: Body) => r.code === 'strapi-editor');
    });

    test('Author have admin::is-creator condition for every permission', async () => {
      const res = await rq({
        url: `/admin/roles/${data.authorRole.id}/permissions`,
        method: 'GET',
      });

      expect(res.statusCode).toBe(200);
      expect(Array.isArray(res.body.data)).toBe(true);
      // 6 Media Library permissions, and 4 on articles (all but publish)
      expect(res.body.data).toHaveLength(10);
      res.body.data
        .filter((p: Permission) => !p.action.includes('plugin::upload'))
        .forEach((permission: Permission) => {
          expect(permission.conditions).toEqual(['admin::is-creator']);
        });
    });

    test("Editor's permissions don't have any conditions", async () => {
      const res = await rq({
        url: `/admin/roles/${data.editorRole.id}/permissions`,
        method: 'GET',
      });

      expect(res.statusCode).toBe(200);
      expect(Array.isArray(res.body.data)).toBe(true);
      // 6 Media Library permissions, and 5 on articles
      expect(res.body.data).toHaveLength(11);
      res.body.data
        .filter((p: Permission) => !p.action.includes('plugin::upload'))
        .forEach((permission: Permission) => {
          expect(permission.conditions).toEqual([]);
        });
    });

    const newPermissions = [
      {
        action: 'plugin::users-permissions.roles.update',
      },
      {
        action: 'plugin::content-manager.explorer.create',
        subject: 'plugin::users-permissions.user',
        properties: { fields: ['username'], locales: [] },
        conditions: ['admin::is-creator'],
      },
    ];

    test('Conditions of editors and author can be modified', async () => {
      let res = await rq({
        url: `/admin/roles/${data.editorRole.id}/permissions`,
        method: 'PUT',
        body: { permissions: newPermissions },
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data).toHaveLength(2);
      expect(res.body).toEqual({
        data: expect.arrayContaining([
          expect.objectContaining({
            action: 'plugin::users-permissions.roles.update',
            properties: {},
            conditions: [],
            subject: null,
          }),
          expect.objectContaining({
            action: 'plugin::content-manager.explorer.create',
            subject: 'plugin::users-permissions.user',
            properties: { fields: ['username'], locales: [] },
            conditions: ['admin::is-creator'],
          }),
        ]),
      });

      res = await rq({
        url: `/admin/roles/${data.authorRole.id}/permissions`,
        method: 'PUT',
        body: { permissions: newPermissions },
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data).toHaveLength(2);
      expect(res.body).toEqual({
        data: expect.arrayContaining([
          expect.objectContaining({
            action: 'plugin::users-permissions.roles.update',
            properties: {},
            conditions: [],
            subject: null,
          }),
          expect.objectContaining({
            action: 'plugin::content-manager.explorer.create',
            subject: 'plugin::users-permissions.user',
            properties: { fields: ['username'], locales: [] },
            conditions: ['admin::is-creator'],
          }),
        ]),
      });
    });
  });

  describe('Create some roles', () => {
    const rolesToCreate = [
      [{ name: 'new role 0', description: 'description' }],
      [{ name: 'new role 1', description: 'description' }],
      [{ name: 'new role 2', description: 'description' }],
      [{ name: 'new role 3', description: 'description' }],
      [{ name: 'new role 4', description: 'description' }],
      [{ name: 'new role 5', description: 'description' }],
    ];

    test.each(rolesToCreate)('can create %j', async (role) => {
      const res = await rq({
        url: '/admin/roles',
        method: 'POST',
        body: role,
      });

      expect(res.statusCode).toBe(201);
      expect(res.body.data).toMatchObject({
        id: expect.anything(),
        name: role.name,
        description: role.description,
      });
      data.rolesWithoutUsers.push(res.body.data);
    });
    test('Cannot create a role already existing', async () => {
      const { name, description } = data.rolesWithoutUsers[0];
      const role = { name, description };
      const res = await rq({
        url: '/admin/roles',
        method: 'POST',
        body: role,
      });

      expect(res.statusCode).toBe(400);
      expect(res.body).toMatchObject({
        data: null,
        error: {
          details: {},
          message: 'The name must be unique and a role with name `new role 0` already exists.',
          name: 'ApplicationError',
          status: 400,
        },
      });
    });
    test('Can create a user with a role', async () => {
      const user = {
        email: 'new-user@strapi.io',
        firstname: 'New',
        lastname: 'User',
        roles: [data.rolesWithoutUsers[5].id],
      };

      const res = await rq({
        url: '/admin/users',
        method: 'POST',
        body: user,
      });

      expect(res.statusCode).toBe(201);

      data.users.push(res.body.data);
      data.rolesWithUsers.push(data.rolesWithoutUsers[5]);
      data.rolesWithoutUsers.splice(5, 1);
    });
  });

  describe('Find a role', () => {
    test('Can find a role successfully', async () => {
      const res = await rq({
        url: `/admin/roles/${data.rolesWithoutUsers[0].id}`,
        method: 'GET',
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data).toMatchObject({
        id: data.rolesWithoutUsers[0].id,
        name: data.rolesWithoutUsers[0].name,
        description: data.rolesWithoutUsers[0].description,
        usersCount: 0,
        code: expect.anything(),
      });
      expect(res.body.data.code.startsWith('new-role-0')).toBe(true);
    });
  });

  describe('Find all roles', () => {
    test('Can find all roles successfully', async () => {
      const expectedRolesWithoutUser = data.rolesWithoutUsers.map((r) => ({
        ...r,
        usersCount: 0,
      }));
      const expectedRolesWithUser = data.rolesWithUsers.map((r) => ({ ...r, usersCount: 1 }));
      const expectedRoles = expectedRolesWithoutUser.concat(expectedRolesWithUser);

      const res = await rq({
        url: '/admin/roles',
        method: 'GET',
      });

      expect(res.statusCode).toBe(200);
      expectedRoles.forEach((role) => {
        expect(res.body.data).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              id: role.id,
              name: role.name,
              description: role.description,
              usersCount: role.usersCount,
              code: expect.anything(),
            }),
          ])
        );
      });
    });
  });

  describe('Update a role', () => {
    test('Can update name and description of a role successfully', async () => {
      const updates = {
        name: 'new name - Cannot update the name of a role',
        description: 'new description - Can update a role successfully',
      };
      const res = await rq({
        url: `/admin/roles/${data.rolesWithoutUsers[0].id}`,
        method: 'PUT',
        body: updates,
      });

      expect(res.statusCode).toBe(200);
      expect(omitTimestamps(res.body.data)).toMatchObject({
        ...omitTimestamps(data.rolesWithoutUsers[0]),
        ...updates,
      });
      data.rolesWithoutUsers[0] = res.body.data;
    });

    test('Can update description of a role successfully', async () => {
      const updates = {
        name: 'new name - Cannot update the name of a role',
        description: 'new description - Can update description of a role successfully',
      };
      const res = await rq({
        url: `/admin/roles/${data.rolesWithoutUsers[0].id}`,
        method: 'PUT',
        body: updates,
      });

      expect(res.statusCode).toBe(200);
      expect(omitTimestamps(res.body.data)).toMatchObject({
        ...omitTimestamps(data.rolesWithoutUsers[0]),
        ...updates,
      });
      data.rolesWithoutUsers[0] = res.body.data;
    });

    test('Cannot update the name of a role if already exists', async () => {
      const updates = {
        name: data.rolesWithoutUsers[0].name,
        description: 'new description - Cannot update the name of a role if already exists',
      };
      const res = await rq({
        url: `/admin/roles/${data.rolesWithoutUsers[1].id}`,
        method: 'PUT',
        body: updates,
      });

      expect(res.statusCode).toBe(400);
      expect(res.body).toMatchObject({
        data: null,
        error: {
          details: {},
          message:
            'The name must be unique and a role with name `new name - Cannot update the name of a role` already exists.',
          name: 'ApplicationError',
          status: 400,
        },
      });
    });

    test('Cannot update super admin role', async () => {
      const updates = {
        name: 'new name - Cannot update the name of a role',
        description: 'new description - Can update a role successfully',
      };
      const res = await rq({
        url: `/admin/roles/${data.superAdminRole.id}`,
        method: 'PUT',
        body: updates,
      });

      expect(res.statusCode).toBe(400);
    });
  });

  describe('Delete roles', () => {
    describe('batch-delete', () => {
      test("Don't delete the roles if some still have assigned users", async () => {
        const roles = [data.rolesWithUsers[0], data.rolesWithUsers[0]];
        const rolesIds = roles.map((r) => r.id);
        let res = await rq({
          url: '/admin/roles/batch-delete',
          method: 'POST',
          body: { ids: rolesIds },
        });

        expect(res.statusCode).toBe(400);
        expect(res.body).toMatchObject({
          data: null,
          error: {
            details: {
              errors: [
                {
                  message: 'Some roles are still assigned to some users',
                  name: 'ValidationError',
                  path: ['ids'],
                },
              ],
            },
            message: 'Some roles are still assigned to some users',
            name: 'ValidationError',
            status: 400,
          },
        });

        for (const role of roles) {
          res = await rq({
            url: `/admin/roles/${role.id}`,
            method: 'GET',
          });
          expect(res.statusCode).toBe(200);
          expect(res.body.data).toMatchObject(role);
        }
      });

      test('Can delete a role', async () => {
        let res = await rq({
          url: '/admin/roles/batch-delete',
          method: 'POST',
          body: { ids: [data.rolesWithoutUsers[0].id] },
        });
        expect(res.statusCode).toBe(200);
        expect(res.body.data).toMatchObject([data.rolesWithoutUsers[0]]);

        res = await rq({
          url: `/admin/roles/${data.rolesWithoutUsers[0].id}`,
          method: 'GET',
        });
        expect(res.statusCode).toBe(404);

        data.deleteRolesIds.push(data.rolesWithoutUsers[0].id);
        data.rolesWithoutUsers.shift();
      });

      test('Can delete two roles', async () => {
        const roles = data.rolesWithoutUsers.slice(0, 2);
        const rolesIds = roles.map((r) => r.id);

        let res = await rq({
          url: '/admin/roles/batch-delete',
          method: 'POST',
          body: { ids: rolesIds },
        });
        expect(res.statusCode).toBe(200);
        expect(res.body.data).toMatchObject(roles);

        for (const roleId of rolesIds) {
          res = await rq({
            url: `/admin/roles/${roleId}`,
            method: 'GET',
          });
          expect(res.statusCode).toBe(404);
          data.deleteRolesIds.push(data.rolesWithoutUsers[0].id);
          data.rolesWithoutUsers.shift();
        }
      });
    });

    describe('simple delete', () => {
      test('Can delete a role', async () => {
        let res = await rq({
          url: `/admin/roles/${data.rolesWithoutUsers[0].id}`,
          method: 'DELETE',
        });
        expect(res.statusCode).toBe(200);
        expect(res.body.data).toMatchObject(data.rolesWithoutUsers[0]);

        res = await rq({
          url: `/admin/roles/${data.rolesWithoutUsers[0].id}`,
          method: 'GET',
        });
        expect(res.statusCode).toBe(404);

        data.deleteRolesIds.push(data.rolesWithoutUsers[0].id);
        data.rolesWithoutUsers.shift();
      });

      test("Don't delete a role if it still has assigned users", async () => {
        let res = await rq({
          url: `/admin/roles/${data.rolesWithUsers[0].id}`,
          method: 'DELETE',
        });

        expect(res.statusCode).toBe(400);
        expect(res.body).toMatchObject({
          data: null,
          error: {
            details: {
              errors: [
                {
                  message: 'Some roles are still assigned to some users',
                  name: 'ValidationError',
                  path: ['id'],
                },
              ],
            },
            message: 'Some roles are still assigned to some users',
            name: 'ValidationError',
            status: 400,
          },
        });

        res = await rq({
          url: `/admin/roles/${data.rolesWithUsers[0].id}`,
          method: 'GET',
        });
        expect(res.statusCode).toBe(200);
        expect(res.body.data).toMatchObject(data.rolesWithUsers[0]);
      });

      test("Can't delete super admin role", async () => {
        let res = await rq({
          url: `/admin/roles/${data.superAdminRole.id}`,
          method: 'DELETE',
        });

        expect(res.statusCode).toBe(400);
        expect(res.body).toMatchObject({
          data: null,
          error: {
            details: {
              errors: [
                {
                  message: 'You cannot delete the super admin role',
                  name: 'ValidationError',
                  path: ['id'],
                },
              ],
            },
            message: 'You cannot delete the super admin role',
            name: 'ValidationError',
            status: 400,
          },
        });

        res = await rq({
          url: `/admin/roles/${data.rolesWithUsers[0].id}`,
          method: 'GET',
        });
        expect(res.statusCode).toBe(200);
        expect(res.body.data).toMatchObject(data.rolesWithUsers[0]);
      });
    });
  });

  describe("Roles don't exist", () => {
    test("Cannot update a role if it doesn't exist", async () => {
      const updates = {
        name: "new name - Cannot update a role if it doesn't exist",
        description: "new description - Cannot update a role if it doesn't exist",
      };
      const res = await rq({
        url: `/admin/roles/${data.deleteRolesIds[0]}`,
        method: 'PUT',
        body: updates,
      });

      expect(res.statusCode).toBe(404);
      expect(res.body).toMatchObject({
        error: {
          details: {},
          message: 'role.notFound',
          name: 'NotFoundError',
          status: 404,
        },
      });
    });

    test("Simple delete - No error if deleting a role that doesn't exist", async () => {
      const res = await rq({
        url: `/admin/roles/${data.deleteRolesIds[0]}`,
        method: 'DELETE',
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data).toEqual(null);
    });
    test("Batch Delete - No error if deleting a role that doesn't exist", async () => {
      const res = await rq({
        url: '/admin/roles/batch-delete',
        method: 'POST',
        body: { ids: [data.deleteRolesIds[0]] },
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data).toEqual([]);
    });
  });

  describe('get & update Permissions', () => {
    test('get permissions on empty role', async () => {
      const res = await rq({
        url: `/admin/roles/${data.rolesWithoutUsers[0].id}/permissions`,
        method: 'GET',
      });

      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual({
        data: [],
      });
    });

    test('assign permissions on role', async () => {
      const res = await rq({
        url: `/admin/roles/${data.rolesWithoutUsers[0].id}/permissions`,
        method: 'PUT',
        body: {
          permissions: [
            {
              action: 'plugin::users-permissions.roles.update',
            },
            {
              action: 'plugin::content-manager.explorer.create',
              subject: 'plugin::users-permissions.user',
              properties: { fields: ['username'], locales: [] },
              conditions: ['admin::is-creator'],
            },
          ],
        },
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data.length > 0).toBe(true);
      res.body.data.forEach((permission: Permission) => {
        expect(permission).toMatchObject({
          id: expect.anything(),
          action: expect.any(String),
          subject: expect.toBeOneOf([expect.any(String), null]),
        });

        if (permission.conditions.length > 0) {
          expect(permission.conditions).toEqual(expect.arrayContaining([expect.any(String)]));
        }
        if (permission.properties.fields && permission.properties.fields.length > 0) {
          expect(permission.properties.fields).toEqual(
            expect.arrayContaining([expect.any(String)])
          );
        }
      });
    });

    test('assign permissions on role with an unknown condition', async () => {
      const permissions = [
        {
          action: 'plugin::users-permissions.roles.update',
        },
        {
          action: 'plugin::content-manager.explorer.create',
          subject: 'plugin::users-permissions.user',
          properties: { fields: ['username'], locales: [] },
          conditions: ['admin::is-creator'],
        },
      ];
      const res = await rq({
        url: `/admin/roles/${data.rolesWithoutUsers[0].id}/permissions`,
        method: 'PUT',
        body: {
          permissions: [
            permissions[0],
            {
              ...permissions[1],
              conditions: [...(permissions[1].conditions ?? []), 'unknown-condition'],
            },
          ],
        },
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0]).toMatchObject(permissions[1]);
    });

    test("can't assign non-existing permissions on role", async () => {
      const res = await rq({
        url: `/admin/roles/${data.rolesWithoutUsers[0].id}/permissions`,
        method: 'PUT',
        body: {
          permissions: [
            {
              action: 'non.existing.action',
            },
          ],
        },
      });

      expect(res.statusCode).toBe(400);
      expect(res.body).toMatchObject({
        data: null,
        error: {
          details: {
            errors: [
              {
                message: 'action is not an existing permission action',
                name: 'ValidationError',
                path: ['permissions', '0', 'action'],
              },
            ],
          },
          message: 'action is not an existing permission action',
          name: 'ValidationError',
          status: 400,
        },
      });
    });

    test('get permissions role', async () => {
      const res = await rq({
        url: `/admin/roles/${data.rolesWithoutUsers[0].id}/permissions`,
        method: 'GET',
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data.length > 0).toBe(true);

      res.body.data.forEach((permission: Permission) => {
        expect(permission).toMatchObject({
          id: expect.anything(),
          action: expect.any(String),
          subject: expect.toBeOneOf([expect.any(String), null]),
        });

        if (permission.conditions.length > 0) {
          expect(permission.conditions).toEqual(expect.arrayContaining([expect.any(String)]));
        }
        if (permission.properties.fields && permission.properties.fields.length > 0) {
          expect(permission.properties.fields).toEqual(
            expect.arrayContaining([expect.any(String)])
          );
        }
      });
    });
  });

  /**
   * An admin who can update roles must not be able to grant a permission they do not hold
   * themselves (action + subject, properties and conditions). Permissions a role already
   * holds are preserved on save, and super admins are not restricted.
   */
  describe('Permissions ceiling', () => {
    const READ_ACTION = 'plugin::content-manager.explorer.read';
    const CREATE_ACTION = 'plugin::content-manager.explorer.create';
    const SUBJECT = 'plugin::users-permissions.user';
    const OUT_OF_SCOPE_ACTION = 'plugin::users-permissions.roles.update';

    const requester = {
      email: 'ceiling-requester@strapi.io',
      password: PASSWORD,
      firstname: 'Ceiling',
      lastname: 'Requester',
      roles: ['ceiling-requester-role'],
    };

    let targetRole: { id: Data.ID };
    let rqRequester: Rq;

    const updateTargetRolePermissions = (request: Rq, permissions: unknown[]) =>
      request({
        url: `/admin/roles/${targetRole.id}/permissions`,
        method: 'PUT',
        body: { permissions },
      });

    const getTargetRolePermissions = async (): Promise<Body[]> => {
      const res = await rq({ url: `/admin/roles/${targetRole.id}/permissions`, method: 'GET' });
      expect(res.statusCode).toBe(200);

      return res.body.data;
    };

    beforeAll(async () => {
      const { adminRoles } = await seed(ctx.server, {
        adminRoles: [
          // The requester can manage roles but only holds a restricted set of content permissions
          {
            name: 'ceiling-requester-role',
            code: 'ceiling-requester-role',
            description: 'Can update roles with a restricted set of content permissions',
            permissions: [
              { action: 'admin::roles.read', subject: null, conditions: [], properties: {} },
              { action: 'admin::roles.update', subject: null, conditions: [], properties: {} },
              {
                action: READ_ACTION,
                subject: SUBJECT,
                conditions: [],
                properties: { fields: ['username', 'email'] },
              },
              {
                action: CREATE_ACTION,
                subject: SUBJECT,
                conditions: ['admin::is-creator'],
                properties: { fields: ['username'] },
              },
              // Held next to the unconditional read above, on another field and with a condition
              {
                action: READ_ACTION,
                subject: SUBJECT,
                conditions: ['admin::is-creator'],
                properties: { fields: ['provider'] },
              },
            ],
          },
          {
            name: 'ceiling-target-role',
            description: 'Role edited by the requester',
          },
        ],
        adminUsers: [requester],
      });
      [, targetRole] = adminRoles;

      rqRequester = asRq(await createAdminClient(ctx.server, requester));
    });

    test('Can grant permissions within the requester own permissions', async () => {
      const res = await updateTargetRolePermissions(rqRequester, [
        {
          action: READ_ACTION,
          subject: SUBJECT,
          properties: { fields: ['username'] },
          conditions: [],
        },
        {
          action: CREATE_ACTION,
          subject: SUBJECT,
          properties: { fields: ['username'] },
          conditions: ['admin::is-creator'],
        },
      ]);

      expect(res.statusCode).toBe(200);
      expect(res.body.data).toHaveLength(2);
    });

    test('Cannot grant permissions the requester does not hold', async () => {
      const permissions = [
        // action + subject the requester does not hold
        { action: OUT_OF_SCOPE_ACTION, subject: null, properties: {}, conditions: [] },
        // fields outside the requester's own fields
        {
          action: READ_ACTION,
          subject: SUBJECT,
          properties: { fields: ['username', 'provider'] },
          conditions: [],
        },
        // the requester only holds this permission with a condition
        {
          action: CREATE_ACTION,
          subject: SUBJECT,
          properties: { fields: ['username'] },
          conditions: [],
        },
      ];

      const res = await updateTargetRolePermissions(rqRequester, permissions);

      expect(res.statusCode).toBe(403);
      expect(res.body).toMatchObject({
        data: null,
        error: {
          status: 403,
          name: 'ForbiddenError',
          message: 'You cannot grant permissions you do not hold yourself',
          details: { permissions },
        },
      });

      // Nothing was written: the role still has the permissions granted in the previous test
      const rolePermissions = await getTargetRolePermissions();
      expect(rolePermissions).toHaveLength(2);
      expect(rolePermissions.map(({ action }) => action).sort()).toEqual(
        [CREATE_ACTION, READ_ACTION].sort()
      );
    });

    test('Cannot combine the fields of one held permission with the conditions of another', async () => {
      // `provider` is only held with a condition; the unconditional read on other fields does not lift it
      const unconditionalProvider = {
        action: READ_ACTION,
        subject: SUBJECT,
        properties: { fields: ['provider'] },
        conditions: [],
      };
      const unconditionalMixed = {
        action: READ_ACTION,
        subject: SUBJECT,
        properties: { fields: ['username', 'provider'] },
        conditions: [],
      };

      for (const permission of [unconditionalProvider, unconditionalMixed]) {
        const res = await updateTargetRolePermissions(rqRequester, [permission]);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.details.permissions).toEqual([permission]);
      }

      // Under the condition, every field is covered by one held permission or the other
      const conditionalRes = await updateTargetRolePermissions(rqRequester, [
        {
          action: READ_ACTION,
          subject: SUBJECT,
          properties: { fields: ['username', 'provider'] },
          conditions: ['admin::is-creator'],
        },
      ]);
      expect(conditionalRes.statusCode).toBe(200);

      // A union on fields alone is still fine
      const sameDimensionRes = await updateTargetRolePermissions(rqRequester, [
        {
          action: READ_ACTION,
          subject: SUBJECT,
          properties: { fields: ['username', 'email'] },
          conditions: [],
        },
      ]);
      expect(sameDimensionRes.statusCode).toBe(200);
    });

    test('Still checks fields and conditions when a property lists no value', async () => {
      // `locales: []` is accepted on any content-type action because i18n adds `locales` to all
      // of them, and stays as is on a non-localized subject like this one
      const rolePermissionsBefore = await getTargetRolePermissions();

      const unheldField = {
        action: READ_ACTION,
        subject: SUBJECT,
        properties: { fields: ['password'], locales: [] },
        conditions: [],
      };
      const omittedFields = {
        action: READ_ACTION,
        subject: SUBJECT,
        properties: { locales: [] },
        conditions: [],
      };
      // Only held under `admin::is-creator`
      const droppedConditions = {
        action: CREATE_ACTION,
        subject: SUBJECT,
        properties: { fields: ['username'], locales: [] },
        conditions: [],
      };

      for (const permission of [unheldField, omittedFields, droppedConditions]) {
        const res = await updateTargetRolePermissions(rqRequester, [permission]);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.details.permissions).toEqual([permission]);
        expect(await getTargetRolePermissions()).toEqual(rolePermissionsBefore);
      }

      const heldFieldRes = await updateTargetRolePermissions(rqRequester, [
        {
          action: READ_ACTION,
          subject: SUBJECT,
          properties: { fields: ['username'], locales: [] },
          conditions: [],
        },
      ]);
      expect(heldFieldRes.statusCode).toBe(200);

      const rolePermissions = await getTargetRolePermissions();
      expect(rolePermissions).toHaveLength(1);
      expect(rolePermissions[0]).toMatchObject({
        action: READ_ACTION,
        subject: SUBJECT,
        properties: { fields: ['username'], locales: [] },
      });
    });

    test('Preserves permissions the role already holds, even if the requester does not hold them', async () => {
      const outOfScopePermission = {
        action: OUT_OF_SCOPE_ACTION,
        subject: null,
        properties: {},
        conditions: ['admin::is-creator'],
      };
      const inScopePermission = {
        action: READ_ACTION,
        subject: SUBJECT,
        properties: { fields: ['username'] },
        conditions: [],
      };

      // Super admins are not restricted
      const superAdminRes = await updateTargetRolePermissions(rq, [
        outOfScopePermission,
        inScopePermission,
      ]);
      expect(superAdminRes.statusCode).toBe(200);

      // Re-sending the out-of-scope permission unchanged is allowed
      const unchangedRes = await updateTargetRolePermissions(rqRequester, [
        outOfScopePermission,
        inScopePermission,
      ]);
      expect(unchangedRes.statusCode).toBe(200);
      expect(await getTargetRolePermissions()).toHaveLength(2);

      // Widening it is not: without its condition it grants more than the role holds
      const changedRes = await updateTargetRolePermissions(rqRequester, [
        { ...outOfScopePermission, conditions: [] },
        inScopePermission,
      ]);
      expect(changedRes.statusCode).toBe(403);
      expect(changedRes.body.error.details.permissions).toEqual([
        { ...outOfScopePermission, conditions: [] },
      ]);

      // Removing it is allowed
      const removalRes = await updateTargetRolePermissions(rqRequester, [inScopePermission]);
      expect(removalRes.statusCode).toBe(200);

      const rolePermissions = await getTargetRolePermissions();
      expect(rolePermissions).toHaveLength(1);
      expect(rolePermissions[0]).toMatchObject(inScopePermission);
    });

    test('Accepts narrowing a permission the role holds, which the requester does not fully hold', async () => {
      const inScopePermission = {
        action: READ_ACTION,
        subject: SUBJECT,
        properties: { fields: ['username'] },
        conditions: [],
      };
      // The requester holds `username` but not `password`
      const rolePermission = {
        action: READ_ACTION,
        subject: SUBJECT,
        properties: { fields: ['username', 'password'] },
        conditions: [],
      };
      const narrowed = { ...rolePermission, properties: { fields: ['password'] } };

      const superAdminRes = await updateTargetRolePermissions(rq, [rolePermission]);
      expect(superAdminRes.statusCode).toBe(200);

      // Unticking the held field leaves a subset of the role's own permission
      const narrowedRes = await updateTargetRolePermissions(rqRequester, [narrowed]);
      expect(narrowedRes.statusCode).toBe(200);

      const afterNarrowing = await getTargetRolePermissions();
      expect(afterNarrowing).toHaveLength(1);
      expect(afterNarrowing[0]).toMatchObject(narrowed);

      // A field neither the requester nor the role holds is still a grant
      const widened = { ...rolePermission, properties: { fields: ['password', 'confirmed'] } };
      const widenedRes = await updateTargetRolePermissions(rqRequester, [widened]);
      expect(widenedRes.statusCode).toBe(403);
      expect(widenedRes.body.error.details.permissions).toEqual([widened]);
      expect(await getTargetRolePermissions()).toEqual(afterNarrowing);

      // Leave the role as the previous test did
      const resetRes = await updateTargetRolePermissions(rq, [inScopePermission]);
      expect(resetRes.statusCode).toBe(200);
    });

    test('Cannot grant a held action with action parameters the requester does not hold', async () => {
      const rolePermissionsBefore = await getTargetRolePermissions();
      // The engine registers it as `<action>?x=1`, a different ability from the plain action
      const permission = {
        action: READ_ACTION,
        subject: SUBJECT,
        properties: { fields: ['username'] },
        conditions: [],
      };

      const res = await updateTargetRolePermissions(rqRequester, [
        { ...permission, actionParameters: { x: 1 } },
      ]);

      expect(res.statusCode).toBe(403);
      expect(res.body.error.details.permissions).toEqual([permission]);
      expect(await getTargetRolePermissions()).toEqual(rolePermissionsBefore);
    });

    test('Treats a reordered existing permission as unchanged', async () => {
      // The requester does not hold the update action at all
      const UPDATE_ACTION = 'plugin::content-manager.explorer.update';
      const inScopePermission = {
        action: READ_ACTION,
        subject: SUBJECT,
        properties: { fields: ['username'] },
        conditions: [],
      };
      const outOfScopePermission = {
        action: UPDATE_ACTION,
        subject: SUBJECT,
        properties: { fields: ['username', 'email'] },
        conditions: ['admin::is-creator', 'admin::has-same-role-as-creator'],
      };

      const superAdminRes = await updateTargetRolePermissions(rq, [
        outOfScopePermission,
        inScopePermission,
      ]);
      expect(superAdminRes.statusCode).toBe(200);

      const storedPermission = (await getTargetRolePermissions()).find(
        ({ action }) => action === UPDATE_ACTION
      );

      // The role editor sends fields and conditions back in layout order
      const reorderedRes = await updateTargetRolePermissions(rqRequester, [
        {
          ...outOfScopePermission,
          properties: { fields: ['email', 'username'] },
          conditions: ['admin::has-same-role-as-creator', 'admin::is-creator'],
        },
        inScopePermission,
      ]);
      expect(reorderedRes.statusCode).toBe(200);

      const rolePermissions = await getTargetRolePermissions();
      expect(rolePermissions).toHaveLength(2);
      expect(rolePermissions.find(({ action }) => action === UPDATE_ACTION).id).toBe(
        storedPermission.id
      );

      // Adding a field is still a change
      const extendedPermission = {
        ...outOfScopePermission,
        properties: { fields: ['email', 'username', 'provider'] },
      };
      const extendedRes = await updateTargetRolePermissions(rqRequester, [
        extendedPermission,
        inScopePermission,
      ]);
      expect(extendedRes.statusCode).toBe(403);
      expect(extendedRes.body.error.details.permissions).toEqual([extendedPermission]);

      // Leave the role as the previous test did
      const removalRes = await updateTargetRolePermissions(rqRequester, [inScopePermission]);
      expect(removalRes.statusCode).toBe(200);
      expect(await getTargetRolePermissions()).toHaveLength(1);
    });

    /**
     * A request made with an admin token is checked against the token's own permissions, even
     * when its owner (here the super admin) holds more.
     */
    describe('with an admin token', () => {
      const ROLE_PERMISSIONS = [
        { action: 'admin::roles.read', subject: null, conditions: [], properties: {} },
        { action: 'admin::roles.update', subject: null, conditions: [], properties: {} },
      ];
      const readPermission = {
        action: READ_ACTION,
        subject: SUBJECT,
        properties: {},
        conditions: [],
      };

      const createAdminToken = async (name: string, adminPermissions: unknown[]) => {
        const res = await rq({
          url: '/admin/admin-tokens',
          method: 'POST',
          body: { name, adminPermissions },
        });

        expect(res.statusCode).toBe(201);

        return asRq(createClient(ctx.server, { token: res.body.data.accessKey }));
      };

      test('Cannot grant a permission the token does not hold, even if its owner does', async () => {
        const rolePermissionsBefore = await getTargetRolePermissions();
        const rqToken = await createAdminToken('ceiling-roles-only-token', ROLE_PERMISSIONS);

        const res = await updateTargetRolePermissions(rqToken, [readPermission]);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.details.permissions).toEqual([readPermission]);
        expect(await getTargetRolePermissions()).toEqual(rolePermissionsBefore);
      });

      test('Can grant a permission the token holds', async () => {
        const rqToken = await createAdminToken('ceiling-roles-and-read-token', [
          ...ROLE_PERMISSIONS,
          readPermission,
        ]);

        const res = await updateTargetRolePermissions(rqToken, [readPermission]);

        expect(res.statusCode).toBe(200);

        const rolePermissions = await getTargetRolePermissions();
        expect(rolePermissions).toHaveLength(1);
        expect(rolePermissions[0]).toMatchObject({ action: READ_ACTION, subject: SUBJECT });
      });

      /**
       * A token owned by an admin who is not a super admin is also limited by the owner's current
       * permissions, so a token permission the owner no longer holds (written before the
       * per-permission rule, or not yet re-synced) cannot be granted.
       */
      describe('owned by an admin who is not a super admin', () => {
        const outOfScopePermission = {
          action: OUT_OF_SCOPE_ACTION,
          subject: null,
          properties: {},
          conditions: [],
        };

        const owner = {
          email: 'ceiling-token-owner@strapi.io',
          password: PASSWORD,
          firstname: 'Ceiling',
          lastname: 'TokenOwner',
          roles: ['ceiling-token-owner-role'],
        };

        let rqOwnerToken: Rq;

        beforeAll(async () => {
          await seed(ctx.server, {
            adminRoles: [
              {
                name: 'ceiling-token-owner-role',
                code: 'ceiling-token-owner-role',
                description: 'Owns an admin token that can update roles',
                permissions: [
                  ...ROLE_PERMISSIONS,
                  {
                    action: 'admin::admin-tokens.create',
                    subject: null,
                    conditions: [],
                    properties: {},
                  },
                  readPermission,
                ],
              },
            ],
            adminUsers: [owner],
          });

          const rqOwner = asRq(await createAdminClient(ctx.server, owner));

          const res = await rqOwner({
            url: '/admin/admin-tokens',
            method: 'POST',
            body: {
              name: 'ceiling-owner-token',
              adminPermissions: [...ROLE_PERMISSIONS, readPermission],
            },
          });

          expect(res.statusCode).toBe(201);

          // A token permission the owner does not hold, as a token stored before the
          // per-permission rule could carry
          await queryDb(ctx.server, 'admin::permission', 'create', {
            data: { ...outOfScopePermission, actionParameters: {}, apiToken: res.body.data.id },
          });

          const token = await queryDb<Body>(ctx.server, 'admin::api-token', 'findOne', {
            where: { id: res.body.data.id },
            populate: ['adminPermissions'],
          });
          expect(token.adminPermissions.map((permission: Body) => permission.action)).toContain(
            OUT_OF_SCOPE_ACTION
          );

          rqOwnerToken = asRq(createClient(ctx.server, { token: res.body.data.accessKey }));
        });

        test('Cannot grant a permission the token holds but its owner does not', async () => {
          const rolePermissionsBefore = await getTargetRolePermissions();

          const res = await updateTargetRolePermissions(rqOwnerToken, [outOfScopePermission]);

          expect(res.statusCode).toBe(403);
          expect(res.body.error.details.permissions).toEqual([outOfScopePermission]);
          expect(await getTargetRolePermissions()).toEqual(rolePermissionsBefore);
        });

        test('Can grant a permission both the token and its owner hold', async () => {
          const res = await updateTargetRolePermissions(rqOwnerToken, [readPermission]);

          expect(res.statusCode).toBe(200);
        });
      });
    });
    describe('Unregistered conditions', () => {
      const UNKNOWN_CONDITION = 'admin::does-not-exist';

      const conditionRequester = {
        email: 'ceiling-unknown-condition@strapi.io',
        password: PASSWORD,
        firstname: 'Ceiling',
        lastname: 'UnknownCondition',
        roles: ['ceiling-unknown-condition-requester-role'],
      };

      let conditionTargetRole: { id: Data.ID };
      let rqConditionRequester: Rq;

      const findConditionTargetPermissions = () =>
        queryDb<Body[]>(ctx.server, 'admin::permission', 'findMany', {
          where: { role: { id: conditionTargetRole.id } },
          orderBy: { id: 'asc' },
        });

      beforeAll(async () => {
        const { adminRoles } = await seed(ctx.server, {
          adminRoles: [
            // `confirmed` is held only under a condition the engine does not know, so it grants nothing
            {
              name: 'ceiling-unknown-condition-requester-role',
              code: 'ceiling-unknown-condition-requester-role',
              description: 'Holds a permission only under an unregistered condition',
              permissions: [
                { action: 'admin::roles.read', subject: null, conditions: [], properties: {} },
                { action: 'admin::roles.update', subject: null, conditions: [], properties: {} },
              ],
            },
            {
              name: 'ceiling-unknown-condition-target-role',
              description: 'Role edited by the requester',
              permissions: [
                {
                  action: READ_ACTION,
                  subject: SUBJECT,
                  conditions: ['admin::is-creator'],
                  properties: { fields: ['confirmed'] },
                },
              ],
            },
          ],
          adminUsers: [conditionRequester],
        });
        const [conditionRequesterRole] = adminRoles;
        [, conditionTargetRole] = adminRoles;

        // Inserted directly: saving through the API strips unregistered conditions
        await queryDb(ctx.server, 'admin::permission', 'create', {
          data: {
            action: READ_ACTION,
            subject: SUBJECT,
            properties: { fields: ['confirmed'] },
            conditions: [UNKNOWN_CONDITION],
            actionParameters: {},
            role: conditionRequesterRole.id,
          },
        });

        // Inserted directly: the engine registers it as `<action>?from=1`, which grants nothing
        await queryDb(ctx.server, 'admin::permission', 'create', {
          data: {
            action: READ_ACTION,
            subject: SUBJECT,
            properties: { fields: ['blocked'] },
            conditions: [],
            actionParameters: { from: 1 },
            role: conditionRequesterRole.id,
          },
        });

        rqConditionRequester = asRq(await createAdminClient(ctx.server, conditionRequester));
      });

      test('Cannot grant a permission held only under an unregistered condition', async () => {
        const before = await findConditionTargetPermissions();
        expect(before).toHaveLength(1);
        expect(before[0].conditions).toEqual(['admin::is-creator']);

        const permission = {
          action: READ_ACTION,
          subject: SUBJECT,
          properties: { fields: ['confirmed'] },
          conditions: [UNKNOWN_CONDITION],
        };

        const res = await rqConditionRequester({
          url: `/admin/roles/${conditionTargetRole.id}/permissions`,
          method: 'PUT',
          body: { permissions: [permission] },
        });

        expect(res.statusCode).toBe(403);
        expect(res.body.error.details.permissions).toEqual([permission]);
        expect(await findConditionTargetPermissions()).toEqual(before);
      });

      test('Cannot grant a permission held only with action parameters', async () => {
        const before = await findConditionTargetPermissions();
        const permission = {
          action: READ_ACTION,
          subject: SUBJECT,
          properties: { fields: ['blocked'] },
          conditions: [],
        };

        const res = await rqConditionRequester({
          url: `/admin/roles/${conditionTargetRole.id}/permissions`,
          method: 'PUT',
          body: { permissions: [permission] },
        });

        expect(res.statusCode).toBe(403);
        expect(res.body.error.details.permissions).toEqual([permission]);
        expect(await findConditionTargetPermissions()).toEqual(before);
      });

      test('Can grant a permission with the same action parameters it is held with', async () => {
        const permission = {
          action: READ_ACTION,
          subject: SUBJECT,
          properties: { fields: ['blocked'] },
          conditions: [],
          actionParameters: { from: 1 },
        };

        const res = await rqConditionRequester({
          url: `/admin/roles/${conditionTargetRole.id}/permissions`,
          method: 'PUT',
          body: { permissions: [permission] },
        });

        expect(res.statusCode).toBe(200);

        const after = await findConditionTargetPermissions();
        expect(after).toHaveLength(1);
        expect(after[0]).toMatchObject(permission);

        // Other parameters are another ability
        const otherRes = await rqConditionRequester({
          url: `/admin/roles/${conditionTargetRole.id}/permissions`,
          method: 'PUT',
          body: { permissions: [{ ...permission, actionParameters: { from: 2 } }] },
        });

        expect(otherRes.statusCode).toBe(403);
        expect(await findConditionTargetPermissions()).toEqual(after);
      });
    });
  });
});
