import { createTestBuilder } from 'api-tests/builder';
import { createStrapiInstance } from 'api-tests/strapi';
import { createAuthRequest } from 'api-tests/request';
import { createUtils } from 'api-tests/utils';

import type { Core, Data, UID } from '@strapi/types';

type Request = (options: {
  method: string;
  url: string;
  qs?: object;
}) => Promise<{ statusCode: number; body: { results: Array<{ books: Array<object> }> } }>;

type JoinTable = {
  name: string;
  joinColumn: { name: string };
  inverseJoinColumn: { name: string };
  orderColumnName?: string;
};

type Role = { id: Data.ID };
type User = { id: Data.ID };

const bookUid: UID.ContentType = 'api::large-book.large-book';
const shelfUid: UID.ContentType = 'api::large-shelf.large-shelf';

const READ = 'plugin::content-manager.explorer.read';

// More related entries than the bind parameter limit of SQLite (32,766)
const BOOKS_COUNT = 33000;

/**
 * The read conditions of the related entries are checked with queries on their ids, which must
 * not bind more parameters than the database allows.
 */
describe('Admin Permissions - large relations', () => {
  const builder = createTestBuilder();
  let strapi: Core.Strapi;
  let utils: ReturnType<typeof createUtils>;
  let rq: Request;
  let roles: Role[] = [];
  let user: User;

  beforeAll(async () => {
    await builder
      .addContentTypes([
        {
          kind: 'collectionType',
          singularName: 'large-book',
          pluralName: 'large-books',
          displayName: 'Large book',
          draftAndPublish: false,
          attributes: { label: { type: 'string' }, secretNote: { type: 'string' } },
        },
        {
          kind: 'collectionType',
          singularName: 'large-shelf',
          pluralName: 'large-shelves',
          displayName: 'Large shelf',
          draftAndPublish: false,
          attributes: {
            label: { type: 'string' },
            books: { type: 'relation', relation: 'oneToMany', target: bookUid },
          },
        },
      ])
      .build();

    strapi = await createStrapiInstance();
    utils = createUtils(strapi);

    const shelf = await strapi.db.query(shelfUid).create({
      data: { label: 'Large shelf', documentId: 'large-shelf' },
    });

    const books = Array.from({ length: BOOKS_COUNT }, (_, index) => ({
      label: `Book ${index}`,
      secretNote: `Note ${index}`,
      documentId: `large-book-${index}`,
    }));

    for (let index = 0; index < books.length; index += 1000) {
      await strapi.db.query(bookUid).createMany({ data: books.slice(index, index + 1000) });
    }

    const bookIds = (await strapi.db.query(bookUid).findMany({ select: ['id'] })).map(
      (book) => book.id
    );

    const { joinTable } = strapi.db.metadata.get(shelfUid).attributes.books as {
      joinTable: JoinTable;
    };
    const rows = bookIds.map((bookId, index) => ({
      [joinTable.joinColumn.name]: shelf.id,
      [joinTable.inverseJoinColumn.name]: bookId,
      ...(joinTable.orderColumnName ? { [joinTable.orderColumnName]: index + 1 } : {}),
    }));

    await strapi.db.connection.batchInsert(joinTable.name, rows, 500);

    // The read permissions of books include one with a condition, so the conditions are checked
    // on each related book
    const readerRole = await utils.createRole({ name: 'large-reader', description: 'reader' });
    await utils.assignPermissionsToRole(readerRole.id, [
      { action: READ, subject: shelfUid, properties: { fields: ['label', 'books'] } },
      { action: READ, subject: bookUid, properties: { fields: ['label'] } },
    ]);
    const creatorRole = await utils.createRole({ name: 'large-creator', description: 'creator' });
    await utils.assignPermissionsToRole(creatorRole.id, [
      {
        action: READ,
        subject: bookUid,
        properties: { fields: ['label', 'secretNote'] },
        conditions: ['admin::is-creator'],
      },
    ]);
    roles = [readerRole, creatorRole];

    user = await utils.createUser({
      firstname: 'large',
      lastname: 'reader',
      email: 'large.reader@strapi.io',
      roles: roles.map((role) => role.id),
    });
    rq = (await createAuthRequest({ strapi, userInfo: user })) as Request;
  }, 120000);

  afterAll(async () => {
    await utils.deleteUsersById([user.id]);
    await utils.deleteRolesById(roles.map((role) => role.id));
    await strapi.destroy();
    await builder.cleanup();
  });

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
    books.forEach((book) => {
      expect(book).toHaveProperty('label');
      expect(book).not.toHaveProperty('secretNote');
    });
  });
});
