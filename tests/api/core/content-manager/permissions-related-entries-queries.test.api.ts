import { createTestBuilder } from 'api-tests/builder';
import { createStrapiInstance } from 'api-tests/strapi';
import { createAuthRequest } from 'api-tests/request';
import { createUtils } from 'api-tests/utils';

import type { Core, Data, UID } from '@strapi/types';

type Request = (options: {
  method: string;
  url: string;
  qs?: object;
  body?: object;
}) => Promise<{ statusCode: number; body: ListBody }>;

type ListBody = {
  results: Array<{ title: string }>;
  pagination: { total: number };
};

type Permission = {
  action: string;
  subject: UID.ContentType;
  properties?: { fields?: string[]; locales?: string[] };
  conditions?: string[];
};

const READ = 'plugin::content-manager.explorer.read';

const catUid: UID.ContentType = 'api::query-cat.query-cat';
const articleUid: UID.ContentType = 'api::query-article.query-article';
const ownerUid: UID.ContentType = 'api::query-owner.query-owner';
const tagUid: UID.ContentType = 'api::query-tag.query-tag';
const pageUid: UID.ContentType = 'api::query-page.query-page';
const bookUid: UID.ContentType = 'api::query-book.query-book';
const shelfUid: UID.ContentType = 'api::query-shelf.query-shelf';

const collectionType = (name: string, attributes: object, options: object = {}) => ({
  kind: 'collectionType',
  singularName: `query-${name}`,
  pluralName: `query-${name}s`,
  displayName: `Query ${name}`,
  draftAndPublish: false,
  attributes,
  ...options,
});

/**
 * The relation filters and sorts of the list view keep the results they have without the
 * related type's read rules, wherever those rules reveal nothing: on localized related types,
 * on the identity of the related entries and on the fields the rule without conditions grants.
 */
describe('Admin Permissions - relation filters and sorts', () => {
  const builder = createTestBuilder();
  let strapi: Core.Strapi;
  let utils: ReturnType<typeof createUtils>;
  let adminRq: Request;

  const ids: Record<string, Data.ID> = {};
  const documentIds: Record<string, Data.DocumentID> = {};

  const createRequest = async (name: string, permissions: Permission[]) => {
    const role = await utils.createRole({ name: `query-${name}`, description: name });
    await utils.assignPermissionsToRole(role.id, permissions);
    const user = await utils.createUser({
      firstname: name,
      lastname: 'User',
      email: `query.${name}@strapi.io`,
      roles: [role.id],
    });

    return {
      user,
      rq: (await createAuthRequest({ strapi, userInfo: user })) as Request,
    };
  };

  const list = async (rq: Request, uid: UID.ContentType, qs: object) => {
    const res = await rq({ method: 'GET', url: `/content-manager/collection-types/${uid}`, qs });

    expect(res.statusCode).toBe(200);

    return res.body.results.map((result) => result.title);
  };

  beforeAll(async () => {
    await builder
      .addContentTypes([
        collectionType(
          'cat',
          { name: { type: 'string', pluginOptions: { i18n: { localized: true } } } },
          { pluginOptions: { i18n: { localized: true } } }
        ),
        collectionType('article', {
          title: { type: 'string' },
          cat: { type: 'relation', relation: 'manyToOne', target: catUid },
        }),
        collectionType('owner', { name: { type: 'string' }, secret: { type: 'string' } }),
        collectionType('tag', {
          name: { type: 'string' },
          owner: { type: 'relation', relation: 'manyToOne', target: ownerUid },
        }),
        collectionType('page', {
          title: { type: 'string' },
          tag: { type: 'relation', relation: 'manyToOne', target: tagUid },
        }),
        collectionType('book', { title: { type: 'string' }, secret: { type: 'string' } }),
        collectionType('shelf', {
          title: { type: 'string' },
          books: { type: 'relation', relation: 'oneToMany', target: bookUid },
          mainBook: { type: 'relation', relation: 'manyToOne', target: bookUid },
        }),
      ])
      .build();

    strapi = await createStrapiInstance();
    utils = createUtils(strapi);
    adminRq = (await createAuthRequest({ strapi })) as Request;

    const locales = strapi.plugin('i18n').service('locales');
    if (!(await locales.findByCode('fr'))) {
      await locales.create({ code: 'fr', name: 'French' });
    }

    // Articles: T1 → Charlie, T2 → Alpha, T3 → Bravo (fr), T4 without cat
    const createCat = async (name: string, locale: string) => {
      const cat = await strapi.documents(catUid).create({ data: { name }, locale });

      return { documentId: cat.documentId, locale };
    };
    const cats = {
      alpha: await createCat('Alpha', 'en'),
      bravo: await createCat('Bravo', 'fr'),
      charlie: await createCat('Charlie', 'en'),
    };
    const articles: Array<[string, { documentId: Data.DocumentID; locale: string } | null]> = [
      ['T1', cats.charlie],
      ['T2', cats.alpha],
      ['T3', cats.bravo],
      ['T4', null],
    ];
    for (const [title, cat] of articles) {
      await strapi
        .documents(articleUid)
        .create({ data: { title, ...(cat ? { cat: { connect: [cat] } } : {}) } });
    }

    const owner = await strapi.documents(ownerUid).create({ data: { name: 'O', secret: 'S' } });
    const tag = await strapi
      .documents(tagUid)
      .create({ data: { name: 'Tag', owner: owner.documentId } });
    await strapi.documents(pageUid).create({ data: { title: 'Page', tag: tag.documentId } });

    // Shelf A holds book A, shelf B holds no book
    const bookA = await strapi
      .documents(bookUid)
      .create({ data: { title: 'Book A', secret: 'a' } });
    ids.bookA = bookA.id;
    documentIds.bookA = bookA.documentId;
    await strapi.documents(shelfUid).create({
      data: { title: 'Shelf A', books: [bookA.documentId], mainBook: bookA.documentId },
    });
    await strapi.documents(shelfUid).create({ data: { title: 'Shelf B' } });
  });

  afterAll(async () => {
    await strapi.destroy();
    await builder.cleanup();
  });

  describe('relations to a localized type', () => {
    const queries = {
      sortAsc: { sort: 'cat.name:ASC' },
      sortDesc: { sort: 'cat.name:DESC' },
      notAlpha: { sort: 'title:ASC', filters: { $not: { cat: { name: { $eq: 'Alpha' } } } } },
      nameNull: { sort: 'title:ASC', filters: { $and: [{ cat: { name: { $null: true } } }] } },
    };

    test('a super admin sorts and filters on every locale of the related type', async () => {
      const results = Object.fromEntries(
        await Promise.all(
          Object.entries(queries).map(async ([name, qs]) => [
            name,
            await list(adminRq, articleUid, qs),
          ])
        )
      );

      // T4 has no cat: where it sorts depends on how the database orders nulls, so the sorts are
      // only checked on the articles with a cat
      const withCat = (titles: string[]) => titles.filter((title) => title !== 'T4');

      expect({
        ...results,
        sortAsc: withCat(results.sortAsc),
        sortDesc: withCat(results.sortDesc),
      }).toEqual({
        sortAsc: ['T2', 'T3', 'T1'],
        sortDesc: ['T1', 'T3', 'T2'],
        notAlpha: ['T1', 'T3'],
        nameNull: ['T4'],
      });
    });

    test('a role reading some locales only cannot sort or filter with $not on the others', async () => {
      const { rq } = await createRequest('some-locales', [
        { action: READ, subject: articleUid, properties: { fields: ['title', 'cat'] } },
        { action: READ, subject: catUid, properties: { fields: ['name'], locales: ['en'] } },
      ]);

      // The sort on the related type is removed: the default order is kept
      const defaultOrder = await list(rq, articleUid, {});
      expect(await list(rq, articleUid, queries.sortAsc)).toEqual(defaultOrder);
      expect(await list(rq, articleUid, queries.sortDesc)).toEqual(defaultOrder);
      // The $not filter is removed
      expect(await list(rq, articleUid, queries.notAlpha)).toEqual(['T1', 'T2', 'T3', 'T4']);
      // A filter only matches the related entries of the locales the role reads
      expect(
        await list(rq, articleUid, { sort: 'title:ASC', filters: { cat: { name: 'Bravo' } } })
      ).toEqual([]);
      expect(
        await list(rq, articleUid, { sort: 'title:ASC', filters: { cat: { name: 'Alpha' } } })
      ).toEqual(['T2']);
    });
  });

  test('a nested relation sort through a type the role cannot read is removed', async () => {
    const { rq } = await createRequest('nested-sort', [
      { action: READ, subject: pageUid, properties: { fields: ['title', 'tag'] } },
      { action: READ, subject: tagUid, properties: { fields: ['name', 'owner'] } },
    ]);

    expect(await list(rq, pageUid, { sort: 'tag.owner.name:asc' })).toEqual(['Page']);
    expect(await list(rq, pageUid, { sort: { tag: { owner: { name: 'asc' } } } })).toEqual([
      'Page',
    ]);
  });

  test('the filters on the identity of related entries the role cannot read are kept', async () => {
    const { rq } = await createRequest('identity', [
      { action: READ, subject: shelfUid, properties: { fields: ['title', 'books', 'mainBook'] } },
    ]);
    const titles = (filters: object) => list(rq, shelfUid, { sort: 'title:ASC', filters });

    expect(await titles({ books: { id: { $eq: ids.bookA } } })).toEqual(['Shelf A']);
    expect(await titles({ books: { documentId: { $eq: documentIds.bookA } } })).toEqual([
      'Shelf A',
    ]);
    expect(await titles({ mainBook: { $null: true } })).toEqual(['Shelf B']);
    expect(await titles({ mainBook: { $notNull: true } })).toEqual(['Shelf A']);
    // A filter on a field of the related entries is removed
    expect(await titles({ books: { title: { $eq: 'Book A' } } })).toEqual(['Shelf A', 'Shelf B']);
  });

  describe('a rule without conditions and a rule with conditions', () => {
    let rq: Request;

    beforeAll(async () => {
      ({ rq } = await createRequest('rules', [
        { action: READ, subject: shelfUid, properties: { fields: ['title', 'books', 'mainBook'] } },
        { action: READ, subject: bookUid, properties: { fields: ['title'] } },
        {
          action: READ,
          subject: bookUid,
          properties: { fields: ['title', 'secret'] },
          conditions: ['admin::is-creator'],
        },
      ]));
    });

    test('a $not filter on a field the rule without conditions grants is kept', async () => {
      const filters = { $not: { mainBook: { title: { $eq: 'Book A' } } } };

      expect(await list(rq, shelfUid, { sort: 'title:ASC', filters })).toEqual(
        await list(adminRq, shelfUid, { sort: 'title:ASC', filters })
      );
    });

    test('a filter on fields granted by different rules only matches with all of them', async () => {
      const total = async (secret: string) => {
        const res = await rq({
          method: 'GET',
          url: `/content-manager/collection-types/${shelfUid}`,
          qs: { filters: { mainBook: { title: { $eq: 'Book A' }, secret: { $eq: secret } } } },
        });

        return res.body.pagination.total;
      };

      // The role didn't create book A: neither guess matches
      expect(await total('wrong')).toBe(0);
      expect(await total('a')).toBe(0);
    });
  });
});
