import type { Context } from 'koa';
import type { Data } from '@strapi/types';
import type { Me } from '../../../shared/contracts/mfa';
import { readSecurityPolicy } from '../mfa/settings';
import type { MfaContext } from './mfa-context';
import type { MfaEvents } from './mfa-events';
import type { MfaRecoveryCodes } from './mfa-recovery-codes';
import type { MfaRequirement } from './mfa-requirement';
import type { StepUpFacts } from './mfa-step-up';
import { toDate, userIdOf, type AdminUserRow } from './mfa-types';

type ActiveFactorRow = {
  id: Data.ID;
  type: 'totp' | 'passkey';
  secret?: string | null;
  activatedAt?: Date | string | null;
  createdAt?: Date | string | null;
};

/**
 * `GET /mfa/me`: the caller's own two-factor state, from one read of each source. The policy
 * document, the account's active factors and its state row are read once and every answer is
 * derived from them, rather than each helper reading them again.
 */
export const createMfaProfile = (
  { strapi, factorQuery, findState }: Pick<MfaContext, 'strapi' | 'factorQuery' | 'findState'>,
  deps: Pick<MfaRecoveryCodes, 'countUnusedRecoveryCodes'> &
    Pick<MfaEvents, 'areCodesAcknowledged'> &
    Pick<MfaRequirement, 'isMfaRequiredFor'> & {
      passkeysConfigured: () => boolean;
      describeStepUp: (
        ctx: Context,
        known: { user?: { id: Data.ID; password?: string | null }; facts?: StepUpFacts }
      ) => Promise<{
        reauthMethods: Me.Response['data']['reauthMethods'];
        recentLoginUntil: string | null;
      }>;
    }
) => {
  /** `user` is the raw account row of the request (`ctx.state.user`), password included. */
  const describeAccount = async (
    ctx: Context,
    user: AdminUserRow & { password?: string | null }
  ): Promise<Me.Response['data']> => {
    const userId = String(user.id);

    const [policy, rows, state] = await Promise.all([
      readSecurityPolicy(strapi),
      factorQuery().findMany({
        where: { userId: userIdOf(userId), status: 'active' },
        select: ['id', 'type', 'secret', 'activatedAt', 'createdAt'],
        orderBy: [{ id: 'desc' }],
      }) as Promise<ActiveFactorRow[]>,
      findState(userId),
    ]);

    const enrolled = rows.length > 0;
    // The newest active app, as `findTotp` picks it; one with no secret is not a usable app
    const totp = Boolean(rows.find((row) => row.type === 'totp')?.secret);
    const passkeys = rows.filter((row) => row.type === 'passkey').length;
    const enabledAt = rows
      .map((row) => toDate(row.activatedAt ?? row.createdAt))
      .filter((at): at is Date => at !== null)
      .reduce<Date | null>((earliest, at) => (!earliest || at < earliest ? at : earliest), null);
    // Not the org policy alone: an IP-literal `admin.absoluteUrl` (the default production shape)
    // would otherwise advertise a section whose "Add a passkey" button cannot work.
    const passkeysUsable = policy.passkeys.enabled && deps.passkeysConfigured();

    const [recoveryCodesRemaining, codesAcknowledged, required] = await Promise.all([
      enrolled ? deps.countUnusedRecoveryCodes(userId) : Promise.resolve(0),
      enrolled ? deps.areCodesAcknowledged(userId) : Promise.resolve(false),
      deps.isMfaRequiredFor(user, policy.mfa),
    ]);

    const { reauthMethods, recentLoginUntil } = await deps.describeStepUp(ctx, {
      user,
      facts: {
        enrolled,
        totp,
        recoveryCodes: recoveryCodesRemaining,
        usablePasskeys: policy.passkeys.enabled ? passkeys : 0,
        passkeysUsable,
      },
    });

    const graceUntil = toDate(state?.graceUntil);

    // The secret and otpauth URI are returned only by /mfa/enrol, once, and never again.
    return {
      enabled: enrolled,
      // When the earliest active factor was activated
      enabledAt: enrolled && enabledAt ? enabledAt.toISOString() : null,
      recoveryCodesRemaining,
      codesAcknowledged,
      required,
      graceUntil: graceUntil ? graceUntil.toISOString() : null,
      trustedDevicesEnabled: policy.trustedDevices.enabled,
      passkeysEnabled: passkeysUsable,
      hasLocalPassword: Boolean(user.password),
      reauthMethods,
      recentLoginUntil,
      factors: {
        // `enabledAt` is the account's, which a replacement keeps: the app's own row has it too
        totp: enrolled && totp ? { enabledAt: enabledAt ? enabledAt.toISOString() : null } : null,
        passkeys,
        passkeysUsable,
      },
    };
  };

  return { describeAccount };
};

export type MfaProfile = ReturnType<typeof createMfaProfile>;
