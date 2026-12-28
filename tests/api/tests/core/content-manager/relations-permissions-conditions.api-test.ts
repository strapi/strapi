import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  scaffoldContentType,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../helpers';
import { asRq, type Rq } from './utils/rq';

const tagUid: UID.ContentType = 'api::conditions-tag.conditions-tag';
const tagModel: ContentTypeDefinition = {
  kind: 'collectionType',
  singularName: 'conditions-tag',
  pluralName: 'conditions-tags',
  displayName: 'Conditions tag',
  draftAndPublish: false,
  attributes: {
    name: { type: 'string' },
  },
};

const shopUid: UID.ContentType = 'api::conditions-shop.conditions-shop';
const shopModel: ContentTypeDefinition = {
  kind: 'collectionType',
  singularName: 'conditions-shop',
  pluralName: 'conditions-shops',
  displayName: 'Conditions shop',
  draftAndPublish: false,
  attributes: {
    name: { type: 'string' },
    tags: { type: 'relation', relation: 'oneToMany', target: tagUid },
  },
};

// More than the default page size of 10, so a load without page params would miss some
const OWN_TAGS_COUNT = 12;
const OTHER_TAGS_COUNT = 3;
const TOTAL_TAGS_COUNT = OWN_TAGS_COUNT + OTHER_TAGS_COUNT;

/**
 * When the read permission on the relation target has conditions, the relations of an entry are
 * loaded in two steps: the ids of the page, then the main field of the relations the user can
 * read. Each relation the user can read must come back with its main field, whatever the page.
 */
describe('Admin Permissions - relations of an entry under a conditioned read permission', () => {
  let ctx: TestApp;
  let adminRq: Rq;
  let restrictedRq: Rq;
  let shopDocumentId: Data.DocumentID;
  const ownTagIds = new Set<Data.DocumentID>();
  const otherTagIds = new Set<Data.DocumentID>();

  const restrictedRole = {
    name: 'role-relations-conditions',
    code: 'role-relations-conditions',
    description: 'Reads only the tags it created',
    permissions: [
      {
        action: 'plugin::content-manager.explorer.read',
        subject: shopUid,
        properties: { fields: ['name', 'tags'] },
      },
      {
        action: 'plugin::content-manager.explorer.create',
        subject: tagUid,
        properties: { fields: ['name'] },
      },
      {
        action: 'plugin::content-manager.explorer.read',
        subject: tagUid,
        properties: { fields: ['name'] },
        conditions: ['admin::is-creator'],
      },
    ],
  };
  const restrictedUser = {
    firstname: 'restricted',
    lastname: 'User',
    email: 'relations-conditions.restricted@strapi.io',
    password: 'Restricted123',
    roles: [restrictedRole.code],
  };

  const createTag = async (rq: Rq, name: string): Promise<Data.DocumentID> => {
    const res = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${tagUid}`,
      body: { name },
    });
    expect(res.statusCode).toBe(201);

    return res.body.data.documentId;
  };

  const expectMainFieldOnReadableTagsOnly = (
    results: Array<{ documentId: Data.DocumentID; name?: unknown }>
  ) => {
    results.forEach((tag) => {
      if (ownTagIds.has(tag.documentId) === true) {
        expect(tag.name).toEqual(expect.any(String));
      } else {
        expect(otherTagIds.has(tag.documentId)).toBe(true);
        expect(tag.name).toBeUndefined();
      }
    });
  };

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-relations-permissions-conditions',
      scaffold(app) {
        [tagModel, shopModel].forEach((model) => scaffoldContentType(app, model));
      },
      seed: { adminRoles: [restrictedRole], adminUsers: [SUPER_ADMIN, restrictedUser] },
    });

    adminRq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
    restrictedRq = asRq(await createAdminClient(ctx.server, restrictedUser));

    for (let i = 0; i < OWN_TAGS_COUNT; i += 1) {
      ownTagIds.add(await createTag(restrictedRq, `Own tag ${i + 1}`));
    }
    for (let i = 0; i < OTHER_TAGS_COUNT; i += 1) {
      otherTagIds.add(await createTag(adminRq, `Other tag ${i + 1}`));
    }

    const shop = await adminRq({
      method: 'POST',
      url: `/content-manager/collection-types/${shopUid}`,
      body: { name: 'Shop', tags: { connect: [...ownTagIds, ...otherTagIds] } },
    });
    expect(shop.statusCode).toBe(201);
    shopDocumentId = shop.body.data.documentId;
  });

  afterAll(stopAllServers);

  test('a page larger than 10 returns the main field of every relation the user can read', async () => {
    const res = await restrictedRq({
      method: 'GET',
      url: `/content-manager/relations/${shopUid}/${shopDocumentId}/tags`,
      qs: { page: 1, pageSize: 20 },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.pagination).toMatchObject({
      page: 1,
      pageSize: 20,
      total: TOTAL_TAGS_COUNT,
    });
    expect(res.body.results).toHaveLength(TOTAL_TAGS_COUNT);
    expect(
      res.body.results.filter((tag: { name?: unknown }) => tag.name !== undefined)
    ).toHaveLength(OWN_TAGS_COUNT);
    expectMainFieldOnReadableTagsOnly(res.body.results);
  });

  test('a page after the first returns the main field of every relation the user can read', async () => {
    const res = await restrictedRq({
      method: 'GET',
      url: `/content-manager/relations/${shopUid}/${shopDocumentId}/tags`,
      qs: { page: 2, pageSize: 5 },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.pagination).toMatchObject({ page: 2, pageSize: 5, total: TOTAL_TAGS_COUNT });
    expect(res.body.results).toHaveLength(5);
    expectMainFieldOnReadableTagsOnly(res.body.results);
  });

  test('a page past the last one returns no relations and the pagination of the relations', async () => {
    const res = await restrictedRq({
      method: 'GET',
      url: `/content-manager/relations/${shopUid}/${shopDocumentId}/tags`,
      qs: { page: 5, pageSize: 5 },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      pagination: { page: 5, pageSize: 5, pageCount: 3, total: TOTAL_TAGS_COUNT },
      results: [],
    });
  });
});
