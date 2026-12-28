import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { stopAllServers } from '@strapi/tests-shared';

import {
  createAdminClient,
  request,
  setupApp,
  SUPER_ADMIN,
  type Client,
  type TestApp,
} from '../../helpers';

import { getServerConfig } from './utils/sessions';

let ctx: TestApp;
let rq: Client; // super admin
let restrictedRq: Client; // user WITHOUT admin::debug-dump.read

const restrictedRole = {
  name: 'no-debug-dump',
  code: 'no-debug-dump',
  description: 'Role without admin::debug-dump.read for the gate test',
};
const restrictedUser = {
  firstname: 'No',
  lastname: 'Debug',
  email: 'no.debug@test.com',
  password: 'Test1234',
  roles: [restrictedRole.code],
};

const getConfig = (configPath: string) => getServerConfig(ctx.server, configPath);

describe('Admin | debug-dump', () => {
  beforeAll(async () => {
    ctx = await setupApp({
      name: 'admin-debug-dump',
      seed: {
        adminRoles: [restrictedRole],
        adminUsers: [SUPER_ADMIN, restrictedUser],
      },
    });
    rq = await createAdminClient(ctx.server, SUPER_ADMIN);
    restrictedRq = await createAdminClient(ctx.server, restrictedUser);
  });

  afterAll(stopAllServers);

  test('a super admin can generate a debug dump', async () => {
    const res = await rq.get('/admin/debug-dump');
    expect(res.status).toBe(200);
    expect(res.body.data.dumpVersion).toBe(1);

    const serialized = JSON.stringify(res.body.data);

    // server.app.keys is always populated in a generated app; it must never appear
    // verbatim in the dump, and its config node must be redacted wholesale.
    const appKeys: unknown = await getConfig('server.app.keys');
    expect(Array.isArray(appKeys)).toBe(true);
    const keys = appKeys as unknown[];
    expect(keys.length).toBeGreaterThan(0);
    keys.forEach((key) => {
      expect(typeof key).toBe('string');
      expect(serialized).not.toContain(key);
    });
    expect(res.body.data.config.server.app.keys).toBe('[REDACTED]');

    // The admin JWT secret must also not leak. The generated app always configures it.
    const jwtSecret: unknown = await getConfig('admin.auth.secret');
    expect(jwtSecret).toEqual(expect.any(String));
    expect(serialized).not.toContain(jwtSecret);

    // The license key must never be present.
    expect(serialized).not.toContain('licenseKey');
  });

  test('a user without admin::debug-dump.read is forbidden', async () => {
    const res = await restrictedRq.get('/admin/debug-dump');
    expect(res.status).toBe(403);
  });

  // The 403 above only proves the permission check. A request with no admin session must be
  // turned away before the dump is generated, and this fails if the route is ever made public.
  test('a request without an admin session is rejected', async () => {
    const res = await request(ctx.server, '/admin/debug-dump');

    expect(res.status).toBe(401);
    expect(res.body?.data?.dumpVersion).toBeUndefined();
  });
});
