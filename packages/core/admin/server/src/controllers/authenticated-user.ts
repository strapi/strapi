import type { Context } from 'koa';
import type { AdminUser } from '../../../shared/contracts/shared';

import { getService } from '../utils';
import { normalizeEmail } from '../utils/normalize-email';
import { validateProfileUpdateInput } from '../validation/user';
import { getCallingAdminToken } from '../services/permission/ceiling-requester';
import emailChangedTemplate from '../config/email-templates/email-changed';
import { GetMe, GetOwnPermissions, UpdateMe } from '../../../shared/contracts/users';
import { getSessionManager } from '../../../shared/utils/session-auth';
import { MFA_ERROR_CODES } from '../../../shared/utils/mfa-error-codes';

/**
 * Tells the previous address that the account's email changed. Fire and forget, like the other
 * account notices: many self-hosted instances configure no email provider, so a failed send must
 * not fail the update.
 */
const sendEmailChangedNotice = (user: AdminUser, newEmail: string): void => {
  if (!user.email) {
    return;
  }

  Promise.resolve()
    .then(() =>
      strapi
        .plugin('email')
        .service('email')
        .sendTemplatedEmail(
          {
            to: user.email,
            from: strapi.config.get('admin.forgotPassword.from'),
            replyTo: strapi.config.get('admin.forgotPassword.replyTo'),
          },
          emailChangedTemplate,
          {
            user: { email: user.email, firstname: user.firstname },
            newEmail,
            changedAt: new Date().toISOString(),
          }
        )
    )
    .catch((error: unknown) => {
      strapi.log.error('Failed to send the email change notification', error);
    });
};

export default {
  async getMe(ctx: Context) {
    const user = ctx.state.user as AdminUser;
    const userInfo = getService('user').sanitizeUser(user);

    ctx.body = {
      // Lets the profile tell an account that signs in through its identity provider, whose email
      // it cannot edit, from one with a local password.
      data: { ...userInfo, hasLocalPassword: Boolean(user.password) },
    } satisfies GetMe.Response;
  },

  async updateMe(ctx: Context) {
    const data = normalizeEmail(ctx.request.body as UpdateMe.Request['body']);

    await validateProfileUpdateInput(data);

    const userService = getService('user');
    const authServer = getService('auth');

    const { currentPassword, code, ...userInfo } = data;
    const currentUser = ctx.state.user as AdminUser;

    const isChangingPassword = Boolean(currentPassword && userInfo.password);
    // Resending the stored address (the profile form always sends it) is not a change.
    const isChangingEmail =
      userInfo.email !== undefined && userInfo.email !== currentUser.email?.toLowerCase();

    // An admin token acts for its owner but is not an interactive login: it can edit the profile,
    // never the credentials that sign the owner in.
    if (
      getCallingAdminToken(ctx) !== null &&
      (isChangingEmail || userInfo.password !== undefined)
    ) {
      return ctx.forbidden('An API token cannot change the account email or password');
    }

    if (isChangingEmail) {
      // An account with no local password signs in through its identity provider, which matches it
      // by email. Its address is managed there (or by an administrator), not from the profile.
      if (!currentUser.password) {
        return ctx.badRequest('ValidationError', {
          email: ['Your email is managed by your identity provider'],
        });
      }

      if (!currentPassword) {
        return ctx.badRequest('ValidationError', {
          currentPassword: ['Your current password is required to change your email'],
        });
      }
    }

    if (currentPassword && (userInfo.password || isChangingEmail)) {
      const isValid = await authServer.validatePassword(currentPassword, ctx.state.user.password);

      if (!isValid) {
        return ctx.badRequest('ValidationError', {
          currentPassword: ['Invalid credentials'],
        });
      }
    }

    // With two-factor authentication on, changing a sign-in credential (email or password) also
    // needs the second factor, through the same check as the other re-authenticated profile
    // actions. After the password, so a wrong password costs no attempt.
    if (isChangingEmail || isChangingPassword) {
      const mfa = getService('mfa');
      if (mfa.isEnabled() && (await mfa.isEnrolled(String(currentUser.id)))) {
        if (!code?.trim()) {
          return ctx.badRequest('A two-factor code is required for this action', {
            code: MFA_ERROR_CODES.REAUTH_REQUIRED,
          });
        }
        await mfa.assertFactor(String(currentUser.id), code.trim());
      }
    }

    if (userInfo.email !== undefined) {
      const emailAlreadyTaken = await userService.exists({
        id: { $ne: ctx.state.user.id },
        email: userInfo.email,
      });

      if (emailAlreadyTaken === true) {
        return ctx.badRequest('ValidationError', {
          email: ['Email already taken'],
        });
      }
    }

    // Invalidate all sessions when password changes for security. This must run only once the
    // update is going to be persisted, so a rejected request (e.g. duplicate email) does not log
    // the user out without applying any change.
    if (isChangingPassword) {
      const sessionManager = getSessionManager();
      if (sessionManager && sessionManager.hasOrigin('admin')) {
        await sessionManager('admin').invalidateRefreshToken(String(ctx.state.user.id));
      }
    }

    const updatedUser = await userService.updateById(ctx.state.user.id, userInfo);

    // null when the account was deleted after this request was authenticated
    if (updatedUser === null) {
      return ctx.notFound('User does not exist');
    }

    if (isChangingEmail) {
      sendEmailChangedNotice(currentUser, String(userInfo.email));
    }

    ctx.body = {
      data: {
        ...userService.sanitizeUser(updatedUser),
        hasLocalPassword: Boolean(currentUser.password || userInfo.password),
      },
    } satisfies UpdateMe.Response;
  },

  async getOwnPermissions(ctx: Context) {
    const { findUserPermissions, sanitizePermission } = getService('permission');
    const { user } = ctx.state;

    const userPermissions = await findUserPermissions(user as AdminUser);

    ctx.body = {
      // @ts-expect-error - transform response type to sanitized permission
      data: userPermissions.map(sanitizePermission),
    } satisfies GetOwnPermissions.Response;
  },
};
