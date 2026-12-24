import { errors } from '@strapi/utils';
import { describe, test, expect, vi } from 'vitest';
import formExtensionsService from '../../../../../server/src/services/form-extensions';
import userController from '../user';

describe('EE user controller', () => {
  describe('create', () => {
    test('checks the seats again after the plugin steps', async () => {
      let activeUsers = 0;
      const create = vi.fn();
      const formExtensions = formExtensionsService({ strapi: { log: { error: vi.fn() } } as any });
      formExtensions.unstable_addInputParams('user', {
        spaces: {
          // Another request activates a user while a plugin step waits
          beforeSave({ data }) {
            activeUsers += 1;

            return data;
          },
        },
      });

      global.strapi = {
        EE: true,
        ee: { seats: 1, features: { isEnabled: () => false } },
        admin: {
          services: {
            'form-extensions': formExtensions,
            user: {
              exists: vi.fn(() => Promise.resolve(false)),
              create,
              getCurrentActiveUserCount: vi.fn(() => Promise.resolve(activeUsers)),
            },
          },
        },
      } as any;

      const ctx = {
        state: {},
        request: { body: { firstname: 'Ana', email: 'ana@example.com', roles: [1] } },
      } as any;

      await expect(userController.create(ctx)).rejects.toThrowError(
        'Your license user limit is reached. You cannot create a new user.'
      );
      expect(create).not.toHaveBeenCalled();
    });

    test('checks the seats before any plugin step', async () => {
      const validate = vi.fn();
      const formExtensions = formExtensionsService({ strapi: { log: { error: vi.fn() } } as any });
      formExtensions.unstable_addInputParams('user', { spaces: { validate } });

      global.strapi = {
        EE: true,
        ee: { seats: 1, features: { isEnabled: () => false } },
        admin: {
          services: {
            'form-extensions': formExtensions,
            user: { getCurrentActiveUserCount: vi.fn(() => Promise.resolve(1)) },
          },
        },
      } as any;

      const ctx = {
        state: {},
        request: { body: { firstname: 'Ana', email: 'ana@example.com', roles: [1] } },
      } as any;

      await expect(userController.create(ctx)).rejects.toThrowError(
        'Your license user limit is reached. You cannot create a new user.'
      );
      expect(validate).not.toHaveBeenCalled();
    });

    test('deletes the created user when a plugin afterSave fails', async () => {
      const deleteById = vi.fn();
      const formExtensions = formExtensionsService({ strapi: { log: { error: vi.fn() } } as any });
      formExtensions.unstable_addInputParams('user', {
        spaces: {
          afterSave() {
            throw new Error('Space roles not saved');
          },
        },
      });

      global.strapi = {
        EE: true,
        ee: { seats: 5, features: { isEnabled: () => false } },
        admin: {
          services: {
            'form-extensions': formExtensions,
            user: {
              exists: vi.fn(() => Promise.resolve(false)),
              create: vi.fn(() => Promise.resolve({ id: 9 })),
              deleteById,
              getCurrentActiveUserCount: vi.fn(() => Promise.resolve(1)),
            },
            mfa: { isEnabled: () => false },
          },
        },
      } as any;

      const ctx = {
        state: {},
        request: { body: { firstname: 'Ana', email: 'ana@example.com', roles: [1] } },
      } as any;

      await expect(userController.create(ctx)).rejects.toThrowError(
        'the afterSave step of "spaces" failed after core saved entity 9, which core deleted'
      );
      expect(deleteById).toHaveBeenCalledWith(9);
    });

    describe('with two-factor authentication on', () => {
      const setup = ({ adminToken = false, stepUp = true } = {}) => {
        const create = vi.fn(() => Promise.resolve({ id: 9, registrationToken: 'token' }));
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
        const created = vi.fn();

        global.strapi = {
          EE: true,
          ee: { seats: 5, features: { isEnabled: () => false } },
          admin: {
            services: {
              'form-extensions': formExtensionsService({
                strapi: { log: { error: vi.fn() } } as any,
              }),
              user: {
                exists: vi.fn(() => Promise.resolve(false)),
                create,
                sanitizeUser: vi.fn((user) => user),
                getCurrentActiveUserCount: vi.fn(() => Promise.resolve(1)),
              },
              mfa: {
                isEnabled: () => true,
                isEnrolled: vi.fn(() => Promise.resolve(true)),
                consumeStepUp,
              },
            },
          },
        } as any;

        const ctx = {
          state: {
            user: { id: 1, password: 'hash' },
            ...(adminToken ? { auth: { strategy: { name: 'admin-token' }, credentials: {} } } : {}),
          },
          request: { body: { firstname: 'Ana', email: 'ana@example.com', roles: [1] } },
          forbidden,
          created,
        } as any;

        return { ctx, create, consumeStepUp, forbidden, created };
      };

      test('an enrolled admin spends a users.create step-up before the user is saved', async () => {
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

      test('an admin API token is refused and spends nothing', async () => {
        const { ctx, create, consumeStepUp, forbidden } = setup({ adminToken: true });

        await userController.create(ctx);

        expect(forbidden).toHaveBeenCalledWith('An API token cannot create a user');
        expect(consumeStepUp).not.toHaveBeenCalled();
        expect(create).not.toHaveBeenCalled();
      });
    });
  });

  describe('update', () => {
    test('answers 404 for a missing user when no seat is left', async () => {
      const exists = vi.fn(() => Promise.resolve(false));
      const updateById = vi.fn();
      const notFound = vi.fn();

      global.strapi = {
        EE: true,
        ee: { seats: 1 },
        admin: {
          services: {
            user: {
              exists,
              updateById,
              getCurrentActiveUserCount: vi.fn(() => Promise.resolve(1)),
            },
          },
        },
      } as any;

      const ctx = {
        params: { id: 404 },
        request: { body: { isActive: true } },
        state: {},
        notFound,
      } as any;

      await userController.update(ctx);

      expect(exists).toHaveBeenCalledWith({ id: 404 });
      expect(updateById).not.toHaveBeenCalled();
      expect(notFound).toHaveBeenCalledWith('User does not exist');
    });

    test('answers 404 when the user is deleted during the update, without afterSave', async () => {
      const afterSave = vi.fn();
      const notFound = vi.fn();
      const formExtensions = formExtensionsService({ strapi: { log: { error: vi.fn() } } as any });
      formExtensions.unstable_addInputParams('user', { spaces: { afterSave } });

      global.strapi = {
        EE: true,
        ee: { seats: 5 },
        admin: {
          services: {
            'form-extensions': formExtensions,
            user: {
              exists: vi.fn(() => Promise.resolve(true)),
              findOne: vi.fn(() => Promise.resolve({ id: 2, isActive: true })),
              // Another request deleted the user after the existence check
              updateById: vi.fn(() => Promise.resolve(null)),
              getCurrentActiveUserCount: vi.fn(() => Promise.resolve(1)),
            },
          },
        },
      } as any;

      const ctx = {
        params: { id: 2 },
        state: {},
        request: { body: { firstname: 'Ana' } },
        notFound,
      } as any;

      await userController.update(ctx);

      expect(notFound).toHaveBeenCalledWith('User does not exist');
      expect(afterSave).not.toHaveBeenCalled();
    });

    test('still refuses to activate an existing user when no seat is left', async () => {
      const updateById = vi.fn();

      global.strapi = {
        EE: true,
        ee: { seats: 1 },
        admin: {
          services: {
            user: {
              exists: vi.fn(() => Promise.resolve(true)),
              findOne: vi.fn(() => Promise.resolve({ id: 2, isActive: false })),
              updateById,
              getCurrentActiveUserCount: vi.fn(() => Promise.resolve(1)),
            },
          },
        },
      } as any;

      const ctx = { params: { id: 2 }, state: {}, request: { body: { isActive: true } } } as any;

      await expect(userController.update(ctx)).rejects.toThrowError(
        'Your license user limit is reached. You cannot activate this user.'
      );
      expect(updateById).not.toHaveBeenCalled();
    });

    test('checks the seats on the user as it is after the plugin steps', async () => {
      const stored = { id: 2, isActive: true };
      const updateById = vi.fn();
      const formExtensions = formExtensionsService({ strapi: { log: { error: vi.fn() } } as any });
      formExtensions.unstable_addInputParams('user', {
        spaces: {
          // Another request deactivates the user while a plugin step waits
          beforeSave({ data }) {
            stored.isActive = false;

            return data;
          },
        },
      });

      global.strapi = {
        EE: true,
        ee: { seats: 1 },
        admin: {
          services: {
            'form-extensions': formExtensions,
            user: {
              exists: vi.fn(() => Promise.resolve(true)),
              findOne: vi.fn(() => Promise.resolve({ ...stored })),
              updateById,
              getCurrentActiveUserCount: vi.fn(() => Promise.resolve(1)),
            },
          },
        },
      } as any;

      const ctx = { params: { id: 2 }, state: {}, request: { body: { isActive: true } } } as any;

      await expect(userController.update(ctx)).rejects.toThrowError(
        'Your license user limit is reached. You cannot activate this user.'
      );
      expect(updateById).not.toHaveBeenCalled();
    });

    test("asks for the acting admin's password to change another user's email", async () => {
      const updateById = vi.fn();
      const badRequest = vi.fn();

      global.strapi = {
        EE: true,
        ee: { seats: 5 },
        admin: {
          services: {
            user: {
              exists: vi.fn(() => Promise.resolve(true)),
              findOne: vi.fn(() =>
                Promise.resolve({ id: 2, email: 'ana@example.com', isActive: true, roles: [] })
              ),
              updateById,
              getCurrentActiveUserCount: vi.fn(() => Promise.resolve(1)),
            },
          },
        },
      } as any;

      const ctx = {
        params: { id: 2 },
        state: { user: { id: 1, password: 'actor-hash', roles: [] } },
        request: { body: { email: 'new@example.com' } },
        badRequest,
      } as any;

      await userController.update(ctx);

      expect(badRequest).toHaveBeenCalledWith('ValidationError', {
        currentPassword: ["Your current password is required to change a user's email or password"],
      });
      expect(updateById).not.toHaveBeenCalled();
    });

    test("refuses an admin token changing a user's password", async () => {
      const updateById = vi.fn();
      const forbidden = vi.fn();

      global.strapi = {
        EE: true,
        ee: { seats: 5 },
        admin: {
          services: {
            user: {
              exists: vi.fn(() => Promise.resolve(true)),
              findOne: vi.fn(() =>
                Promise.resolve({ id: 2, email: 'ana@example.com', isActive: true, roles: [] })
              ),
              updateById,
              getCurrentActiveUserCount: vi.fn(() => Promise.resolve(1)),
            },
          },
        },
      } as any;

      const ctx = {
        params: { id: 2 },
        state: {
          user: { id: 1, password: 'actor-hash', roles: [] },
          auth: { strategy: { name: 'admin-token' }, credentials: { id: 5 } },
        },
        request: { body: { password: 'NewPassword1', currentPassword: 'right' } },
        forbidden,
      } as any;

      await userController.update(ctx);

      expect(forbidden).toHaveBeenCalled();
      expect(updateById).not.toHaveBeenCalled();
    });

    describe('with two-factor authentication on and an enrolled acting admin', () => {
      const actor = { id: 1, email: 'actor@example.com', password: 'actor-hash', roles: [] };
      const other = { id: 2, email: 'ana@example.com', isActive: true, roles: [] };

      const setup = ({ stored, stepUp }: { stored: object; stepUp: boolean }) => {
        const updateById = vi.fn((id, data) => Promise.resolve({ ...stored, ...data, id }));
        const consumeStepUp = vi.fn(() =>
          stepUp
            ? Promise.resolve()
            : Promise.reject(
                new errors.ValidationError('This action needs a step-up re-authentication', {
                  code: 'MFA_REAUTH_REQUIRED',
                })
              )
        );

        global.strapi = {
          EE: true,
          ee: { seats: 5 },
          admin: {
            services: {
              user: {
                exists: vi.fn(({ id }) => Promise.resolve(typeof id !== 'object')),
                findOne: vi.fn(() => Promise.resolve(stored)),
                updateById,
                sanitizeUser: vi.fn(({ password: _p, ...rest }) => rest),
                getCurrentActiveUserCount: vi.fn(() => Promise.resolve(1)),
              },
              auth: { validatePassword: vi.fn(() => Promise.resolve(true)) },
              mfa: {
                isEnabled: () => true,
                isEnrolled: vi.fn(() => Promise.resolve(true)),
                consumeStepUp,
              },
            },
          },
          plugins: { email: { services: { email: { sendTemplatedEmail: vi.fn() } } } },
          config: { get: vi.fn() },
          log: { error: vi.fn() },
        } as any;

        return { updateById, consumeStepUp };
      };

      const ctxFor = (id: number) =>
        ({
          params: { id },
          state: { user: actor },
          request: { body: { password: 'NewPassword1', currentPassword: 'right' } },
          badRequest: vi.fn(),
          forbidden: vi.fn(),
          notFound: vi.fn(),
        }) as any;

      test.each([
        ['another user', other, other.id],
        ['themselves', actor, actor.id],
      ])('refuses a password change of %s without a step-up', async (_, stored, id) => {
        const { updateById, consumeStepUp } = setup({ stored, stepUp: false });

        await expect(userController.update(ctxFor(id))).rejects.toMatchObject({
          details: { code: 'MFA_REAUTH_REQUIRED' },
        });
        expect(consumeStepUp).toHaveBeenCalledWith(expect.anything(), 'users.credentials', {
          subjectId: id,
        });
        expect(updateById).not.toHaveBeenCalled();
      });

      test.each([
        ['another user', other, other.id],
        ['themselves', actor, actor.id],
      ])(
        'applies a password change of %s with the password and a step-up',
        async (_, stored, id) => {
          const { updateById } = setup({ stored, stepUp: true });

          await userController.update(ctxFor(id));

          expect(updateById).toHaveBeenCalledWith(id, { password: 'NewPassword1' });
        }
      );

      const rolesCtx = (state: object = { user: actor }) =>
        ({
          params: { id: other.id },
          state,
          request: { body: { roles: [3], currentPassword: 'right' } },
          badRequest: vi.fn(),
          forbidden: vi.fn(),
          notFound: vi.fn(),
        }) as any;

      test('refuses a role change without a step-up naming the user', async () => {
        const { updateById, consumeStepUp } = setup({ stored: other, stepUp: false });

        await expect(userController.update(rolesCtx())).rejects.toMatchObject({
          details: { code: 'MFA_REAUTH_REQUIRED' },
        });
        expect(consumeStepUp).toHaveBeenCalledWith(expect.anything(), 'users.credentials', {
          subjectId: other.id,
        });
        expect(updateById).not.toHaveBeenCalled();
      });

      test('applies a role change with the password and a step-up', async () => {
        const { updateById } = setup({ stored: other, stepUp: true });

        await userController.update(rolesCtx());

        expect(updateById).toHaveBeenCalledWith(other.id, { roles: [3] });
      });

      test('refuses a role change to an admin API token', async () => {
        const { updateById } = setup({ stored: other, stepUp: true });
        const ctx = rolesCtx({
          user: actor,
          auth: { strategy: { name: 'admin-token' }, credentials: { id: 5 } },
        });

        await userController.update(ctx);

        expect(ctx.forbidden).toHaveBeenCalled();
        expect(updateById).not.toHaveBeenCalled();
      });
    });
  });
});
