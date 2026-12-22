import type { UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  scaffoldContentType,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../helpers';
import { asRq, type Rq } from './utils/rq';

const bookUid: UID.ContentType = 'api::bulk-sort-book.bulk-sort-book';
const bookModel: ContentTypeDefinition = {
  kind: 'collectionType',
  singularName: 'bulk-sort-book',
  pluralName: 'bulk-sort-books',
  displayName: 'Bulk sort book',
  draftAndPublish: false,
  attributes: {
    label: { type: 'string' },
    secretNote: { type: 'string' },
  },
};

const articleUid: UID.CollectionType = 'api::bulk-sort-article.bulk-sort-article';
const articleModel: ContentTypeDefinition = {
  kind: 'collectionType',
  singularName: 'bulk-sort-article',
  pluralName: 'bulk-sort-articles',
  displayName: 'Bulk sort article',
  draftAndPublish: true,
  attributes: {
    title: { type: 'string' },
    secret: { type: 'string' },
    book: { type: 'relation', relation: 'oneToOne', target: bookUid },
  },
};

type Article = { documentId: string };

// Can read the title and the book of the articles, but not their secret nor the books
const readerRole = {
  name: 'bulk-find-for-validation-sort',
  code: 'bulk-find-for-validation-sort',
  description: 'Reads the article titles and books',
  permissions: [
    {
      action: 'plugin::content-manager.explorer.read',
      subject: articleUid,
      properties: { fields: ['title', 'book'] },
    },
  ],
};

const readerUser = {
  firstname: 'bulk',
  lastname: 'Reader',
  email: 'bulk-find-for-validation.sort@strapi.io',
  password: 'Reader123',
  roles: [readerRole.code],
};

// Can read the title of every article, and the secret of the articles they created only
const creatorRole = {
  name: 'bulk-find-for-validation-sort-creator',
  code: 'bulk-find-for-validation-sort-creator',
  description: 'Reads the article titles, and the secrets of their own articles',
  permissions: [
    {
      action: 'plugin::content-manager.explorer.read',
      subject: articleUid,
      properties: { fields: ['title'] },
    },
    {
      action: 'plugin::content-manager.explorer.read',
      subject: articleUid,
      properties: { fields: ['secret'] },
      conditions: ['admin::is-creator'],
    },
  ],
};

const creatorUser = {
  firstname: 'bulk',
  lastname: 'Creator',
  email: 'bulk-find-for-validation.sort-creator@strapi.io',
  password: 'Creator123',
  roles: [creatorRole.code],
};

/**
 * The sort of the documents to validate before a bulk action only uses the fields the user can
 * read, of the content type and of the related content types.
 */
describe('Admin Permissions - bulk find for validation sort', () => {
  let ctx: TestApp;
  let adminRq: Rq;
  let readerRq: Rq;
  let creatorRq: Rq;

  let documentIds: string[];

  const orderOf = async (rq: Rq, sort: string) => {
    const res = await rq({
      method: 'POST',
      url: `/content-manager/collection-types/${articleUid}/actions/bulkFindForValidation`,
      body: { documentIds, sort },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.results).toHaveLength(documentIds.length);

    return res.body.results.map((article: Article) => article.documentId);
  };

  beforeAll(async () => {
    const values = ['a', 'b', 'c'];

    ctx = await setupApp({
      name: 'cm-bulk-find-sort',
      scaffold(app) {
        [bookModel, articleModel].forEach((model) => scaffoldContentType(app, model));
      },
      seed: {
        adminRoles: [readerRole, creatorRole],
        adminUsers: [SUPER_ADMIN, readerUser, creatorUser],
        entries: values.flatMap((value) => [
          {
            uid: bookUid,
            ref: `book-${value}`,
            data: { label: `Book ${value}`, secretNote: value },
          },
          {
            uid: articleUid,
            ref: `article-${value}`,
            data: { title: `Article ${value}`, secret: value, book: { $ref: `book-${value}` } },
          },
        ]),
      },
    });

    documentIds = ctx.seeded.entries
      .filter((entry) => entry.uid === articleUid)
      .map((entry) => entry.documentId);
    expect(documentIds).toHaveLength(values.length);

    adminRq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
    readerRq = asRq(await createAdminClient(ctx.server, readerUser));
    creatorRq = asRq(await createAdminClient(ctx.server, creatorUser));
  });

  afterAll(stopAllServers);

  test('a sort on a field the user cannot read does not change the order', async () => {
    expect(await orderOf(readerRq, 'secret:asc')).toEqual(await orderOf(readerRq, 'secret:desc'));
  });

  test('a sort on a related field the user cannot read does not change the order', async () => {
    expect(await orderOf(readerRq, 'book.secretNote:asc')).toEqual(
      await orderOf(readerRq, 'book.secretNote:desc')
    );
  });

  test('a sort on a field only a rule with conditions grants does not change the order', async () => {
    // The user created none of the articles, so they can't read any secret
    expect(await orderOf(creatorRq, 'secret:asc')).toEqual(await orderOf(creatorRq, 'secret:desc'));
  });

  test('a sort on a field the user can read is kept', async () => {
    expect(await orderOf(readerRq, 'title:desc')).toEqual([...documentIds].reverse());
  });

  test('the super admin can sort on every field', async () => {
    expect(await orderOf(adminRq, 'book.secretNote:desc')).toEqual([...documentIds].reverse());
  });
});
