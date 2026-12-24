/**
 * The route policies a project puts on its own REST routes (`is-authenticated`, `has-role`,
 * `is-verified`, `has-two-factor`), over the whole stack: a custom route per policy, called by an
 * anonymous caller, an API token and signed-in users the policy lets through or refuses. What each
 * policy decides is in its unit test (`server/src/policies/__tests__`). The routes are added by a
 * server script (`server/policies.js`).
 */
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  documents,
  queryDb,
  runInServer,
  scaffoldServerScript,
  stopAllServers,
  type App,
} from '@strapi/tests-shared';

import {
  createAdminClient,
  createClient,
  SUPER_ADMIN,
  type Client,
  type Response,
  type TestApp,
} from '../../../helpers';
import { bearer, TEST_ORIGIN, USER_UID } from '../utils/constants';
import { createSignedInUser } from '../utils/end-users-fixtures';
import { setupEndUsersApp } from '../utils/setup-end-users-app';

const SESSION_UID = 'plugin::end-users.session';
const ROLE_UID = 'plugin::end-users.role';
const BASE = '/end-users-test/policies';
const ROUTE_NAMES = ['authenticated', 'editor', 'editor-and-reviewer', 'verified', 'two-factor'];

const scaffoldPolicyRoutes = (app: App) => {
  scaffoldServerScript(app, path.join(__dirname, 'server/policies.js'));
};

/** A 403 with the policy's code, as a front end reads it */
const refused = (res: Response, code: string) => {
  expect(res.status).toBe(403);
  expect(res.body.error).toMatchObject({ status: 403, name: 'PolicyError', details: { code } });
};

describe('end-users: the route policies on a project`s own routes', () => {
  let ctx: TestApp;
  let rq: Client;
  let rqAdmin: Client;
  let signUps = 0;

  /** A user who signed up, with the roles named, verified or not, with two-factor or not */
  const userWith = async ({
    roles = [] as string[],
    emailVerified = false,
    twoFactorEnabled = false,
  } = {}) => {
    signUps += 1;

    const { token, documentId } = await createSignedInUser(rq, `policy-${signUps}@example.com`);

    if (roles.length > 0) {
      const all = await queryDb<Array<{ documentId: string; name: string }>>(
        ctx.server,
        ROLE_UID,
        'findMany',
        {}
      );

      await documents(ctx.server, USER_UID, 'update', {
        documentId,
        data: {
          roles: { set: all.filter((role) => roles.includes(role.name)).map((r) => r.documentId) },
        },
      });
    }

    // Straight to the row: these are what the engine sets once a user verifies or enrols
    await queryDb(ctx.server, USER_UID, 'update', {
      where: { documentId },
      data: { emailVerified, twoFactorEnabled },
    });

    return { token, documentId };
  };

  const get = (route: string, headers: Record<string, string> = {}) =>
    rq.get(`/api${BASE}/${route}`, { headers });

  beforeAll(async () => {
    ctx = await setupEndUsersApp({
      name: 'end-users-policies',
      pluginConfig: { trustedOrigins: [TEST_ORIGIN] },
      seed: { adminUsers: [SUPER_ADMIN] },
      scaffold: scaffoldPolicyRoutes,
    });
    rq = createClient(ctx.server);
    rqAdmin = await createAdminClient(ctx.server, SUPER_ADMIN);

    await runInServer(ctx.server, 'policies', 'createRole', { name: 'Editors' });
    await runInServer(ctx.server, 'policies', 'createRole', { name: 'Reviewers' });
  });

  afterAll(stopAllServers);

  it('refuses an anonymous caller on every route, as one who has to sign in', async () => {
    for (const route of ROUTE_NAMES) {
      const res = await get(route);

      refused(res, 'AUTHENTICATION_REQUIRED');
      expect(res.body.error.message).toBe('You need to sign in to do this.');
    }
  });

  it('refuses an API token: it is not a signed-in user', async () => {
    const created = await rqAdmin.post('/admin/api-tokens', {
      body: {
        name: `end-users-policies-${Date.now()}`,
        description: 'test',
        type: 'full-access',
        lifespan: null,
      },
    });

    expect(created.status).toBe(201);

    const token = created.body.data.accessKey as string;

    try {
      refused(await get('authenticated', bearer(token)), 'AUTHENTICATION_REQUIRED');
    } finally {
      await rqAdmin.delete(`/admin/api-tokens/${created.body.data.id}`);
    }
  });

  it('lets a signed-in user through is-authenticated', async () => {
    const { token, documentId } = await userWith();
    const res = await get('authenticated', bearer(token));

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ passed: 'authenticated', user: documentId });
  });

  it('lets a user holding the role through has-role, and refuses one who does not', async () => {
    const editor = await userWith({ roles: ['Authenticated', 'Editors'] });
    const reviewer = await userWith({ roles: ['Authenticated', 'Reviewers'] });

    expect((await get('editor', bearer(editor.token))).status).toBe(200);

    const res = await get('editor', bearer(reviewer.token));

    refused(res, 'ROLE_REQUIRED');
    // The message does not tell a caller which roles would do
    expect(res.body.error.message).toBe('Your roles do not allow this.');
  });

  it('needs every role with mode all', async () => {
    const both = await userWith({ roles: ['Editors', 'Reviewers'] });
    const one = await userWith({ roles: ['Editors'] });

    expect((await get('editor-and-reviewer', bearer(both.token))).status).toBe(200);
    refused(await get('editor-and-reviewer', bearer(one.token)), 'ROLE_REQUIRED');
  });

  it('lets a verified user through is-verified, and refuses one who has not verified', async () => {
    const verified = await userWith({ emailVerified: true });
    const unverified = await userWith({ emailVerified: false });

    expect((await get('verified', bearer(verified.token))).status).toBe(200);
    refused(await get('verified', bearer(unverified.token)), 'EMAIL_NOT_VERIFIED');
  });

  it('lets a user through has-two-factor once their session passed a second factor, and refuses one without', async () => {
    const enrolled = await userWith({ twoFactorEnabled: true });
    const without = await userWith({ twoFactorEnabled: false });

    // Two-factor is on, but this session never gave a second factor
    refused(await get('two-factor', bearer(enrolled.token)), 'TWO_FACTOR_REQUIRED');

    // Once the session has passed it, as a code at the challenge records, the user is let in
    await queryDb(ctx.server, SESSION_UID, 'updateMany', {
      where: { userId: enrolled.documentId },
      data: { twoFactorVerified: true },
    });

    expect((await get('two-factor', bearer(enrolled.token))).status).toBe(200);
    refused(await get('two-factor', bearer(without.token)), 'TWO_FACTOR_REQUIRED');

    // Read on each request: turning it off refuses the very next one
    await queryDb(ctx.server, USER_UID, 'update', {
      where: { documentId: enrolled.documentId },
      data: { twoFactorEnabled: false },
    });

    refused(await get('two-factor', bearer(enrolled.token)), 'TWO_FACTOR_REQUIRED');
  });
});

describe('end-users: has-role with no roles', () => {
  afterAll(stopAllServers);

  it('stops the start, so a route is never open to everyone by mistake', async () => {
    await expect(
      setupEndUsersApp({
        name: 'end-users-policies-misconfigured',
        env: { END_USERS_POLICY_ROUTES: 'misconfigured' },
        scaffold: scaffoldPolicyRoutes,
      })
    ).rejects.toThrow('Invalid config passed to "plugin::end-users.has-role" policy.');
  });
});
