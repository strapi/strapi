import type { Data } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { queryDb, stopAllServers } from '@strapi/tests-shared';
import { describeIfFeature } from '@strapi/tests-shared/vitest';

import {
  createAdminClient,
  createClient,
  setupApp,
  SUPER_ADMIN,
  type Client,
  type TestApp,
} from '../../../helpers';

type RequestType = 'public' | 'admin' | 'noPermissions';

const requests: Record<RequestType, Client | undefined> = {
  public: undefined,
  admin: undefined,
  noPermissions: undefined,
};

const restrictedUser = {
  email: 'restricted@user.io',
  password: 'Restricted123',
};

const restrictedRole = {
  name: 'restricted-role',
  description: '',
};

let ctx: TestApp;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'provider-login',
    seed: {
      adminRoles: [{ ...restrictedRole, code: 'restricted-role' }],
      adminUsers: [
        SUPER_ADMIN,
        {
          ...restrictedUser,
          firstname: 'Restricted',
          lastname: 'User',
          roles: ['restricted-role'],
        },
      ],
    },
  });
});

afterAll(stopAllServers);

describeIfFeature(
  'sso',
  () => ctx?.server,
  'Provider Login',
  () => {
    beforeAll(async () => {
      requests.public = createClient(ctx.server);
      requests.admin = await createAdminClient(ctx.server, SUPER_ADMIN);
      requests.noPermissions = await createAdminClient(ctx.server, restrictedUser);
    });

    describe('Get the provider list', () => {
      test.each(Object.keys(requests) as RequestType[])(
        'It should be available for everyone (%s)',
        async (type) => {
          const rq = requests[type]!;
          const res = await rq.get('/admin/providers');

          expect(res.status).toBe(200);
          expect(Array.isArray(res.body)).toBeTruthy();
          expect(res.body).toHaveLength(0);
        }
      );
    });

    describe('Read the provider login options', () => {
      test('It should fail with a public request', async () => {
        const res = await requests.public!.get('/admin/providers/options');

        expect(res.status).toBe(401);
      });

      test('It should fail with an authenticated request (restricted user)', async () => {
        const res = await requests.noPermissions!.get('/admin/providers/options');

        expect(res.status).toBe(403);
      });

      test('It should succeed with an authenticated request (admin)', async () => {
        const res = await requests.admin!.get('/admin/providers/options');

        expect(res.status).toBe(200);
        expect(res.body.data).toBeDefined();
        expect(typeof res.body.data.autoRegister).toBe('boolean');
        expect(res.body.data.defaultRole).toBeDefined();
      });
    });

    describe('Update the provider login options', () => {
      let newOptions: { defaultRole: Data.ID; autoRegister: boolean };

      beforeAll(async () => {
        const superAdminRole = await queryDb<{ id: Data.ID }>(
          ctx.server,
          'admin::role',
          'findOne',
          {
            where: { code: 'strapi-super-admin' },
          }
        );

        newOptions = {
          defaultRole: superAdminRole.id,
          autoRegister: false,
        };
      });

      test('It should fail with a public request', async () => {
        const res = await requests.public!.put('/admin/providers/options', { body: newOptions });

        expect(res.status).toBe(401);
      });

      test('It should fail with an authenticated request (restricted user)', async () => {
        const res = await requests.noPermissions!.put('/admin/providers/options', {
          body: newOptions,
        });

        expect(res.status).toBe(403);
      });

      test('It should succeed with an authenticated request (admin)', async () => {
        const res = await requests.admin!.put('/admin/providers/options', { body: newOptions });

        expect(res.status).toBe(200);
        expect(res.body.data).toBeDefined();
        expect(res.body.data).toMatchObject(newOptions);
      });

      test('It should fail with an invalid payload', async () => {
        const res = await requests.admin!.put('/admin/providers/options', {
          body: { ...newOptions, autoRegister: 'foobar' },
        });

        expect(res.status).toBe(400);
      });
    });
  }
);
