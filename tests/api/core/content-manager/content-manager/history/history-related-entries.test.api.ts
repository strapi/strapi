import type { Core, UID } from '@strapi/types';

import { createTestBuilder } from 'api-tests/builder';
import { createStrapiInstance } from 'api-tests/strapi';
import { createAuthRequest } from 'api-tests/request';
import { createUtils, describeOnCondition } from 'api-tests/utils';

const edition = process.env.STRAPI_DISABLE_EE === 'true' ? 'CE' : 'EE';

const noteUid: UID.ContentType = 'api::history-note.history-note';
const noteModel = {
  kind: 'collectionType',
  singularName: 'history-note',
  pluralName: 'history-notes',
  displayName: 'History note',
  draftAndPublish: false,
  attributes: {
    label: { type: 'string' },
    secretNote: { type: 'string' },
  },
};

const postUid: UID.ContentType = 'api::history-post.history-post';
const postModel = {
  kind: 'collectionType',
  singularName: 'history-post',
  pluralName: 'history-posts',
  displayName: 'History post',
  draftAndPublish: true,
  attributes: {
    title: { type: 'string' },
    note: { type: 'relation', relation: 'manyToOne', target: noteUid },
  },
};

/**
 * Fields kept on a related entry the user can't read, and the status of the entry.
 */
const RELATED_ENTRY_FIELDS = ['id', 'documentId', 'locale', 'publishedAt', 'updatedAt', 'status'];

type RelationValue = { results: Array<Record<string, unknown>>; meta: { missingCount: number } };
type HistoryVersion = { data: { title?: string; note?: RelationValue } };

/**
 * The related entries of the history versions are sanitized with the user's read permissions on
 * their content type.
 */
describeOnCondition(edition === 'EE')('History - related entries', () => {
  const builder = createTestBuilder();
  let strapi: Core.Strapi;
  let utils: ReturnType<typeof createUtils>;
  let adminRq: Awaited<ReturnType<typeof createAuthRequest>>;
  let readerRq: Awaited<ReturnType<typeof createAuthRequest>>;

  let roleId: string | number;
  let userId: string | number;
  let postDocumentId: string;

  const versionsOf = async (rq: Awaited<ReturnType<typeof createAuthRequest>>) => {
    const res = await rq({
      method: 'GET',
      url: '/content-manager/history-versions/',
      qs: { contentType: postUid, documentId: postDocumentId },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.length).toBeGreaterThan(0);

    return res.body.data as HistoryVersion[];
  };

  beforeAll(async () => {
    await builder.addContentTypes([noteModel, postModel]).build();

    strapi = await createStrapiInstance();
    utils = createUtils(strapi);
    adminRq = await createAuthRequest({ strapi });

    const note = await strapi.documents(noteUid).create({
      data: { label: 'Note label', secretNote: 'Secret note' },
    });

    // Created through the content manager, so that a history version is saved
    const post = await adminRq({
      method: 'POST',
      url: `/content-manager/collection-types/${postUid}`,
      body: { title: 'Post title', note: { connect: [{ documentId: note.documentId }] } },
    });
    expect(post.statusCode).toBe(201);
    postDocumentId = post.body.data.documentId;

    // Can read the posts, but not the notes
    const role = await utils.createRole({
      name: 'history-related-entries',
      description: 'Reads the posts, not the notes',
    });
    roleId = role.id;
    await utils.assignPermissionsToRole(role.id, [
      {
        action: 'plugin::content-manager.explorer.read',
        subject: postUid,
        properties: { fields: ['title', 'note'] },
      },
    ]);

    const user = await utils.createUser({
      firstname: 'history',
      lastname: 'Reader',
      email: 'history.related-entries@strapi.io',
      roles: [role.id],
    });
    userId = user.id;
    readerRq = await createAuthRequest({ strapi, userInfo: user });
  });

  afterAll(async () => {
    await utils.deleteUsersById([userId]);
    await utils.deleteRolesById([roleId]);

    await strapi.destroy();
    await builder.cleanup();
  });

  test('the related entries of a type the user cannot read only keep their identifiers', async () => {
    const [version] = await versionsOf(readerRq);

    expect(version.data.title).toBe('Post title');
    expect(version.data.note?.results).toHaveLength(1);

    const [note] = version.data.note?.results ?? [];

    expect(note.documentId).toEqual(expect.any(String));
    expect(Object.keys(note).filter((key) => !RELATED_ENTRY_FIELDS.includes(key))).toEqual([]);
  });

  test('the super admin gets the related entries in full', async () => {
    const [version] = await versionsOf(adminRq);

    expect(version.data.note?.results).toEqual([
      expect.objectContaining({ label: 'Note label', secretNote: 'Secret note' }),
    ]);
  });
});
