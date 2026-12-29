import { describe, test, expect, afterEach, vi } from 'vitest';
import { errors } from '@strapi/utils';
import createContext from 'unit-test-utils/create-context';
import formExtensionsService from '../../services/form-extensions';
import userController from '../user';
import realUserService from '../../services/user';
import usersRoutes from '../../routes/users';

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
            mfa: { isEnabled: () => false },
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
            mfa: { isEnabled: () => false },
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

    test('returns the plaintext invitation token, and not its expiry', async () => {
      const created = vi.fn();
      const ctx = createContext({ body }, { created }) as any;

      global.strapi = {
        admin: {
          services: {
            user: {
              exists: vi.fn(async () => false),
              // What the service returns: the stored row with the plaintext put back, once
              create: vi.fn(async () => ({
                id: 9,
                ...body,
                registrationToken: 'plaintext-token',
                registrationTokenExpiresAt: new Date(),
                roles: [],
              })),
              sanitizeUser: realUserService.sanitizeUser,
            },
            mfa: { isEnabled: () => false },
          },
        },
      } as any;

      await userController.create(ctx);

      const [{ data }] = created.mock.calls[0];
      expect(data.registrationToken).toBe('plaintext-token');
      expect(data).not.toHaveProperty('registrationTokenExpiresAt');
    });
  });

  describe('Create User with two-factor authentication', () => {
    const body = { firstname: 'Kai', lastname: 'Doe', email: 'kaidoe@email.com', roles: [2] };

    const setup = ({
      actor = { id: 1, password: 'hash' } as object,
      adminToken = false,
      mfaEnabled = true,
      enrolled = true,
      stepUp = true,
    } = {}) => {
      const create = vi.fn(async () => ({ id: 9, ...body, registrationToken: 'token' }));
      const consumeStepUp = vi.fn(() =>
        stepUp
          ? Promise.resolve()
          : Promise.reject(
              new errors.ValidationError('This action needs a step-up re-authentication', {
                code: 'MFA_REAUTH_REQUIRED',
              })
            )
      );
      const created = vi.fn();
      const forbidden = vi.fn();
      const ctx = createContext(
        { body },
        {
          created,
          forbidden,
          state: {
            user: actor,
            ...(adminToken ? { auth: { strategy: { name: 'admin-token' }, credentials: {} } } : {}),
          },
        }
      ) as any;

      global.strapi = {
        admin: {
          services: {
            user: {
              exists: vi.fn(async () => false),
              create,
              sanitizeUser: vi.fn((user) => user),
            },
            mfa: {
              isEnabled: () => mfaEnabled,
              isEnrolled: vi.fn(async () => enrolled),
              consumeStepUp,
            },
          },
        },
      } as any;

      return { ctx, create, consumeStepUp, created, forbidden };
    };

    test('an enrolled admin spends a users.create step-up, which names no subject', async () => {
      const { ctx, create, consumeStepUp, created } = setup();

      await userController.create(ctx);

      expect(consumeStepUp).toHaveBeenCalledWith(ctx, 'users.create', {});
      expect(consumeStepUp.mock.invocationCallOrder[0]).toBeLessThan(
        create.mock.invocationCallOrder[0]
      );
      expect(created).toHaveBeenCalled();
    });

    test('without a step-up the user is not created', async () => {
      const { ctx, create } = setup({ stepUp: false });

      await expect(userController.create(ctx)).rejects.toMatchObject({
        details: { code: 'MFA_REAUTH_REQUIRED' },
      });
      expect(create).not.toHaveBeenCalled();
    });

    test('an admin with a password and no factor needs no step-up', async () => {
      const { ctx, consumeStepUp, created } = setup({ enrolled: false });

      await userController.create(ctx);

      expect(consumeStepUp).not.toHaveBeenCalled();
      expect(created).toHaveBeenCalled();
    });

    test('an admin with no local password steps up', async () => {
      const { ctx, consumeStepUp } = setup({ actor: { id: 1, password: null }, enrolled: false });

      await userController.create(ctx);

      expect(consumeStepUp).toHaveBeenCalledWith(ctx, 'users.create', {});
    });

    test('an admin API token is refused and spends nothing', async () => {
      const { ctx, create, consumeStepUp, forbidden } = setup({ adminToken: true });

      await userController.create(ctx);

      expect(forbidden).toHaveBeenCalledWith('An API token cannot create a user');
      expect(consumeStepUp).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
    });

    test('with the feature off, nothing is asked, of an admin API token either', async () => {
      const { ctx, consumeStepUp, created, forbidden } = setup({
        mfaEnabled: false,
        adminToken: true,
      });

      await userController.create(ctx);

      expect(forbidden).not.toHaveBeenCalled();
      expect(consumeStepUp).not.toHaveBeenCalled();
      expect(created).toHaveBeenCalled();
    });
  });

  describe('Regenerate a registration token', () => {
    const superAdminRole = { id: 1, code: 'strapi-super-admin' };
    const editorRole = { id: 2, code: 'strapi-editor' };
    const expiresAt = new Date('2026-12-18T10:00:00.000Z');
    const pendingUser = {
      id: 4,
      email: 'invited@email.com',
      isActive: false,
      password: null,
      registrationToken: 'stored-hash',
      roles: [editorRole],
    };
    const superAdminActor = { id: 1, password: 'hash', roles: [superAdminRole] };

    const setup = ({
      target = pendingUser as object | null,
      actor = superAdminActor as object,
      can = ((): boolean => true) as (action: string, subject?: unknown) => boolean,
      adminToken = false,
      mfaEnabled = false,
      enrolled = false,
      stepUp = true,
      id = '4',
    } = {}) => {
      const regenerateRegistrationToken = vi.fn(async () => ({
        registrationToken: 'fresh-token',
        registrationTokenExpiresAt: expiresAt,
      }));
      const consumeStepUp = vi.fn(() =>
        stepUp
          ? Promise.resolve()
          : Promise.reject(
              new errors.ValidationError('This action needs a step-up re-authentication', {
                code: 'MFA_REAUTH_REQUIRED',
              })
            )
      );
      const forbidden = vi.fn();
      const notFound = vi.fn();
      const abilityCan = vi.fn(can);
      const ctx = createContext(
        { params: { id } },
        {
          forbidden,
          notFound,
          state: {
            user: actor,
            userAbility: { can: abilityCan },
            ...(adminToken ? { auth: { strategy: { name: 'admin-token' }, credentials: {} } } : {}),
          },
        }
      ) as any;

      global.strapi = {
        admin: {
          services: {
            user: {
              findOne: vi.fn(async () => target),
              regenerateRegistrationToken,
            },
            mfa: {
              isEnabled: () => mfaEnabled,
              isEnrolled: vi.fn(async () => enrolled),
              consumeStepUp,
            },
          },
        },
      } as any;

      return { ctx, regenerateRegistrationToken, consumeStepUp, forbidden, notFound, abilityCan };
    };

    test('returns the new plaintext token and its expiry', async () => {
      const { ctx, regenerateRegistrationToken, abilityCan } = setup();

      await userController.regenerateRegistrationToken(ctx);

      expect(regenerateRegistrationToken).toHaveBeenCalledWith(4);
      // Checked against this user, not only as an action
      expect(abilityCan).toHaveBeenCalledWith(
        'admin::users.update',
        expect.objectContaining({ id: 4, email: 'invited@email.com' })
      );
      expect(ctx.body).toEqual({
        data: {
          registrationToken: 'fresh-token',
          registrationTokenExpiresAt: expiresAt.toISOString(),
        },
      });
    });

    test('answers not found for an id that is not one, or an unknown user', async () => {
      const malformed = setup({ id: 'abc' });
      await userController.regenerateRegistrationToken(malformed.ctx);
      expect(malformed.notFound).toHaveBeenCalledWith('User does not exist');
      expect(malformed.regenerateRegistrationToken).not.toHaveBeenCalled();

      const unknown = setup({ target: null });
      await userController.regenerateRegistrationToken(unknown.ctx);
      expect(unknown.notFound).toHaveBeenCalledWith('User does not exist');
      expect(unknown.regenerateRegistrationToken).not.toHaveBeenCalled();
    });

    test('refuses a request made with an admin API token', async () => {
      const { ctx, forbidden, regenerateRegistrationToken } = setup({ adminToken: true });

      await userController.regenerateRegistrationToken(ctx);

      expect(forbidden).toHaveBeenCalledWith('An API token cannot issue an invitation link');
      expect(regenerateRegistrationToken).not.toHaveBeenCalled();
    });

    test('refuses a non super admin acting on a super admin', async () => {
      const { ctx, forbidden, regenerateRegistrationToken } = setup({
        target: { ...pendingUser, roles: [superAdminRole] },
        actor: { id: 2, password: 'hash', roles: [editorRole] },
      });

      await userController.regenerateRegistrationToken(ctx);

      expect(forbidden).toHaveBeenCalledWith(
        'Only a super admin can issue an invitation link for a super admin'
      );
      expect(regenerateRegistrationToken).not.toHaveBeenCalled();
    });

    test('refuses an admin whose update permission does not cover this user', async () => {
      const { ctx, forbidden, regenerateRegistrationToken } = setup({
        can: (_action, subject) => subject === undefined,
      });

      await userController.regenerateRegistrationToken(ctx);

      expect(forbidden).toHaveBeenCalled();
      expect(regenerateRegistrationToken).not.toHaveBeenCalled();
    });

    test('refuses a user who has registered before spending a step-up', async () => {
      const { ctx, consumeStepUp, regenerateRegistrationToken } = setup({
        target: { ...pendingUser, isActive: true, password: 'hash', registrationToken: null },
        mfaEnabled: true,
        enrolled: true,
      });

      await expect(userController.regenerateRegistrationToken(ctx)).rejects.toThrow(
        'This user has already registered'
      );
      expect(consumeStepUp).not.toHaveBeenCalled();
      expect(regenerateRegistrationToken).not.toHaveBeenCalled();
    });

    test('with two-factor authentication on, an enrolled admin spends a step-up naming the user', async () => {
      const { ctx, consumeStepUp, regenerateRegistrationToken } = setup({
        mfaEnabled: true,
        enrolled: true,
      });

      await userController.regenerateRegistrationToken(ctx);

      expect(consumeStepUp).toHaveBeenCalledWith(ctx, 'users.credentials', { subjectId: 4 });
      expect(regenerateRegistrationToken).toHaveBeenCalledWith(4);
    });

    test('with two-factor authentication on, a missing step-up refuses the request', async () => {
      const { ctx, regenerateRegistrationToken } = setup({
        mfaEnabled: true,
        actor: { id: 1, password: null, roles: [superAdminRole] },
        stepUp: false,
      });

      await expect(userController.regenerateRegistrationToken(ctx)).rejects.toThrow(
        'This action needs a step-up re-authentication'
      );
      expect(regenerateRegistrationToken).not.toHaveBeenCalled();
    });

    test('with two-factor authentication off, no step-up is asked', async () => {
      const { ctx, consumeStepUp, regenerateRegistrationToken } = setup({
        actor: { id: 1, password: null, roles: [superAdminRole] },
      });

      await userController.regenerateRegistrationToken(ctx);

      expect(consumeStepUp).not.toHaveBeenCalled();
      expect(regenerateRegistrationToken).toHaveBeenCalledWith(4);
    });

    test('the route requires an authenticated admin who may update users', () => {
      const route = usersRoutes.find(
        (candidate: { method: string; path: string }) =>
          candidate.method === 'POST' && candidate.path === '/users/:id/registration-token'
      );

      expect(route?.handler).toBe('user.regenerateRegistrationToken');
      expect(route?.config?.policies).toEqual([
        'admin::isAuthenticatedAdmin',
        { name: 'admin::hasPermissions', config: { actions: ['admin::users.update'] } },
      ]);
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
      expect(ctx.body).toStrictEqual({ data: { ...user, isRegistrationPending: false } });
    });

    test('says when the user has not completed their invitation, never with the token', async () => {
      const pending = {
        id: 4,
        email: 'invited@email.com',
        isActive: false,
        registrationToken: 'stored-hash',
        registrationTokenExpiresAt: new Date(),
        roles: [],
      };
      const ctx = createContext(
        { params: { id: pending.id } },
        { state: { userAbility: { can: () => false } } }
      ) as any;

      global.strapi = {
        admin: {
          services: {
            user: {
              findOne: vi.fn(async () => pending),
              sanitizeUser: realUserService.sanitizeUser,
            },
            mfa: { isEnabled: () => false },
          },
        },
      } as any;

      await userController.findOne(ctx);

      expect(ctx.body.data.isRegistrationPending).toBe(true);
      expect(ctx.body.data).not.toHaveProperty('registrationToken');
      expect(ctx.body.data).not.toHaveProperty('registrationTokenExpiresAt');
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
      const user = { id: 1, email: 'a@b.c' };
      const graceUntil = new Date('2026-09-11T10:00:00.000Z');
      const findOne = vi.fn(() => Promise.resolve(user));
      const sanitizeUser = vi.fn(() => ({ id: 1, email: 'a@b.c' }));
      const summariseUsers = vi.fn(async () => [
        { enabledAt: null, graceUntil, lockedAt: null, factors: { totp: false, passkeys: 0 } },
      ]);
      global.strapi = {
        admin: {
          services: {
            user: { findOne, sanitizeUser },
            mfa: {
              isEnabled: () => true,
              requiredForUsers: vi.fn(async () => [true]),
              summariseUsers,
            },
          },
        },
      } as any;
      const ctx = createContext(
        {},
        { params: { id: 1 }, state: { userAbility: { can: vi.fn(() => true) } } }
      ) as any;

      await userController.findOne(ctx);

      expect(findOne).toHaveBeenCalledWith(1);
      expect(summariseUsers).toHaveBeenCalledWith([1]);
      expect(ctx.state.userAbility.can).toHaveBeenCalledWith('admin::users.update');
      expect(ctx.body).toEqual({
        data: {
          id: 1,
          email: 'a@b.c',
          mfaEnabledAt: null,
          mfaGraceUntil: graceUntil,
          mfaLockedAt: null,
          mfaRequired: true,
          mfaFactors: { totp: false, passkeys: 0 },
          isRegistrationPending: false,
        },
      });
    });

    test('appends only the lock for a read-only caller', async () => {
      const user = { id: 1, email: 'a@b.c' };
      const lockedAt = new Date('2026-09-12T10:00:00.000Z');
      const findOne = vi.fn(() => Promise.resolve(user));
      const sanitizeUser = vi.fn(() => ({ id: 1, email: 'a@b.c' }));
      const requiredForUsers = vi.fn();
      global.strapi = {
        admin: {
          services: {
            user: { findOne, sanitizeUser },
            mfa: {
              isEnabled: () => true,
              requiredForUsers,
              summariseUsers: vi.fn(async () => [
                { enabledAt: null, graceUntil: new Date('2026-09-11T10:00:00.000Z'), lockedAt },
              ]),
            },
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
        data: { id: 1, email: 'a@b.c', mfaLockedAt: lockedAt, isRegistrationPending: false },
      });
      expect(requiredForUsers).not.toHaveBeenCalled();
    });

    test('flag off: appends nothing, and reads no two-factor state, even for a caller who may update users', async () => {
      const user = { id: 1, email: 'a@b.c' };
      const findOne = vi.fn(() => Promise.resolve(user));
      const sanitizeUser = vi.fn(() => ({ id: 1, email: 'a@b.c' }));
      const summariseUsers = vi.fn();
      global.strapi = {
        admin: {
          services: {
            user: { findOne, sanitizeUser },
            mfa: { isEnabled: () => false, summariseUsers },
          },
        },
      } as any;
      const ctx = createContext(
        {},
        { params: { id: 1 }, state: { userAbility: { can: () => true } } }
      ) as any;

      await userController.findOne(ctx);

      expect(ctx.body).toEqual({ data: { id: 1, email: 'a@b.c', isRegistrationPending: false } });
      expect(summariseUsers).not.toHaveBeenCalled();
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

    test('never returns an invitation token or its expiry', async () => {
      const invited = {
        id: 3,
        email: 'invited@email.com',
        isActive: false,
        registrationToken: 'stored-hash',
        registrationTokenExpiresAt: new Date(),
        roles: [],
      };
      const state = { userAbility: { can: vi.fn(), cannot: vi.fn(() => false) } };
      const ctx = createContext({}) as any;
      ctx.state = state;

      global.strapi = {
        admin: {
          services: {
            user: {
              findPage: vi.fn(() => ({ results: [invited], pagination: {} })),
              sanitizeUser: realUserService.sanitizeUser,
            },
            mfa: { isEnabled: () => false },
            permission: {
              createPermissionsManager: () => ({
                sanitizeQuery: (query: any) => query,
                validateQuery() {},
              }),
            },
          },
        },
      } as any;

      await userController.find(ctx);

      const [result] = ctx.body.data.results;
      expect(result).not.toHaveProperty('registrationToken');
      expect(result).not.toHaveProperty('registrationTokenExpiresAt');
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
    afterEach(() => {
      vi.clearAllMocks();
    });

    const rows = [
      { id: 1, email: 'a@b.c' },
      { id: 2, email: 'd@e.f' },
    ];
    const enabledAt = new Date('2026-09-01T10:00:00.000Z');
    const graceUntil = new Date('2026-09-11T10:00:00.000Z');
    const summariseUsers = vi.fn(async () => [
      { enabledAt, graceUntil: null, lockedAt: null, factors: { totp: true, passkeys: 2 } },
      { enabledAt: null, graceUntil, lockedAt: null, factors: { totp: false, passkeys: 0 } },
    ]);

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
            mfa: {
              isEnabled: () => enabled,
              requiredForUsers: vi.fn(async () => [false, true]),
              summariseUsers,
            },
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
          mfaEnabledAt: enabledAt,
          mfaGraceUntil: null,
          mfaLockedAt: null,
          mfaRequired: false,
          mfaFactors: { totp: true, passkeys: 2 },
        },
        {
          id: 2,
          email: 'd@e.f',
          mfaEnabledAt: null,
          mfaGraceUntil: graceUntil,
          mfaLockedAt: null,
          mfaRequired: true,
          mfaFactors: { totp: false, passkeys: 0 },
        },
      ]);
      // One call for the whole page
      expect(summariseUsers).toHaveBeenCalledTimes(1);
      expect(summariseUsers).toHaveBeenCalledWith([1, 2]);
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
      expect(summariseUsers).not.toHaveBeenCalled();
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
      // The stored address, so the request is a resend that needs no confirmation
      const findOne = vi.fn(() => Promise.resolve({ ...user, email: 'upper@example.com' }));

      global.strapi = {
        admin: {
          services: {
            user: { exists, updateById, sanitizeUser, findOne },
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

  describe('Update user: credential changes', () => {
    const superAdminRole = { id: 1, code: 'strapi-super-admin' };
    const editorRole = { id: 2, code: 'strapi-editor' };

    const actor = {
      id: 7,
      email: 'actor@example.com',
      password: 'actor-hash',
      roles: [superAdminRole],
    };
    const target = {
      id: 9,
      email: 'target@example.com',
      firstname: 'Tess',
      password: 'target-hash',
      roles: [editorRole],
    };

    const setup = ({
      passwordValid = true,
      stored = target as object,
      mfaEnabled = false,
      enrolled = false,
      stepUp = true,
    }: {
      passwordValid?: boolean;
      stored?: object;
      /** Two-factor authentication on: the future flag and the kill switch. */
      mfaEnabled?: boolean;
      /** Whether the acting admin has a second factor. */
      enrolled?: boolean;
      /** Whether the request carries a usable step-up token. */
      stepUp?: boolean;
    } = {}) => {
      const consumeStepUp = vi.fn(() =>
        stepUp
          ? Promise.resolve()
          : Promise.reject(
              new errors.ValidationError('This action needs a step-up re-authentication', {
                code: 'MFA_REAUTH_REQUIRED',
              })
            )
      );
      const updateById = vi.fn((id, data) => Promise.resolve({ ...stored, ...data, id }));
      const validatePassword = vi.fn(() => Promise.resolve(passwordValid));
      const sendTemplatedEmail = vi.fn(() => Promise.resolve());
      const invalidateRefreshToken = vi.fn(() => Promise.resolve());
      const sessionManager = Object.assign(
        vi.fn(() => ({ invalidateRefreshToken })),
        {
          hasOrigin: vi.fn(() => true),
        }
      );

      global.strapi = {
        admin: {
          services: {
            user: {
              exists: vi.fn(({ id }) => Promise.resolve(typeof id !== 'object')),
              findOne: vi.fn(() => Promise.resolve(stored)),
              updateById,
              sanitizeUser: vi.fn(({ password: _p, ...rest }) => rest),
            },
            auth: { validatePassword },
            mfa: {
              isEnabled: () => mfaEnabled,
              isEnrolled: vi.fn(() => Promise.resolve(enrolled)),
              consumeStepUp,
            },
          },
        },
        plugins: { email: { services: { email: { sendTemplatedEmail } } } },
        config: { get: vi.fn() },
        log: { error: vi.fn() },
        sessionManager,
      } as any;

      return {
        updateById,
        validatePassword,
        sendTemplatedEmail,
        invalidateRefreshToken,
        consumeStepUp,
      };
    };

    const call = async (
      body: object,
      {
        as = actor as object,
        id = target.id,
        state = {} as object,
      }: { as?: object; id?: number; state?: object } = {}
    ) => {
      const badRequest = vi.fn();
      const forbidden = vi.fn();
      const ctx = createContext(
        { params: { id }, body },
        { badRequest, forbidden, state: { user: as, ...state } }
      ) as any;
      await userController.update(ctx);
      return { ctx, badRequest, forbidden };
    };

    describe('another user', () => {
      test("changing the email needs the acting admin's current password", async () => {
        const { updateById } = setup();

        const { badRequest } = await call({ email: 'new@example.com' });

        expect(badRequest).toHaveBeenCalledWith('ValidationError', {
          currentPassword: [
            "Your current password is required to change a user's email or password",
          ],
        });
        expect(updateById).not.toHaveBeenCalled();
      });

      test("changing the password needs the acting admin's current password", async () => {
        const { updateById } = setup();

        const { badRequest } = await call({ password: 'NewPassword1' });

        expect(badRequest).toHaveBeenCalledWith('ValidationError', {
          currentPassword: [
            "Your current password is required to change a user's email or password",
          ],
        });
        expect(updateById).not.toHaveBeenCalled();
      });

      test('a wrong current password stops the change', async () => {
        const { updateById, validatePassword } = setup({ passwordValid: false });

        const { badRequest } = await call({ email: 'new@example.com', currentPassword: 'nope' });

        expect(validatePassword).toHaveBeenCalledWith('nope', 'actor-hash');
        expect(badRequest).toHaveBeenCalledWith('ValidationError', {
          currentPassword: ['Invalid credentials'],
        });
        expect(updateById).not.toHaveBeenCalled();
      });

      test("the acting admin's password applies an email change and notifies the old address", async () => {
        const { updateById, validatePassword, sendTemplatedEmail } = setup();

        const { ctx } = await call({ email: 'new@example.com', currentPassword: 'right' });

        expect(validatePassword).toHaveBeenCalledWith('right', 'actor-hash');
        expect(updateById).toHaveBeenCalledWith(target.id, { email: 'new@example.com' });
        expect(ctx.body.data.email).toBe('new@example.com');
        await vi.waitFor(() => expect(sendTemplatedEmail).toHaveBeenCalledTimes(1));
        expect(sendTemplatedEmail).toHaveBeenCalledWith(
          expect.objectContaining({ to: 'target@example.com' }),
          expect.anything(),
          expect.objectContaining({ newEmail: 'new@example.com' })
        );
      });

      test('a password change signs the user out of every session', async () => {
        const { updateById, invalidateRefreshToken, sendTemplatedEmail } = setup();

        await call({ password: 'NewPassword1', currentPassword: 'right' });

        expect(updateById).toHaveBeenCalledWith(target.id, { password: 'NewPassword1' });
        expect(invalidateRefreshToken).toHaveBeenCalledWith(String(target.id));
        expect(sendTemplatedEmail).not.toHaveBeenCalled();
      });

      test('no session is revoked when the update is refused', async () => {
        const { invalidateRefreshToken } = setup({ passwordValid: false });

        await call({ password: 'NewPassword1', currentPassword: 'nope' });

        expect(invalidateRefreshToken).not.toHaveBeenCalled();
      });

      test('resending the stored email needs no password', async () => {
        const { updateById, validatePassword, sendTemplatedEmail } = setup();

        const { badRequest } = await call({ email: 'TARGET@example.com', firstname: 'Tia' });

        expect(badRequest).not.toHaveBeenCalled();
        expect(validatePassword).not.toHaveBeenCalled();
        expect(updateById).toHaveBeenCalledWith(target.id, {
          email: 'target@example.com',
          firstname: 'Tia',
        });
        expect(sendTemplatedEmail).not.toHaveBeenCalled();
      });

      test('other fields need no password', async () => {
        const { updateById, validatePassword } = setup();

        await call({ firstname: 'Tia', isActive: false });

        expect(validatePassword).not.toHaveBeenCalled();
        expect(updateById).toHaveBeenCalledWith(target.id, { firstname: 'Tia', isActive: false });
      });

      test('an acting admin with no local password acts on the session while 2FA is off', async () => {
        const { updateById, validatePassword, consumeStepUp } = setup();

        await call({ email: 'new@example.com' }, { as: { ...actor, password: null } });

        expect(validatePassword).not.toHaveBeenCalled();
        expect(consumeStepUp).not.toHaveBeenCalled();
        expect(updateById).toHaveBeenCalledWith(target.id, { email: 'new@example.com' });
      });
    });

    describe('with two-factor authentication on', () => {
      test('an enrolled admin changing another user is refused without a step-up', async () => {
        const { updateById, consumeStepUp } = setup({
          mfaEnabled: true,
          enrolled: true,
          stepUp: false,
        });

        await expect(
          call({ email: 'new@example.com', currentPassword: 'right' })
        ).rejects.toMatchObject({ details: { code: 'MFA_REAUTH_REQUIRED' } });
        expect(consumeStepUp).toHaveBeenCalledWith(expect.anything(), 'users.credentials', {
          subjectId: target.id,
        });
        expect(updateById).not.toHaveBeenCalled();
      });

      test('an enrolled admin changing their own credentials through :id is refused without a step-up', async () => {
        const { updateById, consumeStepUp } = setup({
          stored: actor,
          mfaEnabled: true,
          enrolled: true,
          stepUp: false,
        });

        await expect(
          call({ password: 'NewPassword1', currentPassword: 'right' }, { id: actor.id })
        ).rejects.toMatchObject({ details: { code: 'MFA_REAUTH_REQUIRED' } });
        expect(consumeStepUp).toHaveBeenCalledWith(expect.anything(), 'users.credentials', {
          subjectId: actor.id,
        });
        expect(updateById).not.toHaveBeenCalled();
      });

      test.each([
        ['another user', target, target.id],
        ['themselves', actor, actor.id],
      ])(
        'an enrolled admin changes the credentials of %s with the password and a step-up',
        async (_, stored, id) => {
          const { updateById, consumeStepUp } = setup({ stored, mfaEnabled: true, enrolled: true });

          await call({ email: 'new@example.com', currentPassword: 'right' }, { id });

          expect(consumeStepUp).toHaveBeenCalledTimes(1);
          expect(updateById).toHaveBeenCalledWith(id, { email: 'new@example.com' });
        }
      );

      test('a wrong password is refused before the step-up is spent', async () => {
        const { updateById, consumeStepUp } = setup({
          mfaEnabled: true,
          enrolled: true,
          passwordValid: false,
        });

        const { badRequest } = await call({ email: 'new@example.com', currentPassword: 'nope' });

        expect(badRequest).toHaveBeenCalledWith('ValidationError', {
          currentPassword: ['Invalid credentials'],
        });
        expect(consumeStepUp).not.toHaveBeenCalled();
        expect(updateById).not.toHaveBeenCalled();
      });

      test('an admin with a password and no factor needs the password only, as on the profile', async () => {
        const { updateById, consumeStepUp } = setup({ mfaEnabled: true, enrolled: false });

        await call({ email: 'new@example.com', currentPassword: 'right' });

        expect(consumeStepUp).not.toHaveBeenCalled();
        expect(updateById).toHaveBeenCalled();
      });

      test('an admin with no local password steps up with a recent login instead of the session alone', async () => {
        const { updateById, consumeStepUp } = setup({ mfaEnabled: true, stepUp: false });

        await expect(
          call({ email: 'new@example.com' }, { as: { ...actor, password: null } })
        ).rejects.toMatchObject({ details: { code: 'MFA_REAUTH_REQUIRED' } });
        expect(consumeStepUp).toHaveBeenCalledWith(expect.anything(), 'users.credentials', {
          subjectId: target.id,
        });
        expect(updateById).not.toHaveBeenCalled();
      });

      test('other fields need no step-up', async () => {
        const { updateById, consumeStepUp } = setup({ mfaEnabled: true, enrolled: true });

        await call({ firstname: 'Tia' });

        expect(consumeStepUp).not.toHaveBeenCalled();
        expect(updateById).toHaveBeenCalledWith(target.id, { firstname: 'Tia' });
      });
    });

    describe('a change to the roles', () => {
      const tokenState = {
        auth: { strategy: { name: 'admin-token' }, credentials: { id: 5 } },
      };

      test('is not a credential change with two-factor authentication off', async () => {
        const { updateById, validatePassword, consumeStepUp } = setup();

        const { forbidden, badRequest } = await call({ roles: [1] }, { state: tokenState });

        expect(forbidden).not.toHaveBeenCalled();
        expect(badRequest).not.toHaveBeenCalled();
        expect(validatePassword).not.toHaveBeenCalled();
        expect(consumeStepUp).not.toHaveBeenCalled();
        expect(updateById).toHaveBeenCalledWith(target.id, { roles: [1] });
      });

      describe('with two-factor authentication on', () => {
        test('is refused to an admin API token', async () => {
          const { updateById } = setup({ mfaEnabled: true });

          const { forbidden } = await call({ roles: [1] }, { state: tokenState });

          expect(forbidden).toHaveBeenCalledWith(
            "An API token cannot change a user's email, password or roles"
          );
          expect(updateById).not.toHaveBeenCalled();
        });

        test('of a super admin is refused to an admin who is not a super admin', async () => {
          const { updateById } = setup({
            mfaEnabled: true,
            stored: { ...target, roles: [superAdminRole] },
          });

          const { forbidden } = await call(
            { roles: [2], currentPassword: 'right' },
            { as: { ...actor, roles: [editorRole] } }
          );

          expect(forbidden).toHaveBeenCalledWith(
            "Only a super admin can change a super admin's email, password or roles"
          );
          expect(updateById).not.toHaveBeenCalled();
        });

        test("needs the acting admin's current password", async () => {
          const { updateById } = setup({ mfaEnabled: true });

          const { badRequest } = await call({ roles: [1] });

          expect(badRequest).toHaveBeenCalledWith('ValidationError', {
            currentPassword: [
              "Your current password is required to change a user's email, password or roles",
            ],
          });
          expect(updateById).not.toHaveBeenCalled();
        });

        test('an admin with a password and no factor needs the password only', async () => {
          const { updateById, consumeStepUp } = setup({ mfaEnabled: true });

          await call({ roles: [1], currentPassword: 'right' });

          expect(consumeStepUp).not.toHaveBeenCalled();
          expect(updateById).toHaveBeenCalledWith(target.id, { roles: [1] });
        });

        test('an enrolled admin is refused without a step-up naming the user', async () => {
          const { updateById, consumeStepUp } = setup({
            mfaEnabled: true,
            enrolled: true,
            stepUp: false,
          });

          await expect(call({ roles: [1], currentPassword: 'right' })).rejects.toMatchObject({
            details: { code: 'MFA_REAUTH_REQUIRED' },
          });
          expect(consumeStepUp).toHaveBeenCalledWith(expect.anything(), 'users.credentials', {
            subjectId: target.id,
          });
          expect(updateById).not.toHaveBeenCalled();
        });

        test('an enrolled admin changes them with the password and a step-up', async () => {
          const { updateById, consumeStepUp } = setup({ mfaEnabled: true, enrolled: true });

          await call({ roles: [1, 2], currentPassword: 'right' });

          expect(consumeStepUp).toHaveBeenCalledTimes(1);
          expect(updateById).toHaveBeenCalledWith(target.id, { roles: [1, 2] });
        });

        test('an admin with no local password steps up instead', async () => {
          const { updateById, consumeStepUp } = setup({ mfaEnabled: true, stepUp: false });

          await expect(
            call({ roles: [1] }, { as: { ...actor, password: null } })
          ).rejects.toMatchObject({ details: { code: 'MFA_REAUTH_REQUIRED' } });
          expect(consumeStepUp).toHaveBeenCalledWith(expect.anything(), 'users.credentials', {
            subjectId: target.id,
          });
          expect(updateById).not.toHaveBeenCalled();
        });

        test.each([
          ['the stored roles', [2]],
          ['the stored roles as strings', ['2']],
        ])('resending %s is not a change', async (_label, roles) => {
          const { updateById, validatePassword, consumeStepUp } = setup({
            mfaEnabled: true,
            enrolled: true,
          });

          const { forbidden, badRequest } = await call({ roles, firstname: 'Tia' });

          expect(forbidden).not.toHaveBeenCalled();
          expect(badRequest).not.toHaveBeenCalled();
          expect(validatePassword).not.toHaveBeenCalled();
          expect(consumeStepUp).not.toHaveBeenCalled();
          expect(updateById).toHaveBeenCalled();
        });
      });
    });

    describe('a super admin target', () => {
      const superTarget = { ...target, roles: [superAdminRole] };
      const editor = { ...actor, roles: [editorRole] };

      test('cannot have its email changed by an admin who is not a super admin', async () => {
        const { updateById } = setup({ stored: superTarget });

        const { forbidden } = await call(
          { email: 'new@example.com', currentPassword: 'right' },
          { as: editor }
        );

        expect(forbidden).toHaveBeenCalled();
        expect(updateById).not.toHaveBeenCalled();
      });

      test('cannot have its password changed by an admin who is not a super admin', async () => {
        const { updateById } = setup({ stored: superTarget });

        const { forbidden } = await call(
          { password: 'NewPassword1', currentPassword: 'right' },
          { as: editor }
        );

        expect(forbidden).toHaveBeenCalled();
        expect(updateById).not.toHaveBeenCalled();
      });

      test('can have its other fields changed by an admin who is not a super admin', async () => {
        const { updateById } = setup({ stored: superTarget });

        const { forbidden } = await call({ firstname: 'Tia' }, { as: editor });

        expect(forbidden).not.toHaveBeenCalled();
        expect(updateById).toHaveBeenCalledWith(target.id, { firstname: 'Tia' });
      });

      test('can have its email changed by another super admin', async () => {
        const { updateById } = setup({ stored: superTarget });

        await call({ email: 'new@example.com', currentPassword: 'right' });

        expect(updateById).toHaveBeenCalledWith(target.id, { email: 'new@example.com' });
      });
    });

    describe('the acting admin themselves', () => {
      test('changing their own email needs their current password', async () => {
        const { updateById } = setup({ stored: actor });

        const { badRequest } = await call({ email: 'new@example.com' }, { id: actor.id });

        expect(badRequest).toHaveBeenCalledWith('ValidationError', {
          currentPassword: [
            "Your current password is required to change a user's email or password",
          ],
        });
        expect(updateById).not.toHaveBeenCalled();
      });

      test('an account with no local password cannot change its own email', async () => {
        const ssoActor = { ...actor, password: null };
        const { updateById } = setup({ stored: ssoActor });

        const { badRequest } = await call(
          { email: 'new@example.com' },
          { as: ssoActor, id: actor.id }
        );

        expect(badRequest).toHaveBeenCalledWith('ValidationError', {
          email: ['Your email is managed by your identity provider'],
        });
        expect(updateById).not.toHaveBeenCalled();
      });
    });

    describe('a request authenticated by an admin API token', () => {
      const tokenState = {
        auth: { strategy: { name: 'admin-token' }, credentials: { id: 5 } },
      };

      test("cannot change a user's email", async () => {
        const { updateById } = setup();

        const { forbidden } = await call(
          { email: 'new@example.com', currentPassword: 'right' },
          { state: tokenState }
        );

        expect(forbidden).toHaveBeenCalled();
        expect(updateById).not.toHaveBeenCalled();
      });

      test("cannot change a user's password", async () => {
        const { updateById } = setup();

        const { forbidden } = await call(
          { password: 'NewPassword1', currentPassword: 'right' },
          { state: tokenState }
        );

        expect(forbidden).toHaveBeenCalled();
        expect(updateById).not.toHaveBeenCalled();
      });

      test('can still change other fields', async () => {
        const { updateById } = setup();

        const { forbidden } = await call(
          { email: 'target@example.com', firstname: 'Tia' },
          { state: tokenState }
        );

        expect(forbidden).not.toHaveBeenCalled();
        expect(updateById).toHaveBeenCalledWith(target.id, {
          email: 'target@example.com',
          firstname: 'Tia',
        });
      });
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
