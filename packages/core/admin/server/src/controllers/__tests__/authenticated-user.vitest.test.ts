import { errors } from '@strapi/utils';
import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';

/**
 * Validation is mocked so this suite does not pull in `validation/user` → `@strapi/utils`
 * (which resolves to built `dist/`). Validation behavior is covered separately in
 * `validation/__tests__/user.test.ts`.
 */
import createContext from 'unit-test-utils/create-context';
import { validateProfileUpdateInput } from '../../validation/user';
import authenticatedUserController from '../authenticated-user';

vi.mock('../../validation/user', async () => ({
  validateProfileUpdateInput: vi.fn(),
}));

const mockValidateProfileUpdateInput = vi.mocked(validateProfileUpdateInput);

const setStrapi = (value: object) => {
  (globalThis as any).strapi = value;
};

describe('Authenticated User Controller', () => {
  beforeEach(() => {
    mockValidateProfileUpdateInput.mockImplementation(
      async (input: unknown) => ({ ...(input as object) }) as any
    );
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe('getMe', () => {
    test('Returns sanitized user from ctx.state.user', async () => {
      const sanitized = { id: 1, email: 'sanitized@example.com' };
      const sanitizeUser = vi.fn(() => sanitized);
      const user = { id: 1, email: 'raw@example.com' };

      setStrapi({
        admin: {
          services: {
            user: { sanitizeUser },
          },
        },
      });

      const ctx = createContext({}, { state: { user } }) as any;

      await authenticatedUserController.getMe(ctx);

      expect(sanitizeUser).toHaveBeenCalledWith(user);
      expect(ctx.body).toStrictEqual({ data: { ...sanitized, hasLocalPassword: false } });
    });
  });

  describe('getOwnPermissions', () => {
    test('Maps findUserPermissions through sanitizePermission', async () => {
      const rawPermissions = [{ action: 'read' as const, subject: 'article' }];
      const findUserPermissions = vi.fn(() => Promise.resolve(rawPermissions));
      const sanitizePermission = vi.fn((p: unknown) => ({ ...(p as object), sanitized: true }));

      setStrapi({
        admin: {
          services: {
            permission: { findUserPermissions, sanitizePermission },
          },
        },
      });

      const user = { id: 7, email: 'u@example.com' };
      const ctx = createContext({}, { state: { user } }) as any;

      await authenticatedUserController.getOwnPermissions(ctx);

      expect(findUserPermissions).toHaveBeenCalledWith(user);
      expect(sanitizePermission).toHaveBeenCalledTimes(1);
      expect(ctx.body.data).toEqual([{ action: 'read', subject: 'article', sanitized: true }]);
    });
  });

  describe('updateMe', () => {
    const currentUser = { id: 42, email: 'kept@example.com', password: 'stored-hash' };

    test('Returns validation error when email is already used by another admin', async () => {
      const exists = vi.fn(() => Promise.resolve(true));
      const updateById = vi.fn();
      const sanitizeUser = vi.fn((user) => user);
      const badRequest = vi.fn();
      const body = { email: 'taken@example.com', firstname: 'Kai', currentPassword: 'pw' };

      setStrapi({
        admin: {
          services: {
            user: { exists, updateById, sanitizeUser },
            auth: { validatePassword: vi.fn(() => Promise.resolve(true)) },
            mfa: { isEnabled: () => false },
          },
        },
      });

      const ctx = createContext({ body }, { badRequest, state: { user: currentUser } }) as any;

      await authenticatedUserController.updateMe(ctx);

      expect(exists).toHaveBeenCalledWith({
        id: { $ne: currentUser.id },
        email: body.email,
      });
      expect(updateById).not.toHaveBeenCalled();
      expect(badRequest).toHaveBeenCalledWith('ValidationError', {
        email: ['Email already taken'],
      });
    });

    test('Lowercases email before validation, uniqueness check, and persistence', async () => {
      const exists = vi.fn(() => Promise.resolve(false));
      const updatedUser = {
        id: currentUser.id,
        email: 'kept@example.com',
        firstname: 'Kai',
      };
      const updateById = vi.fn(() => Promise.resolve(updatedUser));
      const sanitizeUser = vi.fn((u) => u);
      const body = { email: 'KEPT@EXAMPLE.COM', firstname: 'Kai' };

      setStrapi({
        admin: {
          services: {
            user: { exists, updateById, sanitizeUser },
            auth: { validatePassword: vi.fn(() => Promise.resolve(true)) },
            mfa: { isEnabled: () => false },
          },
        },
      });

      const ctx = createContext({ body }, { state: { user: currentUser } }) as any;

      await authenticatedUserController.updateMe(ctx);

      expect(mockValidateProfileUpdateInput).toHaveBeenCalledWith({
        email: 'kept@example.com',
        firstname: 'Kai',
      });
      expect(exists).toHaveBeenCalledWith({
        id: { $ne: currentUser.id },
        email: 'kept@example.com',
      });
      expect(updateById).toHaveBeenCalledWith(currentUser.id, {
        email: 'kept@example.com',
        firstname: 'Kai',
      });
    });

    test('Updates profile when email is not taken', async () => {
      const exists = vi.fn(() => Promise.resolve(false));
      const updatedUser = { id: currentUser.id, email: 'fresh@example.com', firstname: 'Kai' };
      const updateById = vi.fn(() => Promise.resolve(updatedUser));
      const sanitizeUser = vi.fn((user) => user);
      const body = { email: 'fresh@example.com', currentPassword: 'pw' };

      setStrapi({
        admin: {
          services: {
            user: { exists, updateById, sanitizeUser },
            auth: { validatePassword: vi.fn(() => Promise.resolve(true)) },
            mfa: { isEnabled: () => false },
          },
        },
        plugins: { email: { services: { email: { sendTemplatedEmail: vi.fn() } } } },
        config: { get: vi.fn() },
        log: { error: vi.fn() },
      });

      const ctx = createContext({ body }, { state: { user: currentUser } }) as any;

      await authenticatedUserController.updateMe(ctx);

      expect(updateById).toHaveBeenCalledWith(currentUser.id, {
        email: body.email,
      });
      expect(ctx.body).toStrictEqual({ data: { ...updatedUser, hasLocalPassword: true } });
      expect(sanitizeUser).toHaveBeenCalledWith(updatedUser);
    });

    test('Answers 404 when the account was deleted after authentication', async () => {
      const updateById = vi.fn(() => Promise.resolve(null));
      const sanitizeUser = vi.fn();
      const notFound = vi.fn();

      setStrapi({
        admin: {
          services: {
            user: { exists: vi.fn(), updateById, sanitizeUser },
            auth: { validatePassword: vi.fn(() => Promise.resolve(true)) },
            mfa: { isEnabled: () => false },
          },
        },
      });

      const ctx = createContext(
        { body: { firstname: 'Kai' } },
        { state: { user: currentUser }, notFound }
      ) as any;

      await authenticatedUserController.updateMe(ctx);

      expect(notFound).toHaveBeenCalledWith('User does not exist');
      expect(sanitizeUser).not.toHaveBeenCalled();
    });

    test('Does not call exists when email is omitted', async () => {
      const exists = vi.fn();
      const updatedUser = { id: currentUser.id, firstname: 'OnlyFirst' };
      const updateById = vi.fn(() => Promise.resolve(updatedUser));
      const sanitizeUser = vi.fn((user) => user);
      const body = { firstname: 'OnlyFirst' };

      setStrapi({
        admin: {
          services: {
            user: { exists, updateById, sanitizeUser },
            auth: { validatePassword: vi.fn(() => Promise.resolve(true)) },
            mfa: { isEnabled: () => false },
          },
        },
      });

      const ctx = createContext({ body }, { state: { user: currentUser } }) as any;

      await authenticatedUserController.updateMe(ctx);

      expect(exists).not.toHaveBeenCalled();
      expect(updateById).toHaveBeenCalledWith(currentUser.id, body);
    });

    test('Returns badRequest when currentPassword does not match', async () => {
      const validatePassword = vi.fn(() => Promise.resolve(false));
      const exists = vi.fn();
      const updateById = vi.fn();
      const sanitizeUser = vi.fn((user) => user);
      const badRequest = vi.fn();
      const body = {
        currentPassword: 'WrongPass123',
        password: 'NewPassword456',
      };

      setStrapi({
        admin: {
          services: {
            user: { exists, updateById, sanitizeUser },
            auth: { validatePassword },
            mfa: { isEnabled: () => false },
          },
        },
      });

      const ctx = createContext({ body }, { badRequest, state: { user: currentUser } }) as any;

      await authenticatedUserController.updateMe(ctx);

      expect(validatePassword).toHaveBeenCalledWith(body.currentPassword, currentUser.password);
      expect(exists).not.toHaveBeenCalled();
      expect(updateById).not.toHaveBeenCalled();
      expect(badRequest).toHaveBeenCalledWith('ValidationError', {
        currentPassword: ['Invalid credentials'],
      });
    });

    test('Invalid password is checked before duplicate email validation', async () => {
      const validatePassword = vi.fn(() => Promise.resolve(false));
      const exists = vi.fn();
      const updateById = vi.fn();
      const sanitizeUser = vi.fn((user) => user);
      const badRequest = vi.fn();
      const body = {
        currentPassword: 'WrongPass123',
        password: 'NewPassword456',
        email: 'someone-else@example.com',
      };

      setStrapi({
        admin: {
          services: {
            user: { exists, updateById, sanitizeUser },
            auth: { validatePassword },
            mfa: { isEnabled: () => false },
          },
        },
      });

      const ctx = createContext({ body }, { badRequest, state: { user: currentUser } }) as any;

      await authenticatedUserController.updateMe(ctx);

      expect(exists).not.toHaveBeenCalled();
      expect(badRequest).toHaveBeenCalledWith('ValidationError', {
        currentPassword: ['Invalid credentials'],
      });
    });

    test('Invalidates refresh tokens when password changes and session manager supports admin', async () => {
      const invalidateRefreshToken = vi.fn(() => Promise.resolve());
      const sessionManagerFn = vi.fn(() => ({ invalidateRefreshToken }));
      Object.assign(sessionManagerFn, {
        hasOrigin: vi.fn(() => true),
      });

      const validatePassword = vi.fn(() => Promise.resolve(true));
      const exists = vi.fn();
      const updatedUser = { id: currentUser.id };
      const updateById = vi.fn(() => Promise.resolve(updatedUser));
      const sanitizeUser = vi.fn((user) => user);
      const body = {
        currentPassword: 'Password123',
        password: 'NewPassword456',
      };

      setStrapi({
        admin: {
          services: {
            user: { exists, updateById, sanitizeUser },
            auth: { validatePassword },
            mfa: { isEnabled: () => false },
          },
        },
        sessionManager: sessionManagerFn,
      });

      const ctx = createContext({ body }, { state: { user: currentUser } }) as any;

      await authenticatedUserController.updateMe(ctx);

      expect(sessionManagerFn).toHaveBeenCalledWith('admin');
      expect(invalidateRefreshToken).toHaveBeenCalledWith(String(currentUser.id));
      expect(updateById).toHaveBeenCalled();
    });

    test('Does not invalidate sessions when session manager is missing', async () => {
      const validatePassword = vi.fn(() => Promise.resolve(true));
      const exists = vi.fn();
      const updatedUser = { id: currentUser.id };
      const updateById = vi.fn(() => Promise.resolve(updatedUser));
      const sanitizeUser = vi.fn((user) => user);
      const body = {
        currentPassword: 'Password123',
        password: 'NewPassword456',
      };

      setStrapi({
        admin: {
          services: {
            user: { exists, updateById, sanitizeUser },
            auth: { validatePassword },
            mfa: { isEnabled: () => false },
          },
        },
      });

      const ctx = createContext({ body }, { state: { user: currentUser } }) as any;

      await authenticatedUserController.updateMe(ctx);

      expect(updateById).toHaveBeenCalled();
    });

    test('Does not invalidate sessions when session manager has no admin origin', async () => {
      const invalidateRefreshToken = vi.fn();
      const sessionManagerFn = vi.fn(() => ({ invalidateRefreshToken }));
      Object.assign(sessionManagerFn, {
        hasOrigin: vi.fn(() => false),
      });

      const validatePassword = vi.fn(() => Promise.resolve(true));
      const exists = vi.fn();
      const updatedUser = { id: currentUser.id };
      const updateById = vi.fn(() => Promise.resolve(updatedUser));
      const sanitizeUser = vi.fn((user) => user);
      const body = {
        currentPassword: 'Password123',
        password: 'NewPassword456',
      };

      setStrapi({
        admin: {
          services: {
            user: { exists, updateById, sanitizeUser },
            auth: { validatePassword },
            mfa: { isEnabled: () => false },
          },
        },
        sessionManager: sessionManagerFn,
      });

      const ctx = createContext({ body }, { state: { user: currentUser } }) as any;

      await authenticatedUserController.updateMe(ctx);

      expect(invalidateRefreshToken).not.toHaveBeenCalled();
      expect(updateById).toHaveBeenCalled();
    });

    test('Does not invalidate sessions when the email is already taken', async () => {
      const invalidateRefreshToken = vi.fn(() => Promise.resolve());
      const sessionManagerFn = vi.fn(() => ({ invalidateRefreshToken }));
      Object.assign(sessionManagerFn, {
        hasOrigin: vi.fn(() => true),
      });

      const validatePassword = vi.fn(() => Promise.resolve(true));
      const exists = vi.fn(() => Promise.resolve(true));
      const updateById = vi.fn();
      const sanitizeUser = vi.fn((user) => user);
      const badRequest = vi.fn();
      const body = {
        currentPassword: 'Password123',
        password: 'NewPassword456',
        email: 'taken@example.com',
      };

      setStrapi({
        admin: {
          services: {
            user: { exists, updateById, sanitizeUser },
            auth: { validatePassword },
            mfa: { isEnabled: () => false },
          },
        },
        sessionManager: sessionManagerFn,
      });

      const ctx = createContext({ body }, { badRequest, state: { user: currentUser } }) as any;

      await authenticatedUserController.updateMe(ctx);

      expect(exists).toHaveBeenCalled();
      expect(invalidateRefreshToken).not.toHaveBeenCalled();
      expect(updateById).not.toHaveBeenCalled();
      expect(badRequest).toHaveBeenCalledWith('ValidationError', {
        email: ['Email already taken'],
      });
    });
  });

  describe('updateMe: credential changes', () => {
    const user = {
      id: 42,
      email: 'current@example.com',
      firstname: 'Kai',
      password: 'stored-hash',
    };

    const setup = ({
      passwordValid = true,
      mfaEnabled = false,
      enrolled = false,
      consumeStepUp = vi.fn(() => Promise.resolve()),
    }: {
      passwordValid?: boolean;
      mfaEnabled?: boolean;
      enrolled?: boolean;
      consumeStepUp?: ReturnType<typeof vi.fn>;
    } = {}) => {
      const updateById = vi.fn((id, data) => Promise.resolve({ ...user, ...data, id }));
      const validatePassword = vi.fn(() => Promise.resolve(passwordValid));
      const sendTemplatedEmail = vi.fn(() => Promise.resolve());
      setStrapi({
        admin: {
          services: {
            user: {
              exists: vi.fn(() => Promise.resolve(false)),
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
      });
      return { updateById, validatePassword, sendTemplatedEmail, consumeStepUp };
    };

    const call = async (
      body: object,
      { state = {} as object, owner = user }: { state?: object; owner?: object } = {}
    ) => {
      const badRequest = vi.fn();
      const forbidden = vi.fn();
      const ctx = createContext(
        { body },
        { badRequest, forbidden, state: { user: owner, ...state } }
      ) as any;
      await authenticatedUserController.updateMe(ctx);
      return { ctx, badRequest, forbidden };
    };

    test('an email change is rejected without the current password', async () => {
      const { updateById } = setup();

      const { badRequest } = await call({ email: 'new@example.com' });

      expect(badRequest).toHaveBeenCalledWith('ValidationError', {
        currentPassword: ['Your current password is required to change your email'],
      });
      expect(updateById).not.toHaveBeenCalled();
    });

    test('an email change is rejected with a wrong current password', async () => {
      const { updateById } = setup({ passwordValid: false });

      const { badRequest } = await call({ email: 'new@example.com', currentPassword: 'nope' });

      expect(badRequest).toHaveBeenCalledWith('ValidationError', {
        currentPassword: ['Invalid credentials'],
      });
      expect(updateById).not.toHaveBeenCalled();
    });

    test('an email change is applied with the right current password', async () => {
      const { updateById, validatePassword } = setup();

      const { ctx } = await call({ email: 'new@example.com', currentPassword: 'right' });

      expect(validatePassword).toHaveBeenCalledWith('right', 'stored-hash');
      expect(updateById).toHaveBeenCalledWith(42, { email: 'new@example.com' });
      expect(ctx.body.data.email).toBe('new@example.com');
      expect(ctx.body.data.hasLocalPassword).toBe(true);
    });

    test('the previous address is told when the email changes', async () => {
      const { sendTemplatedEmail } = setup();

      await call({ email: 'new@example.com', currentPassword: 'right' });

      await vi.waitFor(() => expect(sendTemplatedEmail).toHaveBeenCalledTimes(1));
      expect(sendTemplatedEmail).toHaveBeenCalledWith(
        expect.objectContaining({ to: 'current@example.com' }),
        expect.anything(),
        expect.objectContaining({ newEmail: 'new@example.com' })
      );
    });

    test('resending the same email needs no re-authentication', async () => {
      const { updateById, validatePassword, sendTemplatedEmail } = setup();

      const { badRequest } = await call({ email: 'CURRENT@example.com', firstname: 'Kim' });

      expect(badRequest).not.toHaveBeenCalled();
      expect(validatePassword).not.toHaveBeenCalled();
      expect(updateById).toHaveBeenCalledWith(42, {
        email: 'current@example.com',
        firstname: 'Kim',
      });
      expect(sendTemplatedEmail).not.toHaveBeenCalled();
    });

    describe('with two-factor authentication enrolled', () => {
      const refused = () =>
        vi.fn(() =>
          Promise.reject(
            new errors.ValidationError('This action needs a step-up re-authentication', {
              code: 'MFA_REAUTH_REQUIRED',
            })
          )
        );

      test('an email change also spends a step-up, and nothing changes without one', async () => {
        const consumeStepUp = refused();
        const { updateById } = setup({ mfaEnabled: true, enrolled: true, consumeStepUp });

        await expect(
          call({ email: 'new@example.com', currentPassword: 'right' })
        ).rejects.toMatchObject({ details: { code: 'MFA_REAUTH_REQUIRED' } });
        expect(consumeStepUp).toHaveBeenCalledWith(expect.anything(), 'users.me.credentials');
        expect(updateById).not.toHaveBeenCalled();
      });

      test('a wrong current password is refused before the step-up is spent', async () => {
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

      test('the password and a step-up apply the change', async () => {
        const { updateById, consumeStepUp } = setup({ mfaEnabled: true, enrolled: true });

        await call({ email: 'new@example.com', currentPassword: 'right' });

        expect(consumeStepUp).toHaveBeenCalledTimes(1);
        expect(updateById).toHaveBeenCalledWith(42, { email: 'new@example.com' });
      });

      test('a password change also spends a step-up', async () => {
        const consumeStepUp = refused();
        const { updateById } = setup({ mfaEnabled: true, enrolled: true, consumeStepUp });

        await expect(
          call({ password: 'NewPassw0rd!', currentPassword: 'right' })
        ).rejects.toMatchObject({ details: { code: 'MFA_REAUTH_REQUIRED' } });
        expect(updateById).not.toHaveBeenCalled();
      });

      test('a password change applies with the current password and a step-up', async () => {
        const { updateById, consumeStepUp } = setup({ mfaEnabled: true, enrolled: true });

        await call({ password: 'NewPassw0rd!', currentPassword: 'right' });

        expect(consumeStepUp).toHaveBeenCalledWith(expect.anything(), 'users.me.credentials');
        expect(updateById).toHaveBeenCalledWith(42, { password: 'NewPassw0rd!' });
      });

      test('other profile fields need no step-up', async () => {
        const { updateById, consumeStepUp } = setup({ mfaEnabled: true, enrolled: true });

        const { badRequest } = await call({ firstname: 'Kim' });

        expect(badRequest).not.toHaveBeenCalled();
        expect(consumeStepUp).not.toHaveBeenCalled();
        expect(updateById).toHaveBeenCalledWith(42, { firstname: 'Kim' });
      });

      test('no step-up is asked for while the feature is off', async () => {
        const { updateById, consumeStepUp } = setup({ mfaEnabled: false, enrolled: true });

        await call({ email: 'new@example.com', currentPassword: 'right' });

        expect(consumeStepUp).not.toHaveBeenCalled();
        expect(updateById).toHaveBeenCalled();
      });

      test('an account with no factor changes its email with the current password alone', async () => {
        const { updateById, consumeStepUp } = setup({ mfaEnabled: true, enrolled: false });

        await call({ email: 'new@example.com', currentPassword: 'right' });

        expect(consumeStepUp).not.toHaveBeenCalled();
        expect(updateById).toHaveBeenCalled();
      });
    });

    describe('an account with no local password', () => {
      const ssoUser = { ...user, password: null };

      test('cannot change its email from the profile', async () => {
        const { updateById } = setup();

        const { badRequest } = await call({ email: 'new@example.com' }, { owner: ssoUser });

        expect(badRequest).toHaveBeenCalledWith('ValidationError', {
          email: ['Your email is managed by your identity provider'],
        });
        expect(updateById).not.toHaveBeenCalled();
      });

      test('can still update other profile fields', async () => {
        const { updateById } = setup();

        const { ctx } = await call(
          { email: 'current@example.com', firstname: 'Kim' },
          { owner: ssoUser }
        );

        expect(updateById).toHaveBeenCalledWith(42, {
          email: 'current@example.com',
          firstname: 'Kim',
        });
        expect(ctx.body.data.hasLocalPassword).toBe(false);
      });
    });

    describe('a request authenticated by an admin API token', () => {
      const tokenState = {
        auth: { strategy: { name: 'admin-token' }, credentials: { id: 5 } },
      };

      test('cannot change the email', async () => {
        const { updateById } = setup();

        const { forbidden } = await call(
          { email: 'new@example.com', currentPassword: 'right' },
          { state: tokenState }
        );

        expect(forbidden).toHaveBeenCalled();
        expect(updateById).not.toHaveBeenCalled();
      });

      test('cannot change the password', async () => {
        const { updateById } = setup();

        const { forbidden } = await call(
          { password: 'NewPassword1', currentPassword: 'right' },
          { state: tokenState }
        );

        expect(forbidden).toHaveBeenCalled();
        expect(updateById).not.toHaveBeenCalled();
      });

      test('can still update other profile fields', async () => {
        const { updateById } = setup();

        const { forbidden } = await call(
          { firstname: 'Kim', email: 'current@example.com', preferedLanguage: 'fr' },
          { state: tokenState }
        );

        expect(forbidden).not.toHaveBeenCalled();
        expect(updateById).toHaveBeenCalledWith(42, {
          firstname: 'Kim',
          email: 'current@example.com',
          preferedLanguage: 'fr',
        });
      });
    });
  });
});
