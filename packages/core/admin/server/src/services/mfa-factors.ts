import type { Data } from '@strapi/types';
import { isMfaFlagOn } from '../mfa/flag';
import { readPasskeySettings } from '../mfa/settings';
import type { MfaContext } from './mfa-context';
import {
  toDate,
  userIdOf,
  type MfaUserStateRow,
  type MfaUserSummary,
  type TotpFactorRow,
} from './mfa-types';

/**
 * Which factors an account holds (`admin::mfa-factor`) and whether it can use them now. The
 * stored state decides whether `/login` challenges; whether a factor is usable (a passkey only
 * while the policy is on and the deployment can run a ceremony) decides whether enforcement is
 * satisfied.
 */
export const createMfaFactors = (
  { strapi, factorQuery, stateQuery }: Pick<MfaContext, 'strapi' | 'factorQuery' | 'stateQuery'>,
  { passkeysConfigured }: { passkeysConfigured: () => boolean }
) => {
  /**
   * Whether the account has an active factor of any type, which is what makes `/login` answer with
   * a challenge. The stored state, not the policy: turning passkeys off must not quietly drop an
   * account whose only factor is a passkey to password-only logins. Whether a factor can be used
   * now is `hasUsableFactor`. False with the flag off, when the models do not exist.
   */
  const isEnrolled = async (userId: string): Promise<boolean> => {
    if (!isMfaFlagOn(strapi)) {
      return false;
    }
    const count = await factorQuery().count({
      where: { userId: userIdOf(userId), status: 'active' },
    });
    return count > 0;
  };

  const findTotp = (userId: string, status: 'pending' | 'active') =>
    factorQuery().findOne({
      where: { userId: userIdOf(userId), type: 'totp', status },
      orderBy: [{ id: 'desc' }],
    }) as Promise<TotpFactorRow | null>;

  const hasActiveTotp = async (userId: string): Promise<boolean> =>
    Boolean((await findTotp(userId, 'active'))?.secret);

  /** Whether a stored passkey would be offered and accepted now: the policy is on and the
   * deployment can run a ceremony. */
  const passkeysUsable = async (): Promise<boolean> =>
    (await readPasskeySettings(strapi)).enabled && passkeysConfigured();

  /**
   * The users among `userIds` who hold a factor they can use now: an active authenticator app, or
   * an active passkey while passkeys are usable. One query for the whole set. This, not
   * `isEnrolled`, is what satisfies enforcement: an account whose only factor is a passkey the
   * organisation stopped accepting gets a grace period to set up an authenticator app.
   */
  const usableFactorUserIds = async (userIds: Data.ID[]): Promise<Set<string>> => {
    if (!isMfaFlagOn(strapi) || userIds.length === 0) {
      return new Set();
    }
    const types = (await passkeysUsable()) ? ['totp', 'passkey'] : ['totp'];
    const rows = (await factorQuery().findMany({
      where: { userId: { $in: userIds.map(userIdOf) }, status: 'active', type: { $in: types } },
      select: ['userId'],
    })) as Array<{ userId: Data.ID }>;
    return new Set(rows.map((row) => String(row.userId)));
  };

  const hasUsableFactor = async (userId: string): Promise<boolean> =>
    (await usableFactorUserIds([userId])).has(String(userId));

  /**
   * The two-factor state of a page of users, in their order: two queries for the whole page. With
   * the flag off every account reads as having none.
   */
  const summariseUsers = async (userIds: Data.ID[]): Promise<MfaUserSummary[]> => {
    const empty = (): MfaUserSummary => ({
      enabledAt: null,
      graceUntil: null,
      lockedAt: null,
      factors: { totp: false, passkeys: 0 },
    });
    if (!isMfaFlagOn(strapi) || userIds.length === 0) {
      return userIds.map(empty);
    }

    const ids = userIds.map(userIdOf);
    const [factors, states] = await Promise.all([
      factorQuery().findMany({
        where: { userId: { $in: ids }, status: 'active' },
        select: ['userId', 'type', 'activatedAt', 'createdAt'],
      }) as Promise<
        Array<{
          userId: Data.ID;
          type: 'totp' | 'passkey';
          activatedAt?: Date | string | null;
          createdAt?: Date | string | null;
        }>
      >,
      stateQuery().findMany({
        where: { userId: { $in: ids } },
        select: ['userId', 'graceUntil', 'lockedAt'],
      }) as Promise<MfaUserStateRow[]>,
    ]);

    const enabledAt = new Map<string, Date>();
    const factorsOf = new Map<string, MfaUserSummary['factors']>();
    for (const factor of factors) {
      const at = toDate(factor.activatedAt ?? factor.createdAt);
      const key = String(factor.userId);
      const held = factorsOf.get(key) ?? { totp: false, passkeys: 0 };
      if (factor.type === 'totp') {
        held.totp = true;
      } else {
        held.passkeys += 1;
      }
      factorsOf.set(key, held);
      const earliest = enabledAt.get(key);
      if (at && (!earliest || at < earliest)) {
        enabledAt.set(key, at);
      }
    }
    const stateOf = new Map(states.map((state) => [String(state.userId), state]));

    return userIds.map((id) => {
      const state = stateOf.get(String(id));
      return {
        enabledAt: enabledAt.get(String(id)) ?? null,
        graceUntil: toDate(state?.graceUntil),
        lockedAt: toDate(state?.lockedAt),
        factors: factorsOf.get(String(id)) ?? { totp: false, passkeys: 0 },
      };
    });
  };

  const summariseUser = async (userId: Data.ID): Promise<MfaUserSummary> =>
    (await summariseUsers([userId]))[0];

  /** How many accounts hold an active passkey and no active authenticator app: what turning
   * passkeys off leaves with only their recovery codes. */
  const countPasskeyOnlyUsers = async (): Promise<number> => {
    const rows = (await factorQuery().findMany({
      where: { status: 'active' },
      select: ['userId', 'type'],
    })) as Array<{ userId: Data.ID; type: 'totp' | 'passkey' }>;
    const withPasskey = new Set<string>();
    const withTotp = new Set<string>();
    for (const row of rows) {
      (row.type === 'totp' ? withTotp : withPasskey).add(String(row.userId));
    }
    return Array.from(withPasskey).filter((id) => !withTotp.has(id)).length;
  };

  return {
    isEnrolled,
    findTotp,
    hasActiveTotp,
    passkeysUsable,
    usableFactorUserIds,
    hasUsableFactor,
    summariseUsers,
    summariseUser,
    countPasskeyOnlyUsers,
  };
};

export type MfaFactors = ReturnType<typeof createMfaFactors>;
