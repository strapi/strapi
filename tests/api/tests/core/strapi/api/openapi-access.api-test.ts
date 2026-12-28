import type { Core } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { scaffoldConfig, stopAllServers } from '@strapi/tests-shared';

import {
  createAdminClient,
  createClient,
  setupApp,
  SUPER_ADMIN,
  type TestApp,
} from '../../../helpers';
import { asRq } from '../utils/rq';

/**
 * API tests for the access control of the OpenAPI HTTP endpoints.
 *
 * The endpoints rely on Strapi's existing auth (no bespoke OpenAPI permission):
 *  - content-api (`/api/openapi.json`): controlled by `server.openapi['content-api'].access`.
 *    Only `public` is supported for now, which disables auth entirely.
 *  - admin (`/admin/openapi.json`): requires an authenticated admin via
 *    `admin::isAuthenticatedAdmin`. No public option; granular RBAC comes later.
 */

const CONTENT_API_PATH = '/api/openapi.json';
const ADMIN_PATH = '/admin/openapi.json';

const openapiConfig: Core.Config.OpenAPI = {
  'content-api': { access: 'public' },
  admin: { access: 'authenticated' },
};

const restrictedRole = {
  name: 'openapi-restricted-role',
  code: 'openapi-restricted-role',
  description: 'Role used for OpenAPI admin endpoint access tests',
};

const restrictedUser = {
  email: 'openapi-restricted@strapi.io',
  password: 'Test1234',
  firstname: 'OpenAPI',
  lastname: 'Restricted',
};

const expectOpenAPIDocument = (body: { openapi?: unknown; paths?: unknown }) => {
  expect(body).toBeDefined();
  expect(typeof body.openapi).toBe('string');
  expect(body.paths).toBeDefined();
};

let ctx: TestApp;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'api-openapi-access',
    scaffold(app) {
      scaffoldConfig(app, 'server', { openapi: openapiConfig });
    },
    seed: {
      adminRoles: [restrictedRole],
      adminUsers: [SUPER_ADMIN, { ...restrictedUser, roles: [restrictedRole.code] }],
    },
  });
});

afterAll(stopAllServers);

describe('OpenAPI endpoints – access control', () => {
  describe('content-api (public mode)', () => {
    test('Allows an anonymous request (200)', async () => {
      const rq = asRq(createClient(ctx.server));

      const res = await rq({ method: 'GET', url: CONTENT_API_PATH });

      expect(res.statusCode).toBe(200);
      expectOpenAPIDocument(res.body);
    });
  });

  describe('admin (authenticated)', () => {
    test('Denies an unauthenticated request (401)', async () => {
      const rq = asRq(createClient(ctx.server));

      const res = await rq({ method: 'GET', url: ADMIN_PATH });

      expect(res.statusCode).toBe(401);
    });

    test('Allows the super admin (200)', async () => {
      const rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));

      const res = await rq({ method: 'GET', url: ADMIN_PATH });

      expect(res.statusCode).toBe(200);
      expectOpenAPIDocument(res.body);
    });

    test('Allows any authenticated admin, regardless of role/permissions (200)', async () => {
      // Access is currently gated only by `admin::isAuthenticatedAdmin`; granular
      // per-permission RBAC will be added in a later iteration.
      const rq = asRq(await createAdminClient(ctx.server, restrictedUser));

      const res = await rq({ method: 'GET', url: ADMIN_PATH });

      expect(res.statusCode).toBe(200);
      expectOpenAPIDocument(res.body);
    });
  });
});
