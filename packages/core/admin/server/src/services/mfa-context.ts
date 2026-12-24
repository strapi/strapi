import { errors } from '@strapi/utils';
import { MFA_DEFAULTS, validateMfaConfig, type MfaConfig } from '../config/mfa';
import { FUTURE_FLAG } from '../mfa/flag';
import { createMfaQuery } from '../mfa/query';
import {
  CHALLENGE_UID,
  EVENT_UID,
  FACTOR_UID,
  RECOVERY_CODE_UID,
  ROLE_REQUIREMENT_UID,
  USER_STATE_UID,
} from '../mfa/models';
import { USER_UID, userIdOf, type MfaServiceDeps, type MfaUserStateRow } from './mfa-types';

const { ValidationError } = errors;

/**
 * What every two-factor module shares: the Strapi instance and the injected encryption and auth,
 * the validated `admin.auth.mfa` config, the feature switch, the query of each model and the
 * account's state row. Built once per `admin::mfa` service and handed to each module.
 */
export const createMfaContext = ({ strapi, encryption, auth }: MfaServiceDeps) => {
  let cachedConfig: MfaConfig | null = null;

  const config = (): MfaConfig => {
    if (!cachedConfig) {
      cachedConfig = validateMfaConfig(
        strapi.config.get('admin.auth.mfa', MFA_DEFAULTS),
        strapi.log
      );
    }
    return cachedConfig;
  };

  /** Whether a secret could be stored at all. Without `ENCRYPTION_KEY` nobody can enrol, so
   * requiring a second factor would only start every user's clock towards a lock. */
  const canEncryptSecrets = (): boolean => {
    try {
      return encryption.encrypt('probe') !== null;
    } catch {
      return false;
    }
  };

  /** Enrolment data is left intact when off, so re-enabling restores the previous state. */
  const isEnabled = (): boolean =>
    strapi.features.future.isEnabled(FUTURE_FLAG) && config().enabled;

  const userQuery = () => strapi.db.query(USER_UID);

  const mfaQuery = createMfaQuery(strapi);

  const factorQuery = () => mfaQuery(FACTOR_UID);

  const stateQuery = () => mfaQuery(USER_STATE_UID);

  const roleRequirementQuery = () => mfaQuery(ROLE_REQUIREMENT_UID);

  const recoveryQuery = () => mfaQuery(RECOVERY_CODE_UID);

  const challengeQuery = () => mfaQuery(CHALLENGE_UID);

  const eventQuery = () => mfaQuery(EVENT_UID);

  const loadUser = async (userId: string) => {
    const user = await userQuery().findOne({ where: { id: userId } });
    if (!user) {
      throw new ValidationError('User not found');
    }
    return user;
  };

  const findState = (userId: string) =>
    stateQuery().findOne({
      where: { userId: userIdOf(userId) },
    }) as Promise<MfaUserStateRow | null>;

  /**
   * The user's state row, created on first use. Two first uses can race: the loser's insert hits
   * the unique `user_id` and it reads the winner's row. Never called inside a transaction, where
   * that failed insert would abort the transaction on Postgres.
   */
  const ensureState = async (userId: string): Promise<MfaUserStateRow> => {
    const existing = await findState(userId);
    if (existing) {
      return existing;
    }
    try {
      return (await stateQuery().create({ data: { userId: userIdOf(userId) } })) as MfaUserStateRow;
    } catch (error) {
      const raced = await findState(userId);
      if (raced) {
        return raced;
      }
      throw error;
    }
  };

  /**
   * The physical column of an attempt counter, for the statements the query engine cannot express
   * as `updateMany`: an increment and a decrement. The challenge's `attempts` by default, or the
   * account's `failedAttempts`. A migration problem must surface as an error, not as an UPDATE
   * that affects nothing and so reads as "cap already reached".
   */
  const attemptsColumnName = (
    uid: typeof CHALLENGE_UID | typeof USER_STATE_UID = CHALLENGE_UID,
    attribute: 'attempts' | 'failedAttempts' = 'attempts'
  ) => {
    const metadata = strapi.db.metadata.get(uid);
    const attemptsColumn = (metadata.attributes[attribute] as { columnName?: string } | undefined)
      ?.columnName;

    if (!attemptsColumn) {
      throw new Error(`Could not resolve the physical column name for ${uid}.${attribute}`);
    }

    return attemptsColumn;
  };

  return {
    strapi,
    encryption,
    auth,
    config,
    canEncryptSecrets,
    isEnabled,
    userQuery,
    mfaQuery,
    factorQuery,
    stateQuery,
    roleRequirementQuery,
    recoveryQuery,
    challengeQuery,
    eventQuery,
    loadUser,
    findState,
    ensureState,
    attemptsColumnName,
  };
};

export type MfaContext = ReturnType<typeof createMfaContext>;
