import type { Data } from '@strapi/types';
import type {
  MfaEnforcement,
  MfaEnforcementMode,
} from '../../../shared/contracts/security-settings';
import { readAdminStoreValue } from '../mfa/admin-store';
import { readMfaEnforcement } from '../mfa/settings';
import type { MfaContext } from './mfa-context';
import type { MfaFactors } from './mfa-factors';
import type { AdminUserRow } from './mfa-types';

/**
 * Who the enforcement policy requires a second factor of: the stored mode, the required roles
 * and the exemptions (no local password, an SSO-locked role).
 */
export const createMfaRequirement = (
  {
    strapi,
    isEnabled,
    userQuery,
    roleRequirementQuery,
  }: Pick<MfaContext, 'strapi' | 'isEnabled' | 'userQuery' | 'roleRequirementQuery'>,
  { usableFactorUserIds }: Pick<MfaFactors, 'usableFactorUserIds'>
) => {
  /** The roles whose holders `optional` enforcement requires. */
  const readRequiredRoleIds = async (): Promise<Set<string>> => {
    const rows = (await roleRequirementQuery().findMany({ select: ['roleId'] })) as Array<{
      roleId: Data.ID;
    }>;
    return new Set(rows.map((row) => String(row.roleId)));
  };

  /** Memoised onto the row: `isMfaRequiredFor` can need roles twice in one call and both reads
   * must agree. */
  const loadRoles = async (user: AdminUserRow): Promise<Array<{ id: Data.ID }>> => {
    if (Array.isArray(user.roles)) {
      return user.roles;
    }
    const loaded = await userQuery().load(user, 'roles', { select: ['id'] });
    const roles = Array.isArray(loaded) ? loaded : [];
    user.roles = roles;
    return roles;
  };

  /** The EE SSO-locked role ids, or none when SSO is not licensed. Read once per decision batch:
   * `enforcementImpact` walks every user, and a store read each was an N+1 on `core_store`. */
  const readSsoLockedRoles = async (): Promise<Array<string | number>> => {
    if (!strapi.ee.features.isEnabled('sso')) {
      return [];
    }

    const auth = (await readAdminStoreValue(strapi, 'auth')) as
      { providers?: { ssoLockedRoles?: Array<string | number> } } | null | undefined;
    return auth?.providers?.ssoLockedRoles ?? [];
  };

  /** Mirrors `ee/server/src/utils/sso-lock.ts` (CE cannot import from `ee/`) **including its
   * uncoerced `lockedId === String(role.id)` comparison**: widening it would exempt from MFA a
   * password-holding user EE never actually locked out of local login. */
  const isExemptGiven = async (
    user: AdminUserRow,
    lockedRoles: Array<string | number>
  ): Promise<boolean> => {
    if (!user.password) {
      return true;
    }
    if (lockedRoles.length === 0) {
      return false;
    }

    const roles = await loadRoles(user);
    return lockedRoles.some((lockedId) => roles.some((role) => lockedId === String(role.id)));
  };

  /**
   * The roles whose every holder is exempt: the SSO-locked ones, matched as `isExemptGiven` does
   * (only a string id ever equals `String(role.id)`). The roles pages use it so they do not call a
   * role required when the users list, which reads `requiredForUsers`, says its users are not.
   */
  const exemptRoleIds = async (): Promise<string[]> =>
    (await readSsoLockedRoles()).filter((id): id is string => typeof id === 'string');

  const isExemptFromMfa = async (user: AdminUserRow): Promise<boolean> =>
    // No store read for a password-less account: it is exempt whatever SSO says.
    !user.password || isExemptGiven(user, await readSsoLockedRoles());

  const holdsRequiredRole = async (user: AdminUserRow, required: Set<string>) =>
    (await loadRoles(user)).some((role) => required.has(String(role.id)));

  const isMfaRequiredFor = async (
    user: AdminUserRow,
    enforcement?: MfaEnforcement
  ): Promise<boolean> => {
    if (!isEnabled()) {
      return false;
    }

    if (await isExemptFromMfa(user)) {
      return false;
    }

    const { mode } = enforcement ?? (await readMfaEnforcement(strapi));
    if (mode === 'off') {
      return false;
    }
    if (mode === 'required') {
      return true;
    }

    return holdsRequiredRole(user, await readRequiredRoleIds());
  };

  /**
   * `isMfaRequiredFor` for a page of users, with the enforcement settings, the required roles and
   * the SSO-locked roles read once rather than once per row. For the users list, which shows a
   * required account that has not started its grace period yet.
   */
  const requiredForUsers = async (users: AdminUserRow[]): Promise<boolean[]> => {
    if (!isEnabled() || users.length === 0) {
      return users.map(() => false);
    }

    const { mode } = await readMfaEnforcement(strapi);
    if (mode === 'off') {
      return users.map(() => false);
    }

    const lockedRoles = await readSsoLockedRoles();
    const required = mode === 'optional' ? await readRequiredRoleIds() : new Set<string>();
    return Promise.all(
      users.map(async (user) => {
        if (await isExemptGiven(user, lockedRoles)) {
          return false;
        }
        if (mode === 'required') {
          return true;
        }
        return holdsRequiredRole(user, required);
      })
    );
  };

  /**
   * How many active accounts a proposed enforcement would put on the clock, and how many of those
   * already hold a factor they can use (`hasUsableFactor`). Read before raising enforcement, so the administrator sees the blast
   * radius before the click rather than after it.
   *
   * Decided per user with the same rules `isMfaRequiredFor` applies -- an account with no local
   * password is exempt, and so is one holding an SSO-locked role -- but against the *proposed*
   * roles rather than the stored ones. Iterated in memory: admin user tables are small, and
   * exact parity with the enforcement path matters more than a clever query that could drift
   * from it. Inactive accounts cannot sign in at all, so they are nobody's problem here.
   *
   * Only the accounts this change adds are counted: an account the stored settings already
   * require was asked before and is not asked again. Counting everyone the proposal covers made
   * requiring a role with no users report the users of the roles already required.
   */
  const enforcementImpact = async (proposal: {
    mode: MfaEnforcementMode;
    requiredRoles: string[];
  }): Promise<{ affected: number; enrolled: number }> => {
    if (proposal.mode === 'off') {
      return { affected: 0, enrolled: 0 };
    }

    const { mode: currentMode } = await readMfaEnforcement(strapi);
    if (currentMode === 'required') {
      return { affected: 0, enrolled: 0 };
    }

    const users = (await userQuery().findMany({
      where: { isActive: true },
      select: ['id', 'password'],
      populate: { roles: { select: ['id'] } },
    })) as AdminUserRow[];

    const enrolledIds = await usableFactorUserIds(users.map((user) => user.id));

    const required = new Set(proposal.requiredRoles.map(String));
    const storedRequired = currentMode === 'optional' ? await readRequiredRoleIds() : new Set();
    const lockedRoles = await readSsoLockedRoles();
    let affected = 0;
    let enrolled = 0;

    for (const user of users) {
      if (await isExemptGiven(user, lockedRoles)) {
        continue;
      }
      const roles = Array.isArray(user.roles) ? user.roles : [];
      const subject =
        proposal.mode === 'required' || roles.some((role) => required.has(String(role.id)));
      const alreadyRequired = roles.some((role) => storedRequired.has(String(role.id)));
      if (!subject || alreadyRequired) {
        continue;
      }
      affected += 1;
      if (enrolledIds.has(String(user.id))) {
        enrolled += 1;
      }
    }

    return { affected, enrolled };
  };

  return {
    exemptRoleIds,
    isExemptFromMfa,
    isMfaRequiredFor,
    requiredForUsers,
    enforcementImpact,
  };
};

export type MfaRequirement = ReturnType<typeof createMfaRequirement>;
