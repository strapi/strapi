import type { Core, UID } from '@strapi/types';

import { createTestBuilder } from 'api-tests/builder';
import { createStrapiInstance } from 'api-tests/strapi';
import { createAuthRequest } from 'api-tests/request';
import { createUtils } from 'api-tests/utils';

const ownerUid: UID.ContentType = 'api::picker-owner.picker-owner';
const ownerModel = {
  kind: 'collectionType',
  singularName: 'picker-owner',
  pluralName: 'picker-owners',
  displayName: 'Picker owner',
  draftAndPublish: false,
  attributes: {
    name: { type: 'string' },
    secret: { type: 'string' },
  },
};

const tagUid: UID.ContentType = 'api::picker-tag.picker-tag';
const tagModel = {
  kind: 'collectionType',
  singularName: 'picker-tag',
  pluralName: 'picker-tags',
  displayName: 'Picker tag',
  draftAndPublish: false,
  attributes: {
    name: { type: 'string' },
    owner: { type: 'relation', relation: 'manyToOne', target: ownerUid },
  },
};

const pageUid: UID.ContentType = 'api::picker-page.picker-page';
const pageModel = {
  kind: 'collectionType',
  singularName: 'picker-page',
  pluralName: 'picker-pages',
  displayName: 'Picker page',
  draftAndPublish: false,
  attributes: {
    title: { type: 'string' },
    tags: { type: 'relation', relation: 'manyToMany', target: tagUid },
  },
};

const READ = 'plugin::content-manager.explorer.read';

type Permission = {
  action: string;
  subject: UID.ContentType;
  properties?: { fields?: string[] };
  conditions?: string[];
};

type Relation = Record<string, unknown> & { documentId: string };

/**
 * The relation picker (find available and find existing relations) only returns, filters and sorts
 * on the fields of the target content type the user can read, and never returns fields of the
 * entries related to the targets the user can't read.
 */
describe('Admin Permissions - relation picker', () => {
  const builder = createTestBuilder();
  let strapi: Core.Strapi;
  let utils: ReturnType<typeof createUtils>;

  const roleIds: Array<string | number> = [];
  const userIds: Array<string | number> = [];
  const requests: Record<string, Awaited<ReturnType<typeof createAuthRequest>>> = {};

  let pageDocumentId: string;

  /**
   * Creates a user with one role per list of permissions.
   */
  const createUserWithRoles = async (name: string, rolesPermissions: Permission[][]) => {
    const roles = await Promise.all(
      rolesPermissions.map(async (permissions, index) => {
        const role = await utils.createRole({
          name: `picker-${name}-${index}`,
          description: `${name} role ${index}`,
        });
        await utils.assignPermissionsToRole(role.id, permissions);
        roleIds.push(role.id);

        return role;
      })
    );

    const user = await utils.createUser({
      firstname: name,
      lastname: 'User',
      email: `relations-picker.${name}@strapi.io`,
      roles: roles.map((role) => role.id),
    });

    userIds.push(user.id);
    requests[name] = await createAuthRequest({ strapi, userInfo: user });
  };

  beforeAll(async () => {
    await builder.addContentTypes([ownerModel, tagModel, pageModel]).build();

    strapi = await createStrapiInstance();
    utils = createUtils(strapi);

    const owner = await strapi.documents(ownerUid).create({
      data: { name: 'Owner name', secret: 'x' },
    });
    const tag = await strapi.documents(tagUid).create({
      data: { name: 'Hidden tag name', owner: owner.documentId },
    });
    const page = await strapi.documents(pageUid).create({
      data: { title: 'Page', tags: [tag.documentId] },
    });
    pageDocumentId = page.documentId;

    // Can read the pages and the tags, but not the owners of the tags
    await createUserWithRoles('reader', [
      [
        { action: READ, subject: pageUid, properties: { fields: ['title', 'tags'] } },
        { action: READ, subject: tagUid, properties: { fields: ['name', 'owner'] } },
      ],
    ]);

    // Can read the pages, but not the tags
    await createUserWithRoles('page-reader', [
      [{ action: READ, subject: pageUid, properties: { fields: ['title', 'tags'] } }],
    ]);

    // Can read the owner of every tag, and the name of the tags they created only
    await createUserWithRoles('creator', [
      [
        { action: READ, subject: pageUid, properties: { fields: ['title', 'tags'] } },
        { action: READ, subject: tagUid, properties: { fields: ['owner'] } },
      ],
      [
        {
          action: READ,
          subject: tagUid,
          properties: { fields: ['name'] },
          conditions: ['admin::is-creator'],
        },
      ],
    ]);
  });

  afterAll(async () => {
    await utils.deleteUsersById(userIds);
    await utils.deleteRolesById(roleIds);

    await strapi.destroy();
    await builder.cleanup();
  });

  test('a populated relation of the targets is not returned with fields the user cannot read', async () => {
    const res = await requests.reader({
      method: 'GET',
      url: `/content-manager/relations/${pageUid}/tags?populate[owner][filters][secret][$eq]=x`,
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.results).toHaveLength(1);
    expect(res.body.results[0].name).toBe('Hidden tag name');
    expect(res.body.results[0].owner?.secret).toBeUndefined();
    expect(res.body.results[0].owner?.name).toBeUndefined();
  });

  test('searching relations is forbidden when the user cannot read the target', async () => {
    const res = await requests['page-reader']({
      method: 'GET',
      url: `/content-manager/relations/${pageUid}/tags`,
      qs: { _q: 'Hidden' },
    });

    expect(res.statusCode).toBe(403);
  });

  test('the available relations only return the main field when the user can read it', async () => {
    const res = await requests.creator({
      method: 'GET',
      url: `/content-manager/relations/${pageUid}/tags`,
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.results).toHaveLength(1);
    expect(res.body.results[0].documentId).toEqual(expect.any(String));
    expect(res.body.results[0].name).toBeUndefined();
  });

  test('the search only matches the main field when the user can read it', async () => {
    const search = async (value: string) => {
      const res = await requests.creator({
        method: 'GET',
        url: `/content-manager/relations/${pageUid}/tags`,
        qs: { _q: value },
      });

      expect(res.statusCode).toBe(200);

      return res.body.pagination.total;
    };

    // A right and a wrong guess of a name the user cannot read give the same results
    expect(await search('Hidden tag')).toBe(await search('Wrong guess'));
  });

  test('a client filter or sort cannot use a field only a rule with conditions grants', async () => {
    const find = async (qs: Record<string, unknown>) => {
      const res = await requests.creator({
        method: 'GET',
        url: `/content-manager/relations/${pageUid}/tags`,
        qs,
      });

      expect(res.statusCode).toBe(200);

      return res.body;
    };

    // A right and a wrong guess of a name the user cannot read give the same results
    const rightGuess = await find({ filters: { name: { $eq: 'Hidden tag name' } } });
    const wrongGuess = await find({ filters: { name: { $eq: 'Wrong guess' } } });
    expect(rightGuess.pagination.total).toBe(wrongGuess.pagination.total);

    // More tags with distinct names, so that a sort on the name would change the order
    const extraTags = await Promise.all(
      ['Another tag', 'Zealous tag'].map((name) =>
        strapi.documents(tagUid).create({ data: { name } })
      )
    );

    try {
      const order = async (sort: string) =>
        (await find({ sort })).results.map((tag: Relation) => tag.documentId);

      const ascending = await order('name:asc');
      const descending = await order('name:desc');

      expect(ascending).toHaveLength(3);
      // The name sort is ignored: both fall back to the main-field sort
      expect(ascending).toEqual(descending);
    } finally {
      await Promise.all(
        extraTags.map((tag) => strapi.documents(tagUid).delete({ documentId: tag.documentId }))
      );
    }
  });

  test('the existing relations only return the main field when the user can read it', async () => {
    const res = await requests.creator({
      method: 'GET',
      url: `/content-manager/relations/${pageUid}/${pageDocumentId}/tags`,
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.results).toHaveLength(1);
    expect(res.body.results.map((tag: Relation) => tag.documentId)).toEqual([expect.any(String)]);
    expect(res.body.results[0].name).toBeUndefined();
  });

  test('the super admin gets the main field of the relations', async () => {
    const adminRq = await createAuthRequest({ strapi });

    const available = await adminRq({
      method: 'GET',
      url: `/content-manager/relations/${pageUid}/tags`,
      qs: { _q: 'Hidden tag' },
    });
    expect(available.statusCode).toBe(200);
    expect(available.body.results.map((tag: Relation) => tag.name)).toEqual(['Hidden tag name']);

    const existing = await adminRq({
      method: 'GET',
      url: `/content-manager/relations/${pageUid}/${pageDocumentId}/tags`,
    });
    expect(existing.statusCode).toBe(200);
    expect(existing.body.results.map((tag: Relation) => tag.name)).toEqual(['Hidden tag name']);
  });
});
