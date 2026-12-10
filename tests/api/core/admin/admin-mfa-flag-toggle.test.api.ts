'use strict';

import { createRequest } from 'api-tests/request';
import { createUtils } from 'api-tests/utils';
import { base32Decode, generateTotp } from '../../../utils/totp';

import { resetSharedMfaState } from './utils/mfa-state';

jest.setTimeout(300_000);

const TRUST_COOKIE = 'strapi_admin_mfa_trust';

const setCookieFor = (res: any, name: string): string | undefined =>
  (res.headers['set-cookie'] as string[] | undefined)?.find((c) => c.startsWith(`${name}=`));

/**
 * The future flag is read at boot, so each step of these tests is its own Strapi instance over the
 * same database. With the flag off nothing of the feature runs, the `admin::user` lifecycles
 * included: whatever happens to an account meanwhile must not leave its two-factor data granting
 * more than it should once the flag is back on.
 *
 * Each instance gets a fresh module registry: the admin package's router inputs are evaluated by
 * the first boot that loads the package, and a later boot in the same registry would reuse that
 * boot's routes.
 */
const boot = (flagOn: boolean): Promise<any> => {
  jest.resetModules();
  // eslint-disable-next-line global-require
  const { createStrapiInstance } = require('api-tests/strapi');
  return createStrapiInstance({
    async register({ strapi: s }: { strapi: any }) {
      s.config.set('features.future.unstableAdminMfa', flagOn);
    },
    async bootstrap({ strapi: s }: { strapi: any }) {
      s.config.set('admin.rateLimit.enabled', false);
    },
  });
};

describe('Admin MFA across a future flag switch', () => {
  const email = 'mfa-flag-toggle@strapi.io';
  let password = 'Password123';
  let userId: number;
  let roleId: number;
  let recoveryCodes: string[] = [];
  let trustCookie: string;

  const login = (strapi: any, headers: Record<string, string> = {}) =>
    createRequest({ strapi }).post('/admin/login', { body: { email, password }, headers });

  afterAll(async () => {
    const strapi = await boot(true);
    const utils = createUtils(strapi);
    await utils.deleteUsersById([userId]);
    await utils.deleteRolesById([roleId]);
    await strapi.destroy();
  });

  test('with the flag on: the account enrols and trusts a browser', async () => {
    const strapi = await boot(true);
    try {
      const utils = createUtils(strapi);
      await resetSharedMfaState(strapi);

      const role = await utils.createRole({ name: 'mfa_flag_toggle_editor', description: 'test' });
      roleId = role.id;
      const user = await utils.createUser({
        email,
        firstname: 'Flag',
        lastname: 'Toggle',
        password,
        roles: [role.id],
      });
      userId = user.id;

      const { token } = await utils.login({ email });
      const headers = { Authorization: `Bearer ${token}` };
      const enrol = await createRequest({ strapi }).post('/admin/mfa/enrol', {
        body: { password },
        headers,
      });
      expect(enrol.statusCode).toBe(200);
      const verify = await createRequest({ strapi }).post('/admin/mfa/enrol/verify', {
        body: { code: generateTotp({ secret: base32Decode(enrol.body.data.secret) }) },
        headers,
      });
      expect(verify.statusCode).toBe(200);
      recoveryCodes = verify.body.data.recoveryCodes;

      const challenge = await login(strapi);
      expect(challenge.body.data.mfaRequired).toBe(true);
      const done = await createRequest({ strapi }).post('/admin/login/mfa', {
        body: {
          challengeToken: challenge.body.data.challengeToken,
          code: recoveryCodes.shift(),
          trustDevice: true,
        },
      });
      expect(done.statusCode).toBe(200);
      trustCookie = setCookieFor(done, TRUST_COOKIE)!.split(';')[0];

      // The trust is honoured while the password stands
      const trusted = await login(strapi, { Cookie: trustCookie });
      expect(trusted.statusCode).toBe(200);
      expect(trusted.body.data.token).toEqual(expect.any(String));
    } finally {
      await strapi.destroy();
    }
  });

  test('with the flag off: the enrolled account signs in with its password, and changes it', async () => {
    const strapi = await boot(false);
    try {
      const res = await login(strapi);
      expect(res.statusCode).toBe(200);
      expect(res.body.data.token).toEqual(expect.any(String));
      expect(res.body.data).not.toHaveProperty('mfaRequired');

      // Through the service: no two-factor lifecycle is subscribed to revoke the trust
      await strapi.service('admin::user').updateById(userId, { password: 'Changed456' });
      password = 'Changed456';
    } finally {
      await strapi.destroy();
    }
  });

  test('with the flag back on: the trust granted under the old password is refused and deleted', async () => {
    const strapi = await boot(true);
    try {
      expect(await strapi.db.query('admin::mfa-trusted-device').count({ where: { userId } })).toBe(
        1
      );

      const res = await login(strapi, { Cookie: trustCookie });

      expect(res.statusCode).toBe(200);
      expect(res.body.data.mfaRequired).toBe(true);
      expect(res.body.data.token).toBeUndefined();
      expect(setCookieFor(res, TRUST_COOKIE)).toMatch(new RegExp(`^${TRUST_COOKIE}=;`));
      expect(await strapi.db.query('admin::mfa-trusted-device').count({ where: { userId } })).toBe(
        0
      );

      // The factor itself survived the switch
      const done = await createRequest({ strapi }).post('/admin/login/mfa', {
        body: { challengeToken: res.body.data.challengeToken, code: recoveryCodes.shift() },
      });
      expect(done.statusCode).toBe(200);
    } finally {
      await strapi.destroy();
    }
  });
});
