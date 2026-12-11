import { describe, test, expect, expectTypeOf, vi, beforeEach, afterEach } from 'vitest';
import _ from 'lodash';
import { queryParams, errors } from '@strapi/utils';
import constants from '../constants';
import permissionDomain, {
  create as createPermission,
  toPermission,
} from '../../domain/permission';
import roleContentType from '../../content-types/Role';
import roleService from '../role';
import { getPermissionsWithNestedFields } from '../content-type';
import * as permissionQueries from '../permission/queries';

const {
  sanitizeRole,
  create,
  findOne,
  findOneWithUsersCount,
  find,
  findAllWithUsersCount,
  update,
  count,
  deleteByIds,
  getUsersCount,
  createRolesIfNoneExist,
  displayWarningIfNoSuperAdmin,
  addPermissions,
  assignPermissions,
  checkPermissionsCeiling,
  resetSuperAdminPermissions,
} = roleService;

const { SUPER_ADMIN_CODE } = constants;

const strapiMock = {
  get(name: string) {
    if (name === 'query-params') {
      const transformer = queryParams.createTransformer({
        getModel(name: string) {
          return strapi.getModel(name as any);
        },
      });

      return {
        transform: transformer.transformQueryParams,
      };
    }
  },
};

describe('Role', () => {
  describe('create', () => {
    test('Creates a role', async () => {
      const dbCreate = vi.fn(({ data }) => Promise.resolve(data));
      const dbCount = vi.fn(() => Promise.resolve(0));

      global.strapi = {
        ...strapiMock,
        db: { query: () => ({ create: dbCreate, count: dbCount }) },
        eventHub: {
          emit: vi.fn(),
        },
      } as any;

      const input = {
        name: 'super_admin',
        description: "Have all permissions. Can't be delete",
        code: 'super-admin',
      };

      const createdRole = await create(input);

      expect(dbCreate).toHaveBeenCalledWith({ data: input });
      expect(createdRole).toStrictEqual(input);
    });

    test('Keeps the generated code within 255 characters for a long name', async () => {
      const dbCreate = vi.fn(({ data }) => Promise.resolve(data));
      const dbCount = vi.fn(() => Promise.resolve(0));

      global.strapi = {
        ...strapiMock,
        db: { query: () => ({ create: dbCreate, count: dbCount }) },
        eventHub: {
          emit: vi.fn(),
        },
      } as any;

      // A valid 255-character name: kebab-casing inserts a dash between letters and digits, so it grows to 425
      const name = 'a1'.repeat(85) + 'b'.repeat(85);

      const createdRole = await create({ name });

      expect(createdRole.code.length).toBeLessThanOrEqual(255);
      // The truncated prefix keeps its kebab-case shape and never leaves a dangling dash
      expect(createdRole.code).toMatch(/^a-1-a-1-[a-z0-9-]*[a-z0-9]-[0-9a-z]+$/);
      expect(createdRole.code).not.toContain('--');
    });
  });

  describe('findOne', () => {
    test('Finds a role', async () => {
      const role = {
        id: 1,
        name: 'super_admin',
        description: "Have all permissions. Can't be delete",
      };
      const dbFindOne = vi.fn(({ where: { id } }) =>
        Promise.resolve([role].find((candidate) => candidate.id === id))
      );

      global.strapi = {
        ...strapiMock,
        db: { query: () => ({ findOne: dbFindOne }) },
      } as any;

      const foundRole = await findOne({ id: role.id });

      expect(dbFindOne).toHaveBeenCalledWith({ where: { id: role.id } });
      expect(foundRole).toStrictEqual(role);
    });

    test('Finds a role with usersCount', async () => {
      const role = {
        id: 1,
        name: 'super_admin',
        description: "Have all permissions. Can't be delete",
        usersCount: 0,
      };
      const dbFindOne = vi.fn(({ where: { id } }) =>
        Promise.resolve([_.omit(role, ['usersCount'])].find((candidate) => candidate.id === id))
      );
      const dbCount = vi.fn(() => Promise.resolve(0));
      global.strapi = {
        ...strapiMock,
        db: { query: () => ({ findOne: dbFindOne, count: dbCount }) },
      } as any;

      const foundRole = await findOneWithUsersCount({ id: role.id });

      expect(dbFindOne).toHaveBeenCalledWith({ where: { id: role.id } });
      expect(dbCount).toHaveBeenCalledWith({ where: { roles: { id: role.id } } });
      expect(foundRole).toStrictEqual(role);
    });
  });

  describe('find', () => {
    test('Finds roles', async () => {
      const roles = [
        {
          id: 1,
          name: 'super_admin',
          description: "Have all permissions. Can't be delete",
        },
      ];

      const dbFind = vi.fn(() => Promise.resolve(roles));

      global.strapi = {
        ...strapiMock,
        db: { query: () => ({ findMany: dbFind }) },
      } as any;

      // @ts-expect-error - fix types
      const foundRoles = await find();

      expect(dbFind).toHaveBeenCalledWith({ where: {} });
      expect(foundRoles).toStrictEqual(roles);
    });
  });

  describe('findAll', () => {
    test('Finds all roles', async () => {
      const roles = [
        {
          id: 1,
          name: 'super_admin',
          description: "Have all permissions. Can't be delete",
          usersCount: 0,
        },
      ];
      const dbCount = vi.fn(() => Promise.resolve(0));
      const findMany = vi.fn(() => Promise.resolve(roles));

      global.strapi = {
        ...strapiMock,
        getModel: () => roleContentType,
        db: { query: () => ({ count: dbCount, findMany }) },
      } as any;

      const params = {
        where: {
          $and: [
            {
              name: {
                $contains: 'super_admin',
              },
            },
          ],
        },
      };

      const foundRoles = await findAllWithUsersCount(params);

      expect(findMany).toHaveBeenCalledWith(params);
      expect(foundRoles).toStrictEqual(roles);
    });
  });

  describe('update', () => {
    test('Updates a role', async () => {
      const role = {
        id: 1,
        name: 'super_admin',
        description: 'AAA',
      };

      const expectedUpdatedRole = {
        id: 1,
        name: 'super_admin_updated',
        description: 'AAA_updated',
      };

      const dbUpdate = vi.fn(() => Promise.resolve(expectedUpdatedRole));
      const dbCount = vi.fn(() => Promise.resolve(0));

      global.strapi = {
        db: { query: () => ({ update: dbUpdate, count: dbCount }) },
        eventHub: {
          emit: vi.fn(),
        },
      } as any;

      const updatedRole = await update(
        {
          id: role.id,
        },
        {
          name: expectedUpdatedRole.name,
          description: expectedUpdatedRole.description,
        }
      );

      expect(dbUpdate).toHaveBeenCalledWith({
        where: {
          id: role.id,
        },
        data: {
          name: expectedUpdatedRole.name,
          description: expectedUpdatedRole.description,
        },
      });

      expect(updatedRole).toStrictEqual(expectedUpdatedRole);
    });

    test('Cannot update code of super admin role', async () => {
      const dbUpdate = vi.fn();
      const dbFind = vi.fn(() => [{ id: '1' }]);
      const dbFindOne = vi.fn(() => ({ id: '1', code: SUPER_ADMIN_CODE }));
      const badRequest = vi.fn(() => {});

      global.strapi = {
        db: { query: () => ({ find: dbFind, findOne: dbFindOne, update: dbUpdate }) },
        admin: { config: { superAdminCode: SUPER_ADMIN_CODE } },
        errors: { badRequest },
        eventHub: {
          emit: vi.fn(),
        },
      } as any;

      await update({ id: 1 }, { code: 'new_code' });

      expect(dbUpdate).toHaveBeenCalledWith({ where: { id: 1 }, data: {} });
    });
  });

  describe('count', () => {
    test('getUsersCount', async () => {
      const roleId = 1;
      const dbCount = vi.fn(() => Promise.resolve(0));
      global.strapi = {
        db: { query: () => ({ count: dbCount }) },
      } as any;

      const usersCount = await getUsersCount(roleId);

      expect(dbCount).toHaveBeenCalledWith({ where: { roles: { id: roleId } } });
      expect(usersCount).toEqual(0);
    });
  });

  describe('delete', () => {
    test('Delete a role', async () => {
      const role = {
        id: 3,
        name: 'admin',
        description: 'Description',
        users: [],
      };
      const dbCount = vi.fn(() => Promise.resolve(0));
      const dbFindOne = vi.fn(() => ({ id: 1, code: SUPER_ADMIN_CODE }));
      const dbDelete = vi.fn(() => Promise.resolve(role));
      const dbDeleteByRolesIds = vi.fn(() => Promise.resolve());

      global.strapi = {
        db: { query: () => ({ delete: dbDelete, count: dbCount, findOne: dbFindOne }) },
        store: () => ({
          get: () => ({
            providers: {
              defaultRole: null,
            },
          }),
        }),
        admin: {
          services: {
            permission: { deleteByRolesIds: dbDeleteByRolesIds },
          },
          config: { superAdminCode: SUPER_ADMIN_CODE },
        },
        eventHub: {
          emit: vi.fn(),
        },
      } as any;

      const deletedRoles = await deleteByIds([role.id]);

      expect(dbCount).toHaveBeenCalledWith({ where: { roles: { id: role.id } } });
      expect(dbDelete).toHaveBeenCalledWith({ where: { id: role.id } });

      expect(deletedRoles).toStrictEqual([role]);
    });

    test('Delete two roles', async () => {
      const roles = [
        {
          id: 1,
          name: 'admin 1',
          description: 'Description',
          users: [],
        },
        {
          id: 2,
          name: 'admin 2',
          description: 'Description',
          users: [],
        },
      ];
      const dbCount = vi.fn(() => Promise.resolve(0));
      const dbFindOne = vi.fn(() => ({ id: 3, code: SUPER_ADMIN_CODE }));
      const rolesIds = roles.map((r) => r.id);
      const dbDelete = vi
        .fn()
        .mockImplementationOnce(() => Promise.resolve(roles[0]))
        .mockImplementationOnce(() => Promise.resolve(roles[1]));

      const dbGetUsersCount = vi.fn(() => Promise.resolve(0));
      const dbDeleteByRolesIds = vi.fn(() => Promise.resolve());

      global.strapi = {
        db: { query: () => ({ delete: dbDelete, count: dbCount, findOne: dbFindOne }) },
        store: () => ({
          get: () => ({
            providers: {
              defaultRole: null,
            },
          }),
        }),
        admin: {
          services: {
            permission: { deleteByRolesIds: dbDeleteByRolesIds },
            role: { getUsersCount: dbGetUsersCount },
          },
          config: { superAdminCode: SUPER_ADMIN_CODE },
        },
        eventHub: {
          emit: vi.fn(),
        },
      } as any;

      const deletedRoles = await deleteByIds(rolesIds);

      expect(dbCount).toHaveBeenNthCalledWith(1, { where: { roles: { id: rolesIds[0] } } });
      expect(dbCount).toHaveBeenNthCalledWith(2, { where: { roles: { id: rolesIds[1] } } });
      expect(dbCount).toHaveBeenCalledTimes(2);
      expect(dbDelete).toHaveBeenNthCalledWith(1, { where: { id: rolesIds[0] } });
      expect(dbDelete).toHaveBeenNthCalledWith(2, { where: { id: rolesIds[1] } });
      expect(deletedRoles).toStrictEqual(roles);
    });

    test('Cannot delete super admin role', async () => {
      const dbFind = vi.fn(() => [{ id: '1' }]);
      const dbFindOne = vi.fn(() => ({ id: '1', code: SUPER_ADMIN_CODE }));

      global.strapi = {
        db: {
          query: () => ({ find: dbFind, findOne: dbFindOne }),
        },
        store: () => ({
          get: () => ({
            providers: {
              defaultRole: null,
            },
          }),
        }),
        admin: { config: { superAdminCode: SUPER_ADMIN_CODE } },
      } as any;

      await expect(() => deleteByIds([1])).rejects.toThrowError(
        'You cannot delete the super admin role'
      );
    });

    test('Cannot delete a role attached to some user', async () => {
      const dbFind = vi.fn(() => []);
      const dbFindOne = vi.fn(() => ({}));
      const dbCount = vi.fn(() => 2);

      global.strapi = {
        db: { query: () => ({ find: dbFind, findOne: dbFindOne, count: dbCount }) },
        store: () => ({
          get: () => ({
            providers: {
              defaultRole: null,
            },
          }),
        }),
        admin: { config: { superAdminCode: SUPER_ADMIN_CODE } },
      } as any;

      await expect(() => deleteByIds([1])).rejects.toThrowError(
        'Some roles are still assigned to some users'
      );
    });
  });

  describe('Count roles', () => {
    test('Count roles without params', async () => {
      const dbCount = vi.fn(() => Promise.resolve(2));
      global.strapi = {
        db: { query: () => ({ count: dbCount }) },
      } as any;

      const amount = await count();

      expect(amount).toBe(2);
      expect(dbCount).toHaveBeenCalledWith({});
    });

    test('Count roles with params', async () => {
      const dbCount = vi.fn(() => Promise.resolve(2));
      global.strapi = {
        db: { query: () => ({ count: dbCount }) },
      } as any;

      const params = { foo: 'bar' };
      const amount = await count(params);

      expect(amount).toBe(2);
      expect(dbCount).toHaveBeenCalledWith(params);
    });
  });

  describe('createRolesIfNoneExist', () => {
    test("Don't create roles if one already exist", async () => {
      const count = vi.fn(() => Promise.resolve(1));
      const create = vi.fn();
      global.strapi = {
        db: { query: () => ({ count, create }) },
      } as any;
      await createRolesIfNoneExist();

      expect(create).toHaveBeenCalledTimes(0);
    });

    test('Create 3 roles if none exist', async () => {
      const actions = [
        {
          actionId: 'action-1',
          subjects: ['country'],
          section: 'contentTypes',
          options: {
            applyToProperties: ['fields'],
          },
        },
      ];

      const permissions = [
        {
          action: 'action-1',
          actionParameters: {},
          subject: 'country',
          properties: { fields: ['name'] },
          conditions: [],
        },
      ];

      const defaultPermissions = [
        {
          action: 'plugin::upload.read',
          actionParameters: {},
          conditions: ['admin::is-creator'],
          properties: {},
          subject: null,
        },
        {
          action: 'plugin::upload.configure-view',
          actionParameters: {},
          conditions: [],
          properties: {},
          subject: null,
        },
        {
          action: 'plugin::upload.assets.create',
          actionParameters: {},
          conditions: [],
          properties: {},
          subject: null,
        },
        {
          action: 'plugin::upload.assets.update',
          actionParameters: {},
          conditions: ['admin::is-creator'],
          properties: {},
          subject: null,
        },
        {
          action: 'plugin::upload.assets.download',
          actionParameters: {},
          conditions: [],
          properties: {},
          subject: null,
        },
        {
          action: 'plugin::upload.assets.copy-link',
          actionParameters: {},
          conditions: [],
          properties: {},
          subject: null,
        },
      ];

      const count = vi.fn(() => Promise.resolve(0));
      let id = 1;
      const create = vi.fn(({ data }) => {
        const res = { ...data, id };
        id += 1;
        return res;
      });
      const values = vi.fn(() => actions);
      const createMany = vi.fn();
      const assignARoleToAll = vi.fn();
      const getPermissionsWithNestedFields = vi.fn(() => permissions.map(createPermission)); // cloned, otherwise it is modified inside createRolesIfNoneExist()

      global.strapi = {
        contentTypes: {
          'plugin::users-permissions.role': {
            uid: 'plugin::users-permissions.role',
            pluginOptions: { 'content-manager': { visible: false } },
          },
        },
        db: { query: () => ({ count, create }) },
        admin: {
          services: {
            permission: {
              actionProvider: { values },
              createMany,
              conditionProvider: { has: () => true },
            },
            condition: { isValidCondition: () => true },
            'content-type': { getPermissionsWithNestedFields },
            user: { assignARoleToAll },
          },
        },
        eventHub: {
          emit: vi.fn(),
        },
      } as any;

      await createRolesIfNoneExist();

      expect(create).toHaveBeenCalledTimes(3);

      expect(create).toHaveBeenNthCalledWith(1, {
        data: {
          name: 'Super Admin',
          code: 'strapi-super-admin',
          description: 'Super Admins can access and manage all features and settings.',
        },
      });

      expect(assignARoleToAll).toHaveBeenCalledWith(1);

      expect(create).toHaveBeenNthCalledWith(2, {
        data: {
          name: 'Editor',
          code: 'strapi-editor',
          description: 'Editors can manage and publish contents including those of other users.',
        },
      });

      expect(create).toHaveBeenNthCalledWith(3, {
        data: {
          name: 'Author',
          code: 'strapi-author',
          description: 'Authors can manage the content they have created.',
        },
      });

      expect(getPermissionsWithNestedFields).toHaveBeenCalledWith(actions, {
        restrictedSubjects: ['plugin::users-permissions.user', 'plugin::users-permissions.role'],
      });

      expect(createMany).toHaveBeenCalledTimes(2);

      expect(createMany).toHaveBeenNthCalledWith(
        1,
        [
          ...permissions,
          ...defaultPermissions.map((d) => ({
            ...d,
            conditions: [],
          })),
        ].map((p) => ({ ...p, role: 2 }))
      );

      expect(createMany).toHaveBeenNthCalledWith(
        2,
        [{ ...permissions[0], conditions: ['admin::is-creator'] }, ...defaultPermissions].map(
          (p) => ({ ...p, role: 3 })
        )
      );
    });
  });

  describe('createRolesIfNoneExist default role permissions hook', () => {
    const DELETE = 'plugin::content-manager.explorer.delete';
    const PUBLISH = 'plugin::content-manager.explorer.publish';
    const addLocales = vi.fn(async (permissions: any[]) =>
      permissions.map((permission) => ({
        ...permission,
        properties: { ...permission.properties, locales: ['en'] },
      }))
    );

    afterEach(() => {
      roleService.hooks.willCreateDefaultRolePermissions.delete(addLocales);
    });

    const setupSeeding = () => {
      const actions = [
        { actionId: DELETE, subjects: ['country'], section: 'contentTypes', options: {} },
        { actionId: PUBLISH, subjects: ['country'], section: 'contentTypes', options: {} },
      ];
      const permissions = actions.map(({ actionId }) =>
        createPermission({ action: actionId, subject: 'country' })
      );

      let id = 1;
      const create = vi.fn(({ data }) => {
        const res = { ...data, id };
        id += 1;
        return res;
      });
      const createMany = vi.fn();
      const warn = vi.fn();

      global.strapi = {
        contentTypes: {},
        db: { query: () => ({ count: vi.fn(() => Promise.resolve(0)), create }) },
        log: { warn },
        admin: {
          services: {
            permission: {
              actionProvider: { values: vi.fn(() => actions) },
              createMany,
              conditionProvider: { has: () => true },
            },
            condition: { isValidCondition: () => true },
            'content-type': {
              getPermissionsWithNestedFields: vi.fn(() => permissions.map(createPermission)),
            },
            user: { assignARoleToAll: vi.fn() },
          },
        },
        eventHub: { emit: vi.fn() },
      } as any;

      // The content-type permissions stored for the role created in that position (Editor: 0)
      const contentTypePermissions = (call: number) =>
        createMany.mock.calls[call][0]
          .filter(({ subject }: { subject: string | null }) => subject === 'country')
          .map(({ action, properties, conditions, role }: any) => ({
            action,
            properties,
            conditions,
            role,
          }));

      return { permissions, warn, contentTypePermissions };
    };

    test('Stores the content-type permissions the hook returns, for the Editor and the Author', async () => {
      roleService.hooks.willCreateDefaultRolePermissions.register(addLocales);
      const { permissions, warn, contentTypePermissions } = setupSeeding();

      await createRolesIfNoneExist();

      expect(addLocales).toHaveBeenCalledTimes(1);
      expect(addLocales).toHaveBeenCalledWith(permissions);
      expect(warn).not.toHaveBeenCalled();

      expect(contentTypePermissions(0)).toEqual([
        { action: DELETE, properties: { locales: ['en'] }, conditions: [], role: 2 },
        { action: PUBLISH, properties: { locales: ['en'] }, conditions: [], role: 2 },
      ]);
      expect(contentTypePermissions(1)).toEqual([
        {
          action: DELETE,
          properties: { locales: ['en'] },
          conditions: ['admin::is-creator'],
          role: 3,
        },
      ]);
    });

    describe('Stores the content-type permissions as built, with a warning, when a handler', () => {
      const asBuilt = {
        editor: [
          { action: DELETE, properties: {}, conditions: [], role: 2 },
          { action: PUBLISH, properties: {}, conditions: [], role: 2 },
        ],
        author: [{ action: DELETE, properties: {}, conditions: ['admin::is-creator'], role: 3 }],
      };

      const failingHandlers = {
        throws: vi.fn(async (permissions: any[]) => {
          // Changes its input before it fails
          permissions.forEach((permission) => {
            permission.properties.locales = ['en'];
          });

          throw new Error('handler failure');
        }),
        'returns no array': vi.fn(async () => undefined),
        'returns an array with a value that is not a permission': vi.fn(async () => [null]),
      };

      afterEach(() => {
        Object.values(failingHandlers).forEach((handler) =>
          roleService.hooks.willCreateDefaultRolePermissions.delete(handler)
        );
      });

      test.each(Object.entries(failingHandlers))('%s', async (_, handler) => {
        roleService.hooks.willCreateDefaultRolePermissions.register(handler);
        const { warn, contentTypePermissions } = setupSeeding();

        await createRolesIfNoneExist();

        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0][0]).toMatch(/willCreateDefaultRolePermissions/);
        expect(contentTypePermissions(0)).toEqual(asBuilt.editor);
        expect(contentTypePermissions(1)).toEqual(asBuilt.author);
      });
    });
  });

  describe('displayWarningIfNoSuperAdmin', () => {
    test('superAdmin role exists & a user is superAdmin', async () => {
      const findOne = vi.fn(() => ({ id: 1 }));
      const count = vi.fn(() => Promise.resolve(1));
      const exists = vi.fn(() => Promise.resolve(true));
      const warn = vi.fn();

      global.strapi = {
        db: { query: () => ({ findOne, count }) },
        admin: { services: { user: { exists } } },
        log: { warn },
      } as any;

      await displayWarningIfNoSuperAdmin();

      expect(warn).toHaveBeenCalledTimes(0);
    });

    test("superAdmin role doesn't exist", async () => {
      const findOne = vi.fn(() => undefined);
      const count = vi.fn(() => Promise.resolve(0));
      const exists = vi.fn(() => Promise.resolve(false));
      const warn = vi.fn();

      global.strapi = {
        db: { query: () => ({ findOne, count }) },
        admin: { services: { user: { exists } } },
        log: { warn },
      } as any;

      await displayWarningIfNoSuperAdmin();

      expect(warn).toHaveBeenCalledWith("Your application doesn't have a super admin role.");
    });

    test('superAdmin role exist & no user is superAdmin', async () => {
      const findOne = vi.fn(() => ({ id: 1 }));
      const count = vi.fn(() => Promise.resolve(0));
      const exists = vi.fn(() => Promise.resolve(true));
      const warn = vi.fn();

      global.strapi = {
        db: { query: () => ({ findOne, count }) },
        admin: { services: { user: { exists } } },
        log: { warn },
      } as any;

      await displayWarningIfNoSuperAdmin();

      expect(warn).toHaveBeenCalledWith("Your application doesn't have a super admin user.");
    });
  });

  describe('resetSuperAdminPermissions', () => {
    test('No superAdmin role exist', async () => {
      const getSuperAdmin = vi.fn(() => Promise.resolve(undefined));
      const createMany = vi.fn();

      global.strapi = {
        db: { query: () => ({ createMany }) },
        admin: { services: { role: { getSuperAdmin } } },
      } as any;

      await resetSuperAdminPermissions();

      expect(createMany).toHaveBeenCalledTimes(0);
    });

    test('Reset super admin permissions', async () => {
      const roleId = 1;
      const actions = [
        {
          actionId: 'action-1',
          subjects: ['country'],
          section: 'contentTypes',
          options: {
            applyToProperties: ['fields'],
          },
        },
        {
          actionId: 'action-test2',
          subjects: ['test-subject1', 'test-subject2'],
          section: 'settings',
        },
        {
          actionId: 'action-test3',
          subjects: null,
          section: 'plugin',
        },
      ];
      const permissions = [
        {
          action: 'action-1',
          actionParameters: {},
          subject: 'country',
          properties: { fields: ['name'] },
          conditions: [],
        },
        {
          action: 'action-test2',
          actionParameters: {},
          subject: 'test-subject1',
          properties: {},
          conditions: [],
        },
        {
          action: 'action-test2',
          actionParameters: {},
          subject: 'test-subject2',
          properties: {},
          conditions: [],
        },
        {
          action: 'action-test3',
          actionParameters: {},
          subject: null,
          properties: {},
          conditions: [],
        },
      ];
      const values = vi.fn(() => actions);
      const getAllConditions = vi.fn(() => []);
      const findMany = vi.fn(() => [{ action: 'action-2', id: 2, properties: {} }]);
      const getPermissionsWithNestedFields = vi.fn(() => [
        {
          ...permissions[0],
        },
      ]); // cloned, otherwise it is modified inside resetSuperAdminPermissions()
      const deleteByIds = vi.fn();
      const getSuperAdmin = vi.fn(() => Promise.resolve({ id: roleId }));
      const createMany = vi.fn(() => []);
      const isValidCondition = vi.fn(() => true);

      global.strapi = {
        admin: {
          services: {
            permission: {
              createMany,
              findMany,
              actionProvider: { values },
              conditionProvider: { getAll: getAllConditions },
              deleteByIds,
            },
            condition: { isValidCondition },
            'content-type': { getPermissionsWithNestedFields },
            role: { getSuperAdmin },
            'api-token-admin': { syncPermissionsForRole: vi.fn() },
          },
        },
        eventHub: {
          emit: vi.fn(),
        },
      } as any;

      await resetSuperAdminPermissions();

      expect(deleteByIds).toHaveBeenCalledWith([2]);
      expect(createMany).toHaveBeenCalledWith(
        expect.arrayContaining(
          permissions.map((perm) => ({
            ...perm,
            role: roleId,
          }))
        )
      );
    });

    test('Keeps a contentTypes action whose subject is not a loaded content type when it does not apply to fields', async () => {
      const roleId = 1;
      const actions = [
        {
          actionId: 'plugin::my-plugin.read',
          subjects: ['country', 'plugin::my-plugin.thing'],
          section: 'contentTypes',
          options: { applyToProperties: ['fields'] },
        },
        {
          actionId: 'plugin::my-plugin.sync',
          subjects: ['plugin::my-plugin.thing'],
          section: 'contentTypes',
          options: { applyToProperties: null },
        },
      ];
      const createMany = vi.fn(() => []);

      global.strapi = {
        contentTypes: {
          country: { uid: 'country', attributes: { name: { type: 'text' } } },
        },
        components: {},
        admin: {
          services: {
            permission: {
              createMany,
              findMany: vi.fn(() => []),
              actionProvider: { values: vi.fn(() => actions) },
              conditionProvider: { getAll: vi.fn(() => []) },
              deleteByIds: vi.fn(),
            },
            condition: { isValidCondition: vi.fn(() => true) },
            'content-type': { getPermissionsWithNestedFields },
            role: { getSuperAdmin: vi.fn(() => Promise.resolve({ id: roleId })) },
            'api-token-admin': { syncPermissionsForRole: vi.fn() },
          },
        },
        eventHub: { emit: vi.fn() },
      } as any;

      await resetSuperAdminPermissions();

      expect(createMany).toHaveBeenCalledTimes(1);
      const created = (createMany.mock.calls[0] as unknown[][])[0] as {
        action: string;
        subject: string;
      }[];
      expect(created.map(({ action, subject }) => ({ action, subject }))).toEqual([
        { action: 'plugin::my-plugin.read', subject: 'country' },
        { action: 'plugin::my-plugin.sync', subject: 'plugin::my-plugin.thing' },
      ]);
    });
  });

  describe('Assign permissions', () => {
    test('Delete previous permissions', async () => {
      const createMany = vi.fn(() => Promise.resolve([]));
      const getSuperAdmin = vi.fn(() => Promise.resolve({ id: 0 }));
      const sendDidUpdateRolePermissions = vi.fn();
      const findMany = vi.fn(() => Promise.resolve([{ id: 3 }]));
      const deleteByIds = vi.fn();
      const values = vi.fn(() => []);

      global.strapi = {
        admin: {
          services: {
            metrics: { sendDidUpdateRolePermissions },
            permission: { findMany, createMany, actionProvider: { values }, deleteByIds },
            role: { getSuperAdmin },
            'api-token-admin': { syncPermissionsForRole: vi.fn() },
          },
        },
        eventHub: {
          emit: vi.fn(),
        },
      } as any;

      await assignPermissions(1, []);

      expect(deleteByIds).toHaveBeenCalledWith([3]);
    });

    test('Create new permissions', async () => {
      const permissions = Array(5)
        .fill(0)
        .map((v, i) => ({ action: `action-${i}` }));

      const createMany = vi.fn(() => Promise.resolve([]));
      const getSuperAdmin = vi.fn(() => Promise.resolve({ id: 0 }));
      const sendDidUpdateRolePermissions = vi.fn();
      const findMany = vi.fn(() => Promise.resolve([]));
      const values = vi.fn(() => permissions.map((perm) => ({ actionId: perm.action })));
      const conditionProviderHas = vi.fn((cond) => cond === 'cond');
      const syncPermissionsForRole = vi.fn();

      global.strapi = {
        admin: {
          services: {
            metrics: { sendDidUpdateRolePermissions },
            role: { getSuperAdmin },
            'api-token-admin': { syncPermissionsForRole },
            permission: {
              findMany,
              createMany,
              actionProvider: { values },
              conditionProvider: {
                has: conditionProviderHas,
                values: vi.fn(() => [{ id: 'admin::is-creator' }]),
              },
            },
          },
        },
        eventHub: {
          emit: vi.fn(),
        },
      } as any;

      const permissionsToAssign: any = [...permissions];
      permissionsToAssign[4] = {
        ...permissions[4],
        conditions: ['cond'],
      };

      await assignPermissions(1, permissionsToAssign);

      expect(createMany).toHaveBeenCalledTimes(1);
      expect(createMany).toHaveBeenCalledWith([
        {
          action: 'action-0',
          actionParameters: {},
          conditions: [],
          properties: {},
          role: 1,
          subject: null,
        },
        {
          action: 'action-1',
          actionParameters: {},
          conditions: [],
          properties: {},
          role: 1,
          subject: null,
        },
        {
          action: 'action-2',
          actionParameters: {},
          conditions: [],
          properties: {},
          role: 1,
          subject: null,
        },
        {
          action: 'action-3',
          actionParameters: {},
          conditions: [],
          properties: {},
          role: 1,
          subject: null,
        },
        {
          action: 'action-4',
          actionParameters: {},
          conditions: ['cond'],
          properties: {},
          role: 1,
          subject: null,
        },
      ]);
      expect(syncPermissionsForRole).toHaveBeenCalledTimes(1);
      expect(syncPermissionsForRole).toHaveBeenCalledWith(1);
    });

    test('Filter internal permissions on create', async () => {
      const permissions = [
        { action: `action-0` },
        { action: `action-1` },
        { action: 'action-internal' },
      ] as any;

      const createMany = vi.fn(() => Promise.resolve([]));
      const getSuperAdmin = vi.fn(() => Promise.resolve({ id: 0 }));
      const sendDidUpdateRolePermissions = vi.fn();
      const findMany = vi.fn(() => Promise.resolve([]));
      const values = vi.fn(() => [
        { actionId: 'action-0', section: 'plugins' },
        { actionId: 'action-1', section: 'plugins' },
        { actionId: 'action-internal', section: 'internal' },
      ]);
      const conditionProviderHas = vi.fn((cond) => cond === 'cond');
      const syncPermissionsForRole = vi.fn();

      global.strapi = {
        admin: {
          services: {
            metrics: { sendDidUpdateRolePermissions },
            role: { getSuperAdmin },
            'api-token-admin': { syncPermissionsForRole },
            permission: {
              findMany,
              createMany,
              actionProvider: { values },
              conditionProvider: {
                has: conditionProviderHas,
                values: vi.fn(() => [{ id: 'admin::is-creator' }]),
              },
            },
          },
        },
        eventHub: {
          emit: vi.fn(),
        },
      } as any;

      await assignPermissions(1, permissions);

      expect(createMany).toHaveBeenCalledTimes(1);
      expect(createMany).toHaveBeenCalledWith([
        {
          action: 'action-0',
          actionParameters: {},
          conditions: [],
          properties: {},
          role: 1,
          subject: null,
        },
        {
          action: 'action-1',
          actionParameters: {},
          conditions: [],
          properties: {},
          role: 1,
          subject: null,
        },
      ]);
      expect(syncPermissionsForRole).toHaveBeenCalledTimes(1);
      expect(syncPermissionsForRole).toHaveBeenCalledWith(1);
    });

    test('Filter internal permissions on delete', async () => {
      const permissions = [{ action: `action-0` }, { action: `action-1` }] as any;

      const createMany = vi.fn(() => Promise.resolve(permissions));
      const getSuperAdmin = vi.fn(() => Promise.resolve({ id: 0 }));
      const sendDidUpdateRolePermissions = vi.fn();
      const findMany = vi.fn(() =>
        Promise.resolve([{ action: 'action-internal', id: 1, properties: {} }])
      );
      const deleteByIds = vi.fn();
      const syncPermissionsForRole = vi.fn();
      const values = vi.fn(() => [
        { actionId: 'action-0', section: 'plugins' },
        { actionId: 'action-1', section: 'plugins' },
        { actionId: 'action-internal', section: 'internal' },
      ]);
      const conditionProviderHas = vi.fn((cond) => cond === 'cond');

      global.strapi = {
        admin: {
          services: {
            metrics: { sendDidUpdateRolePermissions },
            role: { getSuperAdmin },
            'api-token-admin': { syncPermissionsForRole },
            permission: {
              deleteByIds,
              findMany,
              createMany,
              actionProvider: { values },
              conditionProvider: {
                has: conditionProviderHas,
                values: vi.fn(() => [{ id: 'admin::is-creator' }]),
              },
            },
          },
        },
        eventHub: {
          emit: vi.fn(),
        },
      } as any;

      const returnedPermissions = await assignPermissions(1, permissions);
      expect(deleteByIds).toHaveBeenCalledTimes(0);
      expect(returnedPermissions).toEqual(permissions);
    });

    test('Does not delete and recreate a permission that only changed order', async () => {
      const createMany = vi.fn(() => Promise.resolve([]));
      const deleteByIds = vi.fn();
      const sendDidUpdateRolePermissions = vi.fn();
      const syncPermissionsForRole = vi.fn();
      const findMany = vi.fn(() =>
        Promise.resolve([
          {
            id: 3,
            action: 'action-0',
            subject: 'api::article.article',
            properties: { fields: ['body', 'title'] },
            conditions: ['admin::has-same-role-as-creator', 'admin::is-creator'],
            actionParameters: {},
            role: { id: 1 },
          },
        ])
      );

      global.strapi = {
        admin: {
          services: {
            metrics: { sendDidUpdateRolePermissions },
            role: { getSuperAdmin: vi.fn(() => Promise.resolve({ id: 0 })) },
            'api-token-admin': { syncPermissionsForRole },
            permission: {
              findMany,
              createMany,
              deleteByIds,
              actionProvider: {
                values: vi.fn(() => [
                  {
                    actionId: 'action-0',
                    section: 'contentTypes',
                    subjects: ['api::article.article'],
                  },
                ]),
              },
            },
          },
        },
        eventHub: {
          emit: vi.fn(),
        },
      } as any;

      await assignPermissions(1, [
        {
          action: 'action-0',
          subject: 'api::article.article',
          properties: { fields: ['title', 'body'] },
          conditions: ['admin::is-creator', 'admin::has-same-role-as-creator'],
        },
      ] as any);

      expect(deleteByIds).not.toHaveBeenCalled();
      expect(createMany).not.toHaveBeenCalled();
      expect(sendDidUpdateRolePermissions).not.toHaveBeenCalled();
      expect(syncPermissionsForRole).not.toHaveBeenCalled();
    });
  });

  describe('assignPermissions diff', () => {
    type StoredPermission = Record<string, any>;

    // The comparison `assignPermissions` used before it keyed each permission once: a pairwise
    // `differenceWith` over `_.isEqual` on the normalized comparable fields. Kept here as the
    // oracle the linear diff has to match.
    const normalizeSets = (value: unknown): unknown => {
      if (Array.isArray(value)) {
        return value.every((item) => typeof item === 'string') ? [...new Set(value)].sort() : value;
      }
      if (_.isPlainObject(value)) {
        return _.mapValues(value as Record<string, unknown>, normalizeSets);
      }
      return value;
    };
    const referenceEqual = (p1: StoredPermission, p2: StoredPermission) =>
      p1.action === p2.action &&
      _.isEqual(
        JSON.parse(
          JSON.stringify(
            normalizeSets(
              _.pick(p1, ['conditions', 'properties', 'subject', 'action', 'actionParameters'])
            )
          )
        ),
        JSON.parse(
          JSON.stringify(
            normalizeSets(
              _.pick(p2, ['conditions', 'properties', 'subject', 'action', 'actionParameters'])
            )
          )
        )
      );
    const referenceDiff = (left: StoredPermission[], right: StoredPermission[]) =>
      _.differenceWith(left, right, referenceEqual);

    const ACTIONS = [
      { actionId: 'action-0', section: 'contentTypes', subjects: ['api::article.article'] },
      { actionId: 'action-1', section: 'plugins' },
      { actionId: 'action-internal', section: 'internal' },
    ];

    const run = async (wanted: any[], stored: StoredPermission[]) => {
      const createMany = vi.fn((permissions: any[]) => Promise.resolve(permissions));
      const deleteByIds = vi.fn();

      global.strapi = {
        admin: {
          services: {
            metrics: { sendDidUpdateRolePermissions: vi.fn() },
            role: { getSuperAdmin: vi.fn(() => Promise.resolve({ id: 0 })) },
            'api-token-admin': { syncPermissionsForRole: vi.fn() },
            permission: {
              findMany: vi.fn(() => Promise.resolve(stored)),
              createMany,
              deleteByIds,
              actionProvider: { values: vi.fn(() => ACTIONS) },
              conditionProvider: { has: vi.fn(() => true), values: vi.fn(() => []) },
            },
          },
        },
        eventHub: { emit: vi.fn() },
      } as any;

      await assignPermissions(1, wanted);

      return {
        added: (createMany.mock.calls[0]?.[0] ?? []) as StoredPermission[],
        deletedIds: (deleteByIds.mock.calls[0]?.[0] ?? []) as number[],
      };
    };

    const stored = (id: number, permission: StoredPermission) => ({
      actionParameters: {},
      conditions: [],
      properties: {},
      subject: null,
      role: { id: 1 },
      ...permission,
      id,
    });

    test('Ignores key order, in nested properties too', async () => {
      const { added, deletedIds } = await run(
        [
          {
            action: 'action-0',
            subject: 'api::article.article',
            properties: { locales: ['en'], fields: { b: ['x'], a: ['y'] } },
          },
        ],
        [
          stored(1, {
            subject: 'api::article.article',
            action: 'action-0',
            properties: { fields: { a: ['y'], b: ['x'] }, locales: ['en'] },
          }),
        ]
      );

      expect(added).toEqual([]);
      expect(deletedIds).toEqual([]);
    });

    test('Ignores the order and duplicates of set-like arrays', async () => {
      const { added, deletedIds } = await run(
        [
          {
            action: 'action-0',
            subject: 'api::article.article',
            properties: { fields: ['b', 'a', 'b'] },
            conditions: ['two', 'one'],
          },
        ],
        [
          stored(1, {
            action: 'action-0',
            subject: 'api::article.article',
            properties: { fields: ['a', 'b'] },
            conditions: ['one', 'two', 'one'],
          }),
        ]
      );

      expect(added).toEqual([]);
      expect(deletedIds).toEqual([]);
    });

    test('Keeps null, an empty array and a missing key apart', async () => {
      const wantedPermissions = [
        { action: 'action-0', subject: 'api::article.article', properties: { fields: null } },
        { action: 'action-0', subject: 'api::article.article', properties: { fields: [] } },
        { action: 'action-0', subject: 'api::article.article', properties: {} },
      ];
      const storedPermissions = wantedPermissions.map((permission, index) =>
        stored(index + 1, permission)
      );

      // Each variant matches only itself
      const same = await run(wantedPermissions, storedPermissions);
      expect(same.added).toEqual([]);
      expect(same.deletedIds).toEqual([]);

      // Dropping one from the wanted list deletes exactly the stored variant that is now absent
      for (let missing = 0; missing < 3; missing += 1) {
        const wanted = wantedPermissions.filter((_permission, index) => index !== missing);
        const { added, deletedIds } = await run(wanted, storedPermissions);

        expect(added).toEqual([]);
        expect(deletedIds).toEqual([missing + 1]);
      }
    });

    test('Keeps the order of arrays that do not only hold strings', async () => {
      const { added, deletedIds } = await run(
        [
          {
            action: 'action-0',
            subject: 'api::article.article',
            properties: { fields: [{ a: 1 }, { b: 2 }] },
          },
        ],
        [
          stored(1, {
            action: 'action-0',
            subject: 'api::article.article',
            properties: { fields: [{ b: 2 }, { a: 1 }] },
          }),
        ]
      );

      expect(added).toHaveLength(1);
      expect(deletedIds).toEqual([1]);
    });

    test('Treats duplicated permissions like the pairwise comparison', async () => {
      const wanted = [
        { action: 'action-0', subject: 'api::article.article' },
        { action: 'action-0', subject: 'api::article.article' },
        { action: 'action-1' },
      ];
      const storedPermissions = [
        stored(1, { action: 'action-1' }),
        stored(2, { action: 'action-1' }),
        stored(3, { action: 'action-1', conditions: ['cond'] }),
      ];

      const { added, deletedIds } = await run(wanted, storedPermissions);

      // Both duplicates are added (as before), both stored copies of the match are kept
      expect(added.map((permission) => permission.action)).toEqual(['action-0', 'action-0']);
      expect(deletedIds).toEqual([3]);
    });

    test('Never adds or deletes a permission with an internal action', async () => {
      const { added, deletedIds } = await run(
        [{ action: 'action-internal' }, { action: 'action-1' }],
        [stored(1, { action: 'action-internal', conditions: ['stale'] })]
      );

      expect(added.map((permission) => permission.action)).toEqual(['action-1']);
      expect(deletedIds).toEqual([]);
    });

    test('Gives the same permissions to add and delete as the pairwise comparison', async () => {
      const wanted = [
        { action: 'action-0', subject: 'api::article.article', properties: { fields: ['a', 'b'] } },
        { action: 'action-0', subject: 'api::article.article', properties: { fields: ['c'] } },
        { action: 'action-0', subject: 'api::article.article', conditions: ['x', 'y'] },
        { action: 'action-0', subject: 'api::article.article', properties: { locales: null } },
        { action: 'action-0', subject: 'api::article.article', properties: { locales: [] } },
        { action: 'action-1' },
        { action: 'action-1', actionParameters: { a: 1, b: 2 } },
        { action: 'action-1', conditions: ['x'] },
        { action: 'action-internal' },
      ];
      const storedPermissions = [
        stored(1, {
          action: 'action-0',
          subject: 'api::article.article',
          properties: { fields: ['b', 'a'] },
        }),
        stored(2, {
          action: 'action-0',
          subject: 'api::article.article',
          properties: { fields: ['d'] },
        }),
        stored(3, {
          action: 'action-0',
          subject: 'api::article.article',
          conditions: ['y', 'x', 'x'],
        }),
        stored(4, {
          action: 'action-0',
          subject: 'api::article.article',
          properties: { locales: [] },
        }),
        stored(5, { action: 'action-1', actionParameters: { b: 2, a: 1 } }),
        stored(6, { action: 'action-1', conditions: ['x', 'y'] }),
        stored(7, { action: 'action-internal', conditions: ['stale'] }),
      ];

      const withRole = wanted.map((permission) =>
        permissionDomain.create({ ...permission, role: 1 } as any)
      );
      const internal = new Set(['action-internal']);
      const expectedAdded = referenceDiff(withRole, storedPermissions).filter(
        (permission) => !internal.has(permission.action)
      );
      const expectedDeleted = referenceDiff(storedPermissions, withRole).filter(
        (permission) => !internal.has(permission.action)
      );

      const { added, deletedIds } = await run(wanted, storedPermissions);

      expect(expectedAdded.length).toBeGreaterThan(0);
      expect(expectedDeleted.length).toBeGreaterThan(0);
      expect(added).toEqual(expectedAdded);
      expect(deletedIds).toEqual(expectedDeleted.map((permission) => permission.id));
    });
  });

  describe('checkPermissionsCeiling', () => {
    const ROLE_ID = 7;
    const READ = 'plugin::content-manager.explorer.read';
    const CREATE = 'plugin::content-manager.explorer.create';
    const ARTICLE = 'api::article.article';
    const AUTHOR = 'api::author.author';

    const user = { id: 1, roles: [{ code: 'strapi-editor' }] } as any;
    const superAdminUser = { id: 2, roles: [{ code: SUPER_ADMIN_CODE }] } as any;

    const setupStrapi = ({
      userPermissions = [],
      rolePermissions = [],
      localizedSubjects = [],
      registeredConditions,
    }: {
      userPermissions?: any[];
      rolePermissions?: any[];
      localizedSubjects?: string[];
      /** Every condition is registered when not given */
      registeredConditions?: string[];
    } = {}) => {
      const findUserPermissions = vi.fn(() => Promise.resolve(toPermission(userPermissions)));
      const findMany = vi.fn(() => Promise.resolve(toPermission(rolePermissions)));
      const actionProvider = {
        has: () => true,
        appliesToProperty: vi.fn(
          async (property: string, _action: string, subject?: string | null) =>
            property === 'locales' && !!subject && localizedSubjects.includes(subject)
        ),
      };

      const conditionProvider = {
        has: (condition: string) =>
          registeredConditions === undefined || registeredConditions.includes(condition),
      };

      global.strapi = {
        admin: {
          services: {
            permission: { findUserPermissions, findMany, actionProvider, conditionProvider },
          },
        },
      } as any;

      return { findUserPermissions, findMany };
    };

    // Accepted permissions are stored as sent
    const expectAccepted = async (
      requester: Parameters<typeof checkPermissionsCeiling>[0],
      permissions: any[]
    ) => {
      const sent = structuredClone(permissions);

      await expect(checkPermissionsCeiling(requester, ROLE_ID, permissions)).resolves.toEqual(sent);
    };

    const expectForbidden = async (promise: Promise<unknown>, rejectedPermissions: unknown[]) => {
      let error: any;

      try {
        await promise;
      } catch (e) {
        error = e;
      }

      expect(error).toBeInstanceOf(errors.ForbiddenError);
      expect(error.message).toBe('You cannot grant permissions you do not hold yourself');
      expect(error.details).toEqual({ permissions: rejectedPermissions });
    };

    test('Super admins are not checked', async () => {
      const { findUserPermissions, findMany } = setupStrapi();

      await expectAccepted({ user: superAdminUser }, [{ action: READ, subject: ARTICLE }]);

      expect(findUserPermissions).not.toHaveBeenCalled();
      expect(findMany).not.toHaveBeenCalled();
    });

    test('Loads the requester permissions and the current role permissions', async () => {
      const { findUserPermissions, findMany } = setupStrapi({
        userPermissions: [{ action: READ, subject: ARTICLE }],
      });

      await checkPermissionsCeiling({ user }, ROLE_ID, [{ action: READ, subject: ARTICLE }]);

      expect(findUserPermissions).toHaveBeenCalledWith(user);
      expect(findMany).toHaveBeenCalledWith({ where: { role: { id: ROLE_ID } } });
    });

    test('Rejects a permission the requester does not hold (action + subject)', async () => {
      setupStrapi({ userPermissions: [{ action: READ, subject: ARTICLE }] });

      await expectForbidden(
        checkPermissionsCeiling({ user }, ROLE_ID, [
          { action: READ, subject: ARTICLE },
          { action: READ, subject: AUTHOR },
          { action: CREATE, subject: ARTICLE },
        ]),
        [
          { action: READ, subject: AUTHOR, properties: {}, conditions: [] },
          { action: CREATE, subject: ARTICLE, properties: {}, conditions: [] },
        ]
      );
    });

    test('Matches null and undefined subjects', async () => {
      setupStrapi({ userPermissions: [{ action: 'admin::roles.read', subject: null }] });

      await expectAccepted({ user }, [{ action: 'admin::roles.read' }]);
    });

    test('Checks the other properties when a property lists no value', async () => {
      setupStrapi({
        userPermissions: [
          { action: READ, subject: ARTICLE, properties: { fields: ['title'], locales: ['en'] } },
        ],
      });

      await expectForbidden(
        checkPermissionsCeiling({ user }, ROLE_ID, [
          { action: READ, subject: ARTICLE, properties: { fields: ['body'], locales: [] } },
        ]),
        [
          {
            action: READ,
            subject: ARTICLE,
            properties: { fields: ['body'], locales: [] },
            conditions: [],
          },
        ]
      );
    });

    describe('a held permission with no locales key', () => {
      // Stored without a `locales` key, as `assignPermissions` can leave it
      const heldTitle = { action: READ, subject: ARTICLE, properties: { fields: ['title'] } };
      const requestTitle = (locales: string[] | null) => ({
        action: READ,
        subject: ARTICLE,
        properties: { fields: ['title'], locales },
      });
      const rejected = (locales: string[] | null) => ({ ...requestTitle(locales), conditions: [] });

      test('Holds no locale on a localized subject, as i18n enforces it', async () => {
        setupStrapi({ userPermissions: [heldTitle], localizedSubjects: [ARTICLE] });

        await expectForbidden(checkPermissionsCeiling({ user }, ROLE_ID, [requestTitle(null)]), [
          rejected(null),
        ]);
        await expectForbidden(checkPermissionsCeiling({ user }, ROLE_ID, [requestTitle(['fr'])]), [
          rejected(['fr']),
        ]);
      });

      test('Ignores locales on a subject that is not localized', async () => {
        setupStrapi({ userPermissions: [heldTitle] });

        await expectAccepted({ user }, [requestTitle(['fr'])]);
      });

      test('Holds no locale on a token whose owner is a super admin', async () => {
        // i18n's hook never looks at the holder's role, so no `locales` key holds no locale here too
        setupStrapi({ localizedSubjects: [ARTICLE] });

        await expectForbidden(
          checkPermissionsCeiling(
            { tokenPermissions: toPermission([heldTitle]), owner: superAdminUser },
            ROLE_ID,
            [requestTitle(['fr'])]
          ),
          [rejected(['fr'])]
        );
      });

      test('Holds no locale on a token whose owner is not a super admin', async () => {
        setupStrapi({
          userPermissions: [{ action: READ, subject: ARTICLE, properties: { locales: null } }],
          localizedSubjects: [ARTICLE],
        });

        await expectForbidden(
          checkPermissionsCeiling(
            { tokenPermissions: toPermission([heldTitle]), owner: user },
            ROLE_ID,
            [requestTitle(['fr'])]
          ),
          [rejected(['fr'])]
        );
      });
    });

    describe('unregistered conditions', () => {
      const UNKNOWN = 'admin::does-not-exist';
      const IS_CREATOR = 'admin::is-creator';
      const readTitle = (conditions: string[]) => ({
        action: READ,
        subject: ARTICLE,
        properties: { fields: ['title'] },
        conditions,
      });

      const setup = (options: { userPermissions?: any[]; rolePermissions?: any[] }) =>
        setupStrapi({ ...options, registeredConditions: [IS_CREATOR] });

      test('Does not count a held permission under an unregistered condition only', async () => {
        setup({ userPermissions: [readTitle([UNKNOWN])] });

        await expectForbidden(checkPermissionsCeiling({ user }, ROLE_ID, [readTitle([UNKNOWN])]), [
          readTitle([UNKNOWN]),
        ]);
      });

      test('Checks a requested unregistered condition as no condition', async () => {
        // Regression guard: already rejected before, since the held condition differs
        setup({ userPermissions: [readTitle([IS_CREATOR])] });

        await expectForbidden(checkPermissionsCeiling({ user }, ROLE_ID, [readTitle([UNKNOWN])]), [
          readTitle([UNKNOWN]),
        ]);
      });

      test('Ignores a requested unregistered condition next to a held one', async () => {
        setup({ userPermissions: [readTitle([IS_CREATOR])] });

        await expectAccepted({ user }, [readTitle([IS_CREATOR, UNKNOWN])]);
      });

      test('Does not count a held permission with action parameters', async () => {
        // The engine registers it as `<action>?from=1`, which grants nothing on the plain action
        setup({ userPermissions: [{ ...readTitle([]), actionParameters: { from: 1 } }] });

        await expectForbidden(checkPermissionsCeiling({ user }, ROLE_ID, [readTitle([])]), [
          readTitle([]),
        ]);
      });

      test('Lets a permission the role already carries be resent as it is', async () => {
        // Regression guard: the row is left unchanged
        setup({ rolePermissions: [readTitle([UNKNOWN])] });

        await expectAccepted({ user }, [readTitle([UNKNOWN])]);
      });

      test('Lets a permission be resent when it is stored as a row the role carries', async () => {
        // Stored without the unregistered condition, so the row is deleted and re-added as it was
        setup({ rolePermissions: [readTitle([IS_CREATOR])] });

        await expectAccepted({ user }, [readTitle([IS_CREATOR, UNKNOWN])]);
      });
    });

    describe('admin token requesters', () => {
      // Everything a super admin would hold on articles, but not on authors
      const superAdminLikeTokenPermissions = toPermission([
        { action: READ, subject: ARTICLE },
        { action: CREATE, subject: ARTICLE },
        { action: 'admin::roles.update' },
      ]);

      describe('owned by a super admin', () => {
        const owner = superAdminUser;

        test('Checks the token permissions only', async () => {
          const { findUserPermissions, findMany } = setupStrapi();

          await expectForbidden(
            checkPermissionsCeiling(
              { tokenPermissions: superAdminLikeTokenPermissions, owner },
              ROLE_ID,
              [
                { action: READ, subject: ARTICLE },
                { action: READ, subject: AUTHOR },
              ]
            ),
            [{ action: READ, subject: AUTHOR, properties: {}, conditions: [] }]
          );

          expect(findUserPermissions).not.toHaveBeenCalled();
          expect(findMany).toHaveBeenCalledWith({ where: { role: { id: ROLE_ID } } });
        });

        test('Allows permissions the token holds', async () => {
          const { findUserPermissions } = setupStrapi();

          await expectAccepted({ tokenPermissions: superAdminLikeTokenPermissions, owner }, [
            { action: READ, subject: ARTICLE },
            { action: CREATE, subject: ARTICLE, properties: { fields: ['title'] } },
          ]);

          expect(findUserPermissions).not.toHaveBeenCalled();
        });

        test('Rejects everything when the token holds no permission', async () => {
          setupStrapi();

          await expectForbidden(
            checkPermissionsCeiling({ tokenPermissions: [], owner }, ROLE_ID, [
              { action: READ, subject: ARTICLE },
            ]),
            [{ action: READ, subject: ARTICLE, properties: {}, conditions: [] }]
          );
        });
      });

      describe('owned by another admin', () => {
        const owner = user;

        test('Rejects a permission the token holds but its owner no longer does', async () => {
          const { findUserPermissions } = setupStrapi({
            userPermissions: [{ action: READ, subject: ARTICLE }],
          });

          await expectForbidden(
            checkPermissionsCeiling(
              { tokenPermissions: superAdminLikeTokenPermissions, owner },
              ROLE_ID,
              [
                { action: READ, subject: ARTICLE },
                { action: CREATE, subject: ARTICLE },
              ]
            ),
            [{ action: CREATE, subject: ARTICLE, properties: {}, conditions: [] }]
          );

          expect(findUserPermissions).toHaveBeenCalledWith(owner);
        });

        test('Rejects a permission the owner holds but the token does not', async () => {
          setupStrapi({ userPermissions: [{ action: READ, subject: AUTHOR }] });

          await expectForbidden(
            checkPermissionsCeiling(
              { tokenPermissions: superAdminLikeTokenPermissions, owner },
              ROLE_ID,
              [{ action: READ, subject: AUTHOR }]
            ),
            [{ action: READ, subject: AUTHOR, properties: {}, conditions: [] }]
          );
        });

        test('Lists a permission both lack once', async () => {
          setupStrapi({ userPermissions: [{ action: READ, subject: ARTICLE }] });

          await expectForbidden(
            checkPermissionsCeiling({ tokenPermissions: [], owner }, ROLE_ID, [
              { action: READ, subject: AUTHOR },
            ]),
            [{ action: READ, subject: AUTHOR, properties: {}, conditions: [] }]
          );
        });

        test('Allows a permission both the token and its owner hold', async () => {
          setupStrapi({ userPermissions: [{ action: READ, subject: ARTICLE }] });

          await expectAccepted({ tokenPermissions: superAdminLikeTokenPermissions, owner }, [
            { action: READ, subject: ARTICLE, properties: { fields: ['title'] } },
          ]);
        });
      });
    });

    describe('permissions the role already holds', () => {
      test('Preserves an existing out-of-scope permission and only rejects new ones', async () => {
        setupStrapi({
          userPermissions: [{ action: READ, subject: ARTICLE }],
          rolePermissions: [
            {
              id: 1,
              role: ROLE_ID,
              action: CREATE,
              subject: ARTICLE,
              properties: { fields: ['title'] },
            },
          ],
        });

        await expectAccepted({ user }, [
          { action: READ, subject: ARTICLE },
          { action: CREATE, subject: ARTICLE, properties: { fields: ['title'] } },
        ]);

        await expectForbidden(
          checkPermissionsCeiling({ user }, ROLE_ID, [
            { action: READ, subject: ARTICLE },
            { action: CREATE, subject: ARTICLE, properties: { fields: ['title'] } },
            { action: CREATE, subject: AUTHOR },
          ]),
          [{ action: CREATE, subject: AUTHOR, properties: {}, conditions: [] }]
        );
      });

      test('Rejects a change to an existing out-of-scope permission', async () => {
        setupStrapi({
          userPermissions: [{ action: READ, subject: ARTICLE }],
          rolePermissions: [
            {
              id: 1,
              role: ROLE_ID,
              action: CREATE,
              subject: ARTICLE,
              properties: { fields: ['title'] },
            },
          ],
        });

        await expectForbidden(
          checkPermissionsCeiling({ user }, ROLE_ID, [
            { action: CREATE, subject: ARTICLE, properties: { fields: ['title', 'body'] } },
          ]),
          [
            {
              action: CREATE,
              subject: ARTICLE,
              properties: { fields: ['title', 'body'] },
              conditions: [],
            },
          ]
        );
      });

      test('Treats a reordered existing permission as unchanged', async () => {
        setupStrapi({
          userPermissions: [{ action: READ, subject: ARTICLE }],
          rolePermissions: [
            {
              id: 1,
              role: ROLE_ID,
              action: CREATE,
              subject: ARTICLE,
              properties: { fields: ['body', 'title'], locales: ['fr', 'en'] },
              conditions: ['admin::has-same-role-as-creator', 'admin::is-creator'],
            },
          ],
        });

        await expectAccepted({ user }, [
          {
            action: CREATE,
            subject: ARTICLE,
            properties: { fields: ['title', 'body'], locales: ['en', 'fr'] },
            conditions: ['admin::is-creator', 'admin::has-same-role-as-creator'],
          },
        ]);

        await expectForbidden(
          checkPermissionsCeiling({ user }, ROLE_ID, [
            {
              action: CREATE,
              subject: ARTICLE,
              properties: { fields: ['title', 'body', 'slug'], locales: ['en', 'fr'] },
              conditions: ['admin::is-creator', 'admin::has-same-role-as-creator'],
            },
          ]),
          [
            {
              action: CREATE,
              subject: ARTICLE,
              properties: { fields: ['title', 'body', 'slug'], locales: ['en', 'fr'] },
              conditions: ['admin::is-creator', 'admin::has-same-role-as-creator'],
            },
          ]
        );
      });

      test('Treats duplicated members as the same set', async () => {
        setupStrapi({
          userPermissions: [{ action: READ, subject: ARTICLE }],
          rolePermissions: [
            {
              id: 1,
              role: ROLE_ID,
              action: CREATE,
              subject: ARTICLE,
              properties: { fields: ['title'] },
            },
          ],
        });

        await expectAccepted({ user }, [
          { action: CREATE, subject: ARTICLE, properties: { fields: ['title', 'title'] } },
        ]);
      });

      test('Allows removing an existing out-of-scope permission', async () => {
        setupStrapi({
          userPermissions: [{ action: READ, subject: ARTICLE }],
          rolePermissions: [{ id: 1, role: ROLE_ID, action: CREATE, subject: ARTICLE }],
        });

        await expectAccepted({ user }, []);
      });

      // Default roles are stored with no `locales` when a localized content type exists at first
      // boot. A row with no or empty `locales` grants no locale.
      describe.each([
        ['no locales key', {}],
        ['empty locales', { locales: [] }],
      ])('a localized row stored with %s', (_, storedLocales) => {
        let defaultLocale = 'en';

        const storedRow = (fields = ['title']) => ({
          id: 1,
          role: ROLE_ID,
          action: CREATE,
          subject: ARTICLE,
          properties: { fields, ...storedLocales },
          conditions: ['admin::is-creator'],
        });
        const createTitle = (
          locales: string[] | null,
          { fields = ['title'], conditions = ['admin::is-creator'] } = {}
        ) => ({
          action: CREATE,
          subject: ARTICLE,
          properties: { fields, locales },
          conditions,
        });
        const asStored = (fields = ['title']) => ({
          action: CREATE,
          subject: ARTICLE,
          properties: { fields, ...storedLocales },
          conditions: ['admin::is-creator'],
        });

        // What i18n's hook does: a missing or empty `locales` becomes the default locale
        const giveDefaultLocale = async (permissions: any[]) =>
          permissions.map((permission) =>
            permission.subject === ARTICLE &&
            permission.properties?.locales !== null &&
            !permission.properties?.locales?.length
              ? {
                  ...permission,
                  properties: { ...permission.properties, locales: [defaultLocale] },
                }
              : permission
          );

        const readTitleEn = {
          action: READ,
          subject: ARTICLE,
          properties: { fields: ['title'], locales: ['en'] },
          conditions: [],
        };

        const setup = (fields?: string[], userPermissions: any[] = [readTitleEn]) =>
          setupStrapi({
            userPermissions,
            rolePermissions: [storedRow(fields), { id: 2, role: ROLE_ID, ...readTitleEn }],
            localizedSubjects: [ARTICLE],
          });

        beforeEach(() => {
          defaultLocale = 'en';
          roleService.hooks.willValidateUpdatePermissions.register(giveDefaultLocale);
        });

        afterEach(() => {
          roleService.hooks.willValidateUpdatePermissions.delete(giveDefaultLocale);
        });

        test('Accepts the row resent with the default locale, and keeps its stored locales', async () => {
          setup();

          await expect(
            checkPermissionsCeiling({ user }, ROLE_ID, [createTitle(['en'])])
          ).resolves.toEqual([asStored()]);
        });

        // The role editor drops a field it has nothing to show for, such as an empty component
        test('Accepts the row narrowed to fewer fields, and keeps its stored locales', async () => {
          setup(['title', 'socialLinks']);

          await expect(
            checkPermissionsCeiling({ user }, ROLE_ID, [createTitle(['en'])])
          ).resolves.toEqual([asStored()]);
        });

        test('Keeps the stored locales next to an unchanged localized row', async () => {
          setup();

          await expect(
            checkPermissionsCeiling({ user }, ROLE_ID, [readTitleEn, createTitle(['en'])])
          ).resolves.toEqual([readTitleEn, asStored()]);
        });

        test('Stores the default locale when the requester holds it', async () => {
          const createEn = { action: CREATE, subject: ARTICLE, properties: { locales: ['en'] } };

          setup(undefined, [readTitleEn, createEn]);
          await expectAccepted({ user }, [createTitle(['en'])]);

          setup(['title', 'socialLinks'], [readTitleEn, createEn]);
          await expectAccepted({ user }, [createTitle(['en'])]);
        });

        test('Accepts the row narrowed to fewer conditions, and keeps its stored locales', async () => {
          setupStrapi({
            userPermissions: [readTitleEn],
            rolePermissions: [
              {
                ...storedRow(),
                conditions: ['admin::is-creator', 'admin::has-same-role-as-creator'],
              },
            ],
            localizedSubjects: [ARTICLE],
          });

          await expect(
            checkPermissionsCeiling({ user }, ROLE_ID, [createTitle(['en'])])
          ).resolves.toEqual([asStored()]);
        });

        test('Lists only the other permission when it is rejected with the row', async () => {
          setup();

          await expectForbidden(
            checkPermissionsCeiling({ user }, ROLE_ID, [
              createTitle(['en']),
              { action: CREATE, subject: AUTHOR },
            ]),
            [{ action: CREATE, subject: AUTHOR, properties: {}, conditions: [] }]
          );
        });

        describe('with another willValidateUpdatePermissions handler', () => {
          const bodyDe = {
            id: 3,
            role: ROLE_ID,
            action: CREATE,
            subject: ARTICLE,
            properties: { fields: ['body'], locales: ['de'] },
            conditions: ['admin::is-creator'],
          };

          const withHandler = async (
            handler: (permissions: any[]) => any,
            run: () => Promise<void>
          ) => {
            roleService.hooks.willValidateUpdatePermissions.register(handler);

            try {
              await run();
            } finally {
              roleService.hooks.willValidateUpdatePermissions.delete(handler);
            }
          };

          test('Pairs each row with its own reading when the handler reorders rows', async () => {
            setupStrapi({
              userPermissions: [readTitleEn],
              rolePermissions: [storedRow(), bodyDe],
              localizedSubjects: [ARTICLE],
            });

            await withHandler(
              async (permissions) => [...permissions].reverse(),
              async () => {
                await expect(
                  checkPermissionsCeiling({ user }, ROLE_ID, [createTitle(['en'])])
                ).resolves.toEqual([asStored()]);
              }
            );
          });

          test('Pairs each row with its own reading when the handler drops rows', async () => {
            setupStrapi({
              userPermissions: [readTitleEn],
              rolePermissions: [bodyDe, storedRow()],
              localizedSubjects: [ARTICLE],
            });

            await withHandler(
              async (permissions) => permissions.slice(1),
              async () => {
                await expect(
                  checkPermissionsCeiling({ user }, ROLE_ID, [createTitle(['en'])])
                ).resolves.toEqual([asStored()]);
              }
            );
          });

          test('Keeps the stored rows unchanged when the handler mutates its input', async () => {
            setup();
            roleService.hooks.willValidateUpdatePermissions.delete(giveDefaultLocale);

            await withHandler(
              async (permissions) => {
                permissions.forEach((permission) => {
                  if (permission.subject === ARTICLE && !permission.properties?.locales?.length) {
                    permission.properties.locales = [defaultLocale];
                  }
                });

                return permissions;
              },
              async () => {
                await expect(
                  checkPermissionsCeiling({ user }, ROLE_ID, [createTitle(['en'])])
                ).resolves.toEqual([asStored()]);
              }
            );
          });
        });

        test('Grants no locale when the default locale changed', async () => {
          setup();
          defaultLocale = 'fr';

          await expect(
            checkPermissionsCeiling({ user }, ROLE_ID, [createTitle(['fr'])])
          ).resolves.toEqual([asStored()]);
        });

        test.each([
          ['another locale', createTitle(['fr'])],
          ['an added locale', createTitle(['en', 'fr'])],
          ['every locale', createTitle(null)],
          ['an added field', createTitle(['en'], { fields: ['title', 'body'] })],
          ['a dropped condition', createTitle(['en'], { conditions: [] })],
        ])('Rejects the row with %s', async (__, requested) => {
          setup();

          await expectForbidden(checkPermissionsCeiling({ user }, ROLE_ID, [requested]), [
            requested,
          ]);
        });
      });
    });

    // The requester holds `read [title]` unconditionally
    describe('narrowing a permission the role already holds', () => {
      const IS_CREATOR = 'admin::is-creator';
      const SAME_ROLE = 'admin::has-same-role-as-creator';

      const rolePermission = (id: number, overrides: Record<string, unknown>) => ({
        id,
        role: ROLE_ID,
        action: READ,
        subject: ARTICLE,
        ...overrides,
      });

      const setupRole = (rolePermissions: any[], localizedSubjects: string[] = []) =>
        setupStrapi({
          userPermissions: [{ action: READ, subject: ARTICLE, properties: { fields: ['title'] } }],
          rolePermissions,
          localizedSubjects,
        });

      test('Allows removing a field from a row', async () => {
        setupRole([rolePermission(1, { properties: { fields: ['title', 'body'] } })]);

        await expectAccepted({ user }, [
          { action: READ, subject: ARTICLE, properties: { fields: ['body'] } },
        ]);
      });

      test('Rejects a narrowed row that adds a field', async () => {
        setupRole([rolePermission(1, { properties: { fields: ['title', 'body'] } })]);

        await expectForbidden(
          checkPermissionsCeiling({ user }, ROLE_ID, [
            { action: READ, subject: ARTICLE, properties: { fields: ['body', 'secret'] } },
          ]),
          [
            {
              action: READ,
              subject: ARTICLE,
              properties: { fields: ['body', 'secret'] },
              conditions: [],
            },
          ]
        );
      });

      test('Does not combine the fields of one row with the locales of another', async () => {
        setupRole(
          [
            rolePermission(1, { properties: { fields: ['title'], locales: ['en'] } }),
            rolePermission(2, { properties: { fields: ['body'], locales: ['fr'] } }),
          ],
          [ARTICLE]
        );

        await expectForbidden(
          checkPermissionsCeiling({ user }, ROLE_ID, [
            { action: READ, subject: ARTICLE, properties: { fields: ['title'], locales: ['fr'] } },
          ]),
          [
            {
              action: READ,
              subject: ARTICLE,
              properties: { fields: ['title'], locales: ['fr'] },
              conditions: [],
            },
          ]
        );
      });

      test('Allows removing one of several conditions', async () => {
        setupRole([
          rolePermission(1, {
            properties: { fields: ['body'] },
            conditions: [IS_CREATOR, SAME_ROLE],
          }),
        ]);

        await expectAccepted({ user }, [
          {
            action: READ,
            subject: ARTICLE,
            properties: { fields: ['body'] },
            conditions: [IS_CREATOR],
          },
        ]);
      });

      test('Rejects removing the last condition, which makes the row unconditional', async () => {
        setupRole([
          rolePermission(1, { properties: { fields: ['body'] }, conditions: [IS_CREATOR] }),
        ]);

        await expectForbidden(
          checkPermissionsCeiling({ user }, ROLE_ID, [
            { action: READ, subject: ARTICLE, properties: { fields: ['body'] }, conditions: [] },
          ]),
          [{ action: READ, subject: ARTICLE, properties: { fields: ['body'] }, conditions: [] }]
        );
      });

      test('Allows resending a row without the stale locales of a type no longer localized', async () => {
        setupRole([rolePermission(1, { properties: { fields: ['body'], locales: ['en'] } })]);

        await expectAccepted({ user }, [
          { action: READ, subject: ARTICLE, properties: { fields: ['body'] } },
        ]);
      });

      test('Does not treat a parameterized permission as a narrowing', async () => {
        setupRole([
          rolePermission(1, {
            properties: { fields: ['title', 'body'] },
            actionParameters: { x: 1 },
          }),
        ]);

        await expectForbidden(
          checkPermissionsCeiling({ user }, ROLE_ID, [
            {
              action: READ,
              subject: ARTICLE,
              properties: { fields: ['body'] },
              actionParameters: { x: 1 },
            },
          ]),
          [{ action: READ, subject: ARTICLE, properties: { fields: ['body'] }, conditions: [] }]
        );
      });
    });

    describe('permissions with action parameters', () => {
      const PARAMETERS = { x: 1, ids: ['a', 'b'] };
      const request = { action: READ, subject: ARTICLE, actionParameters: PARAMETERS };
      const rejected = [{ action: READ, subject: ARTICLE, properties: {}, conditions: [] }];

      test('Allows one the requester holds with the same parameters', async () => {
        setupStrapi({
          userPermissions: [
            { action: READ, subject: ARTICLE, actionParameters: { ids: ['b', 'a'], x: 1 } },
          ],
        });

        await expectAccepted({ user }, [request]);
      });

      test('Rejects one the requester only holds as the plain action', async () => {
        setupStrapi({ userPermissions: [{ action: READ, subject: ARTICLE }] });

        await expectForbidden(checkPermissionsCeiling({ user }, ROLE_ID, [request]), rejected);
      });

      test('Rejects one the requester holds with other parameters', async () => {
        setupStrapi({
          userPermissions: [{ action: READ, subject: ARTICLE, actionParameters: { x: 2 } }],
        });

        await expectForbidden(checkPermissionsCeiling({ user }, ROLE_ID, [request]), rejected);
      });

      test('Rejects one wider than the permission held with the same parameters', async () => {
        setupStrapi({
          userPermissions: [
            {
              action: READ,
              subject: ARTICLE,
              properties: { fields: ['title'] },
              actionParameters: PARAMETERS,
            },
          ],
        });

        await expectForbidden(
          checkPermissionsCeiling({ user }, ROLE_ID, [
            { ...request, properties: { fields: ['title', 'body'] } },
          ]),
          [{ ...rejected[0], properties: { fields: ['title', 'body'] } }]
        );
      });

      test('Does not let a plain permission be covered by a parameterized one', async () => {
        setupStrapi({
          userPermissions: [{ action: READ, subject: ARTICLE, actionParameters: PARAMETERS }],
        });

        await expectForbidden(
          checkPermissionsCeiling({ user }, ROLE_ID, [{ action: READ, subject: ARTICLE }]),
          rejected
        );
      });

      test('Checks the token and its owner for a token requester', async () => {
        setupStrapi({ userPermissions: [{ action: READ, subject: ARTICLE }] });

        await expectForbidden(
          checkPermissionsCeiling(
            {
              tokenPermissions: [{ action: READ, subject: ARTICLE, actionParameters: PARAMETERS }],
              owner: user,
            },
            ROLE_ID,
            [request]
          ),
          rejected
        );
      });

      test('Allows it for super admins', async () => {
        setupStrapi();

        await expectAccepted({ user: superAdminUser }, [request]);
      });
    });
  });

  describe('addPermissions', () => {
    test('Add role to permissions and call permissions service creation method', async () => {
      const createMany = vi.fn(() => []);
      const roleId = 1;
      const permissions = [
        {
          action: 'someAction',
          actionParameters: {},
          conditions: [],
          properties: { fields: [] },
          subject: null,
        },
      ];

      const input = toPermission(permissions);

      const expected = permissions.map((permission) => ({
        ...permission,
        role: roleId,
      }));

      global.strapi = {
        admin: {
          services: {
            permission: {
              createMany,
            },
            condition: { isValidCondition: () => true },
          },
        },
      } as any;

      await addPermissions(roleId, input);

      expect(createMany).toHaveBeenCalledWith(expect.arrayContaining(expected));
    });

    test('Returns the stored permissions with their number id and action parameters', async () => {
      const storedRows = [
        {
          id: 12,
          documentId: 'stored-permission',
          action: 'plugin::review-workflows.stage.transition',
          actionParameters: { from: 3 },
          subject: null,
          properties: {},
          conditions: [],
          createdAt: '2026-11-09T00:00:00.000Z',
          updatedAt: '2026-11-09T00:00:00.000Z',
        },
      ];
      const dbCreate = vi.fn(async () => storedRows.shift());

      global.strapi = {
        db: { query: () => ({ create: dbCreate }) },
        eventHub: { emit: vi.fn() },
        admin: {
          services: {
            permission: { createMany: permissionQueries.createMany },
          },
        },
      } as any;

      const permissions = await addPermissions(1, [
        { action: 'plugin::review-workflows.stage.transition', actionParameters: { from: 3 } },
      ]);

      expect(dbCreate).toHaveBeenCalledWith({
        data: {
          action: 'plugin::review-workflows.stage.transition',
          actionParameters: { from: 3 },
          conditions: [],
          properties: {},
          role: 1,
          subject: null,
        },
      });
      expect(permissions).toStrictEqual([
        {
          id: 12,
          action: 'plugin::review-workflows.stage.transition',
          actionParameters: { from: 3 },
          subject: null,
          properties: {},
          conditions: [],
        },
      ]);
      expectTypeOf(permissions[0].id).toEqualTypeOf<number>();
      expectTypeOf(permissions[0].actionParameters).toEqualTypeOf<{ from: number }>();
      expectTypeOf(permissions[0].subject).toEqualTypeOf<string | null>();
    });
  });

  test('sanitizeRole removes users and permissions', () => {
    const role = {
      id: 1,
      name: 'Some Role',
      users: [{ id: 1 }],
      permissions: [{ id: 1 }],
    };

    expect(sanitizeRole(role)).toEqual({
      id: 1,
      name: 'Some Role',
    });
  });
});
