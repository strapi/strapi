import { describe, test, expect, beforeEach, beforeAll, afterAll, vi, type Mock } from 'vitest';
import crypto from 'crypto';
import { errors, emitAudit } from '@strapi/utils';
import { omit } from 'lodash';

import type { AdminApiToken, ContentApiApiToken } from '../../../../shared/contracts/api-token';
import constants from '../constants';
import {
  create as apiTokenCreate,
  createTokenService,
  regenerate,
  checkSaltIsDefined,
  hash,
  list,
  revoke,
  getById,
  update as apiTokenUpdate,
  getByName,
  reconcileTokenPermissionsToUserCeiling,
  reconcileParameterizedTokenPermissions,
  syncApiTokenPermissionsForUser,
  syncApiTokenPermissionsForAllUsers,
  enforceAdminPermissionsCeiling,
  assignAdminPermissionsToToken,
} from '../api-token';
import encryptionService from '../encryption';

vi.mock('@strapi/utils', async () => ({
  ...(await vi.importActual<typeof import('@strapi/utils')>('@strapi/utils')),
  emitAudit: vi.fn(() => Promise.resolve()),
}));

const emitAuditMock = emitAudit as Mock;

const getActionProvider = (actions = []) => {
  return {
    contentAPI: { permissions: { providers: { action: { keys: vi.fn(() => actions) } } } },
  };
};

/**
 * What the permission ceiling reads from the permission service: the subjects whose `locales`
 * i18n enforces (none by default), and the registered conditions (all of them by default).
 */
const ceilingProviders = ({
  localizedSubjects = [],
  conditions,
}: { localizedSubjects?: string[]; conditions?: string[] } = {}) => ({
  actionProvider: {
    has: () => true,
    appliesToProperty: vi.fn(
      async (property: string, _action: string, subject?: string | null) =>
        property === 'locales' && !!subject && localizedSubjects.includes(subject)
    ),
  },
  conditionProvider: {
    has: vi.fn((condition: string) => conditions === undefined || conditions.includes(condition)),
  },
});

describe('API Token', () => {
  const mockedApiToken = {
    randomBytes: 'api-token_test-random-bytes',
    hexedString: '6170692d746f6b656e5f746573742d72616e646f6d2d6279746573',
  };
  const adminUserOwner = {
    id: 7,
    firstname: 'Token',
    lastname: 'Owner',
    username: 'token-owner',
    email: 'owner@test.com',
    isActive: true,
    blocked: false,
    roles: [],
    password: 'secret',
    resetPasswordToken: 'reset-token',
    registrationToken: 'registration-token',
  };
  const adminTokenOwnerDto = {
    id: adminUserOwner.id,
    firstname: adminUserOwner.firstname,
    lastname: adminUserOwner.lastname,
    username: adminUserOwner.username,
    email: adminUserOwner.email,
  };

  const ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');

  const setupStrapiMock = (overrides = {}) => {
    global.strapi = {
      db: {
        query: vi.fn(() => ({})),
      },
      config: {
        get: vi.fn((key) => {
          if (key === 'admin.secrets') {
            return { encryptionKey: ENCRYPTION_KEY };
          }
          if (key === 'admin.apiToken') {
            return { salt: 'api-token_tests-salt' };
          }
          return '';
        }),
      },
      admin: {
        services: {
          encryption: encryptionService,
        },
      },
      ...overrides,
    } as any;
  };

  let now: any;
  let nowSpy: any;

  beforeAll(() => {
    vi.spyOn(crypto, 'randomBytes').mockImplementation(() =>
      Buffer.from(mockedApiToken.randomBytes)
    );

    // To eliminate latency in the request and predict the expiry timestamp, we freeze Date.now()
    now = Date.now();
    nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
  });

  afterAll(() => {
    nowSpy.mockRestore();
    vi.clearAllMocks();
  });

  beforeEach(() => {
    emitAuditMock.mockClear();
  });

  describe('create', () => {
    test('Creates a new read-only token', async () => {
      const create = vi.fn(({ data }) => Promise.resolve(data));
      const callingUser = { id: 1, roles: [] } as any;

      setupStrapiMock({
        db: {
          query() {
            return { create };
          },
        },
      });

      const attributes = {
        kind: 'content-api',
        name: 'api-token_tests-name',
        description: 'api-token_tests-description',
        type: 'read-only',
      } as any;

      const res = await apiTokenCreate(attributes, callingUser);

      expect(create).toHaveBeenCalledWith({
        select: expect.arrayContaining([expect.any(String)]),
        data: {
          ...attributes,
          accessKey: hash(mockedApiToken.hexedString),
          encryptedKey: expect.any(String),
          adminUserOwner: null,
          expiresAt: null,
          lifespan: null,
        },
        populate: ['permissions', 'adminPermissions', 'adminUserOwner'],
      });

      expect(res).toEqual({
        ...attributes,
        accessKey: mockedApiToken.hexedString,
        encryptedKey: expect.any(String),
        expiresAt: null,
        lifespan: null,
      });

      expect(emitAuditMock).toHaveBeenCalledTimes(1);
      const [, event, payload] = emitAuditMock.mock.calls[0];
      expect(event).toBe('token.create');
      expect(payload).toMatchObject({
        kind: 'content-api',
        name: attributes.name,
        description: attributes.description,
        type: 'read-only',
      });
      expect(payload).not.toHaveProperty('permissions');
      expect(JSON.stringify(payload)).not.toContain(mockedApiToken.hexedString);
      expect(JSON.stringify(payload)).not.toMatch(/accessKey|encryptedKey/);
    });

    test('Creates a new token with lifespan', async () => {
      const attributes = {
        kind: 'content-api',
        name: 'api-token_tests-name',
        description: 'api-token_tests-description',
        type: 'read-only',
        lifespan: constants.API_TOKEN_LIFESPANS.DAYS_90,
      } as any;

      const expectedExpires = Date.now() + attributes.lifespan;
      const callingUser = { id: 1, roles: [] } as any;

      const create = vi.fn(({ data }) => Promise.resolve(data));
      setupStrapiMock({
        db: {
          query() {
            return { create };
          },
        },
      });

      const res = await apiTokenCreate(attributes, callingUser);

      expect(create).toHaveBeenCalledWith({
        select: expect.arrayContaining([expect.any(String)]),
        data: {
          ...attributes,
          accessKey: hash(mockedApiToken.hexedString),
          encryptedKey: expect.any(String),
          adminUserOwner: null,
          expiresAt: expectedExpires,
          lifespan: attributes.lifespan,
        },
        populate: ['permissions', 'adminPermissions', 'adminUserOwner'],
      });
      expect(res).toEqual({
        ...attributes,
        accessKey: mockedApiToken.hexedString,
        encryptedKey: expect.any(String),
        expiresAt: expectedExpires,
        lifespan: attributes.lifespan,
      });
      expect(res.expiresAt).toBe(expectedExpires);
    });

    test('It throws when creating a token with invalid lifespan', async () => {
      const attributes = {
        kind: 'content-api',
        name: 'api-token_tests-name',
        description: 'api-token_tests-description',
        type: 'read-only',
        lifespan: 12345,
      } as any;

      const create = vi.fn(({ data }) => Promise.resolve(data));
      setupStrapiMock({
        db: {
          query() {
            return { create };
          },
        },
      });

      expect(async () => {
        await apiTokenCreate(attributes);
      }).rejects.toThrow(/lifespan/);

      expect(create).not.toHaveBeenCalled();
    });

    test('Creates a custom token', async () => {
      const callingUser = { id: 1, roles: [] } as any;
      const attributes = {
        kind: 'content-api',
        name: 'api-token_tests-name',
        description: 'api-token_tests-description',
        type: 'custom',
        permissions: ['admin::content.content.read'],
      } as any;

      const createTokenResult = {
        ...attributes,
        adminUserOwner: null,
        lifespan: null,
        expiresAt: null,
        id: 1,
      };

      const findOne = vi.fn().mockResolvedValue(omit(createTokenResult, 'permissions'));
      const create = vi.fn().mockResolvedValue(createTokenResult);
      const load = vi.fn().mockResolvedValueOnce(
        Promise.resolve(
          attributes.permissions.map((p: any) => {
            return {
              action: p,
            };
          })
        )
      );

      setupStrapiMock({
        ...getActionProvider(['admin::content.content.read'] as any),
        db: {
          query() {
            return {
              findOne,
              create,
              load,
            };
          },
        },
      });

      const res = await apiTokenCreate(attributes, callingUser);

      expect(load).toHaveBeenCalledWith(
        {
          ...createTokenResult,
        },
        'permissions'
      );

      // call to create token
      expect(create).toHaveBeenNthCalledWith(1, {
        select: expect.arrayContaining([expect.any(String)]),
        data: {
          ...omit(attributes, 'permissions'),
          accessKey: hash(mockedApiToken.hexedString),
          encryptedKey: expect.any(String),
          adminUserOwner: null,
          expiresAt: null,
          lifespan: null,
        },
        populate: ['permissions', 'adminPermissions', 'adminUserOwner'],
      });
      // call to create permission
      expect(create).toHaveBeenNthCalledWith(2, {
        data: {
          action: 'admin::content.content.read',
          token: {
            ...createTokenResult,
            expiresAt: null,
            lifespan: null,
          },
        },
      });

      expect(res).toEqual({
        ...omit(createTokenResult, 'adminUserOwner'),
        accessKey: mockedApiToken.hexedString,
        expiresAt: null,
        lifespan: null,
      });
    });

    test('Creates a custom token with no permissions', async () => {
      const callingUser = { id: 1, roles: [] } as any;
      const attributes = {
        kind: 'content-api',
        name: 'api-token_tests-name',
        description: 'api-token_tests-description',
        type: 'custom',
        permissions: [],
      } as any;

      const createTokenResult = {
        ...attributes,
        adminUserOwner: null,
        lifespan: null,
        expiresAt: null,
        id: 1,
      };

      const findOne = vi.fn().mockResolvedValue(omit(createTokenResult, 'permissions'));
      const create = vi.fn().mockResolvedValue(createTokenResult);
      const load = vi.fn().mockResolvedValueOnce(
        Promise.resolve(
          attributes.permissions.map((p: any) => {
            return {
              action: p,
            };
          })
        )
      );

      setupStrapiMock({
        ...getActionProvider(['admin::content.content.read'] as any),
        db: {
          query() {
            return {
              findOne,
              create,
              load,
            };
          },
        },
      });

      const res = await apiTokenCreate(attributes, callingUser);

      expect(load).toHaveBeenCalledWith(
        {
          ...createTokenResult,
        },
        'permissions'
      );

      // call to create token
      expect(create).toHaveBeenCalledTimes(1);
      expect(create).toHaveBeenNthCalledWith(1, {
        select: expect.arrayContaining([expect.any(String)]),
        data: {
          ...omit(attributes, 'permissions'),
          accessKey: hash(mockedApiToken.hexedString),
          encryptedKey: expect.any(String),
          adminUserOwner: null,
          expiresAt: null,
          lifespan: null,
        },
        populate: ['permissions', 'adminPermissions', 'adminUserOwner'],
      });

      expect(res).toEqual({
        ...omit(createTokenResult, 'adminUserOwner'),
        accessKey: mockedApiToken.hexedString,
        expiresAt: null,
        lifespan: null,
      });
    });

    test('Creates a custom token with duplicate permissions should ignore duplicates', async () => {
      const callingUser = { id: 1, roles: [] } as any;
      const attributes = {
        kind: 'content-api',
        name: 'api-token_tests-name',
        description: 'api-token_tests-description',
        type: 'custom',
        permissions: ['api::foo.foo.find', 'api::foo.foo.find', 'api::foo.foo.create'],
      } as any;

      const createTokenResult = {
        ...attributes,
        adminUserOwner: callingUser.id,
        lifespan: null,
        expiresAt: null,
        id: 1,
      };

      const findOne = vi.fn().mockResolvedValue(omit(createTokenResult, 'permissions'));
      const create = vi.fn().mockResolvedValue(createTokenResult);
      const load = vi.fn().mockResolvedValueOnce(
        Promise.resolve(
          [...new Set(attributes.permissions)].map((p: any) => {
            return {
              action: p,
            };
          })
        )
      );

      setupStrapiMock({
        ...getActionProvider(['api::foo.foo.find', 'api::foo.foo.create'] as any),
        db: {
          query() {
            return {
              findOne,
              create,
              load,
            };
          },
        },
      });

      const res = (await apiTokenCreate(attributes, callingUser)) as ContentApiApiToken;

      expect(res.permissions).toHaveLength(2);
      expect(res.permissions).toEqual(['api::foo.foo.find', 'api::foo.foo.create']);
    });

    test('Creates a custom token with invalid permissions should throw', async () => {
      const attributes = {
        kind: 'content-api',
        name: 'api-token_tests-name',
        description: 'api-token_tests-description',
        type: 'custom',
        permissions: ['valid-permission', 'unknown-permission-A', 'unknown-permission-B'],
      } as any;

      const createTokenResult = {
        ...attributes,
        lifespan: null,
        expiresAt: null,
        id: 1,
      };

      const create = vi.fn().mockResolvedValue(createTokenResult);
      const load = vi.fn().mockResolvedValueOnce(
        Promise.resolve(
          [...new Set(attributes.permissions)].map((p: any) => {
            return {
              action: p,
            };
          })
        )
      );

      setupStrapiMock({
        ...getActionProvider(['valid-permission'] as any),
        db: {
          query() {
            return {
              create,
              load,
            };
          },
        },
      });

      await expect(() => apiTokenCreate(attributes)).rejects.toThrowError(
        new errors.ValidationError(
          `Unknown permissions provided: unknown-permission-A, unknown-permission-B`
        )
      );

      expect(load).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
    });

    test('Throws when creating a content API token with adminPermissions', async () => {
      const attributes = {
        kind: 'content-api',
        name: 'api-token_tests-name',
        description: 'api-token_tests-description',
        type: 'read-only',
        adminPermissions: [{ action: 'some.admin.action' }],
      } as any;

      setupStrapiMock({});

      await expect(() => apiTokenCreate(attributes)).rejects.toThrow(
        'Legacy tokens cannot carry admin permissions'
      );
    });

    test('Throws when creating a content API token with adminUserOwner', async () => {
      const attributes = {
        kind: 'content-api',
        name: 'api-token_tests-name',
        description: 'api-token_tests-description',
        type: 'read-only',
        adminUserOwner: 42,
      } as any;

      setupStrapiMock({});

      await expect(() => apiTokenCreate(attributes)).rejects.toThrow(
        'Legacy tokens cannot have an admin user owner'
      );
    });

    test('Throws when creating an admin token with a content API type', async () => {
      const attributes = {
        kind: 'admin',
        name: 'api-token_tests-name',
        description: 'api-token_tests-description',
        type: 'read-only',
      } as any;

      setupStrapiMock({});

      await expect(() => apiTokenCreate(attributes)).rejects.toThrow(
        'Admin tokens cannot carry a legacy type'
      );
    });

    test('Throws when creating an admin token with content-API permissions', async () => {
      const attributes = {
        kind: 'admin',
        name: 'api-token_tests-name',
        description: 'api-token_tests-description',
        permissions: ['api::foo.foo.find'],
      } as any;

      setupStrapiMock({});

      await expect(() => apiTokenCreate(attributes)).rejects.toThrow(
        'Admin tokens cannot carry legacy content-API permissions'
      );
    });

    test('Throws when creating an admin token without a callingUser', async () => {
      const attributes = {
        kind: 'admin',
        name: 'api-token_tests-name',
        description: 'api-token_tests-description',
      } as any;

      setupStrapiMock({});

      await expect(() => apiTokenCreate(attributes)).rejects.toThrow(
        'Creating an admin token requires an authenticated admin user'
      );
    });

    test('Creates an admin token and defaults owner to callingUser', async () => {
      const callingUser = { id: 1, roles: [] } as any;
      const attributes = {
        kind: 'admin',
        name: 'api-token_tests-name',
        description: 'api-token_tests-description',
      } as any;

      const create = vi.fn(({ data }) => Promise.resolve(data));
      setupStrapiMock({
        db: {
          query() {
            return { create };
          },
        },
      });

      const res = await apiTokenCreate(attributes, callingUser);

      expect(create).toHaveBeenCalledWith({
        select: expect.arrayContaining(['kind']),
        data: {
          ...attributes,
          accessKey: hash(mockedApiToken.hexedString),
          encryptedKey: expect.any(String),
          adminUserOwner: callingUser.id,
          expiresAt: null,
          lifespan: null,
        },
        populate: ['permissions', 'adminPermissions', 'adminUserOwner'],
      });
      expect(res).toEqual({
        ...attributes,
        accessKey: mockedApiToken.hexedString,
        encryptedKey: expect.any(String),
        adminUserOwner: callingUser.id,
        expiresAt: null,
        lifespan: null,
      });
    });

    test('Maps populated admin token owner to the DTO on create', async () => {
      const callingUser = { id: 1, roles: [] } as any;
      const attributes = {
        kind: 'admin',
        name: 'api-token_tests-name',
        description: 'api-token_tests-description',
      } as any;

      const create = vi.fn(({ data }) =>
        Promise.resolve({
          ...data,
          adminUserOwner,
        })
      );

      setupStrapiMock({
        db: {
          query() {
            return { create };
          },
        },
        admin: {
          services: {
            encryption: encryptionService,
          },
        },
      });

      const res = (await apiTokenCreate(attributes, callingUser)) as AdminApiToken;

      expect(res.adminUserOwner).toEqual(adminTokenOwnerDto);
      expect((res.adminUserOwner as Record<string, unknown>).isActive).toBeUndefined();
      expect((res.adminUserOwner as Record<string, unknown>).blocked).toBeUndefined();
      expect((res.adminUserOwner as Record<string, unknown>).roles).toBeUndefined();
      expect((res.adminUserOwner as Record<string, unknown>).password).toBeUndefined();
    });
  });

  describe('checkSaltIsDefined', () => {
    test('It does nothing if the salt is already defined', () => {
      const mockedAppendFile = vi.fn();
      const mockedConfigSet = vi.fn();

      global.strapi = {
        config: {
          get: vi.fn((key) => {
            if (key === 'admin.apiToken') {
              return { salt: 'api-token_tests-salt' };
            }
            return undefined;
          }),
          set: mockedConfigSet,
        },
      } as any;

      setupStrapiMock({
        config: {
          get: vi.fn((key) => {
            if (key === 'admin.apiToken') {
              return { salt: 'api-token_tests-salt' };
            }
            return undefined;
          }),
          set: mockedConfigSet,
        },
      });

      checkSaltIsDefined();

      expect(mockedAppendFile).not.toHaveBeenCalled();
      expect(mockedConfigSet).not.toHaveBeenCalled();
    });

    test('It throws if the salt is not defined', () => {
      setupStrapiMock({
        config: {
          get: vi.fn(() => null),
        },
      });

      try {
        checkSaltIsDefined();
      } catch (e: any) {
        expect(e.message.includes('Missing apiToken.salt.')).toBe(true);
      }

      expect.assertions(1);
    });

    test('It throws an error if the env variable used in the config file has been changed and is empty', () => {
      expect.assertions(1);
      process.env.API_TOKEN_SALT = 'api-token_tests-salt';

      global.strapi = {
        config: {
          get: vi.fn(() => null),
        },
      } as any;

      try {
        checkSaltIsDefined();
      } catch (err) {
        expect(err).toBeInstanceOf(Error);
      }
    });
  });

  describe('list', () => {
    const tokens = [
      {
        id: 1,
        name: 'api-token_tests-name',
        description: 'api-token_tests-description',
        adminUserOwner: {
          id: 1,
          firstname: 'Token',
          lastname: 'Owner',
          username: 'token-owner',
          email: 'owner@test.com',
        },
        kind: 'admin',
      },
      {
        id: 2,
        name: 'api-token_tests-name-2',
        description: 'api-token_tests-description-2',
        type: 'full-access',
        adminUserOwner: {
          id: 2,
          firstname: 'Token',
          lastname: 'Owner',
          username: 'token-owner',
          email: 'owner@test.com',
        },
        kind: 'admin',
      },
    ];

    test('It lists all the tokens (super admin sees all)', async () => {
      const findMany = vi.fn().mockResolvedValue(tokens);
      const superAdmin = { id: 1, roles: [{ code: 'strapi-super-admin' }] } as any;

      global.strapi = {
        db: {
          query() {
            return { findMany };
          },
        },
      } as any;

      const res = await list(superAdmin);

      expect(findMany).toHaveBeenCalledWith({
        select: expect.arrayContaining([expect.any(String)]),
        orderBy: { name: 'ASC' },
        populate: ['permissions', 'adminPermissions', 'adminUserOwner'],
        where: {},
      });
      expect(res).toEqual(tokens);
    });

    test('Non-super-admin only sees ownerless tokens and own tokens', async () => {
      const findMany = vi.fn().mockResolvedValue(tokens);
      const regularUser = { id: 2, roles: [{ code: 'strapi-editor' }] } as any;

      global.strapi = {
        db: {
          query() {
            return { findMany };
          },
        },
      } as any;

      await list(regularUser);

      expect(findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            $or: [{ adminUserOwner: null }, { adminUserOwner: { id: regularUser.id } }],
          },
        })
      );
    });

    test('Maps populated admin token owners to the DTO in list responses', async () => {
      const findMany = vi.fn().mockResolvedValue([
        {
          id: 2,
          kind: 'admin',
          name: 'admin-token_tests-name-2',
          description: 'api-token_tests-description-2',
          adminPermissions: [],
          adminUserOwner,
        },
      ]);
      const superAdmin = { id: 1, roles: [{ code: 'strapi-super-admin' }] } as any;

      setupStrapiMock({
        db: {
          query() {
            return { findMany };
          },
        },
        admin: {
          services: {
            encryption: encryptionService,
          },
        },
      });

      const res = await list(superAdmin, { filter: { kind: 'admin' } });

      expect(res[0].adminUserOwner).toEqual(adminTokenOwnerDto);
    });

    test('Does not throw when an admin token has adminUserOwner: null (orphaned row)', async () => {
      const orphanedToken = {
        id: 1,
        kind: 'admin',
        name: 'orphaned-admin-token',
        adminPermissions: [],
        adminUserOwner: null,
      };
      const findMany = vi.fn().mockResolvedValue([orphanedToken]);
      const superAdmin = { id: 1, roles: [{ code: 'strapi-super-admin' }] } as any;

      setupStrapiMock({
        db: {
          query() {
            return { findMany };
          },
        },
      });

      const res = await list(superAdmin);

      expect(res).toHaveLength(1);
      expect((res[0] as any).adminUserOwner).toBeNull();
    });

    test('Does not throw when an admin token has adminUserOwner: undefined (orphaned row)', async () => {
      const orphanedToken = {
        id: 2,
        kind: 'admin',
        name: 'orphaned-admin-token-2',
        adminPermissions: [],
        adminUserOwner: undefined,
      };
      const findMany = vi.fn().mockResolvedValue([orphanedToken]);
      const superAdmin = { id: 1, roles: [{ code: 'strapi-super-admin' }] } as any;

      setupStrapiMock({
        db: {
          query() {
            return { findMany };
          },
        },
      });

      const res = await list(superAdmin);

      expect(res).toHaveLength(1);
      expect((res[0] as any).adminUserOwner).toBeNull();
    });
  });

  describe('revoke', () => {
    const token = {
      id: 1,
      name: 'api-token_tests-name',
      description: 'api-token_tests-description',
      type: 'read-only',
    };

    test('It deletes the token', async () => {
      const mockedFindOne = vi.fn().mockResolvedValue({ id: token.id, adminPermissions: [] });
      const mockedDelete = vi.fn().mockResolvedValue(token);

      global.strapi = {
        db: {
          query() {
            return { findOne: mockedFindOne, delete: mockedDelete };
          },
        },
        admin: {
          services: {
            permission: { deleteByIds: vi.fn() },
          },
        },
      } as any;

      const res = await revoke(token.id);

      expect(mockedFindOne).toHaveBeenCalledWith({
        where: { id: token.id },
        select: ['id'],
        populate: ['adminPermissions'],
      });
      expect(emitAuditMock).toHaveBeenCalledWith(
        { strapi: global.strapi },
        'token.delete',
        expect.objectContaining({ tokenId: token.id, name: token.name, kind: 'content-api' })
      );
      expect(mockedDelete).toHaveBeenCalledWith({
        select: expect.arrayContaining([expect.any(String)]),
        where: { id: token.id },
        populate: ['permissions', 'adminPermissions', 'adminUserOwner'],
      });
      expect(res).toMatchObject({
        id: token.id,
        name: token.name,
        description: token.description,
        type: token.type,
        kind: 'content-api',
      });
    });

    test('It returns `null` if the resource does not exist', async () => {
      const mockedFindOne = vi.fn().mockResolvedValue(null);
      const mockedDelete = vi.fn().mockResolvedValue(null);
      const mockedDeleteByIds = vi.fn();

      global.strapi = {
        db: {
          query() {
            return { findOne: mockedFindOne, delete: mockedDelete };
          },
        },
        admin: {
          services: {
            permission: { deleteByIds: mockedDeleteByIds },
          },
        },
      } as any;

      const res = await revoke(42);

      expect(mockedDeleteByIds).not.toHaveBeenCalled();
      expect(mockedDelete).toHaveBeenCalledWith({
        select: expect.arrayContaining([expect.any(String)]),
        where: { id: 42 },
        populate: ['permissions', 'adminPermissions', 'adminUserOwner'],
      });

      expect(res).toEqual(null);
    });

    test('It deletes adminPermissions before the token for admin tokens', async () => {
      const adminToken = { id: 5, adminPermissions: [{ id: 101 }, { id: 102 }] };
      const mockedFindOne = vi.fn().mockResolvedValue(adminToken);
      const mockedDelete = vi.fn().mockResolvedValue(adminToken);
      const mockedDeleteByIds = vi.fn().mockResolvedValue({});

      global.strapi = {
        db: {
          query() {
            return { findOne: mockedFindOne, delete: mockedDelete };
          },
        },
        admin: {
          services: {
            permission: { deleteByIds: mockedDeleteByIds },
          },
        },
      } as any;

      await revoke(adminToken.id);

      expect(mockedDeleteByIds).toHaveBeenCalledWith([101, 102]);
      expect(mockedDelete).toHaveBeenCalled();
    });

    test('Maps populated admin token owner to the DTO on revoke', async () => {
      const adminToken = {
        id: 5,
        kind: 'admin',
        adminPermissions: [],
        adminUserOwner,
      };
      const mockedFindOne = vi.fn().mockResolvedValue({ id: adminToken.id, adminPermissions: [] });
      const mockedDelete = vi.fn().mockResolvedValue(adminToken);

      setupStrapiMock({
        db: {
          query() {
            return { findOne: mockedFindOne, delete: mockedDelete };
          },
        },
        admin: {
          services: {
            encryption: encryptionService,
            permission: { deleteByIds: vi.fn() },
          },
        },
      });

      const res = await revoke(adminToken.id);

      expect(res).not.toBeNull();
      if (!res) {
        throw new Error('Expected admin token response');
      }
      expect(res.kind).toBe('admin');
      if (res.kind !== 'admin') {
        throw new Error('Expected admin token response');
      }
      expect(res.adminUserOwner).toEqual(adminTokenOwnerDto);
    });

    test('Normalises kind: null to content-api in the returned DTO', async () => {
      const mockedFindOne = vi.fn().mockResolvedValue({ id: 1, adminPermissions: [] });
      const mockedDelete = vi.fn().mockResolvedValue({
        id: 1,
        kind: null,
        permissions: [{ action: 'api::foo.find' }],
        adminPermissions: [],
        adminUserOwner: null,
      });

      global.strapi = {
        db: {
          query() {
            return { findOne: mockedFindOne, delete: mockedDelete };
          },
        },
        admin: {
          services: {
            permission: { deleteByIds: vi.fn() },
          },
        },
      } as any;

      const res = await revoke(1);

      expect(res).not.toBeNull();
      expect((res as any).kind).toBe('content-api');
    });

    test('Returns kind: content-api for a regular content-api token', async () => {
      const mockedFindOne = vi.fn().mockResolvedValue({ id: 2, adminPermissions: [] });
      const mockedDelete = vi.fn().mockResolvedValue({
        id: 2,
        kind: 'content-api',
        permissions: [{ action: 'api::foo.find' }],
        adminPermissions: [],
        adminUserOwner: null,
      });

      global.strapi = {
        db: {
          query() {
            return { findOne: mockedFindOne, delete: mockedDelete };
          },
        },
        admin: {
          services: {
            permission: { deleteByIds: vi.fn() },
          },
        },
      } as any;

      const res = await revoke(2);

      expect((res as any).kind).toBe('content-api');
    });

    test('Content-api revoke response does not include adminPermissions or adminUserOwner', async () => {
      const mockedFindOne = vi.fn().mockResolvedValue({ id: 3, adminPermissions: [] });
      const mockedDelete = vi.fn().mockResolvedValue({
        id: 3,
        kind: 'content-api',
        permissions: [{ action: 'api::foo.find' }],
        adminPermissions: [],
        adminUserOwner: null,
      });

      global.strapi = {
        db: {
          query() {
            return { findOne: mockedFindOne, delete: mockedDelete };
          },
        },
        admin: {
          services: {
            permission: { deleteByIds: vi.fn() },
          },
        },
      } as any;

      const res = await revoke(3);

      expect('adminPermissions' in (res as object)).toBe(false);
      expect('adminUserOwner' in (res as object)).toBe(false);
    });

    test('Flattens permissions to an array of strings for content-api tokens', async () => {
      const mockedFindOne = vi.fn().mockResolvedValue({ id: 4, adminPermissions: [] });
      const mockedDelete = vi.fn().mockResolvedValue({
        id: 4,
        kind: 'content-api',
        permissions: [{ action: 'api::foo.find' }, { action: 'api::foo.create' }],
        adminPermissions: [],
        adminUserOwner: null,
      });

      global.strapi = {
        db: {
          query() {
            return { findOne: mockedFindOne, delete: mockedDelete };
          },
        },
        admin: {
          services: {
            permission: { deleteByIds: vi.fn() },
          },
        },
      } as any;

      const res = await revoke(4);

      expect((res as any).permissions).toEqual(['api::foo.find', 'api::foo.create']);
    });
  });

  describe('getById', () => {
    const token = {
      id: 1,
      name: 'api-token_tests-name',
      description: 'api-token_tests-description',
      type: 'read-only',
    };

    test('It retrieves the token', async () => {
      const findOne = vi.fn().mockResolvedValue(token);

      global.strapi = {
        db: {
          query() {
            return { findOne };
          },
        },
      } as any;

      const res = await getById(token.id);

      expect(findOne).toHaveBeenCalledWith({
        select: expect.arrayContaining([expect.any(String)]),
        where: { id: token.id },
        populate: ['permissions', 'adminPermissions', 'adminUserOwner'],
      });
      // getBy normalizes: adds kind (default content-api for legacy tokens when missing from DB)
      expect(res).toEqual({ ...token, kind: 'content-api', permissions: [] });
    });

    test('It returns `null` if the resource does not exist', async () => {
      const findOne = vi.fn().mockResolvedValue(null);

      global.strapi = {
        db: {
          query() {
            return { findOne };
          },
        },
      } as any;

      const res = await getById(42);

      expect(findOne).toHaveBeenCalledWith({
        select: expect.arrayContaining([expect.any(String)]),
        where: { id: 42 },
        populate: ['permissions', 'adminPermissions', 'adminUserOwner'],
      });
      expect(res).toEqual(null);
    });

    describe('kind defaulting (legacy tokens created before kind introduction)', () => {
      test('Defaults kind to "content-api" when DB returns kind null', async () => {
        const tokenFromDb = {
          id: 1,
          name: 'api-token_tests-name',
          description: 'api-token_tests-description',
          type: 'read-only',
          kind: null,
          permissions: [],
        };

        const findOne = vi.fn().mockResolvedValue(tokenFromDb);

        global.strapi = {
          db: {
            query() {
              return { findOne };
            },
          },
        } as any;

        const res = await getById(1);

        expect(res).not.toBeNull();
        expect(res?.kind).toBe('content-api');
      });

      test('Defaults kind to "content-api" when DB returns kind undefined', async () => {
        const tokenFromDb = {
          id: 1,
          name: 'api-token_tests-name',
          description: 'api-token_tests-description',
          type: 'read-only',
          permissions: [],
        };
        expect((tokenFromDb as any).kind).toBeUndefined();

        const findOne = vi.fn().mockResolvedValue(tokenFromDb);

        global.strapi = {
          db: {
            query() {
              return { findOne };
            },
          },
        } as any;

        const res = await getById(1);

        expect(res).not.toBeNull();
        expect(res?.kind).toBe('content-api');
      });

      test('Preserves kind when DB returns explicit kind "admin"', async () => {
        const tokenFromDb = {
          id: 1,
          kind: 'admin',
          name: 'api-token_tests-name',
          description: 'api-token_tests-description',
          adminUserOwner,
          permissions: [],
          adminPermissions: [],
        };

        const findOne = vi.fn().mockResolvedValue(tokenFromDb);

        setupStrapiMock({
          db: {
            query() {
              return { findOne };
            },
          },
          admin: {
            services: {
              encryption: encryptionService,
              user: {},
            },
          },
        });

        const res = await getById(1);

        expect(res).not.toBeNull();
        expect(res?.kind).toBe('admin');
        expect((res as Record<string, any>).adminUserOwner).toEqual(adminTokenOwnerDto);
      });

      test('Preserves kind when DB returns explicit kind "content-api"', async () => {
        const tokenFromDb = {
          id: 1,
          kind: 'content-api',
          name: 'api-token_tests-name',
          description: 'api-token_tests-description',
          type: 'read-only',
          permissions: [],
        };

        const findOne = vi.fn().mockResolvedValue(tokenFromDb);

        global.strapi = {
          db: {
            query() {
              return { findOne };
            },
          },
        } as any;

        const res = await getById(1);

        expect(res).not.toBeNull();
        expect(res?.kind).toBe('content-api');
      });
    });
  });

  describe('createTokenService(content-api) legacy kind compatibility', () => {
    test('getById should retrieve legacy tokens whose DB kind is null', async () => {
      const service = createTokenService('content-api');
      const legacyToken = {
        id: 1,
        name: 'legacy-token',
        description: 'legacy',
        type: 'read-only',
        kind: null,
        permissions: [],
      };

      const findOne = vi.fn().mockImplementation(({ where }) => {
        // Simulate real DB filtering semantics for legacy rows:
        // - match if kind is omitted
        // - match if kind explicitly includes null
        // - no match if kind is strictly "content-api"
        if (where?.kind === 'content-api') {
          return null;
        }

        if (
          where?.$and?.some?.((clause: any) =>
            clause?.$or?.some?.((orClause: any) => orClause.kind?.$null === true)
          )
        ) {
          return legacyToken;
        }

        if (where?.kind === undefined) {
          return legacyToken;
        }

        return null;
      });

      global.strapi = {
        db: {
          query() {
            return { findOne };
          },
        },
      } as any;

      // Expected behavior: legacy row should be retrievable as content-api token.
      const res = await service.getById(1);

      expect(res).not.toBeNull();
      expect(res?.kind).toBe('content-api');
    });

    test('getByName should retrieve legacy tokens whose DB kind is null', async () => {
      const service = createTokenService('content-api');
      const legacyToken = {
        id: 2,
        name: 'legacy-by-name',
        description: 'legacy',
        type: 'read-only',
        kind: null,
        permissions: [],
      };

      const findOne = vi.fn().mockImplementation(({ where }) => {
        if (where?.kind === 'content-api') {
          return null;
        }

        if (
          where?.$and?.some?.((clause: any) =>
            clause?.$or?.some?.((orClause: any) => orClause.kind?.$null === true)
          )
        ) {
          return legacyToken;
        }

        if (where?.kind === undefined) {
          return legacyToken;
        }

        return null;
      });

      global.strapi = {
        db: {
          query() {
            return { findOne };
          },
        },
      } as any;

      // Expected behavior: legacy row should be retrievable as content-api token.
      const res = await service.getByName('legacy-by-name');

      expect(res).not.toBeNull();
      expect(res?.kind).toBe('content-api');
    });

    test('regenerate should regenerate legacy null-kind tokens', async () => {
      const service = createTokenService('content-api');
      const update = vi.fn().mockResolvedValue({ id: 3, name: 'legacy', kind: null });
      setupStrapiMock({ db: { query: () => ({ update }) } });

      const res = await service.regenerate(3);

      expect(res).toMatchObject({ id: 3, kind: 'content-api' });
    });
  });

  // No match in the database stands for a token of the other kind:
  // the kind `where` fragment excludes it.
  describe.each([
    [
      'content-api',
      createTokenService('content-api'),
      { $or: [{ kind: 'content-api' }, { kind: { $null: true } }] },
    ],
    ['admin', createTokenService('admin'), { kind: 'admin' }],
  ] as const)('createTokenService(%s) kind scope', (_, service, kindWhere) => {
    const where = { id: 42, ...kindWhere };
    const findOne = vi.fn();
    const deleteToken = vi.fn();
    const update = vi.fn();

    beforeEach(() => {
      findOne.mockReset().mockResolvedValue(null);
      deleteToken.mockReset().mockResolvedValue(null);
      update.mockReset().mockResolvedValue(null);
      setupStrapiMock({ db: { query: () => ({ findOne, delete: deleteToken, update }) } });
    });

    test('revoke finds and deletes only tokens of its kind', async () => {
      expect(await service.revoke(42)).toBeNull();
      expect(findOne).toHaveBeenCalledWith(expect.objectContaining({ where }));
      expect(deleteToken).toHaveBeenCalledWith(expect.objectContaining({ where }));
    });

    test('update finds only tokens of its kind', async () => {
      await expect(service.update(42, { name: 'renamed' })).rejects.toThrow(errors.NotFoundError);
      expect(findOne).toHaveBeenCalledWith(expect.objectContaining({ where }));
      expect(update).not.toHaveBeenCalled();
    });

    test('regenerate updates only tokens of its kind', async () => {
      await expect(service.regenerate(42)).rejects.toThrow(errors.NotFoundError);
      expect(update).toHaveBeenCalledWith(expect.objectContaining({ where }));
    });
  });

  describe('regenerate', () => {
    test('It regenerates the accessKey', async () => {
      const update = vi.fn(({ data }) =>
        Promise.resolve({ id: 1, name: 'api-token_tests-name', ...data })
      );

      setupStrapiMock({
        db: {
          query() {
            return { update };
          },
        },
      });
      const id = 1;
      const res = await regenerate(id);

      expect(update).toHaveBeenCalledWith({
        where: { id },
        select: ['id', 'name', 'accessKey', 'kind'],
        populate: { adminUserOwner: { select: ['id'] } },
        data: {
          accessKey: hash(mockedApiToken.hexedString),
          encryptedKey: expect.any(String),
        },
      });
      expect(res).toMatchObject({
        accessKey: mockedApiToken.hexedString,
        encryptedKey: expect.any(String),
        kind: 'content-api',
      });
      expect(emitAuditMock).toHaveBeenCalledWith(
        { strapi: global.strapi },
        'token.regenerate',
        expect.objectContaining({ tokenId: id, kind: 'content-api' })
      );
      expect(JSON.stringify(emitAuditMock.mock.calls[0][2])).not.toContain(
        mockedApiToken.hexedString
      );
    });

    test('It throws a NotFound if the id is not found', async () => {
      const update = vi.fn(() => Promise.resolve(null));

      setupStrapiMock({
        db: {
          query() {
            return { update };
          },
        },
      });

      const id = 1;
      await expect(async () => {
        await regenerate(id);
      }).rejects.toThrowError(errors.NotFoundError);

      expect(update).toHaveBeenCalledWith({
        where: { id },
        select: ['id', 'name', 'accessKey', 'kind'],
        populate: { adminUserOwner: { select: ['id'] } },
        data: {
          accessKey: hash(mockedApiToken.hexedString),
          encryptedKey: expect.any(String),
        },
      });
    });

    test('Return value includes kind from the DB row', async () => {
      const update = vi.fn().mockResolvedValue({ id: 1, accessKey: 'hash', kind: 'content-api' });

      setupStrapiMock({
        db: {
          query() {
            return { update };
          },
        },
      });

      const res = await regenerate(1);

      expect((res as any).kind).toBe('content-api');
    });

    test('Records the owner id of an admin token and strips it from the response', async () => {
      const update = vi.fn().mockResolvedValue({
        id: 4,
        name: 'bot',
        accessKey: 'hash',
        kind: 'admin',
        adminUserOwner: { id: 7 },
      });

      setupStrapiMock({
        db: {
          query() {
            return { update };
          },
        },
      });

      const res = await regenerate(4);

      expect(res).not.toHaveProperty('adminUserOwner');
      expect(emitAuditMock).toHaveBeenCalledWith({ strapi: global.strapi }, 'token.regenerate', {
        tokenId: 4,
        name: 'bot',
        kind: 'admin',
        adminUserOwner: 7,
      });
    });

    test('Selects kind in the DB query', async () => {
      const update = vi.fn().mockResolvedValue({ id: 1, accessKey: 'hash', kind: 'content-api' });

      setupStrapiMock({
        db: {
          query() {
            return { update };
          },
        },
      });

      await regenerate(1);

      expect(update).toHaveBeenCalledWith(
        expect.objectContaining({
          select: expect.arrayContaining(['kind']),
        })
      );
    });
  });

  describe('update', () => {
    test('Updates a non-custom token', async () => {
      const token = {
        id: 1,
        kind: 'content-api',
        name: 'api-token_tests-name',
        description: 'api-token_tests-description',
        type: 'read-only',
      };

      const update = vi.fn(({ data }) => Promise.resolve(data));
      const deleteFn = vi.fn(({ data }) => Promise.resolve(data));
      const findOne = vi.fn().mockResolvedValue(token);
      const load = vi.fn();

      global.strapi = {
        db: {
          query() {
            return {
              update,
              findOne,
              delete: deleteFn,
              load,
            };
          },
        },
        config: {
          get: vi.fn(() => ''),
        },
      } as any;

      const id = 1;
      const attributes = {
        name: 'api-token_tests-updated-name',
        description: 'api-token_tests-description',
        type: 'read-only',
      } as any;

      const res = await apiTokenUpdate(id, attributes);
      // ensure any existing permissions have been deleted
      expect(deleteFn).toHaveBeenCalledWith({
        where: {
          token: id,
        },
      });
      expect(update).toHaveBeenCalledWith({
        select: expect.arrayContaining([expect.any(String)]),
        where: { id },
        data: {
          name: attributes.name,
          description: attributes.description,
          type: attributes.type,
        },
      });
      expect(res).toEqual(attributes);
      expect(emitAuditMock).toHaveBeenCalledWith(
        { strapi: global.strapi },
        'token.update',
        expect.objectContaining({
          tokenId: id,
          kind: 'content-api',
          changes: { name: { before: token.name, after: attributes.name } },
        })
      );
    });

    test('Does not emit token.update when nothing changed', async () => {
      const token = {
        id: 1,
        kind: 'content-api',
        name: 'api-token_tests-name',
        description: 'api-token_tests-description',
        type: 'read-only',
      };

      global.strapi = {
        db: {
          query() {
            return {
              update: vi.fn(({ data }) => Promise.resolve({ ...token, ...data })),
              findOne: vi.fn().mockResolvedValue(token),
              delete: vi.fn(),
              load: vi.fn().mockResolvedValue([]),
            };
          },
        },
        config: { get: vi.fn(() => '') },
      } as any;

      await apiTokenUpdate(1, {
        name: token.name,
        description: token.description,
        type: 'read-only',
      } as any);

      expect(emitAuditMock).not.toHaveBeenCalled();
    });

    // The guard validates the request body only. The stored permissions, populated for the
    // audit diff, must not stand in for a missing `permissions` field.
    const mockUpdateOf = (token: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
      const update = vi.fn(({ data }) => Promise.resolve({ ...token, ...data }));
      const deleteFn = vi.fn();

      global.strapi = {
        ...getActionProvider(['valid-permission-A'] as any),
        db: {
          query() {
            return {
              update,
              findOne: vi.fn().mockResolvedValue(token),
              delete: deleteFn,
              load: vi.fn().mockResolvedValue([]),
              ...extra,
            };
          },
        },
        config: { get: vi.fn(() => '') },
      } as any;

      return { update, deleteFn };
    };

    test('Rejects switching to custom without permissions in the body', async () => {
      const { update } = mockUpdateOf({
        id: 1,
        kind: 'content-api',
        name: 'api-token_tests-name',
        description: 'api-token_tests-description',
        type: 'read-only',
        permissions: [],
      });

      await expect(apiTokenUpdate(1, { type: 'custom' } as any)).rejects.toThrow(
        'Missing permissions attribute for custom token'
      );
      expect(update).not.toHaveBeenCalled();
    });

    test('Switches a custom token to read-only with permissions: null (the admin UI body)', async () => {
      const { deleteFn } = mockUpdateOf({
        id: 1,
        kind: 'content-api',
        name: 'api-token_tests-name',
        description: 'api-token_tests-description',
        type: 'custom',
        permissions: [{ action: 'valid-permission-A' }],
      });

      const res = await apiTokenUpdate(1, { type: 'read-only', permissions: null } as any);

      expect(deleteFn).toHaveBeenCalledWith({ where: { token: 1 } });
      expect(res).toMatchObject({ type: 'read-only', permissions: [] });
      expect(emitAuditMock).toHaveBeenCalledWith(
        { strapi: global.strapi },
        'token.update',
        expect.objectContaining({
          changes: {
            type: { before: 'custom', after: 'read-only' },
            permissions: { before: ['valid-permission-A'], after: [] },
          },
        })
      );
    });

    test('Rejects permissions: null on a custom token', async () => {
      const { update } = mockUpdateOf({
        id: 1,
        kind: 'content-api',
        name: 'api-token_tests-name',
        description: 'api-token_tests-description',
        type: 'custom',
        permissions: [{ action: 'valid-permission-A' }],
      });

      await expect(apiTokenUpdate(1, { permissions: null } as any)).rejects.toThrow(
        'Missing permissions attribute for custom token'
      );
      expect(update).not.toHaveBeenCalled();
    });

    test('Updates permissions field of a custom token with unknown permissions', async () => {
      const id = 1;

      const originalToken = {
        id,
        kind: 'content-api',
        name: 'api-token_tests-name',
        description: 'api-token_tests-description',
        type: 'custom',
        permissions: ['valid-permission-A'],
      };

      const updatedAttributes = {
        permissions: ['valid-permission-A', 'unknown-permission'],
      } as any;

      const findOne = vi.fn().mockResolvedValue(omit(originalToken, 'permissions'));
      const update = vi.fn(({ data }) => Promise.resolve(data));
      const deleteFn = vi.fn();
      const create = vi.fn();
      const load = vi.fn();

      global.strapi = {
        ...getActionProvider(['valid-permission-A'] as any),
        db: {
          query() {
            return {
              update,
              findOne,
              delete: deleteFn,
              create,
              load,
            };
          },
        },
        config: {
          get: vi.fn(() => ''),
        },
      } as any;

      await expect(() => apiTokenUpdate(id, updatedAttributes)).rejects.toThrowError(
        new errors.ValidationError(`Unknown permissions provided: unknown-permission`)
      );

      expect(update).not.toHaveBeenCalled();
      expect(deleteFn).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
      expect(load).not.toHaveBeenCalled();
    });

    test('Updates a non-permissions field of a custom token', async () => {
      const id = 1;

      const originalToken = {
        id,
        kind: 'content-api',
        name: 'api-token_tests-name',
        description: 'api-token_tests-description',
        type: 'custom',
        permissions: ['admin::subject.keepThisAction', 'admin::subject.oldAction'],
      };

      const updatedAttributes = {
        name: 'api-token_tests-updated-name',
        type: 'custom',
      } as any;

      const update = vi.fn(({ data }) => Promise.resolve(data));
      const findOne = vi.fn().mockResolvedValue(omit(originalToken, 'permissions'));
      const deleteFn = vi.fn();
      const create = vi.fn();
      const load = vi
        .fn()
        // load permissions for result (legacy path loads permissions once)
        .mockResolvedValueOnce(
          Promise.resolve(
            originalToken.permissions.map((p) => {
              return {
                action: p,
              };
            })
          )
        );

      global.strapi = {
        db: {
          query() {
            return {
              update,
              findOne,
              delete: deleteFn,
              create,
              load,
            };
          },
        },
        config: {
          get: vi.fn(() => ''),
        },
      } as any;

      const res = await apiTokenUpdate(id, updatedAttributes);

      expect(update).toHaveBeenCalledWith({
        select: expect.arrayContaining([expect.any(String)]),
        where: { id },
        data: {
          name: updatedAttributes.name,
          type: updatedAttributes.type,
        },
      });

      expect(res).toEqual({
        permissions: originalToken.permissions,
        ...updatedAttributes,
      });
    });

    test('Updates a custom token', async () => {
      const id = 1;

      const originalToken = {
        id,
        kind: 'content-api',
        name: 'api-token_tests-name',
        description: 'api-token_tests-description',
        type: 'custom',
        permissions: ['admin::subject.keepThisAction', 'admin::subject.oldAction'],
      };

      const updatedAttributes = {
        name: 'api-token_tests-updated-name',
        description: 'api-token_tests-description',
        type: 'custom',
        permissions: [
          // It should not recreate this action
          'admin::subject.keepThisAction',
          'admin::subject.newAction',
          // It should ignore the duplicate and not call create on the second occurence
          'admin::subject.newAction',
          'admin::subject.otherAction',
        ],
      } as any;

      const update = vi.fn(({ data }) => Promise.resolve(data));
      const findOne = vi.fn().mockResolvedValue(omit(originalToken, 'permissions'));
      const deleteFn = vi.fn();
      const create = vi.fn();
      const load = vi
        .fn()
        // first call to load original permissions
        .mockResolvedValueOnce(
          Promise.resolve(
            originalToken.permissions.map((p) => {
              return {
                action: p,
              };
            })
          )
        )
        // second call to check new permissions
        .mockResolvedValueOnce(
          Promise.resolve(
            updatedAttributes.permissions.map((p: any) => {
              return {
                action: p,
              };
            })
          )
        );

      global.strapi = {
        ...getActionProvider([
          'admin::subject.keepThisAction',
          'admin::subject.newAction',
          'admin::subject.newAction',
          'admin::subject.otherAction',
        ] as any),
        db: {
          query() {
            return {
              update,
              findOne,
              delete: deleteFn,
              create,
              load,
            };
          },
        },
        config: {
          get: vi.fn(() => ''),
        },
      } as any;

      const res = await apiTokenUpdate(id, updatedAttributes);

      expect(deleteFn).toHaveBeenCalledTimes(1);
      // expect(deleteFn).toHaveBeenCalledWith({
      //   where: {
      //     action: { $in: ['admin::subject.oldAction'] },
      //     token: id,
      //   },
      // });
      expect(deleteFn).toHaveBeenCalledWith({
        where: {
          action: 'admin::subject.oldAction',
          token: id,
        },
      });

      expect(create).toHaveBeenCalledTimes(2);
      expect(create).not.toHaveBeenCalledWith({
        data: {
          action: 'admin::subject.keepAction',
          token: id,
        },
      });
      expect(create).toHaveBeenCalledWith({
        data: {
          action: 'admin::subject.newAction',
          token: id,
        },
      });
      expect(create).toHaveBeenCalledWith({
        data: {
          action: 'admin::subject.otherAction',
          token: id,
        },
      });

      expect(update).toHaveBeenCalledWith({
        select: expect.arrayContaining([expect.any(String)]),
        where: { id },
        data: {
          name: updatedAttributes.name,
          description: updatedAttributes.description,
          type: updatedAttributes.type,
        },
      });

      expect(res).toEqual(updatedAttributes);
    });

    test('Throws when trying to change kind on update', async () => {
      const originalToken = {
        id: 1,
        kind: 'content-api',
        name: 'api-token_tests-name',
        description: 'api-token_tests-description',
        type: 'read-only',
      };

      const findOne = vi.fn().mockResolvedValue(originalToken);

      global.strapi = {
        db: {
          query() {
            return { findOne };
          },
        },
        config: { get: vi.fn(() => '') },
      } as any;

      await expect(
        apiTokenUpdate(1, { kind: 'admin', name: 'api-token_tests-name' } as any)
      ).rejects.toThrow('kind is immutable after creation');
    });

    test('Does not throw when a client echoes back kind: content-api for a null-kind legacy token', async () => {
      const originalToken = {
        id: 1,
        kind: null,
        name: 'api-token_tests-name',
        description: 'api-token_tests-description',
        type: 'read-only',
      };

      const findOne = vi.fn().mockResolvedValue(originalToken);
      const update = vi.fn(({ data }) => Promise.resolve({ ...originalToken, ...data }));
      const deleteFn = vi.fn(() => Promise.resolve());
      const load = vi.fn().mockResolvedValueOnce([]);

      global.strapi = {
        db: {
          query() {
            return { findOne, update, delete: deleteFn, load };
          },
        },
        config: { get: vi.fn(() => '') },
      } as any;

      // Client read the token via GET (received kind: 'content-api') and PUTs it back as-is
      await expect(
        apiTokenUpdate(1, { kind: 'content-api', name: 'api-token_tests-name' } as any)
      ).resolves.not.toThrow();
    });

    test('Throws when setting admin fields on a content API token update', async () => {
      const originalToken = {
        id: 1,
        kind: 'content-api',
        name: 'api-token_tests-name',
        description: 'api-token_tests-description',
        type: 'read-only',
      };

      const findOne = vi.fn().mockResolvedValue(originalToken);

      global.strapi = {
        db: {
          query() {
            return { findOne };
          },
        },
        config: { get: vi.fn(() => '') },
      } as any;

      await expect(
        apiTokenUpdate(1, { adminPermissions: [{ action: 'some.action' }] } as any)
      ).rejects.toThrow('Legacy tokens cannot carry admin permissions');
    });

    test('Throws when setting content API fields on an admin token update', async () => {
      const originalToken = {
        id: 1,
        kind: 'admin',
        name: 'api-token_tests-name',
        description: 'api-token_tests-description',
        adminUserOwner: 1,
      };

      const findOne = vi.fn().mockResolvedValue(originalToken);

      global.strapi = {
        db: {
          query() {
            return { findOne };
          },
        },
        config: { get: vi.fn(() => '') },
      } as any;

      await expect(
        apiTokenUpdate(1, { type: 'read-only', name: 'api-token_tests-name' } as any)
      ).rejects.toThrow('Admin tokens cannot carry a legacy type');
    });

    test('Enforces owner ceiling when updating admin token permissions', async () => {
      const ownerUser = { id: 42, roles: [{ code: 'strapi-editor' }] };

      const originalToken = {
        id: 1,
        kind: 'admin',
        name: 'api-token_tests-name',
        description: '',
        adminUserOwner: ownerUser,
      };

      // Owner only has read permission on articles
      const ownerPermissions = [
        {
          action: 'plugin::content-manager.explorer.read',
          subject: 'api::article.article',
          conditions: [],
          properties: {},
        },
      ];

      // Super admin requests a permission the owner does NOT have
      const requestedPermissions = [
        { action: 'plugin::content-manager.explorer.delete', subject: 'api::article.article' },
      ];

      const dbFindOne = vi.fn().mockResolvedValue(originalToken);

      const validActions = [
        'plugin::content-manager.explorer.read',
        'plugin::content-manager.explorer.delete',
      ];
      global.strapi = {
        db: {
          query() {
            return { findOne: dbFindOne };
          },
        },
        config: { get: vi.fn(() => '') },
        admin: {
          services: {
            user: { findOne: vi.fn().mockResolvedValue(ownerUser) },
            permission: {
              findUserPermissions: vi.fn().mockResolvedValue(ownerPermissions),
              ...ceilingProviders(),
              actionProvider: {
                ...ceilingProviders().actionProvider,
                keys: vi.fn().mockReturnValue(validActions),
                values: vi
                  .fn()
                  .mockReturnValue(validActions.map((action) => ({ actionId: action }))),
              },
              findMany: vi.fn().mockResolvedValue([]),
            },
          },
        },
      } as any;

      await expect(
        apiTokenUpdate(1, { adminPermissions: requestedPermissions } as any)
      ).rejects.toThrow('Cannot assign admin permissions that exceed your own');
    });

    test('Throws when owner no longer exists during admin token permission update', async () => {
      const originalToken = {
        id: 1,
        kind: 'admin',
        name: 'api-token_tests-name',
        description: '',
        adminUserOwner: { id: 42 },
      };

      const dbFindOne = vi.fn().mockResolvedValue(originalToken);

      global.strapi = {
        db: {
          query() {
            return { findOne: dbFindOne };
          },
        },
        config: { get: vi.fn(() => '') },
        admin: {
          services: {
            user: { findOne: vi.fn().mockResolvedValue(null) },
            permission: {
              actionProvider: {
                keys: vi.fn().mockReturnValue(['some.action']),
                values: vi.fn().mockReturnValue([{ actionId: 'some.action' }]),
              },
            },
          },
        },
      } as any;

      await expect(
        apiTokenUpdate(1, { adminPermissions: [{ action: 'some.action', subject: null }] } as any)
      ).rejects.toThrow('Token owner no longer exists');
    });

    test('Maps populated admin token owner to the DTO on update', async () => {
      const originalToken = {
        id: 1,
        kind: 'admin',
        name: 'api-token_tests-name',
        description: '',
        adminUserOwner,
      };
      const updatedToken = {
        id: 1,
        kind: 'admin',
        name: 'api-token_tests-updated-name',
        description: '',
      };
      const findOne = vi.fn().mockResolvedValue(originalToken);
      const update = vi.fn().mockResolvedValue(updatedToken);
      const load = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce(adminUserOwner);

      setupStrapiMock({
        db: {
          query() {
            return { findOne, update, load };
          },
        },
        admin: {
          services: {
            encryption: encryptionService,
          },
        },
      });

      const res = await apiTokenUpdate(1, { name: 'api-token_tests-updated-name' } as any);

      expect(res.kind).toBe('admin');
      if (res.kind !== 'admin') {
        throw new Error('Expected admin token response');
      }
      expect(res.adminUserOwner).toEqual(adminTokenOwnerDto);
    });

    test('Updates a legacy token with null kind without throwing', async () => {
      const id = 1;

      const originalToken = {
        id,
        kind: null,
        name: 'api-token_tests-name',
        description: 'api-token_tests-description',
        type: 'read-only',
      };

      const updatedAttributes = {
        name: 'api-token_tests-updated-name',
        description: 'api-token_tests-description',
        type: 'read-only',
      } as any;

      const findOne = vi.fn().mockResolvedValue(originalToken);
      const update = vi.fn(({ data }) => Promise.resolve({ ...originalToken, ...data }));
      const deleteFn = vi.fn(() => Promise.resolve());
      const load = vi.fn().mockResolvedValueOnce([]);

      global.strapi = {
        db: {
          query() {
            return { findOne, update, delete: deleteFn, load };
          },
        },
        config: { get: vi.fn(() => '') },
      } as any;

      const res = await apiTokenUpdate(id, updatedAttributes);

      expect(update).toHaveBeenCalledWith({
        select: expect.arrayContaining([expect.any(String)]),
        where: { id },
        data: {
          name: updatedAttributes.name,
          description: updatedAttributes.description,
          type: updatedAttributes.type,
          // null kind migrated to 'content-api' on first write
          kind: 'content-api',
        },
      });
      expect(res).toMatchObject({
        name: 'api-token_tests-updated-name',
        type: 'read-only',
        // null kind must be normalized to 'content-api' in the returned DTO
        kind: 'content-api',
        permissions: [],
      });
      // Must NOT contain adminUserOwner — this is a content-api shape
      expect((res as any).adminUserOwner).toBeUndefined();
    });

    test('Drops lifespan and expiresAt from the DB write — both are immutable after creation', async () => {
      const id = 1;

      const originalToken = {
        id,
        kind: 'content-api',
        name: 'api-token_tests-name',
        description: 'api-token_tests-description',
        type: 'read-only',
        lifespan: null,
        expiresAt: null,
      };

      const findOne = vi.fn().mockResolvedValue(originalToken);
      const update = vi.fn(({ data }) => Promise.resolve({ ...originalToken, ...data }));
      const deleteFn = vi.fn(() => Promise.resolve());
      const load = vi.fn().mockResolvedValueOnce([]);

      global.strapi = {
        db: {
          query() {
            return { findOne, update, delete: deleteFn, load };
          },
        },
        config: { get: vi.fn(() => '') },
      } as any;

      await apiTokenUpdate(id, {
        name: 'api-token_tests-updated-name',
        lifespan: constants.API_TOKEN_LIFESPANS.DAYS_7,
        expiresAt: Date.now() + 999999,
      } as any);

      const [[{ data }]] = update.mock.calls;

      expect(data.name).toBe('api-token_tests-updated-name');
      expect('lifespan' in data).toBe(false);
      expect('expiresAt' in data).toBe(false);
    });
  });

  describe('getByName', () => {
    const token = {
      id: 1,
      name: 'api-token_tests-name',
      description: 'api-token_tests-description',
      type: 'read-only',
    };

    test('It retrieves the token', async () => {
      const findOne = vi.fn().mockResolvedValue(token);

      global.strapi = {
        db: {
          query() {
            return { findOne };
          },
        },
      } as any;

      const res = await getByName(token.name);

      expect(findOne).toHaveBeenCalledWith({
        select: expect.arrayContaining([expect.any(String)]),
        where: { name: token.name },
        populate: ['permissions', 'adminPermissions', 'adminUserOwner'],
      });
      // getBy normalizes: adds kind (default content-api for legacy tokens when missing from DB)
      expect(res).toEqual({ ...token, kind: 'content-api', permissions: [] });
    });

    test('It returns `null` if the resource does not exist', async () => {
      const findOne = vi.fn().mockResolvedValue(null);

      global.strapi = {
        db: {
          query() {
            return { findOne };
          },
        },
      } as any;

      const res = await getByName('unexistant-name');

      expect(findOne).toHaveBeenCalledWith({
        select: expect.arrayContaining([expect.any(String)]),
        where: { name: 'unexistant-name' },
        populate: ['permissions', 'adminPermissions', 'adminUserOwner'],
      });
      expect(res).toEqual(null);
    });
  });

  describe('getBy - includeDecryptedKey option', () => {
    const setupWithEncryption = () => {
      // Use the outer ENCRYPTION_KEY so encrypt/decrypt use the same key
      setupStrapiMock({
        db: {
          query() {
            return {
              findOne: vi.fn().mockResolvedValue({
                id: 1,
                name: 'test-token',
                type: 'read-only',
                encryptedKey: encryptionService.encrypt('plaintext-key'),
              }),
            };
          },
        },
      });
    };

    test('By default does NOT select encryptedKey and does NOT return accessKey', async () => {
      const findOne = vi.fn().mockResolvedValue({
        id: 1,
        name: 'test-token',
        type: 'read-only',
      });

      setupStrapiMock({
        db: {
          query() {
            return { findOne };
          },
        },
      });

      const res = await getById(1);

      // encryptedKey must not be in the select list
      const callArgs = findOne.mock.calls[0][0];
      expect(callArgs.select).not.toContain('encryptedKey');
      expect(res?.accessKey).toBeUndefined();
    });

    test('With { includeDecryptedKey: true } selects encryptedKey and returns plaintext accessKey', async () => {
      setupWithEncryption();

      const res = await getById(1, { includeDecryptedKey: true });

      expect(res?.accessKey).toBe('plaintext-key');
    });

    test('With { includeDecryptedKey: true } and missing encryptedKey returns token without accessKey', async () => {
      setupStrapiMock({
        db: {
          query() {
            return {
              findOne: vi.fn().mockResolvedValue({
                id: 1,
                name: 'test-token',
                type: 'read-only',
                encryptedKey: null,
              }),
            };
          },
        },
      });

      const res = await getById(1, { includeDecryptedKey: true });

      expect(res?.accessKey).toBeUndefined();
    });
  });

  describe('reconcileTokenPermissionsToUserCeiling', () => {
    const makeUserPerm = (
      action: string,
      subject: string | null,
      conditions: string[] = [],
      fields?: string[]
    ) => ({
      action,
      subject,
      conditions,
      properties: fields !== undefined ? { fields } : {},
    });

    const makeTokenPerm = (
      id: number,
      action: string,
      subject: string | null,
      conditions: string[] = [],
      fields?: string[]
    ) => ({
      id,
      action,
      subject,
      conditions,
      properties: fields !== undefined ? { fields } : {},
    });

    test('Keeps permission unchanged when action+subject match and conditions are identical', () => {
      const userPerms = [
        makeUserPerm('plugin::cm.read', 'api::article.article', ['admin::is-creator']),
      ];
      const tokenPerms = [
        makeTokenPerm(1, 'plugin::cm.read', 'api::article.article', ['admin::is-creator']),
      ];

      const { toDelete, toUpdate } = reconcileTokenPermissionsToUserCeiling(
        userPerms as any,
        tokenPerms as any
      );

      expect(toDelete).toHaveLength(0);
      expect(toUpdate).toHaveLength(0);
    });

    test('Moves permission to toDelete when no matching user permission exists', () => {
      const userPerms = [makeUserPerm('plugin::cm.read', 'api::article.article')];
      const tokenPerms = [makeTokenPerm(1, 'plugin::cm.delete', 'api::article.article')];

      const { toDelete, toUpdate } = reconcileTokenPermissionsToUserCeiling(
        userPerms as any,
        tokenPerms as any
      );

      expect(toDelete).toHaveLength(1);
      expect(toDelete[0].id).toBe(1);
      expect(toUpdate).toHaveLength(0);
    });

    test('Moves permission to toDelete when token fields exceed user allowed fields', () => {
      const userPerms = [makeUserPerm('plugin::cm.read', 'api::article.article', [], ['title'])];
      const tokenPerms = [
        makeTokenPerm(1, 'plugin::cm.read', 'api::article.article', [], ['title', 'body']),
      ];

      const { toDelete } = reconcileTokenPermissionsToUserCeiling(
        userPerms as any,
        tokenPerms as any
      );

      expect(toDelete).toHaveLength(1);
      expect(toDelete[0].id).toBe(1);
    });

    test('Keeps permission when token fields are a subset of user allowed fields', () => {
      const userPerms = [
        makeUserPerm('plugin::cm.read', 'api::article.article', [], ['title', 'body']),
      ];
      const tokenPerms = [
        makeTokenPerm(1, 'plugin::cm.read', 'api::article.article', [], ['title']),
      ];

      const { toDelete, toUpdate } = reconcileTokenPermissionsToUserCeiling(
        userPerms as any,
        tokenPerms as any
      );

      expect(toDelete).toHaveLength(0);
      expect(toUpdate).toHaveLength(0);
    });

    test('Keeps permission when user has all-fields (no fields restriction)', () => {
      const userPerms = [makeUserPerm('plugin::cm.read', 'api::article.article')];
      const tokenPerms = [
        makeTokenPerm(1, 'plugin::cm.read', 'api::article.article', [], ['title', 'body']),
      ];

      const { toDelete, toUpdate } = reconcileTokenPermissionsToUserCeiling(
        userPerms as any,
        tokenPerms as any
      );

      expect(toDelete).toHaveLength(0);
      expect(toUpdate).toHaveLength(0);
    });

    test('Moves permission to toUpdate when conditions differ from user permission conditions', () => {
      const userPerms = [
        makeUserPerm('plugin::cm.read', 'api::article.article', ['admin::is-creator']),
      ];
      const tokenPerms = [makeTokenPerm(1, 'plugin::cm.read', 'api::article.article', [])];

      const { toDelete, toUpdate } = reconcileTokenPermissionsToUserCeiling(
        userPerms as any,
        tokenPerms as any
      );

      expect(toDelete).toHaveLength(0);
      expect(toUpdate).toHaveLength(1);
      expect(toUpdate[0]).toEqual({ id: 1, conditions: ['admin::is-creator'] });
    });

    test('Re-clamps conditions to empty when user permission is unconditional', () => {
      const userPerms = [makeUserPerm('plugin::cm.read', 'api::article.article', [])];
      const tokenPerms = [
        makeTokenPerm(1, 'plugin::cm.read', 'api::article.article', ['admin::is-creator']),
      ];

      const { toDelete, toUpdate } = reconcileTokenPermissionsToUserCeiling(
        userPerms as any,
        tokenPerms as any
      );

      expect(toDelete).toHaveLength(0);
      expect(toUpdate).toHaveLength(1);
      expect(toUpdate[0]).toEqual({ id: 1, conditions: [] });
    });

    test('Deletes a permission whose fields are held under no shared condition', () => {
      const userPerms = [
        makeUserPerm('plugin::cm.read', 'api::article.article', ['admin::is-creator'], ['title']),
        makeUserPerm(
          'plugin::cm.read',
          'api::article.article',
          ['admin::has-draft-state'],
          ['body']
        ),
      ];
      const tokenPerms = [
        makeTokenPerm(1, 'plugin::cm.read', 'api::article.article', [], ['title', 'body']),
        makeTokenPerm(2, 'plugin::cm.read', 'api::article.article', [], ['title']),
      ];

      const { toDelete, toUpdate } = reconcileTokenPermissionsToUserCeiling(
        userPerms as any,
        tokenPerms as any
      );

      expect(toDelete.map((p) => p.id)).toEqual([1]);
      expect(toUpdate).toEqual([{ id: 2, conditions: ['admin::is-creator'] }]);
    });

    test('Keeps permission unchanged when conditions are the same set in different order', () => {
      const userPerms = [
        makeUserPerm('plugin::cm.read', 'api::article.article', [
          'admin::has-draft-state',
          'admin::is-creator',
        ]),
      ];
      const tokenPerms = [
        makeTokenPerm(1, 'plugin::cm.read', 'api::article.article', [
          'admin::is-creator',
          'admin::has-draft-state',
        ]),
      ];

      const { toDelete, toUpdate } = reconcileTokenPermissionsToUserCeiling(
        userPerms as any,
        tokenPerms as any
      );

      expect(toDelete).toHaveLength(0);
      expect(toUpdate).toHaveLength(0);
    });

    test('Moves to toUpdate when token has a condition the user no longer has', () => {
      const userPerms = [
        makeUserPerm('plugin::cm.read', 'api::article.article', ['admin::is-creator']),
      ];
      const tokenPerms = [
        makeTokenPerm(1, 'plugin::cm.read', 'api::article.article', [
          'admin::is-creator',
          'admin::has-draft-state',
        ]),
      ];

      const { toDelete, toUpdate } = reconcileTokenPermissionsToUserCeiling(
        userPerms as any,
        tokenPerms as any
      );

      expect(toDelete).toHaveLength(0);
      expect(toUpdate).toHaveLength(1);
      expect(toUpdate[0]).toEqual({ id: 1, conditions: ['admin::is-creator'] });
    });

    test('Deduplicates conditions when multiple user perms repeat the same condition', () => {
      const userPerms = [
        makeUserPerm('plugin::cm.read', 'api::article.article', ['admin::is-creator']),
        makeUserPerm('plugin::cm.read', 'api::article.article', ['admin::is-creator']),
      ];
      const tokenPerms = [makeTokenPerm(1, 'plugin::cm.read', 'api::article.article', [])];

      const { toUpdate } = reconcileTokenPermissionsToUserCeiling(
        userPerms as any,
        tokenPerms as any
      );

      expect(toUpdate).toHaveLength(1);
      expect(toUpdate[0].conditions).toEqual(['admin::is-creator']);
      expect(toUpdate[0].conditions).toHaveLength(1);
    });

    test('Treats undefined token conditions as empty array (no false toUpdate)', () => {
      const userPerms = [makeUserPerm('plugin::cm.read', 'api::article.article', [])];
      const tokenPerms = [
        {
          id: 1,
          action: 'plugin::cm.read',
          subject: 'api::article.article',
          conditions: undefined,
          properties: {},
        },
      ];

      const { toDelete, toUpdate } = reconcileTokenPermissionsToUserCeiling(
        userPerms as any,
        tokenPerms as any
      );

      expect(toDelete).toHaveLength(0);
      expect(toUpdate).toHaveLength(0);
    });

    test('Inherits the conditions of a conditional holder covering some of the fields', () => {
      const userPerms = [
        makeUserPerm('plugin::cm.read', 'api::article.article', [], ['title']),
        makeUserPerm('plugin::cm.read', 'api::article.article', ['admin::is-creator'], ['body']),
      ];
      const tokenPerms = [
        makeTokenPerm(1, 'plugin::cm.read', 'api::article.article', [], ['title', 'body']),
        makeTokenPerm(
          2,
          'plugin::cm.read',
          'api::article.article',
          ['admin::is-creator'],
          ['title']
        ),
      ];

      const { toDelete, toUpdate } = reconcileTokenPermissionsToUserCeiling(
        userPerms as any,
        tokenPerms as any
      );

      expect(toDelete).toHaveLength(0);
      expect(toUpdate).toEqual([
        { id: 1, conditions: ['admin::is-creator'] },
        { id: 2, conditions: [] },
      ]);
    });

    test('Deletes a field on a locale only held on another locale', () => {
      const userPerms = [
        {
          action: 'plugin::cm.read',
          subject: 'api::article.article',
          conditions: [],
          properties: { fields: ['title'], locales: ['en'] },
        },
      ];
      const tokenPerms = [
        {
          id: 1,
          action: 'plugin::cm.read',
          subject: 'api::article.article',
          conditions: [],
          properties: { fields: ['title'], locales: ['fr'] },
        },
      ];

      const { toDelete, toUpdate } = reconcileTokenPermissionsToUserCeiling(
        userPerms as any,
        tokenPerms as any
      );

      expect(toDelete.map((p) => p.id)).toEqual([1]);
      expect(toUpdate).toHaveLength(0);
    });

    test('Deletes fields and locales held by different permissions', () => {
      const userPerms = [
        {
          action: 'plugin::cm.read',
          subject: 'api::article.article',
          conditions: [],
          properties: { fields: ['title'], locales: ['en'] },
        },
        {
          action: 'plugin::cm.read',
          subject: 'api::article.article',
          conditions: ['admin::is-creator'],
          properties: { fields: ['body'], locales: ['fr'] },
        },
      ];
      const tokenPerms = [
        {
          id: 1,
          action: 'plugin::cm.read',
          subject: 'api::article.article',
          conditions: [],
          properties: { fields: ['title', 'body'], locales: ['en', 'fr'] },
        },
      ];

      const { toDelete, toUpdate } = reconcileTokenPermissionsToUserCeiling(
        userPerms as any,
        tokenPerms as any
      );

      expect(toDelete.map((p) => p.id)).toEqual([1]);
      expect(toUpdate).toHaveLength(0);
    });

    describe('Role-merge condition semantics', () => {
      test('[isCreator] + [isOwner] = [isCreator, isOwner]: both roles cover every field, so both conditions apply', () => {
        const userPerms = [
          makeUserPerm('plugin::cm.read', 'api::article.article', ['admin::is-creator']),
          makeUserPerm('plugin::cm.read', 'api::article.article', ['admin::is-owner']),
        ];
        const tokenPerms = [makeTokenPerm(1, 'plugin::cm.read', 'api::article.article', [])];

        const { toDelete, toUpdate } = reconcileTokenPermissionsToUserCeiling(
          userPerms as any,
          tokenPerms as any
        );

        expect(toDelete).toHaveLength(0);
        expect(toUpdate).toHaveLength(1);
        expect(toUpdate[0].conditions).toEqual(
          expect.arrayContaining(['admin::is-creator', 'admin::is-owner'])
        );
        expect(toUpdate[0].conditions).toHaveLength(2);
      });

      test('[isCreator] + [] = []: one unconditional role clears all conditions', () => {
        const userPerms = [
          makeUserPerm('plugin::cm.read', 'api::article.article', ['admin::is-creator']),
          makeUserPerm('plugin::cm.read', 'api::article.article', []),
        ];
        const tokenPerms = [
          makeTokenPerm(1, 'plugin::cm.read', 'api::article.article', ['admin::is-creator']),
        ];

        const { toDelete, toUpdate } = reconcileTokenPermissionsToUserCeiling(
          userPerms as any,
          tokenPerms as any
        );

        expect(toDelete).toHaveLength(0);
        expect(toUpdate).toHaveLength(1);
        expect(toUpdate[0]).toEqual({ id: 1, conditions: [] });
      });
    });

    test('Treats null and undefined subject as equivalent', () => {
      const userPerms = [makeUserPerm('plugin::cm.settings', null)];
      const tokenPerms = [makeTokenPerm(1, 'plugin::cm.settings', undefined as any)];

      const { toDelete, toUpdate } = reconcileTokenPermissionsToUserCeiling(
        userPerms as any,
        tokenPerms as any
      );

      expect(toDelete).toHaveLength(0);
      expect(toUpdate).toHaveLength(0);
    });
  });

  describe('reconcileParameterizedTokenPermissions', () => {
    const PUBLISH = 'plugin::cm.publish';
    const ARTICLE = 'api::article.article';

    const perm = (overrides: Record<string, unknown> = {}) => ({
      action: PUBLISH,
      subject: ARTICLE,
      conditions: [],
      properties: {},
      actionParameters: { x: 1 },
      ...overrides,
    });
    const tokenPerm = (overrides: Record<string, unknown> = {}) => perm({ id: 1, ...overrides });

    const reconcile = (userPerms: object[], tokenPerms: object[]) =>
      reconcileParameterizedTokenPermissions(userPerms as any, tokenPerms as any);

    test('Keeps a token permission the owner holds with the same action, subject and parameters', () => {
      const { toDelete, toUpdate } = reconcile([perm()], [tokenPerm()]);

      expect(toDelete).toHaveLength(0);
      expect(toUpdate).toHaveLength(0);
    });

    test('Deletes it when the owner only holds the plain action', () => {
      const { toDelete } = reconcile([perm({ actionParameters: {} })], [tokenPerm()]);

      expect(toDelete.map((p) => p.id)).toEqual([1]);
    });

    test('Deletes it when the owner holds other parameters', () => {
      const { toDelete } = reconcile([perm({ actionParameters: { x: 2 } })], [tokenPerm()]);

      expect(toDelete.map((p) => p.id)).toEqual([1]);
    });

    test('Deletes it when the owner holds the same parameters on another subject', () => {
      const { toDelete } = reconcile([perm({ subject: 'api::author.author' })], [tokenPerm()]);

      expect(toDelete.map((p) => p.id)).toEqual([1]);
    });

    test('Deletes it when the owner holds the same parameters on another action', () => {
      const { toDelete } = reconcile([perm({ action: 'plugin::cm.read' })], [tokenPerm()]);

      expect(toDelete.map((p) => p.id)).toEqual([1]);
    });

    test('Compares array parameters as sets', () => {
      const { toDelete } = reconcile(
        [perm({ actionParameters: { ids: ['a', 'b'] } })],
        [tokenPerm({ actionParameters: { ids: ['b', 'a'] } })]
      );

      expect(toDelete).toHaveLength(0);
    });

    test('Deletes it when a field is not covered by the owner permission with the same parameters', () => {
      const { toDelete } = reconcile(
        [perm({ properties: { fields: ['title'] } })],
        [tokenPerm({ properties: { fields: ['title', 'body'] } })]
      );

      expect(toDelete.map((p) => p.id)).toEqual([1]);
    });

    test('Updates the inherited conditions like a plain permission', () => {
      const { toDelete, toUpdate } = reconcile(
        [perm({ conditions: ['admin::is-creator'] })],
        [tokenPerm()]
      );

      expect(toDelete).toHaveLength(0);
      expect(toUpdate).toEqual([{ id: 1, conditions: ['admin::is-creator'] }]);
    });

    test('Ignores token permissions without parameters', () => {
      const { toDelete, toUpdate } = reconcile([], [tokenPerm({ actionParameters: {} })]);

      expect(toDelete).toHaveLength(0);
      expect(toUpdate).toHaveLength(0);
    });
  });

  describe('assignAdminPermissionsToToken', () => {
    test('Does not delete and recreate a permission that only changed order', async () => {
      const superAdmin = { id: 1, roles: [{ code: 'strapi-super-admin' }] } as any;
      const findMany = vi.fn().mockResolvedValue([
        {
          id: 101,
          action: 'plugin::content-manager.explorer.read',
          subject: 'api::article.article',
          properties: { fields: ['body', 'title'], locales: ['fr', 'en'] },
          conditions: ['admin::has-same-role-as-creator', 'admin::is-creator'],
          actionParameters: {},
        },
      ]);
      const createMany = vi.fn();
      const deleteByIds = vi.fn();

      global.strapi = {
        admin: {
          services: {
            permission: {
              findMany,
              createMany,
              deleteByIds,
              actionProvider: {
                values: vi.fn(() => [
                  {
                    actionId: 'plugin::content-manager.explorer.read',
                    section: 'contentTypes',
                    subjects: ['api::article.article'],
                  },
                ]),
              },
              conditionProvider: { has: vi.fn(() => true) },
            },
          },
        },
      } as any;

      await assignAdminPermissionsToToken(
        10,
        [
          {
            action: 'plugin::content-manager.explorer.read',
            subject: 'api::article.article',
            properties: { fields: ['title', 'body'], locales: ['en', 'fr'] },
            conditions: ['admin::is-creator', 'admin::has-same-role-as-creator'],
          },
        ],
        superAdmin
      );

      expect(deleteByIds).not.toHaveBeenCalled();
      expect(createMany).not.toHaveBeenCalled();
    });

    describe('second pass with a calling token', () => {
      // The update path clamps once, then again here: both passes must agree
      const READ = 'plugin::content-manager.explorer.read';
      const ARTICLE = 'api::article.article';
      const IS_CREATOR = 'admin::is-creator';
      const read = (conditions: string[]) => ({
        action: READ,
        subject: ARTICLE,
        properties: { fields: ['title'] },
        conditions,
      });

      const setup = (ownerPermissions: object[]) => {
        const createMany = vi.fn().mockResolvedValue([]);

        global.strapi = {
          admin: {
            services: {
              permission: {
                findUserPermissions: vi.fn().mockResolvedValue(ownerPermissions),
                findMany: vi.fn().mockResolvedValue([]),
                createMany,
                deleteByIds: vi.fn(),
                actionProvider: {
                  ...ceilingProviders().actionProvider,
                  values: vi.fn(() => [
                    { actionId: READ, section: 'contentTypes', subjects: [ARTICLE] },
                  ]),
                },
                conditionProvider: { has: vi.fn(() => true) },
              },
            },
          },
        } as any;

        return createMany;
      };

      test('Inherits the owner conditions for a limited owner', async () => {
        const owner = { id: 42, roles: [{ code: 'strapi-editor' }] } as any;
        const createMany = setup([read([IS_CREATOR])]);

        await assignAdminPermissionsToToken(10, [read([])] as any, owner, [
          read([IS_CREATOR]),
        ] as any);

        expect(createMany).toHaveBeenCalledWith([
          expect.objectContaining({ conditions: [IS_CREATOR], apiToken: 10 }),
        ]);
      });

      test('Rejects for a limited owner when the owner conditions are outside the calling token', async () => {
        const owner = { id: 42, roles: [{ code: 'strapi-editor' }] } as any;
        const createMany = setup([read([])]);

        await expect(
          assignAdminPermissionsToToken(10, [read([IS_CREATOR])] as any, owner, [
            read([IS_CREATOR]),
          ] as any)
        ).rejects.toThrow("not held by the calling token under the owner's conditions");
        expect(createMany).not.toHaveBeenCalled();
      });

      test('Keeps the calling token condition for a super-admin owner', async () => {
        const owner = { id: 1, roles: [{ code: 'strapi-super-admin' }] } as any;
        const createMany = setup([]);

        await assignAdminPermissionsToToken(10, [read([])] as any, owner, [
          read([IS_CREATOR]),
        ] as any);

        expect(createMany).toHaveBeenCalledWith([
          expect.objectContaining({ conditions: [IS_CREATOR], apiToken: 10 }),
        ]);
      });
    });
  });

  describe('syncApiTokenPermissionsForUser', () => {
    const buildStrapi = ({
      user,
      userPermissions,
      tokens,
      dbQueryMocks = {},
      localizedSubjects,
      conditions,
    }: {
      user: object | null;
      userPermissions: object[];
      tokens: object[];
      dbQueryMocks?: Record<string, Mock>;
      localizedSubjects?: string[];
      conditions?: string[];
    }) => {
      const updateMock = vi.fn().mockResolvedValue({});
      const deleteByIdsMock = vi.fn().mockResolvedValue({});
      const warnMock = vi.fn();

      global.strapi = {
        db: {
          query: vi.fn((model: string) => {
            if (model === 'admin::user') {
              return { findOne: vi.fn().mockResolvedValue(user) };
            }
            if (model === 'admin::api-token') {
              return { findMany: vi.fn().mockResolvedValue(tokens) };
            }
            if (model === 'admin::permission') {
              return { update: updateMock };
            }
            return dbQueryMocks[model] ?? {};
          }),
        },
        config: { get: vi.fn(() => '') },
        log: { warn: warnMock },
        admin: {
          services: {
            permission: {
              findUserPermissions: vi.fn().mockResolvedValue(userPermissions),
              deleteByIds: deleteByIdsMock,
              ...ceilingProviders({ localizedSubjects, conditions }),
            },
          },
        },
      } as any;

      return { updateMock, deleteByIdsMock, warnMock };
    };

    test('Skips sync when user does not exist', async () => {
      const { deleteByIdsMock } = buildStrapi({ user: null, userPermissions: [], tokens: [] });

      await syncApiTokenPermissionsForUser(99);

      expect(deleteByIdsMock).not.toHaveBeenCalled();
    });

    test('Skips sync for super-admin users', async () => {
      const superAdmin = { id: 1, roles: [{ code: 'strapi-super-admin' }] };
      const { deleteByIdsMock } = buildStrapi({
        user: superAdmin,
        userPermissions: [],
        tokens: [],
      });

      await syncApiTokenPermissionsForUser(1);

      expect(deleteByIdsMock).not.toHaveBeenCalled();
    });

    describe('token permissions with action parameters', () => {
      const user = { id: 1, roles: [{ code: 'strapi-editor' }] };
      const PUBLISH = 'plugin::cm.publish';
      const ARTICLE = 'api::article.article';
      const parameterized = {
        id: 101,
        action: PUBLISH,
        subject: ARTICLE,
        conditions: [],
        properties: {},
        actionParameters: { x: 1 },
      };
      const tokens = [{ id: 10, name: 'my-token', adminPermissions: [parameterized] }];

      test('Deletes one the owner no longer holds and names it in the warning', async () => {
        const { deleteByIdsMock, warnMock } = buildStrapi({
          user,
          // The owner still holds the plain action, not the parameterized one
          userPermissions: [{ action: PUBLISH, subject: ARTICLE, conditions: [], properties: {} }],
          tokens,
        });

        await syncApiTokenPermissionsForUser(1);

        expect(deleteByIdsMock).toHaveBeenCalledWith([101]);
        expect(warnMock).toHaveBeenCalledWith(expect.stringContaining(`101 "${PUBLISH}"`));
      });

      test('Keeps one the owner holds with the same action, subject and parameters', async () => {
        const { deleteByIdsMock, updateMock } = buildStrapi({
          user,
          userPermissions: [{ ...parameterized, id: undefined }],
          tokens,
        });

        await syncApiTokenPermissionsForUser(1);

        expect(deleteByIdsMock).not.toHaveBeenCalled();
        expect(updateMock).not.toHaveBeenCalled();
      });
    });

    test('Deletes token permissions that are no longer in the user scope', async () => {
      const user = { id: 1, roles: [{ code: 'strapi-editor' }] };
      const userPermissions = [
        {
          action: 'plugin::cm.read',
          subject: 'api::article.article',
          conditions: [],
          properties: {},
        },
      ];
      const tokens = [
        {
          id: 10,
          adminPermissions: [
            {
              id: 101,
              action: 'plugin::cm.read',
              subject: 'api::article.article',
              conditions: [],
              properties: {},
            },
            {
              id: 102,
              action: 'plugin::cm.delete',
              subject: 'api::article.article',
              conditions: [],
              properties: {},
            },
          ],
        },
      ];

      const { deleteByIdsMock, updateMock, warnMock } = buildStrapi({
        user,
        userPermissions,
        tokens,
      });

      await syncApiTokenPermissionsForUser(1);

      expect(deleteByIdsMock).toHaveBeenCalledWith([102]);
      expect(updateMock).not.toHaveBeenCalled();
      expect(warnMock).toHaveBeenCalledTimes(1);
      expect(warnMock).toHaveBeenCalledWith(expect.stringContaining('102 "plugin::cm.delete"'));
    });

    test('Updates conditions on token permissions whose conditions have drifted', async () => {
      const user = { id: 1, roles: [{ code: 'strapi-editor' }] };
      const userPermissions = [
        {
          action: 'plugin::cm.read',
          subject: 'api::article.article',
          conditions: ['admin::is-creator'],
          properties: {},
        },
      ];
      const tokens = [
        {
          id: 10,
          adminPermissions: [
            {
              id: 101,
              action: 'plugin::cm.read',
              subject: 'api::article.article',
              conditions: [],
              properties: {},
            },
          ],
        },
      ];

      const { deleteByIdsMock, updateMock, warnMock } = buildStrapi({
        user,
        userPermissions,
        tokens,
      });

      await syncApiTokenPermissionsForUser(1);

      expect(deleteByIdsMock).not.toHaveBeenCalled();
      expect(updateMock).toHaveBeenCalledWith({
        where: { id: 101 },
        data: { conditions: ['admin::is-creator'] },
      });
      expect(warnMock).toHaveBeenCalledTimes(1);
      expect(warnMock).toHaveBeenCalledWith(expect.stringContaining('101 "plugin::cm.read"'));
    });

    test('Escapes the token name and actions in each warning, so a warning stays on one line', async () => {
      const user = { id: 1, roles: [{ code: 'strapi-editor' }] };
      const userPermissions = [
        {
          action: 'plugin::cm.read',
          subject: 'api::article.article',
          conditions: ['admin::is-creator'],
          properties: {},
        },
      ];
      const tokens = [
        {
          id: 10,
          name: 'QA clamp\ntoken\r"quoted"\u2028\u2029\u0085\u007f\u009b\u202eend',
          adminPermissions: [
            {
              id: 101,
              action: 'plugin::cm.read',
              subject: 'api::article.article',
              conditions: [],
              properties: {},
            },
            {
              id: 102,
              action: 'plugin::cm.delete\u001b[2J',
              subject: 'api::article.article',
              conditions: [],
              properties: {},
            },
          ],
        },
      ];

      const { warnMock } = buildStrapi({ user, userPermissions, tokens });

      await syncApiTokenPermissionsForUser(1);

      expect(warnMock).toHaveBeenCalledTimes(2);
      for (const [message] of warnMock.mock.calls) {
        expect(message).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
        expect(message).toContain(
          'Admin token 10 ("QA clamp\\ntoken\\r\\"quoted\\"\\u2028\\u2029\\u0085\\u007f\\u009b\\u202eend") of user 1'
        );
      }
      expect(warnMock).toHaveBeenCalledWith(
        expect.stringContaining('102 "plugin::cm.delete\\u001b[2J"')
      );
    });

    test('Does nothing when token permissions are already in sync', async () => {
      const user = { id: 1, roles: [{ code: 'strapi-editor' }] };
      const userPermissions = [
        {
          action: 'plugin::cm.read',
          subject: 'api::article.article',
          conditions: [],
          properties: {},
        },
      ];
      const tokens = [
        {
          id: 10,
          adminPermissions: [
            {
              id: 101,
              action: 'plugin::cm.read',
              subject: 'api::article.article',
              conditions: [],
              properties: {},
            },
          ],
        },
      ];

      const { deleteByIdsMock, updateMock, warnMock } = buildStrapi({
        user,
        userPermissions,
        tokens,
      });

      await syncApiTokenPermissionsForUser(1);

      expect(deleteByIdsMock).not.toHaveBeenCalled();
      expect(updateMock).not.toHaveBeenCalled();
      expect(warnMock).not.toHaveBeenCalled();
    });

    test('Skips tokens with no adminPermissions', async () => {
      const user = { id: 1, roles: [{ code: 'strapi-editor' }] };
      const tokens = [{ id: 10, adminPermissions: [] }];

      const { deleteByIdsMock, updateMock } = buildStrapi({ user, userPermissions: [], tokens });

      await syncApiTokenPermissionsForUser(1);

      expect(deleteByIdsMock).not.toHaveBeenCalled();
      expect(updateMock).not.toHaveBeenCalled();
    });
    test('Keeps a token permission on a subject that is not localized despite owner locales', async () => {
      // The engine ignores locales on a type that is not localized, e.g. after turning it off
      const user = { id: 1, roles: [{ code: 'strapi-editor' }] };
      const read = (properties: Record<string, unknown>, id?: number) => ({
        ...(id === undefined ? {} : { id }),
        action: 'plugin::cm.read',
        subject: 'api::tag.tag',
        conditions: [],
        properties,
      });

      const { deleteByIdsMock, updateMock } = buildStrapi({
        user,
        userPermissions: [read({ fields: ['name'], locales: ['en'] })],
        tokens: [{ id: 10, adminPermissions: [read({ fields: ['name'] }, 101)] }],
      });

      await syncApiTokenPermissionsForUser(1);

      expect(deleteByIdsMock).not.toHaveBeenCalled();
      expect(updateMock).not.toHaveBeenCalled();
    });

    test('Keeps a token permission under a condition not registered yet', async () => {
      // At startup the re-clamp runs before the app's bootstrap() registers custom conditions
      const CUSTOM = 'api::is-in-team';
      const user = { id: 1, roles: [{ code: 'strapi-editor' }] };
      const read = (conditions: string[], id?: number) => ({
        ...(id === undefined ? {} : { id }),
        action: 'plugin::cm.read',
        subject: 'api::article.article',
        conditions,
        properties: {},
      });

      const { deleteByIdsMock, updateMock } = buildStrapi({
        user,
        userPermissions: [read([CUSTOM])],
        tokens: [{ id: 10, adminPermissions: [read([CUSTOM], 101)] }],
        conditions: ['admin::is-creator'],
      });

      await syncApiTokenPermissionsForUser(1);

      expect(deleteByIdsMock).not.toHaveBeenCalled();
      expect(updateMock).not.toHaveBeenCalled();
    });

    test('Reads an owner permission with no locales key as no locale', async () => {
      const ARTICLE = 'api::article.article';
      const user = { id: 1, roles: [{ code: 'strapi-editor' }] };
      // Stored without a `locales` key: on a localized subject the engine enforces no locale
      const userPermissions = [
        {
          action: 'plugin::cm.read',
          subject: ARTICLE,
          conditions: [],
          properties: { fields: ['title'] },
        },
      ];
      const tokenPermission = (id: number, properties: Record<string, unknown>) => ({
        id,
        action: 'plugin::cm.read',
        subject: ARTICLE,
        conditions: [],
        properties,
      });
      const tokens = [
        {
          id: 10,
          adminPermissions: [
            tokenPermission(101, { fields: ['title'], locales: null }),
            tokenPermission(102, { fields: ['title'] }),
          ],
        },
      ];

      const { deleteByIdsMock, updateMock } = buildStrapi({
        user,
        userPermissions,
        tokens,
        localizedSubjects: [ARTICLE],
      });

      await syncApiTokenPermissionsForUser(1);

      expect(deleteByIdsMock).toHaveBeenCalledWith([101]);
      expect(updateMock).not.toHaveBeenCalled();
    });
  });

  describe('syncApiTokenPermissionsForAllUsers', () => {
    const buildStrapi = ({
      tokens,
      findUser = vi.fn(async ({ where }) => ({
        id: where.id,
        roles: [{ code: 'strapi-editor' }],
      })),
    }: {
      tokens: object[];
      findUser?: Mock;
    }) => {
      // The first query lists every admin token, the per-owner ones return none
      const findTokens = vi.fn().mockResolvedValueOnce(tokens).mockResolvedValue([]);
      const findUserPermissions = vi.fn().mockResolvedValue([]);
      const warnMock = vi.fn();

      global.strapi = {
        db: {
          query: vi.fn((model: string) => {
            if (model === 'admin::user') {
              return { findOne: findUser };
            }
            if (model === 'admin::api-token') {
              return { findMany: findTokens };
            }
            return {};
          }),
        },
        log: { warn: warnMock },
        admin: {
          services: {
            permission: { findUserPermissions, deleteByIds: vi.fn(), ...ceilingProviders() },
          },
        },
      } as any;

      return { findTokens, findUser, findUserPermissions, warnMock };
    };

    test('Re-clamps each owner of a permissioned admin token once', async () => {
      const { findTokens, findUser } = buildStrapi({
        tokens: [
          { id: 10, adminUserOwner: { id: 1 }, adminPermissions: [{ id: 101 }] },
          { id: 11, adminUserOwner: { id: 2 }, adminPermissions: [{ id: 102 }] },
          { id: 12, adminUserOwner: { id: 1 }, adminPermissions: [{ id: 103 }] },
          { id: 13, adminUserOwner: { id: 3 }, adminPermissions: [] },
          { id: 14, adminUserOwner: null, adminPermissions: [{ id: 104 }] },
        ],
      });

      await syncApiTokenPermissionsForAllUsers();

      expect(findTokens).toHaveBeenNthCalledWith(1, {
        where: { kind: 'admin' },
        populate: { adminUserOwner: { select: ['id'] }, adminPermissions: { select: ['id'] } },
      });
      expect(findUser.mock.calls.map(([{ where }]) => where.id)).toEqual([1, 2]);
    });

    test('Queries nothing else when there is no admin token', async () => {
      const { findTokens, findUser, findUserPermissions } = buildStrapi({ tokens: [] });

      await syncApiTokenPermissionsForAllUsers();

      expect(findTokens).toHaveBeenCalledTimes(1);
      expect(findUser).not.toHaveBeenCalled();
      expect(findUserPermissions).not.toHaveBeenCalled();
    });

    test('Logs an owner that fails and carries on with the next one', async () => {
      const findUser = vi
        .fn()
        .mockRejectedValueOnce(new Error('connection lost'))
        .mockResolvedValue({ id: 2, roles: [{ code: 'strapi-editor' }] });
      const { warnMock, findUserPermissions } = buildStrapi({
        tokens: [
          { id: 10, adminUserOwner: { id: 1 }, adminPermissions: [{ id: 101 }] },
          { id: 11, adminUserOwner: { id: 2 }, adminPermissions: [{ id: 102 }] },
        ],
        findUser,
      });

      await expect(syncApiTokenPermissionsForAllUsers()).resolves.toBeUndefined();

      expect(warnMock).toHaveBeenCalledTimes(1);
      expect(warnMock).toHaveBeenCalledWith(expect.stringContaining('user 1'));
      expect(warnMock).toHaveBeenCalledWith(expect.stringContaining('connection lost'));
      expect(findUser).toHaveBeenCalledTimes(2);
      expect(findUserPermissions).toHaveBeenCalledTimes(1);
    });
  });

  describe('enforceAdminPermissionsCeiling — super-admin condition sanitization', () => {
    const superAdmin = { id: 1, roles: [{ code: 'strapi-super-admin' }] } as any;

    const makeStrapWithConditions = (knownConditions: string[]) => {
      global.strapi = {
        admin: {
          services: {
            permission: {
              conditionProvider: {
                has: (condition: string) => knownConditions.includes(condition),
              },
            },
          },
        },
      } as any;
    };

    test('Returns permissions unchanged when all conditions are registered', async () => {
      makeStrapWithConditions(['admin::is-creator']);

      const permissions = [
        {
          action: 'plugin::cm.read',
          subject: 'api::article.article',
          conditions: ['admin::is-creator'],
          properties: {},
        },
      ];

      const result = await enforceAdminPermissionsCeiling(superAdmin, permissions);

      expect(result).toHaveLength(1);
      expect(result[0].conditions).toEqual(['admin::is-creator']);
    });

    test('Strips unregistered conditions from super-admin permissions', async () => {
      makeStrapWithConditions(['admin::is-creator']);

      const permissions = [
        {
          action: 'plugin::cm.read',
          subject: 'api::article.article',
          conditions: ['admin::is-creator', 'plugin::unknown.bogus-condition'],
          properties: {},
        },
      ];

      const result = await enforceAdminPermissionsCeiling(superAdmin, permissions);

      expect(result).toHaveLength(1);
      expect(result[0].conditions).toEqual(['admin::is-creator']);
    });

    test('Strips all conditions when none are registered', async () => {
      makeStrapWithConditions([]);

      const permissions = [
        {
          action: 'plugin::cm.read',
          subject: 'api::article.article',
          conditions: ['plugin::unknown.bogus-condition'],
          properties: {},
        },
      ];

      const result = await enforceAdminPermissionsCeiling(superAdmin, permissions);

      expect(result).toHaveLength(1);
      expect(result[0].conditions).toEqual([]);
    });

    test('Returns empty array for empty input', async () => {
      makeStrapWithConditions([]);

      const result = await enforceAdminPermissionsCeiling(superAdmin, []);

      expect(result).toEqual([]);
    });
  });

  describe('enforceAdminPermissionsCeiling — field ceiling edge case', () => {
    test('rejects when owner is field-restricted but request omits properties.fields', async () => {
      const ownerUser = { id: 42, roles: [{ code: 'strapi-editor' }] } as any;
      const ownerPermissions = [
        {
          action: 'plugin::content-manager.explorer.update',
          subject: 'api::article.article',
          conditions: [],
          properties: { fields: ['title'] },
        },
      ];

      global.strapi = {
        admin: {
          services: {
            permission: {
              findUserPermissions: vi.fn().mockResolvedValue(ownerPermissions),
              ...ceilingProviders(),
            },
          },
        },
      } as any;

      const requestedPermissions = [
        {
          action: 'plugin::content-manager.explorer.update',
          subject: 'api::article.article',
          conditions: [],
          // No properties.fields provided: this should not widen beyond owner's field ceiling.
        },
      ] as any;

      await expect(enforceAdminPermissionsCeiling(ownerUser, requestedPermissions)).rejects.toThrow(
        'fields are required due to owner field restrictions'
      );
    });
  });

  describe('enforceAdminPermissionsCeiling — per-permission rule', () => {
    const READ = 'plugin::content-manager.explorer.read';
    const ARTICLE = 'api::article.article';
    const ownerUser = { id: 42, roles: [{ code: 'strapi-editor' }] } as any;

    const read = (properties: Record<string, unknown>, conditions: string[] = []) => ({
      action: READ,
      subject: ARTICLE,
      properties,
      conditions,
    });

    beforeEach(() => {
      // `title` on `en` unconditionally, `body` on `fr` only for entries the owner created
      const ownerPermissions = [
        read({ fields: ['title'], locales: ['en'] }),
        read({ fields: ['body'], locales: ['fr'] }, ['admin::is-creator']),
      ];

      global.strapi = {
        admin: {
          services: {
            permission: {
              findUserPermissions: vi.fn().mockResolvedValue(ownerPermissions),
              ...ceilingProviders({ localizedSubjects: [ARTICLE] }),
            },
          },
        },
      } as any;
    });

    test('Rejects a field on a locale that only another owner permission holds', async () => {
      await expect(
        enforceAdminPermissionsCeiling(ownerUser, [
          read({ fields: ['title'], locales: ['fr'] }),
        ] as any)
      ).rejects.toThrow(
        `Exceeding: ${READ} on ${ARTICLE} (fields, locales and conditions are not held together)`
      );
    });

    test('Rejects fields held by different owner permissions on one locale', async () => {
      await expect(
        enforceAdminPermissionsCeiling(ownerUser, [
          read({ fields: ['title', 'body'], locales: ['en'] }),
        ] as any)
      ).rejects.toThrow('fields, locales and conditions are not held together');
    });

    test('Ignores the owner locales on a subject that is not localized', async () => {
      // Stale locales, e.g. left after the localization of the type was turned off: the engine
      // ignores them there, so they restrict nothing
      const AUTHOR = 'api::author.author';
      const ownerPermissions = [
        { action: READ, subject: AUTHOR, properties: { fields: ['name'], locales: ['en'] } },
      ];

      global.strapi = {
        admin: {
          services: {
            permission: {
              findUserPermissions: vi.fn().mockResolvedValue(ownerPermissions),
              ...ceilingProviders({ localizedSubjects: [ARTICLE] }),
            },
          },
        },
      } as any;

      const requested = [
        { action: READ, subject: AUTHOR, properties: { fields: ['name'] } },
        { action: READ, subject: AUTHOR, properties: { fields: ['name'], locales: ['fr'] } },
      ];

      await expect(enforceAdminPermissionsCeiling(ownerUser, requested as any)).resolves.toEqual(
        requested.map((permission) => ({ ...permission, conditions: [] }))
      );
    });

    test('Inherits the conditions of the owner permission covering the request', async () => {
      await expect(
        enforceAdminPermissionsCeiling(ownerUser, [
          read({ fields: ['body'], locales: ['fr'] }),
          read({ fields: ['title'], locales: ['en'] }, ['admin::is-creator']),
        ] as any)
      ).resolves.toEqual([
        read({ fields: ['body'], locales: ['fr'] }, ['admin::is-creator']),
        read({ fields: ['title'], locales: ['en'] }, []),
      ]);
    });
  });

  describe('enforceAdminPermissionsCeiling — calling token', () => {
    const READ = 'plugin::content-manager.explorer.read';
    const ARTICLE = 'api::article.article';
    const IS_CREATOR = 'admin::is-creator';
    const SAME_ROLE = 'admin::has-same-role-as-creator';
    const ownerUser = { id: 42, roles: [{ code: 'strapi-editor' }] } as any;
    const superAdminOwner = { id: 1, roles: [{ code: 'strapi-super-admin' }] } as any;

    const read = (fields: string[] | null, conditions: string[] = []) => ({
      action: READ,
      subject: ARTICLE,
      properties: fields === null ? {} : { fields },
      conditions,
    });

    const setupOwner = (ownerPermissions: object[]) => {
      const findUserPermissions = vi.fn().mockResolvedValue(ownerPermissions);

      global.strapi = {
        admin: {
          services: {
            permission: { findUserPermissions, ...ceilingProviders() },
          },
        },
      } as any;

      return findUserPermissions;
    };

    test('A super-admin owner does not lift the calling token check', async () => {
      setupOwner([]);

      await expect(
        enforceAdminPermissionsCeiling(
          superAdminOwner,
          [read(['title', 'body'])] as any,
          [read(['title'])] as any
        )
      ).rejects.toThrow(`Exceeding: ${READ} on ${ARTICLE} (not held by the calling token`);
    });

    test('Accepts what the calling token holds for a super-admin owner', async () => {
      const findUserPermissions = setupOwner([]);

      await expect(
        enforceAdminPermissionsCeiling(
          superAdminOwner,
          [read(['title'])] as any,
          [read(null)] as any
        )
      ).resolves.toEqual([read(['title'])]);
      expect(findUserPermissions).not.toHaveBeenCalled();
    });

    test('Rejects what a stale calling token holds but the owner no longer does', async () => {
      setupOwner([read(['title'])]);

      await expect(
        enforceAdminPermissionsCeiling(
          ownerUser,
          [read(['body'])] as any,
          [read(['title', 'body'])] as any
        )
      ).rejects.toThrow(`Exceeding: ${READ} on ${ARTICLE} (not held by the owner`);
    });

    test('Rejects what the owner holds but the calling token does not', async () => {
      setupOwner([read(['title', 'body'])]);

      await expect(
        enforceAdminPermissionsCeiling(ownerUser, [read(['body'])] as any, [read(['title'])] as any)
      ).rejects.toThrow('not held by the calling token');
    });

    // The owner re-sync makes a token's conditions follow its owner, so a stricter condition
    // taken from the calling token would be widened on the next role change
    test('Rejects when the owner holds the field unconditionally and the calling token under a condition', async () => {
      setupOwner([read(['title'])]);

      await expect(
        enforceAdminPermissionsCeiling(
          ownerUser,
          [read(['title'])] as any,
          [read(['title'], [IS_CREATOR])] as any
        )
      ).rejects.toThrow(
        `Exceeding: ${READ} on ${ARTICLE} (not held by the calling token under the owner's conditions)`
      );
    });

    test('Inherits the owner conditions when the calling token holds them', async () => {
      setupOwner([read(['title'], [SAME_ROLE])]);

      await expect(
        enforceAdminPermissionsCeiling(
          ownerUser,
          [read(['title'])] as any,
          [read(['title'], [IS_CREATOR, SAME_ROLE])] as any
        )
      ).resolves.toEqual([read(['title'], [SAME_ROLE])]);
    });

    test('Rejects when the calling token holds only some of the owner conditions', async () => {
      setupOwner([read(['title'], [IS_CREATOR, SAME_ROLE])]);

      await expect(
        enforceAdminPermissionsCeiling(
          ownerUser,
          [read(['title'])] as any,
          [read(['title'], [SAME_ROLE])] as any
        )
      ).rejects.toThrow("not held by the calling token under the owner's conditions");
    });

    test('Rejects when the calling token and the owner share no condition', async () => {
      setupOwner([read(['title'], [SAME_ROLE])]);

      await expect(
        enforceAdminPermissionsCeiling(
          ownerUser,
          [read(['title'])] as any,
          [read(['title'], [IS_CREATOR])] as any
        )
      ).rejects.toThrow("not held by the calling token under the owner's conditions");
    });

    test('Inherits the calling token condition for a super-admin owner', async () => {
      setupOwner([]);

      await expect(
        enforceAdminPermissionsCeiling(
          superAdminOwner,
          [read(['title'])] as any,
          [read(['title'], [IS_CREATOR])] as any
        )
      ).resolves.toEqual([read(['title'], [IS_CREATOR])]);
    });

    test('Rejects a field the calling token got under a condition only because of another field', async () => {
      // The owner holds `title` unconditionally and `authorName` under is-creator, so a token
      // for both inherits is-creator; a child for `title` alone inherits the owner's `[]`
      setupOwner([read(['title']), read(['authorName'], [IS_CREATOR])]);

      await expect(
        enforceAdminPermissionsCeiling(
          ownerUser,
          [read(['title'])] as any,
          [read(['title', 'authorName'], [IS_CREATOR])] as any
        )
      ).rejects.toThrow("not held by the calling token under the owner's conditions");
    });

    test('Rejects everything for a calling token that holds nothing, even for a super-admin owner', async () => {
      setupOwner([]);

      await expect(
        enforceAdminPermissionsCeiling(superAdminOwner, [read(['title'])] as any, [])
      ).rejects.toThrow(`Exceeding: ${READ} on ${ARTICLE} (not held by the calling token)`);
    });
  });

  describe('enforceAdminPermissionsCeiling — owner permission with no locales key', () => {
    const READ = 'plugin::content-manager.explorer.read';
    const ARTICLE = 'api::article.article';
    const ownerUser = { id: 42, roles: [{ code: 'strapi-editor' }] } as any;

    const setupOwner = (ownerPermissions: object[]) => {
      global.strapi = {
        admin: {
          services: {
            permission: {
              findUserPermissions: vi.fn().mockResolvedValue(ownerPermissions),
              ...ceilingProviders({ localizedSubjects: [ARTICLE] }),
            },
          },
        },
      } as any;
    };

    test('Rejects every locale when the owner holds no locales key', async () => {
      setupOwner([{ action: READ, subject: ARTICLE, properties: { fields: ['title'] } }]);

      await expect(
        enforceAdminPermissionsCeiling(ownerUser, [
          { action: READ, subject: ARTICLE, properties: { fields: ['title'], locales: null } },
        ] as any)
      ).rejects.toThrow(
        `Exceeding: ${READ} on ${ARTICLE} (locales are required due to owner locale restrictions)`
      );
    });

    test('Accepts and keeps a request with no locales key when the owner holds none', async () => {
      setupOwner([{ action: READ, subject: ARTICLE, properties: { fields: ['title'] } }]);

      const result = await enforceAdminPermissionsCeiling(ownerUser, [
        { action: READ, subject: ARTICLE, properties: { fields: ['title'] } },
      ] as any);

      expect(result).toEqual([
        { action: READ, subject: ARTICLE, properties: { fields: ['title'] }, conditions: [] },
      ]);
    });

    test('Accepts a request with no locales key against a locale-restricted owner', async () => {
      // The engine enforces the request as no locale, so it needs nothing to cover it
      setupOwner([
        { action: READ, subject: ARTICLE, properties: { fields: ['title'], locales: ['en'] } },
      ]);

      const result = await enforceAdminPermissionsCeiling(ownerUser, [
        { action: READ, subject: ARTICLE, properties: { fields: ['title'] } },
      ] as any);

      expect(result).toEqual([
        { action: READ, subject: ARTICLE, properties: { fields: ['title'] }, conditions: [] },
      ]);
    });
  });

  describe('enforceAdminPermissionsCeiling — unregistered owner conditions', () => {
    const READ = 'plugin::content-manager.explorer.read';
    const ARTICLE = 'api::article.article';
    const UNKNOWN = 'admin::does-not-exist';
    const IS_CREATOR = 'admin::is-creator';
    const ownerUser = { id: 42, roles: [{ code: 'strapi-editor' }] } as any;
    const read = (conditions: string[]) => ({
      action: READ,
      subject: ARTICLE,
      properties: { fields: ['title'] },
      conditions,
    });

    const setupOwner = (ownerPermissions: object[]) => {
      global.strapi = {
        admin: {
          services: {
            permission: {
              findUserPermissions: vi.fn().mockResolvedValue(ownerPermissions),
              ...ceilingProviders({ conditions: [IS_CREATOR] }),
            },
          },
        },
      } as any;
    };

    test('Rejects a permission the owner holds only under an unregistered condition', async () => {
      setupOwner([read([UNKNOWN])]);

      await expect(
        enforceAdminPermissionsCeiling(ownerUser, [read([UNKNOWN])] as any)
      ).rejects.toThrow(`Exceeding: ${READ} on ${ARTICLE}`);
    });

    test('Inherits only the registered owner conditions', async () => {
      setupOwner([read([IS_CREATOR, UNKNOWN])]);

      await expect(enforceAdminPermissionsCeiling(ownerUser, [read([])] as any)).resolves.toEqual([
        read([IS_CREATOR]),
      ]);
    });
  });
});
