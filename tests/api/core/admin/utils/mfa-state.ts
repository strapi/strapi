'use strict';

/** Every admin suite runs --runInBand against one shared app and the MFA suites change global
 * state, so each starts from what it asserts. Goes through the real store and service. */
export const resetSharedMfaState = async (
  strapi: any,
  options: { userIds?: Array<number | string> } = {}
): Promise<void> => {
  await strapi.store({ type: 'core', name: 'admin' }).set({
    key: 'security-settings',
    value: {
      mfa: { mode: 'optional', graceDays: 7 },
      trustedDevices: { enabled: true, days: 30 },
      passkeys: { enabled: true },
    },
  });

  await strapi.db.query('admin::mfa-role-requirement').deleteMany({ where: {} });

  for (const userId of options.userIds ?? []) {
    // eslint-disable-next-line no-await-in-loop
    await strapi.service('admin::mfa').disable(String(userId));
  }

  await strapi.db.query('admin::mfa-trusted-device').deleteMany({ where: {} });
  await strapi.db.query('admin::mfa-factor').deleteMany({ where: { type: 'passkey' } });
};

/** The user's `admin::mfa-user-state` row (enforcement stamps, pending passkey ceremony), if any. */
export const readUserState = (strapi: any, userId: number | string): Promise<any> =>
  strapi.db.query('admin::mfa-user-state').findOne({ where: { userId: Number(userId) } });

/** Writes fields of the user's `admin::mfa-user-state` row, creating it if needed. */
export const writeUserState = async (
  strapi: any,
  userId: number | string,
  data: Record<string, unknown>
): Promise<void> => {
  const query = strapi.db.query('admin::mfa-user-state');
  if (await readUserState(strapi, userId)) {
    await query.update({ where: { userId: Number(userId) }, data });
    return;
  }
  await query.create({ data: { userId: Number(userId), ...data } });
};

/** The user's active TOTP factor, if any. */
export const readTotpFactor = (strapi: any, userId: number | string): Promise<any> =>
  strapi.db
    .query('admin::mfa-factor')
    .findOne({ where: { userId: Number(userId), type: 'totp', status: 'active' } });
