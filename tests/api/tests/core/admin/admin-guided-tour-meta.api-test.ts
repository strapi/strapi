import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { scaffoldContentType, seed, stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type Client, type TestApp } from '../../helpers';

let ctx: TestApp;
let authRq: Client;

describe('Guided Tour Meta', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'admin-guided-tour-meta',
      scaffold(app) {
        scaffoldContentType(app, {
          collectionName: 'article',
          displayName: 'article',
          singularName: 'article',
          pluralName: 'articles',
          kind: 'collectionType',
          attributes: {
            name: {
              type: 'string',
            },
          },
        });
      },
    });
    authRq = await createAdminClient(ctx.server, SUPER_ADMIN);
  });

  afterAll(stopAllServers);

  describe('GET /admin/guided-tour-meta', () => {
    test('Returns the guided tour meta', async () => {
      const res = await authRq.get('/admin/guided-tour-meta');

      expect(res.status).toBe(200);
      expect(res.body.data.isFirstSuperAdminUser).toBe(true);
      expect(Object.keys(res.body.data.schemas)).toContain('api::article.article');

      const newUser = {
        email: 'second@user.com',
        firstname: 'second',
        lastname: 'user',
        password: 'second123',
        roles: ['strapi-super-admin'],
      };
      await seed(ctx.server, { adminUsers: [newUser] });
      const request = await createAdminClient(ctx.server, newUser);

      const secondSuperAdminUserResponse = await request.get('/admin/guided-tour-meta');

      expect(secondSuperAdminUserResponse.status).toBe(200);
      expect(secondSuperAdminUserResponse.body.data.isFirstSuperAdminUser).toBe(false);
    });
  });
});
