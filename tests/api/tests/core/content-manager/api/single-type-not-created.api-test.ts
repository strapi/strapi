import type { UID } from '@strapi/types';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import {
  queryDb,
  scaffoldContentType,
  stopAllServers,
  type ContentTypeDefinition,
  type SeedPlan,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../helpers';
import { asRq, type Rq } from '../utils/rq';

/**
 * A single type nobody created yet answers 404 to every user who can read it, so the admin can
 * say it is not created. Before, a user who could not create it got a 403, and the admin showed
 * an error. When the entry exists in another locale or status, that user still gets a 403.
 */
const SINGLE_TYPE: UID.SingleType = 'api::not-created-homepage.not-created-homepage';
const URL = `/content-manager/single-types/${SINGLE_TYPE}`;

const singleType: ContentTypeDefinition = {
  kind: 'singleType',
  displayName: 'Not created homepage',
  singularName: 'not-created-homepage',
  pluralName: 'not-created-homepages',
  draftAndPublish: true,
  attributes: {
    title: { type: 'string' },
  },
};

type Role = NonNullable<SeedPlan['adminRoles']>[number];
type AdminUser = NonNullable<SeedPlan['adminUsers']>[number];

/** The role of a user and the user, seeded before the server starts. */
const createUserWithPermissions = (
  name: string,
  actions: string[]
): { role: Role; user: AdminUser } => {
  const code = `not-created-${name.toLowerCase()}`;
  const role: Role = {
    name: `not-created-${name}`,
    code,
    description: '',
    permissions: actions.map((action) => ({
      action: `plugin::content-manager.explorer.${action}`,
      subject: SINGLE_TYPE,
      properties: { fields: ['title'] },
    })),
  };

  const user: AdminUser = {
    firstname: name,
    lastname: 'Test',
    email: `not-created-${name.toLowerCase()}@test.com`,
    password: 'fooBar42',
    roles: [code],
  };

  return { role, user };
};

const READER = createUserWithPermissions('Reader', ['read']);
const NO_READ = createUserWithPermissions('Nobody', ['update']);

describe('CM API - single type nobody created yet', () => {
  let ctx: TestApp;
  let rqAdmin: Rq;
  const rq: Record<'reader' | 'noRead', Rq> = {} as never;

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-api-single-type-not-created',
      scaffold(app) {
        scaffoldContentType(app, singleType);
      },
      seed: {
        adminRoles: [READER.role, NO_READ.role],
        adminUsers: [SUPER_ADMIN, READER.user, NO_READ.user],
      },
    });
    rqAdmin = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));

    rq.reader = asRq(await createAdminClient(ctx.server, READER.user));
    rq.noRead = asRq(await createAdminClient(ctx.server, NO_READ.user));
  });

  afterEach(async () => {
    await queryDb(ctx.server, SINGLE_TYPE, 'deleteMany', {});
  });

  afterAll(stopAllServers);

  test('answers 404 to a user who can read it but not create it', async () => {
    const res = await rq.reader({ method: 'GET', url: URL });

    expect(res.statusCode).toBe(404);
    expect(res.body.error).toMatchObject({ name: 'NotFoundError' });
  });

  test('answers 404 to a user who can create it, as before', async () => {
    const res = await rqAdmin({ method: 'GET', url: URL });

    expect(res.statusCode).toBe(404);
  });

  test('still answers 403 to a user who cannot read it', async () => {
    const res = await rq.noRead({ method: 'GET', url: URL });

    expect(res.statusCode).toBe(403);
  });

  test('still answers 403 to a user who cannot create it when the entry exists, but not in the requested status', async () => {
    const created = await rqAdmin({ method: 'PUT', url: URL, body: { title: 'Draft only' } });
    expect(created.statusCode).toBe(200);

    const res = await rq.reader({ method: 'GET', url: `${URL}?status=published` });

    expect(res.statusCode).toBe(403);
  });

  test('gives the entry to a user who can read it once it is created', async () => {
    const created = await rqAdmin({
      method: 'PUT',
      url: URL,
      body: { title: 'Created by the admin' },
    });
    expect(created.statusCode).toBe(200);

    const res = await rq.reader({ method: 'GET', url: URL });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.title).toBe('Created by the admin');
  });
});
