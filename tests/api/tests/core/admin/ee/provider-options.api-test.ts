import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { stopAllServers } from '@strapi/tests-shared';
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
    name: 'provider-options',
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
  'SSO Provider Options',
  () => {
    beforeAll(async () => {
      requests.public = createClient(ctx.server);
      requests.admin = await createAdminClient(ctx.server, SUPER_ADMIN);
      requests.noPermissions = await createAdminClient(ctx.server, restrictedUser);
    });

    describe('Get provider options', () => {
      test('Get the provider options as public user gives 401', async () => {
        const res = await requests.public!.get('/admin/providers/options');
        expect(res.status).toEqual(401);
      });

      test('Get the provider options with no permissions gives 403', async () => {
        const res = await requests.noPermissions!.get('/admin/providers/options');
        expect(res.status).toEqual(403);
      });

      test('Get the provider options as admin succeeds', async () => {
        const res = await requests.admin!.get('/admin/providers/options');
        expect(res.status).toBe(200);
        const { data } = res.body;
        const keys = Object.keys(data);
        expect(keys).toContain('autoRegister');
        expect(keys).toContain('ssoLockedRoles');
        expect(keys).toContain('defaultRole');
      });
    });

    describe('ssoLockedRoles', () => {
      test.each([
        ['empty array', []],
        ['null', null],
        ['array of roles', [1]],
      ])('can be %s', async (name, value) => {
        const newData = {
          ssoLockedRoles: value,
          defaultRole: null,
          autoRegister: false,
        };
        const res = await requests.admin!.put('/admin/providers/options', {
          body: newData,
        });
        expect(res.status).toEqual(200);
        expect(res.body.data).toMatchObject(newData);
      });

      test.each([
        ['invalid role id', [999]],
        ['string', '1'],
        ['object', { role: 1 }],
      ])('cannot be %s', async (name, value) => {
        const res = await requests.admin!.put('/admin/providers/options', {
          body: {
            ssoLockedRoles: value,
            defaultRole: null,
            autoRegister: false,
          },
        });
        expect(res.status).toEqual(400);
      });

      describe('autoRegister and defaultRole', () => {
        test.each([
          [null, false],
          [1, false],
          [1, true],
        ])('defaultRole can be %s when autoRegister is %s', async (defaultRole, autoRegister) => {
          const newData = {
            defaultRole,
            autoRegister,
          };
          const res = await requests.admin!.put('/admin/providers/options', {
            body: newData,
          });
          expect(res.status).toEqual(200);
          expect(res.body.data).toMatchObject(newData);
        });

        test.each([
          [null, true],
          [{}, true],
          [9999, true],
        ])(
          'defaultRole cannot be %s when autoRegister is %s',
          async (defaultRole, autoRegister) => {
            const newData = {
              defaultRole,
              autoRegister,
            };
            const res = await requests.admin!.put('/admin/providers/options', {
              body: newData,
            });
            expect(res.status).toEqual(400);
          }
        );
      });
    });
  }
);
