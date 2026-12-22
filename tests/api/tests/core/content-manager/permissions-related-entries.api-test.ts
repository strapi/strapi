import path from 'node:path';

import type { Data, UID } from '@strapi/types';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  documents,
  runInServer,
  scaffoldContentType,
  scaffoldServerScript,
  stopAllServers,
  type AdminPermission,
  type ContentTypeDefinition,
} from '@strapi/tests-shared';

import { createAdminClient, setupApp, SUPER_ADMIN, type TestApp } from '../../helpers';
import { asRq, type Rq } from './utils/rq';

type Entry = { documentId: Data.DocumentID; title?: string; [key: string]: unknown };

type Request = Rq;

const bookUid: UID.ContentType = 'api::related-book.related-book';
const shelfUid: UID.ContentType = 'api::related-shelf.related-shelf';
const bookModel: ContentTypeDefinition = {
  kind: 'collectionType',
  singularName: 'related-book',
  pluralName: 'related-books',
  displayName: 'Related book',
  draftAndPublish: false,
  attributes: {
    label: { type: 'string' },
    isbn: { type: 'string' },
    secretNote: { type: 'string' },
    pin: { type: 'password' },
    hiddenNote: { type: 'string', private: true },
    shelf: { type: 'relation', relation: 'manyToOne', target: shelfUid, inversedBy: 'books' },
  },
};

const shelfModel: ContentTypeDefinition = {
  kind: 'collectionType',
  singularName: 'related-shelf',
  pluralName: 'related-shelves',
  displayName: 'Related shelf',
  draftAndPublish: false,
  attributes: {
    label: { type: 'string' },
    secretNote: { type: 'string' },
    books: { type: 'relation', relation: 'oneToMany', target: bookUid, mappedBy: 'shelf' },
  },
};

const homepageUid: UID.ContentType = 'api::related-homepage.related-homepage';
const homepageModel: ContentTypeDefinition = {
  kind: 'singleType',
  singularName: 'related-homepage',
  pluralName: 'related-homepages',
  displayName: 'Related homepage',
  draftAndPublish: false,
  attributes: {
    title: { type: 'string' },
    featured: { type: 'relation', relation: 'oneToOne', target: bookUid },
    picks: { type: 'relation', relation: 'oneToMany', target: bookUid },
  },
};

const articleUid: UID.ContentType = 'api::related-article.related-article';
const articleModel: ContentTypeDefinition = {
  kind: 'collectionType',
  singularName: 'related-article',
  pluralName: 'related-articles',
  displayName: 'Related article',
  draftAndPublish: false,
  attributes: {
    title: { type: 'string' },
    book: { type: 'relation', relation: 'oneToOne', target: bookUid },
  },
};

const collectionUid: UID.ContentType = 'api::related-collection.related-collection';
const collectionModel: ContentTypeDefinition = {
  kind: 'collectionType',
  singularName: 'related-collection',
  pluralName: 'related-collections',
  displayName: 'Related collection',
  draftAndPublish: false,
  attributes: {
    title: { type: 'string' },
    items: { type: 'relation', relation: 'morphToMany' },
  },
};

const BOOK_FIELDS = ['label', 'isbn', 'secretNote', 'pin', 'hiddenNote'];

const READ = 'plugin::content-manager.explorer.read';
const CREATE = 'plugin::content-manager.explorer.create';
const DELETE = 'plugin::content-manager.explorer.delete';

/**
 * Asserts a populated relation value (one entry, a list of entries or a count) holds none of
 * the given fields.
 */
const expectNoFields = (value: unknown, fields: string[]) => {
  const entries = [value].flat().filter((entry) => entry !== null && entry !== undefined);

  entries.forEach((entry) => {
    fields.forEach((field) => {
      expect(entry).not.toHaveProperty(field);
    });
  });
};

type UserWithRoles = {
  name: string;
  rolesPermissions: AdminPermission[][];
};

/**
 * The users of the tests, each with one role per list of permissions. They are seeded before the
 * boot, with their roles.
 */
const userDefinitions: UserWithRoles[] = [];

const defineUser = (name: string, rolesPermissions: AdminPermission[][]) => {
  userDefinitions.push({ name, rolesPermissions });
};

const defineUserWithRole = (name: string, permissions: AdminPermission[]) =>
  defineUser(name, [permissions]);

// Can read some fields of both shelves and books
defineUserWithRole('reader', [
  { action: READ, subject: shelfUid, properties: { fields: ['label', 'books'] } },
  { action: READ, subject: bookUid, properties: { fields: ['isbn', 'shelf'] } },
]);

// Can read shelves and the homepage, but not books
defineUserWithRole('shelf-reader', [
  { action: READ, subject: shelfUid, properties: { fields: ['label', 'books'] } },
  {
    action: READ,
    subject: homepageUid,
    properties: { fields: ['title', 'featured', 'picks'] },
  },
]);

// Can read the articles, and the books matching a custom condition
defineUserWithRole('condition-reader', [
  { action: READ, subject: articleUid, properties: { fields: ['title', 'book'] } },
  {
    action: READ,
    subject: bookUid,
    properties: { fields: ['label', 'secretNote', 'isbn'] },
    conditions: ['plugin::test.open-book'],
  },
]);

// Can only read the articles and books they created
defineUserWithRole('creator', [
  {
    action: CREATE,
    subject: articleUid,
    properties: { fields: ['title', 'book'] },
  },
  {
    action: READ,
    subject: articleUid,
    properties: { fields: ['title', 'book'] },
    conditions: ['admin::is-creator'],
  },
  {
    action: CREATE,
    subject: bookUid,
    properties: { fields: ['label'] },
  },
  {
    action: READ,
    subject: bookUid,
    properties: { fields: ['label', 'isbn'] },
    conditions: ['admin::is-creator'],
  },
]);

// Can read the articles and their book when it has the open isbn
defineUserWithRole('relation-condition-reader', [
  {
    action: READ,
    subject: articleUid,
    properties: { fields: ['title', 'book'] },
    conditions: ['plugin::test.article-with-open-book'],
  },
  { action: READ, subject: bookUid, properties: { fields: ['label', 'isbn'] } },
]);

// Can read the title of articles, and their book when it hasn't the book isbn
defineUser('negated-condition-reader', [
  [{ action: READ, subject: articleUid, properties: { fields: ['title'] } }],
  [
    {
      action: READ,
      subject: articleUid,
      properties: { fields: ['title', 'book'] },
      conditions: ['plugin::test.article-without-book-isbn'],
    },
  ],
]);

// Can read the label of every book, and the secret note of the books they created
defineUser('multi-rule-reader', [
  [
    { action: READ, subject: shelfUid, properties: { fields: ['label', 'books'] } },
    { action: READ, subject: bookUid, properties: { fields: ['label'] } },
  ],
  [
    {
      action: READ,
      subject: bookUid,
      properties: { fields: ['label', 'secretNote'] },
      conditions: ['admin::is-creator'],
    },
  ],
]);

// Can read the collections with all their fields, but not books
defineUserWithRole('collection-reader', [{ action: READ, subject: collectionUid, properties: {} }]);

// Can delete shelves, but not read books
defineUserWithRole('shelf-deleter', [{ action: DELETE, subject: shelfUid, properties: {} }]);

const userOf = ({ name, rolesPermissions }: UserWithRoles) => ({
  firstname: name,
  lastname: 'User',
  email: `related-entries.${name}@strapi.io`,
  password: 'Related123',
  roles: rolesPermissions.map((_, index) => `${name}-${index}`),
});

const rolesOf = ({ name, rolesPermissions }: UserWithRoles) =>
  rolesPermissions.map((permissions, index) => ({
    name: `${name}-${index}`,
    code: `${name}-${index}`,
    description: `${name} role ${index}`,
    permissions,
  }));

/**
 * Related entries returned by the content manager are sanitized with the user's read permissions
 * on the related content type, and relation filters only use fields of the related content type
 * the user can read.
 */
describe('Admin Permissions - related entries', () => {
  let ctx: TestApp;
  let adminRq: Request;

  const requests: Record<string, Request> = {};

  const data: Record<string, Entry & { id: Data.ID }> = {};
  let shelfDeleterId: Data.ID;

  beforeAll(async () => {
    ctx = await setupApp({
      name: 'cm-permissions-related-entries',
      scaffold(app) {
        [bookModel, shelfModel, homepageModel, articleModel, collectionModel].forEach((model) =>
          scaffoldContentType(app, model)
        );
        scaffoldServerScript(app, path.join(__dirname, 'server/permissions-related-entries.js'));
      },
      seed: {
        adminRoles: userDefinitions.flatMap(rolesOf),
        adminUsers: [SUPER_ADMIN, ...userDefinitions.map(userOf)],
        entries: [
          { uid: shelfUid, ref: 'shelf', data: { label: 'Shelf label', secretNote: 'Shelf note' } },
          {
            uid: bookUid,
            ref: 'book',
            data: {
              label: 'Book label',
              isbn: 'Book isbn',
              secretNote: 'Book note',
              pin: 'Book pin',
              hiddenNote: 'Book hidden note',
              shelf: { $ref: 'shelf' },
            },
          },
          {
            uid: homepageUid,
            data: { title: 'Homepage', featured: { $ref: 'book' }, picks: [{ $ref: 'book' }] },
          },
          {
            uid: bookUid,
            ref: 'openBook',
            data: { label: 'Open book label', isbn: 'Open isbn', secretNote: 'Open note' },
          },
          {
            uid: articleUid,
            data: { title: 'Article with open book', book: { $ref: 'openBook' } },
          },
          {
            uid: collectionUid,
            data: {
              title: 'Collection',
              items: { connect: [{ documentId: { $ref: 'book' }, __type: bookUid }] },
            },
          },
        ],
      },
    });

    adminRq = asRq(await createAdminClient(ctx.server, SUPER_ADMIN));
    for (const definition of userDefinitions) {
      requests[definition.name] = asRq(await createAdminClient(ctx.server, userOf(definition)));
    }

    for (const ref of ['shelf', 'book', 'openBook']) {
      const entry = ctx.seeded.entries.find((seeded) => seeded.ref === ref)!;
      data[ref] = { documentId: entry.documentId, id: entry.id };
    }
    shelfDeleterId = ctx.seeded.adminUsers.find(
      ({ email }) => email === 'related-entries.shelf-deleter@strapi.io'
    )!.id;

    // Entries of the creator: two articles and one book
    const ownBook = await requests.creator({
      method: 'POST',
      url: `/content-manager/collection-types/${bookUid}`,
      body: { label: 'Own book label' },
    });
    expect(ownBook.statusCode).toBe(201);

    const articleWithOwnBook = await requests.creator({
      method: 'POST',
      url: `/content-manager/collection-types/${articleUid}`,
      body: { title: 'Article with own book' },
    });
    expect(articleWithOwnBook.statusCode).toBe(201);

    const articleWithOtherBook = await requests.creator({
      method: 'POST',
      url: `/content-manager/collection-types/${articleUid}`,
      body: { title: 'Article with other book' },
    });
    expect(articleWithOtherBook.statusCode).toBe(201);

    // Another user links the articles to the books
    await documents(ctx.server, articleUid, 'update', {
      documentId: articleWithOwnBook.body.data.documentId,
      data: { book: ownBook.body.data.documentId },
    });
    await documents(ctx.server, articleUid, 'update', {
      documentId: articleWithOtherBook.body.data.documentId,
      data: { book: data.book.documentId },
    });
  });

  afterAll(stopAllServers);

  describe('collection type list', () => {
    test('returns only the readable fields of a to-one related entry', async () => {
      const res = await requests.reader({
        method: 'GET',
        url: `/content-manager/collection-types/${bookUid}`,
      });

      expect(res.statusCode).toBe(200);

      const book = res.body.results.find(
        (result: Entry) => result.documentId === data.book.documentId
      );
      expect(book.isbn).toBe('Book isbn');
      expectNoFields(book, ['label', 'secretNote', 'pin', 'hiddenNote']);

      expect(book.shelf).toMatchObject({ documentId: data.shelf.documentId, label: 'Shelf label' });
      expectNoFields(book.shelf, ['secretNote']);
    });

    test('returns the full to-one related entries to a user with full permissions', async () => {
      const res = await adminRq({
        method: 'GET',
        url: `/content-manager/collection-types/${bookUid}`,
      });

      expect(res.statusCode).toBe(200);

      const book = res.body.results.find(
        (result: Entry) => result.documentId === data.book.documentId
      );
      expect(book.shelf).toMatchObject({
        documentId: data.shelf.documentId,
        label: 'Shelf label',
        secretNote: 'Shelf note',
      });
    });

    test('returns the count of to-many relations', async () => {
      const res = await requests['shelf-reader']({
        method: 'GET',
        url: `/content-manager/collection-types/${shelfUid}`,
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.results).toHaveLength(1);
      expect(res.body.results[0].books).toEqual({ count: 1 });
      expectNoFields(res.body.results[0], ['secretNote']);
    });

    test('a relation filter does not return fields of a related type the role cannot read', async () => {
      const res = await requests['shelf-reader']({
        method: 'GET',
        url: `/content-manager/collection-types/${shelfUid}`,
        qs: { filters: { books: { id: { $notNull: true } } } },
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.results).toHaveLength(1);
      expectNoFields(res.body.results[0].books, BOOK_FIELDS);
    });

    test('a populate parameter does not return fields of a related type the role cannot read', async () => {
      const res = await requests['shelf-reader']({
        method: 'GET',
        url: `/content-manager/collection-types/${shelfUid}`,
        qs: { populate: { books: { fields: ['label'] } } },
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.results).toHaveLength(1);
      expectNoFields(res.body.results[0].books, BOOK_FIELDS);
    });

    test('a query parameter other than filters does not return fields of a related type the role cannot read', async () => {
      const res = await requests['shelf-reader']({
        method: 'GET',
        url: `/content-manager/collection-types/${shelfUid}`,
        qs: { foo: { books: 1 } },
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.results).toHaveLength(1);
      expectNoFields(res.body.results[0].books, BOOK_FIELDS);
    });

    test('keeps the identifying fields of the related entries of a type the role cannot read', async () => {
      const res = await requests['negated-condition-reader']({
        method: 'GET',
        url: `/content-manager/collection-types/${articleUid}`,
      });

      expect(res.statusCode).toBe(200);

      const withOpenBook = res.body.results.find(
        (article: Entry) => article.title === 'Article with open book'
      );
      expect(withOpenBook.book).toMatchObject({
        id: data.openBook.id,
        documentId: data.openBook.documentId,
      });
      expectNoFields(withOpenBook.book, BOOK_FIELDS);
    });

    test('keeps the content type of the polymorphic entries of a type the role cannot read', async () => {
      const res = await requests['collection-reader']({
        method: 'GET',
        url: `/content-manager/collection-types/${collectionUid}`,
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.results).toHaveLength(1);

      const { items } = res.body.results[0];
      expect(items).toEqual([
        expect.objectContaining({ documentId: data.book.documentId, __type: bookUid }),
      ]);
      expectNoFields(items, BOOK_FIELDS);
    });

    test('returns the fields of a row whose read condition uses a field of a related entry', async () => {
      const res = await requests['relation-condition-reader']({
        method: 'GET',
        url: `/content-manager/collection-types/${articleUid}`,
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.results).toHaveLength(1);
      expect(res.body.results[0]).toMatchObject({
        title: 'Article with open book',
        book: { documentId: data.openBook.documentId, label: 'Open book label' },
      });
    });

    test('hides the fields of a row whose negated read condition on a related entry does not match', async () => {
      const res = await requests['negated-condition-reader']({
        method: 'GET',
        url: `/content-manager/collection-types/${articleUid}`,
      });

      expect(res.statusCode).toBe(200);

      const withOtherBook = res.body.results.find(
        (article: Entry) => article.title === 'Article with other book'
      );
      const withOpenBook = res.body.results.find(
        (article: Entry) => article.title === 'Article with open book'
      );

      // The book of this article has the book isbn
      expect(withOtherBook).not.toHaveProperty('book');
      expect(withOpenBook.book).toMatchObject({ documentId: data.openBook.documentId });
    });

    test('returns only the fields of the read rules matching each related entry', async () => {
      const res = await requests['multi-rule-reader']({
        method: 'GET',
        url: `/content-manager/collection-types/${shelfUid}`,
        qs: { filters: { books: { id: { $notNull: true } } } },
      });

      expect(res.statusCode).toBe(200);

      // The user did not create the book: only the rule without conditions applies
      const [book] = res.body.results[0].books as Entry[];
      expect(book).toMatchObject({ documentId: data.book.documentId, label: 'Book label' });
      expectNoFields(book, ['secretNote', 'isbn']);
    });

    test('returns only the readable fields of related entries created by the user', async () => {
      const res = await requests.creator({
        method: 'GET',
        url: `/content-manager/collection-types/${articleUid}`,
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.results).toHaveLength(2);

      const withOwnBook = res.body.results.find(
        (article: Entry) => article.title === 'Article with own book'
      );
      const withOtherBook = res.body.results.find(
        (article: Entry) => article.title === 'Article with other book'
      );

      expect(withOwnBook.book).toMatchObject({ label: 'Own book label' });

      expect(withOtherBook.book).toMatchObject({ documentId: data.book.documentId });
      expectNoFields(withOtherBook.book, BOOK_FIELDS);
    });

    test('a user with full permissions gets the related entries without their password fields', async () => {
      const res = await adminRq({
        method: 'GET',
        url: `/content-manager/collection-types/${shelfUid}`,
        qs: { filters: { books: { id: { $notNull: true } } } },
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.results).toHaveLength(1);
      expect(res.body.results[0].secretNote).toBe('Shelf note');

      const books = res.body.results[0].books as Entry[];
      expect(books).toHaveLength(1);
      expect(books[0]).toMatchObject({ label: 'Book label', secretNote: 'Book note' });
      expectNoFields(books, ['pin']);
    });
  });

  describe('collection type list filters', () => {
    const getTotal = async (rq: Request, filters: object) => {
      const res = await rq({
        method: 'GET',
        url: `/content-manager/collection-types/${shelfUid}`,
        qs: { filters },
      });

      expect(res.statusCode).toBe(200);

      return res.body.pagination.total;
    };

    test.each([
      ['shelf-reader', 'secretNote', 'Book note'],
      ['shelf-reader', 'hiddenNote', 'Book hidden note'],
      ['shelf-reader', 'isbn', 'Book isbn'],
      ['reader', 'secretNote', 'Book note'],
      ['reader', 'hiddenNote', 'Book hidden note'],
    ])(
      '%s: a filter on the related field %s the role cannot read has no effect',
      async (name, field, value) => {
        const rq = requests[name];

        const matching = await getTotal(rq, { books: { [field]: { $eq: value } } });
        const notMatching = await getTotal(rq, { books: { [field]: { $eq: 'other value' } } });

        expect(matching).toBe(1);
        expect(notMatching).toBe(1);
      }
    );

    test('a filter on a related field that only a rule with conditions grants has no effect on other entries', async () => {
      const rq = requests['multi-rule-reader'];

      const matching = await getTotal(rq, { books: { secretNote: { $eq: 'Book note' } } });
      const notMatching = await getTotal(rq, { books: { secretNote: { $eq: 'other value' } } });

      expect(matching).toBe(notMatching);
    });

    test('a filter on a related field the role can read is applied', async () => {
      const matching = await getTotal(requests.reader, { books: { isbn: { $eq: 'Book isbn' } } });
      const notMatching = await getTotal(requests.reader, {
        books: { isbn: { $eq: 'other value' } },
      });

      expect(matching).toBe(1);
      expect(notMatching).toBe(0);
    });

    test('a filter on a related field is applied for a user with full permissions', async () => {
      const matching = await getTotal(adminRq, { books: { secretNote: { $eq: 'Book note' } } });
      const notMatching = await getTotal(adminRq, {
        books: { secretNote: { $eq: 'other value' } },
      });

      expect(matching).toBe(1);
      expect(notMatching).toBe(0);
    });
  });

  describe('collection type list filters with permission conditions', () => {
    const getTotal = async (rq: Request, filters: object) => {
      const res = await rq({
        method: 'GET',
        url: `/content-manager/collection-types/${articleUid}`,
        qs: { filters },
      });

      expect(res.statusCode).toBe(200);

      return res.body.pagination.total;
    };

    test('a filter on a related entry the user did not create has no effect on the total', async () => {
      const rq = requests.creator;

      const matching = await getTotal(rq, { book: { label: { $eq: 'Book label' } } });
      const notMatching = await getTotal(rq, { book: { label: { $eq: 'other value' } } });

      expect(matching).toBe(notMatching);
    });

    test('a filter nested in operators on a related entry the user did not create has no effect on the total', async () => {
      const rq = requests.creator;

      const matching = await getTotal(rq, {
        $or: [{ book: { $and: [{ label: { $eq: 'Book label' } }] } }],
      });
      const notMatching = await getTotal(rq, {
        $or: [{ book: { $and: [{ label: { $eq: 'other value' } }] } }],
      });

      expect(matching).toBe(notMatching);
    });

    test('a negated filter on a related entry without creator has no effect on the total', async () => {
      const rq = requests.creator;

      const matching = await getTotal(rq, {
        $not: { book: { label: { $eq: 'Book label' } } },
      });
      const notMatching = await getTotal(rq, {
        $not: { book: { label: { $eq: 'other value' } } },
      });

      expect(matching).toBe(notMatching);
    });

    test('a filter on a related entry the user created is applied', async () => {
      const rq = requests.creator;

      const matching = await getTotal(rq, { book: { label: { $eq: 'Own book label' } } });
      const notMatching = await getTotal(rq, { book: { label: { $eq: 'other value' } } });

      expect(matching).toBe(1);
      expect(notMatching).toBe(0);
    });

    test('a filter on a related entry outside a custom condition has no effect on the total', async () => {
      const rq = requests['condition-reader'];

      const matching = await getTotal(rq, { book: { secretNote: { $eq: 'Book note' } } });
      const notMatching = await getTotal(rq, { book: { secretNote: { $eq: 'other value' } } });

      expect(matching).toBe(notMatching);
    });

    test('a filter on a related entry matching a custom condition is applied', async () => {
      const rq = requests['condition-reader'];

      const matching = await getTotal(rq, { book: { secretNote: { $eq: 'Open note' } } });
      const notMatching = await getTotal(rq, { book: { secretNote: { $eq: 'other value' } } });

      expect(matching).toBe(1);
      expect(notMatching).toBe(0);
    });

    test('a filter on the related entries of a user with full permissions is applied', async () => {
      const matching = await getTotal(adminRq, { book: { secretNote: { $eq: 'Book note' } } });
      const notMatching = await getTotal(adminRq, { book: { secretNote: { $eq: 'other value' } } });

      expect(matching).toBe(1);
      expect(notMatching).toBe(0);
    });
  });

  describe('collection type list sort', () => {
    const getTitles = async (rq: Request, sort: string) => {
      const res = await rq({
        method: 'GET',
        url: `/content-manager/collection-types/${articleUid}`,
        qs: { sort },
      });

      expect(res.statusCode).toBe(200);

      return res.body.results.map((article: Entry) => article.title);
    };

    test.each(['negated-condition-reader', 'condition-reader'])(
      '%s: a sort on a related field the role cannot read on every entry has no effect',
      async (name) => {
        const rq = requests[name];

        const ascending = await getTitles(rq, 'book.secretNote:asc');
        const descending = await getTitles(rq, 'book.secretNote:desc');

        expect(ascending.length).toBeGreaterThan(1);
        expect(ascending).toEqual(descending);
      }
    );

    test('a sort on a related field is applied for a user with full permissions', async () => {
      const ascending = await getTitles(adminRq, 'book.secretNote:asc');
      const descending = await getTitles(adminRq, 'book.secretNote:desc');

      expect(ascending).not.toEqual(descending);
    });
  });

  describe('permission checker queries', () => {
    test('a write query keeps the relation filters on a type the user cannot read', async () => {
      const queries = await runInServer<{ filters: unknown; v4Filters: unknown }>(
        ctx.server,
        'permissions-related-entries',
        'sanitizedWriteQueries',
        {
          userId: shelfDeleterId,
          model: shelfUid,
          action: 'delete',
          filters: { books: { label: { $eq: 'archived' } } },
        }
      );

      expect(JSON.stringify(queries.filters)).toContain('archived');
      expect(JSON.stringify(queries.v4Filters)).toContain('archived');
    });
  });

  describe('collection type findOne', () => {
    test('returns the count of relations', async () => {
      const res = await requests['shelf-reader']({
        method: 'GET',
        url: `/content-manager/collection-types/${shelfUid}/${data.shelf.documentId}`,
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data.label).toBe('Shelf label');
      expect(res.body.data.books).toEqual({ count: 1 });
    });

    test('a populate parameter does not return fields of a related type the role cannot read', async () => {
      const res = await requests['shelf-reader']({
        method: 'GET',
        url: `/content-manager/collection-types/${shelfUid}/${data.shelf.documentId}`,
        qs: { populate: { books: true } },
      });

      expect(res.statusCode).toBe(200);
      expectNoFields(res.body.data.books, BOOK_FIELDS);
    });

    test('a relation filter does not return fields of a related type the role cannot read', async () => {
      const res = await requests['shelf-reader']({
        method: 'GET',
        url: `/content-manager/collection-types/${shelfUid}/${data.shelf.documentId}`,
        qs: { filters: { books: { id: { $notNull: true } } } },
      });

      expect(res.statusCode).toBe(200);
      expectNoFields(res.body.data.books, BOOK_FIELDS);
    });
  });

  describe('single type find', () => {
    test('does not return fields of a related type the role cannot read', async () => {
      const res = await requests['shelf-reader']({
        method: 'GET',
        url: `/content-manager/single-types/${homepageUid}`,
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data.title).toBe('Homepage');
      expectNoFields(res.body.data.featured, BOOK_FIELDS);
      expectNoFields(res.body.data.picks, BOOK_FIELDS);
    });

    test('returns the related entries to a user with full permissions', async () => {
      const res = await adminRq({
        method: 'GET',
        url: `/content-manager/single-types/${homepageUid}`,
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.data.featured).toMatchObject({
        documentId: data.book.documentId,
        label: 'Book label',
        secretNote: 'Book note',
      });
      expect(res.body.data.picks).toEqual([
        expect.objectContaining({ documentId: data.book.documentId, label: 'Book label' }),
      ]);
      expectNoFields(res.body.data.featured, ['pin']);
    });
  });
});
