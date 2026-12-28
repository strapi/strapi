import type { UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  scaffoldContentType,
  stopAllServers,
  type AdminPermission,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../helpers';
import { asRq, type Rq } from './utils/rq';

const ownerUid: UID.ContentType = 'api::picker-owner.picker-owner';
const ownerModel: ContentTypeDefinition = {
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
const tagModel: ContentTypeDefinition = {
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
const pageModel: ContentTypeDefinition = {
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

type Relation = Record<string, unknown> & { documentId: string };

// One user for each request the tests make, each with one role per list of permissions
const userDefinitions: Array<{ name: string; rolesPermissions: AdminPermission[][] }> = [
  // Can read the pages and the tags, but not the owners of the tags
  {
    name: 'reader',
    rolesPermissions: [
      [
        { action: READ, subject: pageUid, properties: { fields: ['title', 'tags'] } },
        { action: READ, subject: tagUid, properties: { fields: ['name', 'owner'] } },
      ],
    ],
  },
  // Can read the pages, but not the tags
  {
    name: 'page-reader',
    rolesPermissions: [
      [{ action: READ, subject: pageUid, properties: { fields: ['title', 'tags'] } }],
    ],
  },
  // Can read the owner of every tag, and the name of the tags they created only
  {
    name: 'creator',
    rolesPermissions: [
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
    ],
  },
];

const userOf = ({ name, rolesPermissions }: (typeof userDefinitions)[number]) => ({
  firstname: name,
  lastname: 'User',
  email: `relations-picker.${name}@strapi.io`,
  password: 'Picker123',
  roles: rolesPermissions.map((_, index) => `picker-${name}-${index}`),
});

const rolesOf = ({ name, rolesPermissions }: (typeof userDefinitions)[number]) =>
  rolesPermissions.map((permissions, index) => ({
    name: `picker-${name}-${index}`,
    code: `picker-${name}-${index}`,
    description: `${name} role ${index}`,
    permissions,
  }));

/**
 * The relation picker (find available and find existing relations) only returns, filters and sorts
 * on the fields of the target content type the user can read, and never returns fields of the
 * entries related to the targets the user can't read.
 */
describe('Admin Permissions - relation picker', () => {
  let ctx: TestApp;
  let adminRq: Rq;

  const requests: Record<string, Rq> = {};

  let pageDocumentId: string;

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-relations-picker-permissions',
      scaffold(app) {
        [ownerModel, tagModel, pageModel].forEach((model) => scaffoldContentType(app, model));
      },
      seed: {
        adminRoles: userDefinitions.flatMap(rolesOf),
        adminUsers: [SUPER_ADMIN, ...userDefinitions.map(userOf)],
        entries: [
          { uid: ownerUid, ref: 'owner', data: { name: 'Owner name', secret: 'x' } },
          { uid: tagUid, ref: 'tag', data: { name: 'Hidden tag name', owner: { $ref: 'owner' } } },
          { uid: pageUid, ref: 'page', data: { title: 'Page', tags: [{ $ref: 'tag' }] } },
        ],
      },
    });

    pageDocumentId = ctx.seeded.entries.find((entry) => entry.ref === 'page')!.documentId;

    adminRq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
    for (const definition of userDefinitions) {
      requests[definition.name] = asRq(await createAdminClient(ctx.server, userOf(definition)));
    }
  });

  afterAll(stopAllServers);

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
        documents<{ documentId: string }>(ctx.server, tagUid, 'create', { data: { name } })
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
        extraTags.map((tag) =>
          documents(ctx.server, tagUid, 'delete', { documentId: tag.documentId })
        )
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
