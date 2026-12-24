import crypto from 'node:crypto';
import { describe, test, expect, beforeEach, vi } from 'vitest';
import _ from 'lodash';
import { errors, queryParams, emitAudit } from '@strapi/utils';
import constants from '../constants';
import userService from '../user';
import userContentType from '../../content-types/User';

vi.mock('@strapi/utils', async () => ({
  ...(await vi.importActual<typeof import('@strapi/utils')>('@strapi/utils')),
  emitAudit: vi.fn(),
}));

const { SUPER_ADMIN_CODE } = constants;

const {
  create,
  updateById,
  exists,
  findRegistrationInfo,
  register,
  sanitizeUser,
  findOne,
  findPage,
  deleteById,
  deleteByIds,
  count,
  displayWarningIfUsersDontHaveRole,
  resetPasswordByEmail,
  getLanguagesInUse,
  isRegistrationPending,
  regenerateRegistrationToken,
} = userService;

const sha256 = (value: string) => crypto.createHash('sha256').update(value).digest('hex');
const DAY_MS = 24 * 60 * 60 * 1000;
const defaultConfig = { get: (_key: string, fallback?: unknown) => fallback };

describe('User', () => {
  global.strapi = {
    getModel: vi.fn(() => userContentType),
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
  } as any;

  describe('sanitizeUser', () => {
    test('Removes password and resetPasswordToken', () => {
      const res = sanitizeUser({
        id: 1,
        firstname: 'Test',
        otherField: 'Hello',
        password: '$5IAZUDB871',
        resetPasswordToken: '3456-5678-6789-789',
        registrationToken: 'stored-hash',
        registrationTokenExpiresAt: new Date(),
        roles: [],
      } as any);

      expect(res).toEqual({
        id: 1,
        firstname: 'Test',
        otherField: 'Hello',
        roles: [],
      });
    });
  });

  describe('create', () => {
    const count = vi.fn(() => Promise.resolve(1));
    const sendDidInviteUser = vi.fn();

    test('Creates a user by merging given and default attributes', async () => {
      const dbCreate = vi.fn(({ data }) => Promise.resolve(data));
      const createToken = vi.fn(() => 'token');
      const hashPassword = vi.fn(() => Promise.resolve('123456789'));

      global.strapi = {
        ...global.strapi,
        eventHub: {
          emit: vi.fn(),
        },
        admin: {
          services: {
            token: { createToken },
            auth: { hashPassword },
            role: { count },
            metrics: { sendDidInviteUser },
          },
        },
        config: defaultConfig,
        db: {
          query() {
            return { create: dbCreate, count };
          },
        },
      } as any;

      const input = { firstname: 'Kai', lastname: 'Doe', email: 'kaidoe@email.com' };
      const expected = { ...input, isActive: false, roles: [], registrationToken: 'token' };

      const before = Date.now();
      const result = await create(input);

      expect(dbCreate).toHaveBeenCalled();
      expect(createToken).toHaveBeenCalled();
      expect(result).toMatchObject(expected);

      // Only the hash and an expiry, 7 days by default, reach the database
      const { data } = dbCreate.mock.calls[0][0];
      expect(data.registrationToken).toBe(sha256('token'));
      expect(data.registrationTokenExpiresAt).toBeInstanceOf(Date);
      expect(data.registrationTokenExpiresAt.getTime()).toBeGreaterThanOrEqual(before + 7 * DAY_MS);
      expect(data.registrationTokenExpiresAt.getTime()).toBeLessThanOrEqual(
        Date.now() + 7 * DAY_MS
      );
    });

    test('Creates a user and hash password if provided', async () => {
      const dbCreate = vi.fn(({ data }) => Promise.resolve(data));
      const createToken = vi.fn(() => 'token');
      const hashPassword = vi.fn(() => Promise.resolve('123456789'));

      global.strapi = {
        ...global.strapi,
        eventHub: {
          emit: vi.fn(),
        },
        admin: {
          services: {
            token: { createToken },
            auth: { hashPassword },
            role: { count },
            metrics: { sendDidInviteUser },
          },
        },
        config: defaultConfig,
        db: {
          query() {
            return { create: dbCreate, count };
          },
        },
      } as any;

      const input = {
        firstname: 'Kai',
        lastname: 'Doe',
        email: 'kaidoe@email.com',
        password: 'Pcw123',
      };
      const expected = {
        ...input,
        password: expect.any(String),
        isActive: false,
        roles: [],
        registrationToken: 'token',
      };

      const result = await create(input);

      expect(dbCreate).toHaveBeenCalled();
      expect(hashPassword).toHaveBeenCalledWith(input.password);
      expect(createToken).toHaveBeenCalled();
      expect(result).toMatchObject(expected);
      expect(result.password !== input.password).toBe(true);
    });

    test('Creates a user by using given attributes', async () => {
      const dbCreate = vi.fn(({ data }) => Promise.resolve(data));
      const createToken = vi.fn(() => 'token');
      const hashPassword = vi.fn(() => Promise.resolve('123456789'));

      global.strapi = {
        ...global.strapi,
        eventHub: {
          emit: vi.fn(),
        },
        admin: {
          services: {
            token: { createToken },
            auth: { hashPassword },
            role: { count },
            metrics: { sendDidInviteUser },
          },
        },
        config: defaultConfig,
        db: {
          query() {
            return { create: dbCreate, count };
          },
        },
      } as any;

      const input = {
        firstname: 'Kai',
        lastname: 'Doe',
        email: 'kaidoe@email.com',
        roles: [2],
        isActive: true,
        registrationToken: 'another-token',
      };
      const expected = _.clone(input);
      // @ts-expect-error - test purpose
      const result = await create(input);

      expect(result).toMatchObject(expected);
      expect(dbCreate.mock.calls[0][0].data.registrationToken).toBe(sha256('another-token'));
    });

    test('Creates a user with no invitation when the token is null', async () => {
      const dbCreate = vi.fn(({ data }) => Promise.resolve(data));
      const createToken = vi.fn(() => 'token');

      global.strapi = {
        ...global.strapi,
        eventHub: { emit: vi.fn() },
        admin: {
          services: { token: { createToken }, role: { count }, metrics: { sendDidInviteUser } },
        },
        config: defaultConfig,
        db: { query: () => ({ create: dbCreate, count }) },
      } as any;

      const result = await create({
        email: 'sso@email.com',
        isActive: true,
        registrationToken: null,
      });

      expect(createToken).not.toHaveBeenCalled();
      expect(dbCreate.mock.calls[0][0].data).toMatchObject({
        registrationToken: null,
        registrationTokenExpiresAt: null,
      });
      expect(result.registrationToken).toBeNull();
    });

    test('Uses the configured invitation lifetime', async () => {
      const dbCreate = vi.fn(({ data }) => Promise.resolve(data));

      global.strapi = {
        ...global.strapi,
        eventHub: { emit: vi.fn() },
        admin: {
          services: {
            token: { createToken: () => 'token' },
            role: { count },
            metrics: { sendDidInviteUser },
          },
        },
        config: {
          get: (key: string, fallback?: unknown) =>
            key === 'admin.auth.registrationToken.expiresIn' ? '48h' : fallback,
        },
        db: { query: () => ({ create: dbCreate, count }) },
      } as any;

      const before = Date.now();
      await create({ email: 'kaidoe@email.com' });

      const expiresAt: Date = dbCreate.mock.calls[0][0].data.registrationTokenExpiresAt;
      expect(expiresAt.getTime()).toBeGreaterThanOrEqual(before + 2 * DAY_MS);
      expect(expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 2 * DAY_MS);
    });
    test('Falls back to the default lifetime when the configured one is zero', async () => {
      const dbCreate = vi.fn(({ data }) => Promise.resolve(data));

      global.strapi = {
        ...global.strapi,
        eventHub: { emit: vi.fn() },
        admin: {
          services: {
            token: { createToken: () => 'token' },
            role: { count },
            metrics: { sendDidInviteUser },
          },
        },
        config: {
          get: (key: string, fallback?: unknown) =>
            key === 'admin.auth.registrationToken.expiresIn' ? 0 : fallback,
        },
        db: { query: () => ({ create: dbCreate, count }) },
      } as any;

      const before = Date.now();
      await create({ email: 'kaidoe@email.com' });

      const expiresAt: Date = dbCreate.mock.calls[0][0].data.registrationTokenExpiresAt;
      expect(expiresAt.getTime()).toBeGreaterThanOrEqual(before + 7 * DAY_MS);
      expect(expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 7 * DAY_MS);
    });
  });

  describe('createFirstAdmin', () => {
    test('Records the first super admin in the audit log with its role', async () => {
      const superAdminRole = { id: 1, code: 'strapi-super-admin' };
      const createdUser = {
        id: 1,
        email: 'first@strapi.io',
        firstname: 'First',
        lastname: 'Admin',
        isActive: true,
        roles: [superAdminRole],
        password: 'hash',
      };

      global.strapi = {
        ...global.strapi,
        eventHub: { emit: vi.fn() },
        db: {
          transaction: vi.fn((fn) => fn({ trx: {} })),
          queryBuilder: () => ({
            select: () => ({
              where: () => ({
                first: () => ({
                  transacting: () => ({
                    forUpdate: () => ({ execute: vi.fn(() => Promise.resolve(superAdminRole)) }),
                  }),
                }),
              }),
            }),
          }),
          query: () => ({
            count: vi.fn(() => Promise.resolve(0)),
            create: vi.fn(() => Promise.resolve(createdUser)),
          }),
        },
        admin: {
          services: {
            token: { createToken: vi.fn(() => 'token') },
            auth: { hashPassword: vi.fn(() => Promise.resolve('hash')) },
            metrics: { sendDidInviteUser: vi.fn() },
          },
        },
      } as any;
      vi.mocked(emitAudit).mockClear();

      await userService.createFirstAdmin({
        email: 'first@strapi.io',
        firstname: 'First',
        lastname: 'Admin',
        password: 'Password123',
      });

      expect(global.strapi.eventHub.emit).toHaveBeenCalledWith(
        'user.create',
        expect.objectContaining({ user: expect.objectContaining({ id: 1 }) })
      );
      expect(emitAudit).toHaveBeenCalledWith({ strapi: global.strapi }, 'admin-user.create', {
        userId: 1,
        email: 'first@strapi.io',
        firstname: 'First',
        lastname: 'Admin',
        roles: [1],
        isActive: true,
      });
      expect(JSON.stringify(vi.mocked(emitAudit).mock.calls)).not.toMatch(/Password123|hash/);
    });
  });

  describe('Count users', () => {
    test('Count users without params', async () => {
      const dbCount = vi.fn(() => Promise.resolve(2));
      global.strapi = {
        ...global.strapi,
        db: { query: () => ({ count: dbCount }) },
      } as any;

      const amount = await count();

      expect(amount).toBe(2);
      expect(dbCount).toHaveBeenCalledWith({ where: {} });
    });

    test('Count users with params', async () => {
      const dbCount = vi.fn(() => Promise.resolve(2));
      global.strapi = {
        ...global.strapi,
        db: { query: () => ({ count: dbCount }) },
      } as any;

      const params = { foo: 'bar' };
      const amount = await count(params);

      expect(amount).toBe(2);
      expect(dbCount).toHaveBeenCalledWith({ where: params });
    });
  });

  describe('update', () => {
    test('Hash password', async () => {
      const hash = 'aoizdnoaizndoainzodiaz';

      const id = 1;
      const input = { email: 'test@strapi.io', password: '123' };

      const findOne = vi.fn((_, user) => Promise.resolve(user));
      const update = vi.fn(({ data }) => Promise.resolve(data));
      const hashPassword = vi.fn(() => Promise.resolve(hash));

      global.strapi = {
        ...global.strapi,
        eventHub: {
          emit: vi.fn(),
        },
        db: {
          query() {
            return { update, findOne };
          },
        },
        admin: {
          services: {
            auth: { hashPassword },
          },
        },
      } as any;

      const result = await updateById(id, input);

      expect(hashPassword).toHaveBeenCalledWith(input.password);
      expect(update).toHaveBeenCalledWith({
        where: { id },
        data: { email: input.email, password: hash },
        populate: ['roles'],
      });

      expect(result).toEqual({
        email: 'test@strapi.io',
        password: 'aoizdnoaizndoainzodiaz',
      });
    });

    test('Forwards call to the query layer', async () => {
      const user = {
        email: 'test@strapi.io',
      };

      const findOne = vi.fn(() => Promise.resolve(user));
      const update = vi.fn(() => Promise.resolve(user));

      global.strapi = {
        ...global.strapi,
        eventHub: {
          emit: vi.fn(),
        },
        db: {
          query() {
            return { update, findOne };
          },
        },
      } as any;
      const id = 1;
      const input = { email: 'test@strapi.io' };
      const result = await updateById(id, input);

      expect(update).toHaveBeenCalledWith({ where: { id }, data: input, populate: ['roles'] });
      expect(result).toBe(user);
    });

    test.each([[{ password: 'Testing1234' }], [{ firstname: 'Kai' }]])(
      'Resolves null and emits nothing when the user does not exist (%o)',
      async (input) => {
        const findOne = vi.fn(() => Promise.resolve(null));
        const update = vi.fn(() => Promise.resolve(null));
        const hashPassword = vi.fn(() => Promise.resolve('hash'));
        const emit = vi.fn();

        global.strapi = {
          ...global.strapi,
          eventHub: { emit },
          db: {
            query() {
              return { update, findOne };
            },
          },
          admin: {
            services: {
              auth: { hashPassword },
            },
          },
        } as any;
        vi.mocked(emitAudit).mockClear();

        await expect(updateById(404, input)).resolves.toBeNull();

        expect(emit).not.toHaveBeenCalled();
        expect(emitAudit).not.toHaveBeenCalled();
      }
    );

    test('Call the update function with the expected params', async () => {
      const email = 'email@email.fr';
      const password = 'Testing1234';
      const hash = 'hash';
      const userId = 1;

      const findOne = vi.fn(() => ({ id: userId }));
      const update = vi.fn(() => ({
        roles: [
          {
            id: 3,
            name: 'Author',
            description: 'Authors can manage the content they have created.',
            code: 'strapi-author',
          },
        ],
      }));
      const hashPassword = vi.fn(() => hash);

      global.strapi = {
        ...global.strapi,
        eventHub: {
          emit: vi.fn(),
        },
        db: {
          query() {
            return {
              findOne,
              update,
            };
          },
        },
        admin: {
          services: {
            auth: {
              hashPassword,
            },
          },
        },
      } as any;

      await resetPasswordByEmail(email, password);
      expect(findOne).toHaveBeenCalledWith({ where: { email }, populate: ['roles'] });
      expect(update).toHaveBeenCalledWith({
        where: { id: userId },
        data: { password: hash },
        populate: ['roles'],
      });
      expect(hashPassword).toHaveBeenCalledWith(password);
    });
  });

  describe('update audit events', () => {
    const previous = {
      id: 1,
      email: 'test@strapi.io',
      firstname: 'Kai',
      isActive: true,
      roles: [{ id: 1 }],
    };

    const setup = (updated: Record<string, unknown>) => {
      const findOne = vi.fn(() => Promise.resolve(previous));
      const update = vi.fn(() => Promise.resolve(updated));
      const hashPassword = vi.fn(() => Promise.resolve('hash'));

      global.strapi = {
        ...global.strapi,
        eventHub: { emit: vi.fn() },
        db: { query: () => ({ update, findOne }) },
        admin: {
          services: {
            auth: { hashPassword },
            role: { getSuperAdminWithUsersCount: vi.fn(() => ({ id: 9, usersCount: 2 })) },
          },
        },
      } as any;
      vi.mocked(emitAudit).mockClear();

      return { findOne, update };
    };

    test('Reads the previous row and records the changed fields', async () => {
      const { findOne } = setup({ ...previous, isActive: false });

      await updateById(1, { isActive: false });

      expect(findOne).toHaveBeenCalledWith({ where: { id: 1 }, populate: ['roles'] });
      expect(emitAudit).toHaveBeenCalledWith({ strapi: global.strapi }, 'admin-user.update', {
        userId: 1,
        email: 'test@strapi.io',
        changes: { isActive: { before: true, after: false } },
      });
    });

    test('Still emits the legacy user.update on the event hub', async () => {
      setup({ ...previous, isActive: false });

      await updateById(1, { isActive: false });

      expect(global.strapi.eventHub.emit).toHaveBeenCalledWith(
        'user.update',
        expect.objectContaining({ user: expect.objectContaining({ id: 1 }) })
      );
    });

    test('Records nothing when the update changed no tracked field', async () => {
      setup(previous);

      await updateById(1, { firstname: 'Kai' });

      expect(emitAudit).not.toHaveBeenCalled();
    });

    test('Records a password change without reading the previous row', async () => {
      const { findOne } = setup({ ...previous, password: 'hash' });

      await updateById(1, { password: 'Secret1234' });

      expect(findOne).not.toHaveBeenCalled();
      expect(emitAudit).toHaveBeenCalledTimes(1);
      expect(emitAudit).toHaveBeenCalledWith(
        { strapi: global.strapi },
        'admin-user.password.update',
        { userId: 1, email: 'test@strapi.io' }
      );
      expect(JSON.stringify(vi.mocked(emitAudit).mock.calls)).not.toMatch(/Secret1234|hash/);
    });
  });

  describe('updateById', () => {
    test('Cannot delete last super admin', async () => {
      const findOne = vi.fn(() => Promise.resolve({ id: 11, roles: [{ code: SUPER_ADMIN_CODE }] }));

      const getSuperAdminWithUsersCount = vi.fn(() => Promise.resolve({ id: 1, usersCount: 1 }));

      global.strapi = {
        ...global.strapi,
        eventHub: {
          emit: vi.fn(),
        },
        db: { query: () => ({ findOne }) },
        admin: { services: { role: { getSuperAdminWithUsersCount } } },
      } as any;

      expect.assertions(2);

      try {
        await deleteById(2);
      } catch (e: any) {
        expect(e instanceof errors.ApplicationError).toBe(true);
        expect(e.message).toEqual('You must have at least one user with super admin role.');
      }
    });

    test('Can delete a super admin if they are not the last one', async () => {
      const user = { id: 2, roles: [{ code: SUPER_ADMIN_CODE }] };
      const findOne = vi.fn(() => Promise.resolve(user));
      const getSuperAdminWithUsersCount = vi.fn(() => Promise.resolve({ id: 1, usersCount: 2 }));
      const deleteFn = vi.fn(() => user);

      global.strapi = {
        ...global.strapi,
        eventHub: {
          emit: vi.fn(),
        },
        db: { query: () => ({ findOne, delete: deleteFn }) },
        admin: { services: { role: { getSuperAdminWithUsersCount } } },
      } as any;

      const res = await deleteById(user.id);

      expect(deleteFn).toHaveBeenCalledWith({ where: { id: user.id }, populate: ['roles'] });
      expect(res).toEqual(user);
    });
  });

  describe('deleteByIds', () => {
    test('Cannot delete last super admin', async () => {
      const count = vi.fn(() => Promise.resolve(2));
      const getSuperAdminWithUsersCount = vi.fn(() => Promise.resolve({ id: 1, usersCount: 2 }));
      global.strapi = {
        ...global.strapi,
        eventHub: {
          emit: vi.fn(),
        },
        db: { query: () => ({ count }) },
        admin: { services: { role: { getSuperAdminWithUsersCount } } },
      } as any;

      expect.assertions(2);

      try {
        await deleteByIds([2, 3]);
      } catch (e: any) {
        expect(e instanceof errors.ApplicationError).toBe(true);
        expect(e.message).toEqual('You must have at least one user with super admin role.');
      }
    });

    test('Can delete a super admin if they are not the last one', async () => {
      const users = [{ id: 2 }, { id: 3 }];
      const count = vi.fn(() => Promise.resolve(users.length));
      const getSuperAdminWithUsersCount = vi.fn(() => Promise.resolve({ id: 1, usersCount: 3 }));
      const deleteFn = vi
        .fn()
        .mockImplementationOnce(() => users[0])
        .mockImplementationOnce(() => users[1]);

      global.strapi = {
        ...global.strapi,
        eventHub: {
          emit: vi.fn(),
        },
        db: { query: () => ({ count, delete: deleteFn }) },
        admin: { services: { role: { getSuperAdminWithUsersCount } } },
      } as any;

      const res = await deleteByIds([2, 3]);

      expect(deleteFn).toHaveBeenNthCalledWith(1, { where: { id: 2 }, populate: ['roles'] });
      expect(deleteFn).toHaveBeenNthCalledWith(2, { where: { id: 3 }, populate: ['roles'] });

      expect(res).toEqual(users);
    });

    test('Skips an ID that matches no user', async () => {
      const users = [
        { id: 2, email: 'a@strapi.io', roles: [] },
        { id: 4, email: 'b@strapi.io', roles: [] },
      ];
      const count = vi.fn(() => Promise.resolve(0));
      const getSuperAdminWithUsersCount = vi.fn(() => Promise.resolve({ id: 1, usersCount: 1 }));
      const deleteFn = vi
        .fn()
        .mockResolvedValueOnce(users[0])
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(users[1]);
      const emit = vi.fn();

      global.strapi = {
        ...global.strapi,
        eventHub: { emit },
        db: { query: () => ({ count, delete: deleteFn }) },
        admin: { services: { role: { getSuperAdminWithUsersCount } } },
      } as any;
      vi.mocked(emitAudit).mockClear();

      const res = await deleteByIds([2, 3, 4]);

      expect(deleteFn).toHaveBeenCalledTimes(3);
      expect(res).toEqual(users);
      expect(emit).toHaveBeenCalledWith('user.delete', {
        users: users.map((user) => sanitizeUser(user as any)),
      });
      expect(vi.mocked(emitAudit).mock.calls.map((call) => call[2])).toEqual([
        { userId: 2, email: 'a@strapi.io' },
        { userId: 4, email: 'b@strapi.io' },
      ]);
    });
  });

  describe('Session invalidation on user deletion', () => {
    test('deleteById invalidates user sessions when sessionManager exists', async () => {
      const user = { id: 2, roles: [] };
      const findOne = vi.fn(() => Promise.resolve(user));
      const deleteFn = vi.fn(() => user);
      const invalidateRefreshToken = vi.fn(() => Promise.resolve());
      const hasOrigin = vi.fn(() => true);

      global.strapi = {
        ...global.strapi,
        eventHub: { emit: vi.fn() },
        sessionManager: vi.fn(() => ({ invalidateRefreshToken })),
        db: { query: () => ({ findOne, delete: deleteFn }) },
      } as any;

      // Add hasOrigin method to sessionManager
      (global.strapi.sessionManager as any).hasOrigin = hasOrigin;

      const res = await deleteById(user.id);

      expect(hasOrigin).toHaveBeenCalledWith('admin');
      expect(invalidateRefreshToken).toHaveBeenCalledWith('2');
      expect(deleteFn).toHaveBeenCalledWith({ where: { id: user.id }, populate: ['roles'] });
      expect(res).toEqual(user);
    });

    test('deleteById handles sessionManager without admin origin', async () => {
      const user = { id: 2, roles: [] };
      const findOne = vi.fn(() => Promise.resolve(user));
      const deleteFn = vi.fn(() => user);
      const invalidateRefreshToken = vi.fn(() => Promise.resolve());
      const hasOrigin = vi.fn(() => false);

      global.strapi = {
        ...global.strapi,
        eventHub: { emit: vi.fn() },
        sessionManager: vi.fn(() => ({ invalidateRefreshToken })),
        db: { query: () => ({ findOne, delete: deleteFn }) },
      } as any;

      (global.strapi.sessionManager as any).hasOrigin = hasOrigin;

      const res = await deleteById(user.id);

      expect(hasOrigin).toHaveBeenCalledWith('admin');
      expect(invalidateRefreshToken).not.toHaveBeenCalled();
      expect(deleteFn).toHaveBeenCalledWith({ where: { id: user.id }, populate: ['roles'] });
      expect(res).toEqual(user);
    });

    test('deleteByIds invalidates sessions for all deleted users', async () => {
      const users = [{ id: 2 }, { id: 3 }];
      const count = vi.fn(() => Promise.resolve(users.length));
      const getSuperAdminWithUsersCount = vi.fn(() => Promise.resolve({ id: 1, usersCount: 3 }));
      const deleteFn = vi
        .fn()
        .mockImplementationOnce(() => users[0])
        .mockImplementationOnce(() => users[1]);
      const invalidateRefreshToken = vi.fn(() => Promise.resolve());
      const hasOrigin = vi.fn(() => true);

      global.strapi = {
        ...global.strapi,
        eventHub: { emit: vi.fn() },
        sessionManager: vi.fn(() => ({ invalidateRefreshToken })),
        db: { query: () => ({ count, delete: deleteFn }) },
        admin: { services: { role: { getSuperAdminWithUsersCount } } },
      } as any;

      (global.strapi.sessionManager as any).hasOrigin = hasOrigin;

      const res = await deleteByIds([2, 3]);

      expect(invalidateRefreshToken).toHaveBeenCalledTimes(2);
      expect(invalidateRefreshToken).toHaveBeenNthCalledWith(1, '2');
      expect(invalidateRefreshToken).toHaveBeenNthCalledWith(2, '3');
      expect(res).toEqual(users);
    });

    test('deleteByIds propagates session invalidation failures', async () => {
      const users = [{ id: 2 }];
      const count = vi.fn(() => Promise.resolve(users.length));
      const getSuperAdminWithUsersCount = vi.fn(() => Promise.resolve({ id: 1, usersCount: 2 }));
      const deleteFn = vi.fn(() => users[0]);
      const invalidateRefreshToken = vi.fn(() => Promise.reject(new Error('Session error')));
      const hasOrigin = vi.fn(() => true);

      global.strapi = {
        ...global.strapi,
        eventHub: { emit: vi.fn() },
        sessionManager: vi.fn(() => ({ invalidateRefreshToken })),
        db: { query: () => ({ count, delete: deleteFn }) },
        admin: { services: { role: { getSuperAdminWithUsersCount } } },
      } as any;

      (global.strapi.sessionManager as any).hasOrigin = hasOrigin;

      // Should throw when session invalidation fails
      await expect(deleteByIds([2])).rejects.toThrow('Session error');

      expect(invalidateRefreshToken).toHaveBeenCalledWith('2');
      expect(deleteFn).toHaveBeenCalledWith({ where: { id: 2 }, populate: ['roles'] });
    });
  });

  describe('Without a super admin role', () => {
    const superAdminUser = { id: 2, email: 'test@strapi.io', roles: [{ code: SUPER_ADMIN_CODE }] };
    const missingRoleMessage = "Cannot proceed because the super admin role doesn't exist.";

    const setup = () => {
      const findOne = vi.fn(() => Promise.resolve(superAdminUser));
      const update = vi.fn(() => Promise.resolve(superAdminUser));
      const count = vi.fn(() => Promise.resolve(0));
      const deleteFn = vi.fn(() => Promise.resolve(superAdminUser));
      const getSuperAdminWithUsersCount = vi.fn(() => Promise.resolve(null));

      global.strapi = {
        ...global.strapi,
        eventHub: { emit: vi.fn() },
        db: { query: () => ({ findOne, update, count, delete: deleteFn }) },
        admin: { services: { role: { getSuperAdminWithUsersCount } } },
      } as any;

      return { update, count, deleteFn };
    };

    test('updateById rejects a roles update with a clear error', async () => {
      const { update } = setup();

      await expect(updateById(superAdminUser.id, { roles: [3] })).rejects.toMatchObject({
        name: 'ApplicationError',
        message: missingRoleMessage,
      });
      expect(update).not.toHaveBeenCalled();
    });

    test('updateById can deactivate a user, who cannot be the last super admin', async () => {
      const { update } = setup();

      await updateById(superAdminUser.id, { isActive: false });

      expect(update).toHaveBeenCalledWith({
        where: { id: superAdminUser.id },
        data: { isActive: false },
        populate: ['roles'],
      });
    });

    test('deleteById rejects with a clear error', async () => {
      const { deleteFn } = setup();

      await expect(deleteById(superAdminUser.id)).rejects.toMatchObject({
        name: 'ApplicationError',
        message: missingRoleMessage,
      });
      expect(deleteFn).not.toHaveBeenCalled();
    });

    test('deleteByIds rejects with a clear error', async () => {
      const { count, deleteFn } = setup();

      await expect(deleteByIds([superAdminUser.id])).rejects.toMatchObject({
        name: 'ApplicationError',
        message: missingRoleMessage,
      });
      expect(count).not.toHaveBeenCalled();
      expect(deleteFn).not.toHaveBeenCalled();
    });
  });

  describe('exists', () => {
    test('Return true if the user already exists', async () => {
      const count = vi.fn(() => Promise.resolve(1));

      global.strapi = {
        ...global.strapi,
        db: {
          query() {
            return { count };
          },
        },
      } as any;

      const result = await exists();

      expect(result).toBeTruthy();
    });

    test('Return false if the user does not exists', async () => {
      const count = vi.fn(() => Promise.resolve(0));

      global.strapi = {
        ...global.strapi,
        db: {
          query() {
            return { count };
          },
        },
      } as any;

      const result = await exists();

      expect(result).toBeFalsy();
    });
  });

  describe('Fetch users (paginated)', () => {
    const defaults = { page: 1, pageSize: 100 };

    beforeEach(() => {
      const findPage = vi.fn(({ page = defaults.page, pageSize = defaults.pageSize } = {}) => {
        return {
          results: Array.from({ length: pageSize }).map((_, i) => i + (page - 1) * pageSize),
          pagination: { page, pageSize, total: page * pageSize, pageCount: page },
        };
      });

      global.strapi = {
        ...global.strapi,
        db: {
          query() {
            return { findPage };
          },
        },
      } as any;
    });

    test('Fetch users with custom pagination', async () => {
      const pagination = { page: 2, pageSize: 15 };
      const foundPage = (await findPage(pagination)) as any;

      expect(foundPage.results.length).toBe(15);
      expect(foundPage.results[0]).toBe(15);
      expect((foundPage.pagination.total = 30));
    });

    test('Fetch users with default pagination', async () => {
      const foundPage = (await findPage()) as any;

      expect(foundPage.results.length).toBe(100);
      expect(foundPage.results[0]).toBe(0);
      expect((foundPage.pagination.total = 100));
    });

    test('Fetch users with partial pagination', async () => {
      const pagination = { page: 2 };
      const foundPage = (await findPage(pagination)) as any;

      expect(foundPage.results.length).toBe(100);
      expect(foundPage.results[0]).toBe(100);
      expect((foundPage.pagination.total = 200));
    });
  });

  describe('Fetch user', () => {
    const user = { firstname: 'Kai', lastname: 'Doe', email: 'kaidoe@email.com' };

    beforeEach(() => {
      const userMap: Record<number, typeof user> = {
        1: user,
      };

      const findOne = vi.fn((query: { where: { id: number } }): any => {
        return userMap[query.where.id] ?? null;
      });

      global.strapi = {
        ...global.strapi,
        db: {
          query() {
            return { findOne };
          },
        },
      } as any;
    });

    test('Finds and returns a user by its ID', async () => {
      const id = 1;
      const res = await findOne(id);

      expect(res).not.toBeNull();
      expect(res).toMatchObject(user);
    });

    test('Fails to find a user with provided params', async () => {
      const id = 27;
      const res = await findOne(id);

      expect(res).toBeNull();
    });

    test('Using findOneByEmail should make a case insensitive lookup', async () => {
      const findOne = vi.fn();
      const fakeEmail = 'admin@admin.com';

      global.strapi = {
        ...global.strapi,
        db: {
          query: () => ({ findOne }),
        },
      } as any;

      await userService.findOneByEmail(fakeEmail);

      expect(findOne).toHaveBeenCalledWith({
        where: { email: { $eqi: fakeEmail } },
        //                  ^ Case Insensitive $eq
        populate: [],
      });
    });
  });

  describe('findRegistrationInfo', () => {
    test('Returns undefined if not found', async () => {
      const findOne = vi.fn(() => Promise.resolve());

      global.strapi = {
        ...global.strapi,
        db: {
          query() {
            return { findOne };
          },
        },
      } as any;

      const res = await findRegistrationInfo('ABCD');
      expect(res).toBeUndefined();
      // Looked up by its hash, and only while unexpired: an expired token matches nothing
      expect(findOne).toHaveBeenCalledWith({
        where: {
          registrationToken: sha256('ABCD'),
          registrationTokenExpiresAt: { $gt: expect.any(Date) },
        },
      });
    });

    test('Returns correct user registration info', async () => {
      const user = {
        email: 'test@strapi.io',
        firstname: 'Test',
        lastname: 'Strapi',
        otherField: 'ignored',
      };

      const findOne = vi.fn(() => Promise.resolve(user));

      global.strapi = {
        ...global.strapi,
        db: {
          query() {
            return { findOne };
          },
        },
      } as any;

      const res = await findRegistrationInfo('ABCD');

      expect(res).toEqual({
        email: user.email,
        firstname: user.firstname,
        lastname: user.lastname,
      });
    });
  });

  describe('regenerateRegistrationToken', () => {
    const pending = {
      id: 5,
      email: 'pending@strapi.io',
      isActive: false,
      password: null,
      registrationToken: 'old-hash',
    };

    const setup = (user: unknown) => {
      const findOne = vi.fn(() => Promise.resolve(user));
      const update = vi.fn(() => Promise.resolve(user));

      global.strapi = {
        ...global.strapi,
        config: defaultConfig,
        admin: { services: { token: { createToken: () => 'fresh-token' } } },
        db: { query: () => ({ findOne, update }) },
      } as any;
      vi.mocked(emitAudit).mockClear();

      return { findOne, update };
    };

    test('replaces the stored hash and returns the plaintext once', async () => {
      const { update } = setup(pending);

      const result = await regenerateRegistrationToken(5);

      expect(result.registrationToken).toBe('fresh-token');
      expect(update).toHaveBeenCalledWith({
        where: { id: 5 },
        data: {
          registrationToken: sha256('fresh-token'),
          registrationTokenExpiresAt: result.registrationTokenExpiresAt,
        },
      });
      expect(emitAudit).toHaveBeenCalledWith(
        { strapi: global.strapi },
        'admin-user.invite.regenerate',
        { userId: 5, email: 'pending@strapi.io', expiresAt: result.registrationTokenExpiresAt }
      );
    });

    test.each([
      ['an active user', { isActive: true }],
      ['a user who has set a password', { password: 'bcrypt-hash' }],
      ['a user created without an invitation', { registrationToken: null }],
    ])('refuses %s', async (_label, overrides) => {
      const { update } = setup({ ...pending, ...overrides });

      await expect(regenerateRegistrationToken(5)).rejects.toThrow(
        'This user has already registered'
      );
      expect(update).not.toHaveBeenCalled();
    });

    test('answers not found for an unknown user', async () => {
      setup(null);

      await expect(regenerateRegistrationToken(5)).rejects.toBeInstanceOf(errors.NotFoundError);
    });

    test('isRegistrationPending is true only for an invited user who never signed in', () => {
      expect(isRegistrationPending(pending as any)).toBe(true);
      expect(isRegistrationPending({ ...pending, isActive: true } as any)).toBe(false);
    });
  });

  describe('register', () => {
    test('Fails if no matching user is found', async () => {
      const findOne = vi.fn(() => Promise.resolve(undefined));

      global.strapi = {
        ...global.strapi,
        db: {
          query() {
            return {
              findOne,
            };
          },
        },
      } as any;

      const input = {
        registrationToken: '123',
        userInfo: {
          firstname: 'test',
          lastname: 'Strapi',
          password: 'Test1234',
        },
      };

      await expect(register(input)).rejects.toThrowError('Invalid registration info');
    });

    test('Calls udpate service', async () => {
      const findOne = vi.fn(() => Promise.resolve({ id: 1 }));
      const updateById = vi.fn((user) => Promise.resolve(user));

      global.strapi = {
        ...global.strapi,
        db: {
          query() {
            return {
              findOne,
            };
          },
        },
        admin: {
          services: {
            user: { updateById },
          },
        },
      } as any;

      const input = {
        registrationToken: '123',
        userInfo: {
          firstname: 'test',
          lastname: 'Strapi',
          password: 'Test1234',
        },
      };

      await register(input);

      expect(findOne).toHaveBeenCalledWith({
        where: {
          registrationToken: sha256('123'),
          registrationTokenExpiresAt: { $gt: expect.any(Date) },
        },
      });
      expect(updateById).toHaveBeenCalledWith(
        1,
        expect.objectContaining({
          firstname: 'test',
          lastname: 'Strapi',
          password: 'Test1234',
          registrationToken: null,
          registrationTokenExpiresAt: null,
          isActive: true,
        })
      );
    });

    test('Fails without an audit entry if the user is deleted before the update', async () => {
      const findOne = vi.fn(() => Promise.resolve({ id: 1 }));
      const updateById = vi.fn(() => Promise.resolve(null));

      global.strapi = {
        ...global.strapi,
        db: { query: () => ({ findOne }) },
        admin: { services: { user: { updateById } } },
      } as any;
      vi.mocked(emitAudit).mockClear();

      await expect(
        register({
          registrationToken: '123',
          userInfo: { firstname: 'test', lastname: 'Strapi', password: 'Test1234' },
        })
      ).rejects.toThrowError('Invalid registration info');
      expect(emitAudit).not.toHaveBeenCalled();
    });

    test('Records the accepted invitation in the audit log, without the password', async () => {
      const findOne = vi.fn(() => Promise.resolve({ id: 1 }));
      const updateById = vi.fn(() =>
        Promise.resolve({ id: 1, email: 'test@strapi.io', password: 'hash' })
      );

      global.strapi = {
        ...global.strapi,
        db: { query: () => ({ findOne }) },
        admin: { services: { user: { updateById } } },
      } as any;
      vi.mocked(emitAudit).mockClear();

      await register({
        registrationToken: '123',
        userInfo: { firstname: 'test', lastname: 'Strapi', password: 'Test1234' },
      });

      expect(emitAudit).toHaveBeenCalledWith(
        { strapi: global.strapi },
        'admin-user.invite.accept',
        { userId: 1, email: 'test@strapi.io' }
      );
      expect(JSON.stringify(vi.mocked(emitAudit).mock.calls)).not.toMatch(/Test1234|hash|123/);
    });

    test('Set user to active', async () => {
      const findOne = vi.fn(() => Promise.resolve({ id: 1 }));
      const updateById = vi.fn((user) => Promise.resolve(user));

      global.strapi = {
        ...global.strapi,
        db: {
          query() {
            return {
              findOne,
            };
          },
        },
        admin: {
          services: {
            user: { updateById },
          },
        },
      } as any;

      const input = {
        registrationToken: '123',
        userInfo: {
          firstname: 'test',
          lastname: 'Strapi',
          password: 'Test1234',
        },
      };

      await register(input);

      expect(updateById).toHaveBeenCalledWith(1, expect.objectContaining({ isActive: true }));
    });

    test('Reset registrationToken', async () => {
      const findOne = vi.fn(() => Promise.resolve({ id: 1 }));
      const updateById = vi.fn((user) => Promise.resolve(user));

      global.strapi = {
        ...global.strapi,
        db: {
          query() {
            return {
              findOne,
            };
          },
        },
        admin: {
          services: {
            user: { updateById },
          },
        },
      } as any;

      const input = {
        registrationToken: '123',
        userInfo: {
          firstname: 'test',
          lastname: 'Strapi',
          password: 'Test1234',
        },
      };

      await register(input);

      expect(updateById).toHaveBeenCalledWith(
        1,
        expect.objectContaining({ registrationToken: null })
      );
    });
  });

  test.todo('Assign a role to all');

  describe('displayWarningIfUsersDontHaveRole', () => {
    test('All users have at least one role', async () => {
      const count = vi.fn(() => Promise.resolve(0));
      const warn = vi.fn();

      global.strapi = {
        ...global.strapi,
        db: { query: () => ({ model: { orm: 'bookshelf' }, count }) },
        log: { warn },
      } as any;

      await displayWarningIfUsersDontHaveRole();

      expect(warn).toHaveBeenCalledTimes(0);
    });

    test('2 users have 0 roles', async () => {
      const count = vi.fn(() => Promise.resolve(2));
      const warn = vi.fn();

      global.strapi = {
        ...global.strapi,
        db: { query: () => ({ model: { orm: 'bookshelf' }, count }) },
        log: { warn },
      } as any;

      await displayWarningIfUsersDontHaveRole();

      expect(warn).toHaveBeenCalledWith("Some users (2) don't have any role.");
    });
  });

  describe('resetPasswordByEmail', () => {
    test('Throws on missing user', async () => {
      const email = 'email@email.fr';
      const password = 'invalidpass';

      const findOne = vi.fn(() => {
        return null;
      });

      global.strapi = {
        ...global.strapi,
        db: {
          query() {
            return {
              findOne,
            };
          },
        },
      } as any;

      await expect(resetPasswordByEmail(email, password)).rejects.toEqual(
        new Error(`User not found for email: ${email}`)
      );

      expect(findOne).toHaveBeenCalledWith({ where: { email }, populate: ['roles'] });
    });

    test.each(['abc', 'Abcd', 'Abcdefgh', 'Abcd123'])(
      'Throws on invalid password',
      async (password) => {
        const email = 'email@email.fr';

        const findOne = vi.fn(() => ({ id: 1 }));

        global.strapi = {
          ...global.strapi,
          db: {
            query() {
              return {
                findOne,
              };
            },
          },
        } as any;

        await expect(resetPasswordByEmail(email, password)).rejects.toEqual(
          new errors.ValidationError(
            'Invalid password. Expected a minimum of 8 characters with at least one number and one uppercase letter'
          )
        );

        expect(findOne).toHaveBeenCalledWith({ where: { email }, populate: ['roles'] });
      }
    );
  });

  describe('getLanguagesInUse', () => {
    test('Returns array of language codes', () => {
      const findMany = vi.fn(() =>
        Promise.resolve([
          {
            id: 1,
            preferedLanguage: 'en',
          },
          {
            id: 2,
            preferedLanguage: 'fr',
          },
          {
            id: 3,
            preferedLanguage: 'en',
          },
        ])
      );

      global.strapi = {
        ...global.strapi,
        db: {
          query() {
            return {
              findMany,
            };
          },
        },
      } as any;

      expect(getLanguagesInUse()).resolves.toEqual(['en', 'fr', 'en']);
    });
  });
});
