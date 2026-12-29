import bcrypt from 'bcryptjs';
import _ from 'lodash';
import { errors, emitAudit } from '@strapi/utils';
import { getService } from '../utils';
import { expiresInToSeconds } from './token';
import { AUDITED_EVENTS, toAdminUserEvent } from '../audit-logs/admin-users';
import type { AdminUser } from '../../../shared/contracts/shared';
import '@strapi/types';

const { ApplicationError, RateLimitError } = errors;

// Default lifetime of an admin reset-password token. Overridable via
// `admin.forgotPassword.expiresIn` (number of seconds or a shorthand like '15m', '1h').
const DEFAULT_RESET_PASSWORD_TOKEN_EXPIRES_IN = '1h';

/**
 * Resolve the reset-password token lifetime, in milliseconds, from config.
 * Falls back to {@link DEFAULT_RESET_PASSWORD_TOKEN_EXPIRES_IN} for unset/invalid values.
 */
const getResetPasswordTokenTTL = (): number => {
  const configured = strapi.config.get(
    'admin.forgotPassword.expiresIn',
    DEFAULT_RESET_PASSWORD_TOKEN_EXPIRES_IN
  );
  const seconds =
    expiresInToSeconds(configured) ??
    (expiresInToSeconds(DEFAULT_RESET_PASSWORD_TOKEN_EXPIRES_IN) as number);
  return seconds * 1000;
};

/**
 * Create a reset-password token with an expiry and persist it on the user.
 * Shared by the CE and EE auth services so the expiry behaviour can't drift.
 * @returns the generated reset-password token
 */
const assignResetPasswordToken = async (userId: AdminUser['id']): Promise<string> => {
  const resetPasswordToken = getService('token').createToken();
  const resetPasswordTokenExpiresAt = new Date(Date.now() + getResetPasswordTokenTTL());

  const user = await getService('user').updateById(userId, {
    resetPasswordToken,
    resetPasswordTokenExpiresAt,
  });

  // null when the account was deleted between the caller's lookup and this write
  if (user) {
    await emitAudit({ strapi }, AUDITED_EVENTS.PASSWORD_RESET_CREATE, {
      ...toAdminUserEvent(user),
      expiresAt: user.resetPasswordTokenExpiresAt,
    });
  }

  return resetPasswordToken;
};

export interface PasswordResetResult {
  user: AdminUser;
  /**
   * Set when the account has a second factor: the new password, hashed, staged on the login
   * challenge and written by `commitStagedPasswordReset` once the second factor passes.
   */
  pendingPasswordHash: string | null;
}

/** Whether a reset of this account must be staged behind its second factor. Never with the
 * future flag off, so every path below then behaves as it always has. */
const resetNeedsSecondFactor = async (user: AdminUser): Promise<boolean> => {
  const mfa = getService('mfa');
  return mfa.isEnabled() && mfa.isEnrolled(String(user.id));
};

/** Set the new password and consume the reset token. */
const setPasswordFromReset = async (user: AdminUser, password: string): Promise<AdminUser> => {
  const updatedUser = await getService('user').updateById(user.id, {
    password,
    resetPasswordToken: null,
    resetPasswordTokenExpiresAt: null,
  });

  // null when the account was deleted after the caller's token lookup
  if (updatedUser === null) {
    throw new ApplicationError();
  }

  await emitAudit({ strapi }, AUDITED_EVENTS.PASSWORD_RESET_CONFIRM, toAdminUserEvent(updatedUser));

  return updatedUser;
};

/**
 * Set the new password and consume the reset token. Shared by the CE and EE auth
 * services, after each has validated the token.
 *
 * An account with a second factor (future flag `unstableAdminMfa` on) is refused before the token
 * is touched: its reset must go through `completePasswordResetWithMfa`, which stages the password
 * behind the second factor. Setting it here would let the reset link alone replace the password.
 */
const completePasswordReset = async (user: AdminUser, password: string): Promise<AdminUser> => {
  if (await resetNeedsSecondFactor(user)) {
    throw new ApplicationError();
  }

  return setPasswordFromReset(user, password);
};

/**
 * `completePasswordReset` for the reset endpoint: sets the new password, or stages it when the
 * account has a second factor (see `PasswordResetResult`). The token is consumed either way, so a
 * link is single use even when the second factor is never presented. A throttled enrolled account
 * is refused before the token is touched, so the link still works once the throttle lifts.
 */
const completePasswordResetWithMfa = async (
  user: AdminUser,
  password: string
): Promise<PasswordResetResult> => {
  if (!(await resetNeedsSecondFactor(user))) {
    return { user: await setPasswordFromReset(user, password), pendingPasswordHash: null };
  }

  // Refuse before the token is consumed: the challenge the caller issues next applies the same
  // throttle, and a refusal there would leave a spent link and an unchanged password.
  if (await getService('mfa').isAccountThrottled(String(user.id))) {
    throw new RateLimitError();
  }

  const pendingPasswordHash = await hashPassword(password);
  const consumed = await getService('user').updateById(user.id, {
    resetPasswordToken: null,
    resetPasswordTokenExpiresAt: null,
  });
  return { user: consumed ?? user, pendingPasswordHash };
};

/**
 * The second half of a reset staged by `completePasswordResetWithMfa`, once the second factor passed:
 * writes the password and does what a committed reset does, which is end every session (the
 * reason for a reset is usually a password believed lost or leaked). Trusted devices go with the
 * password change itself (the `admin::user` lifecycle in `bootstrap.ts`).
 */
const commitStagedPasswordReset = async (
  userId: AdminUser['id'],
  passwordHash: string
): Promise<AdminUser> => {
  const updatedUser = await getService('user').setPasswordHash(userId, passwordHash);

  if (strapi.sessionManager?.hasOrigin('admin')) {
    await strapi.sessionManager('admin').invalidateRefreshToken(String(userId));
  }

  await emitAudit({ strapi }, AUDITED_EVENTS.PASSWORD_RESET_CONFIRM, toAdminUserEvent(updatedUser));

  return updatedUser;
};

/**
 * Reject a reset-password token that has expired — or that has no expiry at all
 * (tokens issued before this was introduced) — clearing the stale token so it
 * cannot be retried. Shared by the CE and EE auth services. (GH#25711)
 */
const assertResetPasswordTokenIsValid = async (user: AdminUser): Promise<void> => {
  const { resetPasswordTokenExpiresAt } = user;
  const isExpired =
    !resetPasswordTokenExpiresAt || new Date(resetPasswordTokenExpiresAt).getTime() <= Date.now();

  if (isExpired) {
    // Clear the stale token so it can no longer be retried.
    await getService('user').updateById(user.id, {
      resetPasswordToken: null,
      resetPasswordTokenExpiresAt: null,
    });
    throw new ApplicationError('This reset password token has expired');
  }
};

/**
 * hashes a password
 * @param password - password to hash
 * @returns hashed password
 */
const hashPassword = (password: string) => bcrypt.hash(password, 10);

/**
 * Validate a password
 * @param password
 * @param hash
 * @returns {Promise<boolean>} is the password valid
 */
const validatePassword = (password: string, hash: string) => bcrypt.compare(password, hash);

/**
 * Check login credentials
 * @param email the users email address
 * @param password the users password
 */
export const USER_NOT_ACTIVE_MESSAGE = 'User not active';

const checkCredentials = async ({ email, password }: { email: string; password: string }) => {
  const user: AdminUser = await strapi.db.query('admin::user').findOne({ where: { email } });

  if (!user || !user.password) {
    return [null, false, { message: 'Invalid credentials' }];
  }

  const isValid = await validatePassword(password, user.password);

  if (!isValid) {
    return [null, false, { message: 'Invalid credentials' }];
  }

  if (!(user.isActive === true)) {
    return [null, false, { message: USER_NOT_ACTIVE_MESSAGE }];
  }

  return [null, user];
};

/**
 * Send an email to the user if it exists or do nothing
 * @param email user email for which to reset the password
 */
const forgotPassword = async ({ email } = {} as { email: string }) => {
  const user: AdminUser = await strapi.db
    .query('admin::user')
    .findOne({ where: { email, isActive: true } });
  if (!user) {
    return;
  }

  const resetPasswordToken = await assignResetPasswordToken(user.id);

  // Send an email to the admin.
  const url = `${strapi.config.get(
    'admin.absoluteUrl'
  )}/auth/reset-password?code=${resetPasswordToken}`;

  return strapi
    .plugin('email')
    .service('email')
    .sendTemplatedEmail(
      {
        to: user.email,
        from: strapi.config.get('admin.forgotPassword.from'),
        replyTo: strapi.config.get('admin.forgotPassword.replyTo'),
      },
      strapi.config.get('admin.forgotPassword.emailTemplate'),
      {
        url,
        user: _.pick(user, ['email', 'firstname', 'lastname', 'username']),
      }
    )
    .catch((err: unknown) => {
      // log error server side but do not disclose it to the user to avoid leaking informations
      strapi.log.error(err);
    });
};

/** The active account a reset token belongs to, once the token is known to be valid. */
const findResettableUser = async (resetPasswordToken: string): Promise<AdminUser> => {
  const matchingUser: AdminUser | undefined = await strapi.db
    .query('admin::user')
    .findOne({ where: { resetPasswordToken, isActive: true } });

  if (!matchingUser) {
    throw new ApplicationError();
  }

  await assertResetPasswordTokenIsValid(matchingUser);

  return matchingUser;
};

/**
 * Reset a user password
 * @param resetPasswordToken token generated to request a password reset
 * @param password new user password
 */
const resetPassword = async (
  { resetPasswordToken, password } = {} as { resetPasswordToken: string; password: string }
) => {
  const matchingUser = await findResettableUser(resetPasswordToken);

  return completePasswordReset(matchingUser, password);
};

/**
 * `resetPassword` for the reset endpoint, aware of the second factor: see
 * `completePasswordResetWithMfa`.
 */
const resetPasswordWithMfa = async (
  { resetPasswordToken, password } = {} as { resetPasswordToken: string; password: string }
): Promise<PasswordResetResult> => {
  const matchingUser = await findResettableUser(resetPasswordToken);

  return completePasswordResetWithMfa(matchingUser, password);
};

export default {
  checkCredentials,
  validatePassword,
  hashPassword,
  forgotPassword,
  resetPassword,
  resetPasswordWithMfa,
  commitStagedPasswordReset,
};
export {
  getResetPasswordTokenTTL,
  assignResetPasswordToken,
  assertResetPasswordTokenIsValid,
  completePasswordReset,
  completePasswordResetWithMfa,
  commitStagedPasswordReset,
};
