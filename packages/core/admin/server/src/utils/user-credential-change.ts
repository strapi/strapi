import type { Context } from 'koa';
import type { Data } from '@strapi/types';
import { has } from 'lodash';

import type { AdminUser } from '../../../shared/contracts/shared';
import { getSessionManager } from '../../../shared/utils/session-auth';
import { hasSuperAdminRole } from '../domain/user';
import { getCallingAdminToken } from '../services/permission/ceiling-requester';
import { sendEmailChangedNotice } from './email-changed-notice';
import { getService } from '.';

interface CredentialChange {
  /** The stored user, read when the request sends an email or a password. */
  target: AdminUser | null;
  isChangingEmail: boolean;
  isChangingPassword: boolean;
}

/**
 * Who may change a user's email or password through `PUT /users/:id`, and with what proof.
 *
 * - An admin API token acts for its owner but is not an interactive login: it cannot change the
 *   credentials that sign anyone in.
 * - Only a super admin may change a super admin's credentials.
 * - The acting admin confirms with their own current password. An admin with no local password
 *   (signed in through an identity provider) has none to give and acts on the session's authority.
 * - On their own account, an admin follows the profile's rules: an account with no local password
 *   cannot change its email, which its identity provider matches it by.
 *
 * Resolves to the change it found, and to `refuse`, a function that answers the request with the
 * refusal, when the change may not go ahead.
 */
export const checkUserCredentialChange = async (
  ctx: Context,
  id: Data.ID,
  data: { email?: string; password?: string },
  currentPassword: string | undefined
): Promise<CredentialChange & { refuse: (() => unknown) | null }> => {
  // Read only when the request sends a sign-in credential (the edit form always sends the email):
  // the stored row tells a real email change from a resend and holds the target's roles.
  const target =
    has(data, 'email') || has(data, 'password')
      ? ((await getService('user').findOne(id)) as AdminUser | null)
      : null;

  // Resending the stored address is not a change.
  const isChangingEmail =
    target !== null && data.email !== undefined && data.email !== target.email?.toLowerCase();
  const isChangingPassword = target !== null && data.password !== undefined;

  const change = { target, isChangingEmail, isChangingPassword };

  if (target === null || (!isChangingEmail && !isChangingPassword)) {
    return { ...change, refuse: null };
  }

  const actor = ctx.state.user as AdminUser;

  if (getCallingAdminToken(ctx) !== null) {
    return {
      ...change,
      refuse: () => ctx.forbidden("An API token cannot change a user's email or password"),
    };
  }

  if (hasSuperAdminRole(target) && !hasSuperAdminRole(actor)) {
    return {
      ...change,
      refuse: () =>
        ctx.forbidden("Only a super admin can change a super admin's email or password"),
    };
  }

  const isSelf = String(actor.id) === String(target.id);

  if (isSelf && isChangingEmail && !actor.password) {
    return {
      ...change,
      refuse: () =>
        ctx.badRequest('ValidationError', {
          email: ['Your email is managed by your identity provider'],
        }),
    };
  }

  if (!actor.password) {
    return { ...change, refuse: null };
  }

  if (!currentPassword) {
    return {
      ...change,
      refuse: () =>
        ctx.badRequest('ValidationError', {
          currentPassword: [
            "Your current password is required to change a user's email or password",
          ],
        }),
    };
  }

  const isValid = await getService('auth').validatePassword(currentPassword, actor.password);

  if (!isValid) {
    return {
      ...change,
      refuse: () =>
        ctx.badRequest('ValidationError', {
          currentPassword: ['Invalid credentials'],
        }),
    };
  }

  return { ...change, refuse: null };
};

/**
 * What follows a saved credential change: a new password signs the user out of every session, as
 * on the profile, and the previous address is told about a new email.
 */
export const afterUserCredentialChange = async (
  id: Data.ID,
  { target, isChangingEmail, isChangingPassword }: CredentialChange,
  newEmail: string | undefined
): Promise<void> => {
  if (isChangingPassword) {
    const sessionManager = getSessionManager();
    if (sessionManager && sessionManager.hasOrigin('admin')) {
      await sessionManager('admin').invalidateRefreshToken(String(id));
    }
  }

  if (isChangingEmail && target !== null && newEmail !== undefined) {
    sendEmailChangedNotice(target, newEmail);
  }
};
