import type { Context } from 'koa';

import { get, has, pick } from 'lodash';
import { subject as asSubject } from '@casl/ability';
import { errors } from '@strapi/utils';
import {
  validateUserCreationInput,
  validateUserUpdateInput,
  validateUsersDeleteInput,
} from '../validation/user';
import { parseRouteId } from '../utils/route-id';
import { getService } from '../utils';
import { normalizeEmail } from '../utils/normalize-email';
import {
  afterUserCredentialChange,
  checkInvitationLinkRegeneration,
  checkUserCreation,
  checkUserCredentialChange,
} from '../utils/user-credential-change';
import {
  Create,
  DeleteMany,
  DeleteOne,
  FindAll,
  FindOne,
  RegenerateRegistrationToken,
  Update,
  type AdminUserMfaState,
} from '../../../shared/contracts/user';
import { AdminUser } from '../../../shared/contracts/shared';
import type { MfaUserSummary } from '../services/mfa';
import { isRegistrationPending } from '../services/user';

const { ApplicationError } = errors;

/**
 * How much enforcement state the caller sees, and only while the feature is on. Those who can act
 * on it (unlock, reset) get all of it. Everyone else who can read users gets the lock alone: it is
 * a login state shown in the user status, so a read-only viewer should not see a locked account
 * as active.
 */
type MfaStateScope = 'none' | 'lock' | 'full';

const mfaStateScope = (ctx: Context): MfaStateScope => {
  if (!getService('mfa').isEnabled()) {
    return 'none';
  }

  return ctx.state.userAbility?.can('admin::users.update') ? 'full' : 'lock';
};

/**
 * The state `withMfaState` shows, for a page of users: two queries for the page, and none at all
 * when the scope shows nothing (with the flag off the models do not exist).
 */
const loadMfaState = async (
  users: AdminUser[],
  scope: MfaStateScope
): Promise<{ summaries: MfaUserSummary[]; required: boolean[] }> => {
  if (scope === 'none') {
    return { summaries: [], required: [] };
  }
  const mfa = getService('mfa');
  const [summaries, required] = await Promise.all([
    mfa.summariseUsers(users.map((user) => user.id)),
    scope === 'full' ? mfa.requiredForUsers(users) : Promise.resolve([]),
  ]);
  return { summaries, required };
};

/** Appended after sanitising, like `registrationToken` in `create`; never the secrets. */
const withMfaState = <T extends object>(
  sanitized: T,
  summary: MfaUserSummary | undefined,
  scope: MfaStateScope,
  required = false
): T & AdminUserMfaState => {
  if (scope === 'full') {
    return {
      ...sanitized,
      mfaEnabledAt: summary?.enabledAt ?? null,
      mfaGraceUntil: summary?.graceUntil ?? null,
      mfaLockedAt: summary?.lockedAt ?? null,
      mfaRequired: required,
      mfaFactors: summary?.factors ?? { totp: false, passkeys: 0 },
    };
  }

  if (scope === 'lock') {
    return { ...sanitized, mfaLockedAt: summary?.lockedAt ?? null };
  }

  return sanitized;
};

export default {
  async create(ctx: Context) {
    const { data: body, save } = await getService('form-extensions').internal_prepare('user', {
      body: (ctx.request as Create.Request).body,
      user: ctx.state.user,
      ability: ctx.state.userAbility,
    });
    const cleanData = { ...body, email: get(body, `email`, ``).toLowerCase() };

    await validateUserCreationInput(cleanData);

    const attributes = pick(cleanData, [
      'firstname',
      'lastname',
      'email',
      'roles',
      'preferedLanguage',
    ]);

    const userAlreadyExists = await getService('user').exists({
      email: attributes.email,
    });

    if (userAlreadyExists) {
      throw new ApplicationError('Email already taken');
    }

    // Last before the save, so a request refused above spends no step-up
    const refuse = await checkUserCreation(ctx);
    if (refuse !== null) {
      return refuse();
    }

    const createdUser = await save(
      () => getService('user').create(attributes),
      (created) => getService('user').deleteById(created.id)
    );

    const userInfo = getService('user').sanitizeUser(createdUser);

    // Note: We need to assign manually the registrationToken to the
    // final user payload so that it's not removed in the sanitation process.
    Object.assign(userInfo, { registrationToken: createdUser.registrationToken });

    // Send 201 created
    ctx.created({ data: userInfo } satisfies Create.Response);
  },

  async find(ctx: Context) {
    const userService = getService('user');

    const permissionsManager = strapi.service('admin::permission').createPermissionsManager({
      ability: ctx.state.userAbility,
      model: 'admin::user',
    });

    // Plugin list filters, read by the plugins that registered them
    const { plugins: _plugins, ...query } = ctx.query;

    await permissionsManager.validateQuery(query);
    const sanitizedQuery = await permissionsManager.sanitizeQuery(query);

    // @ts-expect-error update the service type
    const { results, pagination } = await userService.findPage(sanitizedQuery);

    const mfaScope = mfaStateScope(ctx);
    const { summaries, required } = await loadMfaState(results, mfaScope);

    ctx.body = {
      data: {
        results: results.map((user: AdminUser, index: number) =>
          withMfaState(userService.sanitizeUser(user), summaries[index], mfaScope, required[index])
        ),
        pagination,
      },
    } satisfies FindAll.Response;
  },

  async findOne(ctx: Context) {
    const { id } = ctx.params as FindOne.Params;

    const user = await getService('user').findOne(id);

    if (!user) {
      return ctx.notFound('User does not exist');
    }

    const sanitized = getService('user').sanitizeUser(user as AdminUser);
    const mfaScope = mfaStateScope(ctx);
    const {
      summaries: [summary],
      required: [required],
    } = await loadMfaState([user as AdminUser], mfaScope);
    const data: FindOne.Response['data'] = {
      ...withMfaState(sanitized, summary, mfaScope, required),
      isRegistrationPending: isRegistrationPending(user as AdminUser),
    };

    ctx.body = { data } satisfies FindOne.Response;
  },

  async regenerateRegistrationToken(ctx: Context) {
    const id = parseRouteId((ctx.params as RegenerateRegistrationToken.Params).id);

    if (id === null) {
      return ctx.notFound('User does not exist');
    }

    const target = (await getService('user').findOne(id)) as AdminUser | null;

    if (target === null) {
      return ctx.notFound('User does not exist');
    }

    // The route checks the action; this checks it against this user, so a condition on the
    // permission applies as well
    if (!ctx.state.userAbility?.can('admin::users.update', asSubject('admin::user', target))) {
      return ctx.forbidden();
    }

    // Before the step-up, so a request that will be refused anyway spends no token
    if (!isRegistrationPending(target)) {
      throw new ApplicationError('This user has already registered');
    }

    const refuse = await checkInvitationLinkRegeneration(ctx, target);

    if (refuse !== null) {
      return refuse();
    }

    const { registrationToken, registrationTokenExpiresAt } =
      await getService('user').regenerateRegistrationToken(id);

    ctx.body = {
      data: {
        registrationToken,
        registrationTokenExpiresAt: registrationTokenExpiresAt.toISOString(),
      },
    } satisfies RegenerateRegistrationToken.Response;
  },

  async update(ctx: Context) {
    const id = parseRouteId((ctx.params as Update.Params).id);

    if (id === null || !(await getService('user').exists({ id }))) {
      return ctx.notFound('User does not exist');
    }

    const { data: body, save } = await getService('form-extensions').internal_prepare('user', {
      body: (ctx.request as Update.Request).body,
      user: ctx.state.user,
      ability: ctx.state.userAbility,
      entityId: id,
    });
    const normalized = normalizeEmail(body);

    await validateUserUpdateInput(normalized);

    const { currentPassword, ...data } = normalized;
    const { refuse, ...credentialChange } = await checkUserCredentialChange(
      ctx,
      id,
      data,
      currentPassword
    );

    if (refuse !== null) {
      return refuse();
    }

    if (has(data, 'email')) {
      const uniqueEmailCheck = await getService('user').exists({
        id: { $ne: id },
        email: data.email,
      });

      if (uniqueEmailCheck) {
        throw new ApplicationError('A user with this email address already exists');
      }
    }

    const updatedUser = await save(() => getService('user').updateById(id, data));

    if (!updatedUser) {
      return ctx.notFound('User does not exist');
    }

    await afterUserCredentialChange(id, credentialChange, data.email);

    ctx.body = {
      data: getService('user').sanitizeUser(updatedUser),
    } satisfies Update.Response;
  },

  async deleteOne(ctx: Context) {
    const { id } = ctx.params as DeleteOne.Params;
    const user = ctx.state.user as AdminUser | undefined;

    if (user && user.id === id) {
      throw new ApplicationError('You cannot delete your own user');
    }

    const deletedUser = await getService('user').deleteById(id);

    if (!deletedUser) {
      return ctx.notFound('User not found');
    }

    return ctx.deleted({
      data: getService('user').sanitizeUser(deletedUser),
    } satisfies DeleteOne.Response);
  },

  /**
   * Delete several users
   * @param ctx - koa context
   */
  async deleteMany(ctx: Context) {
    const { body } = ctx.request as DeleteMany.Request;
    const user = ctx.state.user as AdminUser | undefined;
    await validateUsersDeleteInput(body);
    const idsSet = new Set(body.ids);

    // Prevent self-deletion
    if (user && idsSet.has(user.id)) {
      throw new ApplicationError('You cannot delete your own user');
    }
    const users = await getService('user').deleteByIds(body.ids);

    const sanitizedUsers = users.map(getService('user').sanitizeUser);

    return ctx.deleted({
      data: sanitizedUsers,
    } satisfies DeleteMany.Response);
  },
};
