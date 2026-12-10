import { describe, test, expect, vi } from 'vitest';
import { errors } from '@strapi/utils';
// @ts-expect-error - types are not generated for this file
// eslint-disable-next-line import/no-relative-packages
import createContext from '../../../../../../../tests/helpers/create-context';
import formExtensionsService from '../../services/form-extensions';
import userController from '../user';

describe('User Controller', () => {
  describe('Create User', () => {
    const body = {
      firstname: 'Kai',
      lastname: 'Doe',
      email: 'kaidoe@email.com',
      roles: [1, 2],
    };

    test('Fails if user already exist', async () => {
      const exists = vi.fn(() => Promise.resolve(true));
      const ctx = createContext({ body }) as any;

      global.strapi = {
        admin: {
          services: {
            user: {
              exists,
            },
          },
        },
      } as any;

      expect.assertions(3);

      try {
        await userController.create(ctx);
      } catch (e: any) {
        expect(e instanceof errors.ApplicationError).toBe(true);
        expect(e.message).toEqual('Email already taken');
      }

      expect(exists).toHaveBeenCalledWith({ email: body.email });
    });

    test('Create User Successfully', async () => {
      const create = vi.fn(() => Promise.resolve(body));
      const exists = vi.fn(() => Promise.resolve(false));
      const sanitizeUser = vi.fn((user) => Promise.resolve(user));
      const created = vi.fn();
      const ctx = createContext({ body }, { created }) as any;

      global.strapi = {
        admin: {
          services: {
            user: {
              exists,
              create,
              sanitizeUser,
            },
          },
        },
      } as any;

      await userController.create(ctx);

      expect(exists).toHaveBeenCalledWith({ email: body.email });
      expect(create).toHaveBeenCalledWith(body);
      expect(sanitizeUser).toHaveBeenCalled();
      expect(created).toHaveBeenCalled();
    });

    test('Create User Successfully with camelCase email', async () => {
      const camelCaseBody = { ...body, email: 'kAiDoE@CamelCaSE.com' };
      const create = vi.fn(() => Promise.resolve(camelCaseBody));
      const exists = vi.fn(() => Promise.resolve(false));
      const sanitizeUser = vi.fn((user) => Promise.resolve(user));
      const created = vi.fn();
      const ctx = createContext({ body: camelCaseBody }, { created }) as any;

      global.strapi = {
        admin: {
          services: {
            user: {
              exists,
              create,
              sanitizeUser,
            },
          },
        },
      } as any;

      await userController.create(ctx);

      const lowerEmail = camelCaseBody.email.toLowerCase();
      expect(exists).toHaveBeenCalledWith({ email: lowerEmail });
      expect(create).toHaveBeenCalledWith({
        ...camelCaseBody,
        email: lowerEmail,
      });
      expect(sanitizeUser).toHaveBeenCalled();
      expect(created).toHaveBeenCalled();
    });
  });

  describe('Find a user by its ID', () => {
    const user = {
      id: 1,
      firstname: 'Kai',
      lastname: 'Doe',
      email: 'kaidoe@email.com',
      roles: [1, 2],
    };

    test('Find a user correctly', async () => {
      const findOne = vi.fn(() => user);
      const sanitizeUser = vi.fn((user) => user);
      const ctx = createContext(
        { params: { id: user.id } },
        { state: { userAbility: { can: () => false } } }
      ) as any;

      global.strapi = {
        admin: {
          services: {
            user: { findOne, sanitizeUser },
            mfa: { isEnabled: () => false },
          },
        },
      } as any;

      await userController.findOne(ctx);

      expect(findOne).toHaveBeenCalledWith(user.id);
      expect(sanitizeUser).toHaveBeenCalledWith(user);
      expect(ctx.body).toStrictEqual({ data: user });
    });

    test('User not found', async () => {
      const fakeId = 42;
      const notFound = vi.fn();
      const findOne = vi.fn(() => Promise.resolve(null));
      const ctx = createContext(
        { params: { id: fakeId } },
        { notFound, state: { userAbility: { can: () => false } } }
      ) as any;

      global.strapi = {
        admin: {
          services: {
            user: { findOne },
            mfa: { isEnabled: () => false },
          },
        },
      } as any;

      await userController.findOne(ctx);

      expect(findOne).toHaveBeenCalledWith(fakeId);
      expect(notFound).toHaveBeenCalledWith('User does not exist');
    });

    test('appends the MFA state for a caller who may update users', async () => {
      const user = {
        id: 1,
        email: 'a@b.c',
        mfaEnabledAt: null,
        mfaGraceUntil: '2026-09-11T10:00:00.000Z',
        mfaLockedAt: null,
        mfaSecret: 'enc:x',
        mfaPendingSecret: 'enc:y',
      };
      const findOne = vi.fn(() => Promise.resolve(user));
      const sanitizeUser = vi.fn(() => ({ id: 1, email: 'a@b.c' }));
      global.strapi = {
        admin: {
          services: {
            user: { findOne, sanitizeUser },
            mfa: { isEnabled: () => true, requiredForUsers: vi.fn(async () => [true]) },
          },
        },
      } as any;
      const ctx = createContext(
        {},
        { params: { id: 1 }, state: { userAbility: { can: vi.fn(() => true) } } }
      ) as any;

      await userController.findOne(ctx);

      expect(findOne).toHaveBeenCalledWith(1);
      expect(ctx.state.userAbility.can).toHaveBeenCalledWith('admin::users.update');
      expect(ctx.body).toEqual({
        data: {
          id: 1,
          email: 'a@b.c',
          mfaEnabledAt: null,
          mfaGraceUntil: '2026-09-11T10:00:00.000Z',
          mfaLockedAt: null,
          mfaRequired: true,
        },
      });
    });

    test('appends only the lock for a read-only caller', async () => {
      const user = {
        id: 1,
        email: 'a@b.c',
        mfaEnabledAt: null,
        mfaGraceUntil: '2026-09-11T10:00:00.000Z',
        mfaLockedAt: '2026-09-12T10:00:00.000Z',
      };
      const findOne = vi.fn(() => Promise.resolve(user));
      const sanitizeUser = vi.fn(() => ({ id: 1, email: 'a@b.c' }));
      global.strapi = {
        admin: {
          services: {
            user: { findOne, sanitizeUser },
            mfa: { isEnabled: () => true },
          },
        },
      } as any;
      const ctx = createContext(
        {},
        { params: { id: 1 }, state: { userAbility: { can: vi.fn(() => false) } } }
      ) as any;

      await userController.findOne(ctx);

      expect(findOne).toHaveBeenCalledWith(1);
      // The lock is a login state shown in the user status; the two-factor state stays hidden.
      expect(ctx.body).toEqual({
        data: { id: 1, email: 'a@b.c', mfaLockedAt: '2026-09-12T10:00:00.000Z' },
      });
    });

    test('flag off: appends nothing even for a caller who may update users', async () => {
      const user = {
        id: 1,
        email: 'a@b.c',
        mfaEnabledAt: null,
        mfaGraceUntil: '2026-09-11T10:00:00.000Z',
        mfaLockedAt: null,
      };
      const findOne = vi.fn(() => Promise.resolve(user));
      const sanitizeUser = vi.fn(() => ({ id: 1, email: 'a@b.c' }));
      global.strapi = {
        admin: {
          services: {
            user: { findOne, sanitizeUser },
            mfa: { isEnabled: () => false },
          },
        },
      } as any;
      const ctx = createContext(
        {},
        { params: { id: 1 }, state: { userAbility: { can: () => true } } }
      ) as any;

      await userController.findOne(ctx);

      expect(ctx.body).toEqual({ data: { id: 1, email: 'a@b.c' } });
    });
  });

  describe('Find users', () => {
    const users = [
      {
        id: 1,
        firstname: 'Kai',
        lastname: 'Doe',
        email: 'kaidoe@email.com',
        roles: [1, 2],
      },
      {
        id: 2,
        firstname: 'Doe',
        lastname: 'Kai',
        email: 'doekai@email.com',
        roles: [3],
      },
    ];

    test('Find all users', async () => {
      const pagination = { page: 1, pageSize: 5, pageCount: 1, total: 2 };
      const findPage = vi.fn(() => ({
        results: users,
        pagination,
      }));

      const state = {
        userAbility: {
          can: vi.fn(),
          cannot: vi.fn(() => false),
        },
      };

      const sanitizeUser = vi.fn((user) => user);
      const ctx = createContext({}) as any;
      ctx.state = state;

      const createPermissionsManager = vi.fn(() => ({
        ability: state.userAbility,
        sanitizeQuery: (query: any) => query,
        validateQuery() {},
      }));

      global.strapi = {
        admin: {
          services: {
            user: { findPage, sanitizeUser },
            mfa: { isEnabled: () => false },
            permission: {
              createPermissionsManager,
            },
          },
        },
      } as any;

      await userController.find(ctx);

      expect(findPage).toHaveBeenCalled();
      expect(sanitizeUser).toHaveBeenCalledTimes(2);
      expect(ctx.body).toStrictEqual({ data: { results: users, pagination } });
    });

    test('Search all users', async () => {
      const pagination = { page: 1, pageSize: 5, pageCount: 1, total: 2 };
      const findPage = vi.fn(() => ({
        results: users,
        pagination,
      }));

      const state = {
        userAbility: {
          can: vi.fn(),
          cannot: vi.fn(() => false),
        },
      };

      const sanitizeUser = vi.fn((user) => user);
      const ctx = createContext({ query: { _q: 'foo' } }) as any;

      ctx.state = state;

      const createPermissionsManager = vi.fn(() => ({
        ability: state.userAbility,
        sanitizeQuery: (query: any) => query,
        validateQuery() {},
      }));

      global.strapi = {
        admin: {
          services: {
            user: { findPage, sanitizeUser },
            mfa: { isEnabled: () => false },
            permission: {
              createPermissionsManager,
            },
          },
        },
      } as any;

      await userController.find(ctx);

      expect(findPage).toHaveBeenCalled();
      expect(sanitizeUser).toHaveBeenCalledTimes(2);
      expect(ctx.body).toStrictEqual({ data: { results: users, pagination } });
    });
  });

  /**
   * The list carries the same enforcement state `findOne` does, under the same gate, so an
   * administrator watching grace periods run out sees every account on one page.
   */
  describe('Find users: two-factor state', () => {
    const rows = [
      {
        id: 1,
        email: 'a@b.c',
        mfaEnabledAt: '2026-09-01T10:00:00.000Z',
        mfaGraceUntil: null,
        mfaLockedAt: null,
        mfaSecret: 'enc:x',
      },
      {
        id: 2,
        email: 'd@e.f',
        mfaEnabledAt: null,
        mfaGraceUntil: '2026-09-11T10:00:00.000Z',
        mfaLockedAt: null,
        mfaPendingSecret: 'enc:y',
      },
    ];

    const run = async ({ enabled, canUpdate }: { enabled: boolean; canUpdate: boolean }) => {
      const pagination = { page: 1, pageSize: 10, pageCount: 1, total: 2 };
      const state = {
        userAbility: { can: vi.fn(() => canUpdate), cannot: vi.fn(() => false) },
      };
      const ctx = createContext({}) as any;
      ctx.state = state;

      global.strapi = {
        admin: {
          services: {
            user: {
              findPage: vi.fn(() => ({ results: rows, pagination })),
              sanitizeUser: vi.fn(({ id, email }) => ({ id, email })),
            },
            mfa: { isEnabled: () => enabled, requiredForUsers: vi.fn(async () => [false, true]) },
            permission: {
              createPermissionsManager: vi.fn(() => ({
                ability: state.userAbility,
                sanitizeQuery: (query: any) => query,
                validateQuery() {},
              })),
            },
          },
        },
      } as any;

      await userController.find(ctx);
      return ctx.body.data.results;
    };

    test("appends each row's state, never a secret, for a caller who may update users", async () => {
      expect(await run({ enabled: true, canUpdate: true })).toEqual([
        {
          id: 1,
          email: 'a@b.c',
          mfaEnabledAt: '2026-09-01T10:00:00.000Z',
          mfaGraceUntil: null,
          mfaLockedAt: null,
          mfaRequired: false,
        },
        {
          id: 2,
          email: 'd@e.f',
          mfaEnabledAt: null,
          mfaGraceUntil: '2026-09-11T10:00:00.000Z',
          mfaLockedAt: null,
          mfaRequired: true,
        },
      ]);
    });

    test('appends only the lock for a read-only caller', async () => {
      expect(await run({ enabled: true, canUpdate: false })).toEqual([
        { id: 1, email: 'a@b.c', mfaLockedAt: null },
        { id: 2, email: 'd@e.f', mfaLockedAt: null },
      ]);
    });

    test('flag off: appends nothing even for a caller who may update users', async () => {
      expect(await run({ enabled: false, canUpdate: true })).toEqual([
        { id: 1, email: 'a@b.c' },
        { id: 2, email: 'd@e.f' },
      ]);
    });
  });

  describe('Update user', () => {
    const user = {
      id: 1,
      firstname: 'Kai',
      lastname: 'Doe',
      email: 'kaidoe@email.com',
      roles: [1, 2],
    };

    test('User not found', async () => {
      const fakeId = 42;
      const exists = vi.fn(() => Promise.resolve(false));
      const updateById = vi.fn(() => null);
      const notFound = vi.fn();
      const body = { username: 'Foo' };

      const ctx = createContext({ params: { id: fakeId }, body }, { notFound }) as any;

      global.strapi = {
        admin: {
          services: {
            user: { exists, updateById },
          },
        },
      } as any;

      await userController.update(ctx);

      // Checked before plugin steps and validation
      expect(exists).toHaveBeenCalledWith({ id: fakeId });
      expect(updateById).not.toHaveBeenCalled();
      expect(notFound).toHaveBeenCalledWith('User does not exist');
    });

    test('answers 404 when the user is deleted during the update, without afterSave', async () => {
      const afterSave = vi.fn();
      const notFound = vi.fn();
      const formExtensions = formExtensionsService({ strapi: { log: { error: vi.fn() } } as any });
      formExtensions.unstable_addInputParams('user', { spaces: { afterSave } });
      // Another request deleted the user after the existence check
      const updateById = vi.fn(() => Promise.resolve(null));

      const ctx = createContext(
        { params: { id: user.id }, body: { firstname: 'Kai' } },
        {
          notFound,
        }
      ) as any;

      global.strapi = {
        admin: {
          services: {
            'form-extensions': formExtensions,
            user: { exists: vi.fn(() => Promise.resolve(true)), updateById },
          },
        },
      } as any;

      await userController.update(ctx);

      expect(updateById).toHaveBeenCalledWith(user.id, { firstname: 'Kai' });
      expect(notFound).toHaveBeenCalledWith('User does not exist');
      expect(afterSave).not.toHaveBeenCalled();
    });

    test('Validation error', async () => {
      const body = { firstname: 21 };

      const ctx = createContext({ params: { id: user.id }, body }) as any;

      global.strapi = {
        admin: {
          services: {
            user: { exists: vi.fn(() => Promise.resolve(true)) },
          },
        },
      } as any;

      expect.assertions(2);

      try {
        await userController.update(ctx);
      } catch (e: any) {
        expect(e instanceof errors.ApplicationError).toBe(true);
        expect(e.message).toEqual(
          'firstname must be a `string` type, but the final value was: `21`.'
        );
      }
    });

    test('Update a user correctly', async () => {
      const updateById = vi.fn((_, input) => ({ ...user, ...input }));
      const sanitizeUser = vi.fn((user) => user);
      const body = { firstname: 'Foo' };

      const ctx = createContext({ params: { id: user.id }, body }) as any;

      global.strapi = {
        admin: {
          services: {
            user: { exists: vi.fn(() => Promise.resolve(true)), updateById, sanitizeUser },
          },
        },
      } as any;

      await userController.update(ctx);

      expect(updateById).toHaveBeenCalledWith(user.id, body);
      expect(sanitizeUser).toHaveBeenCalled();
      expect(ctx.body).toStrictEqual({ data: { ...user, ...body } });
    });

    test('Lowercases email before uniqueness check and update', async () => {
      const updateById = vi.fn((_, input) => ({ ...user, ...input }));
      // The user exists, and no other user has the email
      const exists = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      const sanitizeUser = vi.fn((user) => user);
      const body = { email: 'UPPER@EXAMPLE.COM' };
      const ctx = createContext({ params: { id: user.id }, body }) as any;

      global.strapi = {
        admin: {
          services: {
            user: { exists, updateById, sanitizeUser },
          },
        },
      } as any;

      await userController.update(ctx);

      expect(exists).toHaveBeenCalledWith({
        id: { $ne: user.id },
        email: 'upper@example.com',
      });
      expect(updateById).toHaveBeenCalledWith(user.id, {
        email: 'upper@example.com',
      });
      expect(ctx.body).toStrictEqual({ data: { ...user, email: 'upper@example.com' } });
    });
  });

  describe('Delete user', () => {
    const user = {
      id: 1,
      firstname: 'Kai',
      lastname: 'Doe',
      email: 'kaidoe@email.com',
      roles: [1, 2],
    };

    test('Delete user successfully', async () => {
      const deleteById = vi.fn(() => Promise.resolve(user));
      const sanitizeUser = vi.fn((user) => user);
      const deleted = vi.fn();
      const ctx = createContext({ params: { id: user.id } }, { deleted }) as any;

      ctx.state = { user: { id: 2 } };

      global.strapi = {
        admin: {
          services: {
            user: { deleteById, sanitizeUser },
          },
        },
      } as any;

      await userController.deleteOne(ctx);

      expect(deleteById).toHaveBeenCalledWith(user.id);
      expect(sanitizeUser).toHaveBeenCalledWith(user);
      expect(deleted).toHaveBeenCalledWith({ data: user });
    });

    test('Prevents user from deleting themselves', async () => {
      const deleteById = vi.fn();
      const ctx = createContext({ params: { id: user.id } }) as any;

      ctx.state = { user: { id: user.id } }; // Same user ID

      global.strapi = {
        admin: {
          services: {
            user: { deleteById },
          },
        },
      } as any;

      expect.assertions(3);

      try {
        await userController.deleteOne(ctx);
      } catch (e: any) {
        expect(e instanceof errors.ApplicationError).toBe(true);
        expect(e.message).toEqual('You cannot delete your own user');
      }

      expect(deleteById).not.toHaveBeenCalled();
    });

    test('Handles missing user in context', async () => {
      const deleteById = vi.fn(() => Promise.resolve(user));
      const sanitizeUser = vi.fn((user) => user);
      const deleted = vi.fn();
      const ctx = createContext({ params: { id: user.id } }, { deleted }) as any;

      ctx.state = { user: undefined };

      global.strapi = {
        admin: {
          services: {
            user: { deleteById, sanitizeUser },
          },
        },
      } as any;

      await userController.deleteOne(ctx);

      expect(deleteById).toHaveBeenCalledWith(user.id);
      expect(sanitizeUser).toHaveBeenCalledWith(user);
      expect(deleted).toHaveBeenCalledWith({ data: user });
    });

    test('User not found for deletion', async () => {
      const deleteById = vi.fn(() => Promise.resolve(null));
      const notFound = vi.fn();
      const ctx = createContext({ params: { id: 999 } }, { notFound }) as any;

      ctx.state = { user: { id: 2 } };

      global.strapi = {
        admin: {
          services: {
            user: { deleteById },
          },
        },
      } as any;

      await userController.deleteOne(ctx);

      expect(deleteById).toHaveBeenCalledWith(999);
      expect(notFound).toHaveBeenCalledWith('User not found');
    });
  });

  describe('Delete multiple users', () => {
    const users = [
      { id: 1, firstname: 'Kai', lastname: 'Doe', email: 'kaidoe@email.com', roles: [1, 2] },
      { id: 2, firstname: 'John', lastname: 'Smith', email: 'john@email.com', roles: [1] },
    ];

    test('Delete multiple users successfully', async () => {
      const deleteByIds = vi.fn(() => Promise.resolve(users));
      const sanitizeUser = vi.fn((user) => user);
      const deleted = vi.fn();
      const body = { ids: [1, 2] };
      const ctx = createContext({ body }, { deleted }) as any;

      // Mock different user making the request
      ctx.state = { user: { id: 3 } }; // Different user ID

      global.strapi = {
        admin: {
          services: {
            user: { deleteByIds, sanitizeUser },
          },
        },
      } as any;

      await userController.deleteMany(ctx);

      expect(deleteByIds).toHaveBeenCalledWith([1, 2]);
      expect(sanitizeUser).toHaveBeenCalledTimes(2);
      expect(deleted).toHaveBeenCalledWith({ data: users });
    });

    test('Prevents user from deleting themselves in batch delete', async () => {
      const deleteByIds = vi.fn();
      const body = { ids: [1, 2, 3] };
      const ctx = createContext({ body }) as any;

      ctx.state = { user: { id: 2 } };

      global.strapi = {
        admin: {
          services: {
            user: { deleteByIds },
          },
        },
      } as any;

      try {
        await userController.deleteMany(ctx);
      } catch (e: any) {
        expect(e instanceof errors.ApplicationError).toBe(true);
        expect(e.message).toEqual('You cannot delete your own user');
      }

      expect(deleteByIds).not.toHaveBeenCalled();
    });

    test('Handles missing user in context for batch delete', async () => {
      const deleteByIds = vi.fn(() => Promise.resolve(users));
      const sanitizeUser = vi.fn((user) => user);
      const deleted = vi.fn();
      const body = { ids: [1, 2] };
      const ctx = createContext({ body }, { deleted }) as any;

      ctx.state = { user: undefined };

      global.strapi = {
        admin: {
          services: {
            user: { deleteByIds, sanitizeUser },
          },
        },
      } as any;

      await userController.deleteMany(ctx);

      expect(deleteByIds).toHaveBeenCalledWith([1, 2]);
      expect(sanitizeUser).toHaveBeenCalledTimes(2);
      expect(deleted).toHaveBeenCalledWith({ data: users });
    });

    test('Handles string IDs in batch delete self-prevention check', async () => {
      const deleteByIds = vi.fn(() => Promise.resolve(users));
      const sanitizeUser = vi.fn((user) => user);
      const deleted = vi.fn();
      const body = { ids: [1, 2, 3] };
      const ctx = createContext({ body }, { deleted }) as any;

      ctx.state = { user: { id: 2 } };

      global.strapi = {
        admin: {
          services: {
            user: { deleteByIds, sanitizeUser },
          },
        },
      } as any;

      try {
        await userController.deleteMany(ctx);
      } catch (e: any) {
        expect(e instanceof errors.ApplicationError).toBe(true);
        expect(e.message).toEqual('You cannot delete your own user');
      }

      expect(deleteByIds).not.toHaveBeenCalled();
    });
  });
});

describe('User controller | plugin list filters', () => {
  test('Leaves the plugins param out of the users query', async () => {
    const findPage = vi.fn(() => ({ results: [], pagination: {} }));
    const validateQuery = vi.fn();
    const ctx = createContext({
      query: { _q: 'foo', plugins: { spaces: { space: 'france' } } },
    }) as any;
    ctx.state = { userAbility: {} };

    global.strapi = {
      admin: {
        services: {
          user: { findPage, sanitizeUser: vi.fn() },
          mfa: { isEnabled: () => false },
          permission: {
            createPermissionsManager: () => ({
              validateQuery,
              sanitizeQuery: (query: any) => query,
            }),
          },
        },
      },
    } as any;

    await userController.find(ctx);

    expect(validateQuery).toHaveBeenCalledWith({ _q: 'foo' });
    expect(findPage).toHaveBeenCalledWith({ _q: 'foo' });
  });
});
