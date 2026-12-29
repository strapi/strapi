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
  /** The stored user, read when the request sends an email or a password, or, with two-factor
   * authentication on, roles. */
  target: AdminUser | null;
  isChangingEmail: boolean;
  isChangingPassword: boolean;
  /** Only ever true with two-factor authentication on, where a role change counts as one. */
  isChangingRoles: boolean;
}

/** Whether `roles` (ids from the request) names another set of roles than the stored user's. */
const changesRoles = (roles: unknown, target: AdminUser): boolean => {
  if (!Array.isArray(roles)) {
    return false;
  }
  const requested = new Set(roles.map(String));
  const stored = new Set((target.roles ?? []).map(({ id }) => String(id)));
  return requested.size !== stored.size || [...requested].some((id) => !stored.has(id));
};

/**
 * Who may change a user's email or password through `PUT /users/:id`, and with what proof.
 *
 * - An admin API token acts for its owner but is not an interactive login: it cannot change the
 *   credentials that sign anyone in.
 * - Only a super admin may change a super admin's credentials.
 * - The acting admin confirms with their own current password. An admin with no local password
 *   (signed in through an identity provider) has none to give.
 * - With two-factor authentication on, an acting admin who has a second factor also spends a
 *   step-up for `users.credentials` naming the target, on their own account as on anyone else's,
 *   as the profile asks for one. So does an admin with no local password, who steps up with a
 *   recent login rather than acting on the session's authority alone.
 * - On their own account, an admin follows the profile's rules: an account with no local password
 *   cannot change its email, which its identity provider matches it by.
 * - With two-factor authentication on, a change to the user's roles is checked the same way: roles
 *   decide what the account may do, including whether two-factor authentication is required of it.
 *   With the feature off, a role change is not a credential change.
 *
 * Resolves to the change it found, and to `refuse`, a function that answers the request with the
 * refusal, when the change may not go ahead. A missing or unusable step-up throws instead.
 */
export const checkUserCredentialChange = async (
  ctx: Context,
  id: Data.ID,
  data: { email?: string; password?: string; roles?: unknown },
  currentPassword: string | undefined
): Promise<CredentialChange & { refuse: (() => unknown) | null }> => {
  const checksRoles = has(data, 'roles') && getService('mfa').isEnabled();

  // Read only when the request sends something checked here (the edit form always sends the
  // email): the stored row tells a real change from a resend and holds the target's roles.
  const target =
    has(data, 'email') || has(data, 'password') || checksRoles
      ? ((await getService('user').findOne(id)) as AdminUser | null)
      : null;

  // Resending the stored address, or the stored roles, is not a change.
  const isChangingEmail =
    target !== null && data.email !== undefined && data.email !== target.email?.toLowerCase();
  const isChangingPassword = target !== null && data.password !== undefined;
  const isChangingRoles = checksRoles && target !== null && changesRoles(data.roles, target);

  const change = { target, isChangingEmail, isChangingPassword, isChangingRoles };

  if (target === null || (!isChangingEmail && !isChangingPassword && !isChangingRoles)) {
    return { ...change, refuse: null };
  }

  const actor = ctx.state.user as AdminUser;
  const what = isChangingRoles ? 'email, password or roles' : 'email or password';

  if (getCallingAdminToken(ctx) !== null) {
    return {
      ...change,
      refuse: () => ctx.forbidden(`An API token cannot change a user's ${what}`),
    };
  }

  if (hasSuperAdminRole(target) && !hasSuperAdminRole(actor)) {
    return {
      ...change,
      refuse: () => ctx.forbidden(`Only a super admin can change a super admin's ${what}`),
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
    await consumeStepUpIfRequired(ctx, actor, 'users.credentials', target);
    return { ...change, refuse: null };
  }

  if (!currentPassword) {
    return {
      ...change,
      refuse: () =>
        ctx.badRequest('ValidationError', {
          currentPassword: [`Your current password is required to change a user's ${what}`],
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

  // After the password, so a wrong password burns no token
  await consumeStepUpIfRequired(ctx, actor, 'users.credentials', target);

  return { ...change, refuse: null };
};

/**
 * Who may issue a new invitation link for a user who has not registered
 * (`POST /users/:id/registration-token`). Whoever holds the link can register as that user, so it
 * is a credential change on the target, under the same rules as `PUT /users/:id`, minus the
 * acting admin's current password, which an email or password change asks for in its body:
 *
 * - An admin API token cannot issue one.
 * - Only a super admin may issue one for a super admin.
 * - With two-factor authentication on, an acting admin who has a second factor or no local
 *   password spends a step-up for `users.credentials` naming the target. With it off, nothing
 *   more is asked.
 *
 * `target` is the stored user, with its roles. Resolves to a function that answers the request
 * with the refusal, or null when the link may be issued. A missing or unusable step-up throws.
 */
export const checkInvitationLinkRegeneration = async (
  ctx: Context,
  target: AdminUser
): Promise<(() => unknown) | null> => {
  if (getCallingAdminToken(ctx) !== null) {
    return () => ctx.forbidden('An API token cannot issue an invitation link');
  }

  const actor = ctx.state.user as AdminUser;

  if (hasSuperAdminRole(target) && !hasSuperAdminRole(actor)) {
    return () => ctx.forbidden('Only a super admin can issue an invitation link for a super admin');
  }

  await consumeStepUpIfRequired(ctx, actor, 'users.credentials', target);

  return null;
};

/**
 * Who may create a user (`POST /users`), with two-factor authentication on. A new user arrives with
 * roles and, unless they register through SSO, an invitation link: what a role change and a new
 * invitation link on an existing user are checked for. So creating one is held to the same rules:
 *
 * - An admin API token cannot create a user.
 * - An acting admin who has a second factor or no local password spends a step-up for
 *   `users.create`.
 *
 * The step-up names no subject, as the user has no id until it is created. `users.create` is its
 * own action rather than `users.credentials` without a subject, so a token obtained to create a
 * user cannot be spent on an existing user's credentials, nor the reverse.
 *
 * With the feature off nothing is checked here, admin API tokens included, as before.
 *
 * Call it after the body is validated and before the user is saved. Resolves to a function that
 * answers the request with the refusal, or null when the user may be created. A missing or
 * unusable step-up throws.
 */
export const checkUserCreation = async (ctx: Context): Promise<(() => unknown) | null> => {
  if (!getService('mfa').isEnabled()) {
    return null;
  }

  if (getCallingAdminToken(ctx) !== null) {
    return () => ctx.forbidden('An API token cannot create a user');
  }

  await consumeStepUpIfRequired(ctx, ctx.state.user as AdminUser, 'users.create');

  return null;
};

/**
 * Spends the actor's step-up for `action` (naming `target`, for `users.credentials`), when
 * two-factor authentication is on and the actor has a second factor or no local password. With
 * the feature off nothing changes: no step-up can be obtained then.
 */
const consumeStepUpIfRequired = async (
  ctx: Context,
  actor: AdminUser,
  ...[action, target]: ['users.credentials', AdminUser] | ['users.create']
): Promise<void> => {
  const mfa = getService('mfa');
  if (!mfa.isEnabled()) {
    return;
  }
  if (actor.password && !(await mfa.isEnrolled(String(actor.id)))) {
    return;
  }
  await mfa.consumeStepUp(ctx, action, target ? { subjectId: target.id } : {});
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
