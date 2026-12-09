import { createTestBuilder } from 'api-tests/builder';
import { createStrapiInstance } from 'api-tests/strapi';
import { createAuthRequest } from 'api-tests/request';
import { createUtils } from 'api-tests/utils';

import type { Core, Data, UID } from '@strapi/types';

type Entry = { documentId: Data.DocumentID; title?: string; [key: string]: unknown };

type Body = {
  results: Entry[];
  data: Entry;
  pagination: { total: number };
};

type Request = (options: {
  method: string;
  url: string;
  qs?: object;
  body?: object;
}) => Promise<{ statusCode: number; body: Body }>;

type Permission = {
  action: string;
  subject: UID.ContentType;
  properties?: { fields?: string[]; locales?: string[] };
  conditions?: string[];
};

type Role = { id: Data.ID };
type User = { id: Data.ID };

const bookUid: UID.ContentType = 'api::related-book.related-book';
const bookModel = {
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
  },
};

const shelfUid: UID.ContentType = 'api::related-shelf.related-shelf';
const shelfModel = {
  kind: 'collectionType',
  singularName: 'related-shelf',
  pluralName: 'related-shelves',
  displayName: 'Related shelf',
  draftAndPublish: false,
  attributes: {
    label: { type: 'string' },
    secretNote: { type: 'string' },
    books: { type: 'relation', relation: 'oneToMany', target: bookUid, targetAttribute: 'shelf' },
  },
};

const homepageUid: UID.ContentType = 'api::related-homepage.related-homepage';
const homepageModel = {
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
const articleModel = {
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
const collectionModel = {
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

/**
 * Related entries returned by the content manager are sanitized with the user's read permissions
 * on the related content type, and relation filters only use fields of the related content type
 * the user can read.
 */
describe('Admin Permissions - related entries', () => {
  const builder = createTestBuilder();
  let strapi: Core.Strapi;
  let utils: ReturnType<typeof createUtils>;
  let adminRq: Request;

  const roles: Role[] = [];
  const users: User[] = [];
  const requests: Record<string, Request> = {};

  const data: Record<string, Entry> = {};

  /**
   * Creates a user with one role per list of permissions.
   */
  const createUserWithRoles = async (name: string, rolesPermissions: Permission[][]) => {
    const userRoles = await Promise.all(
      rolesPermissions.map(async (permissions, index) => {
        const role = await utils.createRole({
          name: `${name}-${index}`,
          description: `${name} role ${index}`,
        });
        await utils.assignPermissionsToRole(role.id, permissions);
        roles.push(role);

        return role;
      })
    );

    const user = await utils.createUser({
      firstname: name,
      lastname: 'User',
      email: `related-entries.${name}@strapi.io`,
      roles: userRoles.map((role: Role) => role.id),
    });

    users.push(user);
    requests[name] = (await createAuthRequest({ strapi, userInfo: user })) as Request;

    return user;
  };

  const createUserWithRole = (name: string, permissions: Permission[]) =>
    createUserWithRoles(name, [permissions]);

  beforeAll(async () => {
    await builder
      .addContentTypes([bookModel, shelfModel, homepageModel, articleModel, collectionModel])
      .build();

    strapi = await createStrapiInstance({
      async bootstrap({ strapi }) {
        const { conditionProvider } = strapi.service('admin::permission');

        await conditionProvider.register({
          displayName: 'Book with the open isbn',
          name: 'open-book',
          plugin: 'test',
          handler: () => ({ isbn: { $eq: 'Open isbn' } }),
        });

        // Conditions on a field of the related book of an article
        await conditionProvider.register({
          displayName: 'Article with the open book',
          name: 'article-with-open-book',
          plugin: 'test',
          handler: () => ({ 'book.isbn': { $eq: 'Open isbn' } }),
        });
        await conditionProvider.register({
          displayName: 'Article without the book isbn',
          name: 'article-without-book-isbn',
          plugin: 'test',
          handler: () => ({ 'book.isbn': { $ne: 'Book isbn' } }),
        });
      },
    });
    utils = createUtils(strapi);
    adminRq = await createAuthRequest({ strapi });

    data.shelf = await strapi.documents(shelfUid).create({
      data: { label: 'Shelf label', secretNote: 'Shelf note' },
    });

    data.book = await strapi.documents(bookUid).create({
      data: {
        label: 'Book label',
        isbn: 'Book isbn',
        secretNote: 'Book note',
        pin: 'Book pin',
        hiddenNote: 'Book hidden note',
        shelf: data.shelf.documentId,
      },
    });

    await strapi.documents(homepageUid).create({
      data: {
        title: 'Homepage',
        featured: data.book.documentId,
        picks: [data.book.documentId],
      },
    });

    // Can read some fields of both shelves and books
    await createUserWithRole('reader', [
      { action: READ, subject: shelfUid, properties: { fields: ['label', 'books'] } },
      { action: READ, subject: bookUid, properties: { fields: ['isbn', 'shelf'] } },
    ]);

    // Can read shelves and the homepage, but not books
    await createUserWithRole('shelf-reader', [
      { action: READ, subject: shelfUid, properties: { fields: ['label', 'books'] } },
      {
        action: READ,
        subject: homepageUid,
        properties: { fields: ['title', 'featured', 'picks'] },
      },
    ]);

    data.openBook = await strapi.documents(bookUid).create({
      data: { label: 'Open book label', isbn: 'Open isbn', secretNote: 'Open note' },
    });

    await strapi.documents(articleUid).create({
      data: { title: 'Article with open book', book: data.openBook.documentId },
    });

    // Can read the articles, and the books matching a custom condition
    await createUserWithRole('condition-reader', [
      { action: READ, subject: articleUid, properties: { fields: ['title', 'book'] } },
      {
        action: READ,
        subject: bookUid,
        properties: { fields: ['label', 'secretNote', 'isbn'] },
        conditions: ['plugin::test.open-book'],
      },
    ]);

    // Can only read the articles and books they created
    await createUserWithRole('creator', [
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
    await createUserWithRole('relation-condition-reader', [
      {
        action: READ,
        subject: articleUid,
        properties: { fields: ['title', 'book'] },
        conditions: ['plugin::test.article-with-open-book'],
      },
      { action: READ, subject: bookUid, properties: { fields: ['label', 'isbn'] } },
    ]);

    // Can read the title of articles, and their book when it hasn't the book isbn
    await createUserWithRoles('negated-condition-reader', [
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
    await createUserWithRoles('multi-rule-reader', [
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
    await createUserWithRole('collection-reader', [
      { action: READ, subject: collectionUid, properties: {} },
    ]);

    await strapi.documents(collectionUid).create({
      data: {
        title: 'Collection',
        items: { connect: [{ documentId: data.book.documentId, __type: bookUid }] },
      } as Record<string, unknown>,
    });

    // Can delete shelves, but not read books
    data.shelfDeleter = await createUserWithRole('shelf-deleter', [
      { action: DELETE, subject: shelfUid, properties: {} },
    ]);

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
    const linkToOwnBook: object = { book: ownBook.body.data.documentId };
    const linkToOtherBook: object = { book: data.book.documentId };
    await strapi.documents(articleUid).update({
      documentId: articleWithOwnBook.body.data.documentId,
      data: linkToOwnBook,
    });
    await strapi.documents(articleUid).update({
      documentId: articleWithOtherBook.body.data.documentId,
      data: linkToOtherBook,
    });
  });

  afterAll(async () => {
    await utils.deleteUsersById(users.map((user) => user.id));
    await utils.deleteRolesById(roles.map((role) => role.id));

    await strapi.destroy();
    await builder.cleanup();
  });

  describe('collection type list', () => {
    test('returns only the readable fields of a to-one related entry', async () => {
      const res = await requests.reader({
        method: 'GET',
        url: `/content-manager/collection-types/${bookUid}`,
      });

      expect(res.statusCode).toBe(200);

      const book = res.body.results.find((result) => result.documentId === data.book.documentId);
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

      const book = res.body.results.find((result) => result.documentId === data.book.documentId);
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
        (article) => article.title === 'Article with open book'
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
        (article) => article.title === 'Article with other book'
      );
      const withOpenBook = res.body.results.find(
        (article) => article.title === 'Article with open book'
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
        (article) => article.title === 'Article with own book'
      );
      const withOtherBook = res.body.results.find(
        (article) => article.title === 'Article with other book'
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

      return res.body.results.map((article) => article.title);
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
    const getPermissionChecker = async (user: Entry, model: UID.ContentType) => {
      const userAbility = await strapi
        .service('admin::permission')
        .engine.generateUserAbility(user);

      return strapi
        .plugin('content-manager')
        .service('permission-checker')
        .create({ userAbility, model });
    };

    test('a write query keeps the relation filters on a type the user cannot read', async () => {
      const permissionChecker = await getPermissionChecker(data.shelfDeleter, shelfUid);
      const filters = { books: { label: { $eq: 'archived' } } };

      const deleteQuery = await permissionChecker.sanitizedQuery.delete({ filters });
      const v4DeleteQuery = await permissionChecker.sanitizedQuery({ filters }, DELETE);

      expect(JSON.stringify(deleteQuery.filters)).toContain('archived');
      expect(JSON.stringify(v4DeleteQuery.filters)).toContain('archived');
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
