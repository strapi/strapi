import { describe, test, expect, vi } from 'vitest';
import type { Context } from 'koa';

import formExtensionsService from '../../../../../server/src/services/form-extensions';
import userController from '../user';

/**
 * EE user controller: with a licensed seat count, creating a user or activating an inactive one is
 * refused once the active users fill every seat.
 */

const setup = ({ seats, activeUsers }: { seats: number | null; activeUsers: number }) => {
  const userService = {
    getCurrentActiveUserCount: vi.fn(async () => activeUsers),
    exists: vi.fn(async () => true),
    findOne: vi.fn(async (id: number) => ({ id, isActive: false })),
    updateById: vi.fn(async (id: number, data: object) => ({ id, ...data, password: 'hash' })),
    sanitizeUser: vi.fn(({ password: _, ...user }: { password?: string }) => user),
    create: vi.fn(),
  };

  global.strapi = {
    EE: true,
    ee: { seats, features: { isEnabled: () => false } },
    admin: { services: { user: userService } },
  } as any;

  return { userService };
};

const createCtx = ({ params = {}, body = {} }: { params?: object; body?: object }) =>
  ({ params, state: {}, request: { body }, notFound: vi.fn() }) as unknown as Context;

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

    test('activates an inactive user while a seat is available', async () => {
      const { userService } = setup({ seats: 2, activeUsers: 1 });
      const ctx = createCtx({ params: { id: '3' }, body: { isActive: true } });

      await userController.update(ctx);

      expect(userService.findOne).toHaveBeenCalledWith(3, null);
      expect(userService.updateById).toHaveBeenCalledWith(3, { isActive: true });
      expect(ctx.body).toEqual({ data: { id: 3, isActive: true } });
    });

    test('activates an inactive user without a licensed seat count', async () => {
      const { userService } = setup({ seats: null, activeUsers: 10 });

      await userController.update(createCtx({ params: { id: '3' }, body: { isActive: true } }));

      expect(userService.getCurrentActiveUserCount).not.toHaveBeenCalled();
      expect(userService.updateById).toHaveBeenCalled();
    });
  });
});
