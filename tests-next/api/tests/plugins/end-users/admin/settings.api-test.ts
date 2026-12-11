import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, SUPER_ADMIN, type Client, type TestApp } from '../../../helpers';
import { setupEndUsersApp } from '../utils/setup-end-users-app';

const SETTINGS = '/end-users/settings';

// An Author does not hold any of the end-users actions
const AUTHOR = {
  email: 'end-users-settings-author@example.com',
  password: ['Password', '123'].join(''),
  firstname: 'End users',
  lastname: 'Author',
  roles: ['strapi-author'],
};

describe('end-users: admin settings API', () => {
  let ctx: TestApp;
  let rqAdmin: Client;
  let rqAuthor: Client;

  beforeAll(async () => {
    ctx = await setupEndUsersApp({
      name: 'end-users-admin-settings',
      seed: { adminUsers: [SUPER_ADMIN, AUTHOR] },
    });

    rqAdmin = await createAdminClient(ctx.server, SUPER_ADMIN);
    rqAuthor = await createAdminClient(ctx.server, AUTHOR);
  });

  afterAll(stopAllServers);

  it('PUT then GET round-trips, and the answer carries what the page draws from', async () => {
    const put = await rqAdmin.put(SETTINGS, {
      body: {
        redirects: { emailVerified: '/welcome' },
        passwords: { minLength: 12 },
        lockout: { maxAttempts: 7 },
      },
    });

    expect(put.status).toBe(200);
    expect(put.body.data.passwords.minLength).toBe(12);

    const get = await rqAdmin.get(SETTINGS);

    expect(get.status).toBe(200);
    expect(get.body.data.redirects.emailVerified).toBe('/welcome');
    expect(get.body.data.passwords).toEqual({
      minLength: 12,
      maxLength: 128,
      requireMixedClasses: false,
    });
    expect(get.body.data.lockout.maxAttempts).toBe(7);
    expect(get.body.meta.installedMethods).toContain('emailPassword');
    expect(typeof get.body.meta.breachedCheckInstalled).toBe('boolean');
    expect(get.body.meta.config.secret).toEqual({
      set: expect.any(Boolean),
      tooShort: expect.any(Boolean),
    });
  });

  it('gives an Author 403 on both routes', async () => {
    expect((await rqAuthor.get(SETTINGS)).status).toBe(403);
    expect((await rqAuthor.put(SETTINGS, { body: { passwords: { minLength: 9 } } })).status).toBe(
      403
    );
  });

  it('refuses an untrusted redirect with a 400 that names redirects.emailVerified', async () => {
    const res = await rqAdmin.put(SETTINGS, {
      body: { redirects: { emailVerified: 'https://evil.example.com/landing' } },
    });

    expect(res.status).toBe(400);
    expect(res.body.error.details.errors[0].path).toEqual(['redirects', 'emailVerified']);
  });
});
