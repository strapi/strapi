import type { UID } from '@strapi/types';
import { createTestBuilder } from 'api-tests/builder';
import { createStrapiInstance } from 'api-tests/strapi';
import { createAuthRequest } from 'api-tests/request';
import { createUtils } from 'api-tests/utils';

/**
 * A single type nobody created yet answers 404 to every user who can read it, so the admin can
 * say it is not created. Before, a user who could not create it got a 403, and the admin showed
 * an error. When the entry exists in another locale or status, that user still gets a 403.
 */
const SINGLE_TYPE: UID.SingleType = 'api::not-created-homepage.not-created-homepage';
const URL = `/content-manager/single-types/${SINGLE_TYPE}`;

const singleType = {
  kind: 'singleType',
  displayName: 'Not created homepage',
  singularName: 'not-created-homepage',
  pluralName: 'not-created-homepages',
  draftAndPublish: true,
  attributes: {
    title: { type: 'string' },
  },
};

describe('CM API - single type nobody created yet', () => {
  const builder = createTestBuilder();
  let strapi: any;
  let utils: ReturnType<typeof createUtils>;
  let rqAdmin: any;
  const rq: Record<'reader' | 'noRead', any> = {} as never;
  const roleIds: number[] = [];
  const userIds: number[] = [];

  const createUserWithPermissions = async (name: string, actions: string[]) => {
    const role = await utils.createRole({ name: `not-created-${name}`, description: '' });
    roleIds.push(role.id);

    await utils.assignPermissionsToRole(
      role.id,
      actions.map((action) => ({
        action: `plugin::content-manager.explorer.${action}`,
        subject: SINGLE_TYPE,
        properties: { fields: ['title'] },
      }))
    );

    const user = await utils.createUser({
      firstname: name,
      lastname: 'Test',
      email: `not-created-${name.toLowerCase()}@test.com`,
      password: 'fooBar42',
      roles: [role.id],
    });
    userIds.push(user.id);

    return createAuthRequest({ strapi, userInfo: { ...user, password: 'fooBar42' } });
  };

  beforeAll(async () => {
    await builder.addContentTypes([singleType]).build();

    strapi = await createStrapiInstance();
    utils = createUtils(strapi);
    rqAdmin = await createAuthRequest({ strapi });

    rq.reader = await createUserWithPermissions('Reader', ['read']);
    rq.noRead = await createUserWithPermissions('Nobody', ['update']);
  });

  afterEach(async () => {
    await strapi.db.query(SINGLE_TYPE).deleteMany({});
  });

  afterAll(async () => {
    await utils.deleteUsersById(userIds);
    await utils.deleteRolesById(roleIds);
    await strapi.destroy();
    await builder.cleanup();
  });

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
    await rqAdmin({ method: 'PUT', url: URL, body: { title: 'Draft only' } });

    const res = await rq.reader({ method: 'GET', url: `${URL}?status=published` });

    expect(res.statusCode).toBe(403);
  });

  test('gives the entry to a user who can read it once it is created', async () => {
    await rqAdmin({ method: 'PUT', url: URL, body: { title: 'Created by the admin' } });

    const res = await rq.reader({ method: 'GET', url: URL });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.title).toBe('Created by the admin');
  });
});
