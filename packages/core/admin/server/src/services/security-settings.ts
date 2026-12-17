import { errors } from '@strapi/utils';
import type { Core, Data } from '@strapi/types';
import type createMfaService from './mfa';
import type {
  MfaEnforcementMode,
  SecuritySettings,
  UpdateSecuritySettings,
} from '../../../shared/contracts/security-settings';
import { MFA_ERROR_CODES } from '../../../shared/utils/mfa-error-codes';
import { SUPER_ADMIN_CODE } from '../../../shared/utils/super-admin';
import { createMfaQuery } from '../mfa/query';
import { readSecurityPolicy, writeSecuritySettings } from '../mfa/settings';
import { ROLE_REQUIREMENT_UID, USER_STATE_UID } from '../mfa/models';
import {
  enforcedRoleIds,
  isPasskeysDisable,
  isSecurityDowngrade,
  isTrustedDevicesDowngrade,
} from '../../../shared/utils/security-downgrade';

const { ValidationError } = errors;

// The policy readers live in `mfa/settings`, which the mfa service reads too; re-exported here for
// the validation and the callers that know them from this module.
export {
  SECURITY_SETTINGS_KEY,
  MFA_ENFORCEMENT_MODES,
  DEFAULT_MFA_ENFORCEMENT,
  MIN_GRACE_DAYS,
  MAX_GRACE_DAYS,
  DEFAULT_TRUSTED_DEVICES,
  MIN_TRUST_DAYS,
  MAX_TRUST_DAYS,
  DEFAULT_PASSKEYS,
  warnOnce,
  resetSecuritySettingsWarnings,
  readMfaEnforcement,
  readTrustedDeviceSettings,
  readPasskeySettings,
  readSecurityPolicy,
} from '../mfa/settings';
export type { StoredSecuritySettings, SecurityPolicy } from '../mfa/settings';

export const GUARD_MESSAGE = 'Enrol in two-factor authentication before requiring it for others';

/**
 * Pure, so it is cheap to evaluate twice: once outside the transaction to decide which credentials
 * to demand, and again inside against a re-read document.
 *
 * Without the second evaluation two saves race into a bypass. From `off`, a save raising to
 * `required` needs no credentials, and a concurrent one to `optional` reads the same `off` and
 * looks like a raise too. Whichever commits second has lowered the mode, unchallenged.
 */
const relaxingChanges = (
  previous: SecuritySettings,
  next: {
    mfa: { mode: MfaEnforcementMode; graceDays: number };
    requiredRoles: string[];
    trustedDevices: { enabled: boolean; days: number };
    passkeys: { enabled: boolean };
  }
) => {
  // The rules are shared with the admin client so its credential prompt cannot drift from them.
  const lowersEnforcement = isSecurityDowngrade(previous.mfa, {
    ...next.mfa,
    requiredRoles: next.requiredRoles,
  });
  const widensTrust = isTrustedDevicesDowngrade(previous.trustedDevices, next.trustedDevices);
  const disablesPasskeys = isPasskeysDisable(previous.passkeys, next.passkeys);

  return {
    lowersEnforcement,
    widensTrust,
    disablesPasskeys,
    any: lowersEnforcement || widensTrust || disablesPasskeys,
  };
};

type MfaService = ReturnType<typeof createMfaService>;

export interface SecuritySettingsDeps {
  strapi: Core.Strapi;
}

/**
 * Owner of the `security-settings` store document and of `admin::mfa-role-requirement`. The role
 * requirements are written only here -- never through the role API -- so the guard and the
 * downgrade re-authentication have exactly one place to live, and the Super Admin role (which the
 * role API refuses to edit at all) is handled like any other.
 */
export const createSecuritySettingsService = ({ strapi }: SecuritySettingsDeps) => {
  const roleQuery = () => strapi.db.query('admin::role');
  const userQuery = () => strapi.db.query('admin::user');
  const mfaQuery = createMfaQuery(strapi);
  const requirementQuery = () => mfaQuery(ROLE_REQUIREMENT_UID);
  const stateQuery = () => mfaQuery(USER_STATE_UID);
  // Resolved lazily through the injected instance: the mfa service reads these settings, so
  // neither can be handed to the other at construction time.
  const mfa = () => strapi.service('admin::mfa') as unknown as MfaService;

  const listRequiredRoleIds = async (): Promise<string[]> => {
    const rows = await requirementQuery().findMany({
      select: ['roleId'],
      orderBy: [{ roleId: 'asc' }],
    });
    return rows.map((row: { roleId: Data.ID }) => String(row.roleId));
  };

  /**
   * `optional` with no role flagged requires nobody, exactly like `off`, so it is reported as `off`
   * rather than as a configured state with nothing selected. Normalised here, on read, so a stored
   * `optional` from an install that predates the `off` default behaves the same. The stored value
   * is left alone: enforcement reads it, and nothing it decides changes.
   */
  const getSettings = async (): Promise<SecuritySettings> => {
    // The document once, the role requirements once
    const policy = await readSecurityPolicy(strapi);
    const requiredRoles = await listRequiredRoleIds();
    const mode =
      policy.mfa.mode === 'optional' && requiredRoles.length === 0 ? 'off' : policy.mfa.mode;

    return {
      mfa: { ...policy.mfa, mode, requiredRoles },
      trustedDevices: policy.trustedDevices,
      passkeys: policy.passkeys,
    };
  };

  /**
   * A grace stamp on an account this save newly requires is stale: it was set the last time the
   * account was required, and its clock kept running since. Left in place, the account is locked
   * at its next session with no warning, so such stamps are cleared and the next session starts a
   * fresh window. Stamps of accounts already required keep running, and locks are never touched.
   *
   * Newly required: everyone, when enforcement was `off` (its clocks were paused); when raising
   * `optional` to `required`, everyone who held no enforced role; and under `optional`, holders of
   * an added role who held no enforced role before.
   */
  const restartStaleGrace = async (
    current: { mode: MfaEnforcementMode; requiredRoles: string[] },
    nextMode: MfaEnforcementMode,
    nextRoles: string[]
  ): Promise<void> => {
    if (nextMode === 'off') {
      return;
    }
    const stale = { lockedAt: null, graceUntil: { $notNull: true } };

    if (current.mode === 'off') {
      await stateQuery().updateMany({ where: stale, data: { graceUntil: null } });
      return;
    }
    if (current.mode === 'required') {
      return;
    }

    const wasEnforced = new Set(current.requiredRoles.map(String));
    const added = new Set(nextRoles.map(String).filter((id) => !wasEnforced.has(id)));
    if (nextMode === 'optional' && added.size === 0) {
      return;
    }

    const gracedStates = (await stateQuery().findMany({
      where: stale,
      select: ['userId'],
    })) as Array<{ userId: Data.ID }>;
    if (gracedStates.length === 0) {
      return;
    }

    const graced = (await userQuery().findMany({
      where: { id: { $in: gracedStates.map((state) => state.userId) } },
      select: ['id'],
      populate: { roles: { select: ['id'] } },
    })) as Array<{ id: Data.ID; roles?: Array<{ id: Data.ID }> | null }>;

    const ids = graced
      .filter((user) => {
        const held = (user.roles ?? []).map((role) => String(role.id));
        if (held.some((id) => wasEnforced.has(id))) {
          return false;
        }
        return nextMode === 'required' || held.some((id) => added.has(id));
      })
      .map((user) => user.id);

    if (ids.length > 0) {
      await stateQuery().updateMany({
        where: { ...stale, userId: { $in: ids.map(Number) } },
        data: { graceUntil: null },
      });
    }
  };

  /**
   * `consumeStepUp` spends the caller's step-up for `security-settings.downgrade`. It is called
   * only when the save relaxes protection, after every refusal that needs no proof, so a raise
   * never needs a token and a refused save does not burn one.
   */
  const updateSettings = async (
    input: UpdateSecuritySettings.Request['body'],
    actor: { id: Data.ID },
    { consumeStepUp }: { consumeStepUp: () => Promise<void> }
  ): Promise<SecuritySettings> => {
    // Per-object: a present key replaces its object whole, an absent one is left as stored.
    if (!input.mfa && !input.trustedDevices && !input.passkeys) {
      throw new ValidationError('Provide mfa, trustedDevices or passkeys');
    }

    const previous = await getSettings();
    const nextMfa = input.mfa ?? previous.mfa;
    const nextTrusted = input.trustedDevices ?? previous.trustedDevices;
    const nextPasskeys = input.passkeys ?? previous.passkeys;
    const requiredRoles = Array.from(new Set(nextMfa.requiredRoles.map(String)));

    if (input.mfa && requiredRoles.length > 0) {
      const existing = await roleQuery().findMany({
        where: { id: { $in: requiredRoles } },
        select: ['id'],
      });
      if (existing.length !== requiredRoles.length) {
        throw new ValidationError('requiredRoles contains an unknown role id', {
          code: MFA_ERROR_CODES.UNKNOWN_ROLE,
        });
      }
    }

    const actorRow = await userQuery().findOne({ where: { id: actor.id }, populate: ['roles'] });
    if (!actorRow) {
      throw new ValidationError('User not found');
    }
    const actorRoleIds = new Set(
      ((actorRow.roles ?? []) as Array<{ id: Data.ID }>).map((role) => String(role.id))
    );
    const actorExempt = await mfa().isExemptFromMfa(actorRow);
    const actorEnrolled = await mfa().isEnrolled(String(actorRow.id));

    // The self-lockout guard: this write may not require a second factor of a caller who has none,
    // unless they are exempt from local login. A flag kept under `off` enforced nothing, so turning
    // it back on counts as adding it; a flag saved under `off` enforces nothing yet.
    const previouslyEnforced = enforcedRoleIds(previous.mfa);
    const addedRoles = requiredRoles.filter((id) => !previouslyEnforced.includes(id));
    const raisesToRequired = nextMfa.mode === 'required' && previous.mfa.mode !== 'required';
    const addsHeldRole =
      nextMfa.mode === 'optional' && addedRoles.some((id) => actorRoleIds.has(id));
    if (!actorExempt && !actorEnrolled && (raisesToRequired || addsHeldRole)) {
      throw new ValidationError(GUARD_MESSAGE, { code: MFA_ERROR_CODES.ENROL_FIRST });
    }

    // Requiring a factor nobody can enrol in only starts every affected user's clock towards a
    // lock. Any change that puts someone newly on the clock is refused until the key is set.
    const raises = raisesToRequired || (nextMfa.mode === 'optional' && addedRoles.length > 0);
    if (input.mfa && raises && !mfa().canEncryptSecrets()) {
      throw new ValidationError(
        'Two-factor authentication cannot be required while the admin encryption key is not configured. Set ENCRYPTION_KEY and restart.',
        { code: MFA_ERROR_CODES.NO_ENCRYPTION_KEY }
      );
    }

    // Security downgrades need a step-up, exactly like `/mfa/disable`: session authority alone is
    // not enough when the session may be the thing that was taken.
    const nextValues = {
      mfa: nextMfa,
      requiredRoles,
      trustedDevices: nextTrusted,
      passkeys: nextPasskeys,
    };
    const { lowersEnforcement, widensTrust, disablesPasskeys } = relaxingChanges(
      previous,
      nextValues
    );

    // Every caller steps up the same way: a second factor when enrolled, else the password, else
    // (an SSO-only account) a recent login. So an SSO-only organisation can still relax its
    // settings, and no account relaxes them on session authority alone.
    const stepUpSpent = lowersEnforcement || widensTrust || disablesPasskeys;
    if (stepUpSpent) {
      await consumeStepUp();
    }

    await strapi.db.transaction(async ({ trx }) => {
      // Serialises every save on Postgres and MySQL, the way `createFirstAdmin` serialises itself:
      // without it two saves both re-read the same settings below, both pass the re-check, and the
      // second commits over the first. The security-settings document may not exist yet, so it is
      // the Super Admin role row, which always does, that is locked. SQLite ignores FOR UPDATE and
      // has a single writer anyway.
      await strapi.db
        .queryBuilder('admin::role')
        .select(['id'])
        .where({ code: SUPER_ADMIN_CODE })
        .first()
        .transacting(trx)
        .forUpdate()
        .execute();

      // A concurrent save since the read at the top can turn what looked like a raise into a
      // relaxation. The step-up is not asked for inside the transaction, so a save whose
      // requirement appeared only now is refused and the caller retries with a token.
      const current = await getSettings();

      // An absent object is "left as stored" -- as stored *now*, not as read at the top. Written
      // from the earlier read, a save that only touched trusted devices would silently put back
      // whatever mode a concurrent save had just set, and would compare stale roles it never
      // writes against fresh ones, refusing itself for a change it was not making.
      const write = {
        mfa: input.mfa ? nextMfa : current.mfa,
        requiredRoles: input.mfa ? requiredRoles : current.mfa.requiredRoles,
        trustedDevices: input.trustedDevices ? nextTrusted : current.trustedDevices,
        passkeys: input.passkeys ? nextPasskeys : current.passkeys,
      };

      if (relaxingChanges(current, write).any && !stepUpSpent) {
        throw new ValidationError(
          'Two-factor settings changed while this save was in flight. Review the current settings and try again.',
          { code: MFA_ERROR_CODES.SETTINGS_CONFLICT }
        );
      }

      // The document is always written whole, so an absent object is re-written as it now stands
      // rather than dropped.
      await writeSecuritySettings(strapi, {
        mfa: { mode: write.mfa.mode, graceDays: write.mfa.graceDays },
        trustedDevices: {
          enabled: write.trustedDevices.enabled,
          days: write.trustedDevices.days,
        },
        passkeys: { enabled: write.passkeys.enabled },
      });

      // Left in place, these rows would let a later re-enable silently revive trusts granted under the
      // old policy. Deleted in the same transaction as the setting that forbids them.
      if (current.trustedDevices.enabled && !write.trustedDevices.enabled) {
        await mfa().clearAllTrustedDevices();
      }

      // Passkeys are not deleted when the policy goes off: they stop being offered and accepted,
      // and turning the policy back on restores them. Still a downgrade, so this `PUT` spends a
      // step-up: it turns off the factor that cannot be phished.

      if (input.mfa) {
        // An empty `requiredRoles` removes every requirement: `$notIn: []` is not something to
        // trust every dialect with
        await requirementQuery().deleteMany({
          where: requiredRoles.length > 0 ? { roleId: { $notIn: requiredRoles.map(Number) } } : {},
        });
        const kept = new Set(
          (
            (await requirementQuery().findMany({ select: ['roleId'] })) as Array<{
              roleId: Data.ID;
            }>
          ).map((row) => String(row.roleId))
        );
        const added = requiredRoles.filter((id) => !kept.has(id));
        if (added.length > 0) {
          await requirementQuery().createMany({
            data: added.map((id) => ({ roleId: Number(id) })),
          });
        }

        await restartStaleGrace(current.mfa, write.mfa.mode, write.requiredRoles);
      }
    });

    const next = await getSettings();
    strapi.eventHub.emit('admin.security-settings.update', { previous, next });
    return next;
  };

  return { getSettings, updateSettings, listRequiredRoleIds };
};
