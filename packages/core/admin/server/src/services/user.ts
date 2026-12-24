import _, { defaults } from 'lodash';

import { arrays, errors, emitAudit } from '@strapi/utils';
import type { Data } from '@strapi/types';
import { createUser, hasSuperAdminRole } from '../domain/user';
import constants from './constants';
import {
  AUDITED_EVENTS,
  LEGACY_USER_EVENTS,
  emitAdminUserCreated,
  emitAdminUserDeleted,
  emitAdminUserUpdateAudits,
  toAdminUserEvent,
  touchesTrackedFields,
} from '../audit-logs/admin-users';
import type {
  AdminUser,
  AdminRole,
  AdminUserCreationPayload,
  SanitizedAdminUser,
  SanitizedAdminRole,
  AdminUserUpdatePayload,
} from '../../../shared/contracts/shared';
import { password as passwordValidator } from '../validation/common-validators';
import { getService } from '../utils';
import type { AdminRoleWithUsersCount } from './role';
import { sha256Hex as hashToken } from '../utils/hash';
import { expiresInToSeconds } from './token';

const { SUPER_ADMIN_CODE } = constants;

const { ApplicationError, NotFoundError, ValidationError } = errors;

/**
 * Default lifetime of an invitation (registration) link. Overridable via
 * `admin.auth.registrationToken.expiresIn` (number of seconds or a shorthand like '48h', '7d').
 */
export const DEFAULT_REGISTRATION_TOKEN_EXPIRES_IN = '7d';

/**
 * Resolve the registration token lifetime, in milliseconds, from config.
 * Falls back to {@link DEFAULT_REGISTRATION_TOKEN_EXPIRES_IN} for unset or invalid values.
 */
const getRegistrationTokenTTL = (): number => {
  const configured = strapi.config.get(
    'admin.auth.registrationToken.expiresIn',
    DEFAULT_REGISTRATION_TOKEN_EXPIRES_IN
  );
  const parsed = expiresInToSeconds(configured);
  // A zero or negative lifetime would make every new link expire at once: use the default.
  const seconds =
    parsed !== undefined && parsed > 0
      ? parsed
      : (expiresInToSeconds(DEFAULT_REGISTRATION_TOKEN_EXPIRES_IN) as number);
  return seconds * 1000;
};

/**
 * A new invitation token. The plaintext goes into the invitation link and is handed out once;
 * the database stores only its sha256 and an expiry.
 */
const issueRegistrationToken = (token: string = getService('token').createToken()) => {
  return {
    token,
    stored: {
      registrationToken: hashToken(token),
      registrationTokenExpiresAt: new Date(Date.now() + getRegistrationTokenTTL()),
    },
  };
};

/**
 * Where clause matching the user a plaintext registration token belongs to, while it is unexpired.
 * An unknown token and an expired one both match nothing, so callers answer them the same way.
 */
const registrationTokenWhere = (registrationToken: string) => ({
  registrationToken: hashToken(registrationToken),
  registrationTokenExpiresAt: { $gt: new Date() },
});

const sanitizeUserRoles = (role: AdminRole): SanitizedAdminRole =>
  _.pick(role, ['id', 'name', 'description', 'code']);

/**
 * Get the super admin role with its users count.
 * Throws when the role doesn't exist, as the operation depends on it.
 */
const getSuperAdminRoleOrThrow = async (): Promise<AdminRoleWithUsersCount> => {
  // The role lookup resolves to null when the role doesn't exist
  const superAdminRole: AdminRoleWithUsersCount | null =
    await getService('role').getSuperAdminWithUsersCount();

  if (superAdminRole === null) {
    throw new ApplicationError("Cannot proceed because the super admin role doesn't exist.");
  }

  return superAdminRole;
};

const getSessionManager = () => {
  const manager = strapi.sessionManager;
  return manager ?? null;
};

/**
 * Remove private user fields
 * @param  user - user to sanitize
 */
const sanitizeUser = (user: AdminUser): SanitizedAdminUser => {
  return {
    ..._.omit(user, [
      'password',
      'resetPasswordToken',
      'resetPasswordTokenExpiresAt',
      'registrationToken',
      'registrationTokenExpiresAt',
      'roles',
    ]),
    roles: user.roles && user.roles.map(sanitizeUserRoles),
  };
};

/**
 * Create and save a user in database.
 *
 * Unless `attributes.registrationToken` is null (a user who needs no invitation), the user gets an
 * invitation token, the one given or a new one: its hash and expiry are stored, and the returned
 * user carries the plaintext in `registrationToken`, the only time it can be read.
 * @param attributes A partial user object
 */
const createUserInDatabase = async (
  // isActive is added in the controller, it's not sent by the API.
  attributes: Partial<AdminUserCreationPayload> & { isActive?: true }
): Promise<AdminUser> => {
  const invitation =
    attributes.registrationToken === null
      ? null
      : issueRegistrationToken(attributes.registrationToken);

  const userInfo = {
    ...attributes,
    ...(invitation
      ? invitation.stored
      : { registrationToken: null, registrationTokenExpiresAt: null }),
  };

  if (_.has(attributes, 'password')) {
    userInfo.password = await getService('auth').hashPassword(attributes.password!);
  }

  const user = createUser(userInfo);

  const createdUser: AdminUser = await strapi.db
    .query('admin::user')
    .create({ data: user, populate: ['roles'] });

  return invitation ? { ...createdUser, registrationToken: invitation.token } : createdUser;
};

const emitUserCreated = async (user: AdminUser) => {
  getService('metrics').sendDidInviteUser();

  strapi.eventHub.emit(LEGACY_USER_EVENTS.CREATE, { user: sanitizeUser(user) });
  await emitAdminUserCreated({ strapi }, user);
};

const create = async (
  // isActive is added in the controller, it's not sent by the API.
  attributes: Partial<AdminUserCreationPayload> & { isActive?: true }
): Promise<AdminUser> => {
  const createdUser = await createUserInDatabase(attributes);

  await emitUserCreated(createdUser);

  return createdUser;
};

const createFirstAdmin = async (
  attributes: Omit<Partial<AdminUserCreationPayload>, 'registrationToken' | 'isActive' | 'roles'>
): Promise<AdminUser> => {
  const createdUser = await strapi.db.transaction(async ({ trx }) => {
    // Serialize first-admin creation across processes by locking a stable role row.
    // SQLite ignores FOR UPDATE, but falls back to its single-writer transaction behavior.
    const superAdminRole = await strapi.db
      .queryBuilder('admin::role')
      .select(['id'])
      .where({ code: SUPER_ADMIN_CODE })
      .first()
      .transacting(trx)
      .forUpdate()
      .execute<AdminRole | undefined>();

    if (!superAdminRole) {
      throw new ApplicationError(
        "Cannot register the first admin because the super admin role doesn't exist."
      );
    }

    const hasAdmin = await exists();

    if (hasAdmin) {
      throw new ApplicationError('You cannot register a new super admin');
    }

    return createUserInDatabase({
      ...attributes,
      registrationToken: null,
      isActive: true,
      roles: [superAdminRole.id],
    });
  });

  await emitUserCreated(createdUser);

  return createdUser;
};

/**
 * Update a user in database
 * @param id query params to find the user to update
 * @param attributes A partial user object
 * @returns the updated user, or null when no user has this id
 */
const updateById = async (
  id: Data.ID,
  attributes: Partial<AdminUserUpdatePayload>
): Promise<AdminUser | null> => {
  // Check at least one super admin remains
  if (_.has(attributes, 'roles')) {
    const lastAdminUser = await isLastSuperAdminUser(id);
    const superAdminRole = await getSuperAdminRoleOrThrow();
    const willRemoveSuperAdminRole = !arrays.includesString(attributes.roles!, superAdminRole.id);

    if (lastAdminUser && willRemoveSuperAdminRole) {
      throw new ValidationError('You must have at least one user with super admin role.');
    }
  }

  // cannot disable last super admin
  if (attributes.isActive === false) {
    const lastAdminUser = await isLastSuperAdminUser(id);
    if (lastAdminUser) {
      throw new ValidationError('You must have at least one user with super admin role.');
    }
  }

  // The audit log records what changed, so it needs the row before the write
  const previous = touchesTrackedFields(attributes)
    ? await strapi.db.query('admin::user').findOne({ where: { id }, populate: ['roles'] })
    : null;

  // hash password if a new one is sent
  if (_.has(attributes, 'password')) {
    const hashedPassword = await getService('auth').hashPassword(attributes.password!);

    const updatedUser = await strapi.db.query('admin::user').update({
      where: { id },
      data: {
        ...attributes,
        password: hashedPassword,
      },
      populate: ['roles'],
    });

    // The update resolves null when no user has this id
    if (updatedUser !== null) {
      strapi.eventHub.emit(LEGACY_USER_EVENTS.UPDATE, { user: sanitizeUser(updatedUser) });
      await emitAdminUserUpdateAudits({ strapi }, { previous, updated: updatedUser, attributes });
    }

    return updatedUser;
  }

  const updatedUser = await strapi.db.query('admin::user').update({
    where: { id },
    data: attributes,
    populate: ['roles'],
  });

  if (updatedUser) {
    strapi.eventHub.emit(LEGACY_USER_EVENTS.UPDATE, { user: sanitizeUser(updatedUser) });
    await emitAdminUserUpdateAudits({ strapi }, { previous, updated: updatedUser, attributes });
  }

  return updatedUser;
};

/**
 * Writes a password hashed earlier, with the events and audits of a password change. For a reset
 * of a two-factor account, which commits the new password only once the second factor passed.
 */
const setPasswordHash = async (id: Data.ID, passwordHash: string): Promise<AdminUser> => {
  const previous = await strapi.db
    .query('admin::user')
    .findOne({ where: { id }, populate: ['roles'] });
  const updatedUser = await strapi.db.query('admin::user').update({
    where: { id },
    data: { password: passwordHash },
    populate: ['roles'],
  });

  strapi.eventHub.emit(LEGACY_USER_EVENTS.UPDATE, { user: sanitizeUser(updatedUser) });
  await emitAdminUserUpdateAudits(
    { strapi },
    { previous, updated: updatedUser, attributes: { password: passwordHash } }
  );

  return updatedUser;
};

/**
 * Reset a user password by email. (Used in admin:reset CLI)
 * @param email - user email
 * @param password - new password
 */
const resetPasswordByEmail = async (email: string, password: string) => {
  const user = await strapi.db
    .query('admin::user')
    .findOne({ where: { email }, populate: ['roles'] });

  if (!user) {
    throw new Error(`User not found for email: ${email}`);
  }

  try {
    await passwordValidator.validate(password);
  } catch {
    throw new ValidationError(
      'Invalid password. Expected a minimum of 8 characters with at least one number and one uppercase letter'
    );
  }

  await updateById(user.id, { password });
};

/**
 * Check if a user is the last super admin
 * @param userId user's id to look for
 */
const isLastSuperAdminUser = async (userId: Data.ID): Promise<boolean> => {
  const user = (await findOne(userId)) as AdminUser | null;
  if (!user) return false;

  const superAdminRole: AdminRoleWithUsersCount | null =
    await getService('role').getSuperAdminWithUsersCount();

  // Without a super admin role, no user can be the last super admin
  if (superAdminRole === null) {
    return false;
  }

  return superAdminRole.usersCount === 1 && hasSuperAdminRole(user);
};

/**
 * Check if a user is the first super admin
 * @param userId user's id to look for
 */
const isFirstSuperAdminUser = async (userId: Data.ID): Promise<boolean> => {
  const currentUser = (await findOne(userId)) as AdminUser | null;

  if (!currentUser || !hasSuperAdminRole(currentUser)) return false;

  const [oldestUser] = await strapi.db.query('admin::user').findMany({
    populate: {
      roles: {
        where: {
          code: { $eq: SUPER_ADMIN_CODE },
        },
      },
    },
    orderBy: { createdAt: 'asc' },
    limit: 1,
    select: ['id'],
  });

  return oldestUser.id === currentUser.id;
};

/**
 * Check if a user with specific attributes exists in the database
 * @param attributes A partial user object
 */
const exists = async (attributes = {} as unknown): Promise<boolean> => {
  return (await strapi.db.query('admin::user').count({ where: attributes })) > 0;
};

/**
 * Returns a user registration info
 * @param registrationToken - a user registration token
 * @returns - Returns user email, firstname and lastname
 */
const findRegistrationInfo = async (
  registrationToken: string
): Promise<Pick<AdminUser, 'email' | 'firstname' | 'lastname'> | undefined> => {
  const user = await strapi.db
    .query('admin::user')
    .findOne({ where: registrationTokenWhere(registrationToken) });

  if (!user) {
    return undefined;
  }

  return _.pick(user, ['email', 'firstname', 'lastname']);
};

/**
 * The user a registration token belongs to, while it is unexpired, or null. Reads only: the
 * registration controller runs its two-factor checks on this user before `register` saves.
 * @param registrationToken - a user registration token
 */
const findByRegistrationToken = async (registrationToken: string): Promise<AdminUser | null> => {
  return strapi.db
    .query('admin::user')
    .findOne({ where: registrationTokenWhere(registrationToken) });
};

/**
 * Registers a user based on a registrationToken and some informations to update
 * @param params
 * @param params.registrationToken registration token
 * @param params.userInfo user info
 */
const register = async ({
  registrationToken,
  userInfo,
}: {
  registrationToken: string;
  userInfo: Partial<AdminUser>;
}) => {
  const matchingUser = await strapi.db
    .query('admin::user')
    .findOne({ where: registrationTokenWhere(registrationToken) });

  if (!matchingUser) {
    throw new ValidationError('Invalid registration info');
  }

  const registeredUser = await getService('user').updateById(matchingUser.id, {
    password: userInfo.password,
    firstname: userInfo.firstname,
    lastname: userInfo.lastname,
    registrationToken: null,
    registrationTokenExpiresAt: null,
    isActive: true,
  });

  // null when the account was deleted after the registration token lookup
  if (registeredUser === null) {
    throw new ValidationError('Invalid registration info');
  }

  await emitAudit({ strapi }, AUDITED_EVENTS.INVITE_ACCEPT, toAdminUserEvent(registeredUser));

  return registeredUser;
};

/**
 * Whether a user has never completed their invitation: inactive, with no local password, and still
 * holding an invitation token (expired or not). Registering clears the token, and a user created
 * without an invitation (SSO, the first admin) never had one, so neither is pending: a new link is
 * only ever issued to a user who has never signed in.
 */
export const isRegistrationPending = (
  user: Pick<AdminUser, 'isActive' | 'password' | 'registrationToken'>
): boolean => user.isActive !== true && !user.password && user.registrationToken != null;

/**
 * Issue a new invitation link for a user who has not registered yet, replacing the previous one,
 * which stops working. The plaintext token is returned once and cannot be read back later.
 * @param id - the user id
 */
const regenerateRegistrationToken = async (
  id: Data.ID
): Promise<{ registrationToken: string; registrationTokenExpiresAt: Date }> => {
  const user = await strapi.db.query('admin::user').findOne({
    where: { id },
    select: ['id', 'email', 'isActive', 'password', 'registrationToken'],
  });

  if (!user) {
    throw new NotFoundError('User does not exist');
  }

  if (!isRegistrationPending(user)) {
    throw new ApplicationError('This user has already registered');
  }

  const { token, stored } = issueRegistrationToken();

  await strapi.db.query('admin::user').update({ where: { id }, data: stored });

  await emitAudit({ strapi }, AUDITED_EVENTS.INVITE_REGENERATE, {
    ...toAdminUserEvent(user),
    expiresAt: stored.registrationTokenExpiresAt,
  });

  return {
    registrationToken: token,
    registrationTokenExpiresAt: stored.registrationTokenExpiresAt,
  };
};

/**
 * Find one user
 */
const findOne = async (id: Data.ID, populate = ['roles']) => {
  return strapi.db.query('admin::user').findOne({ where: { id }, populate });
};

/**
 * Find one user by its email
 * @param email
 * @param populate
 * @returns
 */
const findOneByEmail = async (email: string, populate = []) => {
  return strapi.db.query('admin::user').findOne({
    where: { email: { $eqi: email } },
    populate,
  });
};

/** Find many users (paginated)
 * @param params
 */
const findPage = async (params = {}): Promise<unknown> => {
  const query = strapi
    .get('query-params')
    .transform('admin::user', defaults({}, params, { populate: ['roles'] }));

  return strapi.db.query('admin::user').findPage(query);
};

/** Delete a user
 * @param id id of the user to delete
 */
const deleteById = async (id: Data.ID): Promise<AdminUser | null> => {
  // Check at least one super admin remains
  const userToDelete: AdminUser | null = await strapi.db.query('admin::user').findOne({
    where: { id },
    populate: ['roles'],
  });

  if (!userToDelete) {
    return null;
  }

  if (userToDelete) {
    if (userToDelete.roles.some((r) => r.code === SUPER_ADMIN_CODE)) {
      const superAdminRole = await getSuperAdminRoleOrThrow();
      if (superAdminRole.usersCount === 1) {
        throw new ValidationError('You must have at least one user with super admin role.');
      }
    }
  }

  const deletedUser = await strapi.db
    .query('admin::user')
    .delete({ where: { id }, populate: ['roles'] });

  // Invalidate all sessions for the deleted user
  const sessionManager = getSessionManager();
  if (sessionManager && sessionManager.hasOrigin('admin')) {
    await sessionManager('admin').invalidateRefreshToken(String(id));
  }

  strapi.eventHub.emit(LEGACY_USER_EVENTS.DELETE, { user: sanitizeUser(deletedUser) });
  await emitAdminUserDeleted({ strapi }, deletedUser);

  return deletedUser;
};

/** Delete a user
 * @param ids ids of the users to delete
 */
const deleteByIds = async (ids: (string | number)[]): Promise<AdminUser[]> => {
  // Check at least one super admin remains
  const superAdminRole = await getSuperAdminRoleOrThrow();
  const nbOfSuperAdminToDelete = await strapi.db.query('admin::user').count({
    where: {
      id: ids,
      roles: { id: superAdminRole.id },
    },
  });

  if (superAdminRole.usersCount === nbOfSuperAdminToDelete) {
    throw new ValidationError('You must have at least one user with super admin role.');
  }

  const deletedUsers = [] as AdminUser[];
  for (const id of ids) {
    const deletedUser: AdminUser | null = await strapi.db.query('admin::user').delete({
      where: { id },
      populate: ['roles'],
    });

    // The ID matches no user (e.g. deleted in the meantime): nothing to clean up or report
    if (deletedUser === null) {
      continue;
    }

    // Invalidate all sessions for the deleted user
    const sessionManager = getSessionManager();
    if (sessionManager && sessionManager.hasOrigin('admin')) {
      await sessionManager('admin').invalidateRefreshToken(String(id));
    }

    deletedUsers.push(deletedUser);
  }

  strapi.eventHub.emit(LEGACY_USER_EVENTS.DELETE, {
    users: deletedUsers.map((deletedUser) => sanitizeUser(deletedUser)),
  });

  for (const deletedUser of deletedUsers) {
    await emitAdminUserDeleted({ strapi }, deletedUser);
  }

  return deletedUsers;
};

/** Count the users that don't have any associated roles
 */
const countUsersWithoutRole = async (): Promise<number> => {
  return strapi.db.query('admin::user').count({
    where: {
      roles: {
        id: { $null: true },
      },
    },
  });
};

/**
 * Count the number of users based on search params
 * @param params params used for the query
 */
const count = async (where = {}): Promise<number> => {
  return strapi.db.query('admin::user').count({ where });
};

/**
 * Assign some roles to several users
 */
const assignARoleToAll = async (roleId: Data.ID): Promise<void> => {
  const users = await strapi.db.query('admin::user').findMany({
    select: ['id'],
    where: {
      roles: { id: { $null: true } },
    },
  });

  await Promise.all(
    users.map((user) => {
      return strapi.db.query('admin::user').update({
        where: { id: user.id },
        data: { roles: [roleId] },
      });
    })
  );
};

/** Display a warning if some users don't have at least one role
 */
const displayWarningIfUsersDontHaveRole = async (): Promise<void> => {
  const count = await countUsersWithoutRole();

  if (count > 0) {
    strapi.log.warn(`Some users (${count}) don't have any role.`);
  }
};

/** Returns an array of interface languages currently used by users
 */
const getLanguagesInUse = async (): Promise<string[]> => {
  const users = await strapi.db.query('admin::user').findMany({ select: ['preferedLanguage'] });

  return users.map((user) => user.preferedLanguage || 'en');
};
export default {
  setPasswordHash,
  create,
  createFirstAdmin,
  updateById,
  exists,
  findRegistrationInfo,
  findByRegistrationToken,
  register,
  isRegistrationPending,
  regenerateRegistrationToken,
  sanitizeUser,
  findOne,
  findOneByEmail,
  findPage,
  deleteById,
  deleteByIds,
  countUsersWithoutRole,
  count,
  assignARoleToAll,
  displayWarningIfUsersDontHaveRole,
  resetPasswordByEmail,
  getLanguagesInUse,
  isFirstSuperAdminUser,
};
