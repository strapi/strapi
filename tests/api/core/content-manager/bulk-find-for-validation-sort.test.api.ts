import type { Core, UID } from '@strapi/types';

import { createTestBuilder } from 'api-tests/builder';
import { createStrapiInstance } from 'api-tests/strapi';
import { createAuthRequest } from 'api-tests/request';
import { createUtils } from 'api-tests/utils';

const bookUid: UID.ContentType = 'api::bulk-sort-book.bulk-sort-book';
const bookModel = {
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
const articleModel = {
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

/**
 * The sort of the documents to validate before a bulk action only uses the fields the user can
 * read, of the content type and of the related content types.
 */
describe('Admin Permissions - bulk find for validation sort', () => {
  const builder = createTestBuilder();
  let strapi: Core.Strapi;
  let utils: ReturnType<typeof createUtils>;
  let adminRq: Awaited<ReturnType<typeof createAuthRequest>>;
  let readerRq: Awaited<ReturnType<typeof createAuthRequest>>;
  let creatorRq: Awaited<ReturnType<typeof createAuthRequest>>;

  const roleIds: Array<string | number> = [];
  const userIds: Array<string | number> = [];
  const documentIds: string[] = [];

  const orderOf = async (rq: Awaited<ReturnType<typeof createAuthRequest>>, sort: string) => {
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
    await builder.addContentTypes([bookModel, articleModel]).build();

    strapi = await createStrapiInstance();
    utils = createUtils(strapi);
    adminRq = await createAuthRequest({ strapi });

    for (const value of ['a', 'b', 'c']) {
      const book = await strapi.documents(bookUid).create({
        data: { label: `Book ${value}`, secretNote: value },
      });
      const article = await strapi.documents(articleUid).create({
        data: { title: `Article ${value}`, secret: value, book: book.documentId },
      });
      documentIds.push(article.documentId);
    }

    // Can read the title and the book of the articles, but not their secret nor the books
    const role = await utils.createRole({
      name: 'bulk-find-for-validation-sort',
      description: 'Reads the article titles and books',
    });
    roleIds.push(role.id);
    await utils.assignPermissionsToRole(role.id, [
      {
        action: 'plugin::content-manager.explorer.read',
        subject: articleUid,
        properties: { fields: ['title', 'book'] },
      },
    ]);

    const user = await utils.createUser({
      firstname: 'bulk',
      lastname: 'Reader',
      email: 'bulk-find-for-validation.sort@strapi.io',
      roles: [role.id],
    });
    userIds.push(user.id);
    readerRq = await createAuthRequest({ strapi, userInfo: user });

    // Can read the title of every article, and the secret of the articles they created only
    const creatorRole = await utils.createRole({
      name: 'bulk-find-for-validation-sort-creator',
      description: 'Reads the article titles, and the secrets of their own articles',
    });
    roleIds.push(creatorRole.id);
    await utils.assignPermissionsToRole(creatorRole.id, [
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
    ]);

    const creator = await utils.createUser({
      firstname: 'bulk',
      lastname: 'Creator',
      email: 'bulk-find-for-validation.sort-creator@strapi.io',
      roles: [creatorRole.id],
    });
    userIds.push(creator.id);
    creatorRq = await createAuthRequest({ strapi, userInfo: creator });
  });

  afterAll(async () => {
    await utils.deleteUsersById(userIds);
    await utils.deleteRolesById(roleIds);

    await strapi.destroy();
    await builder.cleanup();
  });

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
