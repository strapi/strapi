import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Data } from '@strapi/types';
import { stopAllServers } from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type Client } from '../../../helpers';

let rq: Client;
const data: { role?: { id: Data.ID; name: string } } = {};
const internals = {
  role: {
    name: 'Test Role',
    description: 'Some random test role',
  },
};

describe('Roles API', () => {
  beforeAll(async () => {
    const { server } = await setupApp({ name: 'up-roles-api' });
    rq = await createAdminClient(server, SUPER_ADMIN);
  });

  afterAll(stopAllServers);

  test('Create Role', async () => {
    const res = await rq.post('/users-permissions/roles', {
      body: {
        ...internals.role,
        permissions: [],
      },
    });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true });
  });

  test('List Roles', async () => {
    const res = await rq.get('/users-permissions/roles');

    expect(res.status).toBe(200);
    expect(res.body.roles).toEqual(
      expect.arrayContaining([expect.objectContaining(internals.role)])
    );

    data.role = res.body.roles.find((r: { name: string }) => r.name === internals.role.name);
  });

  test('Delete Role', async () => {
    const res = await rq.delete(`/users-permissions/roles/${data.role!.id}`);

    expect(res.status).toBe(200);
  });
});
