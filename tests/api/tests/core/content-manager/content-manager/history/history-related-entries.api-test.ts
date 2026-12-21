import path from 'node:path';

import type { UID } from '@strapi/types';
import { afterAll, beforeAll, expect, test } from 'vitest';
import {
  runInServer,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';
import { describeIfFeature } from '@strapi/tests-shared/vitest';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../../../helpers';
import { asRq, type Rq } from '../../utils/rq';

const noteUid: UID.ContentType = 'api::history-note.history-note';
const noteModel: ContentTypeDefinition = {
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
const postModel: ContentTypeDefinition = {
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

// Can read the posts, but not the notes
const readerRole = {
  name: 'history-related-entries',
  code: 'history-related-entries',
  description: 'Reads the posts, not the notes',
  permissions: [
    {
      action: 'plugin::content-manager.explorer.read',
      subject: postUid,
      properties: { fields: ['title', 'note'] },
    },
  ],
};

const readerUser = {
  firstname: 'history',
  lastname: 'Reader',
  email: 'history.related-entries@strapi.io',
  password: 'Reader123',
  roles: [readerRole.code],
};

/**
 * Fields kept on a related entry the user can't read, and the status of the entry.
 */
const RELATED_ENTRY_FIELDS = new Set([
  'id',
  'documentId',
  'locale',
  'publishedAt',
  'updatedAt',
  'status',
]);

type RelationValue = { results: Array<Record<string, unknown>>; meta: { missingCount: number } };
type HistoryVersion = { data: { title?: string; note?: RelationValue } };

let ctx: TestApp;

const getServer = () => ctx?.server;

beforeAll(async () => {
  ctx = await setupApp({
    name: 'cm-history-related-entries',
    scaffold(app) {
      scaffoldContentType(app, noteModel);
      scaffoldContentType(app, postModel);
      scaffoldServerScript(app, path.join(__dirname, 'server/history.js'));
    },
    seed: {
      adminRoles: [readerRole],
      adminUsers: [SUPER_ADMIN, readerUser],
      entries: [
        {
          uid: noteUid,
          ref: 'note',
          data: { label: 'Note label', secretNote: 'Secret note' },
        },
      ],
    },
  });
});

afterAll(stopAllServers);

/**
 * The related entries of the history versions are sanitized with the user's read permissions on
 * their content type.
 */
describeIfFeature('cms-content-history', getServer, 'History - related entries', () => {
  let adminRq: Rq;
  let readerRq: Rq;

  let postDocumentId: string;

  const versionsOf = async (rq: Rq) => {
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
    adminRq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
    readerRq = asRq(await createAdminClient(ctx.server, readerUser));

    const note = ctx.seeded.entries.find((entry) => entry.uid === noteUid)!;

    // Created through the content manager, so that a history version is saved
    const post = await adminRq({
      method: 'POST',
      url: `/content-manager/collection-types/${postUid}`,
      body: { title: 'Post title', note: { connect: [{ documentId: note.documentId }] } },
    });
    expect(post.statusCode).toBe(201);
    postDocumentId = post.body.data.documentId;

    // History rows are written after the document write responds: wait for them
    await runInServer(ctx.server, 'history', 'settleTransactionHooks');
  });

  test('the related entries of a type the user cannot read only keep their identifiers', async () => {
    const [version] = await versionsOf(readerRq);

    expect(version.data.title).toBe('Post title');
    expect(version.data.note?.results).toHaveLength(1);

    const [note] = version.data.note?.results ?? [];

    expect(note.documentId).toEqual(expect.any(String));
    expect(Object.keys(note).filter((key) => !RELATED_ENTRY_FIELDS.has(key))).toEqual([]);
  });

  test('the super admin gets the related entries in full', async () => {
    const [version] = await versionsOf(adminRq);

    expect(version.data.note?.results).toEqual([
      expect.objectContaining({ label: 'Note label', secretNote: 'Secret note' }),
    ]);
  });
});
