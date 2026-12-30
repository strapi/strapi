import { createTestBuilder } from 'api-tests/builder';
import { createStrapiInstance } from 'api-tests/strapi';
import { createAuthRequest } from 'api-tests/request';
import { createUtils } from 'api-tests/utils';

const articleUid = 'api::uid-permissions-article.uid-permissions-article';
const articleModel = {
  kind: 'collectionType',
  displayName: 'uid-permissions-article',
  singularName: 'uid-permissions-article',
  pluralName: 'uid-permissions-articles',
  draftAndPublish: false,
  attributes: {
    title: { type: 'string' },
    slug: { type: 'uid', targetField: 'title' },
  },
};

const otherUid = 'api::uid-permissions-other.uid-permissions-other';
const otherModel = {
  kind: 'collectionType',
  displayName: 'uid-permissions-other',
  singularName: 'uid-permissions-other',
  pluralName: 'uid-permissions-others',
  draftAndPublish: false,
  attributes: {
    title: { type: 'string' },
  },
};

const existingSlug = 'existing-slug';

const generate = (rq) =>
  rq({
    method: 'POST',
    url: '/content-manager/uid/generate',
    body: { contentTypeUID: articleUid, field: 'slug', data: { title: 'New title' } },
  });

const checkAvailability = (rq) =>
  rq({
    method: 'POST',
    url: '/content-manager/uid/check-availability',
    body: { contentTypeUID: articleUid, field: 'slug', value: existingSlug },
  });

/**
 * The uid routes compare a value with the uids stored in a content type, so they need the
 * permission to create or update the content type's entries.
 */
describe('Content Manager - uid routes permissions', () => {
  const builder = createTestBuilder();
  let strapi;
  let utils;
  const roles = [];
  const users = [];
  const requests: Record<string, any> = {};

  const createRequestForRole = async (name: string, permissions: Array<Record<string, any>>) => {
    const role = await utils.createRole({ name, description: name });
    roles.push(role);
    await utils.assignPermissionsToRole(role.id, permissions);

    const user = await utils.createUser({
      firstname: name,
      lastname: 'User',
      email: `${name}@strapi.io`,
      roles: [role.id],
    });
    users.push(user);

    return createAuthRequest({ strapi, userInfo: user });
  };

  beforeAll(async () => {
    await builder.addContentTypes([articleModel, otherModel]).build();

    strapi = await createStrapiInstance();
    utils = createUtils(strapi);

    const adminRq = await createAuthRequest({ strapi });
    const created = await adminRq({
      method: 'POST',
      url: `/content-manager/collection-types/${articleUid}`,
      body: { title: 'Existing', slug: existingSlug },
    });
    expect(created.statusCode).toBe(201);

    const fields = { fields: ['title', 'slug'] };

    requests.readOnly = await createRequestForRole('uid-read-only', [
      { action: 'plugin::content-manager.explorer.read', subject: articleUid, properties: fields },
    ]);
    requests.otherContentType = await createRequestForRole('uid-other-content-type', [
      {
        action: 'plugin::content-manager.explorer.create',
        subject: otherUid,
        properties: { fields: ['title'] },
      },
      {
        action: 'plugin::content-manager.explorer.update',
        subject: otherUid,
        properties: { fields: ['title'] },
      },
    ]);
    requests.create = await createRequestForRole('uid-create', [
      {
        action: 'plugin::content-manager.explorer.create',
        subject: articleUid,
        properties: fields,
      },
    ]);
    requests.update = await createRequestForRole('uid-update', [
      {
        action: 'plugin::content-manager.explorer.update',
        subject: articleUid,
        properties: fields,
      },
    ]);
  });

  afterAll(async () => {
    await utils.deleteUsersById(users.map(({ id }) => id));
    await utils.deleteRolesById(roles.map(({ id }) => id));

    await strapi.destroy();
    await builder.cleanup();
  });

  describe.each([
    ['can only read the content type', 'readOnly'],
    ['can only edit another content type', 'otherContentType'],
  ])('a role that %s', (_, role) => {
    test('cannot generate a uid', async () => {
      const res = await generate(requests[role]);

      expect(res.statusCode).toBe(403);
    });

    test('cannot check whether a uid is taken', async () => {
      const res = await checkAvailability(requests[role]);

      expect(res.statusCode).toBe(403);
      expect(res.body.isAvailable).toBeUndefined();
    });
  });

  describe.each([
    ['create', 'create'],
    ['update', 'update'],
  ])('a role that can %s entries', (_, role) => {
    test('can generate a uid', async () => {
      const res = await generate(requests[role]);

      expect(res.statusCode).toBe(200);
      expect(res.body.data).toBe('new-title');
    });

    test('can check whether a uid is taken', async () => {
      const res = await checkAvailability(requests[role]);

      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual({ isAvailable: false, suggestion: `${existingSlug}-1` });
    });
  });
});
