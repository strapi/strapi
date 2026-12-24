import { generateRecoveryCodes, normaliseRecoveryCode } from '../utils/totp';
import type { MfaContext } from './mfa-context';
import type { MfaEvents } from './mfa-events';
import type { MfaNotices } from './mfa-notices';
import { userIdOf } from './mfa-types';

/** The account's recovery codes: the fallback beside its factors, never a factor itself. */
export const createMfaRecoveryCodes = (
  {
    strapi,
    auth,
    config,
    recoveryQuery,
  }: Pick<MfaContext, 'strapi' | 'auth' | 'config' | 'recoveryQuery'>,
  { recordEvent, notify }: { recordEvent: MfaEvents['recordEvent']; notify: MfaNotices['notify'] }
) => {
  /** bcrypt-hashed rather than encrypted, so a rotated `ENCRYPTION_KEY` cannot take the escape hatch
   * with it -- rotation is the exact moment a user needs these (ASVS 6.5.2). Hashed apart from the
   * write so a caller holding a transaction can do this first: ten bcrypt rounds inside one would
   * hold it open, and on SQLite that blocks every other write. */
  const hashRecoveryCodes = async (userId: string) => {
    const codes = generateRecoveryCodes(config().recoveryCodeCount);
    const rows = await Promise.all(
      codes.map(async (code) => ({
        userId: userIdOf(userId),
        codeHash: await auth.hashPassword(code),
        usedAt: null,
      }))
    );
    return { codes, rows };
  };

  const storeRecoveryCodes = async (
    userId: string,
    rows: Array<{ userId: number; codeHash: string; usedAt: null }>
  ): Promise<void> => {
    // One transaction: a `createMany` failure after the delete commits would leave the account
    // with zero recovery codes and no way to get any.
    await strapi.db.transaction(async () => {
      await recoveryQuery().deleteMany({ where: { userId: userIdOf(userId) } });

      // `recoveryCodeCount: 0` is valid config. Rather than trust every query engine to no-op on
      // an empty `createMany`, skip it.
      if (rows.length > 0) {
        await recoveryQuery().createMany({ data: rows });
      }

      // A fresh, unacknowledged marker every time, so `areCodesAcknowledged` never reports a stale
      // acknowledgement of codes already replaced.
      await recordEvent(userId, 'recovery_codes_issued');
    });
  };

  const issueRecoveryCodes = async (userId: string): Promise<string[]> => {
    const { codes, rows } = await hashRecoveryCodes(userId);
    await storeRecoveryCodes(userId, rows);
    return codes;
  };

  const countUnusedRecoveryCodes = (userId: string): Promise<number> =>
    recoveryQuery().count({ where: { userId: userIdOf(userId), usedAt: null } });

  /** Verification is separated from the consume, which is `consumeTotpStep`'s conditional UPDATE. */
  const consumeRecoveryCode = async (userId: string, code: string): Promise<boolean> => {
    const normalised = normaliseRecoveryCode(code);
    if (!normalised) {
      return false;
    }

    const candidates = await recoveryQuery().findMany({
      where: { userId: userIdOf(userId), usedAt: null },
    });

    for (const candidate of candidates) {
      // Sequential: no reason to burn every bcrypt comparison once one matches.
      const matches = await auth.validatePassword(normalised, candidate.codeHash);
      if (!matches) {
        continue;
      }

      // Conditional update: whoever flips usedAt from null wins, so a code cannot be spent twice
      // by two concurrent requests.
      const { count } = await recoveryQuery().updateMany({
        where: { id: candidate.id, usedAt: null },
        data: { usedAt: new Date() },
      });

      return count === 1;
    }

    return false;
  };

  /**
   * A new set the account holder asked for from their profile. Its own `recovery_codes_regenerated`
   * row rather than the `recovery_codes_issued` marker that `issueRecoveryCodes` writes: the
   * marker's `seenAt` is the acknowledgement, so it can never double as a notice. Enrolment issues
   * codes too, but records `enabled`/`authenticator_replaced` instead of this. Announced on the hub
   * so the EE audit log records it; not emailed (see `EMAILED_NOTICES`).
   */
  const regenerateRecoveryCodes = async (userId: string): Promise<string[]> => {
    const codes = await issueRecoveryCodes(userId);
    await recordEvent(userId, 'recovery_codes_regenerated');
    notify(userId, 'recovery_codes_regenerated');
    return codes;
  };

  return {
    hashRecoveryCodes,
    storeRecoveryCodes,
    issueRecoveryCodes,
    regenerateRecoveryCodes,
    countUnusedRecoveryCodes,
    consumeRecoveryCode,
  };
};

export type MfaRecoveryCodes = ReturnType<typeof createMfaRecoveryCodes>;
