import { describe, test, expect, vi } from 'vitest';
import _ from 'lodash';
import { errors, emitAudit } from '@strapi/utils';
import authService from '../auth';

vi.mock('@strapi/utils', async () => ({
  ...(await vi.importActual<typeof import('@strapi/utils')>('@strapi/utils')),
  emitAudit: vi.fn(),
}));

const { validatePassword, hashPassword, checkCredentials, forgotPassword, resetPassword } =
  authService;

describe('Auth', () => {
  describe('checkCredentials', () => {
    test('Fails on not found user, without leaking not found info', async () => {
      const findOne = vi.fn(() => Promise.resolve());

      global.strapi = {
        db: {
          query() {
            return { findOne };
          },
        },
      } as any;

      const input = { email: 'test@strapi.io', password: 'pcw123' };
      const res = await checkCredentials(input);

      expect(findOne).toHaveBeenCalledWith({ where: { email: input.email } });
      expect(res).toEqual([null, false, { message: 'Invalid credentials' }]);
    });

    test('Fails when password is invalid, without leaking specific info', async () => {
      const user = {
        id: 1,
        firstname: '',
        lastname: '',
        email: 'test@strapi.io',
        password: await hashPassword('test-password'),
      };

      const findOne = vi.fn(() => Promise.resolve(user));

      global.strapi = {
        db: {
          query() {
            return { findOne };
          },
        },
      } as any;

      const input = { email: 'test@strapi.io', password: 'wrong-password' };
      const res = await checkCredentials(input);

      expect(findOne).toHaveBeenCalledWith({ where: { email: input.email } });
      expect(res).toEqual([null, false, { message: 'Invalid credentials' }]);
    });

    test.each([false, null, 1, 0])('Fails when user is not active (%s)', async (isActive) => {
      const user = {
        id: 1,
        firstname: '',
        lastname: '',
        email: 'test@strapi.io',
        isActive,
        password: await hashPassword('test-password'),
      };

      const findOne = vi.fn(() => Promise.resolve(user));

      global.strapi = {
        db: {
          query() {
            return { findOne };
          },
        },
      } as any;

      const input = { email: 'test@strapi.io', password: 'test-password' };
      const res = await checkCredentials(input);

      expect(findOne).toHaveBeenCalledWith({ where: { email: input.email } });
      expect(res).toEqual([null, false, { message: 'User not active' }]);
    });

    test('Returns user when all checks pass', async () => {
      const user = {
        id: 1,
        firstname: '',
        lastname: '',
        email: 'test@strapi.io',
        isActive: true,
        password: await hashPassword('test-password'),
      };

      const findOne = vi.fn(() => Promise.resolve(user));

      global.strapi = {
        db: {
          query() {
            return { findOne };
          },
        },
      } as any;

      const input = { email: 'test@strapi.io', password: 'test-password' };
      const res = await checkCredentials(input);

      expect(findOne).toHaveBeenCalledWith({ where: { email: input.email } });
      expect(res).toEqual([null, user]);
    });
  });

  describe('validatePassword', () => {
    test('Compares password with hash (matching passwords)', async () => {
      const password = 'pcw123';
      const hash = await hashPassword(password);

      const isValid = await validatePassword(password, hash);
      expect(isValid).toBe(true);
    });

    test('Compares password with hash (not matching passwords)', async () => {
      const password = 'pcw123';
      const password2 = 'pcs1234';
      const hash = await hashPassword(password2);

      const isValid = await validatePassword(password, hash);
      expect(isValid).toBe(false);
    });
  });

  describe('forgotPassword', () => {
    test('Only run the process for active users', async () => {
      const findOne = vi.fn(() => Promise.resolve());

      global.strapi = {
        db: {
          query() {
            return { findOne };
          },
        },
      } as any;

      const input = { email: 'test@strapi.io' };
      await forgotPassword(input);

      expect(findOne).toHaveBeenCalledWith({ where: { email: input.email, isActive: true } });
    });

    test('Will return silently in case the user is not found', async () => {
      const findOne = vi.fn(() => Promise.resolve());
      const send = vi.fn(() => Promise.resolve());

      global.strapi = {
        db: {
          query() {
            return { findOne };
          },
        },
        plugins: {
          email: {
            services: {
              email: { send },
            },
          },
        },
      } as any;

      const input = { email: 'test@strapi.io' };
      await forgotPassword(input);

      expect(findOne).toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
    });

    test('Will assign a new reset token', async () => {
      const user = {
        id: 1,
        email: 'test@strapi.io',
      };
      const resetPasswordToken = '123';

      const findOne = vi.fn(() => Promise.resolve(user));
      const send = vi.fn(() => Promise.resolve());
      const updateById = vi.fn((_id, attributes) => Promise.resolve({ ...user, ...attributes }));
      const createToken = vi.fn(() => resetPasswordToken);

      const config = {
        server: {
          host: '0.0.0.0',
        },
        admin: { url: '/admin' },
      };

      global.strapi = {
        config: {
          ...config,
          get(path: any, def: any) {
            return _.get(path, def);
          },
        },
        db: {
          query() {
            return { findOne };
          },
        },
        admin: { services: { user: { updateById }, token: { createToken } } },
        plugins: { email: { services: { email: { send, sendTemplatedEmail: send } } } },
      } as any;

      const input = { email: user.email };
      await forgotPassword(input);

      expect(findOne).toHaveBeenCalled();
      expect(createToken).toHaveBeenCalled();
      expect(updateById).toHaveBeenCalledWith(user.id, {
        resetPasswordToken,
        resetPasswordTokenExpiresAt: expect.any(Date),
      });
    });

    test('Records the reset request in the audit log, without the token', async () => {
      const user = { id: 1, email: 'test@strapi.io' };
      const resetPasswordToken = 'secret-token';

      const updateById = vi.fn((_id, attributes) => Promise.resolve({ ...user, ...attributes }));

      global.strapi = {
        config: { get: (_key: string, defaultValue: unknown) => defaultValue },
        db: { query: () => ({ findOne: vi.fn(() => Promise.resolve(user)) }) },
        admin: {
          services: {
            user: { updateById },
            token: { createToken: vi.fn(() => resetPasswordToken) },
          },
        },
        plugins: {
          email: { services: { email: { sendTemplatedEmail: vi.fn(() => Promise.resolve()) } } },
        },
      } as any;
      vi.mocked(emitAudit).mockClear();

      await forgotPassword({ email: user.email });

      expect(emitAudit).toHaveBeenCalledWith(
        { strapi: global.strapi },
        'admin-user.password-reset.create',
        { userId: 1, email: 'test@strapi.io', expiresAt: expect.any(Date) }
      );
      expect(JSON.stringify(vi.mocked(emitAudit).mock.calls)).not.toContain(resetPasswordToken);
    });

    test('Records nothing and does not throw when the account vanished before the write', async () => {
      const user = { id: 1, email: 'test@strapi.io' };

      global.strapi = {
        config: { get: (_key: string, defaultValue: unknown) => defaultValue },
        db: { query: () => ({ findOne: vi.fn(() => Promise.resolve(user)) }) },
        admin: {
          services: {
            user: { updateById: vi.fn(() => Promise.resolve(null)) },
            token: { createToken: vi.fn(() => 'token') },
          },
        },
        plugins: {
          email: { services: { email: { sendTemplatedEmail: vi.fn(() => Promise.resolve()) } } },
        },
      } as any;
      vi.mocked(emitAudit).mockClear();

      await expect(forgotPassword({ email: user.email })).resolves.toBeUndefined();

      expect(emitAudit).not.toHaveBeenCalled();
    });

    test('Will call the send service', async () => {
      const user = {
        id: 1,
        email: 'test@strapi.io',
      };
      const resetPasswordToken = '123';

      const findOne = vi.fn(() => Promise.resolve(user));
      const send = vi.fn(() => Promise.resolve());
      const sendTemplatedEmail = vi.fn(() => Promise.resolve());
      const updateById = vi.fn((_id, attributes) => Promise.resolve({ ...user, ...attributes }));
      const createToken = vi.fn(() => resetPasswordToken);

      const config = {
        server: {
          host: '0.0.0.0',
          admin: { url: '/admin', forgotPassword: { emailTemplate: {} } },
        },
      };

      global.strapi = {
        config: {
          ...config,
          get(path: any, def: any) {
            return _.get(path, def);
          },
        },
        db: {
          query() {
            return { findOne };
          },
        },
        admin: {
          services: {
            user: { updateById },
            token: { createToken },
          },
        },
        plugins: { email: { services: { email: { send, sendTemplatedEmail } } } },
      } as any;

      const input = { email: user.email };
      await forgotPassword(input);

      expect(findOne).toHaveBeenCalled();
      expect(createToken).toHaveBeenCalled();
      expect(sendTemplatedEmail).toHaveBeenCalled();
    });
  });

  describe('resetPassword', () => {
    test('Check user is active', async () => {
      const resetPasswordToken = '123';
      const findOne = vi.fn(() => Promise.resolve());

      global.strapi = {
        db: {
          query() {
            return { findOne };
          },
        },
      } as any;

      expect.assertions(2);

      try {
        await resetPassword({ resetPasswordToken, password: 'Test1234' });
      } catch (e) {
        expect(e instanceof errors.ApplicationError).toBe(true);
      }

      expect(findOne).toHaveBeenCalledWith({ where: { resetPasswordToken, isActive: true } });
    });

    test('Fails if user is not found', async () => {
      const resetPasswordToken = '123';
      const findOne = vi.fn(() => Promise.resolve());

      global.strapi = {
        db: {
          query() {
            return { findOne };
          },
        },
      } as any;

      expect.assertions(1);

      try {
        await resetPassword({ resetPasswordToken, password: 'Test1234' });
      } catch (e) {
        expect(e instanceof errors.ApplicationError).toBe(true);
      }
    });

    test('Fails if reset token has expired (#25711)', async () => {
      const resetPasswordToken = '123';
      const user = {
        id: 1,
        // Expired one minute ago
        resetPasswordTokenExpiresAt: new Date(Date.now() - 60 * 1000).toISOString(),
      };

      const findOne = vi.fn(() => Promise.resolve(user));
      const updateById = vi.fn(() => Promise.resolve());

      global.strapi = {
        db: {
          query() {
            return { findOne };
          },
        },
        admin: { services: { user: { updateById } } },
        config: { get: (_key: string, defaultValue: unknown) => defaultValue },
      } as any;

      expect.assertions(1);

      try {
        await resetPassword({ resetPasswordToken, password: 'Test1234' });
      } catch (e) {
        expect(e instanceof errors.ApplicationError).toBe(true);
      }
    });

    test('Fails and clears the token for a legacy token with no expiry (#25711)', async () => {
      const resetPasswordToken = '123';
      // A token issued before expiry was introduced: set, but with no expiry.
      const user = {
        id: 1,
        resetPasswordToken,
      };

      const findOne = vi.fn(() => Promise.resolve(user));
      const updateById = vi.fn(() => Promise.resolve());

      global.strapi = {
        db: {
          query() {
            return { findOne };
          },
        },
        admin: { services: { user: { updateById } } },
        config: { get: (_key: string, defaultValue: unknown) => defaultValue },
      } as any;

      expect.assertions(2);

      try {
        await resetPassword({ resetPasswordToken, password: 'Test1234' });
      } catch (e) {
        expect(e instanceof errors.ApplicationError).toBe(true);
      }

      // The stale token must be cleared so it can no longer be retried.
      expect(updateById).toHaveBeenCalledWith(user.id, {
        resetPasswordToken: null,
        resetPasswordTokenExpiresAt: null,
      });
    });

    test('Fails without an audit entry if the user is deleted before the update', async () => {
      const user = {
        id: 1,
        // Valid for another hour
        resetPasswordTokenExpiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      };

      global.strapi = {
        db: { query: () => ({ findOne: vi.fn(() => Promise.resolve(user)) }) },
        admin: {
          services: {
            user: { updateById: vi.fn(() => Promise.resolve(null)) },
            mfa: { isEnabled: () => false, isEnrolled: vi.fn() },
          },
        },
        config: { get: (_key: string, defaultValue: unknown) => defaultValue },
      } as any;
      vi.mocked(emitAudit).mockClear();

      await expect(
        resetPassword({ resetPasswordToken: '123', password: 'Test1234' })
      ).rejects.toBeInstanceOf(errors.ApplicationError);
      expect(emitAudit).not.toHaveBeenCalled();
    });

    test('Changes password and clear reset token', async () => {
      const resetPasswordToken = '123';
      const user = {
        id: 1,
        // Valid for another hour
        resetPasswordTokenExpiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      };

      const findOne = vi.fn(() => Promise.resolve(user));
      const updateById = vi.fn(() =>
        Promise.resolve({ id: 1, email: 'test@strapi.io', password: 'hash' })
      );

      global.strapi = {
        db: {
          query() {
            return { findOne };
          },
        },
        admin: {
          services: {
            user: { updateById },
            mfa: { isEnabled: () => false, isEnrolled: vi.fn() },
          },
        },
        config: { get: (_key: string, defaultValue: unknown) => defaultValue },
      } as any;
      vi.mocked(emitAudit).mockClear();

      const input = { resetPasswordToken, password: 'Test1234' };
      // The develop signature: the updated user, not a staged-reset result
      await expect(resetPassword(input)).resolves.toEqual({
        id: 1,
        email: 'test@strapi.io',
        password: 'hash',
      });

      expect(updateById).toHaveBeenCalledWith(user.id, {
        password: input.password,
        resetPasswordToken: null,
        resetPasswordTokenExpiresAt: null,
      });
      expect(emitAudit).toHaveBeenCalledWith(
        { strapi: global.strapi },
        'admin-user.password-reset.confirm',
        { userId: 1, email: 'test@strapi.io' }
      );
    });

    test('stages the password of an enrolled account instead of committing it', async () => {
      // Someone holding only the mailbox must not be able to change the password of an account
      // whose second factor they do not have: it commits at /login/mfa, after the factor.
      const user = {
        id: 1,
        resetPasswordTokenExpiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      };
      const updateById = vi.fn(() => Promise.resolve({ id: 1, email: 'test@strapi.io' }));
      global.strapi = {
        db: { query: () => ({ findOne: vi.fn(() => Promise.resolve(user)) }) },
        admin: {
          services: {
            user: { updateById },
            mfa: {
              isEnabled: () => true,
              isEnrolled: vi.fn(() => Promise.resolve(true)),
              isAccountThrottled: vi.fn(() => Promise.resolve(false)),
            },
          },
        },
        config: { get: (_key: string, defaultValue: unknown) => defaultValue },
      } as any;
      vi.mocked(emitAudit).mockClear();

      const result = await authService.resetPasswordWithMfa({
        resetPasswordToken: '123',
        password: 'Test1234',
      });

      expect(result.pendingPasswordHash).toMatch(/^\$2[aby]\$/);
      // The link is spent, but the password column is not touched.
      expect(updateById).toHaveBeenCalledWith(user.id, {
        resetPasswordToken: null,
        resetPasswordTokenExpiresAt: null,
      });
      expect(emitAudit).not.toHaveBeenCalled();
    });

    test('leaves the reset link usable when the second-factor challenge is throttled', async () => {
      // The challenge the controller issues next would answer 429; spending the token first left
      // the holder with a dead link and an unchanged password.
      const user = {
        id: 1,
        resetPasswordTokenExpiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      };
      const updateById = vi.fn(() => Promise.resolve({ id: 1, email: 'test@strapi.io' }));
      global.strapi = {
        db: { query: () => ({ findOne: vi.fn(() => Promise.resolve(user)) }) },
        admin: {
          services: {
            user: { updateById },
            mfa: {
              isEnabled: () => true,
              isEnrolled: vi.fn(() => Promise.resolve(true)),
              isAccountThrottled: vi.fn(() => Promise.resolve(true)),
            },
          },
        },
        config: { get: (_key: string, defaultValue: unknown) => defaultValue },
      } as any;

      await expect(
        authService.resetPasswordWithMfa({ resetPasswordToken: '123', password: 'Test1234' })
      ).rejects.toBeInstanceOf(errors.RateLimitError);
      expect(updateById).not.toHaveBeenCalled();
    });

    test('resetPasswordWithMfa commits the password of an account with no second factor', async () => {
      const user = {
        id: 1,
        resetPasswordTokenExpiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      };
      const updated = { id: 1, email: 'test@strapi.io' };
      const updateById = vi.fn(() => Promise.resolve(updated));
      global.strapi = {
        db: { query: () => ({ findOne: vi.fn(() => Promise.resolve(user)) }) },
        admin: {
          services: {
            user: { updateById },
            mfa: { isEnabled: () => false, isEnrolled: vi.fn() },
          },
        },
        config: { get: (_key: string, defaultValue: unknown) => defaultValue },
      } as any;

      await expect(
        authService.resetPasswordWithMfa({ resetPasswordToken: '123', password: 'Test1234' })
      ).resolves.toEqual({ user: updated, pendingPasswordHash: null });
      expect(updateById).toHaveBeenCalledWith(user.id, {
        password: 'Test1234',
        resetPasswordToken: null,
        resetPasswordTokenExpiresAt: null,
      });
    });

    test('resetPassword refuses an account with a second factor and leaves the link and password alone', async () => {
      // The 2FA-unaware path must never set the password of an enrolled account from the link alone
      const user = {
        id: 1,
        resetPasswordTokenExpiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      };
      const updateById = vi.fn();
      global.strapi = {
        db: { query: () => ({ findOne: vi.fn(() => Promise.resolve(user)) }) },
        admin: {
          services: {
            user: { updateById },
            mfa: { isEnabled: () => true, isEnrolled: vi.fn(() => Promise.resolve(true)) },
          },
        },
        config: { get: (_key: string, defaultValue: unknown) => defaultValue },
      } as any;

      await expect(
        resetPassword({ resetPasswordToken: '123', password: 'Test1234' })
      ).rejects.toBeInstanceOf(errors.ApplicationError);
      expect(updateById).not.toHaveBeenCalled();
    });

    test('commitStagedPasswordReset writes the hash, ends every session and audits the reset', async () => {
      const setPasswordHash = vi.fn(() => Promise.resolve({ id: 1, email: 'test@strapi.io' }));
      const invalidateRefreshToken = vi.fn(() => Promise.resolve());
      global.strapi = {
        admin: { services: { user: { setPasswordHash } } },
        sessionManager: Object.assign(() => ({ invalidateRefreshToken }), {
          hasOrigin: () => true,
        }),
      } as any;
      vi.mocked(emitAudit).mockClear();

      await authService.commitStagedPasswordReset(1, '$2a$10$hash');

      expect(setPasswordHash).toHaveBeenCalledWith(1, '$2a$10$hash');
      expect(invalidateRefreshToken).toHaveBeenCalledWith('1');
      expect(emitAudit).toHaveBeenCalledWith(
        { strapi: global.strapi },
        'admin-user.password-reset.confirm',
        { userId: 1, email: 'test@strapi.io' }
      );
    });

    test('Records nothing in the audit log when the token is invalid', async () => {
      global.strapi = {
        db: { query: () => ({ findOne: vi.fn(() => Promise.resolve(undefined)) }) },
      } as any;
      vi.mocked(emitAudit).mockClear();

      await expect(
        resetPassword({ resetPasswordToken: 'nope', password: 'Test1234' })
      ).rejects.toThrow();

      expect(emitAudit).not.toHaveBeenCalled();
    });
  });
});
