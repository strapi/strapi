'use strict';

const { createStrapiInstance } = require('api-tests/strapi');
const { createAuthRequest } = require('api-tests/request');
const { createUtils } = require('api-tests/utils');

let strapi;
let rq;
let rqEditor;
let utils;
let editorUserId;

describe('CM API - hidden content types are not readable by route (#23622)', () => {
  beforeAll(async () => {
    strapi = await createStrapiInstance();
    utils = createUtils(strapi);
    rq = await createAuthRequest({ strapi });

    const editorRole = await strapi.db.query('admin::role').findOne({
      where: { code: 'strapi-editor' },
    });

    const editorUser = await utils.createUser({
      email: 'editor-hidden-ct@test.com',
      firstname: 'Editor',
      lastname: 'HiddenCT',
      roles: [editorRole.id],
    });
    editorUserId = editorUser.id;

    rqEditor = await createAuthRequest({
      strapi,
      userInfo: { email: 'editor-hidden-ct@test.com' },
    });
  });

  afterAll(async () => {
    if (editorUserId) {
      await utils.deleteUserById(editorUserId);
    }
    await strapi.destroy();
  });

  test('super admin cannot read plugin::users-permissions.role via content manager', async () => {
    const role = await strapi.db.query('plugin::users-permissions.role').findOne({
      where: { type: 'public' },
    });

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
    const role = await strapi.db.query('plugin::users-permissions.role').findOne({
      where: { type: 'public' },
    });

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
    const role = await strapi.db.query('plugin::users-permissions.role').findOne({
      where: { type: 'public' },
    });

    const res = await rqEditor({
      method: 'GET',
      url: `/content-manager/collection-types/plugin::users-permissions.role/${role.documentId}`,
    });

    expect(res.statusCode).toBe(403);
  });
});
