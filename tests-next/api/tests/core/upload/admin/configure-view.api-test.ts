import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { scaffoldContentType, stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { ALLOWED_SORT_STRINGS } from '../constants';
import { asRq, type Rq } from '../utils/upload-files';

let ctx: TestApp;

let requests: { admin: Rq; restricted: Rq };

const restrictedUser = {
  email: 'restricted@user.io',
  password: 'Restricted123',
  firstname: 'Restricted',
  lastname: 'User',
  roles: ['restricted-role'],
};

const restrictedRole = {
  name: 'restricted-role',
  code: 'restricted-role',
  description: '',
};

const endPoint = '/upload/configuration';

beforeAll(async () => {
  ctx = await setupApp({
    name: 'upload-configure-view',
    scaffold(app) {
      scaffoldContentType(app, {
        displayName: 'Dog',
        singularName: 'dog',
        pluralName: 'dogs',
        kind: 'collectionType',
        attributes: {
          profilePicture: {
            type: 'media',
          },
        },
      });
    },
    seed: {
      adminRoles: [restrictedRole],
      adminUsers: [SUPER_ADMIN, restrictedUser],
    },
  });
});

afterAll(stopAllServers);

describe('Configure Media Library View', () => {
  beforeAll(async () => {
    requests = {
      admin: asRq(await createAdminClient(ctx.server, SUPER_ADMIN)),
      restricted: asRq(await createAdminClient(ctx.server, restrictedUser)),
    };
  });

  describe('GET /upload/configuration => Gets the ML view configuration', () => {
    test('Returns the view configuration', async () => {
      const res = await requests.admin({ method: 'GET', url: endPoint });

      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual({
        data: {
          pageSize: 10,
          sort: ALLOWED_SORT_STRINGS[0],
        },
      });
    });
  });

  describe('PUT /upload/configuration/', () => {
    test('403 response when updating the ML view configuration', async () => {
      const updateRes = await requests.restricted({
        method: 'PUT',
        url: endPoint,
        body: {
          pageSize: 100,
        },
      });

      expect(updateRes.statusCode).toBe(403);
    });

    test('Fails to update the ML view configuration with an invalid sort string', async () => {
      const config = {
        pageSize: 100,
        sort: 'not_accepted',
      };
      const updateRes = await requests.admin({
        method: 'PUT',
        url: endPoint,
        body: config,
      });

      expect(updateRes.statusCode).toBe(400);
    });

    test('Successfully update the ML view configuration', async () => {
      const config = {
        pageSize: 100,
        sort: ALLOWED_SORT_STRINGS[1],
      };
      const updateRes = await requests.admin({
        method: 'PUT',
        url: endPoint,
        body: config,
      });

      const expectedRes = {
        data: config,
      };

      expect(updateRes.statusCode).toBe(200);
      expect(updateRes.body).toEqual(expectedRes);

      const getRes = await requests.admin({ method: 'GET', url: endPoint });

      expect(getRes.statusCode).toBe(200);
      expect(getRes.body).toEqual(expectedRes);
    });
  });
});
