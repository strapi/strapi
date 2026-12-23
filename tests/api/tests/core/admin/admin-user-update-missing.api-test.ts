import path from 'node:path';

import type { Data } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  editionFromEnv,
  queryDb,
  runInServer,
  scaffoldServerScript,
  stopAllServers,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type Client, type TestApp } from '../../helpers';

/**
 * Updating an admin user that does not exist answers 404, with or without a password,
 * and the service resolves null instead of throwing. Runs in CE and EE.
 */
describe('Admin user update (missing user)', () => {
  let ctx: TestApp;
  let rq: Client;

  const missingId: Data.ID = 999999;

  const run = <T = unknown>(action: string, args?: Record<string, unknown>) =>
    runInServer<T>(ctx.server, 'admin-user-update-missing', action, args);

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'admin-user-update-missing',
      scaffold(app) {
        scaffoldServerScript(app, path.join(__dirname, 'server/admin-user-update-missing.js'));
      },
    });
    rq = await createAdminClient(ctx.server, SUPER_ADMIN);
  });

  afterAll(stopAllServers);

  test('runs the service of the expected edition', async () => {
    const edition = editionFromEnv();

    expect(await run('isEEUserService')).toBe(edition === 'ee');
  });

  test.each([
    ['without a password', { lastname: 'doe' }],
    ['with a password', { password: 'Testing1234' }],
  ])('PUT /admin/users/:id answers 404 %s', async (_label, body) => {
    const res = await rq.put(`/admin/users/${missingId}`, { body });

    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({
      error: {
        details: {},
        message: 'User does not exist',
        name: 'NotFoundError',
        status: 404,
      },
    });
  });

  test.each([
    ['without a password', { firstname: 'Kai' }],
    ['with a password', { password: 'Testing1234' }],
  ])('updateById resolves null %s', async (_label, attributes) => {
    const usersBefore = await queryDb(ctx.server, 'admin::user', 'count');

    await expect(run('updateById', { id: missingId, attributes })).resolves.toEqual({
      value: null,
    });

    expect(await queryDb(ctx.server, 'admin::user', 'count')).toBe(usersBefore);
  });
});
