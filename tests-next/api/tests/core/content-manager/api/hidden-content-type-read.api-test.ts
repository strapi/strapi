import type { Data } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { queryDb, stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

let ctx: TestApp;
let rq: Rq;
let rqEditor: Rq;

// A user with the default Editor role
const EDITOR = {
  email: 'editor-hidden-ct@test.com',
  password: 'Testing123!',
  firstname: 'Editor',
  lastname: 'HiddenCT',
  roles: ['strapi-editor'],
};

interface UsersPermissionsRole {
  documentId: Data.DocumentID;
  name: string;
}

describe('CM API - hidden content types are not readable by route (#23622)', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-api-hidden-content-type-read',
      seed: { adminUsers: [SUPER_ADMIN, EDITOR] },
    });
    rq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));

    rqEditor = asRq(await createAdminClient(ctx.server, EDITOR));
  });

  afterAll(stopAllServers);

  test('super admin cannot read plugin::users-permissions.role via content manager', async () => {
    const role = await queryDb<UsersPermissionsRole>(
      ctx.server,
      'plugin::users-permissions.role',
      'findOne',
      {
        where: { type: 'public' },
      }
    );

    const res = await rq({
      method: 'GET',
      url: `/content-manager/collection-types/plugin::users-permissions.role/${role.documentId}`,
    });

    expect(res.statusCode).toBe(403);
  });

  test('super admin cannot list plugin::users-permissions.role via content manager', async () => {
    const res = await rq({
      method: 'GET',
      url: '/content-manager/collection-types/plugin::users-permissions.role',
    });

    expect(res.statusCode).toBe(403);
  });

  test('super admin cannot browse relations of a hidden content type via content manager', async () => {
    const res = await rq({
      method: 'GET',
      url: '/content-manager/relations/plugin::users-permissions.role/permissions',
    });

    expect(res.statusCode).toBe(403);
  });

  test('super admin still reads the relation to the hidden role from a user', async () => {
    const role = await queryDb<UsersPermissionsRole>(
      ctx.server,
      'plugin::users-permissions.role',
      'findOne',
      {
        where: { type: 'public' },
      }
    );

    const res = await rq({
      method: 'GET',
      url: '/content-manager/relations/plugin::users-permissions.user/role',
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.results).toEqual(
      expect.arrayContaining([expect.objectContaining({ documentId: role.documentId })])
    );
  });

  test('default editor cannot read plugin::users-permissions.role via content manager', async () => {
    const role = await queryDb<UsersPermissionsRole>(
      ctx.server,
      'plugin::users-permissions.role',
      'findOne',
      {
        where: { type: 'public' },
      }
    );

    const res = await rqEditor({
      method: 'GET',
      url: `/content-manager/collection-types/plugin::users-permissions.role/${role.documentId}`,
    });

    expect(res.statusCode).toBe(403);
  });
});
