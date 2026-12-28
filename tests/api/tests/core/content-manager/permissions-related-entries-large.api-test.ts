import path from 'node:path';

import type { UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  runInServer,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../helpers';
import { asRq, type Rq } from './utils/rq';

const bookUid: UID.ContentType = 'api::large-book.large-book';
const shelfUid: UID.ContentType = 'api::large-shelf.large-shelf';

const bookModel: ContentTypeDefinition = {
  kind: 'collectionType',
  singularName: 'large-book',
  pluralName: 'large-books',
  displayName: 'Large book',
  draftAndPublish: false,
  attributes: { label: { type: 'string' }, secretNote: { type: 'string' } },
};

const shelfModel: ContentTypeDefinition = {
  kind: 'collectionType',
  singularName: 'large-shelf',
  pluralName: 'large-shelves',
  displayName: 'Large shelf',
  draftAndPublish: false,
  attributes: {
    label: { type: 'string' },
    books: { type: 'relation', relation: 'oneToMany', target: bookUid },
  },
};

const READ = 'plugin::content-manager.explorer.read';

// More related entries than the bind parameter limit of SQLite (32,766)
const BOOKS_COUNT = 33000;

// The read permissions of books include one with a condition, so the conditions are checked
// on each related book
const readerRole = {
  name: 'large-reader',
  code: 'large-reader',
  description: 'reader',
  permissions: [
    { action: READ, subject: shelfUid, properties: { fields: ['label', 'books'] } },
    { action: READ, subject: bookUid, properties: { fields: ['label'] } },
  ],
};

const creatorRole = {
  name: 'large-creator',
  code: 'large-creator',
  description: 'creator',
  permissions: [
    {
      action: READ,
      subject: bookUid,
      properties: { fields: ['label', 'secretNote'] },
      conditions: ['admin::is-creator'],
    },
  ],
};

const readerUser = {
  firstname: 'large',
  lastname: 'reader',
  email: 'large.reader@strapi.io',
  password: 'Reader123',
  roles: [readerRole.code, creatorRole.code],
};

/**
 * The read conditions of the related entries are checked with queries on their ids, which must
 * not bind more parameters than the database allows.
 */
describe('Admin Permissions - large relations', () => {
  let ctx: TestApp;
  let rq: Rq;

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-permissions-large',
      scaffold(app) {
        [bookModel, shelfModel].forEach((model) => scaffoldContentType(app, model));
        scaffoldServerScript(
          app,
          path.join(__dirname, 'server/permissions-related-entries-large.js')
        );
      },
      seed: {
        adminRoles: [readerRole, creatorRole],
        adminUsers: [SUPER_ADMIN, readerUser],
      },
    });

    await runInServer(ctx.server, 'permissions-related-entries-large', 'seedShelf', {
      shelfUid,
      bookUid,
      count: BOOKS_COUNT,
    });

    rq = asRq(await createAdminClient(ctx.server, readerUser));
  });

  afterAll(stopAllServers);

  test('lists the entries of a relation with more entries than the bind parameter limit', async () => {
    const res = await rq({
      method: 'GET',
      url: `/content-manager/collection-types/${shelfUid}`,
      qs: { filters: { books: { id: { $notNull: true } } } },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.results).toHaveLength(1);

    const { books } = res.body.results[0];
    expect(books).toHaveLength(BOOKS_COUNT);
    // The user created none of the books: only the rule without conditions applies
    books.forEach((book: object) => {
      expect(book).toHaveProperty('label');
      expect(book).not.toHaveProperty('secretNote');
    });
  });
});
